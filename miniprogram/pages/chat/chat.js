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
// 流式回答的渲染节流间隔：answer 增量只积累文本，定时统一渲染一次，避免每帧全量重绘拖死主线程。
const STREAM_RENDER_INTERVAL = 120;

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

// 消息时间展示格式：12月22日 23:59:30
function formatMessageTime(value) {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  const second = String(date.getSeconds()).padStart(2, "0");
  return `${month}月${day}日 ${hour}:${minute}:${second}`;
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
  // 发送用 created_at；回答用 updated_at（后端 completeAssistantMessage 落库时写入的完成时间），
  // 未完成的回答不显示时间，避免把提问时刻误当成回答时间。
  const timeText = isUser
    ? formatMessageTime(message.created_at || "")
    : message.is_completed === false
      ? ""
      : formatMessageTime(message.updated_at || message.created_at || "");
  return {
    id: message.id || `history-${index}`,
    role,
    isUser,
    content,
    html: isUser ? "" : renderMarkdown(content),
    sessionId: message.session_id || "",
    messageId: message.id || "",
    createdAt: message.created_at || "",
    timeText,
    imageList,
    error: false,
    pending: false,
    // 生成中的占位回答：is_completed=false，用于切回正在生成的会话时认领占位气泡。
    completed: message.is_completed !== false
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
    loadingHistory: false,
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
    historyScrollIntoView: "",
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

  pendingSessionId: "",
  // 每个会话各自独立的流式生成任务（key = sessionId）：切换会话不中止，后台继续累积答案。
  jobs: {},
  // 已生成完成但用户尚未点开查看的会话，列表上显示未读圆点。
  unreadSessions: {},

  applyI18n() {
    this.setData(buildViewModel());
  },

  onLoad(options = {}) {
    this.jobs = {};
    this.unreadSessions = {};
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
    this.abortAllStreams();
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
    this.setData({ historyOpen: open, historyScrollIntoView: "" });
    if (open) {
      this.loadSessions();
      this.scrollToActiveHistory();
    }
  },

  closeHistory() {
    this.setData({ historyOpen: false, historyScrollIntoView: "", activeMenuId: "", menuUp: false, menuStyle: "" });
  },

  // 当前会话在长列表中定位：等抽屉展开/列表渲染后再滚动到对应项。
  scrollToActiveHistory() {
    const id = this.data.sessionId;
    if (!id) {
      return;
    }
    setTimeout(() => {
      if (!this.data.historyOpen) {
        return;
      }
      this.setData({ historyScrollIntoView: "" }, () => {
        this.setData({ historyScrollIntoView: `hist-${id}` });
      });
    }, 80);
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
        createdAt: item.created_at || "",
        running: Boolean(this.jobs && this.jobs[item.id]),
        unread: Boolean(this.unreadSessions && this.unreadSessions[item.id])
      }));
      this.setData({ sessions, sessionGroups: buildSessionGroups(sessions) });
      if (this.data.historyOpen) {
        this.scrollToActiveHistory();
      }
    } catch (error) {
      // 列表加载失败不阻塞问答页
    }
  },

  // 生成任务开始/结束、会话被查看后，同步列表上的 loading 与未读圆点。
  syncSessionBadges() {
    const sessions = (this.data.sessions || []).map((item) => ({
      ...item,
      running: Boolean(this.jobs && this.jobs[item.id]),
      unread: Boolean(this.unreadSessions && this.unreadSessions[item.id])
    }));
    this.setData({ sessions, sessionGroups: buildSessionGroups(sessions) });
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
          this.abortJob(target.id);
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
          // 删掉的会话若仍在后台生成，一并停掉，避免任务继续写已删除的数据。
          this.abortJob(target.id);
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
          ids.forEach((id) => this.abortJob(id));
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
    this.setData({
      sessionId: "",
      messages: [],
      query: "",
      loading: false,
      loadingHistory: false,
      streaming: false,
      scrollToId: "",
      stickToBottom: true,
      hasMoreHistory: false,
      loadingOlder: false,
      lastQuery: "",
      currentTitle: "",
      images: [],
      historyOpen: false,
      activeMenuId: "",
      menuUp: false,
      menuStyle: ""
    });
    this._oldestCursor = "";
    this._loadingOlder = false;
    this._olderLoadArmedAt = 0;
  },

  // 切回一个仍在生成（或刚生成了答案）的会话时，把后台任务的答案挂到对应的助手气泡上。
  attachJobToMessages(job, messages) {
    const content = job.answer || "";
    const html = content.trim() ? renderMarkdown(content) : "";
    const pending = !job.finished && !content.trim();
    let index = -1;
    // 1) 优先按后端 assistant message id 匹配
    if (job.assistantMessageId) {
      index = messages.findIndex(
        (m) => !m.isUser && m.messageId && m.messageId === job.assistantMessageId
      );
    }
    // 2) 其次认领最后一条尚未完成的占位回答（is_completed=false 或内容为空）
    if (index < 0) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const m = messages[i];
        if (m.isUser) {
          break;
        }
        if (m.completed === false || !String(m.content || "").trim()) {
          index = i;
        }
        break;
      }
    }
    if (index >= 0) {
      const target = messages[index];
      // 接管后沿用该气泡的 id，后台 chunk 继续回写时按当前 messages 就能定位。
      job.localAssistantId = target.id;
      messages[index] = {
        ...target,
        content,
        html,
        pending,
        error: Boolean(job.error),
        timeText: job.finished ? formatMessageTime(new Date()) : ""
      };
      return;
    }
    // 3) 历史里还没落库本轮消息：按后台任务补上用户问题和助手气泡
    const last = messages[messages.length - 1];
    const queryText = String(job.query || "").trim();
    if (!last || !last.isUser || String(last.content || "").trim() !== queryText) {
      const userMsg = this.buildLocalMessage({
        role: "user",
        isUser: true,
        content: job.query || "",
        error: false,
        pending: false,
        sessionId: job.sessionId,
        imageList: []
      });
      job.localUserId = userMsg.id;
      messages.push(userMsg);
    }
    const assistantMsg = this.buildLocalMessage({
      role: "assistant",
      isUser: false,
      content,
      error: Boolean(job.error),
      pending,
      timeText: job.finished ? formatMessageTime(new Date()) : "",
      sessionId: job.sessionId,
      messageId: job.assistantMessageId || ""
    });
    job.localAssistantId = assistantMsg.id;
    messages.push(assistantMsg);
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
    // 切换会话不中止任何正在生成的回答：后台任务按 sessionId 独立运行。
    const target = this.data.sessions.find((item) => item.id === sessionId);
    const job = this.jobs ? this.jobs[sessionId] : null;
    // 用户点开会话即视为已查看，清掉未读圆点。
    if (this.unreadSessions && this.unreadSessions[sessionId]) {
      delete this.unreadSessions[sessionId];
      this.syncSessionBadges();
    }
    this._oldestCursor = "";
    this._loadingOlder = false;
    this.setData({
      sessionId,
      loadingHistory: true,
      loading: false,
      streaming: Boolean(job && !job.finished),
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
      // 该会话仍有后台生成任务：把已生成的答案挂回占位气泡，后续 chunk 继续写入。
      if (job) {
        this.attachJobToMessages(job, messages);
      }
      const hasMoreHistory = visibleStart > 0 || raw.length >= INITIAL_FETCH_LIMIT;
      this._oldestCursor = visibleRaw.length ? visibleRaw[0].created_at || "" : "";
      // 打开后短时间内禁止顶部懒加载，避免首屏滚动到底部的过程误触发。
      this._olderLoadArmedAt = Date.now() + 600;
      this._fillLoop = 0;
      this.setData({
        messages,
        streaming: Boolean(this.jobs && this.jobs[sessionId]),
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
      this.setData({ loadingHistory: false });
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
    // 创建期间用户可能已切到别的会话，此时不再覆盖当前会话。
    if (!this.data.sessionId) {
      this.setData({ sessionId });
    }
    return sessionId;
  },

  buildLocalMessage(message) {
    const id = `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const createdAt = message.createdAt || new Date().toISOString();
    const isUser = Boolean(message.isUser);
    // 回答进行中不显示时间，等流结束/中断拿到完成时刻再补 timeText。
    const timeText =
      message.timeText !== undefined
        ? message.timeText
        : isUser
          ? formatMessageTime(createdAt)
          : "";
    const withHtml = {
      ...message,
      id,
      createdAt,
      timeText
    };
    if (typeof withHtml.content === "string" && !withHtml.isUser) {
      withHtml.html = withHtml.content.trim()
        ? renderMarkdown(withHtml.content)
        : "";
    }
    return withHtml;
  },

  appendMessage(message) {
    const withHtml = this.buildLocalMessage(message);
    const current = Array.isArray(this.data.messages) ? this.data.messages : [];
    const next = [...current, withHtml];
    const patch = { messages: next };
    if (this.data.stickToBottom) {
      patch.scrollTop = 999999;
    }
    this.setData(patch);
    return withHtml.id;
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

  // ---- 会话级流式任务管理 ----
  // 每个会话的生成任务相互独立：切换到其他会话不终止它，后台继续累积答案并写回自己的会话。

  clearJobTimer(job) {
    if (job && job.renderTimer) {
      clearTimeout(job.renderTimer);
      job.renderTimer = null;
    }
  },

  createStreamJob(sessionId, query, localAssistantId) {
    return {
      sessionId,
      query: query || "",
      localUserId: "",
      localAssistantId: localAssistantId || "",
      assistantMessageId: "",
      answer: "",
      streamError: "",
      streamTask: null,
      parser: null,
      renderTimer: null,
      finished: false,
      aborted: false,
      error: false
    };
  },

  // 节流：答案增量只累加，按固定间隔统一更新一次当前会话的气泡显示。
  scheduleJobRender(job) {
    if (!job || job.renderTimer) {
      return;
    }
    if (this.jobs[job.sessionId] !== job) {
      return;
    }
    job.renderTimer = setTimeout(() => {
      job.renderTimer = null;
      this.renderJob(job);
    }, STREAM_RENDER_INTERVAL);
  },

  // 把后台任务当前累积的答案写到当前正在查看的会话气泡上；若用户看着别的会话则只累积不渲染。
  renderJob(job) {
    if (!job || this.data.sessionId !== job.sessionId) {
      return;
    }
    const current = Array.isArray(this.data.messages) ? this.data.messages : [];
    const index = current.findIndex((item) => item && item.id === job.localAssistantId);
    if (index < 0) {
      return;
    }
    const answer = job.answer || "";
    const html = answer.trim() ? renderMarkdown(answer) : "";
    const messages = current.slice();
    messages[index] = {
      ...current[index],
      content: answer,
      html,
      pending: !answer.trim(),
      error: false
    };
    const patch = { messages };
    if (this.data.stickToBottom) {
      patch.scrollTop = 999999;
    }
    this.setData(patch);
  },

  // 任务完成（正常/失败）：用户正在查看则写回气泡；不在该会话则标记未读圆点。
  finishJob(job, errorMessage) {
    if (!job || this.jobs[job.sessionId] !== job) {
      return;
    }
    this.clearJobTimer(job);
    const answer = job.answer || "";
    const errText = (errorMessage || job.streamError || "").trim();
    let content = answer;
    let isError = false;
    if (errText) {
      content = answer.trim() ? `${answer}\n\n${errText}` : errText;
      isError = true;
    }
    if (!content.trim()) {
      content = t("answerFailed");
      isError = true;
    }
    job.finished = true;
    job.error = isError;
    delete this.jobs[job.sessionId];

    if (this.data.sessionId === job.sessionId) {
      const current = Array.isArray(this.data.messages) ? this.data.messages : [];
      const index = current.findIndex((item) => item && item.id === job.localAssistantId);
      if (index >= 0) {
        const html = content.trim() ? renderMarkdown(content) : "";
        const messages = current.slice();
        messages[index] = {
          ...current[index],
          content,
          html,
          pending: false,
          error: isError,
          timeText: formatMessageTime(new Date())
        };
        const patch = { messages };
        if (this.data.stickToBottom) {
          patch.scrollTop = 999999;
        }
        this.setData(patch);
      }
      this.setData({ loading: false, streaming: false });
    } else {
      // 用户已离开该会话：回答已完成但未查看，列表显示未读圆点。
      this.unreadSessions[job.sessionId] = true;
    }
    this.syncSessionBadges();
  },

  // 用户主动停止某个会话的生成（只作用于指定会话，不影响其他会话的后台任务）。
  abortJob(sessionId) {
    const job = sessionId && this.jobs ? this.jobs[sessionId] : null;
    if (!job) {
      return;
    }
    job.aborted = true;
    this.clearJobTimer(job);
    if (sessionId && job.assistantMessageId) {
      stopSession(sessionId, job.assistantMessageId).catch((err) => {
        console.error("[stop] notify backend failed", err);
      });
    }
    if (job.streamTask && typeof job.streamTask.abort === "function") {
      job.streamTask.abort();
    }
    delete this.jobs[sessionId];
    if (this.data.sessionId === sessionId) {
      const current = Array.isArray(this.data.messages) ? this.data.messages : [];
      const answer = job.answer || "";
      const messages = current.map((item) => {
        if (item.id === job.localAssistantId) {
          return {
            ...item,
            content: answer || item.content,
            html: answer.trim() ? renderMarkdown(answer) : item.html,
            pending: false,
            timeText: item.timeText || formatMessageTime(new Date())
          };
        }
        return item.pending ? { ...item, pending: false } : item;
      });
      this.setData({ messages, loading: false, streaming: false });
    }
    this.syncSessionBadges();
  },

  abortStream() {
    this.abortJob(this.data.sessionId);
  },

  abortAllStreams() {
    Object.keys(this.jobs || {}).forEach((sid) => this.abortJob(sid));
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
    if ((!query && this.data.images.length === 0) || this.data.loading || this.data.loadingHistory) {
      return;
    }
    await this.sendMessage(query);
  },

  // 复制按钮旁的刷新图标：把该回答对应的原始问题重新发送一遍（追加新一轮问答）。
  async resendMessage(event) {
    if (this.data.loading || this.data.streaming || this.data.loadingHistory) {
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
    if (!requireLogin()) {
      return;
    }
    // 发送开始时所在的会话：等待登录期间若用户已切走，放弃本次发送，避免写进别的会话。
    const startSessionId = this.data.sessionId;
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
    if (this.data.sessionId !== startSessionId) {
      return;
    }
    // 当前会话已有正在生成的回答时不重复发起（发送按钮此时是停止按钮，这里兜底）。
    if (startSessionId && this.jobs[startSessionId]) {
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

    // 无论普通发送还是重新发送，都先显示用户问题，保证与后面的回答配对。
    const userMessageId = this.appendMessage({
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

    const assistantMessageId = this.appendMessage({
      role: "assistant",
      isUser: false,
      content: "",
      error: false,
      pending: true
    });

    // 新建会话：先创建会话再绑定任务；创建失败则撤回本轮气泡。
    let sessionId = startSessionId;
    if (!sessionId) {
      try {
        sessionId = await this.ensureSession();
      } catch (error) {
        const current = Array.isArray(this.data.messages) ? this.data.messages : [];
        const messages = current.filter(
          (item) => item.id !== userMessageId && item.id !== assistantMessageId
        );
        this.setData({ messages });
        if (this.data.sessionId === startSessionId) {
          this.setData({ loading: false, streaming: false });
        }
        wx.showToast({
          title: (error && error.message) || t("answerFailed"),
          icon: "none"
        });
        return;
      }
      // 创建期间用户已切到别的会话：撤回本轮气泡，放弃本轮发送。
      if (this.data.sessionId !== sessionId) {
        const current = Array.isArray(this.data.messages) ? this.data.messages : [];
        const messages = current.filter(
          (item) => item.id !== userMessageId && item.id !== assistantMessageId
        );
        this.setData({ messages });
        return;
      }
    }

    // 每个会话一个独立任务：切换会话后任务继续跑，完成后写回自己的会话。
    const job = this.createStreamJob(sessionId, query, assistantMessageId);
    job.localUserId = userMessageId;
    this.jobs[sessionId] = job;
    this.syncSessionBadges();

    try {
      job.parser = createSSEParser((event) => {
        if (job.aborted || this.jobs[job.sessionId] !== job) {
          return;
        }
        const extracted = extractStreamEvent(event);
        if (!extracted) {
          return;
        }
        if (extracted.assistantId) {
          job.assistantMessageId = extracted.assistantId;
        }
        if (extracted.kind === "error") {
          // 不在流回调里抛异常（同步回调抛出的错误传不回 sendMessage 的 catch），
          // 先记下后端返回的错误信息，流结束后展示给用户。
          job.streamError = String(extracted.content || "").trim();
          return;
        }
        // 仅累积最终答案；思考过程与工具步骤不在小程序展示。
        if (extracted.kind === "answer" && extracted.content) {
          job.answer += extracted.content;
          this.scheduleJobRender(job);
        }
      });

      const stream = streamKnowledgeChat(
        sessionId,
        query,
        settings.selectedKnowledgeBaseId,
        {
          onChunk: (chunk) => {
            if (job.aborted || this.jobs[job.sessionId] !== job || !job.parser) {
              return;
            }
            job.parser.feed(chunk);
          }
        },
        pendingImages
      );
      job.streamTask = stream;

      const rawResponse = await stream.promise;
      // 任务已被用户停止/替换：不再收尾。
      if (job.aborted || this.jobs[job.sessionId] !== job) {
        return;
      }
      job.parser.flush();
      if (!job.answer && typeof rawResponse === "string") {
        job.answer = collectAnswerFromSSE(rawResponse);
      }
      if (!job.answer) {
        job.answer = typeof rawResponse === "string" ? rawResponse : "";
      }
      this.finishJob(job, "");
    } catch (error) {
      if (job.aborted || this.jobs[job.sessionId] !== job) {
        return;
      }
      const message = (error && error.message) || t("answerFailed");
      this.finishJob(job, message);
    }
  }
});
