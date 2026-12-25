const { applyNavTitle, getLocale, getMessages } = require("../../utils/i18n");
const { getUsageBill, requireLogin } = require("../../utils/request");

// formatTokens 把 Token 数格式化为带千分位的字符串。
function formatTokens(n) {
  const num = Number(n);
  const value = Number.isFinite(num) ? Math.round(num) : 0;
  const sign = value < 0 ? "-" : "";
  const digits = String(Math.abs(value));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

Page({
  data: {
    loading: true,
    failed: false,
    empty: false,
    rows: [],
    totalText: "0",
    // 文案
    timeLabel: "",
    tokensLabel: "",
    totalLabel: "",
    otherLabel: "",
    emptyText: "",
    failedText: ""
  },

  onLoad() {
    const locale = getLocale();
    const m = getMessages(locale);
    this.setData({
      timeLabel: m.usageBillTime,
      tokensLabel: m.usageBillTokens,
      totalLabel: m.usageBillTotal,
      otherLabel: m.usageBillOther,
      emptyText: m.usageBillEmpty,
      failedText: m.usageBillLoadFailed
    });
    applyNavTitle("usageBillTitle", locale);
  },

  onShow() {
    const privacy = this.selectComponent("#privacyModal");
    if (privacy) {
      privacy.register();
    }
    if (!requireLogin()) {
      return;
    }
    this.loadBill();
  },

  async loadBill() {
    this.setData({ loading: true, failed: false });
    try {
      const resp = await getUsageBill();
      const data = (resp && resp.data) || {};
      const rounds = Array.isArray(data.rounds) ? data.rounds : [];
      const rows = rounds.map((item, index) => ({
        key: `round-${index}`,
        time: item.time || "",
        tokensText: formatTokens(item.tokens)
      }));
      const other = Number(data.other_tokens) || 0;
      if (other > 0) {
        rows.push({
          key: "other",
          time: this.data.otherLabel,
          tokensText: formatTokens(other)
        });
      }
      this.setData({
        loading: false,
        empty: rows.length === 0,
        rows,
        totalText: formatTokens(data.total_tokens)
      });
    } catch (error) {
      this.setData({ loading: false, failed: true, empty: false, rows: [] });
    }
  }
});
