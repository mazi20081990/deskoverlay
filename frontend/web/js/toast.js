// 轻量页面内提示条 —— 底部居中浮层，1.8s 后淡出。
// 样式走 style.css 的 #do-toast（用主题变量），⛔ 不再内联写死深色背景：
//   原来 background 写死 rgba(14,18,26,.92)、文字色取 var(--text)，
//   浅色主题下 --text 是深灰 → 深字压深底，看起来就是一个「没有字的黑框」
//   （YG 2026-11-26 截图反馈：点只读扫描桌面，底部多一个黑框）。

export function toast(msg) {
  const text = String(msg == null ? "" : msg).trim();
  if (!text) return; // 空消息不显示，避免又冒出一个空黑框
  let t = document.getElementById("do-toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "do-toast";
    // 只留行为相关内联（定位/层级/过渡），配色交给 CSS 主题变量
    t.style.cssText = "position:fixed;left:50%;bottom:60px;transform:translateX(-50%);z-index:12000;transition:opacity .2s;pointer-events:none;";
    document.body.appendChild(t);
  }
  t.textContent = text;
  t.style.opacity = "1";
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.style.opacity = "0"; }, 1800);
}
