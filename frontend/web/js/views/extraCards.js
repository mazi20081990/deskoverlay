// 卡片库扩充卡（2026-11-29 第二版）
//
// ⚠ 第一版（15 张）的问题，用户反馈得很准，这里记下来防止再犯：
//   1) 8 张工作卡全是「把现有卡上的数字再抄一遍」——
//      待办统计/笔记统计/快捷统计/灵感统计/项目总览/任务健康/质量看板/专注统计，
//      原卡（待办事项、最近笔记、快捷访问、灵感星图、项目进度、定时任务、四象分析）
//      本来就带着这些数字，再单独摆一张等于同一份数据看两遍。
//   2) 生活桌的世界时钟 / 喝水记录，顶栏胶囊已有，而且顶栏的还能点（喝水 +1）。
//   3) 每日一言与「每日诗词」「心灵毒鸡汤」重复。
//   4) 所有卡都复用默认卡壳，右上角带「↗」、点卡片空白还会 openModule 跳到模块页
//      —— 用户的原话是「甚至就是跳转到另外的卡片里」。
//   5) 工作桌一行只有 96px，正文实际只有 ~56px，三行统计必然溢出。
//
// 所以这一版只保留「现有卡片做不到的事」，每张都必须：
//   · 有独立数据源或独立交互（不是别处的数字镜像）
//   · 在卡里就能操作（不是只读看板）
//   · 点击卡片不会跳走（cardShell 的 kind="extra" 分支不再给 ↗ / 不绑 openModule）
//
// 卡片清单（7 张）：
//   工作桌：速记便签（随手写）
//   生活桌：月历（节日/节气 + 当天待办 + 纪念日）、纪念日、习惯打卡、
//           心情记录、下班倒计时、天气预报（4 天预报，顶栏只有当前温度）
//
// ⛔ 2026-11-29 第三版删除「专注计时」卡：
//    顶栏本来就有番茄钟胶囊（mc-pomo，含大浮层：倒计时/开始暂停/跳过/时长/目标），
//    这张卡只是把同一个 state.pomodoro 又画了一遍 —— 用户原话
//    「这个不是已经有了番茄闹钟了吗？一开始就有的，为什么还加进卡片了？」
//    同一份数据不做第二个入口，需要专注就点顶栏番茄钟。
import { state, saveStateNow } from "../state.js";
import { esc, ymd, uid } from "../utils.js";
import { Tasks } from "../tasks.js";
import { getDayEvents } from "../festivals.js";
import { renderWeatherCard } from "./weather.js";
import {
  ICON_CHECK, ICON_CLOCK, ICON_NOTES, ICON_CALENDAR, ICON_GLOBE,
  ICON_HEART, ICON_SPARK,
} from "../icons.js";

const empty = (t) => `<div class="ec-empty">${esc(t)}</div>`;
const emptyHTML = (h) => `<div class="ec-empty">${h}</div>`;
const shortDate = (ts) => {
  if (!ts) return "";
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

// ============ 工作桌 ============

// ---- 速记便签：卡里直接写，失焦即存 ------------------------------------
let noteSaveTimer = null;
function sticky() {
  if (!Array.isArray(state.stickies) || !state.stickies.length) {
    state.stickies = [{ id: uid("st"), text: "", at: 0 }];
  }
  return state.stickies[0];
}
function renderSticky(body, extra) {
  const n = sticky();
  const len = String(n.text || "").length;
  if (extra) extra.textContent = n.at ? `已存 ${shortDate(n.at)}` : "随手写";
  body.innerHTML = `
    <textarea class="ec-note" data-ec-note spellcheck="false"
      placeholder="想到什么，随手记一句，离开自动保存…">${esc(n.text || "")}</textarea>
    <div class="ec-note-foot"><span data-ec-note-count>${len} 字</span><span>离开输入框自动保存</span></div>`;
}

// ============ 生活桌 ============

// ---- 月历：节日/节气 + 当天待办 + 纪念日 --------------------------------
let calSel = ""; // 用户点中的日期 YYYY-MM-DD（空 = 今天）
function dayMarks(d) {
  const key = ymd(d);
  const evs = getDayEvents(d).map((e) => e.name);
  const due = (Tasks.list() || []).filter((t) => t.due === key && t.done !== true && t.status !== "done");
  const cd = (state.countdowns || []).filter((c) => c.date === key);
  return { evs, due, cd, has: evs.length + due.length + cd.length > 0 };
}
function renderCalendar(body, extra) {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth();
  const first = new Date(y, m, 1).getDay();
  const days = new Date(y, m + 1, 0).getDate();
  const today = now.getDate();
  const W = ["日", "一", "二", "三", "四", "五", "六"];
  if (extra) extra.textContent = `${y}年${m + 1}月`;
  let cells = W.map((w) => `<span class="ec-cal-w">${esc(w)}</span>`).join("");
  for (let i = 0; i < first; i++) cells += `<span class="ec-cal-pad"></span>`;
  for (let d = 1; d <= days; d++) {
    const dt = new Date(y, m, d);
    const mk = dayMarks(dt);
    const isToday = d === today;
    const sel = calSel === ymd(dt);
    cells += `<span class="ec-cal-d${isToday ? " is-today" : ""}${sel ? " is-sel" : ""}${mk.has ? " has-ev" : ""}"
      data-ec-cal="${ymd(dt)}" title="${esc(mk.evs.join(" ") || "")}">${d}${mk.has ? '<i class="ec-cal-dot"></i>' : ""}</span>`;
  }
  const selKey = calSel || ymd(now);
  const sd = new Date(selKey + "T00:00:00");
  const sm = dayMarks(sd);
  const bits = [
    ...sm.evs.map((t) => `<b class="ec-tag ec-tag--ev">${esc(t)}</b>`),
    ...sm.cd.map((c) => `<b class="ec-tag ec-tag--cd">${esc(c.title)}</b>`),
    ...sm.due.map((t) => `<b class="ec-tag ec-tag--due">${esc((t.text || "").slice(0, 10))}</b>`),
  ];
  body.innerHTML = `<div class="ec-cal">${cells}</div>
    <div class="ec-cal-foot">${bits.length ? bits.join("") : `<span class="ec-cal-none">${sd.getMonth() + 1}月${sd.getDate()}日 · 无安排</span>`}</div>`;
}

// ---- 纪念日：按剩余天数排序，卡内可加可删 ------------------------------
let cdFormOpen = false;
function renderCountdown(body, extra) {
  const list = (state.countdowns || []).slice();
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const rows = list.map((c) => {
    const d = new Date(c.date + "T00:00:00");
    const days = Math.round((d - today) / 86400000);
    return { c, days };
  }).sort((a, b) => {
    // 未来最近的在最上面，已过去的沉到下面
    const av = a.days >= 0 ? a.days : 1e6 - a.days;
    const bv = b.days >= 0 ? b.days : 1e6 - b.days;
    return av - bv;
  });
  if (extra) extra.textContent = list.length ? `${list.length} 个` : "";
  const bodyHTML = rows.length
    ? rows.map(({ c, days }) => {
      const txt = days > 0 ? `${days} 天` : days === 0 ? "今天" : `过 ${-days} 天`;
      const cls = days === 0 ? "ec-hl" : days > 0 && days <= 30 ? "ec-hl" : days < 0 ? "ec-dim" : "";
      return `<div class="ec-cd-row">
          <span class="ec-cd-name" title="${esc(c.title)}">${esc(c.title)}</span>
          <b class="ec-cd-days ${cls}">${txt}</b>
          <span class="ec-cd-del" data-ec-del-cd="${esc(c.id)}" role="button" aria-label="删除">×</span>
        </div>`;
    }).join("")
    : emptyHTML("还没有纪念日<small>生日 · 结婚纪念 · 还款日</small>");
  const form = cdFormOpen
    ? `<div class="ec-form">
        <input class="ec-in" data-ec-in="cd-name" placeholder="名称" maxlength="12" data-no-open>
        <input class="ec-in ec-in--date" data-ec-in="cd-date" type="date" value="${ymd()}" data-no-open>
        <button type="button" class="ec-mini ec-mini--ok" data-ec-save="countdown">存</button>
        <button type="button" class="ec-mini" data-ec-cancel="countdown">×</button>
      </div>`
    : `<div class="ec-add" data-ec-add="countdown">＋ 添加纪念日</div>`;
  body.innerHTML = bodyHTML + form;
}

// ---- 习惯打卡：最近 7 天格子 + 连续天数 --------------------------------
let habitFormOpen = false;
function last7() {
  const out = [];
  const t = new Date(); t.setHours(0, 0, 0, 0);
  for (let i = 6; i >= 0; i--) out.push(new Date(t.getFullYear(), t.getMonth(), t.getDate() - i));
  return out;
}
function streakOf(h) {
  const set = new Set(h.dates || []);
  let n = 0;
  const d = new Date(); d.setHours(0, 0, 0, 0);
  // 今天还没打卡时不算断：从前一天继续数，这样早上打开不会看到 0
  if (!set.has(ymd(d))) d.setDate(d.getDate() - 1);
  while (set.has(ymd(d))) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
function renderHabit(body, extra) {
  const list = state.habits || [];
  const days = last7();
  if (extra) extra.textContent = list.length ? `${list.length} 个` : "";
  const head = `<div class="ec-hb-head"><span></span>${days.map((d) => `<i>${"日一二三四五六"[d.getDay()]}</i>`).join("")}<span></span></div>`;
  const rows = list.map((h) => {
    const set = new Set(h.dates || []);
    return `<div class="ec-hb-row">
        <span class="ec-hb-name" title="${esc(h.name)}（右键删除）" data-ec-habit-name="${esc(h.id)}">${esc(h.name)}</span>
        ${days.map((d) => `<i class="ec-hb-d${set.has(ymd(d)) ? " on" : ""}" data-ec-habit="${esc(h.id)}" data-ec-day="${ymd(d)}"></i>`).join("")}
        <span class="ec-hb-streak" title="连续天数">${streakOf(h) || ""}</span>
      </div>`;
  }).join("");
  const form = habitFormOpen
    ? `<div class="ec-form">
        <input class="ec-in" data-ec-in="habit-name" placeholder="习惯名称" maxlength="10" data-no-open>
        <button type="button" class="ec-mini ec-mini--ok" data-ec-save="habit">存</button>
        <button type="button" class="ec-mini" data-ec-cancel="habit">×</button>
      </div>`
    : `<div class="ec-add" data-ec-add="habit">＋ 添加习惯</div>`;
  body.innerHTML = (list.length ? head + rows : emptyHTML("还没有习惯<small>早起 · 喝水 · 读书 · 运动</small>")) + form;
}

// ---- 心情记录：今天选一个 + 最近 7 天回顾 ------------------------------
const MOODS = ["😊", "😌", "😐", "😔", "😤", "🥳"];
function renderMood(body, extra) {
  const today = ymd();
  const cur = state.moodLogs?.[today] || "";
  if (extra) extra.textContent = "今日心情";
  const days = last7();
  const hist = days.map((d) => {
    const m = state.moodLogs?.[ymd(d)] || "";
    return `<span class="ec-mhist${m ? " on" : ""}" title="${d.getMonth() + 1}/${d.getDate()}">${m || "·"}</span>`;
  }).join("");
  body.innerHTML = `<div class="ec-moods">${MOODS.map((m) => `<span class="ec-mood${m === cur ? " on" : ""}" data-ec-mood="${m}">${m}</span>`).join("")}</div>
    <div class="ec-mhist-row">${hist}</div>
    <div class="ec-hint">${cur ? `今天：${cur} · 点其它可改` : "点一个表情记录今天心情"}</div>`;
}

// ---- 下班倒计时：距离 target 还有多久 + 今天已过多少 -------------------
function renderOffWork(body, extra) {
  const cfg = state.offWork || {};
  const target = /^\d{2}:\d{2}$/.test(cfg.time || "") ? cfg.time : "18:00";
  const start = /^\d{2}:\d{2}$/.test(cfg.start || "") ? cfg.start : "09:00";
  const [th, tm] = target.split(":").map(Number);
  const [sh, sm] = start.split(":").map(Number);
  const now = new Date();
  const t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), th, tm, 0, 0);
  const s0 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), sh, sm, 0, 0);
  const left = t0 - now;
  const total = Math.max(1, t0 - s0);
  const ratio = Math.max(0, Math.min(1, 1 - left / total));
  if (extra) extra.textContent = `${start} - ${target}`;
  let main, cls;
  if (left > 0) {
    const mins = Math.floor(left / 60000);
    main = `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, "0")}`;
    cls = "";
  } else {
    main = "已下班";
    cls = "ec-hl";
  }
  body.innerHTML = `
    <div class="ec-hero"><span class="ec-hero-num ${cls}">${main}</span><span class="ec-hero-cap">${left > 0 ? "距离下班" : "今天辛苦了"}</span></div>
    <div class="ec-bar"><i style="width:${Math.round(ratio * 100)}%"></i></div>
    <div class="ec-off-row">
      <span>${left > 0 ? `已过 ${Math.round(ratio * 100)}%` : "回家路上慢一点"}</span>
      <input class="ec-in ec-in--time" data-ec-offwork type="time" value="${target}" data-no-open aria-label="下班时间">
    </div>`;
}

// ---- 天气预报：4 天预报 + 湿度/空气质量（顶栏只有当前温度） ------------
function renderWeather(body, extra) {
  // 复用 weather.js 的现成实现（同一份缓存，不重复打接口）
  const el = body.closest(".widget");
  if (el) renderWeatherCard(el);
}

// ============ 卡片定义表 ============
export const EXTRA_CARDS = [
  // 工作桌
  {
    id: "stickyNote", title: "速记便签", module: "notes", kind: "extra",
    span: 2, row: 2, space: "work", icon: ICON_NOTES, render: renderSticky,
  },
  // 生活桌
  {
    id: "calendarCard", title: "月历", module: "dashboard", kind: "extra",
    span: 1, row: 2, space: "life", icon: ICON_CALENDAR, render: renderCalendar,
  },
  {
    id: "countdownCard", title: "纪念日", module: "dashboard", kind: "extra",
    span: 1, row: 2, space: "life", icon: ICON_SPARK, render: renderCountdown,
  },
  {
    id: "habitCard", title: "习惯打卡", module: "dashboard", kind: "extra",
    span: 1, row: 2, space: "life", icon: ICON_CHECK, render: renderHabit,
  },
  {
    id: "moodCard", title: "心情记录", module: "dashboard", kind: "extra",
    span: 1, row: 1, space: "life", icon: ICON_HEART, render: renderMood,
  },
  {
    id: "offWorkCard", title: "下班倒计时", module: "dashboard", kind: "extra",
    span: 1, row: 1, space: "life", icon: ICON_CLOCK, render: renderOffWork,
  },
  {
    id: "weatherCard", title: "天气预报", module: "dashboard", kind: "extra",
    span: 2, row: 2, space: "life", icon: ICON_GLOBE, render: renderWeather,
  },
];

export const EXTRA_IDS = EXTRA_CARDS.map((c) => c.id);

// 第一版被删掉的卡片 id —— 存档里可能还留着它们的 optionalAdded / size / pos，
// workspace 启动时按这张表清理，避免「删了卡但布局里仍有幽灵占位」。
export const EXTRA_REMOVED_IDS = [
  "taskStats", "focusStats", "quickStats", "notesStats", "ideaStats",
  "projectOverview", "emsQuality", "schedHealth",
  "worldClockCard", "waterCard", "quoteCard",
  // 第三版删除：与顶栏番茄钟胶囊重复
  "focusTimer",
];

// 渲染一张 extra 卡
export function renderExtraCard(id) {
  const el = document.querySelector(`#widget-grid [data-card="${id}"]`);
  if (!el) return;
  const body = el.querySelector("[data-body]");
  const extra = el.querySelector("[data-extra]");
  const def = EXTRA_CARDS.find((c) => c.id === id);
  if (!body || !def) return;
  try {
    def.render(body, extra);
  } catch (e) {
    body.innerHTML = empty("渲染失败：" + (e?.message || e));
  }
}

// ============ 交互（事件委托，挂一次） ============
function save() { saveStateNow(); }

export function initExtraCardEvents(grid) {
  if (!grid || grid.dataset.ecBound === "1") return;
  grid.dataset.ecBound = "1";

  // 便签：输入防抖保存（键盘输入不重绘 DOM，否则光标会跳）
  grid.addEventListener("input", (e) => {
    const ta = e.target.closest("[data-ec-note]");
    if (!ta) return;
    const n = sticky();
    n.text = ta.value;
    const c = ta.parentElement?.querySelector("[data-ec-note-count]");
    if (c) c.textContent = `${ta.value.length} 字`;
    clearTimeout(noteSaveTimer);
    noteSaveTimer = setTimeout(() => {
      n.at = Date.now();
      save();
      const ex = ta.closest(".widget")?.querySelector("[data-extra]");
      if (ex) ex.textContent = `已存 ${shortDate(n.at)}`;
    }, 400);
  });
  grid.addEventListener("focusout", (e) => {
    const ta = e.target.closest("[data-ec-note]");
    if (!ta) return;
    clearTimeout(noteSaveTimer);
    const n = sticky();
    n.text = ta.value;
    n.at = Date.now();
    save();
  });

  grid.addEventListener("click", (e) => {
    // ---- 心情 ----
    const mood = e.target.closest("[data-ec-mood]");
    if (mood) {
      e.stopPropagation();
      const today = ymd();
      if (!state.moodLogs || typeof state.moodLogs !== "object") state.moodLogs = {};
      state.moodLogs[today] = mood.dataset.ecMood;
      save();
      renderExtraCard("moodCard");
      return;
    }
    // ---- 习惯：点某一天的格子 ----
    const hb = e.target.closest("[data-ec-habit]");
    if (hb) {
      e.stopPropagation();
      const h = (state.habits || []).find((x) => x.id === hb.dataset.ecHabit);
      const day = hb.dataset.ecDay;
      if (h && day) {
        h.dates = Array.isArray(h.dates) ? h.dates : [];
        const i = h.dates.indexOf(day);
        if (i >= 0) h.dates.splice(i, 1); else h.dates.push(day);
        save();
        renderExtraCard("habitCard");
      }
      return;
    }
    // ---- 月历：点某天看当天安排 ----
    const cal = e.target.closest("[data-ec-cal]");
    if (cal) {
      e.stopPropagation();
      calSel = calSel === cal.dataset.ecCal ? "" : cal.dataset.ecCal;
      renderExtraCard("calendarCard");
      return;
    }
    // ---- 删除纪念日 ----
    const del = e.target.closest("[data-ec-del-cd]");
    if (del) {
      e.stopPropagation();
      state.countdowns = (state.countdowns || []).filter((c) => c.id !== del.dataset.ecDelCd);
      save();
      renderExtraCard("countdownCard");
      return;
    }
    // ---- 打开内联表单 ----
    const add = e.target.closest("[data-ec-add]");
    if (add) {
      e.stopPropagation();
      if (add.dataset.ecAdd === "countdown") cdFormOpen = true;
      else habitFormOpen = true;
      renderExtraCard(add.dataset.ecAdd === "countdown" ? "countdownCard" : "habitCard");
      // 打开后聚焦名称输入
      const el = document.querySelector(`#widget-grid [data-card="${add.dataset.ecAdd === "countdown" ? "countdownCard" : "habitCard"}"]`);
      el?.querySelector("[data-ec-in]")?.focus();
      return;
    }
    // ---- 取消表单 ----
    const cancel = e.target.closest("[data-ec-cancel]");
    if (cancel) {
      e.stopPropagation();
      if (cancel.dataset.ecCancel === "countdown") cdFormOpen = false;
      else habitFormOpen = false;
      renderExtraCard(cancel.dataset.ecCancel === "countdown" ? "countdownCard" : "habitCard");
      return;
    }
    // ---- 保存表单 ----
    const ok = e.target.closest("[data-ec-save]");
    if (ok) {
      e.stopPropagation();
      const kind = ok.dataset.ecSave;
      const card = ok.closest(".widget");
      if (kind === "countdown") {
        const title = card?.querySelector('[data-ec-in="cd-name"]')?.value?.trim();
        const date = card?.querySelector('[data-ec-in="cd-date"]')?.value || "";
        if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
        state.countdowns = state.countdowns || [];
        state.countdowns.push({ id: uid("cd"), title, date });
        cdFormOpen = false;
        save();
        renderExtraCard("countdownCard");
      } else if (kind === "habit") {
        const name = card?.querySelector('[data-ec-in="habit-name"]')?.value?.trim();
        if (!name) return;
        state.habits = state.habits || [];
        state.habits.push({ id: uid("hb"), name, dates: [] });
        habitFormOpen = false;
        save();
        renderExtraCard("habitCard");
      }
      return;
    }
  }, true);

  // 回车提交内联表单
  grid.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const inp = e.target.closest("[data-ec-in]");
    if (!inp) return;
    e.preventDefault();
    e.stopPropagation();
    const kind = inp.dataset.ecIn === "cd-name" || inp.dataset.ecIn === "cd-date" ? "countdown" : "habit";
    inp.closest(".widget")?.querySelector(`[data-ec-save="${kind}"]`)?.click();
  });

  // 下班时间修改
  grid.addEventListener("change", (e) => {
    const t = e.target.closest("[data-ec-offwork]");
    if (!t) return;
    if (!/^\d{2}:\d{2}$/.test(t.value)) return;
    state.offWork = state.offWork || {};
    state.offWork.time = t.value;
    save();
    renderExtraCard("offWorkCard");
  });

  // 习惯删除：卡片宽度不够再塞一个 × 按钮，用右键删（名称上有 title 提示）
  grid.addEventListener("contextmenu", (e) => {
    const nm = e.target.closest("[data-ec-habit-name]");
    if (!nm) return;
    e.preventDefault();
    e.stopPropagation();
    const id = nm.dataset.ecHabitName;
    const h = (state.habits || []).find((x) => x.id === id);
    if (!h) return;
    if (!window.confirm(`删除习惯「${h.name}」？打卡记录会一并清除。`)) return;
    state.habits = (state.habits || []).filter((x) => x.id !== id);
    save();
    renderExtraCard("habitCard");
  });
}
