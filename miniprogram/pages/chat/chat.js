const { getSettings, isLoggedIn } = require("../../utils/config");
const {
  createSession,
  streamKnowledgeChat,
  loadMessages,
  listSessions,
  deleteSession,
  renameSession,
  pinSession,
  unpinSession,
  clearSessionMessages,
  batchDeleteSessions,
  stopSession,
  ensureLogin,
  requireLogin,
  fetchMessageImage
} = require("../../utils/request");
const {
  collectAnswerFromSSE,
  createSSEParser,
  extractStreamEvent
} = require("../../utils/sse");
const { renderMarkdown } = require("../../utils/markdown");
const { applyNavTitle, applyTabBar, getMessages, t } = require("../../utils/i18n");

// 会话历史分页：首屏只展示最新 3 轮，向上滚动再按批懒加载更早的消息。
const INITIAL_VISIBLE_ROUNDS = 3;
const INITIAL_FETCH_LIMIT = 8;
const OLDER_FETCH_LIMIT = 6;
const LAZY_LOAD_TOP_THRESHOLD = 60;

// 计算“最近 rounds 轮”的起始下标（每轮以一条 user 消息开头）。
function latestRoundsStartIndex(rawMessages, rounds) {
  let remaining = rounds;
  for (let i = rawMessages.length - 1; i >= 0; i -= 1) {
    const msg = rawMessages[i] || {};
    const role = msg.role || msg.type || "assistant";
    if (role === "user" || role === "human") {
      remaining -= 1;
      if (remaining === 0) {
        return i;
      }
    }
  }
  return 0;
}

function buildViewModel() {
  const messages = getMessages();
  return {
    chatTitle: messages.chatTitle,
    chatSubtitle: messages.chatSubtitle,
    questionLabel: messages.question,
    questionPlaceholder: messages.questionPlaceholder,
    askText: messages.askElara,
    answerLabel: messages.answer,
    historyText: messages.historyText,
    historyEntry: messages.historyEntry,
    newChatText: messages.newChatText,
    newChatEntry: messages.newChatEntry,
    rename: messages.rename,
    delete: messages.delete,
    generatingText: messages.generatingText,
    stopText: messages.stopText,
    noMessages: messages.noMessages,
    pin: messages.pin,
    unpin: messages.unpin,
    renameSession: messages.renameSession,
    clearMessages: messages.clearMessages,
    batchManage: messages.batchManage,
    deleteRecord: messages.deleteRecord,
    batchSelectAll: messages.batchSelectAll,
    batchCancel: messages.batchCancel,
    batchDelete: messages.batchDelete
  };
}

function stripHtml(html) {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr|th|td)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeMessageList(response) {
  const payload = response && response.data !== undefined ? response.data : response;
  if (Array.isArray(payload)) {
    return payload;
  }
  if (payload && Array.isArray(payload.messages)) {
    return payload.messages;
  }
  if (payload && Array.isArray(payload.list)) {
    return payload.list;
  }
  if (payload && Array.isArray(payload.items)) {
    return payload.items;
  }
  return [];
}

function normalizeSessions(response) {
  const payload = response && response.data !== undefined ? response.data : response;
  if (Array.isArray(payload)) {
    return payload;
  }
  if (payload && Array.isArray(payload.list)) {
    return payload.list;
  }
  if (payload && Array.isArray(payload.items)) {
    return payload.items;
  }
  return [];
}

const GROUP_LABEL_KEY = {
  pinned: "pinned",
  today: "groupToday",
  yesterday: "groupYesterday",
  last7Days: "groupLast7Days",
  last30Days: "groupLast30Days",
  lastYear: "groupLastYear",
  earlier: "groupEarlier"
};
const GROUP_ORDER = Object.keys(GROUP_LABEL_KEY);

function classifyDateBucket(dateStr) {
  if (!dateStr) return "earlier";
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return "earlier";
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  const today = new Date(y, m, d);
  const yesterday = new Date(y, m, d - 1);
  const sevenDaysAgo = new Date(y, m, d - 7);
  const thirtyDaysAgo = new Date(y, m, d - 30);
  const oneYearAgo = new Date(y, m, d - 365);
  const sessionDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  if (sessionDate.getTime() >= today.getTime()) return "today";
  if (sessionDate.getTime() >= yesterday.getTime()) return "yesterday";
  if (date.getTime() >= sevenDaysAgo.getTime()) return "last7Days";
  if (date.getTime() >= thirtyDaysAgo.getTime()) return "last30Days";
  if (date.getTime() >= oneYearAgo.getTime()) return "lastYear";
  return "earlier";
}

function buildSessionGroups(sessions) {
  const buckets = new Map();
  GROUP_ORDER.forEach((key) => buckets.set(key, []));
  sessions.forEach((session) => {
    const bucket = session.isPinned ? "pinned" : classifyDateBucket(session.updatedAt || session.createdAt);
    buckets.get(bucket).push(session);
  });
  return GROUP_ORDER
    .filter((key) => buckets.get(key).length > 0)
    .map((key) => ({
      key,
      label: t(GROUP_LABEL_KEY[key]),
      items: buckets.get(key)
    }));
}

function toViewMessage(message, index) {
  const role = message.role || message.type || "assistant";
  const isUser = role === "user" || role === "human";
  const content =
    message.content ||
    message.answer_content ||
    message.query_content ||
    "";
  const rawImages = Array.isArray(message.images) ? message.images : [];
  const imageList = rawImages
    .map((img) => ({
      handle: (img && img.url) || "",
      caption: (img && img.caption) || "",
      localPath: "",
      failed: false
    }))
    .filter((img) => img.handle);
  return {
    id: message.id || `history-${index}`,
    role,
    isUser,
    content,
    html: isUser ? "" : renderMarkdown(content),
    sessionId: message.session_id || "",
    messageId: message.id || "",
    createdAt: message.created_at || "",
    imageList,
    error: false,
    pending: false
  };
}

Page({
  data: {
    chatTitle: "知识问答",
    chatSubtitle: "向当前选中的 ELara 知识库提问。",
    questionLabel: "问题",
    questionPlaceholder: "输入你的问题…",
    askText: "向 ELara 提问",
    answerLabel: "回答",
    historyText: "历史会话",
    newChatText: "新会话",
    generatingText: "正在思考…",
    stopText: "停止",
    noMessages: "还没有对话记录，输入问题开始提问。",
    messages: [],
    query: "",
    loading: false,
    streaming: false,
    sessionId: "",
    selectedKnowledgeBaseId: "",
    scrollToId: "",
    scrollTop: 0,
    stickToBottom: true,
    scrollViewHeight: 0,
    hasMoreHistory: false,
    loadingOlder: false,
    lastQuery: "",
    canSend: false,
    historyOpen: false,
    sessions: [],
    sessionGroups: [],
    activeMenuId: "",
    menuUp: false,
    menuStyle: "",
    batchMode: false,
    batchSelected: [],
    currentTitle: "",
    images: []
  },

  streamTask: null,
  parser: null,
  assistantMessageId: "",
  pendingSessionId: "",

  applyI18n() {
    this.setData(buildViewModel());
  },

  onLoad(options = {}) {
    this.applyI18n();
    this.pendingSessionId = options.sessionId || "";
  },

  onShow() {
    try {
      this.bindLoginSheet();
      applyTabBar();
      applyNavTitle("navChat");
      this.applyI18n();

      const settings = getSettings();
      this.setData({ selectedKnowledgeBaseId: settings.selectedKnowledgeBaseId || "" });

      const pendingFromStorage = wx.getStorageSync("pending_chat_session_id");
      const pendingSessionId =
        this.pendingSessionId || pendingFromStorage || "";
      if (pendingSessionId) {
        this.pendingSessionId = "";
        wx.removeStorageSync("pending_chat_session_id");
        this.openSession(pendingSessionId);
      }
      this.loadSessions();
    } catch (error) {
      // keep fallback Chinese copy
    }
  },

  onUnload() {
    this.abortStream();
  },

  onQueryInput(event) {
    const query = event.detail.value || "";
    this.setData({ query, canSend: Boolean(query.trim() || this.data.images.length) });
  },

  onChooseImage() {
    if (this.data.images.length >= 3) {
      wx.showToast({ title: "最多选择 3 张图片", icon: "none" });
      return;
    }
    this.pickMedia();
  },

  async ensureMediaPermission() {
    if (typeof wx.requirePrivacyAuthorize === "function") {
      await wx.requirePrivacyAuthorize({});
    }
  },

  callChooseMedia() {
    wx.chooseMedia({
      count: 3 - this.data.images.length,
      mediaType: ["image"],
      sourceType: ["album", "camera"],
      success: (res) => {
        const files = res.tempFiles || [];
        const pending = files.map((file) =>
          new Promise((resolve) => {
            const parts = (file.tempFilePath || "").split(".");
            const ext = (parts.pop() || "jpg").toLowerCase();
            const mime =
              ext === "png" ? "image/png" :
              ext === "gif" ? "image/gif" :
              ext === "webp" ? "image/webp" : "image/jpeg";
            wx.getFileSystemManager().readFile({
              filePath: file.tempFilePath,
              encoding: "base64",
              success: (r) => resolve({ data: `data:${mime};base64,${r.data}` }),
              fail: () => resolve(null)
            });
          })
        );
        Promise.all(pending).then((uploaded) => {
          const valid = uploaded.filter(Boolean);
          if (!valid.length) return;
          const images = [...this.data.images, ...valid].slice(0, 3);
          this.setData({
            images,
            canSend: Boolean(this.data.query.trim() || images.length)
          });
        });
      },
      fail: (err) => {
        const msg = (err && err.errMsg) || "";
        // 用户主动取消相册/相机属于正常操作，不弹错误提示
        if (/cancel/i.test(msg)) return;
        console.warn("[chooseMedia] failed", msg);
        wx.showModal({
          title: "选择图片失败",
          content: msg || "无法打开相册/相机",
          showCancel: false
        });
      }
    });
  },

  async pickMedia() {
    try {
      await this.ensureMediaPermission();
      this.callChooseMedia();
    } catch (err) {
      const msg = (err && err.errMsg) || "授权失败";
      // 用户取消隐私授权/选图，不弹错误提示
      if (/cancel/i.test(msg)) return;
      console.warn("[chooseMedia] authorize", msg);
      if (/deny|reject|permission/i.test(msg)) {
        wx.showModal({
          title: "权限不足",
          content: "请在设置中允许访问相册和相机",
          confirmText: "去设置",
          success: (res) => {
            if (res.confirm) wx.openSetting();
          }
        });
      } else {
        wx.showModal({ title: "选择图片失败", content: msg, showCancel: false });
      }
    }
  },

  removeImage(event) {
    const idx = Number(event.currentTarget.dataset.index);
    const images = this.data.images.filter((_, i) => i !== idx);
    this.setData({ images, canSend: Boolean(this.data.query.trim() || images.length) });
  },

  toggleHistory() {
    const open = !this.data.historyOpen;
    // 打开历史记录属于需登录操作：未登录先弹登录，不展开面板。
    if (open && !requireLogin()) {
      return;
    }
    this.setData({ historyOpen: open });
    if (open) {
      this.loadSessions();
    }
  },

  closeHistory() {
    this.setData({ historyOpen: false, activeMenuId: "", menuUp: false, menuStyle: "" });
  },

  noop() {},

  async loadSessions() {
    // 未登录不强制拉取历史列表，留空即可，避免一进页面就弹登录。
    if (!isLoggedIn()) {
      this.setData({ sessions: [], sessionGroups: [] });
      return;
    }
    try {
      const response = await listSessions(1, 50);
      const prevSelected = this.data.sessions.reduce((map, item) => {
        map[item.id] = Boolean(item.selected);
        return map;
      }, {});
      const sessions = normalizeSessions(response).map((item) => ({
        id: item.id,
        title: item.title || item.name || t("sessionsEmpty"),
        isPinned: Boolean(item.is_pinned),
        selected: Boolean(prevSelected[item.id]),
        updatedAt: item.updated_at || "",
        createdAt: item.created_at || ""
      }));
      this.setData({ sessions, sessionGroups: buildSessionGroups(sessions) });
    } catch (error) {
      // 列表加载失败不阻塞问答页
    }
  },

  // 登录弹层成功回调：刷新历史会话列表。
  onLoggedIn() {
    this.loadSessions();
  },

  // 把当前页的登录弹层注册为全局属主，tabBar 切换后仍由可见页弹出。
  bindLoginSheet() {
    const sheet = this.selectComponent("#loginSheet");
    if (sheet) {
      getApp().showLoginSheet = () => sheet.open();
    }
    const privacy = this.selectComponent("#privacyModal");
    if (privacy) {
      privacy.register();
    }
  },

  openHistorySession(event) {
    const id = event.currentTarget.dataset.id;
    if (!id) {
      return;
    }
    this.closeHistory();
    this.openSession(id);
  },

  onHistoryItemTap(event) {
    const id = event.currentTarget.dataset.id;
    if (this.data.batchMode) {
      this.toggleBatchSelect(event);
      return;
    }
    this.openHistorySession(event);
  },

  onToggleMenu(event) {
    const id = event.currentTarget.dataset.id;
    if (this.data.activeMenuId === id) {
      this.closeMenu();
      return;
    }
    const flat = [];
    this.data.sessionGroups.forEach((g) => g.items.forEach((s) => flat.push(s)));
    const idx = flat.findIndex((item) => item.id === id);
    const query = wx.createSelectorQuery().in(this);
    query.selectAll(".history-more").boundingClientRect();
    query.exec((res) => {
      const more = res[0] || [];
      const rect = more[idx];
      const sys = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const winW = sys.windowWidth;
      const winH = sys.windowHeight;
      const rpx = winW / 750;
      const menuH = 320 * rpx;
      let style = "";
      let menuUp = false;
      if (rect) {
        const right = winW - rect.right;
        const below = winH - rect.bottom;
        const above = rect.top;
        if (below >= menuH) {
          style = `right:${right}px;top:${rect.bottom}px;`;
        } else if (above >= menuH) {
          menuUp = true;
          style = `right:${right}px;bottom:${winH - rect.top}px;`;
        } else {
          style = `right:${right}px;top:${Math.max(8, winH - menuH - 8)}px;`;
        }
      }
      this.setData({ activeMenuId: id, menuUp, menuStyle: style });
    });
  },

  closeMenu() {
    this.setData({ activeMenuId: "", menuUp: false, menuStyle: "" });
  },

  onMenuAction(event) {
    const { id, action } = event.currentTarget.dataset;
    this.closeMenu();
    const target = this.data.sessions.find((item) => item.id === id);
    if (!target) return;
    if (action === "pin" || action === "unpin") {
      this.togglePinSession(target, action === "pin");
    } else if (action === "rename") {
      this.renameSessionById(target);
    } else if (action === "clearMessages") {
      this.clearMessagesById(target);
    } else if (action === "batchManage") {
      this.enterBatchMode();
    } else if (action === "delete") {
      this.deleteSessionById(target);
    }
  },

  async togglePinSession(target, pin) {
    try {
      if (pin) {
        await pinSession(target.id);
      } else {
        await unpinSession(target.id);
      }
      const sessions = this.data.sessions.map((item) =>
        item.id === target.id ? { ...item, isPinned: pin } : item
      );
      this.setData({ sessions, sessionGroups: buildSessionGroups(sessions) });
    } catch (error) {
      wx.showToast({ title: t("pinFailed"), icon: "none" });
    }
  },

  renameSessionById(target) {
    wx.showModal({
      title: t("renameTitle"),
      editable: true,
      placeholderText: t("renamePlaceholder"),
      content: target.title,
      success: async (res) => {
        if (!res.confirm) {
          return;
        }
        const title = (res.content || "").trim();
        if (!title) {
          return;
        }
        try {
          await renameSession(target.id, title);
          const sessions = this.data.sessions.map((item) =>
            item.id === target.id ? { ...item, title } : item
          );
          this.setData({ sessions, sessionGroups: buildSessionGroups(sessions) });
          if (this.data.sessionId === target.id) {
            this.setData({ chatTitle: title, currentTitle: title });
          }
        } catch (error) {
          wx.showToast({ title: t("renameFailed"), icon: "none" });
        }
      }
    });
  },

  clearMessagesById(target) {
    wx.showModal({
      title: t("clearMessages"),
      content: t("clearMessagesConfirm"),
      success: async (res) => {
        if (!res.confirm) return;
        try {
          await clearSessionMessages(target.id);
          if (this.data.sessionId === target.id) {
            this.setData({ messages: [], lastQuery: "" });
          }
          wx.showToast({ title: t("clearMessagesSuccess"), icon: "success" });
        } catch (error) {
          wx.showToast({ title: t("clearMessagesFailed"), icon: "none" });
        }
      }
    });
  },

  deleteSessionById(target) {
    wx.showModal({
      title: t("deleteSessionText"),
      content: t("deleteSessionConfirm"),
      confirmColor: "#d92d20",
      success: async (res) => {
        if (!res.confirm) {
          return;
        }
        try {
          await deleteSession(target.id);
          const sessions = this.data.sessions.filter((item) => item.id !== target.id);
          this.setData({ sessions, sessionGroups: buildSessionGroups(sessions) });
          if (this.data.sessionId === target.id) {
            this.newChat();
          }
          wx.showToast({ title: t("sessionDeleted"), icon: "success" });
        } catch (error) {
          wx.showToast({ title: t("deleteFailed"), icon: "none" });
        }
      }
    });
  },

  enterBatchMode() {
    const sessions = this.data.sessions.map((item) => ({ ...item, selected: false }));
    this.setData({ batchMode: true, batchSelected: [], sessions, activeMenuId: "", menuUp: false, menuStyle: "" });
  },

  exitBatchMode() {
    // 退出多选时同步清掉列表项的 selected，否则 history-item 的选中底色会残留。
    const sessions = this.data.sessions.map((item) => ({ ...item, selected: false }));
    this.setData({
      batchMode: false,
      batchSelected: [],
      sessions,
      sessionGroups: buildSessionGroups(sessions)
    });
  },

  toggleBatchSelect(event) {
    const id = event.currentTarget.dataset.id;
    const selected = [...this.data.batchSelected];
    const idx = selected.indexOf(id);
    if (idx >= 0) {
      selected.splice(idx, 1);
    } else {
      selected.push(id);
    }
    const sessions = this.data.sessions.map((item) => ({
      ...item,
      selected: selected.includes(item.id)
    }));
    this.setData({
      batchSelected: selected,
      sessions,
      sessionGroups: buildSessionGroups(sessions)
    });
  },

  toggleSelectAll() {
    const sessions = this.data.sessions;
    const allIds = sessions.map((item) => item.id);
    const validSelected = this.data.batchSelected.filter((id) => allIds.includes(id));
    const allSelected = allIds.length > 0 && validSelected.length === allIds.length;
    const next = allSelected ? [] : allIds.slice();
    const nextSessions = sessions.map((item) => ({
      ...item,
      selected: next.includes(item.id)
    }));
    this.setData({
      batchSelected: next,
      sessions: nextSessions,
      sessionGroups: buildSessionGroups(nextSessions)
    });
  },

  async batchDelete() {
    const ids = this.data.batchSelected;
    if (!ids.length) return;
    wx.showModal({
      title: t("batchDelete"),
      content: t("batchDeleteConfirm", { count: ids.length }),
      confirmColor: "#d92d20",
      success: async (res) => {
        if (!res.confirm) return;
        try {
          await batchDeleteSessions(ids);
          const sessions = this.data.sessions
            .filter((item) => !ids.includes(item.id))
            .map((item) => ({ ...item, selected: false }));
          this.setData({
            sessions,
            sessionGroups: buildSessionGroups(sessions),
            batchSelected: [],
            batchMode: false
          });
          if (ids.includes(this.data.sessionId)) {
            this.newChat();
          }
          wx.showToast({ title: t("batchDeleteSuccess"), icon: "success" });
        } catch (error) {
          wx.showToast({ title: t("batchDeleteFailed"), icon: "none" });
        }
      }
    });
  },

  newChat() {
    this.abortStream();
    this.setData({
      sessionId: "",
      messages: [],
      query: "",
      loading: false,
      streaming: false,
      scrollToId: "",
      stickToBottom: true,
      hasMoreHistory: false,
      loadingOlder: false,
      lastQuery: "",
      currentTitle: "",
      images: []
    });
    this._oldestCursor = "";
    this._loadingOlder = false;
    this._olderLoadArmedAt = 0;
  },

  scrollToBottom() {
    this.setData({ scrollTop: 999999 });
  },

  async openSession(sessionId) {
    if (!sessionId) {
      return;
    }
    // 打开历史会话属于需登录操作：未登录先弹登录，不进入会话。
    if (!requireLogin()) {
      return;
    }
    this.abortStream();
    const target = this.data.sessions.find((item) => item.id === sessionId);
    this._oldestCursor = "";
    this._loadingOlder = false;
    this.setData({
      sessionId,
      loading: true,
      hasMoreHistory: false,
      loadingOlder: false,
      currentTitle: (target && target.title) || ""
    });
    try {
      // 首屏只取最新 3 轮（多取一点用于确定轮次边界和是否还有更早消息）。
      const response = await loadMessages(sessionId, INITIAL_FETCH_LIMIT);
      // 打开会话期间用户可能已切走，丢弃过期响应，避免串会话。
      if (this.data.sessionId !== sessionId) {
        return;
      }
      const raw = normalizeMessageList(response);
      const visibleStart = latestRoundsStartIndex(raw, INITIAL_VISIBLE_ROUNDS);
      const visibleRaw = raw.slice(visibleStart);
      const messages = visibleRaw.map(toViewMessage);
      const hasMoreHistory = visibleStart > 0 || raw.length >= INITIAL_FETCH_LIMIT;
      this._oldestCursor = visibleRaw.length ? visibleRaw[0].created_at || "" : "";
      // 打开后短时间内禁止顶部懒加载，避免首屏滚动到底部的过程误触发。
      this._olderLoadArmedAt = Date.now() + 600;
      this._fillLoop = 0;
      this.setData({
        messages,
        hasMoreHistory: hasMoreHistory && Boolean(this._oldestCursor),
        scrollToId: "",
        scrollTop: 0,
        stickToBottom: true
      }, () => {
        setTimeout(() => this.scrollToBottom(), 200);
        setTimeout(() => this.scrollToBottom(), 450);
        setTimeout(() => this.fillViewportIfNeeded(sessionId), 500);
      });
      this.resolveMessageImages(messages);
    } catch (error) {
      wx.showModal({
        title: t("loadHistoryFailed"),
        content: (error && error.message) || "",
        showCancel: false
      });
    } finally {
      this.setData({ loading: false });
    }
  },

  // 向上滚动触发懒加载：按游标（当前最早一条消息的 created_at）向前取一批更早消息，
  // 前置到列表并补偿 scrollTop，用户视觉位置不跳动。
  async loadOlderMessages() {
    const sessionId = this.data.sessionId;
    const cursor = this._oldestCursor;
    if (!sessionId || !cursor || !this.data.hasMoreHistory) {
      return;
    }
    if (this._loadingOlder || this.data.loadingOlder) {
      return;
    }
    this._loadingOlder = true;
    this.setData({ loadingOlder: true });
    const prevMetrics = this._scrollMetrics || { scrollTop: 0, scrollHeight: 0 };
    try {
      const response = await loadMessages(sessionId, OLDER_FETCH_LIMIT, cursor);
      if (this.data.sessionId !== sessionId) {
        return;
      }
      const raw = normalizeMessageList(response);
      if (!raw.length) {
        this._oldestCursor = "";
        this.setData({ hasMoreHistory: false });
        return;
      }
      const olderMessages = raw.map(toViewMessage);
      const current = Array.isArray(this.data.messages) ? this.data.messages : [];
      const merged = [...olderMessages, ...current];
      const earliest = raw[0];
      this._oldestCursor = (earliest && earliest.created_at) || "";
      const hasMoreHistory = raw.length >= OLDER_FETCH_LIMIT && Boolean(this._oldestCursor);
      // 插入并补偿滚动位置期间不重复触发，防止连续拉取。
      this._olderLoadArmedAt = Date.now() + 400;
      this.setData({
        messages: merged,
        hasMoreHistory,
        scrollTop: prevMetrics.scrollTop
      }, () => {
        // 渲染完成后按新增内容高度补偿 scrollTop，保持当前阅读位置。
        wx.createSelectorQuery().in(this)
          .select(".message-scroll")
          .fields({ scrollOffset: true })
          .exec((res) => {
            const info = res && res[0];
            if (!info || this.data.sessionId !== sessionId) {
              return;
            }
            const delta = info.scrollHeight - prevMetrics.scrollHeight;
            if (delta > 0) {
              this.setData({ scrollTop: prevMetrics.scrollTop + delta });
            }
            this.fillViewportIfNeeded(sessionId);
          });
      });
      this.resolveMessageImages(olderMessages);
    } catch (error) {
      // 懒加载失败保留当前位置，下次滚动到顶部可重试。
    } finally {
      this._loadingOlder = false;
      this.setData({ loadingOlder: false });
    }
  },

  // 若首批消息不足以撑满屏幕（无法滚动），自动再取一批更早消息，直到可滚动或没有更早记录。
  fillViewportIfNeeded(sessionId) {
    if (!sessionId || this.data.sessionId !== sessionId || !this.data.hasMoreHistory) {
      return;
    }
    if ((this._fillLoop || 0) >= 8) {
      return;
    }
    wx.createSelectorQuery().in(this)
      .select(".message-scroll")
      .fields({ size: true, scrollOffset: true })
      .exec((res) => {
        const info = res && res[0];
        if (!info || this.data.sessionId !== sessionId || !this.data.hasMoreHistory) {
          return;
        }
        if (info.scrollHeight <= info.height + 2) {
          this._fillLoop = (this._fillLoop || 0) + 1;
          this.loadOlderMessages();
        }
      });
  },

  // 不可变更新某条消息里的某张图片状态，整体写回 messages。
  // 避免使用 messages.x.imageList.y.xxx 深层数字路径 setData——
  // 该写法在部分基础库会把 messages 数组退化成普通对象，导致列表整体不渲染。
  patchMessageImage(messageId, imgIndex, patch) {
    const col = Number(imgIndex);
    if (!messageId || !Number.isInteger(col) || col < 0) return;
    const current = Array.isArray(this.data.messages) ? this.data.messages : [];
    const row = current.findIndex((item) => item && item.id === messageId);
    if (row < 0) return;
    const msg = current[row];
    if (!msg || !Array.isArray(msg.imageList) || !msg.imageList[col]) return;
    const messages = current.slice();
    const imageList = msg.imageList.slice();
    imageList[col] = { ...imageList[col], ...patch };
    messages[row] = { ...msg, imageList };
    this.setData({ messages });
  },

  // 异步把历史消息里的图片句柄下载为本地临时路径并回填气泡；失败标记失败占位。
  // 全部按消息 id 定位回写，异步回调回来时即使已切换会话也不会写错消息。
  resolveMessageImages(messages) {
    messages.forEach((msg) => {
      if (!msg.imageList || !msg.imageList.length) return;
      const sessionId = msg.sessionId || this.data.sessionId;
      const messageId = msg.messageId;
      if (!sessionId || !messageId) return;
      msg.imageList.forEach((img, idx) => {
        fetchMessageImage(sessionId, messageId, img.handle).then((localPath) => {
          if (localPath) {
            this.patchMessageImage(msg.id, idx, { localPath, failed: false });
          } else {
            this.patchMessageImage(msg.id, idx, { failed: true });
          }
        }).catch(() => {
          this.patchMessageImage(msg.id, idx, { failed: true });
        });
      });
    });
  },

  // 点击气泡图片全屏预览，支持当前消息内多图左右切换。
  onPreviewImage(event) {
    const { url, list } = event.currentTarget.dataset;
    const urls = (list || []).map((img) => img && img.localPath).filter(Boolean);
    if (!urls.length) return;
    wx.previewImage({ current: url, urls });
  },

  onImageError(event) {
    const { id, idx, url } = event.currentTarget.dataset;
    console.warn("[msg-img] image load failed", url);
    if (!id || idx === undefined || idx === null) return;
    this.patchMessageImage(id, idx, { failed: true });
  },

  async ensureSession() {
    if (this.data.sessionId) {
      return this.data.sessionId;
    }

    const settings = getSettings();
    const response = await createSession(settings.selectedKnowledgeBaseId);
    const sessionId = response && response.data ? response.data.id : response.id;
    if (!sessionId) {
      throw new Error(t("sessionIdMissing"));
    }
    this.setData({ sessionId });
    return sessionId;
  },

  appendMessage(message) {
    const id = `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const withHtml = {
      ...message,
      id
    };
    if (typeof withHtml.content === "string" && !withHtml.isUser) {
      withHtml.html = withHtml.content.trim()
        ? renderMarkdown(withHtml.content)
        : "";
    }
    const current = Array.isArray(this.data.messages) ? this.data.messages : [];
    const next = [...current, withHtml];
    const patch = { messages: next };
    if (this.data.stickToBottom) {
      patch.scrollTop = 999999;
    }
    this.setData(patch);
    return id;
  },

  updateMessage(id, patch) {
    const nextPatch = { ...patch };
    const current = Array.isArray(this.data.messages) ? this.data.messages : [];
    if (typeof patch.content === "string") {
      const target = current.find((item) => item.id === id);
      if (target && !target.isUser) {
        nextPatch.html = patch.content.trim()
          ? renderMarkdown(patch.content)
          : "";
      }
    }
    const messages = current.map((item) =>
      item.id === id ? { ...item, ...nextPatch } : item
    );
    const next = { messages };
    if (this.data.stickToBottom) {
      next.scrollTop = 999999;
    }
    this.setData(next);
  },

  onMessageScroll(e) {
    const { scrollTop, scrollHeight } = e.detail;
    this._scrollMetrics = { scrollTop: scrollTop || 0, scrollHeight: scrollHeight || 0 };
    if (
      typeof scrollTop === "number" &&
      scrollTop <= LAZY_LOAD_TOP_THRESHOLD &&
      this.data.hasMoreHistory &&
      Date.now() >= (this._olderLoadArmedAt || 0)
    ) {
      this.loadOlderMessages();
    }
    const ensureHeight = () => {
      if (this.data.scrollViewHeight > 0) {
        return Promise.resolve(this.data.scrollViewHeight);
      }
      return new Promise((resolve) => {
        wx.createSelectorQuery().in(this)
          .select(".message-scroll")
          .boundingClientRect((rect) => {
            const h = rect ? rect.height : 0;
            this.setData({ scrollViewHeight: h });
            resolve(h);
          })
          .exec();
      });
    };
    ensureHeight().then((height) => {
      const nearBottom = height > 0 && scrollHeight - scrollTop - height <= 100;
      if (nearBottom !== this.data.stickToBottom) {
        this.setData({ stickToBottom: nearBottom });
      }
    });
  },

  abortStream() {
    this.aborted = true;
    const sessionId = this.data.sessionId;
    const messageId = this.assistantMessageId;
    if (sessionId && messageId) {
      stopSession(sessionId, messageId).catch((err) => {
        console.error("[stop] notify backend failed", err);
      });
    }
    if (this.streamTask && typeof this.streamTask.abort === "function") {
      this.streamTask.abort();
    }
    this.streamTask = null;
    this.parser = null;
    this.assistantMessageId = "";
    const current = Array.isArray(this.data.messages) ? this.data.messages : [];
    const messages = current.map((item) =>
      item.pending ? { ...item, pending: false } : item
    );
    this.setData({ messages, loading: false, streaming: false });
  },

  onSendOrStop() {
    if (this.data.streaming) {
      this.abortStream();
      return;
    }
    this.ask();
  },

  async copyMessage(event) {
    const id = event.currentTarget.dataset.id;
    const current = Array.isArray(this.data.messages) ? this.data.messages : [];
    const msg = current.find((item) => item.id === id);
    if (!msg) {
      return;
    }
    let text = String(msg.content || "");
    if (!text.trim() && msg.html) {
      text = stripHtml(msg.html);
    }
    if (!text.trim()) {
      wx.showToast({ title: "暂无内容可复制", icon: "none" });
      return;
    }
    try {
      if (typeof wx.requirePrivacyAuthorize === "function") {
        await wx.requirePrivacyAuthorize({});
      }
    } catch (err) {
      console.warn("[copy] privacy authorize", err && err.errMsg);
    }
    wx.setClipboardData({
      data: String(text),
      fail: (err) => {
        const reason = (err && err.errMsg) || "unknown";
        console.warn("[copy] clipboard failed", reason, "len=", text.length);
        wx.showModal({ title: "复制失败", content: reason, showCancel: false });
      }
    });
  },

  async ask() {
    const query = this.data.query.trim();
    if ((!query && this.data.images.length === 0) || this.data.loading) {
      return;
    }
    await this.sendMessage(query);
  },

  // 复制按钮旁的刷新图标：把该回答对应的原始问题重新发送一遍（追加新一轮问答）。
  async resendMessage(event) {
    if (this.data.loading || this.data.streaming) {
      return;
    }
    const id = event.currentTarget.dataset.id;
    const current = Array.isArray(this.data.messages) ? this.data.messages : [];
    const index = current.findIndex((item) => item.id === id);
    if (index < 0) {
      return;
    }
    let query = "";
    for (let i = index - 1; i >= 0; i -= 1) {
      if (current[i] && current[i].isUser) {
        query = String(current[i].content || "").trim();
        break;
      }
    }
    if (!query) {
      return;
    }
    await this.sendMessage(query, { resend: true });
  },

  async sendMessage(query, options = {}) {
    this.aborted = false;
    if (!requireLogin()) {
      return;
    }
    try {
      await ensureLogin();
    } catch (error) {
      wx.showModal({
        title: t("loginRequired"),
        content: (error && error.message) || "",
        showCancel: false
      });
      return;
    }

    const settings = getSettings();
    // 重新发送时不使用、也不清空输入框里尚未发送的图片。
    const pendingImages = options.resend ? [] : this.data.images;

    this.setData({
      query: options.resend ? this.data.query : "",
      canSend: false,
      loading: true,
      streaming: true,
      stickToBottom: true,
      lastQuery: query,
      images: options.resend ? this.data.images : []
    });

    let userMessageId = "";
    let assistantMessageId = "";

    // 无论普通发送还是重新发送，都先显示用户问题，保证与后面的回答配对。
    userMessageId = this.appendMessage({
      role: "user",
      isUser: true,
      content: query,
      error: false,
      pending: false,
      imageList: pendingImages.map((img) => ({
        handle: "",
        localPath: (img && img.data) || ""
      }))
    });

    assistantMessageId = this.appendMessage({
      role: "assistant",
      isUser: false,
      content: "",
      error: false,
      pending: true
    });
    this.assistantMessageId = assistantMessageId;

    let answer = "";
    let streamError = "";

    try {
      const sessionId = await this.ensureSession();
      this.parser = createSSEParser((event) => {
        if (this.aborted) {
          return;
        }
        const extracted = extractStreamEvent(event);
        if (!extracted) {
          return;
        }
        if (extracted.assistantId) {
          this.assistantMessageId = extracted.assistantId;
        }
        if (extracted.kind === "error") {
          // 不在流回调里抛异常（同步回调抛出的错误传不回 sendMessage 的 catch），
          // 先记下后端返回的错误信息，流结束后展示给用户。
          streamError = String(extracted.content || "").trim();
          return;
        }
        // 仅累积最终答案；思考过程与工具步骤不在小程序展示。
        if (extracted.kind === "answer" && extracted.content) {
          answer += extracted.content;
          this.updateMessage(assistantMessageId, {
            content: answer,
            pending: false
          });
        }
      });

      const stream = streamKnowledgeChat(
        sessionId,
        query,
        settings.selectedKnowledgeBaseId,
        {
          onChunk: (chunk) => {
            if (this.aborted || !this.parser) {
              return;
            }
            this.parser.feed(chunk);
          }
        },
        pendingImages
      );
      this.streamTask = stream;

      const rawResponse = await stream.promise;
      this.parser.flush();

      if (!answer && typeof rawResponse === "string") {
        answer = collectAnswerFromSSE(rawResponse);
      }

      if (!answer) {
        answer = typeof rawResponse === "string" ? rawResponse : "";
      }

      if (streamError) {
        const content = answer.trim() ? `${answer}\n\n${streamError}` : streamError;
        this.updateMessage(assistantMessageId, {
          content,
          pending: false,
          error: true
        });
      } else {
        this.updateMessage(assistantMessageId, {
          content: answer || t("answerFailed"),
          pending: false,
          error: !answer
        });
      }
    } catch (error) {
      if (this.aborted) {
        this.updateMessage(assistantMessageId, {
          content: answer,
          pending: false,
          error: false
        });
      } else {
        // 优先展示后端错误信息；没有时再退回请求层错误或通用文案。
        const message =
          streamError || (error && error.message) || t("answerFailed");
        const content = answer.trim() && !answer.includes(message)
          ? `${answer}\n\n${message}`
          : message;
        this.updateMessage(assistantMessageId, {
          content,
          pending: false,
          error: true
        });
      }

      if (!this.aborted && error && error.code === "AUTH_REQUIRED") {
        // request 层已自动跳转登录页，这里不再重复弹窗
      }
    } finally {
      this.streamTask = null;
      this.parser = null;
      this.assistantMessageId = "";
      this.setData({ loading: false, streaming: false });
    }
  }
});
