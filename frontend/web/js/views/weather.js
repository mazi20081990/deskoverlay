// 天气卡：当天 + 未来 3 天预报（首页 span-2 卡）。
// 数据源 sojson 中国天气网镜像（免 key、国内直连可用）：
//   http://t.weather.sojson.com/api/weather/city/{城市代码}
//   返回 data.wendu（当前温度）/ data.forecast[]（15 天：type/high/low/week/日期）
// ⛔ Open-Meteo 在国内网络不可达（实测 connect timeout），故不用。
// 城市代码 = 中国天气网 citykey（蚌埠 101220201）。换城市改 PLACE.cityKey 即可。
// 模块内缓存 1 小时（天气数据小时级更新足够，避免每次重绘都打接口）。
import { invoke } from "../bus.js";
import { esc } from "../utils.js";
import { ICON_REFRESH } from "../icons.js";

// WMO 风格 emoji：按天气类型文案粗分图标
const TYPE_ICON = (t) => {
  const s = String(t || "");
  if (s.includes("雷")) return "⛈️";
  if (s.includes("雨")) return s.includes("小") ? "🌦️" : "🌧️";
  if (s.includes("雪")) return "❄️";
  if (s.includes("雾") || s.includes("霾")) return "🌫️";
  if (s.includes("阴")) return "☁️";
  if (s.includes("多云")) return "⛅";
  if (s.includes("晴")) return "☀️";
  return "🌡️";
};

const PLACE = { name: "蚌埠", cityKey: "101220201" };

let cache = { at: 0, data: null };
const TTL = 60 * 60 * 1000; // 1 小时

async function fetchWeather() {
  if (cache.data && Date.now() - cache.at < TTL) return cache.data;
  const raw = await invoke("http_get", {
    url: `http://t.weather.sojson.com/api/weather/city/${PLACE.cityKey}`,
  });
  const j = JSON.parse(raw);
  if (!j || j.status !== 200 || !j.data || !Array.isArray(j.data.forecast)) {
    throw new Error(j?.message || "接口返回异常");
  }
  const d = j.data;
  const today = {
    wendu: d.wendu || "—",
    shidu: d.shidu || "",
    quality: d.quality || "",
    pm25: d.pm25 ?? null,
    forecast: d.forecast.slice(0, 4).map((f) => ({
      date: f.date || "",        // 如 "26日"
      week: f.week || "",        // 如 "周四"
      type: f.type || "—",
      high: String(f.high || "").replace("高温 ", "").replace("℃", ""),
      low: String(f.low || "").replace("低温 ", "").replace("℃", ""),
      sunrise: f.sunrise || "", sunset: f.sunset || "",
    })),
  };
  cache = { at: Date.now(), data: today };
  return today;
}

const FALLBACK = null;

export function renderWeatherCard(card) {
  if (!card) return;
  const body = card.querySelector("[data-body]");
  const extra = card.querySelector("[data-extra]");
  if (!body) return;

  if (extra) {
    extra.innerHTML = `<button class="cr-refresh" data-weather-refresh aria-label="刷新天气">${ICON_REFRESH}</button>`;
    const btn = extra.querySelector("[data-weather-refresh]");
    if (btn) {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        cache = { at: 0, data: null }; // 手动刷新强制重拉
        load(body, btn);
      });
    }
  }
  load(body, extra?.querySelector("[data-weather-refresh]"));
}

async function load(body, btn) {
  btn?.classList.add("is-busy");
  body.innerHTML = `<div class="weather-card"><div class="weather-empty">天气加载中…</div></div>`;
  try {
    const w = await fetchWeather();
    paint(body, w, false);
  } catch (_) {
    paint(body, FALLBACK, true);
  } finally {
    btn?.classList.remove("is-busy");
  }
}

function paint(body, w, offline) {
  if (!w) {
    body.innerHTML = `<div class="weather-card weather-offline"><div class="weather-empty">天气获取失败（网络不可达），点右上角 ↻ 重试</div></div>`;
    return;
  }
  const row = (f, i) => {
    const when = i === 0 ? "今天" : (f.week || f.date);
    const hi = f.high || "—", lo = f.low || "—";
    return `<div class="weather-day${i === 0 ? " weather-day--first" : ""}">
      <span class="weather-when">${esc(when)}</span>
      <span class="weather-icon">${TYPE_ICON(f.type)}</span>
      <span class="weather-desc">${esc(f.type)}</span>
      <span class="weather-temp">${esc(lo)}° / ${esc(hi)}°</span>
    </div>`;
  };
  const t0 = w.forecast[0] || {};
  const pm = w.pm25 != null ? `PM2.5 ${w.pm25}` : "";
  body.innerHTML = `<div class="weather-card${offline ? " weather-offline" : ""}" data-weather-card>
    <div class="weather-head">
      <span class="weather-city">📍 ${esc(PLACE.name)}</span>
      <span class="weather-now">${esc(w.wendu)}℃</span>
      <span class="weather-sub">${esc(w.shidu)}${pm ? " · " + esc(pm) : ""}${w.quality ? " · " + esc(w.quality) : ""}</span>
    </div>
    <div class="weather-rows">${w.forecast.map((f, i) => row(f, i)).join("")}</div>
  </div>`;
}


// -------------------- 表头天气（2026-11-26 YG 要求：天气挪到顶部时钟条） --------------------
// 卡片形式取消（CARDS 里的 weather 已删），改成表头右侧一个紧凑胶囊：
//   ☀️ 蚌埠 8° 晴（3°~15°）
// 鼠标悬停看未来三天；点一下强制刷新。30 分钟自动拉一次，不干扰主线程。
let tbTimer = null;

async function paintTopbar(el, force) {
  if (force) cache = { at: 0, data: null };
  el.innerHTML = `<span class="mcw-icon">🌡️</span><span class="mcw-temp">读取中…</span>`;
  try {
    const w = await fetchWeather();
    const t0 = w.forecast[0] || {};
    const tip = w.forecast.map((f, i) => `${i === 0 ? "今天" : f.week || f.date}  ${f.type}  ${f.low}°~${f.high}°`).join("\n");
    el.innerHTML = `<span class="mcw-icon">${TYPE_ICON(t0.type)}</span>
      <span class="mcw-city">${esc(PLACE.name)}</span>
      <span class="mcw-temp">${esc(w.wendu)}°</span>
      <span class="mcw-desc">${esc(t0.type || "")}</span>
      <span class="mcw-range">${esc(t0.low)}°~${esc(t0.high)}°</span>`;
    el.title = `${PLACE.name} ${w.wendu}℃ ${w.quality || ""}\n${tip}`;
  } catch (_) {
    el.innerHTML = `<span class="mcw-icon">🌡️</span><span class="mcw-temp">天气获取失败</span>`;
    el.title = "点一下重试";
  }
}

/// 把天气画进顶部时钟条右侧（app.js 启动时调用一次）
export function initTopbarWeather() {
  const el = document.getElementById("mc-weather");
  if (!el) return;
  el.hidden = false;
  el.setAttribute("role", "button");
  el.tabIndex = 0;
  el.addEventListener("click", () => paintTopbar(el, true));
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); paintTopbar(el, true); } });
  paintTopbar(el, false);
  tbTimer = setInterval(() => paintTopbar(el, false), 30 * 60 * 1000);
}
