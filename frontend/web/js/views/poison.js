// 心灵毒鸡汤 / 段子 / 打工人语录 / 十万个为什么（同一张 span-2 卡，卡头四个小标签切换）
//
// 语料：毒鸡汤 / 段子内置（离线可用、刷新保证换一条）。
// 在线：打工人语录走天聚 dgryl、十万个为什么走天聚 tenwhy —— 都是已申请的免费接口
//       （普通会员每接口 100 次/天，页面显示今日已用次数）。
// ⛔ 其余接口（dujitang / one / zaoan 等）实测 160「尚未申请」，不接进来假装能用。
import { esc } from "../utils.js";
import { ICON_REFRESH } from "../icons.js";
import { invoke } from "../bus.js";
import { state } from "../state.js";

const POISON = [
  "条条大路通罗马，但有些人就生在罗马。",
  "你不努力一下，都不知道绝望长什么样。",
  "有时候你不逼自己一把，还真不知道自己不行。",
  "世上无难事，只要肯放弃。",
  "God is fair：他给了你丑的外表，还会给你穷的心，免得你自负。",
  "失败并不可怕，可怕的是你还相信这句话。",
  "你比别人多努力一点，就比别人多点失败经验。",
  "只要是石头，到哪里都不会发光的。",
  "万事开头难，中间难，结尾也难。",
  "别人都有背景，而我只有背影。",
  "假如生活欺骗了你，别着急，它明天还会继续欺骗你。",
  "不要期待明天，明天不过是今天的复读机。",
  "都说钱是万恶之源，但钱还挺冤的 —— 是你根本没有。",
  "减什么肥，你的丑和胖又没关系。",
  "生活不止眼前的苟且，还有远方的苟且。",
  "我们再把眼光放长远一点：你会发现看不清。",
  "梦想还是要有的，万一见鬼了呢。",
  "你的问题在于：读书不多，而想得太多；钱不多，而花得更多。",
  "世界上最遥远的距离不是生与死，而是我在加班，你在放假。",
  "你若安好，便是晴天；你若不好，那就是我的晴天。",
  "当你的才华还撑不起野心时，那就先躺平，反正撑不起。",
  "长大后我明白了，童话里不是骗人的 —— 骗人的是大人。",
  "有人含着金汤匙出生，而我含着口气 —— 差点咽下去那种。",
  "比你优秀的人还在努力，你努力还有什么用？",
  "运气也是实力的一部分，所以那部分我没有。",
  "所谓成长，就是把哭声调成静音，再把工资调成震动。",
  "今天的不开心就到此为止吧，明天照常不开心。",
  "咸鱼翻身之后，还是咸鱼。",
  "睡个好觉吧，梦里什么都有。",
  "每个人都有自己的时区 —— 只是你那条线永远在晚点。",
  "优秀的人像太阳，照到哪里哪里亮；你像月亮，初一十五不一样。",
  "身体和灵魂总要有一个在路上，但你的都堵在床上。",
  "别人的成功你复制不了，但别人的失败你可以原地全款拿下。",
  "内心强大的表现：被生活毒打后，还能主动把脸凑过去。",
  "坚持不一定成功，但放弃真的很舒服哦。",
  "你并不是一无所有 —— 你还有一身的脂肪和满脑子的幻想。",
  "知识就像内裤，看不见但很重要；你这个问题就是没穿。",
  "痛苦来临时不要总问『为什么偏偏是我』——因为快乐降临时你可没问过。",
];

const JOKES = [
  "同事说他家孩子三岁就会背《静夜思》，我说我家那位三岁就会背菜名，还能点菜。",
  "我妈让我早点睡，我说我在加班。她说那你把手机关了，加班不用看手机。",
  "减肥第一天：只吃了水果。减肥第二天：只吃了水果。减肥第七天：水果真好吃，再来三斤。",
  "老板说公司是大家庭，我信了。后来发现我在这个家里负责洗碗。",
  "去银行取钱，柜员问我：「您办什么业务？」我说取钱。她说：「取多少？」我说：「先取个号。」",
  "朋友问我为什么不找对象，我说我在等一个瞎了眼的。他说那你要努力活到那时候。",
  "健身房教练问我目标是什么，我说想瘦十斤。他说那你先把这十斤肉放下。",
  "儿子问我：「爸爸，为什么你每天都这么累？」我说因为你。他说：「那我不生了。」",
  "医生说我需要多运动，我决定每天多走两步——从沙发走到冰箱。",
  "相亲对象问我有什么爱好，我说攒钱。她说攒了多少？我说攒了攒钱的念头。",
  "同事说他戒烟了，改成电子烟。我说那不算戒。他说算，因为电子烟没火。",
  "我妈说：「你看人家孩子都考上公务员了。」我说：「那你去当人家妈吧。」",
  "物业通知停电四小时。我提前给手机充满电、备好水、点上蜡烛。结果电没停，我过了一个浪漫的晚上。",
  "老板在群里发「大家辛苦了」，全组都在回「不辛苦」。只有我回了「确实辛苦」，然后群里安静了。",
  "朋友说他最近在学时间管理。我问有效果吗，他说：「有，现在我知道时间是怎么浪费的了。」",
  "我问理发师：「剪短一点会不会显老？」他说：「不会，您这个跟长短没关系。」",
  "我爸说他年轻时一顿能吃三碗饭。我说现在呢？他说现在一顿吃三碗药。",
  "外卖备注「不要香菜」，商家回：「好的，已为您备注。」打开一看，满满一层香菜。",
  "同事请假说家里有事，第二天朋友圈九宫格在海边。我点赞了，他把我删了。",
  "儿子考试考了 60 分，我训他。他说：「爸，我这是及格，你股票及格过吗？」",
];

// 每个标签的缓存（天聚一次只回 1 条，点刷新才重新拉，避免切来切去浪费额度）
const onlineCache = { worker: null, why: null };
// 今日调用计数（内存态，重启清零即可 —— 只用于界面提示，不用于拦截）
const usage = { worker: 0, why: 0 };
let mode = "poison";
const cursor = { poison: -1, joke: -1 };

function listOf(m) { return m === "joke" ? JOKES : POISON; }
function pick(m) {
  const arr = listOf(m);
  let i = Math.floor(Math.random() * arr.length);
  if (i === cursor[m]) i = (i + 1) % arr.length;
  cursor[m] = i;
  return arr[i];
}

// 卡片缩到 1 格后标题栏放不下四个标签：窄卡把标签移到正文顶部，
// 正文只显示 2 条；宽卡维持原样（标题栏标签 + 4 条）。
let narrowCard = false;

export function renderPoisonCard(card) {
  if (!card) return;
  const body = card.querySelector("[data-body]");
  const extra = card.querySelector("[data-extra]");
  if (!body) return;
  narrowCard = card.classList.contains("span-1");

  const tabsHTML = `<span class="pg-tabs" role="tablist">
    <button class="pg-tab${mode === "poison" ? " is-on" : ""}" data-pg="poison" role="tab">毒鸡汤</button>
    <button class="pg-tab${mode === "joke" ? " is-on" : ""}" data-pg="joke" role="tab">段子</button>
    <button class="pg-tab${mode === "worker" ? " is-on" : ""}" data-pg="worker" role="tab" title="天聚数行 · 打工人语录">打工</button>
    <button class="pg-tab${mode === "why" ? " is-on" : ""}" data-pg="why" role="tab" title="天聚数行 · 十万个为什么">为什么</button>
  </span>`;
  if (extra) {
    extra.innerHTML = `${narrowCard ? "" : tabsHTML}
      <button class="cr-refresh" data-pg-refresh aria-label="换一条">${ICON_REFRESH}</button>`;
  }
  let target = body;
  if (narrowCard) {
    body.innerHTML = `<div class="pg-tabs pg-tabs--body" role="tablist">${tabsHTML}</div><div class="pg-body" data-pg-body></div>`;
    target = body.querySelector("[data-pg-body]");
    body.querySelectorAll("[data-pg]").forEach(bindTab);
  }
  if (extra) {
    extra.querySelectorAll("[data-pg]").forEach(bindTab);
    const rf = extra.querySelector("[data-pg-refresh]");
    rf?.addEventListener("click", (e) => {
      e.stopPropagation();
      rf.classList.add("is-busy");
      if (mode === "worker" || mode === "why") loadOnline(target, mode, true);
      else paintText(target, pick(mode), mode);
      setTimeout(() => rf.classList.remove("is-busy"), 320);
    });
  }
  render(target);

  function bindTab(b) {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      if (mode === b.dataset.pg) return;
      mode = b.dataset.pg;
      document.querySelectorAll("[data-pg]").forEach((x) => x.classList.toggle("is-on", x.dataset.pg === mode));
      render(target);
    });
  }
}

function render(body) {
  if (mode === "worker" || mode === "why") loadOnline(body, mode, false);
  else paintText(body, pick(mode), mode);
}

// 一次显示多条内置语料，把大卡片填实（YG：标签页空、卡片大）。
// 刷新时整体换一批（不是只换一条），保证肉眼可见变化。
function paintText(body, _text, m) {
  const arr = listOf(m);
  const n = narrowCard ? 2 : 4;
  let start = Math.floor(Math.random() * arr.length);
  const picked = [];
  for (let i = 0; i < n; i++) picked.push(arr[(start + i) % arr.length]);
  cursor[m] = start;
  const meta = m === "joke" ? "段子 · 图一乐" : "心灵毒鸡汤 · 有道理，但没道德";
  body.innerHTML = `<div class="poison-card" data-mode="${m}">
    <div class="pc-list">${picked.map((t, i) => `
      <div class="pc-item"><span class="pc-num">${i + 1}</span><span class="pc-quote">${esc(t)}</span></div>`).join("")}</div>
    <div class="pc-foot"><span>${esc(meta)}</span><span class="pc-count">内置语料 · 离线可用</span></div>
  </div>`;
}

// -------------------- 天聚数行：打工人语录 / 十万个为什么 --------------------
const API = {
  worker: { path: "dgryl", label: "打工人语录", fields: ["content"] },
  why: { path: "tenwhy", label: "十万个为什么", fields: ["title", "content"] },
};

async function loadOnline(body, m, force) {
  const key = String(state.settings?.tianapiKey || "").trim();
  if (!key) {
    body.innerHTML = `<div class="why-card why-nokey">
      <p class="why-q">还没填天聚数行 Key</p>
      <p class="why-a">去「设置 → 接口密钥」里填入 tianapi 的 key，就能看「${API[m].label}」。</p>
    </div>`;
    return;
  }
  if (onlineCache[m] && !force) { paintOnline(body, m, onlineCache[m]); return; }
  body.innerHTML = `<div class="why-card"><p class="why-q">正在获取「${API[m].label}」…</p></div>`;
  try {
    const raw = await invoke("http_get", {
      url: `https://apis.tianapi.com/${API[m].path}/index?key=${encodeURIComponent(key)}`,
      headers: { Accept: "application/json" },
    });
    const j = JSON.parse(String(raw).replace(/^\uFEFF/, ""));
    if (j?.code !== 200) {
      const msg = j?.code === 150 ? "今日 100 次免费额度已用完" :
                  j?.code === 160 ? "该接口尚未在 tianapi 控制台申请" :
                  j?.code === 230 ? "API Key 无效" : (j?.msg || "接口返回异常");
      throw new Error(msg);
    }
    let data;
    if (m === "why") {
      const item = j?.result?.list?.[0] || {};
      data = { title: String(item.title || ""), content: String(item.content || "") };
    } else {
      data = { title: "", content: String(j?.result?.content || "") };
    }
    if (!data.content) throw new Error("接口返回内容为空");
    onlineCache[m] = data;
    usage[m]++;
    paintOnline(body, m, data);
  } catch (e) {
    body.innerHTML = `<div class="why-card why-err">
      <p class="why-q">取不到内容</p>
      <p class="why-a">${esc(String(e && e.message || e))}</p>
      <p class="pc-count">${API[m].label} · 普通会员 100 次/天（本次会话已用 ${usage[m]} 次）</p>
    </div>`;
  }
}

function paintOnline(body, m, d) {
  if (m === "why") {
    // 十万个为什么每次只回 1 条且内容偏长，单独占满卡片即可；不硬塞多条冒充接口返回。
    body.innerHTML = `<div class="why-card">
      <p class="why-q">${esc(d.title)}</p>
      <p class="why-a">${esc(d.content)}</p>
      <p class="pc-count">天聚数行 · 十万个为什么 · 本次会话已用 ${usage.why} 次</p>
    </div>`;
  } else {
    // 打工人语录每次回 1 条，配 2 条内置职场段子填满卡片，明确标注来源，不冒充接口数据。
    const extras = [
      "老板说公司是大家庭，我信了。后来发现我在这个家里负责洗碗。",
      "同事说他戒烟了，改成电子烟。我说那不算戒。他说算，因为电子烟没火。",
    ];
    body.innerHTML = `<div class="poison-card">
      <div class="pc-list">
        <div class="pc-item pc-item--live"><span class="pc-num">★</span><span class="pc-quote">${esc(d.content)}</span></div>
        ${extras.map((t, i) => `<div class="pc-item"><span class="pc-num">${i + 2}</span><span class="pc-quote">${esc(t)}</span></div>`).join("")}
      </div>
      <div class="pc-foot"><span>打工人语录 · ★为天聚数行实时</span><span class="pc-count">已用 ${usage.worker} 次 / 100</span></div>
    </div>`;
  }
}
