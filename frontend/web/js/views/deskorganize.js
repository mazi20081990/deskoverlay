// 桌面收纳：像真的桌面一样摆放图标，拖到文件夹里就收纳。
//
// 设计原则（2026-11-26 按 YG 反馈重做）：
//   ⛔ 旧版是「统计卡 + 规则开关 + 表格 + 四个大按钮」，像后台管理页，不像桌面 ——
//      YG 原话「我想你做的跟真的桌面一样，不是那么多按钮的这种」。
//   ✅ 新版只有一块桌面：文件图标按桌面习惯铺开（大图标 + 文件名），
//      分类夹就是桌面上的文件夹图图标，把文件拖上去 = 决定去处；
//      底部一条窄状态栏（像任务栏）放最少量的操作：整理 / 撤销 / 规则。
//
// 安全铁律不变：前端不做任何文件操作，全部经命令面；只移动不删除、扫描只读、
//   单批 ≤10、同名跳过不覆盖、每次留撤销记录。

import { invoke } from "../bus.js";
import { toast } from "../toast.js";
import { showDialog } from "./common.js";
import { esc, placeFixedAtPoint } from "../utils.js";
import { ICON_FOLDER, ICON_REFRESH, ICON_GEAR, ICON_EXTERNAL, ICON_DOWNLOAD } from "../icons.js";
import { FILE_CATEGORIES, FILE_ICONS } from "../filetypes.js";

// 默认分类夹（规则还没读到时先用这套，保证桌面不空）
const DEFAULT_TARGETS = ["文档", "图片", "影音", "安装包", "工作"];
const KEEP = "保留原位";

const STYLE = `
.rz-view{display:flex;flex-direction:column;height:100%;min-height:0;gap:0}

/* ── 桌面本体：壁纸感渐变 + 图标网格 ── */
.rz-desk{
  position:relative;flex:1;min-height:0;overflow:auto;padding:20px 20px 14px;
  border-radius:14px;border:1px solid var(--border);
  background:
    radial-gradient(120% 90% at 12% 0%, rgba(var(--accent-rgb),.16), transparent 62%),
    radial-gradient(90% 80% at 100% 100%, rgba(var(--accent-rgb),.08), transparent 60%),
    var(--bg-base,#0d1117);
  display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));
  gap:2px;align-content:start;
}
.rz-desk.is-drop{outline:2px dashed rgba(var(--accent-rgb),.5);outline-offset:-6px}
.rz-empty{grid-column:1/-1;padding:60px 0;text-align:center;color:var(--text-dim);font-size:12.5px}

/* ── 图标（文件 / 文件夹） ── */
.rz-icon{
  display:flex;flex-direction:column;align-items:center;gap:5px;padding:9px 4px 7px;
  border-radius:9px;border:1px solid transparent;cursor:default;user-select:none;touch-action:none;
  transition:background .12s,border-color .12s;
}
.rz-icon:hover{background:rgba(127,127,127,.10)}
.rz-icon.sel{background:rgba(var(--accent-rgb),.20);border-color:rgba(var(--accent-rgb),.55)}
.rz-icon.dragging{opacity:.35}
.rz-icon .rz-ico{width:38px;height:38px;display:flex;align-items:center;justify-content:center}
.rz-icon .rz-ico svg{width:34px;height:34px;fill:none;stroke:currentColor;stroke-width:1.6;
  stroke-linecap:round;stroke-linejoin:round}
.rz-name{
  width:100%;text-align:center;font-size:11px;line-height:1.28;color:var(--text);
  word-break:break-all;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
}
/* 分类夹：同一套图标语言，但底色托住，一眼看出是「收纳目标」 */
.rz-folder .rz-ico{position:relative}
.rz-folder .rz-ico svg{width:40px;height:40px;color:var(--accent)}
.rz-folder .rz-badge{
  position:absolute;right:-3px;top:-3px;min-width:16px;height:16px;padding:0 4px;border-radius:999px;
  background:var(--accent);color:#fff;font-size:10px;font-weight:700;line-height:16px;text-align:center;
}
.rz-folder.hot .rz-ico{filter:drop-shadow(0 0 8px rgba(var(--accent-rgb),.8))}
.rz-folder.empty .rz-ico svg{color:var(--text-faint,#8b95a5)}

/* 文件类型着色（和文件中心同一套语义） */
.rz-dir svg{color:#5bb1f2}
.rz-lnk svg{color:#39c5cf}
.rz-image svg{color:#7ee081}
.rz-doc svg{color:#58a6ff}
.rz-code svg{color:#bc8cff}
.rz-archive svg{color:#d29922}
.rz-exe svg{color:#e3b341}
.rz-video svg{color:#ff7b72}
.rz-audio svg{color:#f7959f}
.rz-other svg{color:#9aa7b4}

/* 拖拽幽灵：跟手的小图标 */
.rz-ghost{position:fixed;z-index:12100;pointer-events:none;opacity:.9;
  padding:6px 10px;border-radius:9px;background:var(--bg-elevated);border:1px solid var(--border-strong);
  box-shadow:var(--shadow);font-size:11px;color:var(--text);display:flex;align-items:center;gap:7px;max-width:260px}
.rz-ghost svg{width:16px;height:16px;flex:none}
.rz-ghost span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* ── 底部状态栏（任务栏），只放最少的操作 ── */
.rz-bar{display:flex;align-items:center;gap:12px;padding:8px 6px 2px;font-size:11.5px;color:var(--text-dim);flex:none}
.rz-bar .rz-stat{display:flex;align-items:center;gap:10px;min-width:0}
.rz-bar b{color:var(--text);font-weight:600;font-variant-numeric:tabular-nums}
.rz-bar .rz-tip{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font-size:11px;color:var(--text-faint,#8b95a5)}
.rz-btn{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px;border-radius:7px;
  border:1px solid var(--border);background:transparent;color:var(--text-dim);font:inherit;font-size:11.5px;cursor:pointer}
.rz-btn:hover{background:var(--bg-hover,rgba(127,127,127,.12));color:var(--text)}
.rz-btn svg{width:14px;height:14px}
.rz-btn.primary{background:rgba(var(--accent-rgb),.16);border-color:rgba(var(--accent-rgb),.5);color:var(--accent)}
.rz-btn.primary:hover{background:rgba(var(--accent-rgb),.26)}
.rz-btn:disabled{opacity:.45;cursor:not-allowed}

/* ── 规则抽屉（点齿轮才出现） ── */
.rz-drawer{border:1px solid var(--border);border-radius:12px;background:var(--bg-panel);padding:11px 13px;margin-top:8px;flex:none}
.rz-drawer[hidden]{display:none}
.rz-drawer h4{margin:0 0 8px;font-size:12px;font-weight:650;color:var(--text)}
.rz-rule{display:flex;align-items:center;gap:8px;padding:5px 0;font-size:11.5px;color:var(--text-dim)}
.rz-rule .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rz-sw{width:28px;height:16px;border-radius:999px;background:#4a5361;position:relative;cursor:pointer;flex:none;transition:.16s}
.rz-sw::after{content:"";position:absolute;left:2px;top:2px;width:12px;height:12px;border-radius:50%;background:#fff;transition:.16s}
.rz-sw.on{background:var(--accent)}.rz-sw.on::after{left:14px}
.rz-note{font-size:10.5px;color:var(--text-faint,#8b95a5);line-height:1.6;margin-top:6px}
`;

// ---------- 工具 ----------
const fmtSize = (n) => {
  if (!n) return "";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)}${u[i]}`;
};
const extOf = (name) => {
  const n = String(name || "");
  const i = n.lastIndexOf(".");
  return i > 0 ? n.slice(i + 1).toLowerCase() : "";
};
const targetName = (t) => String(t || "").replace(/^桌面[\\/]/, "");
const pathOf = (name) => `桌面/${targetName(name)}`;

const SHORTCUT_ICON = ICON_EXTERNAL;

function iconFor(item) {
  if (item.isDir) return { svg: ICON_FOLDER, cls: "rz-dir" };
  const ext = extOf(item.name);
  if (ext === "lnk" || ext === "url") return { svg: SHORTCUT_ICON, cls: "rz-lnk" };
  for (const [cat, exts] of Object.entries(FILE_CATEGORIES)) {
    if (exts.includes(ext)) {
      const svg = FILE_ICONS[cat] || FILE_ICONS["其他"];
      const cls = cat === "图片" ? "rz-image" : cat === "文档" ? "rz-doc" : cat === "代码" ? "rz-code"
        : cat === "压缩" ? "rz-archive" : cat === "安装包" ? "rz-exe" : cat === "视频" ? "rz-video"
        : cat === "音频" ? "rz-audio" : "rz-other";
      return { svg, cls };
    }
  }
  return { svg: FILE_ICONS["其他"], cls: "rz-other" };
}

export function renderDeskOrganize(view) {
  // 顶部标题条和模块卡片标题重复，直接收起来，把空间留给桌面
  view.header.style.display = "none";

  const el = view.body;
  if (!el.querySelector("style[data-rz]")) {
    const s = document.createElement("style");
    s.setAttribute("data-rz", "1");
    s.textContent = STYLE;
    el.appendChild(s);
  }

  const root = document.createElement("div");
  root.className = "rz-view";
  root.innerHTML = `
    <div class="rz-desk" id="rz-desk"><div class="rz-empty">正在读取桌面…</div></div>
    <div class="rz-drawer" id="rz-drawer" hidden></div>
    <div class="rz-bar">
      <div class="rz-stat" id="rz-stat"></div>
      <div class="rz-tip" id="rz-tip"></div>
      <button class="rz-btn" id="rz-scan" title="重新读取桌面（只读，不改任何文件）">${ICON_REFRESH}扫描</button>
      <button class="rz-btn" id="rz-undo" title="撤销上一次整理">撤销</button>
      <button class="rz-btn" id="rz-rules" title="分类规则">${ICON_GEAR}规则</button>
      <button class="rz-btn primary" id="rz-apply">整理</button>
    </div>`;
  el.appendChild(root);

  const $ = (id) => root.querySelector("#" + id);
  const deskEl = $("rz-desk");

  let items = [];          // 后端扫描结果（含 name/path/isDir/size/target）
  let rules = [];
  let targets = [...DEFAULT_TARGETS];
  let selected = new Set(); // 选中的文件名
  let log = [];

  // ---------- 分类夹（桌面上的文件夹图标，也是拖拽落点） ----------
  function assignedTo(folder) {
    return items.filter((it) => !it.isDir && targetName(it.target) === folder);
  }

  function folderHTML(name) {
    const n = assignedTo(name).length;
    return `<div class="rz-icon rz-folder${n ? "" : " empty"}" data-folder="${esc(name)}" title="把文件拖到这里收纳到「${esc(name)}」">
      <span class="rz-ico">${ICON_FOLDER}${n ? `<span class="rz-badge">${n}</span>` : ""}</span>
      <span class="rz-name">${esc(name)}</span>
    </div>`;
  }

  function fileHTML(it) {
    const ic = iconFor(it);
    const sel = selected.has(it.name) ? " sel" : "";
    const tgt = it.isDir ? "文件夹（不参与整理）" : (targetName(it.target) || KEEP);
    const tip = `${it.name}\n${it.isDir ? "目录" : fmtSize(it.size) || "文件"}\n去处：${tgt}\n双击＝打开，右键＝改去处，拖到文件夹＝收纳`;
    return `<div class="rz-icon${sel}" data-file="${esc(it.name)}" title="${esc(tip)}">
      <span class="rz-ico ${ic.cls}">${ic.svg}</span>
      <span class="rz-name">${esc(it.name)}</span>
    </div>`;
  }

  function paint() {
    if (!items.length) {
      deskEl.innerHTML = `<div class="rz-empty">桌面是空的，没有需要收纳的文件</div>`;
      paintBar();
      return;
    }
    deskEl.innerHTML = targets.map(folderHTML).join("") + items.map(fileHTML).join("");
    paintBar();
    bindIcons();
  }

  function paintBar() {
    const pending = items.filter((it) => !it.isDir && targetName(it.target) && targetName(it.target) !== KEEP).length;
    const selPending = [...selected].filter((n) => {
      const it = items.find((x) => x.name === n);
      const t = it ? targetName(it.target) : "";
      return it && !it.isDir && t && t !== KEEP;
    }).length;
    $("rz-stat").innerHTML = `共 <b>${items.length}</b> 项 · 待归类 <b>${pending}</b>${selected.size ? ` · 已选 <b>${selected.size}</b>` : ""}`;
    $("rz-tip").textContent = selected.size
      ? "双击打开 · 拖到文件夹收纳；拖到空白处 = 保留原位"
      : "单击选中 · 双击打开 · 拖到文件夹收纳 · 右键更多";
    const btn = $("rz-apply");
    btn.textContent = selPending ? `整理 ${selPending} 项` : "整理";
    btn.disabled = !pending && !selPending;
    $("rz-undo").disabled = !log.length;
  }

  // ---------- 图标交互：点选 / 拖拽 / 右键 / 双击 ----------
  // ⛔ 2026-11-29 修：原来每次点选都 paint() 全量重建图标，节点被换掉，
  //    浏览器永远不会给同一个节点派发第二次 click → dblclick 永远不触发，
  //    表现就是用户说的「文件夹和文件都不能点击」。
  //    现在点选只切 .sel 类（syncSelection），图标节点保持不动；
  //    双击由 pointerup 的时间差判定（Windows 桌面手感），不依赖 dblclick。
  let lastTap = { name: "", at: 0 };

  async function openItem(name) {
    try { await invoke("open_file", { name }); }
    catch (e) { toast(`打不开「${name}」：${e.message || e}`); }
  }

  function bindIcons() {
    deskEl.querySelectorAll("[data-file]").forEach((node) => {
      const name = node.dataset.file;
      // 右键：打开 / 定位 / 改去处
      node.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (!selected.has(name)) { selected.clear(); selected.add(name); syncSelection(); }
        showTargetMenu(e.clientX, e.clientY, pickTargets(), name);
      });
      attachDrag(node, name);
    });
    // 分类夹：只在桌面下确实存在同名目录时才打开（否则只是拖拽落点）
    deskEl.querySelectorAll(".rz-folder").forEach((node) => {
      node.addEventListener("dblclick", (e) => {
        e.preventDefault();
        const name = node.dataset.folder;
        const real = items.find((it) => it.isDir && it.name === name);
        if (real) openItem(name);
        else toast(`「${name}」是收纳目标：把文件拖上去，点「整理」后才会在桌面生成这个文件夹`);
      });
    });
  }

  // 只同步选中态，不重建 DOM（重建会打断双击）
  function syncSelection() {
    deskEl.querySelectorAll("[data-file]").forEach((node) => {
      node.classList.toggle("sel", selected.has(node.dataset.file));
    });
    paintBar();
  }

  // 拖拽（pointer 事件，WebView2 下 HTML5 DnD 不稳定）
  function attachDrag(node, name) {
    let drag = null;
    node.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, moved: false, ghost: null, names: null };
      // 合成事件 / 某些 WebView 下 pointerId 不存在会抛 NotFoundError，别让它中断后面的拖拽逻辑
      try { node.setPointerCapture?.(e.pointerId); } catch (_) {}
    });
    node.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 6) return;
      if (!drag.moved) {
        // 第一次越过阈值：确定这次拖动带走哪些文件（选中的一起拖）
        drag.moved = true;
        drag.names = selected.has(name) && selected.size > 1 ? [...selected] : [name];
        drag.ghost = document.createElement("div");
        drag.ghost.className = "rz-ghost";
        drag.ghost.innerHTML = `${ICON_DOWNLOAD}<span>${esc(drag.names.length > 1 ? `${drag.names.length} 个文件` : name)}</span>`;
        document.body.appendChild(drag.ghost);
        drag.names.forEach((n) => deskEl.querySelector(`[data-file="${CSS.escape(n)}"]`)?.classList.add("dragging"));
      }
      drag.ghost.style.left = e.clientX + 12 + "px";
      drag.ghost.style.top = e.clientY + 10 + "px";
      // 落点高亮：文件夹 / 桌面空白
      const under = document.elementFromPoint(e.clientX, e.clientY);
      deskEl.querySelectorAll(".rz-folder").forEach((f) => f.classList.toggle("hot", f === under?.closest(".rz-folder")));
      deskEl.classList.toggle("is-drop", !under?.closest(".rz-folder"));
    });
    const end = (e) => {
      if (!drag) return;
      const d = drag; drag = null;
      if (!d.moved) {
        // 双击（两次点击间隔 < 500ms）＝ 打开；和 Windows 默认双击速度一致
        const now = Date.now();
        if (lastTap.name === name && now - lastTap.at < 500) {
          lastTap = { name: "", at: 0 };
          openItem(name);
          return;
        }
        lastTap = { name, at: now };
        // 没拖动 = 点选（Ctrl/Shift 多选，否则单选）
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          selected.has(name) ? selected.delete(name) : selected.add(name);
        } else {
          const only = selected.size === 1 && selected.has(name);
          selected.clear();
          if (!only) selected.add(name);
        }
        syncSelection(); // 只改类名，不重建节点 —— 否则第二次点击打不开
        return;
      }
      d.ghost?.remove();
      deskEl.classList.remove("is-drop");
      deskEl.querySelectorAll(".rz-folder").forEach((f) => f.classList.remove("hot"));
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const folder = under?.closest(".rz-folder");
      // 落在文件夹上 → 收纳到该夹；落在桌面其它地方 → 保留原位
      const folderName = folder ? folder.dataset.folder : "";
      let changed = 0;
      for (const n of d.names) {
        const it = items.find((x) => x.name === n);
        if (!it || it.isDir) continue;
        const next = folderName ? pathOf(folderName) : KEEP;
        if (it.target !== next) { it.target = next; changed++; }
      }
      if (!changed) { paint(); return; }
      paint();
      toast(folderName ? `已安排到「${folderName}」，点「整理」执行` : "已改为保留原位");
    };
    node.addEventListener("pointerup", end);
    node.addEventListener("pointercancel", () => { drag?.ghost?.remove(); drag = null; });
  }

  // ---------- 右键菜单 ----------
  let menuEl = null;
  function closeMenu() { menuEl?.remove(); menuEl = null; }
  function pickTargets() {
    // 选中的文件里，只要有一个不是目录就允许整体安排
    return [...selected].filter((n) => {
      const it = items.find((x) => x.name === n);
      return it && !it.isDir;
    });
  }
  function showTargetMenu(x, y, names, target) {
    closeMenu();
    if (!names.length) return;
    menuEl = document.createElement("div");
    menuEl.className = "file-menu";
    menuEl.innerHTML = `
      <button data-act="open">打开</button>
      <button data-act="reveal">在资源管理器中显示</button>
      <div style="height:1px;background:var(--border);margin:4px 6px"></div>
      ${[...targets, KEEP].map((t) => `<button data-t="${esc(t)}">${t === KEEP ? "留在桌面" : `移到「${esc(t)}」`}</button>`).join("")}`;
    document.body.appendChild(menuEl);
    placeFixedAtPoint(menuEl, x, y);
    menuEl.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.act === "open") {
        closeMenu();
        openItem(target);
        return;
      }
      if (b.dataset.act === "reveal") {
        closeMenu();
        invoke("reveal_file", { name: target }).catch((err) => toast("定位失败：" + (err.message || err)));
        return;
      }
      const t = b.dataset.t;
      if (!t) return;
      for (const n of names) {
        const it = items.find((x) => x.name === n);
        if (it) it.target = t === KEEP ? KEEP : pathOf(t);
      }
      closeMenu();
      selected.clear();
      paint();
      toast(t === KEEP ? "已改为保留原位" : `已安排到「${t}」，点「整理」执行`);
    });
    setTimeout(() => document.addEventListener("pointerdown", closeMenu, { once: true }), 0);
  }

  // ---------- 规则抽屉 ----------
  function paintRules() {
    const dr = $("rz-drawer");
    dr.innerHTML = `<h4>分类规则（拖拽不生效时才需要动这里）</h4>
      ${rules.map((r, i) => `<div class="rz-rule">
        <span class="rz-sw ${r.enabled ? "on" : ""}" data-rule="${i}"></span>
        <span class="nm">${esc(r.name)} → 桌面/${esc(r.target)}</span>
        <span style="font-size:10px;color:var(--text-faint,#8b95a5)">${esc(
          (r.keywords && r.keywords.length ? "关键词 " + r.keywords.slice(0, 2).join("、") : "扩展名 " + (r.exts || []).slice(0, 3).join(" "))
        )}</span>
      </div>`).join("")}
      <div class="rz-note">规则只影响「自动建议的去处」；你拖过/右键选过的文件以你的选择为准。
        安全约定：只移动不删除，扫描阶段不动任何文件，每次整理最多 10 个，同名文件跳过不覆盖，可一键撤销。</div>`;
    dr.querySelectorAll("[data-rule]").forEach((sw) => {
      sw.addEventListener("click", async () => {
        const i = Number(sw.dataset.rule);
        rules[i].enabled = !rules[i].enabled;
        sw.classList.toggle("on", rules[i].enabled);
        try { await invoke("desk_save_rules", { rules }); } catch (e) { toast("规则保存失败：" + (e.message || e)); }
      });
    });
  }

  // ---------- 数据 ----------
  async function loadRulesAndLog() {
    try { rules = (await invoke("desk_rules")) || []; } catch (_) { rules = []; }
    if (!rules.length) {
      rules = DEFAULT_TARGETS.map((t) => ({ id: t, name: t, target: t, exts: [], keywords: [], enabled: true }));
    }
    targets = rules.filter((r) => r.enabled).map((r) => r.target).filter(Boolean);
    if (!targets.length) targets = [...DEFAULT_TARGETS];
    try { log = (await invoke("desk_organize_log")) || []; } catch (_) { log = []; }
    paintRules();
  }

  async function scan(silent) {
    try {
      items = (await invoke("desk_scan")) || [];
      selected.clear();
      paint();
      if (!silent) toast(`已重新读取桌面：${items.length} 项（未改动任何文件）`);
    } catch (e) {
      deskEl.innerHTML = `<div class="rz-empty">读取桌面失败：${esc(e.message || String(e))}</div>`;
    }
  }

  // ---------- 操作 ----------
  $("rz-scan").addEventListener("click", () => scan(false));
  $("rz-rules").addEventListener("click", () => { const d = $("rz-drawer"); d.hidden = !d.hidden; });
  $("rz-undo").addEventListener("click", async () => {
    if (!log.length) { toast("没有可撤销的整理记录"); return; }
    const ok = await showDialog({
      title: "撤销上次整理",
      message: "文件会移回桌面原来的位置（不覆盖已有同名文件）。",
      okText: "撤销", showCancel: true,
    });
    if (!ok) return;
    try {
      const r = await invoke("desk_organize_undo", {});
      toast(`已还原 ${r.restored.length} 个，跳过 ${r.skipped.length} 个`);
      await loadRulesAndLog();
      await scan(true);
    } catch (e) { toast("撤销失败：" + (e.message || e)); }
  });

  $("rz-apply").addEventListener("click", async () => {
    // 只整理「有去处」的：优先整理选中的，没选就整理全部待归类
    const picks = selected.size ? pickTargets() : [];
    const pool = picks.length
      ? items.filter((it) => picks.includes(it.name))
      : items;
    const plan = pool.filter((it) => !it.isDir && targetName(it.target))
      .map((it) => ({ path: it.path, target: it.target }));
    if (!plan.length) { toast("没有需要移动的文件"); return; }
    const names = plan.slice(0, 4).map((x) => x.path.split(/[\\/]/).pop()).join("、");
    const ok = await showDialog({
      title: `整理 ${plan.length} 个文件`,
      message: `将移动到桌面下的分类文件夹。\n${names}${plan.length > 4 ? " 等" : ""}\n\n只移动不删除，可撤销。本次最多处理 10 个。`,
      okText: "开始整理", showCancel: true,
    });
    if (!ok) return;
    try {
      const r = await invoke("desk_organize_apply", { plan, batchLimit: 10 });
      toast(`已移动 ${r.moved.length} 个${r.skipped.length ? `，跳过 ${r.skipped.length} 个` : ""}`);
      await loadRulesAndLog();
      await scan(true);
    } catch (e) { toast("整理失败：" + (e.message || e)); }
  });

  // 打开即读桌面（不再需要先点「只读扫描」—— 真桌面不会先等你按按钮）
  (async () => {
    await loadRulesAndLog();
    await scan(true);
  })();

  view.onDestroy(() => { closeMenu(); document.querySelectorAll(".rz-ghost").forEach((g) => g.remove()); });
}
