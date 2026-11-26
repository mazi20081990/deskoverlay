// 桌面收纳：只读扫描 → 预览方案（可逐项改去处）→ 用户点确认后分批移动 → 一键撤销。
// 安全：前端不做任何文件操作，全部经命令面；后端只移动不删除、同名跳过、留撤销记录。
import { invoke } from "../bus.js";
import { toast } from "../toast.js";

const STYLE = `
.do-wrap{display:flex;flex-direction:column;gap:14px;height:100%;min-height:0;overflow-y:auto;padding-right:4px}
.do-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
.do-stat{padding:12px 14px;border-radius:12px;border:1px solid var(--line);background:var(--card,#252a34)}
.do-stat .k{font-size:11px;color:var(--muted,#8b929d)}
.do-stat .v{font-size:22px;font-weight:650;font-variant-numeric:tabular-nums;margin-top:2px}
.do-cols{display:grid;grid-template-columns:270px 1fr;gap:12px;align-items:start}
@media(max-width:920px){.do-cols{grid-template-columns:1fr}}
.do-rule{display:flex;align-items:center;gap:9px;padding:8px 9px;border-radius:9px;border:1px solid var(--line);background:var(--input-bg,#1e222b);margin-bottom:7px}
.do-rule .nm{flex:1;font-size:12px}
.do-rule .nm small{display:block;color:var(--muted,#8b929d);font-size:10.5px}
.do-rule .to{font-size:10px;color:var(--muted,#8b929d);font-family:Consolas,monospace}
.do-sw{width:30px;height:17px;border-radius:999px;background:#4a5361;position:relative;cursor:pointer;flex:none;transition:.18s}
.do-sw::after{content:"";position:absolute;left:2px;top:2px;width:13px;height:13px;border-radius:50%;background:#fff;transition:.18s}
.do-sw.on{background:#3a83f5}.do-sw.on::after{left:15px}
.do-safe{display:flex;gap:9px;padding:10px 12px;border-radius:9px;background:rgba(63,185,80,.1);
  border:1px solid rgba(63,185,80,.28);font-size:11.5px;color:var(--muted,#b8c2cf);line-height:1.65}
.do-safe b{color:var(--text,#e8eaed)}
.do-table{width:100%;border-collapse:collapse;font-size:11.5px}
.do-table th{text-align:left;color:var(--muted,#8b929d);font-weight:500;padding:8px;border-bottom:1px solid var(--line);white-space:nowrap}
.do-table td{padding:7px 8px;border-bottom:1px solid var(--line);color:var(--muted,#b8c2cf)}
.do-table tr:last-child td{border-bottom:0}
.do-table td.nm{color:var(--text,#e8eaed);max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.do-table select{background:var(--input-bg,#1e222b);color:var(--text,#e8eaed);border:1px solid var(--line);
  border-radius:7px;padding:4px 7px;font:inherit;font-size:11px;max-width:150px}
.do-empty{padding:26px;text-align:center;color:var(--muted,#8b929d);font-size:12.5px}
.do-log{font-size:11px;color:var(--muted,#8b929d);line-height:1.7}
`;

function fmtSize(n) {
  if (!n) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}

export function renderDeskOrganize(view) {
  view.header.textContent = "桌面收纳 · 扫描预览 → 确认整理 → 可撤销";
  const el = view.body;
  if (!el.querySelector("style[data-do]")) {
    const s = document.createElement("style");
    s.setAttribute("data-do", "1");
    s.textContent = STYLE;
    el.appendChild(s);
  }

  let items = [], rules = [], log = [];

  el.insertAdjacentHTML("beforeend", `
    <div class="do-wrap">
      <div class="do-stats">
        <div class="do-stat"><div class="k">桌面文件</div><div class="v" id="do-total">—</div></div>
        <div class="do-stat"><div class="k">待归类</div><div class="v" id="do-pending" style="color:#d29922">—</div></div>
        <div class="do-stat"><div class="k">已是分类夹</div><div class="v" id="do-dirs" style="color:#3fb950">—</div></div>
        <div class="do-stat"><div class="k">可撤销记录</div><div class="v" id="do-logs">—</div></div>
      </div>
      <div class="do-cols">
        <div>
          <div class="p-title" style="font-size:12.5px;font-weight:650;margin-bottom:10px">分类规则（点击开关）</div>
          <div id="do-rules"></div>
          <div class="mini-note" style="font-size:10.5px;color:var(--muted,#8b929d);line-height:1.7;margin-top:8px">
            关键词规则优先于扩展名；目标文件夹建在桌面下。规则改动即时保存本机。
          </div>
        </div>
        <div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
            <button class="btn-primary" id="do-scan">只读扫描桌面</button>
            <button class="btn-ghost" id="do-apply">确认整理（分批 ≤10）</button>
            <button class="btn-ghost" id="do-undo">撤销上次整理</button>
          </div>
          <div class="do-safe">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#3fb950" stroke-width="1.8"><path d="M12 2l8 4v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10V6z"/><path d="M9 12l2 2 4-4"/></svg>
            <div><b>安全约定：</b>只移动、不删除；扫描阶段绝不改动桌面；每批最多 10 个；目标有同名文件则跳过不覆盖；每次整理留撤销记录。</div>
          </div>
          <div id="do-list" style="margin-top:11px"><div class="do-empty">点「只读扫描桌面」查看整理预览</div></div>
          <div class="do-log" id="do-logline"></div>
        </div>
      </div>
    </div>
  `);

  const $ = (id) => el.querySelector("#" + id);

  function renderRules() {
    $("do-rules").innerHTML = rules.map((r, i) => `
      <div class="do-rule">
        <span class="do-sw ${r.enabled ? "on" : ""}" data-rule="${i}"></span>
        <span class="nm">${r.name}<small>${r.keywords ? "关键词：" + r.keywords.slice(0, 3).join("、") : "扩展名：" + (r.exts || []).slice(0, 4).join(" ")}</small></span>
        <span class="to">桌面/${r.target}</span>
      </div>`).join("");
    $("do-rules").querySelectorAll("[data-rule]").forEach((sw) => {
      sw.onclick = async () => {
        const i = Number(sw.dataset.rule);
        rules[i].enabled = !rules[i].enabled;
        sw.classList.toggle("on", rules[i].enabled);
        try { await invoke("desk_save_rules", { rules }); } catch (e) { toast("规则保存失败：" + e.message); }
      };
    });
  }

  function renderList() {
    if (!items.length) { $("do-list").innerHTML = `<div class="do-empty">桌面没有可整理的文件</div>`; return; }
    $("do-list").innerHTML = `
      <table class="do-table"><thead><tr><th>文件名</th><th>大小</th><th>去处（可改）</th></tr></thead><tbody>
      ${items.map((it, i) => `
        <tr>
          <td class="nm" title="${it.name.replace(/"/g, "&quot;")}">${it.name}</td>
          <td>${it.isDir ? "目录" : fmtSize(it.size)}</td>
          <td><select data-item="${i}">
            ${["桌面/文档", "桌面/图片", "桌面/影音", "桌面/安装包", "桌面/工作", "保留原位"]
              .map((t) => `<option ${it.target === t ? "selected" : ""}>${t}</option>`).join("")}
          </select></td>
        </tr>`).join("")}
      </tbody></table>`;
    $("do-list").querySelectorAll("select").forEach((sel) => {
      sel.onchange = () => { items[Number(sel.dataset.item)].target = sel.value; };
    });
  }

  function refreshStats() {
    $("do-total").textContent = items.length;
    $("do-pending").textContent = items.filter((x) => x.target !== "保留原位").length;
    $("do-dirs").textContent = items.filter((x) => x.isDir).length;
    $("do-logs").textContent = log.length;
    $("do-logline").textContent = log.length
      ? `最近一次整理：${log[log.length - 1].time} · 移动 ${log[log.length - 1].moved.length} 个文件`
      : "";
  }

  async function init() {
    try {
      rules = await invoke("desk_rules") || [];
      log = await invoke("desk_organize_log") || [];
      renderRules(); refreshStats();
    } catch (e) { /* 浏览器无后端时静默：视图仍可见 */ }
  }
  init();

  $("do-scan").onclick = async () => {
    try {
      items = await invoke("desk_scan") || [];
      renderList(); refreshStats();
      toast(`只读扫描完成：${items.length} 项，未改动任何文件`);
    } catch (e) { toast("扫描失败：" + (e.message || e)); }
  };

  $("do-apply").onclick = async () => {
    const plan = items.filter((x) => !x.isDir && x.target !== "保留原位").map((x) => ({ path: x.path, target: x.target }));
    if (!plan.length) { toast("没有需要移动的文件"); return; }
    // 二次确认：明确告知数量与目标，用户可取消
    const names = plan.slice(0, 5).map((x) => x.path.split(/[\\/]/).pop()).join("、");
    if (!confirm(`将移动 ${plan.length} 个文件到分类文件夹（只移动不删除，可撤销）。\n前 5 个：${names}\n\n确认执行？`)) return;
    try {
      const r = await invoke("desk_organize_apply", { plan, batchLimit: 10 });
      toast(`已移动 ${r.moved.length} 个，跳过 ${r.skipped.length} 个`);
      items = await invoke("desk_scan") || [];
      log = await invoke("desk_organize_log") || [];
      renderList(); refreshStats();
    } catch (e) { toast("整理失败：" + (e.message || e)); }
  };

  $("do-undo").onclick = async () => {
    if (!log.length) { toast("没有可撤销的整理记录"); return; }
    if (!confirm(`撤销最近一次整理？文件将回到原来的位置（不覆盖已有同名文件）。`)) return;
    try {
      const r = await invoke("desk_organize_undo", {});
      toast(`已还原 ${r.restored.length} 个，跳过 ${r.skipped.length} 个`);
      items = await invoke("desk_scan") || [];
      log = await invoke("desk_organize_log") || [];
      renderList(); refreshStats();
    } catch (e) { toast("撤销失败：" + (e.message || e)); }
  };

  view.onDestroy(() => {});
}
