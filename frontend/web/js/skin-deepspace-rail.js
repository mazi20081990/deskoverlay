// 深空侧栏皮肤：把现有导航元素搬进左侧竖排侧栏，不改任何原有事件绑定。
// 只搬 DOM 节点 —— workspace.js 里对 #space-switch / #module-tabs 的引用、
// 事件委托、hidden 与 active 切换逻辑全部保持原样。
// 撤销方式：删掉 index.html 里本文件这一行 <script> 即可。
(function () {
  "use strict";
  if (window.__deepspaceRail) return;
  window.__deepspaceRail = true;

  function build() {
    var app = document.getElementById("app");
    var main = document.getElementById("main");
    if (!app || !main || document.getElementById("deepspace-rail")) return;

    var rail = document.createElement("aside");
    rail.id = "deepspace-rail";
    rail.className = "ds-rail";
    rail.setAttribute("aria-label", "侧边导航");

    rail.innerHTML =
      '<div class="ds-rail__brand">' +
        '<span class="ds-rail__logo" aria-hidden="true"><i></i><i></i><i></i></span>' +
        '<span class="ds-rail__brand-txt"><b>工作台</b><small>深空仪表盘</small></span>' +
      '</div>' +
      '<div class="ds-rail__section ds-rail__section--space"><div class="ds-rail__cap">桌面</div><div id="ds-slot-space"></div></div>' +
      '<div class="ds-rail__section ds-rail__section--module"><div class="ds-rail__cap">模块</div><div id="ds-slot-module"></div></div>' +
      '<div class="ds-rail__foot"><span class="ds-rail__pulse" aria-hidden="true"></span><span>本地运行 · 数据留存本机</span></div>';

    app.insertBefore(rail, main);

    var slotSpace = rail.querySelector("#ds-slot-space");
    var slotModule = rail.querySelector("#ds-slot-module");
    var sw = document.getElementById("space-switch");
    var tabs = document.getElementById("module-tabs");
    if (sw) slotSpace.appendChild(sw);
    if (tabs) slotModule.appendChild(tabs);
    // 侧栏里模块标签条常显：模块页关掉时原逻辑会设 hidden，这里盖掉，
    // 让「首页」入口一直在（点击仍走原来的 closeInPlace）。
    if (tabs) tabs.classList.add("ds-rail-tabs");

    // 给首页按钮补中文图标（原来是 ▣ 文本），纯装饰
    var homeBtn = tabs && tabs.querySelector('[data-mtab="desktop"] .sp-ico');
    if (homeBtn) homeBtn.textContent = "◈";

    // 主区右下 HUD 状态板：纯装饰，不参与卡片网格布局，不吃点击。
    // 内容全中文，数据取自页面已有的 CPU / 内存 / 磁盘读数，不额外发请求。
    var hud = document.createElement("div");
    hud.id = "ds-hud";
    hud.className = "ds-hud";
    hud.setAttribute("aria-hidden", "true");
    hud.innerHTML =
      '<div class="ds-hud__head"><span>系统状态</span><small>实时</small></div>' +
      '<div class="ds-hud__rows">' +
        '<div class="ds-hud__row"><span>中央处理器</span><b id="ds-hud-cpu">--</b><i><em id="ds-hud-cpu-bar"></em></i></div>' +
        '<div class="ds-hud__row"><span>内存占用</span><b id="ds-hud-ram">--</b><i><em id="ds-hud-ram-bar"></em></i></div>' +
        '<div class="ds-hud__row"><span>磁盘占用</span><b id="ds-hud-disk">--</b><i><em id="ds-hud-disk-bar"></em></i></div>' +
      '</div>' +
      '<div class="ds-hud__ring"><svg viewBox="0 0 100 100" aria-hidden="true">' +
        '<circle cx="50" cy="50" r="40" class="ds-hud__ring-bg"/>' +
        '<circle cx="50" cy="50" r="40" class="ds-hud__ring-fg" id="ds-hud-ring"/>' +
      '</svg><span><b id="ds-hud-ring-val">--</b><small>处理器</small></span></div>';
    main.appendChild(hud);

    // 从任务栏已有读数同步（每 2 秒，轻量）
    function syncHud() {
      var pairs = [
        ["cpu", "tb-cpu-val"],
        ["ram", "tb-ram-val"],
        ["disk", "tb-disk-val"],
      ];
      for (var i = 0; i < pairs.length; i++) {
        var key = pairs[i][0];
        var src = document.getElementById(pairs[i][1]);
        var valEl = document.getElementById("ds-hud-" + key);
        var barEl = document.getElementById("ds-hud-" + key + "-bar");
        if (!src || !valEl || !barEl) continue;
        var n = parseInt(src.textContent, 10);
        if (isNaN(n)) continue;
        valEl.textContent = n + "%";
        barEl.style.width = Math.max(2, Math.min(100, n)) + "%";
        if (key === "cpu") {
          var ring = document.getElementById("ds-hud-ring");
          var rv = document.getElementById("ds-hud-ring-val");
          if (ring) ring.style.strokeDashoffset = String(251.3 * (1 - Math.max(0, Math.min(100, n)) / 100));
          if (rv) rv.textContent = n + "%";
        }
      }
    }
    syncHud();
    setInterval(syncHud, 2000);

    document.documentElement.setAttribute("data-deepspace-rail", "1");
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build);
  else build();
})();
