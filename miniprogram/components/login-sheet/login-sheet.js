const { getAuth } = require("../../utils/config");
const { t, getMessages, getLocale } = require("../../utils/i18n");
const { ensureLogin, fetchProfile, loginByWechatPhone, loginWithPhoneMock } = require("../../utils/request");

const PHONE_RE = /^1[3-9]\d{9}$/;
const COUNTDOWN_SECONDS = 60;

Component({
  options: {
    multipleSlots: false
  },

  data: {
    visible: false,
    entered: false,
    mode: "quick",
    phone: "",
    code: "",
    agreed: false,
    countdown: 0,
    maskedPhone: "",
    appName: "",
    loginWelcome: "",
    applyPhoneTitle: "",
    applyPhoneDesc: "",
    bindPhoneLabel: "",
    denyBtn: "",
    otherPhone: "",
    backOther: "",
    quickLogin: "",
    smsSwitch: "",
    phonePlaceholder: "",
    codePlaceholder: "",
    getCode: "",
    smsLoginBtn: "",
    agreePrefix: "",
    serviceAgreement: "",
    privacyPolicy: "",
    agreeSuffix: ""
  },

  attached() {
    const app = getApp();
    this._open = () => this.open();
    app.showLoginSheet = this._open;
    this.refreshI18n();
  },

  detached() {
    const app = getApp();
    if (app && app.showLoginSheet === this._open) {
      app.showLoginSheet = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  },

  methods: {
    open() {
      this.refreshI18n();
      const auth = getAuth();
      this.setData({ maskedPhone: auth.maskedPhone, visible: true });
      // 下一帧再加进入态，触发遮罩淡入 + 卡片上滑。
      setTimeout(() => this.setData({ entered: true }), 30);
      // 拉取后端已有资料：登录过的用户回显缓存脱敏号；首次无资料则保持空，按钮回退通用文案。
      this.loadExistingProfile();
    },

    // loadExistingProfile 向后端拉取当前用户资料，回填本地脱敏手机号。
    async loadExistingProfile() {
      try {
        await fetchProfile();
        const auth = getAuth();
        this.setData({ maskedPhone: auth.maskedPhone || "" });
      } catch (error) {
        // 未取得资料不阻断弹层展示。
      }
    },

    close() {
      this.setData({ entered: false });
      setTimeout(() => this.setData({ visible: false }), 280);
    },

    refreshI18n() {
      const m = getMessages(getLocale());
      this.setData({
        appName: m.appName,
        loginWelcome: m.loginWelcome,
        applyPhoneTitle: m.applyPhoneTitle,
        applyPhoneDesc: m.applyPhoneDesc,
        bindPhoneLabel: m.bindPhoneLabel,
        denyBtn: m.denyBtn,
        otherPhone: m.otherPhone,
        backOther: m.backOther,
        quickLogin: m.quickLogin,
        smsSwitch: m.smsSwitch,
        phonePlaceholder: m.phonePlaceholder,
        codePlaceholder: m.codePlaceholder,
        getCode: m.getCode,
        smsLoginBtn: m.smsLoginBtn,
        agreePrefix: m.agreePrefix,
        serviceAgreement: m.serviceAgreement,
        privacyPolicy: m.privacyPolicy,
        agreeSuffix: m.agreeSuffix
      });
    },

    stopPropagation() {},

    onDeny() {
      this.close();
    },

    onSwitchSms() {
      this.setData({ mode: "sms" });
    },

    onSwitchQuick() {
      this.setData({ mode: "quick" });
    },

    onPhoneInput(event) {
      this.setData({ phone: (event.detail.value || "").replace(/\D/g, "") });
    },

    onCodeInput(event) {
      this.setData({ code: (event.detail.value || "").replace(/\D/g, "") });
    },

    onToggleAgree() {
      this.setData({ agreed: !this.data.agreed });
    },

    onGetCode() {
      if (this.data.countdown > 0) {
        return;
      }
      // 短信通道尚未接入，此处仅做倒计时占位，不真正下发验证码。
      this.setData({ countdown: COUNTDOWN_SECONDS });
      this.timer = setInterval(() => {
        const next = this.data.countdown - 1;
        this.setData({ countdown: next });
        if (next <= 0 && this.timer) {
          clearInterval(this.timer);
          this.timer = null;
        }
      }, 1000);
    },

    openService() {
      wx.navigateTo({ url: "/pages/agreement/agreement?type=service" });
    },

    openPrivacy() {
      wx.navigateTo({ url: "/pages/agreement/agreement?type=privacy" });
    },

    afterLogin() {
      this.triggerEvent("success");
      this.close();
      wx.showToast({ title: t("loginSuccess"), icon: "success" });
    },

    async onQuickLogin(event) {
      if (!this.data.agreed) {
        wx.showToast({ title: t("agreeRequired"), icon: "none" });
        return;
      }
      const detail = event.detail || {};
      const code = detail.code;
      console.warn("[login-sheet] getPhoneNumber:", JSON.stringify({
        errMsg: detail.errMsg || "",
        hasCode: !!code,
        hasEncrypted: !!detail.encryptedData,
        hasCloudID: !!detail.cloudID
      }));
      if (!code) {
        wx.showToast({ title: t("phoneDenied"), icon: "none" });
        return;
      }
      wx.showLoading({ title: t("logging") });
      try {
        await loginByWechatPhone(code);
        wx.hideLoading();
        this.afterLogin();
      } catch (error) {
        wx.hideLoading();
        wx.showToast({ title: t("phoneBindFailed"), icon: "none" });
      }
    },

    onSmsLogin() {
      if (!this.data.agreed) {
        wx.showToast({ title: t("agreeRequired"), icon: "none" });
        return;
      }
      if (!PHONE_RE.test(this.data.phone)) {
        wx.showToast({ title: t("phoneInvalid"), icon: "none" });
        return;
      }
      if (!this.data.code) {
        wx.showToast({ title: t("codeRequired"), icon: "none" });
        return;
      }
      // TODO: 短信验证码通道就绪后，改为后端校验手机号 + 验证码并换取正式票据。
      loginWithPhoneMock(this.data.phone);
      this.afterLogin();
    }
  }
});
