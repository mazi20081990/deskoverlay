// 通用小工具：HTML 转义、本地日期/时间字符串、唯一 id 生成。各层模块共用。

// HTML 转义（null-safe）：用于把动态文本安全嵌入 innerHTML 与属性值
export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// 本地日期 key：YYYY-MM-DD（默认当前时刻）
export const ymd = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// 本地时刻：HH:MM（默认当前时刻）
export const hhmm = (d = new Date()) =>
  `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

// 本地「M月D日」：节日/假期提示用（app.js 与 festivals.js 共用，原各自定义一份）
export const fmtMD = (d) => `${d.getMonth() + 1}月${d.getDate()}日`;

// 本地唯一 id：前缀 + 时间基 36 + 6 位随机后缀（同毫秒内不碰撞）
export const uid = (prefix) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
// -------------------- 浮层定位（必须考虑全局 zoom）--------------------
// ⛔ style.css 里 html{zoom:1.08} 是给 22 寸屏放大字体用的。
//    zoom 生效时 getBoundingClientRect()/clientX 返回的是**已缩放**的视觉坐标，
//    而 position:fixed 的 left/top 要的是**布局坐标** —— 直接相减会让浮层整体偏下偏右
//    （实测 1440x900 下，靠近底部的浮层会偏 45px，看起来「弹到别处」）。
//    统一走这两个函数，别在各处自己算 Math.min(rect.left, innerWidth - w - 8)。
export function zoomScale() {
  const z = parseFloat(getComputedStyle(document.documentElement).zoom);
  return Number.isFinite(z) && z > 0 ? z : 1;
}

/// 把 fixed 浮层放在某个元素下方（放不下自动翻到上方），并在视口内夹取。
export function placeFixedBelow(el, anchorEl, { gap = 6, align = "left" } = {}) {
  const z = zoomScale();
  const r = anchorEl.getBoundingClientRect();
  const w = el.offsetWidth, h = el.offsetHeight;      // 布局像素
  const vw = window.innerWidth / z, vh = window.innerHeight / z;
  let left = align === "right" ? r.right / z - w : r.left / z;
  let top = r.bottom / z + gap;
  if (top + h > vh - 8) top = r.top / z - gap - h;    // 下方放不下 → 翻到上方
  el.style.left = Math.max(8, Math.min(left, vw - w - 8)) + "px";
  el.style.top = Math.max(8, Math.min(top, vh - h - 8)) + "px";
}

/// 把 fixed 浮层放在鼠标点（clientX/clientY）处，并在视口内夹取。
export function placeFixedAtPoint(el, x, y) {
  const z = zoomScale();
  const w = el.offsetWidth, h = el.offsetHeight;
  const vw = window.innerWidth / z, vh = window.innerHeight / z;
  el.style.left = Math.max(8, Math.min(x / z, vw - w - 8)) + "px";
  el.style.top = Math.max(8, Math.min(y / z, vh - h - 8)) + "px";
}
