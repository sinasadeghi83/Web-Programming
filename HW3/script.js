/* ============================================================
   داشبورد پایش HTTP — منطق صفحه
   جریان کار: ثبت‌نام / ورود ← نگه‌داشتن توکن ← دریافت فهرست آدرس‌ها
   ← افزودن یا ویرایش تنظیمات پایش ← نمایش آمار روزانه و هشدارها.
   همهٔ درخواست‌ها با Fetch API و مطابق قرارداد http-monitor.yaml است.
   ============================================================ */

"use strict";

/* ---------- نشانی پیش‌فرض و کلیدهای حافظهٔ مرورگر ---------- */
const DEFAULT_BASE_URL = "http://localhost:4010";
const BASE_URL_KEY = "httpmonitor:baseUrl";   // نشانی پایهٔ سرور
const TOKEN_KEY = "httpmonitor:token";        // توکن دریافتی از /login
const USERNAME_KEY = "httpmonitor:username";  // نام کاربری واردشده

/* ---------- محدودیت‌های قرارداد OpenAPI ---------- */
const LIMITS = {
  usernameMin: 3,
  usernameMax: 32,
  passwordMin: 8,
  passwordMax: 64,
  urlMaxLength: 2048,
  intervalMin: 30,
  intervalMax: 300,
  thresholdMin: 0,
  thresholdMax: 100,
  maxUrls: 20,
};

/* ---------- الگوهای اعتبارسنجی ---------- */
const USERNAME_PATTERN = /^[A-Za-z0-9_]+$/;
const URL_PATTERN = /^https?:\/\//i;
const INTEGER_PATTERN = /^\d+$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/* ---------- وضعیت جاری صفحه ----------
   داده‌های خام سرور همین‌جا نگه داشته می‌شوند و نمایش از روی آن‌ها
   ساخته می‌شود؛ تغییر ظاهر یا انتخاب کاربر تقاضای تازه نمی‌سازد. */
const state = {
  baseUrl: DEFAULT_BASE_URL, // نشانی پایهٔ سرور
  token: "",                 // توکن Bearer (در صورت ورود)
  username: "",              // نام کاربر واردشده
  urls: [],                  // پاسخ GET /urls
  stats: null,               // آخرین پاسخ آمار روزانه
  alerts: null,              // آخرین پاسخ فهرست هشدارها
};

/* ---------- ارجاع به عناصر صفحه ---------- */
const el = {
  message: document.getElementById("message"),
  authView: document.getElementById("auth-view"),
  dashboardView: document.getElementById("dashboard-view"),

  loginForm: document.getElementById("login-form"),
  loginUsername: document.getElementById("login-username"),
  loginPassword: document.getElementById("login-password"),
  loginButton: document.getElementById("login-button"),

  registerForm: document.getElementById("register-form"),
  registerUsername: document.getElementById("register-username"),
  registerPassword: document.getElementById("register-password"),
  registerButton: document.getElementById("register-button"),

  currentUser: document.getElementById("current-user"),
  logoutButton: document.getElementById("logout-button"),

  refreshUrlsButton: document.getElementById("refresh-urls-button"),
  urlsStatus: document.getElementById("urls-status"),
  urlsList: document.getElementById("urls-list"),

  urlForm: document.getElementById("url-form"),
  urlInput: document.getElementById("url-input"),
  intervalInput: document.getElementById("interval-input"),
  thresholdInput: document.getElementById("threshold-input"),
  urlSubmitButton: document.getElementById("url-submit-button"),

  monitorForm: document.getElementById("monitor-form"),
  monitorUrl: document.getElementById("monitor-url"),
  monitorDate: document.getElementById("monitor-date"),
  statsButton: document.getElementById("stats-button"),
  alertsButton: document.getElementById("alerts-button"),
  statsPanel: document.getElementById("stats-panel"),
  alertsPanel: document.getElementById("alerts-panel"),

  serverForm: document.getElementById("server-form"),
  serverUrl: document.getElementById("server-url"),
  serverSaveButton: document.getElementById("server-save-button"),
};

/* ---------- خطای سرور یا شبکه با کد وضعیت ---------- */
class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/* ---------- ساخت یک عنصر HTML با کلاس و متن (بدون innerHTML) ---------- */
function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

/* ---------- تبدیل عدد به رقم فارسی ---------- */
function fa(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  return Number(value).toLocaleString("fa-IR");
}

/* ---------- نمایش تاریخ و ساعت (شمسی، وقت تهران) از رشتهٔ ISO ---------- */
function formatDateTime(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  try {
    return new Intl.DateTimeFormat("fa-IR", {
      timeZone: "Asia/Tehran",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(date);
  } catch (error) {
    return String(iso);
  }
}

/* ---------- پاک کردن خط‌های اضافی انتهای نشانی سرور ---------- */
function normalizeBaseUrl(value) {
  const trimmed = String(value || "").trim().replace(/\/+$/, "");
  if (!URL_PATTERN.test(trimmed)) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    if (!parsed.hostname) return "";
  } catch (error) {
    return "";
  }
  return trimmed;
}

/* ---------- ارسال درخواست به سرور و یکدست‌سازی خطاها ----------
   گزینه‌ها: body (جسم JSON) و auth (پیش‌فرض true: هدر Authorization). */
async function api(method, path, options = {}) {
  const headers = { Accept: "application/json" };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.auth !== false && state.token) headers.Authorization = `Bearer ${state.token}`;

  let response;
  try {
    response = await fetch(state.baseUrl + path, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch (error) {
    throw new ApiError(
      "ارتباط با سرور برقرار نشد. مطمئن شوید سرور شبیه‌سازی‌شده روشن است و آدرس سرور درست است.",
      0,
      "network_error"
    );
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch (error) {
    payload = null;
  }

  if (!response.ok) {
    const code = payload && typeof payload.code === "string" ? payload.code : "";
    throw new ApiError(describeError(response.status, code), response.status, code);
  }
  return payload;
}

/* ---------- ترجمهٔ کد وضعیت سرور به پیام فارسی ---------- */
function describeError(status, code) {
  if (status === 400) return "درخواست نامعتبر است؛ مقادیر فرم را بررسی کنید. (کد ۴۰۰)";
  if (status === 401) return "نام کاربری یا گذرواژه نادرست است یا نشست معتبر نیست. (کد ۴۰۱)";
  if (status === 404) return "آدرس مورد نظر پیدا نشد. (کد ۴۰۴)";
  if (status === 409) {
    if (code === "url_limit_reached") {
      return "به سقف ۲۰ آدرس رسیده‌اید؛ برای افزودن آدرس تازه باید یکی از آدرس‌های قبلی حذف شود.";
    }
    return "این نام کاربری قبلاً ثبت شده است. نام دیگری انتخاب کنید.";
  }
  if (status === 415) return "قالب درخواست پشتیبانی نمی‌شود. (کد ۴۱۵)";
  if (status === 500) return "خطای داخلی سرور رخ داد؛ کمی بعد دوباره تلاش کنید. (کد ۵۰۰)";
  return `خطای سرور (کد ${fa(status)}).`;
}

/* ---------- نمایش پیام سراسری با نوع مشخص (error/success/info) ---------- */
function showMessage(text, kind = "info") {
  el.message.textContent = text;
  el.message.className = `message is-${kind}`;
  el.message.hidden = false;
}

/* ---------- پنهان کردن پیام سراسری ---------- */
function hideMessage() {
  el.message.hidden = true;
  el.message.textContent = "";
}

/* ---------- گزارش خطا: خطای ۴۰۱ با توکن یعنی پایان نشست، بقیه پیام خطا ---------- */
function reportError(error) {
  if (error instanceof ApiError && error.status === 401) {
    if (state.token) {
      expireSession();
      return;
    }
    showMessage("نام کاربری یا گذرواژه نادرست است.", "error");
    return;
  }
  showMessage(error && error.message ? error.message : "خطای نامشخص رخ داد.", "error");
}

/* ---------- دکمه را در حین درخواست غیرفعال و متن آن را موقتاً عوض می‌کند ---------- */
function setBusy(button, busy, busyText) {
  if (!button) return;
  if (busy) {
    if (!button.dataset.label) button.dataset.label = button.textContent;
    button.disabled = true;
    if (busyText) button.textContent = busyText;
  } else {
    button.disabled = false;
    if (button.dataset.label) button.textContent = button.dataset.label;
  }
}

/* ---------- نمایش پیام وضعیت (بارگذاری) بالای فهرست آدرس‌ها ---------- */
function setSectionStatus(text) {
  el.urlsStatus.textContent = text;
  el.urlsStatus.hidden = false;
}

/* ---------- پنهان کردن پیام وضعیت فهرست آدرس‌ها ---------- */
function hideSectionStatus() {
  el.urlsStatus.hidden = true;
  el.urlsStatus.textContent = "";
}

/* ---------- اعتبارسنجی نام کاربری مطابق الگوی قرارداد ---------- */
function validateUsername(username) {
  if (username.length < LIMITS.usernameMin || username.length > LIMITS.usernameMax) {
    return "نام کاربری باید بین ۳ تا ۳۲ نویسه باشد.";
  }
  if (!USERNAME_PATTERN.test(username)) {
    return "نام کاربری فقط می‌تواند شامل حروف انگلیسی، عدد و زیرخط باشد.";
  }
  return "";
}

/* ---------- اعتبارسنجی گذرواژه مطابق طول قرارداد ---------- */
function validatePassword(password) {
  if (password.length < LIMITS.passwordMin || password.length > LIMITS.passwordMax) {
    return "گذرواژه باید بین ۸ تا ۶۴ نویسه باشد.";
  }
  return "";
}

/* ---------- اعتبارسنجی نشانی اینترنتی: آغاز با http:// یا https:// ---------- */
function validateUrl(value) {
  if (!value) return "آدرس اینترنتی را وارد کنید.";
  if (value.length > LIMITS.urlMaxLength) return "آدرس حداکثر می‌تواند ۲۰۴۸ نویسه باشد.";
  if (!URL_PATTERN.test(value)) return "آدرس باید با http:// یا https:// شروع شود.";
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "آدرس باید با http:// یا https:// شروع شود.";
    }
    if (!parsed.hostname) return "آدرس واردشده معتبر نیست.";
  } catch (error) {
    return "آدرس واردشده معتبر نیست.";
  }
  return "";
}

/* ---------- اعتبارسنجی بازهٔ پایش: عدد صحیح بین ۳۰ تا ۳۰۰ ---------- */
function validateInterval(value) {
  const raw = String(value).trim();
  if (!INTEGER_PATTERN.test(raw)) return "بازهٔ پایش باید عددی صحیح باشد.";
  const number = Number(raw);
  if (number < LIMITS.intervalMin || number > LIMITS.intervalMax) {
    return "بازهٔ پایش باید بین ۳۰ تا ۳۰۰ ثانیه باشد.";
  }
  return "";
}

/* ---------- اعتبارسنجی آستانهٔ خطا: عدد صحیح بین ۰ تا ۱۰۰ ---------- */
function validateThreshold(value) {
  const raw = String(value).trim();
  if (!INTEGER_PATTERN.test(raw)) return "آستانهٔ خطا باید عددی صحیح باشد.";
  const number = Number(raw);
  if (number < LIMITS.thresholdMin || number > LIMITS.thresholdMax) {
    return "آستانهٔ خطا باید بین ۰ تا ۱۰۰ باشد.";
  }
  return "";
}

/* ---------- توضیح فارسی هر وضعیت پایش و کلاس رنگ آن ---------- */
function statusInfo(status) {
  if (status === "up") return { label: "سالم (up)", className: "status-up" };
  if (status === "down") return { label: "قطع (down)", className: "status-down" };
  return { label: "در انتظار بررسی (pending)", className: "status-pending" };
}

/* ---------- ذخیرهٔ توکن و نام کاربری در حافظهٔ مرورگر ---------- */
function saveAuth(token, username) {
  state.token = token;
  state.username = username;
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USERNAME_KEY, username);
}

/* ---------- پاک کردن توکن و نام کاربری از وضعیت و حافظه ---------- */
function clearAuth() {
  state.token = "";
  state.username = "";
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USERNAME_KEY);
}

/* ---------- نمایش نمای ورود و پنهان کردن داشبورد ---------- */
function showAuthView() {
  el.authView.hidden = false;
  el.dashboardView.hidden = true;
  el.currentUser.textContent = "";
}

/* ---------- نمایش داشبورد و پنهان کردن نمای ورود ---------- */
function showDashboardView() {
  el.authView.hidden = true;
  el.dashboardView.hidden = false;
  el.currentUser.textContent = state.username || "—";
}

/* ---------- پایان نشست (خروج یا پاسخ ۴۰۱): پاک کردن همه‌چیز و بازگشت به ورود ---------- */
function expireSession(message) {
  clearAuth();
  state.urls = [];
  state.stats = null;
  state.alerts = null;
  el.statsPanel.hidden = true;
  el.alertsPanel.hidden = true;
  el.statsPanel.replaceChildren();
  el.alertsPanel.replaceChildren();
  el.urlsList.replaceChildren();
  populateMonitorSelect();
  showAuthView();
  showMessage(message || "نشست شما معتبر نیست یا منقضی شده است؛ دوباره وارد شوید.", "error");
}

/* ---------- پردازش فرم ثبت‌نام: POST /users ---------- */
async function handleRegister(event) {
  event.preventDefault();
  const username = el.registerUsername.value.trim();
  const password = el.registerPassword.value;
  const error = validateUsername(username) || validatePassword(password);
  if (error) {
    showMessage(error, "error");
    return;
  }

  setBusy(el.registerButton, true, "در حال ثبت‌نام…");
  try {
    const data = await api("POST", "/users", { body: { username, password }, auth: false });
    el.registerForm.reset();
    el.loginUsername.value = username;
    showMessage(`ثبت‌نام موفق بود (شناسهٔ کاربر: ${fa(data && data.id)}). اکنون وارد شوید.`, "success");
    el.loginPassword.focus();
  } catch (error) {
    reportError(error);
  } finally {
    setBusy(el.registerButton, false);
  }
}

/* ---------- پردازش فرم ورود: POST /login و نگه‌داشتن توکن ---------- */
async function handleLogin(event) {
  event.preventDefault();
  const username = el.loginUsername.value.trim();
  const password = el.loginPassword.value;
  const error = validateUsername(username) || validatePassword(password);
  if (error) {
    showMessage(error, "error");
    return;
  }

  setBusy(el.loginButton, true, "در حال ورود…");
  try {
    const data = await api("POST", "/login", { body: { username, password }, auth: false });
    if (!data || typeof data.access_token !== "string" || !data.access_token) {
      throw new ApiError("پاسخ سرور توکن معتبری نداشت.", 0, "invalid_response");
    }
    saveAuth(data.access_token, username);
    el.loginPassword.value = "";
    hideMessage();
    showDashboardView();
    populateMonitorSelect();
    await loadUrls();
    if (state.token) showMessage(`خوش آمدید، ${username}.`, "success");
  } catch (error) {
    reportError(error);
  } finally {
    setBusy(el.loginButton, false);
  }
}

/* ---------- خروج از حساب: پاک کردن توکن و بازگشت به فرم ورود ---------- */
function handleLogout() {
  clearAuth();
  state.urls = [];
  state.stats = null;
  state.alerts = null;
  el.statsPanel.hidden = true;
  el.alertsPanel.hidden = true;
  el.statsPanel.replaceChildren();
  el.alertsPanel.replaceChildren();
  renderUrls();
  populateMonitorSelect();
  showAuthView();
  hideMessage();
  showMessage("از حساب خارج شدید.", "info");
}

/* ---------- پردازش فرم آدرس سرور: ذخیره در حافظه و بارگذاری دوباره ---------- */
function handleServerSubmit(event) {
  event.preventDefault();
  const raw = el.serverUrl.value.trim();
  const normalized = raw ? normalizeBaseUrl(raw) : "";
  if (!normalized) {
    showMessage("آدرس سرور باید با http:// یا https:// شروع شود و نشانی معتبری باشد.", "error");
    return;
  }
  state.baseUrl = normalized;
  el.serverUrl.value = normalized;
  localStorage.setItem(BASE_URL_KEY, normalized);
  state.stats = null;
  state.alerts = null;
  el.statsPanel.hidden = true;
  el.alertsPanel.hidden = true;
  el.statsPanel.replaceChildren();
  el.alertsPanel.replaceChildren();
  showMessage("آدرس سرور ذخیره شد.", "success");
  if (state.token) loadUrls();
}

/* ---------- دریافت فهرست آدرس‌ها: GET /urls ---------- */
async function loadUrls() {
  if (!state.token) return;
  setSectionStatus("در حال بارگذاری فهرست آدرس‌ها…");
  setBusy(el.refreshUrlsButton, true, "در حال به‌روزرسانی…");
  try {
    const data = await api("GET", "/urls");
    state.urls = Array.isArray(data) ? data : [];
    renderUrls();
    populateMonitorSelect();
    hideSectionStatus();
  } catch (error) {
    hideSectionStatus();
    renderUrls();
    reportError(error);
  } finally {
    setBusy(el.refreshUrlsButton, false);
  }
}

/* ---------- ساخت کارت نمایش یک آدرس همراه با فرم ویرایش ---------- */
function buildUrlCard(url) {
  const card = make("article", "url-card");
  card.dataset.id = String(url.id);

  /* سربرگ کارت: برچسب وضعیت و خود آدرس */
  const head = make("div", "url-card-head");
  const info = statusInfo(url.status);
  const badge = make("span", `status-badge ${info.className}`);
  badge.append(make("span", "status-dot"), document.createTextNode(info.label));
  const title = make("h4", "url-text", url.url);
  head.append(title, badge);

  /* جزئیات پایش: بازه، آستانه، آخرین بررسی، کد وضعیت و خطاهای متوالی */
  const meta = make("dl", "url-meta");

  const addMeta = (label, valueNode) => {
    const wrapper = make("div");
    wrapper.append(make("dt", "", label), valueNode);
    meta.append(wrapper);
  };
  addMeta("بازهٔ پایش", make("dd", "", `${fa(url.interval_seconds)} ثانیه`));
  addMeta("آستانهٔ خطا", make("dd", "", `${fa(url.failure_threshold)} خطای متوالی`));

  if (url.last_checked_at) {
    const checked = make("dd", "", formatDateTime(url.last_checked_at));
    checked.title = url.last_checked_at;
    addMeta("آخرین بررسی (وقت تهران)", checked);
  } else {
    addMeta("آخرین بررسی", make("dd", "value-missing", "هنوز بررسی نشده است"));
  }

  if (url.last_status_code === null || url.last_status_code === undefined) {
    addMeta("کد وضعیت آخرین بررسی", make("dd", "value-missing", "—"));
  } else {
    const code = make("dd", "", String(url.last_status_code));
    code.dir = "ltr";
    code.style.textAlign = "right";
    addMeta("کد وضعیت آخرین بررسی", code);
  }
  addMeta("خطاهای متوالی", make("dd", "", fa(url.consecutive_failures)));

  /* دکمهٔ باز و بسته کردن فرم ویرایش */
  const actions = make("div", "url-card-actions");
  const toggle = make("button", "button button-ghost", "ویرایش بازه و آستانه");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");
  actions.append(toggle);

  /* فرم ویرایش: فقط بازه و آستانه؛ خود آدرس قابل تغییر نیست */
  const editForm = make("form", "url-edit-form");
  editForm.hidden = true;
  editForm.noValidate = true;
  editForm.id = `edit-form-${url.id}`;
  toggle.setAttribute("aria-controls", editForm.id);

  const urlNote = make("p", "hint");
  urlNote.append(document.createTextNode("آدرس (قابل تغییر نیست): "));
  const urlValue = make("span", "", url.url);
  urlValue.dir = "ltr";
  urlNote.append(urlValue);

  const editRow = make("div", "form-row");
  const intervalField = make("label", "field");
  const intervalLabel = make("span", "field-label", "بازهٔ پایش (ثانیه)");
  const intervalFieldInput = make("input");
  intervalFieldInput.type = "number";
  intervalFieldInput.min = "30";
  intervalFieldInput.max = "300";
  intervalFieldInput.step = "1";
  intervalFieldInput.value = String(url.interval_seconds);
  intervalField.append(intervalLabel, intervalFieldInput);

  const thresholdField = make("label", "field");
  const thresholdLabel = make("span", "field-label", "آستانهٔ خطا");
  const thresholdFieldInput = make("input");
  thresholdFieldInput.type = "number";
  thresholdFieldInput.min = "0";
  thresholdFieldInput.max = "100";
  thresholdFieldInput.step = "1";
  thresholdFieldInput.value = String(url.failure_threshold);
  thresholdField.append(thresholdLabel, thresholdFieldInput);
  editRow.append(intervalField, thresholdField);

  const editActions = make("div", "url-edit-actions");
  const saveButton = make("button", "button button-primary", "ذخیرهٔ تغییرات");
  saveButton.type = "submit";
  const cancelButton = make("button", "button button-ghost", "انصراف");
  cancelButton.type = "button";
  editActions.append(saveButton, cancelButton);
  editForm.append(urlNote, editRow, editActions);

  /* باز و بسته کردن فرم ویرایش */
  const closeEdit = () => {
    editForm.hidden = true;
    toggle.textContent = "ویرایش بازه و آستانه";
    toggle.setAttribute("aria-expanded", "false");
    intervalFieldInput.value = String(url.interval_seconds);
    thresholdFieldInput.value = String(url.failure_threshold);
  };
  toggle.addEventListener("click", () => {
    editForm.hidden = !editForm.hidden;
    const open = !editForm.hidden;
    toggle.textContent = open ? "بستن ویرایش" : "ویرایش بازه و آستانه";
    toggle.setAttribute("aria-expanded", String(open));
    if (open) intervalFieldInput.focus();
  });
  cancelButton.addEventListener("click", closeEdit);

  /* ارسال ویرایش: PATCH /urls/{id} با بازه و آستانهٔ جدید */
  editForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saveButton.disabled) return;
    const intervalError = validateInterval(intervalFieldInput.value);
    const thresholdError = validateThreshold(thresholdFieldInput.value);
    const error = intervalError || thresholdError;
    if (error) {
      showMessage(error, "error");
      return;
    }

    setBusy(saveButton, true, "در حال ذخیره…");
    try {
      const data = await api("PATCH", `/urls/${encodeURIComponent(url.id)}`, {
        body: {
          interval_seconds: Number(intervalFieldInput.value.trim()),
          failure_threshold: Number(thresholdFieldInput.value.trim()),
        },
      });
      const index = state.urls.findIndex((item) => item.id === url.id);
      if (index >= 0 && data && typeof data === "object") {
        state.urls[index] = data;
      }
      renderUrls();
      populateMonitorSelect();
      showMessage(`تنظیمات پایش آدرس با شناسهٔ ${fa(url.id)} ذخیره شد.`, "success");
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(saveButton, false);
    }
  });

  card.append(head, meta, actions, editForm);
  return card;
}

/* ---------- نمایش فهرست آدرس‌ها از روی state.urls ---------- */
function renderUrls() {
  el.urlsList.replaceChildren();
  if (!state.urls.length) {
    el.urlsList.append(make("p", "empty-state", "هنوز آدرسی ثبت نشده است. اولین آدرس را از فرم پایین اضافه کنید."));
    return;
  }
  state.urls.forEach((url) => el.urlsList.append(buildUrlCard(url)));
}

/* ---------- پر کردن انتخابگر آدرس بخش پایش از فهرست فعلی ---------- */
function populateMonitorSelect() {
  const previous = el.monitorUrl.value;
  el.monitorUrl.replaceChildren();

  if (!state.urls.length) {
    const option = make("option", "", "آدرسی ثبت نشده است");
    option.value = "";
    option.disabled = true;
    option.selected = true;
    el.monitorUrl.append(option);
    el.monitorUrl.disabled = true;
    el.statsButton.disabled = true;
    el.alertsButton.disabled = true;
    return;
  }

  el.monitorUrl.disabled = false;
  el.statsButton.disabled = false;
  el.alertsButton.disabled = false;
  state.urls.forEach((url) => {
    const option = make("option", "", `\u200e${url.url}\u200e`);
    option.value = String(url.id);
    el.monitorUrl.append(option);
  });
  if (previous && state.urls.some((url) => String(url.id) === previous)) {
    el.monitorUrl.value = previous;
  }
}

/* ---------- افزودن آدرس جدید: POST /urls ---------- */
async function handleAddUrl(event) {
  event.preventDefault();
  if (el.urlSubmitButton.disabled) return;

  const url = el.urlInput.value.trim();
  const intervalRaw = el.intervalInput.value.trim();
  const thresholdRaw = el.thresholdInput.value.trim();
  const error =
    validateUrl(url) || validateInterval(intervalRaw) || validateThreshold(thresholdRaw);
  if (error) {
    showMessage(error, "error");
    return;
  }

  setBusy(el.urlSubmitButton, true, "در حال ثبت آدرس…");
  try {
    const data = await api("POST", "/urls", {
      body: {
        url,
        interval_seconds: Number(intervalRaw),
        failure_threshold: Number(thresholdRaw),
      },
    });
    if (data && typeof data === "object") {
      const index = state.urls.findIndex((item) => item.id === data.id);
      if (index >= 0) state.urls[index] = data;
      else state.urls.push(data);
      state.urls.sort((a, b) => a.id - b.id);
    } else {
      await loadUrls();
    }
    renderUrls();
    populateMonitorSelect();
    el.urlInput.value = "";
    const createdInfo = data ? statusInfo(data.status) : null;
    showMessage(
      data
        ? `آدرس جدید ثبت شد (شناسه: ${fa(data.id)}، وضعیت: ${createdInfo.label}).`
        : "آدرس جدید ثبت شد.",
      "success"
    );
    el.urlInput.focus();
  } catch (error) {
    reportError(error);
  } finally {
    setBusy(el.urlSubmitButton, false);
  }
}

/* ---------- به‌روزرسانی دستی فهرست آدرس‌ها ---------- */
function handleRefresh() {
  if (!state.token) return;
  hideMessage();
  loadUrls();
}

/* ---------- پردازش فرم پایش: دریافت آمار روز انتخاب‌شده ---------- */
async function handleStatsSubmit(event) {
  event.preventDefault();
  if (el.statsButton.disabled) return;
  const urlId = el.monitorUrl.value;
  const date = el.monitorDate.value;
  if (!urlId) {
    showMessage("اول یک آدرس ثبت کن یا از فهرست انتخاب کن.", "error");
    return;
  }
  if (!DATE_PATTERN.test(date)) {
    showMessage("تاریخ را به شکل YYYY-MM-DD انتخاب کن.", "error");
    return;
  }
  await loadStats(urlId, date);
}

/* ---------- دریافت آمار روزانه: GET /urls/{id}/statistics?date=YYYY-MM-DD ---------- */
async function loadStats(urlId, date) {
  el.statsPanel.hidden = false;
  renderPanelMessage(el.statsPanel, "loading", "در حال دریافت آمار روز…");
  setBusy(el.statsButton, true, "در حال دریافت…");
  try {
    const data = await api(
      "GET",
      `/urls/${encodeURIComponent(urlId)}/statistics?date=${encodeURIComponent(date)}`
    );
    state.stats = data;
    renderStats(data, urlId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      expireSession();
      return;
    }
    renderPanelMessage(el.statsPanel, "error", error && error.message ? error.message : "دریافت آمار ناموفق بود.");
  } finally {
    setBusy(el.statsButton, false);
  }
}

/* ---------- پیام بارگذاری یا خطا داخل یک پنل (آمار یا هشدار) ---------- */
function renderPanelMessage(panel, kind, text) {
  panel.replaceChildren(make("p", kind === "loading" ? "panel-loading" : "panel-error", text));
}

/* ---------- نمایش آمار روزانه با خلاصهٔ عددی و نمودار میله‌ای ---------- */
function renderStats(data, urlId) {
  el.statsPanel.replaceChildren();
  if (!data || typeof data !== "object") {
    renderPanelMessage(el.statsPanel, "error", "پاسخ آمار معتبر نبود.");
    return;
  }

  const title = make("h4", "panel-title", "آمار روزانه");
  const dateBox = make("span", "hint", " ");
  const dateSpan = make("span", "", String(data.date || ""));
  dateSpan.dir = "ltr";
  dateBox.append(dateSpan);
  title.append(" — ", dateBox);
  el.statsPanel.append(title);

  const url = state.urls.find((item) => String(item.id) === String(urlId));
  if (url) {
    const line = make("p", "hint");
    line.append(document.createTextNode("آدرس: "));
    const span = make("span", "", url.url);
    span.dir = "ltr";
    line.append(span);
    el.statsPanel.append(line);
  }

  const total = Number(data.total_checks) || 0;
  const successful = Number(data.successful_checks) || 0;
  const failed = Number(data.failed_checks) || 0;

  const summary = make("div", "stats-summary");
  const addStat = (label, value) => {
    const box = make("div", "stat-box");
    box.append(make("span", "stat-label", label), make("strong", "stat-value", fa(value)));
    summary.append(box);
  };
  addStat("تعداد کل بررسی‌ها", total);
  addStat("بررسی‌های موفق", successful);
  addStat("بررسی‌های ناموفق", failed);
  el.statsPanel.append(summary);

  if (total === 0) {
    el.statsPanel.append(make("p", "empty-state", "در این روز هیچ بررسی‌ای انجام نشده است (تعداد کل: ۰)."));
    return;
  }

  const bars = make("div", "bars");
  bars.setAttribute("role", "img");
  bars.setAttribute("aria-label", `نمودار میله‌ای: ${fa(successful)} موفق و ${fa(failed)} ناموفق از ${fa(total)} بررسی`);
  const addBar = (label, value, fillClass) => {
    const row = make("div", "bar-row");
    const track = make("div", "bar-track");
    const fill = make("div", `bar-fill ${fillClass}`);
    fill.style.width = `${Math.round((value / total) * 100)}%`;
    track.append(fill);
    row.append(make("span", "bar-label", label), track, make("span", "bar-value", fa(value)));
    bars.append(row);
  };
  addBar("موفق", successful, "bar-success");
  addBar("ناموفق", failed, "bar-fail");
  el.statsPanel.append(bars);
}

/* ---------- دریافت هشدارهای آدرس انتخاب‌شده: GET /urls/{id}/alerts ---------- */
async function handleAlerts() {
  if (el.alertsButton.disabled) return;
  const urlId = el.monitorUrl.value;
  if (!urlId) {
    showMessage("اول یک آدرس ثبت کن یا از فهرست انتخاب کن.", "error");
    return;
  }
  el.alertsPanel.hidden = false;
  renderPanelMessage(el.alertsPanel, "loading", "در حال دریافت هشدارها…");
  setBusy(el.alertsButton, true, "در حال دریافت…");
  try {
    const data = await api("GET", `/urls/${encodeURIComponent(urlId)}/alerts`);
    state.alerts = data;
    renderAlerts(data, urlId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      expireSession();
      return;
    }
    renderPanelMessage(el.alertsPanel, "error", error && error.message ? error.message : "دریافت هشدارها ناموفق بود.");
  } finally {
    setBusy(el.alertsButton, false);
  }
}

/* ---------- نمایش فهرست هشدارها یا پیام نبود هشدار ---------- */
function renderAlerts(data, urlId) {
  el.alertsPanel.replaceChildren();
  const title = make("h4", "panel-title", "هشدارها");
  el.alertsPanel.append(title);

  const url = state.urls.find((item) => String(item.id) === String(urlId));
  if (url) {
    const line = make("p", "hint");
    line.append(document.createTextNode("آدرس: "));
    const span = make("span", "", url.url);
    span.dir = "ltr";
    line.append(span);
    el.alertsPanel.append(line);
  }

  if (!Array.isArray(data) || data.length === 0) {
    el.alertsPanel.append(make("p", "empty-state", "برای این آدرس هیچ هشداری ثبت نشده است."));
    return;
  }

  const list = make("ul", "alerts-list");
  data.forEach((alert) => {
    const item = make("li", "alert-item");
    const time = make("span", "", `زمان هشدار (وقت تهران): ${formatDateTime(alert.created_at)}`);
    time.title = alert.created_at || "";
    const count = make("span", "", `تعداد خطاهای متوالی: ${fa(alert.failure_count)}`);
    const threshold = make("span", "", `آستانهٔ خطا در زمان هشدار: ${fa(alert.failure_threshold)}`);
    item.append(time, count, threshold);
    list.append(item);
  });
  el.alertsPanel.append(list);
}

/* ---------- اتصال رویدادهای صفحه به پردازشگرها ---------- */
function bindEvents() {
  el.loginForm.addEventListener("submit", handleLogin);
  el.registerForm.addEventListener("submit", handleRegister);
  el.logoutButton.addEventListener("click", handleLogout);
  el.refreshUrlsButton.addEventListener("click", handleRefresh);
  el.urlForm.addEventListener("submit", handleAddUrl);
  el.monitorForm.addEventListener("submit", handleStatsSubmit);
  el.alertsButton.addEventListener("click", handleAlerts);
  el.serverForm.addEventListener("submit", handleServerSubmit);
}

/* ---------- راه‌اندازی صفحه: خواندن حافظه، تنظیم تاریخ و نمایش نمای مناسب ---------- */
function init() {
  const savedBase = localStorage.getItem(BASE_URL_KEY);
  state.baseUrl = normalizeBaseUrl(savedBase) || DEFAULT_BASE_URL;
  el.serverUrl.value = state.baseUrl;

  state.token = localStorage.getItem(TOKEN_KEY) || "";
  state.username = localStorage.getItem(USERNAME_KEY) || "";

  /* تاریخ پیش‌فرض انتخابگر: امروز بر مبنای UTC */
  el.monitorDate.value = new Date().toISOString().slice(0, 10);

  bindEvents();
  populateMonitorSelect();
  hideMessage();

  if (state.token) {
    showDashboardView();
    loadUrls();
  } else {
    showAuthView();
  }
}

/* ---------- شروع برنامه بعد از آماده شدن DOM ---------- */
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
