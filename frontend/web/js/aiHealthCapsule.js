// 顶栏「模型状态」胶囊（2026-11-30 新增）
//
// 作用：把 AI 接口的体检结论摆到一眼能看到的地方。
//   · 正常 → 绿色胶囊，正常时不打扰（数字显示最近一次检测的耗时）
//   · 有隐患（模型不在 /models 列表里）→ 黄色
//   · 异常（Key 失效 / 余额不足 / 端点写错）→ 红色，并弹出详情 + 「重新检测」
//   · 未配置 → 灰色，提示去设置
//
// 设计取向：**平时不打扰，出事才显眼**。所以默认只显示一个小胶囊，
// 详细的失败原因放在点开的浮层里，不占顶栏空间。
//
// 与 ai-health.js 的关系：本模块只负责「显示」，判定逻辑全在 ai-health.js。

import { check, health, summary, onHealth, isConfigured } from "./ai-health.js";
import { toast } from "./toast.js";

let inited = false;
let pop = null;
let anchor = null;
let busy = false;

function icon() {
  // 一个抽象的「模型/芯片」图标，避免依赖外部资源
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="6.5" y="6.5" width="11" height="11" rx="2.2"></rect>
    <path d="M10 3v3.5M14 3v3.5M10 17.5V21M14 17.5V21M3 10h3.5M3 14h3.5M17.5 10H21M17.5 14H21"></path>
  </svg>`;
}

function closePop() {
  pop?.remove();
  pop = null;
  anchor?.classList.remove("is-open");
  anchor = null;
}

function openPop(el) {
  if (pop) { closePop(); return; }
  anchor = el;
  const h = health();
  const s = summary();
  const cfgLine = h && h.endpoint
    ? `${h.model || "未填模型"} · ${h.endpoint}`
    : "尚未配置模型接口";
  const when = h && h.checkedAt
    ? new Date(h.checkedAt).toLocaleString("zh-CN", { hour12: false })
    : "从未检测";

  pop = document.createElement("div");
  pop.className = "mc-ai-pop";
  pop.innerHTML = `
    <div class="mai-head">
      <span class="mai-title">模型接口体检</span>
      <span class="mai-badge is-${s.tone}">${s.text}</span>
    </div>
    <div class="mai-cfg" title="${cfgLine}">${cfgLine}</div>
    <div class="mai-msg is-${s.tone}">${escapeHtml(s.message || "—")}</div>
    ${h && h.detail ? `<div class="mai-detail">${escapeHtml(h.detail)}</div>` : ""}
    <div class="mai-meta">
      <span>检测时间</span><b>${when}</b>
      ${h && h.httpStatus ? `<span>HTTP</span><b>${h.httpStatus}</b>` : ""}
      ${h && h.latencyMs ? `<span>耗时</span><b>${h.latencyMs}ms</b>` : ""}
    </div>
    <div class="mai-acts">
      <button class="btn-ghost btn-xs" data-act="recheck">重新检测</button>
      <button class="btn-ghost btn-xs" data-act="close">关闭</button>
    </div>`;
  document.body.appendChild(pop);

  const r = el.getBoundingClientRect();
  const w = 320;
  pop.style.top = `${Math.round(r.bottom + 8)}px`;
  pop.style.left = `${Math.round(Math.max(8, Math.min(r.left, window.innerWidth - w - 8)))}px`;
  el.classList.add("is-open");

  pop.addEventListener("click", async (e) => {
    const act = e.target.closest("[data-act]");
    if (!act) return;
    e.stopPropagation();
    if (act.dataset.act === "close") { closePop(); return; }
    if (act.dataset.act === "recheck") {
      if (busy) return;
      busy = true;
      act.textContent = "检测中…";
      act.disabled = true;
      const res = await check({ force: true });
      busy = false;
      act.disabled = false;
      act.textContent = "重新检测";
      const s2 = summary();
      toast(s2.tone === "ok" ? "检测通过：" + s2.message : "检测未通过：" + s2.message);
      refresh();
      closePop();
    }
  });

  setTimeout(() => {
    document.addEventListener("pointerdown", function onDown(e) {
      if (pop && !pop.contains(e.target) && !anchor?.contains(e.target)) {
        closePop();
        document.removeEventListener("pointerdown", onDown, true);
      }
    }, true);
  }, 0);
}

function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 刷新胶囊显示 */
function refresh() {
  const el = document.getElementById("mc-ai");
  if (!el) return;
  const s = summary();
  const val = el.querySelector("[data-val]");
  if (val && val.textContent !== s.text) val.textContent = s.text;
  el.dataset.tone = s.tone;
  el.setAttribute("title", s.message || "");
}

export function initAiHealthCapsule() {
  if (inited) return;
  const clock = document.getElementById("main-clock");
  const reminders = document.getElementById("mc-reminders");
  if (!clock || !reminders) return;
  inited = true;

  const el = document.createElement("div");
  el.id = "mc-ai";
  el.className = "mc-extra mc-ai";
  el.setAttribute("role", "button");
  el.tabIndex = 0;
  el.innerHTML = `<span class="mce-ico">${icon()}</span><span class="mce-meta"><span class="mce-label">模型状态</span><span class="mce-val" data-val>未检测</span></span>`;
  clock.insertBefore(el, reminders);

  const open = () => openPop(el);
  el.addEventListener("click", (e) => { e.stopPropagation(); open(); });
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); open(); }
  });

  // 体检结论变化 → 立刻刷新胶囊
  onHealth(() => refresh());
  // 每秒刷新一次（显示耗时等动态信息）
  setInterval(refresh, 1000);
  refresh();
}
