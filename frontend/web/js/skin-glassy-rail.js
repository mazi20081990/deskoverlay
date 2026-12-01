// 玻璃仪表盘皮肤侧栏：把现有导航 DOM 搬进左侧栏，不碰任何事件绑定。
// workspace.js 对 #space-switch / #module-tabs 的引用、hidden/active 切换全部保持原样。
// 撤销方式：删掉 index.html 里本文件这一行 <script>（同时删 skin-glassy.css 的 <link>）。
(function () {
  "use strict";
  if (window.__glassySkinRail) return;
  window.__glassySkinRail = true;

  function build() {
    var app = document.getElementById("app");
    var main = document.getElementById("main");
    if (!app || !main || document.getElementById("glassy-rail")) return;

    var rail = document.createElement("aside");
    rail.id = "glassy-rail";
    rail.className = "gd-rail";
    rail.setAttribute("aria-label", "侧边导航");

    rail.innerHTML =
      '<div class="gd-rail__brand">' +
        '<span class="gd-rail__mark" aria-hidden="true">工</span>' +
        '<span><div class="gd-rail__name">工作台</div><div class="gd-rail__sub">工作空间</div></span>' +
      '</div>' +
      '<div class="gd-rail__cap">桌面</div><div id="gd-slot-space"></div>' +
      '<div class="gd-rail__cap">导航</div><div id="gd-slot-module"></div>' +
      '<div class="gd-rail__spacer"></div>' +
      '<div class="gd-rail__user">' +
        '<div class="gd-rail__avatar">本</div>' +
        '<div><div class="gd-rail__user-name">本机用户</div><div class="gd-rail__user-sub">本地账户</div></div>' +
      '</div>';

    app.insertBefore(rail, main);

    var slotSpace = rail.querySelector("#gd-slot-space");
    var slotModule = rail.querySelector("#gd-slot-module");
    var sw = document.getElementById("space-switch");
    var tabs = document.getElementById("module-tabs");
    if (sw) slotSpace.appendChild(sw);
    if (tabs) slotModule.appendChild(tabs);

    // 侧栏里的导航常显：关掉模块页时原逻辑会给 tabs 设 hidden，
    // 这里用 CSS 盖住，保证「首页」入口一直在，点击仍走原来的 closeInPlace。
    if (tabs) rail.classList.add("gd-rail-tabs");

    // 右下系统状态板已移除（2026-12-01 用户要求）：
    // 浮层一直挡在内容前面，现改为生活桌上的一张「系统状态」卡片
    // （见 workspace.js 的 renderSysStatCard），不再遮挡操作。

    document.documentElement.setAttribute("data-glassy-skin", "1");
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build);
  else build();
})();
