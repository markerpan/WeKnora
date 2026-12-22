package wemini

import (
	"context"
	"strconv"
	"strings"
	"time"

	apperrors "github.com/Tencent/WeKnora/internal/errors"
	"github.com/Tencent/WeKnora/internal/types"
)

const usageDayLayout = "2006-01-02"

// usageLocation fixes the mini-program usage day boundary to Beijing time
// regardless of the process TZ setting.
var usageLocation = time.FixedZone("UTC+8", 8*60*60)

// usageEventTokensExpr derives the settled token count of an event exactly as
// the model governance ledger does: pending calls hold their reservation,
// unknown failed calls keep the hold, and everything else uses total_tokens.
const usageEventTokensExpr = `COALESCE(SUM(CASE
	WHEN status = 'blocked' THEN 0
	WHEN status = 'pending' THEN reserved_tokens
	WHEN status IN ('failed', 'cancelled') THEN
		CASE WHEN quality = 'unknown' AND reason NOT IN ('rate_limit', 'http', 'server')
			THEN reserved_tokens ELSE total_tokens END
	ELSE total_tokens
END), 0)`

// Usage returns the caller's token usage summary. start and end are optional
// inclusive Beijing calendar dates (YYYY-MM-DD); both empty means all-time
// cumulative usage. today_tokens always covers the current Beijing day from
// 00:00:00 to 23:59:59, independent of the requested range.
func (s *ProfileService) Usage(
	ctx context.Context, caller Caller, startRaw, endRaw string,
) (*UsageView, error) {
	if s.db == nil {
		return nil, apperrors.NewInternalServerError("usage storage is not configured")
	}

	now := s.now().In(usageLocation)
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, usageLocation)
	todayEnd := todayStart.AddDate(0, 0, 1)
	today, err := s.eventsTokens(ctx, caller, todayStart.UnixMilli(), todayEnd.UnixMilli())
	if err != nil {
		return nil, err
	}

	startRaw = strings.TrimSpace(startRaw)
	endRaw = strings.TrimSpace(endRaw)
	var total int64
	switch {
	case startRaw == "" && endRaw == "":
		total, err = s.ledgerTokens(ctx, caller, "", "")
	case startRaw == "" || endRaw == "":
		return nil, apperrors.NewBadRequestError("start and end must be provided together")
	default:
		start, parseErr := parseUsageDate(startRaw)
		if parseErr != nil {
			return nil, apperrors.NewBadRequestError("invalid start date, expected YYYY-MM-DD")
		}
		end, parseErr := parseUsageDate(endRaw)
		if parseErr != nil {
			return nil, apperrors.NewBadRequestError("invalid end date, expected YYYY-MM-DD")
		}
		if start.After(end) {
			return nil, apperrors.NewBadRequestError("start date must not be after end date")
		}
		total, err = s.rangeTokens(ctx, caller, start, end)
	}
	if err != nil {
		return nil, apperrors.NewInternalServerError("failed to load token usage")
	}
	return &UsageView{TodayTokens: today, TotalTokens: total}, nil
}

func parseUsageDate(raw string) (time.Time, error) {
	d, err := time.ParseInLocation(usageDayLayout, raw, usageLocation)
	if err != nil || d.Format(usageDayLayout) != raw {
		return time.Time{}, errInvalidUsageDate
	}
	return d, nil
}

var errInvalidUsageDate = apperrors.NewBadRequestError("invalid usage date")

// rangeTokens sums one inclusive Beijing date range. Ledger rows are grouped
// by UTC day, so a Beijing range is assembled from three parts: the head
// 00:00-08:00 window on the first UTC day, full UTC days covered by the ledger,
// and the tail 08:00-24:00 window on the last UTC day.
func (s *ProfileService) rangeTokens(
	ctx context.Context, caller Caller, start, end time.Time,
) (int64, error) {
	if start.Equal(end) {
		return s.eventsTokens(ctx, caller, start.UnixMilli(), start.AddDate(0, 0, 1).UnixMilli())
	}

	fullStart := start.Format(usageDayLayout)
	fullEnd := end.AddDate(0, 0, -1).Format(usageDayLayout)
	total, err := s.ledgerTokens(ctx, caller, fullStart, fullEnd)
	if err != nil {
		return 0, err
	}

	// Head: the first Beijing day's 00:00-08:00 lives in the previous UTC day.
	headEnd := time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, time.UTC)
	head, err := s.eventsTokens(ctx, caller, start.UnixMilli(), headEnd.UnixMilli())
	if err != nil {
		return 0, err
	}

	// Tail: the last Beijing day's 08:00-24:00 shares its UTC date with the
	// following Beijing midnight.
	tailStart := time.Date(end.Year(), end.Month(), end.Day(), 0, 0, 0, 0, time.UTC)
	tail, err := s.eventsTokens(ctx, caller, tailStart.UnixMilli(), end.AddDate(0, 0, 1).UnixMilli())
	if err != nil {
		return 0, err
	}
	return total + head + tail, nil
}

// ledgerTokens sums the incrementally maintained per-principal day ledger.
// Empty day bounds select the caller's whole history.
func (s *ProfileService) ledgerTokens(
	ctx context.Context, caller Caller, dayFrom, dayTo string,
) (int64, error) {
	q := s.db.WithContext(ctx).Table("model_usage_days").
		Where("tenant_id = ? AND scope = ? AND target = ?",
			caller.TenantID, "principal", usagePrincipalTarget(caller))
	if dayFrom != "" {
		q = q.Where("day BETWEEN ? AND ?", dayFrom, dayTo)
	}
	var total int64
	if err := q.Select("COALESCE(SUM(tokens), 0)").Row().Scan(&total); err != nil {
		return 0, err
	}
	return total, nil
}

// eventsTokens sums settled token usage for events whose start time falls in
// the half-open millisecond interval [fromMS, toMS).
func (s *ProfileService) eventsTokens(
	ctx context.Context, caller Caller, fromMS, toMS int64,
) (int64, error) {
	if fromMS >= toMS {
		return 0, nil
	}
	q := s.db.WithContext(ctx).Table("model_usage_events").
		Where("tenant_id = ? AND principal = ? AND started_ms >= ? AND started_ms < ?",
			caller.TenantID, usagePrincipalTarget(caller), fromMS, toMS)
	var total int64
	if err := q.Select(usageEventTokensExpr).Row().Scan(&total); err != nil {
		return 0, err
	}
	return total, nil
}

func usagePrincipalTarget(c Caller) string {
	return types.PrincipalAPIExternalUser + ":" + strconv.FormatUint(c.TenantID, 10) + ":" + c.ExternalID
}
