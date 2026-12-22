const { listSessions, deleteSession, requireLogin } = require("../../utils/request");
const { isLoggedIn } = require("../../utils/config");
const { applyNavTitle, getMessages, t } = require("../../utils/i18n");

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

function formatTime(value) {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  const pad = (num) => String(num).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

Page({
  data: {
    title: "历史会话",
    emptyText: "暂无历史会话",
    deleteText: "删除",
    sessions: [],
    loading: false,
    page: 1,
    hasMore: true
  },

  onLoad() {
    const messages = getMessages();
    this.setData({
      title: messages.sessionsTitle,
      emptyText: messages.sessionsEmpty,
      deleteText: messages.deleteSessionText
    });
    applyNavTitle("sessionsTitle");
    this.loadSessions(true);
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading) {
      this.loadSessions(false);
    }
  },

  onShow() {
    this.bindLoginSheet();
  },

  // 把当前页的登录弹层注册为全局属主，确保在可见页弹出。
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

  async loadSessions(reset) {
    const page = reset ? 1 : this.data.page + 1;
    this.setData({ loading: true });
    // 未登录不强制拉取历史会话，留空即可，避免一进页面就弹登录。
    if (!isLoggedIn()) {
      this.setData({ sessions: [], loading: false, hasMore: false });
      return;
    }
    try {
      const response = await listSessions(page, 20);
      const items = normalizeSessions(response).map((item) => ({
        id: item.id,
        title: item.title || item.name || "未命名会话",
        updatedAt: formatTime(item.updated_at || item.created_at),
        raw: item
      }));
      const sessions = reset ? items : [...this.data.sessions, ...items];
      const total = response && response.total;
      this.setData({
        sessions,
        page,
        hasMore: typeof total === "number" ? sessions.length < total : items.length === 20
      });
    } catch (error) {
      wx.showModal({
        title: t("loadSessionsFailed"),
        content: (error && error.message) || "",
        showCancel: false
      });
    } finally {
      this.setData({ loading: false });
    }
  },

  // 登录弹层成功回调：刷新历史会话列表。
  onLoggedIn() {
    this.loadSessions(true);
  },

  openSession(event) {
    const id = event.currentTarget.dataset.id;
    if (!id) {
      return;
    }
    if (!requireLogin()) {
      return;
    }
    // chat 是 tabBar 页面，wx.navigateTo 无法跳转，且不能带 query；
    // 用 storage 传递 sessionId，由 chat.onShow 消费。
    wx.setStorageSync("pending_chat_session_id", id);
    wx.switchTab({
      url: "/pages/chat/chat",
      fail: (error) => {
        wx.showToast({
          title: (error && error.errMsg) || "open session failed",
          icon: "none"
        });
      }
    });
  },

  deleteSession(event) {
    const id = event.currentTarget.dataset.id;
    if (!requireLogin()) {
      return;
    }
    wx.showModal({
      title: t("deleteSessionText"),
      content: t("deleteSessionConfirm"),
      confirmColor: "#d92d20",
      success: async (result) => {
        if (!result.confirm) {
          return;
        }
        try {
          await deleteSession(id);
          this.setData({
            sessions: this.data.sessions.filter((item) => item.id !== id)
          });
          wx.showToast({ title: t("sessionDeleted"), icon: "success" });
        } catch (error) {
          wx.showToast({
            title: (error && error.message) || "failed",
            icon: "none"
          });
        }
      }
    });
  }
});
