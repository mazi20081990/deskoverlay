// 表头补充胶囊（2026-11-29 YG「表头太空荡，全部补齐」）
// 胶囊清单（第四版，2026-11-30 YG「这两个功能重复了」）：
//   世界时钟 / 喝水
//
// ⛔ 已删除「待办」胶囊（2026-11-30）：
//    首页左栏第一张就是「待办事项」卡（0/0 完成 + 加号 + 展开按钮），
//    顶栏再来一个「待办 暂无」是同一份数据的第二个入口 ——
//    用户截图指出的重复，删顶栏留卡片（卡片信息更全、能直接加条）。
//
// ⛔ 合并前删掉的重复胶囊：
//    · 「久坐 45 分」—— 时间块右侧的提醒区本来就有「久坐提醒 45m」（reminders.js），
//      标签和数字一模一样，等于同一件事摆两遍；
//    · 「搜索 知识库」—— 底部任务栏已有知识库入口，顶部再放一个是重复入口。
//
// ⛔ 已删除「专注 0/8 轮」胶囊：
//    顶栏本来就有番茄钟胶囊（mc-pomo，倒计时 + 开始/暂停 + 大浮层），
//    再加一个只显示轮数的胶囊 = 同一件事两个入口；而且它点击也跳 dashboard。
//
// 世界时钟：点击**弹出城市列表让你选**，不是点一下直接跳到下一个城市
//   （用户原话「世界时间应该有选择，而不是点击就变」）。选中结果存
//   state.settings.worldCity，重启后保持。
import { state, saveState } from "./state.js";
import { ICON_WATER, ICON_GLOBE } from "./icons.js";

let inited = false;
let worldTimer = 0;
let worldPop = null;

// 城市表：覆盖常见时区，按东→西排，选起来有方向感
const WORLD_ZONES = [
  { name: "北京", tz: "Asia/Shanghai" },
  { name: "东京", tz: "Asia/Tokyo" },
  { name: "首尔", tz: "Asia/Seoul" },
  { name: "新加坡", tz: "Asia/Singapore" },
  { name: "悉尼", tz: "Australia/Sydney" },
  { name: "迪拜", tz: "Asia/Dubai" },
  { name: "莫斯科", tz: "Europe/Moscow" },
  { name: "伦敦", tz: "Europe/London" },
  { name: "巴黎", tz: "Europe/Paris" },
  { name: "纽约", tz: "America/New_York" },
  { name: "洛杉矶", tz: "America/Los_Angeles" },
  { name: "圣保罗", tz: "America/Sao_Paulo" },
];

function cap(id, label, extra) {
  const el = document.createElement("div");
  el.id = id;
  el.className = "mc-extra";
  el.setAttribute("role", "button");
  el.tabIndex = 0;
  el.innerHTML = `<span class="mce-ico">${extra || ""}</span><span class="mce-meta"><span class="mce-label">${label}</span><span class="mce-val" data-val>—</span></span>`;
  return el;
}

// 当前选中的城市（存 name，找不到回落北京）
function worldCity() {
  const name = state.settings?.worldCity;
  return WORLD_ZONES.find((z) => z.name === name) || WORLD_ZONES[0];
}
function zoneTime(z) {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit", minute: "2-digit", hour12: false, timeZone: z.tz,
    }).format(new Date());
  } catch (_) {
    return "--:--";
  }
}
function worldText() {
  const z = worldCity();
  return `${z.name} ${zoneTime(z)}`;
}

// 喝水：今日杯数（用 water 的日期字段做跨天归零；没有就按 enabled 状态显示）
function waterText() {
  const w = state.water || {};
  return w.cups ? `${w.cups} 杯` : (w.enabled ? "已开启" : "点我打卡");
}

// 统一刷新所有胶囊数值（每秒调用，只写变化项）
function refresh() {
  const set = (id, text) => {
    const el = document.getElementById(id);
    if (!el) return;
    const v = el.querySelector("[data-val]");
    if (v && v.textContent !== text) v.textContent = text;
  };
  set("mc-world", worldText());
  set("mc-water", waterText());
}

// ---------- 世界时钟城市选择 ----------
function closeWorldPop() {
  worldPop?.remove();
  worldPop = null;
  document.getElementById("mc-world")?.classList.remove("is-open");
}

function openWorldPop(anchor) {
  if (worldPop) { closeWorldPop(); return; }
  const cur = worldCity();
  worldPop = document.createElement("div");
  worldPop.className = "mc-world-pop";
  worldPop.innerHTML = `
    <div class="mwp-head">
      <span>选择城市</span>
      <span class="mwp-hint">选一次就记住</span>
    </div>
    <div class="mwp-list">
      ${WORLD_ZONES.map((z) => `<button class="mwp-item${z.name === cur.name ? " is-on" : ""}" data-city="${z.name}">
        <span class="mwp-name">${z.name}</span>
        <b class="mwp-time">${zoneTime(z)}</b>
      </button>`).join("")}
    </div>`;
  document.body.appendChild(worldPop);

  const r = anchor.getBoundingClientRect();
  const w = 190;
  worldPop.style.top = `${Math.round(r.bottom + 8)}px`;
  worldPop.style.left = `${Math.round(Math.max(8, Math.min(r.left, window.innerWidth - w - 8)))}px`;
  anchor.classList.add("is-open");

  worldPop.addEventListener("click", (e) => {
    e.stopPropagation();
    const b = e.target.closest("[data-city]");
    if (!b) return;
    state.settings = state.settings || {};
    state.settings.worldCity = b.dataset.city;
    saveState();
    closeWorldPop();
    refresh();
  });
  // 点菜单以外任何地方关闭（capture：先于胶囊自身的点击）
  setTimeout(() => {
    document.addEventListener("pointerdown", function onDown(e) {
      if (worldPop && !worldPop.contains(e.target) && !anchor.contains(e.target)) {
        closeWorldPop();
        document.removeEventListener("pointerdown", onDown, true);
      }
    }, true);
  }, 0);
}

/// 启动：插入胶囊并挂交互。放在 initPomodoro / initEyeCareCapsule 之后调用。
export function initTopbarExtras() {
  if (inited) return;
  const clock = document.getElementById("main-clock");
  const reminders = document.getElementById("mc-reminders");
  if (!clock || !reminders) return;
  inited = true;

  // 顺序：世界时钟 · 喝水，插在「提醒设置」之前
  const nodes = [
    cap("mc-world", "世界时钟", ICON_GLOBE),
    cap("mc-water", "今日饮水", ICON_WATER),
  ];
  nodes.forEach((n) => clock.insertBefore(n, reminders));

  // 交互
  const click = (id, fn) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("click", (e) => { e.stopPropagation(); fn(); refresh(); });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); fn(); refresh(); }
    });
  };

  // 世界时钟：弹城市列表，由用户选（不再点击循环切换）
  click("mc-world", () => {
    const el = document.getElementById("mc-world");
    if (el) openWorldPop(el);
  });
  // 喝水：今日杯数 +1（写 state 并落盘）
  click("mc-water", () => {
    if (!state.water || typeof state.water !== "object") state.water = {};
    const today = new Date().toDateString();
    if (state.water.cupDate !== today) { state.water.cupDate = today; state.water.cups = 0; }
    state.water.cups = (state.water.cups || 0) + 1;
    saveState();
  });

  refresh();
  worldTimer = setInterval(refresh, 1000);
}
