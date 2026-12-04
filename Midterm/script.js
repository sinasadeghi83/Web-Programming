/* ============================================================
   هوای شهر من — منطق صفحه
   جریان کار: جستجوی نام شهر ← انتخاب مکان ← گرفتن پیش‌بینی
   (با حافظهٔ موقت ۳۰ دقیقه‌ای) ← نمایش کارت هوای فعلی و هفت روز.
   ============================================================ */

"use strict";

/* ---------- نشانی‌های سرویس ---------- */
const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

/* ---------- کلیدهای حافظهٔ مرورگر ---------- */
const CACHE_PREFIX = "weather:forecast:";       // کلید هر شهر از مختصات آن ساخته می‌شود
const RECENT_KEY = "weather:recent";            // پنج شهر آخر
const UNIT_KEY = "weather:unit";                // یکای انتخاب‌شده: c یا f
const CACHE_TTL_MS = 30 * 60 * 1000;            // عمر مجاز حافظهٔ موقت: ۳۰ دقیقه
const MAX_RECENT = 5;

/* ---------- نگاشت کدهای وضعیت هوا (WMO) ----------
   همهٔ کدها یک بار و فقط در همین شیء تعریف می‌شوند؛ هم کارت اصلی
   و هم کارت‌های پیش‌بینی از همین تابع استفاده می‌کنند.
   kind شکل نماد را مشخص می‌کند و label توضیح فارسی را. */
const WEATHER_CODES = {
  0: { label: "صاف", kind: "clear" },
  1: { label: "کمی ابری", kind: "partly" },
  2: { label: "کمی ابری", kind: "partly" },
  3: { label: "ابری", kind: "cloudy" },
  45: { label: "مه", kind: "fog" },
  48: { label: "مه", kind: "fog" },
  51: { label: "نم‌نم باران", kind: "drizzle" },
  53: { label: "نم‌نم باران", kind: "drizzle" },
  55: { label: "نم‌نم باران", kind: "drizzle" },
  56: { label: "نم‌نم باران یخ‌زده", kind: "drizzle" },
  57: { label: "نم‌نم باران یخ‌زده", kind: "drizzle" },
  61: { label: "باران", kind: "rain" },
  63: { label: "باران", kind: "rain" },
  65: { label: "باران", kind: "rain" },
  66: { label: "باران یخ‌زده", kind: "rain" },
  67: { label: "باران یخ‌زده", kind: "rain" },
  71: { label: "برف", kind: "snow" },
  73: { label: "برف", kind: "snow" },
  75: { label: "برف", kind: "snow" },
  77: { label: "برف", kind: "snow" },
  80: { label: "رگبار باران", kind: "shower" },
  81: { label: "رگبار باران", kind: "shower" },
  82: { label: "رگبار باران", kind: "shower" },
  85: { label: "رگبار برف", kind: "snowshower" },
  86: { label: "رگبار برف", kind: "snowshower" },
  95: { label: "رعد و برق", kind: "storm" },
  96: { label: "رعد و برق", kind: "storm" },
  99: { label: "رعد و برق", kind: "storm" },
};

/* ---------- وضعیت جاری صفحه ----------
   دادهٔ خام سرویس همیشه سلسیوس است؛ تغییر یکا فقط نمایش را عوض
   می‌کند و هیچ تقاضای تازه‌ای نمی‌فرستد. */
const state = {
  place: null,        // { name, admin1, country, latitude, longitude }
  forecast: null,     // پاسخ خام رابط دوم
  fromCache: false,   // آیا داده از حافظهٔ موقت آمده؟
  cachedAt: 0,        // زمان گرفتهٔ شدن داده بر حسب میلی‌ثانیه
  stale: false,       // آیا دادهٔ نمایش‌داده‌شده قدیمی است (خطای شبکه)؟
  unit: localStorage.getItem(UNIT_KEY) === "f" ? "f" : "c",
  busy: false,
};

/* ---------- ارجاع به عناصر صفحه ---------- */
const el = {
  form: document.getElementById("search-form"),
  input: document.getElementById("city-input"),
  searchButton: document.getElementById("search-button"),
  unitToggle: document.getElementById("unit-toggle"),
  recent: document.getElementById("recent-cities"),
  message: document.getElementById("message"),
  results: document.getElementById("results"),
  resultsList: document.getElementById("results-list"),
  currentCard: document.getElementById("current-card"),
  currentCity: document.getElementById("current-city"),
  currentCountry: document.getElementById("current-country"),
  currentIcon: document.getElementById("current-icon"),
  currentTemp: document.getElementById("current-temp"),
  currentFeels: document.getElementById("current-feels"),
  currentDesc: document.getElementById("current-desc"),
  currentHumidity: document.getElementById("current-humidity"),
  currentWind: document.getElementById("current-wind"),
  currentRange: document.getElementById("current-range"),
  cacheNote: document.getElementById("cache-note"),
  forecast: document.getElementById("forecast"),
  forecastGrid: document.getElementById("forecast-grid"),
};

/* ---------- ابزارهای کوچک ---------- */

/**
 * عدد را با ارقام فارسی برمی‌گرداند؛ ارقام لاتین در متن فارسی زشت است.
 */
function faNum(value, digits = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return "—";
  }
  return num.toLocaleString("fa-IR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/**
 * سلسیوس را به فارنهایت تبدیل می‌کند. تبدیل در نمایش انجام می‌شود،
 * نه در دادهٔ ذخیره‌شده.
 */
function toFahrenheit(celsius) {
  return (Number(celsius) * 9) / 5 + 32;
}

/**
 * دما را با یکای انتخاب‌شدهٔ کاربر به شکل «۲۳°C» برمی‌گرداند.
 */
function formatTemp(celsius, digits = 0) {
  if (!Number.isFinite(Number(celsius))) {
    return "—";
  }
  const value = state.unit === "f" ? toFahrenheit(celsius) : Number(celsius);
  const suffix = state.unit === "f" ? "°F" : "°C";
  return `${faNum(value, digits)}${suffix}`;
}

/**
 * کد وضعیت هوا را به توضیح فارسی و شکل نماد تبدیل می‌کند؛ کد
 * ناشناخته «نامشخص» نمایش داده می‌شود.
 */
function describeCode(code) {
  return WEATHER_CODES[Number(code)] || { label: "نامشخص", kind: "unknown" };
}

/* تکه‌های مشترک نمادها: خورشید، ابر، قطره‌ها، دانه‌های برف و آذرخش.
   همهٔ نمادها SVG درون‌خطی‌اند تا به قلم ایموجی دستگاه وابسته نباشند. */
const ICON_PARTS = {
  sun: `
    <circle cx="32" cy="30" r="10" fill="#ffc247" />
    <g stroke="#ffc247" stroke-width="3" stroke-linecap="round">
      <line x1="32" y1="10" x2="32" y2="15" />
      <line x1="32" y1="45" x2="32" y2="50" />
      <line x1="12" y1="30" x2="17" y2="30" />
      <line x1="47" y1="30" x2="52" y2="30" />
      <line x1="18" y1="16" x2="21.5" y2="19.5" />
      <line x1="42.5" y1="40.5" x2="46" y2="44" />
      <line x1="46" y1="16" x2="42.5" y2="19.5" />
      <line x1="21.5" y1="40.5" x2="18" y2="44" />
    </g>`,
  cloud: `<path d="M21 46h22a9.5 9.5 0 0 0 1.2-18.9A14 14 0 0 0 17.4 30 8.5 8.5 0 0 0 21 46Z" fill="var(--icon-cloud, #eef4ff)" />`,
  cloudBack: `<path d="M24 41h20a8 8 0 0 0 1-15.9A12 12 0 0 0 21 26.7 7.2 7.2 0 0 0 24 41Z" fill="var(--icon-cloud-back, #cfe0f7)" />`,
  drops: `
    <g stroke="#a9d5ff" stroke-width="3.2" stroke-linecap="round">
      <line x1="24" y1="50" x2="21" y2="56" />
      <line x1="33" y1="50" x2="30" y2="56" />
      <line x1="42" y1="50" x2="39" y2="56" />
    </g>`,
  drizzle: `
    <g stroke="#a9d5ff" stroke-width="3" stroke-linecap="round">
      <line x1="26" y1="50" x2="24" y2="55" />
      <line x1="36" y1="50" x2="34" y2="55" />
    </g>`,
  flakes: `
    <g stroke="#e8f4ff" stroke-width="2.4" stroke-linecap="round">
      <line x1="24" y1="50" x2="24" y2="57" />
      <line x1="21" y1="53.5" x2="27" y2="53.5" />
      <line x1="35" y1="50" x2="35" y2="57" />
      <line x1="32" y1="53.5" x2="38" y2="53.5" />
      <line x1="44" y1="50" x2="44" y2="57" />
      <line x1="41" y1="53.5" x2="47" y2="53.5" />
    </g>`,
  bolt: `<path d="M34 46l-8 12h7l-3 8 11-13h-7l4-7Z" fill="#ffd166" />`,
  fogLines: `
    <g stroke="#dbe6f5" stroke-width="3" stroke-linecap="round">
      <line x1="20" y1="50" x2="44" y2="50" />
      <line x1="24" y1="56" x2="40" y2="56" />
    </g>`,
};

/**
 * نماد SVG وضعیت هوا را برمی‌گرداند. شکل هر گروه از کدها با
 * ICON_PARTS ساخته می‌شود و برای کارت اصلی و کارت‌های پیش‌بینی
 * یکسان است.
 */
function weatherIcon(code) {
  const kind = describeCode(code).kind;
  let body = "";

  switch (kind) {
    case "clear":
      body = ICON_PARTS.sun;
      break;
    case "partly":
      body = `<g transform="translate(6,-2) scale(0.78)">${ICON_PARTS.sun}</g>` + ICON_PARTS.cloud;
      break;
    case "cloudy":
      body = ICON_PARTS.cloud;
      break;
    case "fog":
      body = ICON_PARTS.cloud + ICON_PARTS.fogLines;
      break;
    case "drizzle":
      body = ICON_PARTS.cloud + ICON_PARTS.drizzle;
      break;
    case "rain":
      body = ICON_PARTS.cloud + ICON_PARTS.drops;
      break;
    case "shower":
      body = ICON_PARTS.cloudBack + ICON_PARTS.cloud + ICON_PARTS.drops;
      break;
    case "snow":
      body = ICON_PARTS.cloud + ICON_PARTS.flakes;
      break;
    case "snowshower":
      body = ICON_PARTS.cloudBack + ICON_PARTS.cloud + ICON_PARTS.flakes;
      break;
    case "storm":
      body = ICON_PARTS.cloud + ICON_PARTS.bolt;
      break;
    default:
      body = ICON_PARTS.cloud;
  }

  return `<svg viewBox="0 0 64 64" role="img" aria-hidden="true" focusable="false">${body}</svg>`;
}

/**
 * فاصلهٔ زمانی تا زمان داده‌شده را به فارسی و گردشده برمی‌گرداند
 * (مثلاً «۳ دقیقه پیش»).
 */
function timeAgo(timestamp) {
  const diffMinutes = Math.max(0, Math.round((Date.now() - timestamp) / 60000));
  if (diffMinutes < 1) {
    return "همین حالا";
  }
  if (diffMinutes < 60) {
    return `${faNum(diffMinutes)} دقیقه پیش`;
  }
  const hours = Math.floor(diffMinutes / 60);
  return `${faNum(hours)} ساعت پیش`;
}

/**
 * نام روز هفته را به فارسی می‌دهد؛ روز اول فهرست «امروز» است.
 */
function dayLabel(isoDate, index) {
  if (index === 0) {
    return "امروز";
  }
  const date = new Date(`${isoDate}T12:00:00`);
  return date.toLocaleDateString("fa-IR", { weekday: "long" });
}

/* ---------- پیام‌ها و وضعیت انتظار ---------- */

/**
 * پیام را داخل صفحه نشان می‌دهد؛ هیچ‌جا از alert استفاده نمی‌شود.
 * type یکی از error، info یا warning است.
 */
function showMessage(text, type = "error") {
  const allowed = ["error", "info", "warning"];
  const kind = allowed.includes(type) ? type : "error";
  el.message.textContent = text;
  el.message.className = `message is-${kind}`;
  el.message.hidden = false;
}

/** پیام فعلی را پاک می‌کند. */
function clearMessage() {
  el.message.hidden = true;
  el.message.textContent = "";
}

/**
 * هنگام انتظار برای پاسخ، دکمه‌ها را غیرفعال می‌کند تا تقاضای
 * تکراری فرستاده نشود.
 */
function setBusy(isBusy) {
  state.busy = isBusy;
  el.searchButton.disabled = isBusy;
  el.unitToggle.disabled = isBusy && !state.forecast;
  el.searchButton.textContent = isBusy ? "در حال گرفتن…" : "جستجو";
}

/* ---------- تقاضا به سرویس‌ها ---------- */

/**
 * نام شهر را به رابط جستجوی مکان می‌فرستد و فهرست مکان‌ها را
 * برمی‌گرداند. نبودن فیلد results یعنی شهری پیدا نشده است.
 */
async function geocodeCity(name) {
  const url = `${GEOCODING_URL}?name=${encodeURIComponent(name)}&count=5&language=fa`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error("geocoding-failed");
  }
  const data = await response.json();
  if (!Array.isArray(data.results) || data.results.length === 0) {
    return [];
  }
  return data.results.map((item) => ({
    name: item.name,
    admin1: item.admin1 || "",
    country: item.country || "",
    latitude: item.latitude,
    longitude: item.longitude,
  })).filter((place, index, list) =>
    /* مکان‌های تکراری با مختصات یکسان فقط یک بار در فهرست می‌آیند */
    list.findIndex((other) =>
      Number(other.latitude).toFixed(3) === Number(place.latitude).toFixed(3) &&
      Number(other.longitude).toFixed(3) === Number(place.longitude).toFixed(3)) === index);
}

/**
 * کلید حافظهٔ موقت را از مختصات می‌سازد (نه از متن جستجو) تا
 * «تبریز» و «Tabriz» یک کلید داشته باشند.
 */
function cacheKey(place) {
  return `${CACHE_PREFIX}${Number(place.latitude).toFixed(3)},${Number(place.longitude).toFixed(3)}`;
}

/**
 * پاسخ رابط دوم را برای یک مکان می‌گیرد: هوای فعلی و پیش‌بینی
 * روزانهٔ هفت روز.
 */
async function fetchForecast(place) {
  const params = new URLSearchParams({
    latitude: place.latitude,
    longitude: place.longitude,
    current:
      "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day",
    daily:
      "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    timezone: "auto",
    forecast_days: "7",
  });
  const response = await fetch(`${FORECAST_URL}?${params.toString()}`);
  if (!response.ok) {
    throw new Error("forecast-failed");
  }
  return response.json();
}

/**
 * دادهٔ ذخیره‌شدهٔ یک مکان را می‌خواند. اگر کلید نبود یا محتوا
 * ناقص بود، null برمی‌گرداند.
 */
function readCache(place) {
  try {
    const raw = localStorage.getItem(cacheKey(place));
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.savedAt || !parsed.data) {
      return null;
    }
    return parsed;
  } catch (error) {
    return null;
  }
}

/**
 * پاسخ رابط دوم را همراه با زمان دریافت در حافظهٔ موقت ذخیره
 * می‌کند تا جستجوی دوبارهٔ همان شهر تقاضای تازه نفرستد.
 */
function writeCache(place, data) {
  try {
    localStorage.setItem(cacheKey(place), JSON.stringify({ savedAt: Date.now(), data }));
  } catch (error) {
    /* اگر حافظه پر بود، نبود کش مانع کار صفحه نمی‌شود */
  }
}

/* ---------- نمایش ---------- */

/**
 * یک span با جهت چپ‌به‌راست می‌سازد تا عدد و یکای لاتین (مثل «۱۱٫۲ km/h»
 * یا «۰°C») داخل متن فارسی وارونه نشوند.
 */
function ltrSpan(text, extraClass = "") {
  const span = document.createElement("span");
  span.className = `ltr-value${extraClass ? " " + extraClass : ""}`;
  span.setAttribute("dir", "ltr");
  span.textContent = text;
  return span;
}

/**
 * محتوای یک عنصر را با چند تکه جایگزین می‌کند: رشته‌های معمولی متن
 * می‌شوند و هر span دست‌نخورده اضافه می‌شود.
 */
function setParts(element, parts) {
  element.innerHTML = "";
  parts.forEach((part) => {
    element.append(typeof part === "string" ? document.createTextNode(part) : part);
  });
}

/**
 * کارت هوای فعلی را پر می‌کند و کلاس روز/شب را بر اساس is_day
 * می‌گذارد (رنگ‌ها فقط در CSS تعریف شده‌اند).
 */
function renderCurrent(place, data) {
  const current = data.current || {};
  const daily = data.daily || {};
  const description = describeCode(current.weather_code);

  el.currentCity.textContent = place.name;
  el.currentCountry.textContent = [place.admin1, place.country].filter(Boolean).join("، ");
  el.currentIcon.innerHTML = weatherIcon(current.weather_code);
  el.currentTemp.textContent = formatTemp(current.temperature_2m);
  /* «احساس» فارسی است و عدد با یکا باید جدا و چپ‌به‌راست بماند */
  setParts(el.currentFeels, ["احساس ", ltrSpan(formatTemp(current.apparent_temperature))]);
  el.currentDesc.textContent = description.label;

  const humidityUnit = (data.current_units && data.current_units.relative_humidity_2m) || "%";
  el.currentHumidity.textContent = `${faNum(current.relative_humidity_2m)}${humidityUnit}`;

  const windUnit = (data.current_units && data.current_units.wind_speed_10m) || "km/h";
  setParts(el.currentWind, [ltrSpan(`${faNum(current.wind_speed_10m, 1)} ${windUnit}`)]);

  const max = daily.temperature_2m_max ? daily.temperature_2m_max[0] : NaN;
  const min = daily.temperature_2m_min ? daily.temperature_2m_min[0] : NaN;
  /* بیشینه اول می‌آید تا در چیدمان راست‌به‌چپ سمت راست بنشیند */
  setParts(el.currentRange, [ltrSpan(formatTemp(max)), " / ", ltrSpan(formatTemp(min))]);

  el.currentCard.classList.toggle("is-day", Number(current.is_day) === 1);
  el.currentCard.classList.toggle("is-night", Number(current.is_day) === 0);
  el.currentCard.hidden = false;
}

/**
 * هفت کارت پیش‌بینی را می‌سازد؛ ستون‌های daily موازی‌اند، پس
 * اطلاعات روز i در خانهٔ i هر آرایه است.
 */
function renderForecast(daily) {
  el.forecastGrid.innerHTML = "";
  const days = (daily && daily.time) || [];

  days.forEach((isoDate, index) => {
    const description = describeCode(daily.weather_code[index]);
    const rain = daily.precipitation_probability_max
      ? daily.precipitation_probability_max[index]
      : null;

    const card = document.createElement("article");
    card.className = `forecast-card${index === 0 ? " is-today" : ""}`;

    const day = document.createElement("p");
    day.className = "forecast-day";
    day.textContent = dayLabel(isoDate, index);

    const icon = document.createElement("p");
    icon.className = "forecast-icon";
    icon.innerHTML = weatherIcon(daily.weather_code[index]);
    icon.setAttribute("aria-label", description.label);

    const temps = document.createElement("p");
    temps.className = "forecast-temps";
    temps.setAttribute("aria-label", `بیشینه ${formatTemp(daily.temperature_2m_max[index])} و کمینه ${formatTemp(daily.temperature_2m_min[index])}`);
    const max = ltrSpan(`↑ ${formatTemp(daily.temperature_2m_max[index])}`, "max");
    const min = ltrSpan(`↓ ${formatTemp(daily.temperature_2m_min[index])}`, "min");
    temps.append(max, min);

    const rainLine = document.createElement("p");
    rainLine.className = "forecast-rain";
    rainLine.textContent = rain === null || rain === undefined
      ? "بارش: —"
      : `بارش: ${faNum(rain)}٪`;

    card.append(day, icon, temps, rainLine);
    el.forecastGrid.append(card);
  });

  el.forecast.hidden = days.length === 0;
}

/**
 * برچسب حافظهٔ موقت را زیر کارت اصلی نمایش می‌دهد؛ برای دادهٔ
 * کهنه عبارت «دادهٔ قدیمی» می‌آید.
 */
function renderCacheNote() {
  if (state.stale) {
    el.cacheNote.textContent = `دادهٔ قدیمی — گرفته‌شده ${timeAgo(state.cachedAt)} (سرویس در دسترس نبود)`;
    el.cacheNote.classList.add("is-stale");
    el.cacheNote.hidden = false;
    return;
  }
  el.cacheNote.classList.remove("is-stale");
  if (state.fromCache) {
    el.cacheNote.textContent = `از حافظهٔ موقت — ${timeAgo(state.cachedAt)} گرفته شده`;
    el.cacheNote.hidden = false;
    return;
  }
  el.cacheNote.hidden = true;
}

/**
 * کل صفحه را از روی وضعیت جاری دوباره می‌سازد؛ هنگام تغییر یکا
 * فقط همین تابع صدا زده می‌شود و تقاضایی فرستاده نمی‌شود.
 */
function renderAll() {
  if (!state.place || !state.forecast) {
    return;
  }
  renderCurrent(state.place, state.forecast);
  renderForecast(state.forecast.daily);
  renderCacheNote();
}

/* ---------- شهرهای اخیر ---------- */

/**
 * فهرست پنج شهر آخر را از حافظهٔ مرورگر می‌خواند.
 */
function readRecent() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

/**
 * دکمه‌های شهرهای اخیر را می‌سازد؛ کلیک روی هر دکمه هوای همان
 * شهر را بدون جستجوی دوباره نشان می‌دهد.
 */
function renderRecent() {
  const items = readRecent();
  el.recent.innerHTML = "";
  el.recent.hidden = items.length === 0;
  /* برچسب «اخیر» هم وقتی فهرست خالی است پنهان می‌شود */
  el.recent.closest(".recent-wrap").hidden = items.length === 0;

  items.forEach((item) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "recent-chip";
    chip.textContent = item.name;
    chip.title = [item.admin1, item.country].filter(Boolean).join("، ");
    chip.addEventListener("click", () => {
      el.input.value = item.name;
      hideResults();
      clearMessage();
      /* remember: true یعنی این شهر دوباره «دیده‌شده» حساب می‌شود و
         به ابتدای فهرست شهرهای اخیر می‌رود. */
      loadWeather(item);
    });
    el.recent.append(chip);
  });
}

/**
 * مکان دیده‌شده را به فهرست شهرهای اخیر اضافه می‌کند؛ شهر تکراری
 * به ابتدای فهرست منتقل می‌شود و فهرست به پنج شهر محدود می‌ماند.
 */
function addRecent(place) {
  const items = readRecent().filter(
    (item) =>
      Number(item.latitude).toFixed(3) !== Number(place.latitude).toFixed(3) ||
      Number(item.longitude).toFixed(3) !== Number(place.longitude).toFixed(3),
  );
  items.unshift(place);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(items.slice(0, MAX_RECENT)));
  } catch (error) {
    /* ذخیره نشدن فهرست مانع نمایش هوا نمی‌شود */
  }
  renderRecent();
}

/* ---------- جریان اصلی ---------- */

/**
 * نتایج جستجو را به شکل فهرست دکمه نشان می‌دهد و انتخاب کاربر را
 * به گرفتن هوا وصل می‌کند.
 */
function renderResults(places) {
  el.resultsList.innerHTML = "";
  places.forEach((place) => {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "result-button";

    const city = document.createElement("span");
    city.className = "result-city";
    city.textContent = place.name;

    const region = document.createElement("span");
    region.className = "result-region";
    region.textContent = [place.admin1, place.country].filter(Boolean).join("، ");

    button.append(city, region);
    button.addEventListener("click", () => {
      hideResults();
      loadWeather(place);
    });

    li.append(button);
    el.resultsList.append(li);
  });
  el.results.hidden = places.length === 0;
}

/** فهرست نتایج را پنهان و خالی می‌کند. */
function hideResults() {
  el.results.hidden = true;
  el.resultsList.innerHTML = "";
}

/**
 * هوا را برای یک مکان مشخص می‌آورد: اگر کش تازه بود از کش، وگرنه
 * تقاضای تازه. در خطای شبکه، دادهٔ قدیمی همان شهر با برچسب
 * «دادهٔ قدیمی» نمایش داده می‌شود.
 */
async function loadWeather(place, { remember = true } = {}) {
  if (state.busy) {
    return;
  }
  setBusy(true);
  clearMessage();

  const cached = readCache(place);
  const isFresh = cached && Date.now() - cached.savedAt < CACHE_TTL_MS;

  if (isFresh) {
    state.place = place;
    state.forecast = cached.data;
    state.fromCache = true;
    state.stale = false;
    state.cachedAt = cached.savedAt;
    renderAll();
    setBusy(false);
    if (remember) {
      addRecent(place);
    }
    return;
  }

  try {
    const data = await fetchForecast(place);
    writeCache(place, data);
    state.place = place;
    state.forecast = data;
    state.fromCache = false;
    state.stale = false;
    state.cachedAt = Date.now();
    renderAll();
    if (remember) {
      addRecent(place);
    }
  } catch (error) {
    if (cached) {
      state.place = place;
      state.forecast = cached.data;
      state.fromCache = false;
      state.stale = true;
      state.cachedAt = cached.savedAt;
      renderAll();
      showMessage("ارتباط با سرویس هواشناسی برقرار نشد؛ دادهٔ قدیمی این شهر نمایش داده شد.", "warning");
    } else {
      showMessage("ارتباط با سرویس هواشناسی برقرار نشد. اتصال اینترنت را بررسی کن و دوباره تلاش کن.");
    }
  } finally {
    setBusy(false);
  }
}

/**
 * جستجو را انجام می‌دهد: کادر خالی تقاضا نمی‌فرستد، یک نتیجه
 * مستقیم باز می‌شود و چند نتیجه در فهرست انتخاب نشان داده می‌شوند.
 */
async function handleSearch(event) {
  event.preventDefault();
  if (state.busy) {
    return;
  }
  clearMessage();
  hideResults();

  const query = el.input.value.trim();
  if (!query) {
    showMessage("نام شهر را بنویس تا جستجو کنم.");
    el.input.focus();
    return;
  }

  setBusy(true);
  try {
    const places = await geocodeCity(query);
    if (places.length === 0) {
      /* جملهٔ خواسته‌شده در صورت پروژه حفظ می‌شود و یک راهنمای کوتاه
         هم اضافه می‌گردد، چون سرویس برخی نام‌های فارسی را نمی‌شناسد. */
      showMessage("شهری با این نام پیدا نشد. اگر نام فارسی بود، نام انگلیسی شهر را هم امتحان کن.");
      return;
    }
    if (places.length === 1) {
      el.input.value = places[0].name;
      /* دکمه پیش از تحویل کار به loadWeather آزاد می‌شود، وگرنه
         همان تابع خودش را «مشغول» می‌بیند و کار را رها می‌کند. */
      setBusy(false);
      await loadWeather(places[0]);
      return;
    }
    renderResults(places);
    showMessage(`${faNum(places.length)} شهر هم‌نام پیدا شد؛ یکی را انتخاب کن.`, "info");
  } catch (error) {
    showMessage("جستجوی شهر انجام نشد. اتصال اینترنت را بررسی کن و دوباره تلاش کن.");
  } finally {
    setBusy(false);
  }
}

/**
 * یکای نمایش را بین سلسیوس و فارنهایت عوض می‌کند، انتخاب کاربر
 * را ذخیره می‌کند و صفحه را از دادهٔ موجود دوباره می‌سازد؛ هیچ
 * تقاضای تازه‌ای فرستاده نمی‌شود.
 */
function toggleUnit() {
  state.unit = state.unit === "c" ? "f" : "c";
  try {
    localStorage.setItem(UNIT_KEY, state.unit);
  } catch (error) {
    /* ذخیره نشدن انتخاب کاربر مانع کار صفحه نمی‌شود */
  }
  updateUnitButton();
  renderAll();
}

/** برچسب دکمهٔ یکا را با وضعیت فعلی هم‌سو می‌کند. */
function updateUnitButton() {
  const isFahrenheit = state.unit === "f";
  el.unitToggle.textContent = `یکا: ${isFahrenheit ? "°F" : "°C"}`;
  el.unitToggle.setAttribute("aria-pressed", isFahrenheit ? "true" : "false");
  el.unitToggle.setAttribute(
    "aria-label",
    isFahrenheit ? "تغییر یکا به سلسیوس" : "تغییر یکا به فارنهایت",
  );
  el.unitToggle.title = isFahrenheit ? "تغییر به سلسیوس" : "تغییر به فارنهایت";
}

/** نقطهٔ شروع: اتصال شنونده‌ها و ساخت فهرست شهرهای اخیر. */
function init() {
  el.form.addEventListener("submit", handleSearch);
  el.unitToggle.addEventListener("click", toggleUnit);
  updateUnitButton();
  renderRecent();
}

init();
