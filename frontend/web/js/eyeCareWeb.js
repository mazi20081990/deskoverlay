// 情景模式 + 全局护眼 —— 网页版视觉实现（桌面版护眼走显卡 Gamma，见 src-tauri/src/eyecare.rs）。
//
// 2026-11-26 按 YG 反馈重构，两条线彻底分开：
//
// ① 情景模式（scene，独立于护眼开关，随时可切）
//    办公 = 跟随用户自己的主题（不动任何东西）
//    阅读 = 切浅色方案（纸面感）
//    夜间 = 切深色方案 + 轻度暖色调
//    深夜 = 切深色方案 + 较强暖色调 + 轻微压暗
//    本质是「配色 + 环境光」组合，对应一天里不同的用眼场景。
//
// ② 全局护眼（eyecare，独立开关）
//    只调色温（暖色滤镜），不动配色方案。强度相比旧版减半 ——
//    旧版 2700K multiply 滤镜整屏快成褐色（YG 实测反馈），现在把色偏压住一半，
//    桌面版不受影响（网页版滤镜只作用本页面，本来就是近似）。
//
// 状态存储：state.settings.scene（"office"|"read"|"night"|"late"）；
// 进入非 office 情景时记住用户原方案（state.settings.sceneScheme），切回时还原。
import { state, saveState } from "./state.js";
import { Theme } from "./theme.js";
// ⛔ 这行漏了会直接炸掉启动链：initEyeCareWeb() 里调用 onEyeCareChange，
//    没有 import → ReferenceError → app.js 里排在后面的 initEyeCareCapsule() 不执行，
//    表现就是「顶栏护眼胶囊 + 情景切换整块消失」（YG 2026-11-26 反馈）。
import { onEyeCareChange } from "./eyeCare.js";

// ── 情景定义：scheme = 目标配色方案；tintK = 暖色层色温（null = 不加色）；
//    tintStrength = 色偏强度 0-1（multiply 前向白混合，越低越淡）；dim = 压暗幅度 0-1 ──
export const SCENES = [
  { id: "office", name: "办公", scheme: null,  tintK: null,  tintStrength: 0,   dim: 0 },
  { id: "read",   name: "阅读", scheme: "light", tintK: 5500, tintStrength: 0.25, dim: 0 },
  { id: "night",  name: "夜间", scheme: "dark",  tintK: 3800, tintStrength: 0.4,  dim: 0.04 },
  { id: "late",   name: "深夜", scheme: "dark",  tintK: 2900, tintStrength: 0.55, dim: 0.1 },
];

// ── 色温 → RGB（Tanner Helland 近似，输入 1000–40000K，输出 0–255）──
export function kelvinToRgb(kelvin) {
  const t = Math.min(40000, Math.max(1000, kelvin)) / 100;
  let r, g, b;
  if (t <= 66) {
    r = 255;
    g = Math.min(255, Math.max(0, 99.4708025861 * Math.log(t) - 161.1195681661));
  } else {
    r = Math.min(255, Math.max(0, 329.698727446 * Math.pow(t - 60, -0.1332047592)));
    g = Math.min(255, Math.max(0, 288.1221695283 * Math.pow(t - 60, -0.0755148492)));
  }
  if (t >= 66) b = 255;
  else if (t <= 19) b = 0;
  else b = Math.min(255, Math.max(0, 138.5177312231 * Math.log(t - 10) - 305.0447927307));
  return [Math.round(r), Math.round(g), Math.round(b)];
}

// 暖色混白：把色温色向白色拉近 strength 比例（1 = 完全白 = 无效果）。
// multiply 滤镜下这决定"黄到发褐"还是"微微泛暖" —— 深夜档 0.55 ≈ 旧版一半强度。
function warmColor(kelvin, strength) {
  const [r, g, b] = kelvinToRgb(kelvin);
  const mix = (c) => Math.round(255 - (255 - c) * (1 - strength));
  return `rgb(${mix(r)},${mix(g)},${mix(b)})`;
}

// ── schedule 模式：按当前时刻推算目标色温（含过渡）──
function currentKelvin() {
  const ec = state.eyeCare;
  if (!ec || ec.mode !== "schedule") return ec?.kelvin ?? 4500;
  const now = new Date();
  const cur = now.getHours() * 60 + now.getMinutes();
  const [fh, fm] = String(ec.from || "22:00").split(":").map(Number);
  const [th, tm] = String(ec.to || "07:00").split(":").map(Number);
  const from = (fh || 0) * 60 + (fm || 0);
  const to = (th || 0) * 60 + (tm || 0);
  const day = ec.dayKelvin ?? 5500;
  const night = ec.nightKelvin ?? 3400;
  const inNight = from > to
    ? (cur >= from || cur < to)          // 跨午夜（如 22:00–07:00）
    : (cur >= from && cur < to);         // 同日内
  const trans = Math.max(1, ec.transitionMin ?? 30);
  const lerp = (a, b, k) => Math.round(a + (b - a) * Math.min(1, Math.max(0, k)));
  const boundaries = [from, to];
  for (const bRaw of boundaries) {
    const candidates = [bRaw, bRaw - 1440, bRaw + 1440]; // 处理跨午夜
    for (const b of candidates) {
      const dist = Math.abs(cur - b);
      if (dist <= trans) {
        const goingDay = b === (from > to ? to : from) ? true : false;
        const k = goingDay ? 0.5 + dist / (2 * trans) : 0.5 - dist / (2 * trans);
        return lerp(night, day, k);
      }
    }
  }
  return inNight ? night : day;
}

function sceneOf() {
  const id = state.settings?.scene || "office";
  return SCENES.find((s) => s.id === id) || SCENES[0];
}

// ── DOM 层 ──
let sceneTintEl = null; // 情景暖色层
let sceneDimEl = null;  // 情景压暗层
let tintEl = null;      // 护眼色温层（multiply 暖色）
let dimEl = null;       // 护眼亮度层（黑色半透明）

function mkLayer(id, extra) {
  const el = document.createElement("div");
  el.id = id;
  el.style.cssText = "position:fixed;inset:0;pointer-events:none;display:none;" + extra;
  return el;
}

function ensureLayers() {
  if (tintEl) return;
  sceneTintEl = mkLayer("scene-web-tint", "mix-blend-mode:multiply;opacity:1;transition:background-color .5s ease;z-index:2147482990");
  sceneDimEl = mkLayer("scene-web-dim", "background:#000;transition:opacity .5s ease;z-index:2147482991");
  tintEl = mkLayer("eyecare-web-tint", "mix-blend-mode:multiply;opacity:1;transition:background-color .4s ease;z-index:2147483000");
  dimEl = mkLayer("eyecare-web-dim", "background:#000;transition:opacity .4s ease;z-index:2147483001");
  const mount = () => {
    for (const el of [sceneTintEl, sceneDimEl, tintEl, dimEl]) document.body.appendChild(el);
  };
  if (document.body) mount();
  else document.addEventListener("DOMContentLoaded", mount, { once: true });
}

// ── 情景 → 配色方案切换（进情景记原方案，回 office 还原）──
function applySceneScheme() {
  const scene = sceneOf();
  if (!state.settings) state.settings = {};
  if (scene.scheme) {
    // 第一次进入非 office 情景：记住用户自己的方案（只记一次，之后切夜间/深夜不覆盖）
    if (!state.settings.sceneScheme) {
      state.settings.sceneScheme = state.theme?.scheme || "dark";
      saveState();
    }
    if (state.theme?.scheme !== scene.scheme) Theme.setScheme(scene.scheme, { persist: false });
  } else {
    // 回 office：还原进情景前的方案
    if (state.settings.sceneScheme && state.theme?.scheme !== state.settings.sceneScheme) {
      Theme.setScheme(state.settings.sceneScheme, { persist: false });
    }
    if (state.settings.sceneScheme) { delete state.settings.sceneScheme; saveState(); }
  }
}

/// 切换情景（供胶囊/设置页调用）。写 state 并整体重绘。
export function setScene(id) {
  if (!SCENES.some((s) => s.id === id)) return;
  if (!state.settings) state.settings = {};
  state.settings.scene = id;
  saveState();
  applyAll();
}

function applyScene() {
  ensureLayers();
  applySceneScheme();
  const scene = sceneOf();
  if (!scene.tintK) {
    sceneTintEl.style.display = "none";
    sceneDimEl.style.display = "none";
    return;
  }
  // 纯色温色 + 用 opacity 控制强弱：opacity 是「在 normal 与 multiply 之间插值」，
  // 效果线性可控；反过来把颜色混白到接近 #fff 再 multiply，几乎等于没开（旧版毛病）。
  sceneTintEl.style.backgroundColor = warmColor(scene.tintK, 0);
  sceneTintEl.style.opacity = String(Math.min(0.85, scene.tintStrength * 1.6));
  sceneTintEl.style.display = "block";
  sceneDimEl.style.opacity = String(scene.dim);
  sceneDimEl.style.display = scene.dim > 0 ? "block" : "none";
}

// ── 护眼滤镜（独立层，叠加在情景之上；强度较旧版减半）──
function applyEyeCare() {
  ensureLayers();
  const ec = state.eyeCare;
  const on = !!ec?.enabled;
  if (!on) {
    tintEl.style.display = "none";
    dimEl.style.display = "none";
    return;
  }
  const kelvin = currentKelvin();
  // ⛔ 三次调整的历史（别再往回调）：
  //    v1 原色 multiply（2700K ≈ rgb(255,196,137)）→ 整屏发褐，太狠；
  //    v2 向白混 50% → 几乎看不出来，YG 反问「开启和没开启有区别吗」；
  //    v3（现在）纯色温色 + opacity 权重：4500K 下 ≈ 18% 的暖色叠加，明显但不脏。
  const softK = Math.max(2700, kelvin);
  const strength = Math.min(0.85, Math.max(0.15, Number(ec.strength) || 0.55));
  tintEl.style.backgroundColor = warmColor(softK, 0);
  tintEl.style.opacity = String(strength);
  tintEl.style.display = "block";
  const br = Math.min(100, Math.max(30, Number(ec.brightness) || 90));
  // 亮度：90 → 0.035（几乎看不出）；70 → 0.105；30 → 0.245。比原来明显一档。
  dimEl.style.opacity = String(Math.max(0, ((100 - br) / 100) * 0.35));
  dimEl.style.display = dimEl.style.opacity === "0" ? "none" : "block";
}

function applyAll() {
  applyScene();
  applyEyeCare();
}

// schedule 模式下色温随时刻变化：每分钟重算一次（仅当开启且为 schedule 时有开销）
setInterval(() => {
  if (state.eyeCare?.enabled && state.eyeCare?.mode === "schedule") applyEyeCare();
}, 60 * 1000);

/// 初始化（app.js 启动时调用，在 initEyeCare 之后）。
export function initEyeCareWeb() {
  if (typeof window !== "undefined" && (window.__TAURI__ || window.__TAURI_INTERNALS__)) return; // 桌面版交给 Rust
  ensureLayers();
  applyAll();
  onEyeCareChange(() => applyEyeCare()); // 护眼配置变化 → 只重绘护眼层（情景层不动）
}

/// 重绘（护眼配置变化时由 eyeCare.js 广播调用）
export function refreshSceneLayers() {
  applyAll();
}
