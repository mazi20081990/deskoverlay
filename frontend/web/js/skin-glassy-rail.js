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
      '<div class="gd-rail__upgrade">' +
        '<h4>本地工作台 ✨</h4>' +
        '<p>数据保存在这台电脑，断网也能正常使用。</p>' +
        '<button type="button" id="gd-open-settings">打开设置</button>' +
      '</div>' +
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

    // 「打开设置」复用任务栏已有的设置按钮，不新增业务逻辑。
    var settingsBtn = rail.querySelector("#gd-open-settings");
    if (settingsBtn) {
      settingsBtn.addEventListener("click", function () {
        var tb = document.getElementById("tb-settings");
        if (tb) tb.click();
      });
    }

    // 右下系统状态板：对应示例里的环形图 + 图例 + 进度条。
    // 纯展示，数据取自任务栏已有读数，不额外发请求、不吃点击。
    var hud = document.createElement("div");
    hud.id = "gd-hud";
    hud.className = "gd-hud";
    hud.setAttribute("aria-hidden", "true");
    hud.innerHTML =
      '<div class="gd-hud__head"><b>系统状态</b><small>实时</small></div>' +
      '<div class="gd-hud__main">' +
        '<div class="gd-hud__ring">' +
          '<svg viewBox="0 0 100 100" aria-hidden="true">' +
            '<defs><linearGradient id="gdHudGrad" x1="0" y1="0" x2="1" y2="1">' +
              '<stop offset="0%" stop-color="#6d5efc"/><stop offset="100%" stop-color="#b06dfc"/>' +
            '</linearGradient></defs>' +
            '<circle cx="50" cy="50" r="42" class="gd-hud__ring-bg"/>' +
            '<circle cx="50" cy="50" r="42" class="gd-hud__ring-fg" id="gd-hud-ring"/>' +
          '</svg>' +
          '<span><b id="gd-hud-ring-val">--</b><small>处理器</small></span>' +
        '</div>' +
        '<div class="gd-hud__legend">' +
          '<div class="gd-hud__legend-row"><span class="gd-hud__legend-dot" style="background:#6d5efc"></span>' +
            '<span class="gd-hud__legend-name">中央处理器</span><span class="gd-hud__legend-val" id="gd-hud-cpu">--</span></div>' +
          '<div class="gd-hud__legend-row"><span class="gd-hud__legend-dot" style="background:#16a97a"></span>' +
            '<span class="gd-hud__legend-name">内存占用</span><span class="gd-hud__legend-val" id="gd-hud-ram">--</span></div>' +
          '<div class="gd-hud__legend-row"><span class="gd-hud__legend-dot" style="background:#3b82f6"></span>' +
            '<span class="gd-hud__legend-name">磁盘占用</span><span class="gd-hud__legend-val" id="gd-hud-disk">--</span></div>' +
        '</div>' +
      '</div>' +
      '<div class="gd-hud__prog">' +
        '<div class="gd-hud__prog-row"><div class="gd-hud__prog-label"><span>处理器</span><b id="gd-hud-p-cpu">--</b></div>' +
          '<div class="gd-hud__prog-track"><div class="gd-hud__prog-fill" id="gd-hud-b-cpu" style="background:linear-gradient(90deg,#6d5efc,#b06dfc)"></div></div></div>' +
        '<div class="gd-hud__prog-row"><div class="gd-hud__prog-label"><span>内存</span><b id="gd-hud-p-ram">--</b></div>' +
          '<div class="gd-hud__prog-track"><div class="gd-hud__prog-fill" id="gd-hud-b-ram" style="background:linear-gradient(90deg,#16a97a,#46e0b6)"></div></div></div>' +
        '<div class="gd-hud__prog-row"><div class="gd-hud__prog-label"><span>磁盘</span><b id="gd-hud-p-disk">--</b></div>' +
          '<div class="gd-hud__prog-track"><div class="gd-hud__prog-fill" id="gd-hud-b-disk" style="background:linear-gradient(90deg,#3b82f6,#22d3ee)"></div></div></div>' +
      '</div>';
    main.appendChild(hud);

    function syncHud() {
      var keys = ["cpu", "ram", "disk"];
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        var src = document.getElementById("tb-" + key + "-val");
        if (!src) continue;
        var n = parseInt(src.textContent, 10);
        if (isNaN(n)) continue;
        n = Math.max(0, Math.min(100, n));
        var val = document.getElementById("gd-hud-" + key);
        var pct = document.getElementById("gd-hud-p-" + key);
        var bar = document.getElementById("gd-hud-b-" + key);
        if (val) val.textContent = n + "%";
        if (pct) pct.textContent = n + "%";
        if (bar) bar.style.width = Math.max(2, n) + "%";
        if (key === "cpu") {
          var ring = document.getElementById("gd-hud-ring");
          var rv = document.getElementById("gd-hud-ring-val");
          if (ring) ring.style.strokeDashoffset = String(264 * (1 - n / 100));
          if (rv) rv.textContent = n + "%";
        }
      }
    }
    syncHud();
    setInterval(syncHud, 2000);

    document.documentElement.setAttribute("data-glassy-skin", "1");
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build);
  else build();
})();
