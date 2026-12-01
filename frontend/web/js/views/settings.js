// 系统设置视图：通用 / 外观 / 隐私 / 护眼 / 备份恢复 / 关于，左侧导航切换分区。
// 持久化到 state.settings / state.theme / state.lock / state.eyeCare。
import { state, saveState, loadState } from "../state.js";
import { invoke } from "../bus.js";
import { showDialog } from "./common.js";
import { esc } from "../utils.js";
import { pushLockEnabled } from "../lock.js";
import { Theme, ACCENT_PRESETS, BUILTIN_SKINS, computeAccent } from "../theme.js";
import { toast } from "../toast.js";
import { ICON_GEAR, ICON_PALETTE, ICON_LOCK, ICON_EYE, ICON_ARCHIVE, ICON_INFO, ICON_TICK, ICON_MUSIC, ICON_FOLDER } from "../icons.js";
import { setEyeCare, restoreNativeColor, getEyeCareStatus, onEyeCareChange } from "../eyeCare.js";
import { LYRIC_PALETTES } from "../theme.js";
import { createTimePicker } from "../timepicker.js";
import { createSelect } from "../selectbox.js";
import { prefs, updatePrefs, LABEL_KEYS } from "../uiPrefs.js";
import { MODULES } from "../config.js";

// hex(#rrggbb) → [h, s, l]（s/l 0-100），供自定义主题色取色器使用
function hexToHsl(hex) {
  const m = hex.replace("#", "");
  const r = parseInt(m.slice(0, 2), 16) / 255, g = parseInt(m.slice(2, 4), 16) / 255, b = parseInt(m.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = Math.round(h * 60); if (h < 0) h += 360;
  }
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return [h, Math.round(s * 100), Math.round(l * 100)];
}

// ---- 全局护眼预设 ----
// 亮度与对比度随色温同步下降 —— 只调色温而不压亮度，暗环境里仍会刺眼。
const EC_PRESETS = [
  { id: "office", name: "办公", kelvin: 5500, brightness: 95, contrast: 98, desc: "日间轻度调节，色彩偏差小" },
  { id: "read", name: "阅读", kelvin: 4500, brightness: 90, contrast: 95, desc: "长时间文档处理" },
  { id: "night", name: "夜间", kelvin: 3400, brightness: 82, contrast: 92, desc: "睡前 2 小时使用" },
  { id: "late", name: "深夜", kelvin: 2700, brightness: 70, contrast: 88, desc: "深夜加班，蓝光最低" },
];

// 预设缩略图：用色温对应的暖色渐变模拟实际观感
function ecPresetPreview(p) {
  const warmth = 1 - (p.kelvin - 2000) / 4500; // 0（冷）→ 1（暖）
  const r = 230, g = Math.round(240 - warmth * 70), b = Math.round(245 - warmth * 165);
  return `linear-gradient(160deg, rgb(${r},${g},${b}), rgb(${Math.round(r - 30)},${Math.round(g - 45)},${Math.round(b - 60)}))`;
}
function ecPresetAccent(p) {
  const warmth = 1 - (p.kelvin - 2000) / 4500;
  return `rgb(255, ${Math.round(190 - warmth * 90)}, ${Math.round(120 - warmth * 80)})`;
}
function isEcPresetActive(p) {
  const ec = state.eyeCare;
  return !!ec && ec.kelvin === p.kelvin && ec.brightness === p.brightness && ec.contrast === p.contrast;
}

export function renderSettings(view) {
  view.header.style.display = "none";
  const body = view.body;
  // 当前分区要活在 renderBody 之外 —— 切皮肤 / 改主题色都会触发重渲染，
  // 状态若放在里面就会被重置回「通用」，用户会看到页面自己跳走。
  let currentPane = "general";
  renderBody();

  function renderBody() {
    // ---- 外观分区辅助 ----
    const t = Theme.get();
    function skinPreviewBg(s) {
      const c = s.config;
      if (c.background?.type === "gradient") {
        return `linear-gradient(${c.background.gradient.angle}deg, ${c.background.gradient.from}, ${c.background.gradient.to})`;
      }
      return c.scheme === "light" ? "linear-gradient(160deg,#e9edf5,#dfe8f3)" : "linear-gradient(160deg,#0a0e15,#101826)";
    }
    function skinPreviewAccent(s) {
      const a = s.config.accent;
      // 与实际应用一致：经方案感知亮度钳制后的 accent
      return computeAccent(a.hsl, s.config.scheme).accent;
    }
    function hslToHex([h, s, l]) {
      s /= 100; l /= 100;
      const k = (n) => (n + h / 30) % 12;
      const a = s * Math.min(l, 1 - l);
      const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
      return "#" + [f(0), f(8), f(4)].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
    }
    function currentAccentHex() { return hslToHex(t.accent.hsl); }
    function bgExtraHtml() {
      const b = t.background;
      if (b.type === "image") {
        return `
          <div class="set-row" style="padding:4px 0">
            <div class="set-info"><div class="set-desc" style="word-break:break-all">${b.imageRef ? esc(b.imageRef) : "未选择图片"}</div></div>
            <div class="set-input"><button class="btn-primary" id="th-bg-pick">选择图片</button></div>
          </div>
          <div class="set-row" style="padding:4px 0">
            <div class="th-range"><span style="font-size:var(--text-xs);color:var(--text-dim);min-width:64px">显示模式</span>
              <div id="th-bg-fit" class="set-select"></div>
            </div>
          </div>
          <div class="set-row" style="padding:4px 0">
            <div class="th-range"><span style="font-size:var(--text-xs);color:var(--text-dim);min-width:64px">暗化遮罩</span>
              <input type="range" id="th-bg-dim" min="0" max="85" step="5" value="${Math.round(b.dim * 100)}" />
              <span class="th-range-val" id="th-bg-dim-val">${Math.round(b.dim * 100)}%</span>
            </div>
          </div>`;
      }
      if (b.type === "color") {
        return `<div class="set-row" style="padding:4px 0">
          <div class="th-range"><span style="font-size:var(--text-xs);color:var(--text-dim);min-width:64px">背景色</span>
            <input type="color" id="th-bg-color" value="${esc(b.color)}" />
          </div></div>`;
      }
      if (b.type === "gradient") {
        return `<div class="set-row" style="padding:4px 0">
          <div class="th-range"><span style="font-size:var(--text-xs);color:var(--text-dim);min-width:64px">起止色</span>
            <input type="color" id="th-bg-gfrom" value="${esc(b.gradient.from)}" />
            <input type="color" id="th-bg-gto" value="${esc(b.gradient.to)}" />
            <span style="font-size:var(--text-xs);color:var(--text-dim);margin-left:8px">角度</span>
            <input type="number" id="th-bg-gangle" min="0" max="360" step="10" value="${Math.round(b.gradient.angle)}" style="width:56px" class="set-select" />
          </div></div>`;
      }
      return `<div class="set-desc">使用内置桌面渐变背景</div>`;
    }

    // 当前分区：重渲染（切皮肤/改主题等）后要保持停在原地，不能跳回第一个。
    const activePane = currentPane;
    // 图标一律用 SVG（icons.js），不用 emoji —— emoji 会随系统字体渲染成彩色字形，
    // 深浅主题下颜色失控，也和全局 1.6 描边的线性图标风格不一致。
    const panes = [
      { id: "general", name: "通用", icon: ICON_GEAR },
      { id: "appearance", name: "外观", icon: ICON_PALETTE },
      { id: "text", name: "文字", icon: ICON_PALETTE },
      { id: "music", name: "音乐", icon: ICON_MUSIC },
      { id: "privacy", name: "隐私", icon: ICON_LOCK },
      { id: "eyecare", name: "护眼", icon: ICON_EYE },
      { id: "storage", name: "存储", icon: ICON_FOLDER },
      { id: "backup", name: "备份", icon: ICON_ARCHIVE },
      { id: "about", name: "关于", icon: ICON_INFO },
    ];

    body.innerHTML = `
      <div class="set-layout">
        <nav class="set-nav" id="set-nav">
          ${panes.map((p) => `
            <button class="set-nav__item${p.id === activePane ? " active" : ""}" data-pane="${p.id}">
              <span class="set-nav__icon">${p.icon}</span>
              <span class="set-nav__name">${p.name}</span>
            </button>`).join("")}
        </nav>
        <div class="set-content" id="set-content">
          ${renderPane(activePane)}
        </div>
      </div>`;

    // 左侧导航：切分区只重画右侧内容区，不重建整个面板 ——
    // 否则每点一次都要重新绑定所有控件事件，滑杆会闪。
    body.querySelectorAll(".set-nav__item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.pane;
        if (!id || id === currentPane) return;
        currentPane = id;
        body.querySelectorAll(".set-nav__item").forEach((b) => {
          b.classList.toggle("active", b.dataset.pane === id);
        });
        const content = body.querySelector("#set-content");
        if (content) content.innerHTML = renderPane(id);
        bindPaneEvents(id);
      });
    });

    bindPaneEvents(activePane);
    // ---- 各分区内容 ----
    // 拆成函数而不是一整段模板：左侧导航只渲染当前分区，
    // 既避免一次性铺 6 屏内容，也让「切分区」与「重渲染」走同一条路径。
    function renderPane(id) {
      switch (id) {
        case "general": return paneGeneral();
        case "appearance": return paneAppearance();
        case "text": return paneText();
        case "music": return paneMusic();
        case "privacy": return panePrivacy();
        case "eyecare": return paneEyeCare();
        case "storage": return paneStorage();
        case "backup": return paneBackup();
        case "about": return paneAbout();
        default: return paneGeneral();
      }
    }

    // 文字分区：滑杆 input 即时预览，change 落盘（避免每帧写文件）
    function bindTextPane() {
      const root = body;
      const bindRange = (id, apply) => {
        const el = root.querySelector(`#${id}`);
        if (!el) return;
        const valEl = root.querySelector(`#${id}-val`);
        const unit = (valEl?.textContent || "").replace(/[\d.]/g, "");
        el.addEventListener("input", () => {
          if (valEl) valEl.textContent = el.value + unit;
          apply(Number(el.value), false);
        });
        el.addEventListener("change", () => apply(Number(el.value), true));
      };
      bindRange("ui-font", (v) => updatePrefs({ fontScale: v / 100 }));
      bindRange("ui-row-work", (v) => updatePrefs({ rowWork: v }));
      bindRange("ui-row-life", (v) => updatePrefs({ rowLife: v }));
      for (const m of MODULES.filter((x) => x.id !== "settings")) {
        bindRange(`ui-mod-${m.id}`, (v) => {
          const p = prefs();
          const next = { ...p.moduleScale };
          if (v === 100) delete next[m.id]; else next[m.id] = v / 100;
          updatePrefs({ moduleScale: next });
        });
      }
      for (const { key } of LABEL_KEYS) {
        const inp = root.querySelector(`#ui-label-${key}`);
        const rst = root.querySelector(`#ui-label-${key}-reset`);
        if (inp) inp.addEventListener("input", () => {
          const p = prefs();
          updatePrefs({ labelColors: { ...p.labelColors, [key]: inp.value } });
        });
        if (rst) rst.addEventListener("click", () => {
          const p = prefs();
          const next = { ...p.labelColors }; delete next[key];
          updatePrefs({ labelColors: next });
          toast("已恢复默认标签色");
          const content = body.querySelector("#set-content");
          if (content) content.innerHTML = paneText();
          bindTextPane();
        });
      }
    }

    function paneGeneral() {
      return `
        <div class="set-panel">
          <div class="sec-title">通用</div>
          <div class="set-row">
            <div class="set-info">
              <div class="set-name">开机自动启动</div>
              <div class="set-desc">随 Windows 登录静默启动；可在任务管理器 → 启动应用中管理</div>
            </div>
            <label class="set-toggle"><input type="checkbox" id="set-autostart" /><span></span></label>
          </div>
        </div>`;
    }

    function paneAppearance() {
      return `
        <div class="set-panel">
          <div class="sec-title">主题</div>
          <div class="set-row">
            <div class="set-info">
              <div class="set-name">主题方案</div>
              <div class="set-desc">深色 / 浅色玻璃；「跟随系统」随 Windows 深浅色自动切换</div>
            </div>
            <div class="seg-group" id="th-scheme">
              <button data-v="dark" class="${t.scheme === "dark" ? "active" : ""}">深色</button>
              <button data-v="light" class="${t.scheme === "light" ? "active" : ""}">浅色</button>
              <button data-v="auto" class="${t.scheme === "auto" ? "active" : ""}">跟随系统</button>
            </div>
          </div>

          <div class="set-row" style="flex-direction:column;align-items:stretch">
            <div class="set-info"><div class="set-name">皮肤</div><div class="set-desc">一键应用整套视觉（方案 + 主题色 + 背景 + 玻璃质感）</div></div>
            <div class="th-skins" id="th-skins">
              ${BUILTIN_SKINS.map((s) => `
                <div class="th-skin${t.skinId === s.id ? " active" : ""}" data-id="${s.id}" aria-label="${esc(s.name)}">
                  <div class="ts-preview" style="background:${skinPreviewBg(s)}">
                    <span class="ts-dot" style="background:${skinPreviewAccent(s)}"></span>
                  </div>
                  <div class="ts-name"><span>${esc(s.name)}</span><span class="ts-check">${ICON_TICK}</span></div>
                </div>`).join("")}
            </div>
          </div>

          <div class="set-row" style="flex-direction:column;align-items:stretch">
            <div class="set-info"><div class="set-name">主题色</div><div class="set-desc">主强调色（激活 / 链接 / 按钮），实时预览</div></div>
            <div class="th-swatches" id="th-swatches">
              ${ACCENT_PRESETS.map((p) => {
                const active = t.accent.mode === "preset" && t.accent.presetId === p.id;
                return `<div class="th-swatch${active ? " active" : ""}" data-id="${p.id}" aria-label="${p.name}" style="background:hsl(${p.hsl[0]},${p.hsl[1]}%,${p.hsl[2]}%)"></div>`;
              }).join("")}
              <input type="color" class="th-swatch-custom" id="th-accent-custom" title="全色选择：点开后任选颜色" aria-label="自定义颜色" value="${currentAccentHex()}" />
            </div>
            <div class="th-preview">
              <button class="tp-btn" tabindex="-1">按钮</button>
              <span class="tp-link" tabindex="-1">链接文字</span>
              <span class="tp-chip" tabindex="-1">高亮标签</span>
            </div>
          </div>

          <div class="set-row" style="flex-direction:column;align-items:stretch">
            <div class="set-info"><div class="set-name">背景</div><div class="set-desc">工作台画布背景：图片 / 纯色 / 渐变（自带暗化遮罩保证可读性）</div></div>
            <div class="seg-group" id="th-bg-type">
              <button data-v="none" class="${t.background.type === "none" ? "active" : ""}">默认</button>
              <button data-v="image" class="${t.background.type === "image" ? "active" : ""}">图片</button>
              <button data-v="color" class="${t.background.type === "color" ? "active" : ""}">纯色</button>
              <button data-v="gradient" class="${t.background.type === "gradient" ? "active" : ""}">渐变</button>
            </div>
            <div id="th-bg-extra" style="margin-top:8px">
              ${bgExtraHtml()}
            </div>
          </div>
        </div>

        <div class="set-panel">
          <div class="sec-title">质感</div>
          <div class="set-row" style="flex-direction:column;align-items:stretch">
            <div class="set-info"><div class="set-name">玻璃质感</div><div class="set-desc">面板透明度与模糊强度（0% = 关闭模糊，更省 GPU；拖动实时预览，松手保存）</div></div>
            <div class="set-row" style="padding:4px 0">
              <div class="th-range"><span style="font-size:var(--text-xs);color:var(--text-dim);min-width:64px">面板透明度</span>
                <input type="range" id="th-alpha" min="40" max="95" step="1" value="${Math.round(t.glass.panelAlpha * 100)}" />
                <span class="th-range-val" id="th-alpha-val">${Math.round(t.glass.panelAlpha * 100)}%</span>
              </div>
            </div>
            <div class="set-row" style="padding:4px 0">
              <div class="th-range"><span style="font-size:var(--text-xs);color:var(--text-dim);min-width:64px">模糊强度</span>
                <input type="range" id="th-blur" min="0" max="150" step="5" value="${Math.round(t.glass.blurMult * 100)}" />
                <span class="th-range-val" id="th-blur-val">${Math.round(t.glass.blurMult * 100)}%</span>
              </div>
            </div>
          </div>

          <div class="set-row">
            <div class="set-info">
              <div class="set-name">恢复默认外观</div>
              <div class="set-desc">重置为「午夜玻璃」默认深色主题</div>
            </div>
            <button class="btn-ghost" id="th-reset">重置</button>
          </div>
        </div>`;
    }

    // ---- 文字分区：字号 / 行高 / 模块字号 / 标签配色（2026-11-29 YG）----
    function paneText() {
      const p = prefs();
      const pct = Math.round(p.fontScale * 100);
      const slider = (id, label, min, max, val, unit) => `
        <div class="set-row" style="padding:4px 0">
          <div class="th-range"><span style="font-size:var(--text-xs);color:var(--text-dim);min-width:96px">${label}</span>
            <input type="range" id="${id}" min="${min}" max="${max}" step="1" value="${val}" />
            <span class="th-range-val" id="${id}-val">${val}${unit}</span></div>
        </div>`;
      const modules = MODULES.filter((m) => m.id !== "settings");
      return `
        <div class="set-panel">
          <div class="sec-title">文字大小</div>
          <div class="set-desc" style="margin-bottom:6px">拖动即时生效。全局倍率作用于所有卡片与模块；模块倍率只对指定模块额外放大/缩小。</div>
          ${slider("ui-font", "全局字号", 80, 140, pct, "%")}
          ${slider("ui-row-work", "工作桌行高", 80, 200, p.rowWork, "px")}
          ${slider("ui-row-life", "生活桌行高", 100, 240, p.rowLife, "px")}
        </div>
        <div class="set-panel">
          <div class="sec-title">按模块微调字号</div>
          <div class="set-desc" style="margin-bottom:6px">默认 100% 跟随全局。只改某个模块时，其它模块不受影响。</div>
          ${modules.map((m) => {
            const v = Math.round((p.moduleScale[m.id] || 1) * 100);
            return slider(`ui-mod-${m.id}`, m.title, 80, 140, v, "%");
          }).join("")}
        </div>
        <div class="set-panel">
          <div class="sec-title">项目类型标签配色</div>
          <div class="set-desc" style="margin-bottom:6px">留空（点色块选原色后取消）则跟随主题默认色。</div>
          ${LABEL_KEYS.map(({ key, name, fallbackVar }) => `
            <div class="set-row" style="padding:4px 0">
              <div class="set-info"><div class="set-name">${name}项目</div></div>
              <div class="set-input"><input type="color" id="ui-label-${key}" value="${colorHex(p.labelColors[key], fallbackVar)}" />
                <button class="btn-ghost" id="ui-label-${key}-reset">默认</button></div>
            </div>`).join("")}
        </div>`;
    }
    function colorHex(v, fallbackVar) {
      if (typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v)) return v;
      // 从 CSS 变量取当前解析色作为取色器初值（浏览器会把 var 解析成 rgb）
      const raw = getComputedStyle(document.documentElement).getPropertyValue(fallbackVar).trim();
      const m = raw.match(/(\d+),\s*(\d+),\s*(\d+)/);
      if (m) return "#" + m.slice(1).map((n) => Number(n).toString(16).padStart(2, "0")).join("");
      return "#58a6ff";
    }

    function paneMusic() {
      const cur = state.lyric?.homePalette ?? "cover";
      // 色卡：两个特殊项（跟随封面 / 关闭）+ LYRIC_PALETTES 命名配色，结构照皮肤色卡 .th-skins。
      const swatch = (id, name, style) => `
        <div class="th-skin ly-pal${cur === id ? " active" : ""}" data-pal="${id}" aria-label="${esc(name)}">
          <div class="ts-preview" style="${style}"></div>
          <div class="ts-name"><span>${esc(name)}</span><span class="ts-check">${ICON_TICK}</span></div>
        </div>`;
      const cards = [
        swatch("cover", "跟随封面", "background:linear-gradient(135deg,var(--accent),var(--text-faint))"),
        swatch("off", "关闭", "background:repeating-linear-gradient(45deg,var(--soft-bg),var(--soft-bg) 6px,transparent 6px,transparent 12px)"),
        ...LYRIC_PALETTES.map((p) => swatch(p.id, p.name, `background:linear-gradient(135deg,${p.c1},${p.c2})`)),
      ].join("");
      return `
        <div class="set-panel">
          <div class="sec-title">歌词配色</div>
          <div class="set-desc" style="margin-bottom:10px">工作台首页音乐卡当前歌词行的配色（与「桌面歌词」浮层互不影响）。「跟随封面」自动取专辑封面主色。</div>
          <div class="th-skins" id="ly-palettes">${cards}</div>
        </div>`;
    }

    function panePrivacy() {
      return `
        <div class="set-panel">
          <div class="sec-title">锁定</div>
          <div class="set-row">
            <div class="set-info">
              <div class="set-name">离开后自动锁定</div>
              <div class="set-desc">离开电脑一段时间后弹出全屏遮罩，防止他人偷看</div>
            </div>
            <label class="set-toggle"><input type="checkbox" id="set-lock" ${state.lock?.enabled ? "checked" : ""} /><span></span></label>
          </div>
          <div class="set-row">
            <div class="set-info">
              <div class="set-name">自动锁定等待时间</div>
              <div class="set-desc">多少分钟后触发锁定（1–120 分钟）</div>
            </div>
            <div class="set-input">
              <input type="number" id="set-lock-min" min="1" max="120" step="1" value="${state.lock?.minutes ?? 5}" />
              <span class="set-unit">分钟</span>
            </div>
          </div>
        </div>

        <div class="set-panel">
          <div class="sec-title">测试</div>
          <div class="set-row">
            <div class="set-info">
              <div class="set-name">检测媒体播放</div>
              <div class="set-desc">测试当前是否有视频/音乐在播放（与“播放时不锁屏”同一判定逻辑）</div>
            </div>
            <button class="btn-ghost" id="set-media-test">测试</button>
          </div>
          <div class="set-row">
            <div class="set-info">
              <div class="set-name">锁屏弹窗测试</div>
              <div class="set-desc">立即弹出全屏锁屏窗口预览效果，点击中央太阳即可解锁返回</div>
            </div>
            <button class="btn-ghost" id="set-lock-test">预览</button>
          </div>
        </div>`;
    }

    function paneEyeCare() {
      return `
        <div class="set-panel">
          <div class="sec-title">全局护眼</div>
          <div class="set-row">
            <div class="set-info">
              <div class="set-name">全局护眼模式</div>
              <div class="set-desc">调节显卡 Gamma 输出，对整机所有应用生效（含全屏视频、游戏）；关闭后精确还原原色</div>
            </div>
            <label class="set-toggle"><input type="checkbox" id="ec-enable" ${state.eyeCare?.enabled ? "checked" : ""} /><span></span></label>
          </div>

          <div class="set-row" style="flex-direction:column;align-items:stretch">
            <div class="set-info"><div class="set-name">预设</div><div class="set-desc">一键套用色温档位，仍可继续微调</div></div>
            <div class="th-skins" id="ec-presets">
              ${EC_PRESETS.map((p) => `
                <div class="th-skin${isEcPresetActive(p) ? " active" : ""}" data-id="${p.id}" title="${esc(p.desc)}">
                  <div class="ts-preview" style="background:${ecPresetPreview(p)}">
                    <span class="ts-dot" style="background:${ecPresetAccent(p)}"></span>
                  </div>
                  <div class="ts-name"><span>${esc(p.name)}</span><span class="ts-check">${ICON_TICK}</span></div>
                </div>`).join("")}
            </div>
          </div>

          <div class="set-row" style="flex-direction:column;align-items:stretch">
            <div class="set-info"><div class="set-name">模式</div><div class="set-desc">固定色温，或按时间段自动在日/夜色温间切换</div></div>
            <div class="seg-group" id="ec-mode">
              <button data-v="manual" class="${state.eyeCare?.mode !== "schedule" ? "active" : ""}">固定色温</button>
              <button data-v="schedule" class="${state.eyeCare?.mode === "schedule" ? "active" : ""}">按时段</button>
            </div>
          </div>

          ${state.eyeCare?.mode === "schedule" ? `
          <div class="set-row" style="flex-direction:column;align-items:stretch">
            <div class="set-info"><div class="set-name">时段设置</div><div class="set-desc">夜间时段内使用夜间色温；切换点前 ${state.eyeCare?.transitionMin ?? 30} 分钟内平滑过渡，不会到点突变</div></div>
            <div class="ec-sched">
              <div class="ec-sched-row">
                <span class="ec-sched-label">夜间时段</span>
                <span class="ec-time" id="ec-from"></span>
                <span class="ec-sched-sep">→</span>
                <span class="ec-time" id="ec-to"></span>
              </div>
              <div class="ec-sched-row">
                <span class="ec-sched-label">白天色温</span>
                <input type="range" id="ec-day-k" min="2000" max="6500" step="100" value="${state.eyeCare?.dayKelvin ?? 5500}" />
                <span class="th-range-val" id="ec-day-k-val">${state.eyeCare?.dayKelvin ?? 5500}K</span>
              </div>
              <div class="ec-sched-row">
                <span class="ec-sched-label">夜间色温</span>
                <input type="range" id="ec-night-k" min="2000" max="6500" step="100" value="${state.eyeCare?.nightKelvin ?? 3400}" />
                <span class="th-range-val" id="ec-night-k-val">${state.eyeCare?.nightKelvin ?? 3400}K</span>
              </div>
              <div class="ec-sched-row">
                <span class="ec-sched-label">过渡时长</span>
                <input type="range" id="ec-trans" min="0" max="120" step="5" value="${state.eyeCare?.transitionMin ?? 30}" />
                <span class="th-range-val" id="ec-trans-val">${state.eyeCare?.transitionMin ?? 30}分</span>
              </div>
            </div>
          </div>` : ""}

          ${state.eyeCare?.mode === "schedule" ? "" : `
          <div class="set-row" style="flex-direction:column;align-items:stretch">
            <div class="set-info"><div class="set-name">色温</div><div class="set-desc">数值越低越暖（蓝光越少）；建议日间 5500K、夜间 3400K 左右</div></div>
            <div class="th-range">
              <input type="range" id="ec-kelvin" min="2000" max="6500" step="100" value="${state.eyeCare?.kelvin ?? 4500}" />
              <span class="th-range-val" id="ec-kelvin-val">${state.eyeCare?.kelvin ?? 4500}K</span>
            </div>
          </div>`}

          <div class="set-row" style="flex-direction:column;align-items:stretch">
            <div class="set-info"><div class="set-name">亮度</div><div class="set-desc">压低显卡输出亮度（显示器背光不变，故更护眼也更省电）</div></div>
            <div class="th-range">
              <input type="range" id="ec-bright" min="50" max="100" step="1" value="${state.eyeCare?.brightness ?? 90}" />
              <span class="th-range-val" id="ec-bright-val">${state.eyeCare?.brightness ?? 90}%</span>
            </div>
          </div>

          <div class="set-row" style="flex-direction:column;align-items:stretch">
            <div class="set-info"><div class="set-name">对比度</div><div class="set-desc">收敛明暗反差，缓解长时间阅读的调节负担</div></div>
            <div class="th-range">
              <input type="range" id="ec-contrast" min="80" max="100" step="1" value="${state.eyeCare?.contrast ?? 95}" />
              <span class="th-range-val" id="ec-contrast-val">${state.eyeCare?.contrast ?? 95}%</span>
            </div>
          </div>

          <div class="set-row">
            <div class="set-info">
              <div class="set-name">恢复原色</div>
              <div class="set-desc">立即还原显示器原始色彩并关闭护眼（修图、调色等需要准确色彩时使用）</div>
            </div>
            <button class="btn-ghost" id="ec-restore">恢复原色</button>
          </div>

          <div class="set-row" id="ec-status-row" hidden>
            <div class="set-info">
              <div class="set-name" id="ec-status-name">状态</div>
              <div class="set-desc" id="ec-status-desc"></div>
            </div>
          </div>
        </div>`;
    }

    // 存储位置 + 接口密钥（YG 2026-11-26 要求：设置里能改资料/项目/笔记导出三个位置）
    // 三个路径的用途各不相同，别合并成一个：
    //   资料保存位置 = 工作台自己的数据目录（state.json / 笔记 / 备份）
    //   项目保存位置 = 新建项目/导出工程时的默认目录
    //   笔记导出位置 = 笔记「导出为 Markdown」的落盘目录
    function paneStorage() {
      const p = state.settings?.paths || {};
      return `
        <div class="set-panel">
          <div class="sec-title">存储位置</div>
          <div class="set-row set-row--stack">
            <div class="set-info">
              <div class="set-name">资料保存位置</div>
              <div class="set-desc">工作台数据目录（state.json、笔记、备份都放这里）。改完需要重启服务生效。</div>
            </div>
            <div class="set-path">
              <input class="set-path-input" id="set-path-data" type="text" value="${esc(p.data || "")}" placeholder="加载中…" spellcheck="false" />
              <button class="btn-ghost" id="set-pick-data">选择目录</button>
            </div>
            <div class="set-path-cur" id="set-path-data-cur"></div>
          </div>
          <div class="set-row set-row--stack">
            <div class="set-info">
              <div class="set-name">项目保存位置</div>
              <div class="set-desc">导出工程、生成文件时的默认落地目录（可留空，留空用系统「下载」目录）</div>
            </div>
            <div class="set-path">
              <input class="set-path-input" id="set-path-project" type="text" value="${esc(p.project || "")}" placeholder="例如 D:////DeskOverlay////projects" spellcheck="false" />
              <button class="btn-ghost" id="set-pick-project">选择目录</button>
            </div>
          </div>
          <div class="set-row set-row--stack">
            <div class="set-info">
              <div class="set-name">笔记导出位置</div>
              <div class="set-desc">笔记「导出为 Markdown」写入的目录；留空则用系统「下载」目录</div>
            </div>
            <div class="set-path">
              <input class="set-path-input" id="set-path-notes" type="text" value="${esc(p.notesExport || "")}" placeholder="例如 D:////Notes////export" spellcheck="false" />
              <button class="btn-ghost" id="set-pick-notes">选择目录</button>
            </div>
          </div>
          <div class="set-row">
            <div class="set-info"><div class="set-name"></div><div class="set-desc" id="set-path-hint">网页版无法弹系统选目录窗，请直接粘贴绝对路径。</div></div>
            <button class="btn-primary" id="set-path-save">保存路径</button>
          </div>

          <div class="sec-title" style="margin-top:18px">接口密钥</div>
          <div class="set-row set-row--stack">
            <div class="set-info">
              <div class="set-name">天聚数行 Key（tianapi）</div>
              <div class="set-desc">用于「十万为什么」卡。到 tianapi.com 注册后复制 key 粘贴到这里；普通会员每天 100 次免费。留空则该卡显示提示。</div>
            </div>
            <div class="set-path">
              <input class="set-path-input" id="set-tianapi-key" type="text" value="${esc(state.settings?.tianapiKey || "")}" placeholder="粘贴你的 API Key" spellcheck="false" />
              <button class="btn-ghost" id="set-tianapi-save">保存</button>
            </div>
          </div>
        </div>`;
    }

    function paneBackup() {
      return `
        <div class="set-panel">
          <div class="sec-title">备份与恢复</div>
          <div class="set-row">
            <div class="set-info">
              <div class="set-name">导出备份</div>
              <div class="set-desc">打包所有用户数据：笔记、灵感碎片、任务、设置、定时任务的运行历史与热力图。不含可重建的缓存（全盘索引、壁纸副本）。</div>
            </div>
            <button class="btn-primary" id="set-backup">导出备份</button>
          </div>
          <div class="set-row">
            <div class="set-info">
              <div class="set-name">恢复备份</div>
              <div class="set-desc">从 zip 备份文件恢复数据，当前数据将被覆盖（恢复前会自动备份当前数据，可回退）</div>
            </div>
            <button class="btn-ghost" id="set-restore">选择备份文件</button>
          </div>
        </div>`;
    }

    function paneAbout() {
      return `
        <div class="set-panel">
          <div class="sec-title">关于</div>
          <div class="set-row">
            <div class="set-info"><div class="set-name">DeskOverlay</div><div class="set-desc">Windows 桌面工作台 · 数据本地持久化</div></div>
            <div class="set-value">v0.3.0</div>
          </div>
        </div>`;
    }


    // 开机自启：开关状态以注册表实态为准（autostart_status），不信任本地记忆，
    // 避免用户在任务管理器禁用启动项后 UI 与系统漂移。
    // 分区内的控件事件：切分区和重渲染都要重新绑，所以收成一个函数。
    // 每个绑定都自带 if (el) 判空 —— 当前分区里没有的控件直接跳过。
    function bindPaneEvents(paneId) {
      void paneId;
      bindStoragePane();
      bindTextPane();
    const autoChk = body.querySelector("#set-autostart");
    if (autoChk) {
      // 网页版：开机自启是桌面版能力（写注册表 Run 键），浏览器模式明确禁用并说明，
      // 而不是留一个点了没反应的开关。想自启网页版：把「启动工作台.bat」的快捷方式
      // 放进 shell:startup 文件夹（Win+R 输入 shell:startup）即可，无需写代码。
      if (!window.__TAURI__) {
        autoChk.disabled = true;
        const desc = autoChk.closest(".set-row")?.querySelector(".set-desc");
        if (desc) desc.textContent = "网页版不支持一键设置（需桌面版）。替代方案：Win+R 输入 shell:startup 回车，把「启动工作台.bat」的快捷方式放进打开的文件夹，即可开机自动启动工作台。";
      }
      invoke("autostart_status").then((s) => {
        autoChk.checked = !!(s && s.enabled);
      }).catch(() => {});
      autoChk.addEventListener("change", async () => {
        const want = autoChk.checked;
        try {
          await invoke("set_autostart", { enabled: want });
          const s = await invoke("autostart_status");
          autoChk.checked = !!(s && s.enabled);
          if (autoChk.checked === want) {
            if (!state.settings) state.settings = {};
            state.settings.autostart = want;
            if (!want) delete state.settings.autostart;
            saveState();
            toast(want ? "已注册开机自启" : "已取消开机自启");
          } else {
            toast("自启状态与系统不一致，请重试");
          }
        } catch (err) {
          autoChk.checked = !want;
          toast(typeof err === "string" ? err : "设置失败，请重试");
        }
      });
    }
    const lockChk = body.querySelector("#set-lock");
    if (lockChk) {
      lockChk.addEventListener("change", (e) => {
        if (!state.lock) state.lock = {};
        state.lock.enabled = e.target.checked;
        saveState();
        // 同步后端监控开关：关闭时降频轮询，开启时恢复每秒空闲推送
        pushLockEnabled();
      });
    }
    const lockMin = body.querySelector("#set-lock-min");
    if (lockMin) {
      lockMin.addEventListener("change", (e) => {
        if (!state.lock) state.lock = {};
        state.lock.minutes = Math.max(1, Math.min(120, Math.round(+e.target.value) || 5));
        e.target.value = state.lock.minutes;
        saveState();
      });
    }

    const mediaBtn = body.querySelector("#set-media-test");
    if (mediaBtn) {
      mediaBtn.addEventListener("click", async () => {
        mediaBtn.textContent = "检测中…";
        mediaBtn.disabled = true;
        try {
          let playing = await invoke("check_media_playing").catch(() => undefined);
          if (playing === undefined) {
            // 网页版降级：读不到系统音频会话（浏览器沙箱），退而检测本页面内的音视频。
            // 系统级判定（别的应用在放歌）只有桌面版能做 —— 如实告知，不装作检测成功。
            playing = Array.from(document.querySelectorAll("audio, video"))
              .some((m) => !m.paused && !m.ended && m.readyState > 2);
            showDialog({
              title: "检测结果（网页版降级）",
              message: playing
                ? "检测到工作台页面内正在播放音视频（不会锁屏）。\n\n注意：网页版无法检测系统级媒体会话（如别的软件在放歌），该能力需要桌面版。"
                : "工作台页面内未检测到正在播放的媒体。\n\n注意：网页版无法检测系统级媒体会话（如别的软件在放歌），该能力需要桌面版。",
            });
          } else if (playing === null) {
            showDialog({ title: "检测失败", message: "无法读取音频会话（可能是系统/权限问题）" });
          } else {
            showDialog({
              title: "检测结果",
              message: playing ? "检测到当前有视频/音乐在播放（不会锁屏）" : "未检测到正在播放的媒体（空闲时才会触发锁定）",
            });
          }
        } finally {
          mediaBtn.textContent = "测试";
          mediaBtn.disabled = false;
        }
      });
    }

    // 锁屏弹窗测试：桌面版直接调 show_lock 弹系统级全屏窗口；
    // 网页版没有独立窗口能力 → 用页面内浮层模拟同一星空锁屏（lock.js 的浏览器回退是同一视觉）。
    const lockTestBtn = body.querySelector("#set-lock-test");
    if (lockTestBtn) {
      lockTestBtn.addEventListener("click", async () => {
        const confirmed = await showDialog({
          title: "预览锁屏弹窗",
          message: "将弹出全屏锁屏窗口，点击锁屏中央的太阳即可解锁返回设置页。",
          okText: "弹出",
        });
        if (!confirmed) return;
        try {
          await invoke("show_lock");
        } catch (_) {
          // 网页版：页面内全屏遮罩预览（视觉与 lock.html 同一套星空/太阳风格）
          const ov = document.createElement("div");
          ov.style.cssText = "position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;"
            + "background:radial-gradient(circle at 50% 50%, rgba(30,45,72,.55) 0%, rgba(8,12,20,.95) 55%, #020305 100%);opacity:0;transition:opacity .3s";
          const sun = document.createElement("div");
          sun.style.cssText = "width:15vmin;height:15vmin;min-width:96px;min-height:96px;border-radius:50%;cursor:pointer;"
            + "background:radial-gradient(circle at 35% 35%, #fff7d1 0%, #ffcc33 25%, #ff9933 55%, #c44e1c 100%);"
            + "box-shadow:0 0 40px 8px rgba(255,180,60,.55), 0 0 90px 24px rgba(255,130,30,.28)";
          sun.title = "点击解锁";
          sun.addEventListener("click", () => ov.remove());
          ov.appendChild(sun);
          document.body.appendChild(ov);
          requestAnimationFrame(() => { ov.style.opacity = "1"; });
          showDialog({ title: "预览说明", message: "这是网页版锁屏预览（页面内遮罩）。桌面版会弹出独立的系统级置顶窗口，效果一致但覆盖所有应用。", okText: "知道了", showCancel: false });
        }
      });
    }

    const backupBtn = body.querySelector("#set-backup");
    if (backupBtn) {
      backupBtn.addEventListener("click", async () => {
        backupBtn.textContent = "导出中…";
        backupBtn.disabled = true;
        try {
          // 桌面版：Rust 打 zip；网页版：浏览器直接下载 JSON（内容等价，恢复端两种都认）。
          let savePath = null;
          if (window.__TAURI__) {
            try {
              savePath = await invoke("plugin:dialog|save", {
                options: {
                  title: "选择备份保存位置",
                  defaultPath: `deskoverlay-backup-${new Date().toISOString().slice(0, 10)}.zip`,
                  filters: [{ name: "备份文件", extensions: ["zip"] }],
                },
              });
            } catch (_) { savePath = null; }
          }
          if (savePath && typeof savePath === "string") {
            await invoke("backup_data", { zipPath: savePath });
            showDialog({ title: "备份完成", message: `数据已导出到：\n${savePath}`, okText: "知道了", showCancel: false });
          } else {
            // 网页版导出：state 整体 JSON 下载到浏览器默认下载目录
            const name = `deskoverlay-backup-${new Date().toISOString().slice(0, 10)}.json`;
            const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = name;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
            showDialog({ title: "备份完成", message: `备份已下载：${name}\n（网页版导出为 JSON 文件，恢复时选择它即可；桌面版为 zip）`, okText: "知道了", showCancel: false });
          }
        } catch (e) {
          showDialog({ title: "备份失败", message: String(e && e.message || e), okText: "知道了", showCancel: false });
        } finally {
          backupBtn.textContent = "导出备份";
          backupBtn.disabled = false;
        }
      });
    }

    const restoreBtn = body.querySelector("#set-restore");
    if (restoreBtn) {
      restoreBtn.addEventListener("click", async () => {
        // 网页版：浏览器文件选择器读 JSON（桌面版走 plugin:dialog 选 zip）
        if (!window.__TAURI__) {
          const inp = document.createElement("input");
          inp.type = "file";
          inp.accept = ".json,.zip,application/json";
          inp.onchange = async () => {
            const file = inp.files && inp.files[0];
            if (!file) return;
            const confirmed = await showDialog({
              title: "确认恢复",
              message: `恢复将覆盖当前所有数据（备份文件：${file.name}）。\n\n确定继续吗？`,
              okText: "确认恢复", cancelText: "取消", danger: true,
            });
            if (!confirmed) return;
            restoreBtn.textContent = "恢复中…";
            restoreBtn.disabled = true;
            try {
              const text = await file.text();
              const data = JSON.parse(text);
              if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("备份文件格式不对（应为 DeskOverlay 导出的 JSON）");
              // 整体写盘 → 重读 → 刷新页面。与桌面版恢复同一效果。
              await invoke("save_state", { state: data });
              await loadState();
              await showDialog({
                title: "恢复完成",
                message: "数据已恢复，即将刷新页面以应用更改。",
                okText: "刷新", showCancel: false,
              });
              location.reload();
            } catch (e) {
              showDialog({ title: "恢复失败", message: String(e && e.message || e), okText: "知道了", showCancel: false });
            } finally {
              restoreBtn.textContent = "选择备份文件";
              restoreBtn.disabled = false;
            }
          };
          inp.click();
          return;
        }
        let zipPath = null;
        try {
          const picked = await invoke("plugin:dialog|open", {
            options: { multiple: false, title: "选择备份文件", filters: [{ name: "备份文件", extensions: ["zip"] }] },
          }).catch(() => null);
          zipPath = typeof picked === "string" && picked ? picked : null;
        } catch (_) { zipPath = null; }
        if (!zipPath) return;

        const confirmed = await showDialog({
            title: "确认恢复",
            message: "恢复将覆盖当前所有数据。\n恢复前会自动把当前数据备份一份（pre-restore-<时间>.zip），" +
                     "万一恢复错了可以从它还原。\n\n确定继续吗？",
            okText: "确认恢复",
            cancelText: "取消",
            danger: true,
          });
        if (!confirmed) return;

        restoreBtn.textContent = "恢复中…";
        restoreBtn.disabled = true;
        try {
          // restore_data 返回一句说明（恢复前自动备份的落点 / 备份失败警告）
          const note = await invoke("restore_data", { zipPath });
          // ⛔ 顺序要紧：调度器的运行历史与热力图是 Rust 侧**常驻内存**的一份副本
          // （read_store 只在启动时调一次，write_store 会整份回写）。必须在恢复完文件之后
          // 立刻让它从磁盘重读，否则下一次 tick 就把恢复结果静默覆盖掉。
          const reloaded = await invoke("scheduler_reload_store").catch((e) => {
            console.warn("[settings] 调度器存储重载失败：", e);
            return null;
          });
          await loadState();
          const reloadNote = Array.isArray(reloaded)
            ? `\n\n调度器已重载：运行历史 ${reloaded[0]} 条、热力图 ${reloaded[1]} 个任务。`
            : "\n\n注意：调度器历史重载失败，重启应用后才会生效。";
          await showDialog({
            title: "恢复完成",
            message: `数据已恢复，即将刷新页面以应用更改。${reloadNote}${note || ""}`,
            okText: "刷新", showCancel: false,
          });
          location.reload();
        } catch (e) {
          showDialog({ title: "恢复失败", message: String(e && e.message || e), okText: "知道了", showCancel: false });
        } finally {
          restoreBtn.textContent = "选择备份文件";
          restoreBtn.disabled = false;
        }
      });
    }

    // -------------------- 存储 / 接口密钥分区事件 --------------------
    // 三个路径分开存：state.settings.paths.{data,project,notesExport}
    // 「资料保存位置」不是纯前端值 —— 它决定后端读哪个目录的 state.json，
    // 所以网页版走 set_data_location 写 data-location.json（重启生效）。
    function bindStoragePane() {
      const inpData = body.querySelector("#set-path-data");
      if (!inpData) return; // 不在存储分区

      invoke("data_location").then((info) => {
        const cur = body.querySelector("#set-path-data-cur");
        const dir = info && info.dataDir ? String(info.dataDir) : "";
        if (inpData && !inpData.value) inpData.value = dir;
        if (cur) {
          cur.textContent = dir
            ? `当前生效：${dir}（来源：${info.source || "默认"}）`
            : "当前生效目录未知";
        }
      }).catch(() => {});

      const pick = async (target) => {
        try {
          const p = await invoke("pick_folder");
          if (typeof p === "string" && p) target.value = p;
        } catch (e) {
          toast("网页版请直接粘贴绝对路径（桌面版可选目录）");
        }
      };
      body.querySelector("#set-pick-data")?.addEventListener("click", () => pick(inpData));
      body.querySelector("#set-pick-project")?.addEventListener("click", () => pick(body.querySelector("#set-path-project")));
      body.querySelector("#set-pick-notes")?.addEventListener("click", () => pick(body.querySelector("#set-path-notes")));

      body.querySelector("#set-path-save")?.addEventListener("click", async () => {
        if (!state.settings) state.settings = {};
        const p = {
          data: String(inpData.value || "").trim(),
          project: String(body.querySelector("#set-path-project")?.value || "").trim(),
          notesExport: String(body.querySelector("#set-path-notes")?.value || "").trim(),
        };
        state.settings.paths = p;
        saveState();
        let note = "";
        try {
          const r = await invoke("set_data_location", { dir: p.data });
          if (r && r.changed) note = "\n资料目录已改，重启服务后生效（工具 → 重启）。";
        } catch (e) {
          note = `\n资料目录未能写入：${e && e.message ? e.message : e}`;
        }
        // 立刻让 UI 知道当前后端目录
        try {
          const info = await invoke("data_location");
          const cur = body.querySelector("#set-path-data-cur");
          if (cur && info?.dataDir) cur.textContent = `当前生效：${info.dataDir}（来源：${info.source}）`;
        } catch (_) {}
        showDialog({ title: "已保存", message: `存储位置已更新。${note}`, okText: "知道了", showCancel: false });
      });

      body.querySelector("#set-tianapi-save")?.addEventListener("click", () => {
        if (!state.settings) state.settings = {};
        state.settings.tianapiKey = String(body.querySelector("#set-tianapi-key")?.value || "").trim();
        saveState();
        toast(state.settings.tianapiKey ? "已保存 Key（「十万为什么」卡可直接用了）" : "已清空 Key");
      });
    }

    // -------------------- 护眼（全局）分区事件 --------------------
    // 开关：immediate 跳过 80ms 节流 —— 开关需要即时反馈，拖滑杆才需要节流
    const ecEnable = body.querySelector("#ec-enable");
    if (ecEnable) {
      ecEnable.addEventListener("change", () => {
        setEyeCare({ enabled: ecEnable.checked }, { immediate: true });
      });
    }

    // 预设卡片：整套替换色温/亮度/对比度，再刷新卡片高亮
    body.querySelectorAll("#ec-presets .th-skin").forEach((card) => {
      card.addEventListener("click", () => {
        const p = EC_PRESETS.find((x) => x.id === card.dataset.id);
        if (!p) return;
        setEyeCare({ kelvin: p.kelvin, brightness: p.brightness, contrast: p.contrast }, { immediate: true });
        renderBody(); // 预设高亮与滑杆位置都要同步
      });
    });

    // 三条滑杆：input 实时预览（走节流）、change 立即落盘确认。
    // 注意 change 时不能用 immediate=true 重推 —— 值已由 input 推过，
    // 这里只需触发一次 saveState 确保落盘（setEyeCare 内部已含）。
    const bindEcSlider = (id, valId, key, suffix, transform) => {
      const el = body.querySelector(id);
      const val = body.querySelector(valId);
      if (!el) return;
      el.addEventListener("input", () => {
        const v = +el.value;
        if (val) val.textContent = v + suffix;
        setEyeCare({ [key]: transform ? transform(v) : v });
      });
      el.addEventListener("change", () => {
        const v = +el.value;
        setEyeCare({ [key]: transform ? transform(v) : v }, { immediate: true });
        // 预设高亮可能因手动微调而变化，刷新卡片态
        body.querySelectorAll("#ec-presets .th-skin").forEach((c) => {
          const p = EC_PRESETS.find((x) => x.id === c.dataset.id);
          c.classList.toggle("active", !!p && isEcPresetActive(p));
        });
      });
    };
    bindEcSlider("#ec-kelvin", "#ec-kelvin-val", "kelvin", "K");
    bindEcSlider("#ec-bright", "#ec-bright-val", "brightness", "%");
    bindEcSlider("#ec-contrast", "#ec-contrast-val", "contrast", "%");
    // 时段模式的三条滑杆（仅在 schedule 模式下存在于 DOM）
    bindEcSlider("#ec-day-k", "#ec-day-k-val", "dayKelvin", "K");
    bindEcSlider("#ec-night-k", "#ec-night-k-val", "nightKelvin", "K");
    bindEcSlider("#ec-trans", "#ec-trans-val", "transitionMin", "分");

    // 模式切换：切到 schedule 时 kelvin 滑杆换成时段设置，需整块重渲染
    body.querySelectorAll("#ec-mode button").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.v;
        if (state.eyeCare.mode === mode) return;
        setEyeCare({ mode }, { immediate: true });
        renderBody();
      });
    });

    // 时段起止时刻：自绘时分面板（createTimePicker），change 落盘（选完才触发，不会连续 input）
    const ecFrom = body.querySelector("#ec-from");
    const ecTo = body.querySelector("#ec-to");
    if (ecFrom) createTimePicker({ el: ecFrom, value: state.eyeCare?.from ?? "22:00" });
    if (ecTo) createTimePicker({ el: ecTo, value: state.eyeCare?.to ?? "07:00" });
    if (ecFrom) ecFrom.addEventListener("change", () => setEyeCare({ from: ecFrom.value }, { immediate: true }));
    if (ecTo) ecTo.addEventListener("change", () => setEyeCare({ to: ecTo.value }, { immediate: true }));

    const ecRestore = body.querySelector("#ec-restore");
    if (ecRestore) {
      ecRestore.addEventListener("click", async () => {
        await restoreNativeColor();
        toast("已恢复显示器原始色彩");
        renderBody();
      });
    }

    // 状态行：区分「已开启且生效」与「已开启但未生效」（驱动屏蔽 / HDR 模式）。
    // 这一行是必要的 —— 没有它，未生效时用户只看到开关是开的，无从判断问题所在。
    const ecStatusRow = body.querySelector("#ec-status-row");
    const ecStatusName = body.querySelector("#ec-status-name");
    const ecStatusDesc = body.querySelector("#ec-status-desc");
    if (ecStatusRow && ecStatusName && ecStatusDesc) {
      const paintStatus = ({ config, status }) => {
        if (!config?.enabled) { ecStatusRow.hidden = true; return; }
        ecStatusRow.hidden = false;
        if (!status) {
          ecStatusName.textContent = "状态：查询中…";
          ecStatusDesc.textContent = "";
          return;
        }
        if (status.active) {
          const eff = status.effectiveKelvin ?? status.kelvin;
          const isSched = config.mode === "schedule";
          ecStatusName.textContent = "状态：已生效";
          const modeDesc = isSched
            ? `按时段 · 当前 ${eff}K（日间 ${status.dayKelvin}K / 夜间 ${status.nightKelvin}K · ${status.from}–${status.to}）`
            : `固定色温 ${eff}K`;
          ecStatusDesc.textContent = `${modeDesc} · 亮度 ${Math.round(status.brightness * 100)}% · 对比度 ${Math.round(status.contrast * 100)}%`;
        } else {
          ecStatusName.textContent = "状态：已开启但未生效";
          ecStatusDesc.textContent = status.error
            ? String(status.error)
            : "可能原因：显卡驱动屏蔽了 Gamma 调节、开启了 HDR、或远程桌面环境不支持";
        }
      };
      const off = onEyeCareChange(paintStatus);
      view.onDestroy(off);
      paintStatus({ config: state.eyeCare, status: getEyeCareStatus() });
    }

    // -------------------- 外观分区事件 --------------------
    body.querySelectorAll("#th-scheme button").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await Theme.setScheme(btn.dataset.v);
        body.querySelectorAll("#th-scheme button").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });

    // ⚠️ 必须限定 #th-skins 作用域：护眼分区的预设卡也用 .th-skin 类，
    // 不限定的话点护眼预设会跑去 applySkin，把整套主题换成皮肤配置。
    body.querySelectorAll("#th-skins .th-skin").forEach((card) => {
      card.addEventListener("click", async () => {
        await Theme.applySkin(card.dataset.id);
        renderBody();
      });
    });

    body.querySelectorAll(".th-swatch").forEach((dot) => {
      dot.addEventListener("click", async () => {
        const p = ACCENT_PRESETS.find((x) => x.id === dot.dataset.id);
        if (!p) return;
        await Theme.setAccent({ mode: "preset", presetId: p.id, hsl: [...p.hsl] });
        renderBody();
      });
    });
    // 主题色：自定义取色器（拖动实时预览，松手落盘）
    const accentCustom = body.querySelector("#th-accent-custom");
    if (accentCustom) {
      accentCustom.addEventListener("input", () => {
        const hsl = hexToHsl(accentCustom.value);
        Theme.setAccent({ mode: "custom", presetId: "custom", hsl }, { persist: false });
      });
      accentCustom.addEventListener("change", () => {
        const hsl = hexToHsl(accentCustom.value);
        Theme.setAccent({ mode: "custom", presetId: "custom", hsl });
      });
    }

    body.querySelectorAll("#th-bg-type button").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await Theme.setBackground({ type: btn.dataset.v });
        renderBody();
      });
    });
    // 背景图片：选择 + 显示模式 + 暗化
    // ⛔ 这里要用背景配置 b（b.fit / b.dim）。b 只在 bgExtraHtml() 里定义过，本作用域没有，
    //    直接用 b.fit 会抛 ReferenceError: b is not defined → bindPaneEvents 中断，
    //    显示模式下拉渲染不出来（空 div 被 flex 压成 0 宽 = 看不到控件）。补上定义。
    const b = t.background;
    const bgPick = body.querySelector("#th-bg-pick");
    if (bgPick) {
      bgPick.addEventListener("click", async () => {
        let path = null;
        try {
          const picked = await invoke("plugin:dialog|open", {
            options: {
              multiple: false, title: "选择背景图片",
              filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] }],
            },
          }).catch(() => null);
          path = typeof picked === "string" && picked ? picked : null;
        } catch (_) { path = null; }
        if (!path) {
          // 浏览器预览模式回退：dev-server 没有 Tauri 对话框，改用 <input type=file>。
          // 读成 dataURL 存 localStorage，theme.js 的 resolveBackdropUrl 会优先取它。
          const inp = document.createElement("input");
          inp.type = "file";
          inp.accept = "image/*";
          inp.addEventListener("change", () => {
            const f = inp.files && inp.files[0];
            if (!f) return;
            const rd = new FileReader();
            rd.addEventListener("load", async () => {
              try {
                localStorage.setItem("do.bgDataUrl", String(rd.result || ""));
                localStorage.setItem("do.bgRef", f.name);
              } catch (_) { /* 超出 localStorage 容量：仅本次预览 */ }
              await Theme.setBackground({ type: "image", imageRef: f.name });
              renderBody();
            });
            rd.readAsDataURL(f);
          });
          inp.click();
          return;
        }
        await Theme.setBackground({ imageRef: path });
        renderBody();
      });
    }
    const bgFit = body.querySelector("#th-bg-fit");
    if (bgFit) {
      createSelect({
        el: bgFit,
        value: b.fit || "cover",
        options: [
          { value: "cover", label: "填充裁切" },
          { value: "contain", label: "完整显示" },
          { value: "fill", label: "拉伸" },
        ],
      });
    }
    if (bgFit) bgFit.addEventListener("change", () => Theme.setBackground({ fit: bgFit.value }));
    const bgDim = body.querySelector("#th-bg-dim");
    if (bgDim) {
      const val = body.querySelector("#th-bg-dim-val");
      bgDim.addEventListener("input", () => {
        if (val) val.textContent = bgDim.value + "%";
        Theme.setBackground({ dim: (+bgDim.value) / 100 }, { persist: false });
      });
      bgDim.addEventListener("change", () => Theme.setBackground({ dim: (+bgDim.value) / 100 }));
    }
    const bgColor = body.querySelector("#th-bg-color");
    if (bgColor) {
      bgColor.addEventListener("input", () => Theme.setBackground({ color: bgColor.value }, { persist: false }));
      bgColor.addEventListener("change", () => Theme.setBackground({ color: bgColor.value }));
    }
    const gFrom = body.querySelector("#th-bg-gfrom"), gTo = body.querySelector("#th-bg-gto"), gAngle = body.querySelector("#th-bg-gangle");
    const pushGradient = (persist) => Theme.setBackground({
      gradient: {
        from: gFrom ? gFrom.value : t.background.gradient.from,
        to: gTo ? gTo.value : t.background.gradient.to,
        angle: gAngle ? Math.max(0, Math.min(360, Math.round(+gAngle.value) || 0)) : t.background.gradient.angle,
      },
    }, persist ? {} : { persist: false });
    if (gFrom) { gFrom.addEventListener("input", () => pushGradient(false)); gFrom.addEventListener("change", () => pushGradient(true)); }
    if (gTo) { gTo.addEventListener("input", () => pushGradient(false)); gTo.addEventListener("change", () => pushGradient(true)); }
    if (gAngle) gAngle.addEventListener("change", () => pushGradient(true));

    // 玻璃质感滑杆（input 实时预览，change 落盘）
    const alphaSlider = body.querySelector("#th-alpha"), alphaVal = body.querySelector("#th-alpha-val");
    if (alphaSlider) {
      alphaSlider.addEventListener("input", () => {
        if (alphaVal) alphaVal.textContent = alphaSlider.value + "%";
        Theme.setGlass({ panelAlpha: (+alphaSlider.value) / 100 }, { persist: false });
      });
      alphaSlider.addEventListener("change", () => Theme.setGlass({ panelAlpha: (+alphaSlider.value) / 100 }));
    }
    const blurSlider = body.querySelector("#th-blur"), blurVal = body.querySelector("#th-blur-val");
    if (blurSlider) {
      blurSlider.addEventListener("input", () => {
        if (blurVal) blurVal.textContent = blurSlider.value + "%";
        Theme.setGlass({ blurMult: (+blurSlider.value) / 100 }, { persist: false });
      });
      blurSlider.addEventListener("change", () => Theme.setGlass({ blurMult: (+blurSlider.value) / 100 }));
    }

    const resetBtn = body.querySelector("#th-reset");
    if (resetBtn) {
      resetBtn.addEventListener("click", async () => {
        await Theme.reset();
        renderBody();
      });
    }

    // 音乐分区：歌词配色色卡。点一张 → 写 state.lyric.homePalette 落盘，
    // 首页音乐卡的 paintMusicTick（每秒跑）自动拾取重绘，无需手动刷新。
    body.querySelectorAll("#ly-palettes .ly-pal").forEach((card) => {
      card.addEventListener("click", () => {
        if (!state.lyric || typeof state.lyric !== "object") state.lyric = {};
        const pal = card.dataset.pal;
        if (!pal || state.lyric.homePalette === pal) return;
        state.lyric.homePalette = pal;
        // 高亮切到点中的那张，其余取消
        body.querySelectorAll("#ly-palettes .ly-pal").forEach((c) => c.classList.toggle("active", c === card));
        saveState();
      });
    });
    }
  }
}