const { isLoggedIn, getAuth } = require("../../utils/config");
const { getLocale, getMessages, setLocale, t } = require("../../utils/i18n");
const {
  logout,
  fetchProfile,
  uploadAvatar,
  loadAvatarLocal
} = require("../../utils/request");

const LANGUAGE_VALUES = ["zh", "en"];

Page({
  data: {
    loggedIn: false,
    avatar: "",
    phone: "",
    nickname: "",
    languageLabels: ["中文", "English"],
    languageIndex: 0,
    settingLanguage: "",
    settingService: "",
    settingPrivacy: "",
    logoutText: "",
    profileNickname: "",
    phoneLabel: "",
    nicknameUnset: ""
  },

  onLoad() {
    this.refreshI18n();
    this.loadProfile();
  },

  onShow() {
    this.refreshI18n();
    this.loadProfile();
  },

  refreshI18n() {
    const locale = getLocale();
    let idx = LANGUAGE_VALUES.indexOf(locale);
    if (idx < 0) {
      idx = 0;
    }
    const m = getMessages(locale);
    const labels = [m.languageZh, m.languageEn];
    this.setData({
      loggedIn: isLoggedIn(),
      languageIndex: idx,
      languageLabels: labels,
      settingLanguage: m.settingLanguage,
      settingService: m.settingService,
      settingPrivacy: m.settingPrivacy,
      logoutText: m.logoutText,
      profileNickname: m.profileNickname,
      phoneLabel: m.phoneLabel,
      nicknameUnset: m.nicknameUnset
    });
  },

  async loadProfile() {
    if (!isLoggedIn()) {
      this.setData({ loggedIn: false, avatar: "", phone: "", nickname: "" });
      return;
    }
    try {
      await fetchProfile();
    } catch (error) {
      // 拉取失败时回退本地已存资料，不阻断页面
    }
    if (!isLoggedIn()) {
      this.setData({ loggedIn: false, avatar: "", phone: "", nickname: "" });
      return;
    }
    const auth = getAuth();
    this.setData({
      loggedIn: true,
      phone: auth.maskedPhone,
      nickname: auth.nickname || ""
    });
    // 头像经本地文件渲染：真机 <image> 不支持加载 HTTP 图片。
    const avatar = await loadAvatarLocal(auth.avatar);
    if (isLoggedIn()) {
      this.setData({ avatar });
    }
  },

  async onChooseAvatar(event) {
    const temp = event.detail && event.detail.avatarUrl;
    if (!temp) {
      return;
    }
    this.setData({ avatar: temp });
    try {
      const profile = await uploadAvatar(temp);
      if (profile && profile.avatar) {
        const local = await loadAvatarLocal(profile.avatar);
        this.setData({ avatar: local || temp });
      }
    } catch (error) {
      wx.showToast({ title: t("avatarUploadFailed"), icon: "none" });
    }
  },

  onLanguageChange(event) {
    const idx = Number(event.detail.value);
    if (idx === this.data.languageIndex) {
      return;
    }
    wx.showModal({
      title: t("languageConfirmTitle"),
      content: t("languageConfirm"),
      success: (res) => {
        if (res.confirm) {
          setLocale(LANGUAGE_VALUES[idx] || "zh");
        }
        this.refreshI18n();
      }
    });
  },

  openService() {
    wx.navigateTo({ url: "/pages/agreement/agreement?type=service" });
  },

  openPrivacy() {
    wx.navigateTo({ url: "/pages/agreement/agreement?type=privacy" });
  },

  onLogout() {
    wx.showModal({
      title: t("logoutText"),
      content: t("logoutConfirm"),
      success: (res) => {
        if (res.confirm) {
          logout();
          wx.showToast({ title: t("logoutSuccess"), icon: "success" });
          setTimeout(() => {
            wx.switchTab({ url: "/pages/settings/settings" });
          }, 600);
        }
      }
    });
  }
});
