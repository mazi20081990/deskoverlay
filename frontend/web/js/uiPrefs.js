// UI 偏好：全局字号 / 按模块字号 / 卡片行高 / 项目类型标签色（2026-11-29 YG）
// 全部写到 CSS 变量，改一处即时生效；持久化在 state.settings.uiPrefs。
// ⚠ 字号走 --ui-font-scale-global，style.css 里 --text-* 阶梯已乘它；
//   模块页再乘 --ui-module-scale（打开模块时按 id 设到 #module-page）。
import { state, saveState } from "./state.js";

export const LABEL_KEYS = [
  { key: "rd", name: "研发", fallbackVar: "--purple" },
  { key: "eng", name: "工程", fallbackVar: "--accent" },
  { key: "coop", name: "合作", fallbackVar: "--green" },
  { key: "other", name: "其他", fallbackVar: "--amber" },
];

const DEFAULT = {
  fontScale: 1,          // 全局字号倍率 0.8~1.4
  rowWork: 96,           // 工作桌行高 px（80~200）
  rowLife: 156,          // 生活桌行高 px（100~240）
  labelColors: { rd: "", eng: "", coop: "", other: "" }, // 空=跟随主题默认
  moduleScale: {},       // { [moduleId]: 倍率 }，空=跟随全局
};

export function prefs() {
  if (!state.settings) state.settings = {};
  let p = state.settings.uiPrefs;
  if (!p || typeof p !== "object" || Array.isArray(p)) {
    p = structuredClone(DEFAULT);
    state.settings.uiPrefs = p;
    saveState();
    return p;
  }
  if (typeof p.fontScale !== "number" || !isFinite(p.fontScale) || p.fontScale < 0.8 || p.fontScale > 1.4) p.fontScale = 1;
  if (typeof p.rowWork !== "number" || !isFinite(p.rowWork) || p.rowWork < 80 || p.rowWork > 200) p.rowWork = 96;
  if (typeof p.rowLife !== "number" || !isFinite(p.rowLife) || p.rowLife < 100 || p.rowLife > 240) p.rowLife = 156;
  if (!p.labelColors || typeof p.labelColors !== "object") p.labelColors = {};
  if (!p.moduleScale || typeof p.moduleScale !== "object") p.moduleScale = {};
  return p;
}

function colorOf(v) {
  return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : "";
}

// 应用全局偏好到 :root（字号、行高、标签色）
export function applyPrefs() {
  const p = prefs();
  const root = document.documentElement;
  root.style.setProperty("--ui-font-scale-global", String(p.fontScale));
  root.style.setProperty("--ui-row-work", `${p.rowWork}px`);
  root.style.setProperty("--ui-row-life", `${p.rowLife}px`);
  for (const { key, fallbackVar } of LABEL_KEYS) {
    const c = colorOf(p.labelColors[key]);
    const val = c || `var(${fallbackVar})`;
    root.style.setProperty(`--label-${key}`, val);
  }
  return p;
}

// 打开模块页时按模块 id 应用字号覆盖（未设置=1）
export function applyModuleScale(moduleId) {
  const p = prefs();
  const page = document.getElementById("module-page");
  if (!page) return;
  const scale = (moduleId && Number(p.moduleScale[moduleId])) || 1;
  page.style.setProperty("--ui-module-scale", String(scale));
}

// 设置面板里改值：合并 → 落盘 → 立即应用
export function updatePrefs(patch) {
  const p = prefs();
  Object.assign(p, patch);
  saveState();
  applyPrefs();
  return p;
}
