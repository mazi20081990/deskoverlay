// 电台：广播 / 播客 / 广播剧 —— **音乐播放卡里的第二个标签**（2026-11-26 YG 要求合并成一个组件）。
//   卡头「播放器 / 电台」切换；电台模式下正文顶部再切 广播 / 播客 / 广播剧 / 收藏。
//
// 数据来源（2026-11-29 更新）：
//   1) 广播「直播」：radio-browser.info 社区电台库（免 key、HTTPS、MP3 直链）
//      + 内置实测可用的中国电台 + 用户自定义流（state.radioStreams）
//   2) 广播「点播」：Apple iTunes Search API（media=podcast&entity=podcastEpisode）—— 电台新闻节目回放
//   3) 播客 / 广播剧：同上 iTunes 搜索 + **用户 RSS 订阅**（state.radioSubs）
//      → 订阅入口是 YG 2026-11-29 要求：iTunes 只搜公开目录，自有/小众播客要靠 RSS。
//
// ⛔ 中国传统电台的 m3u8 直播流浏览器原生 <audio> 播不了；只收 .mp3 直链。
import { invoke } from "../bus.js";
import { esc } from "../utils.js";
import { ICON_REFRESH, ICON_SEARCH, ICON_PLUS } from "../icons.js";
import { state, saveState } from "../state.js";

const TABS = [
  { id: "radio", label: "广播", term: "新闻" },
  { id: "pod", label: "播客", term: "播客" },
  { id: "drama", label: "广播剧", term: "广播剧" },
  { id: "fav", label: "收藏", term: "" },
];
// 默认显示窗口：广播新闻时效强，1 年；播客 2 年；广播剧是「剧」，老剧照样能听，给 5 年。
// ⛔ 2026-11-29 用户反馈「为什么广播剧只有这个？」——根因是这里原来统一卡 1 年，
//    iTunes 中文「广播剧」返回 26 条里只有 3 条是近一年的，其余全被过滤掉了。
const AGE_MS = {
  radio: 365 * 24 * 3600 * 1000,
  pod: 2 * 365 * 24 * 3600 * 1000,
  drama: 5 * 365 * 24 * 3600 * 1000,
};
// 每类用多个关键词并发搜，合并去重 —— 单个关键词覆盖不了中文播客/广播剧的长尾。
const TERM_BANK = {
  pod: ["播客", "中文播客", "播客 故事"],
  drama: ["广播剧", "广播剧 免费", "广播剧 完结", "广播剧 合集", "多人剧", "广播剧 爱情"],
};
const MAX_ITEMS = 40;
// 同一档节目最多占几行 —— 否则「最爱Angels」这种一次更新几十集的会把整屏刷满
const PER_SHOW = 1;

// 内置直播电台（2026-11-29 实测 GET 返回 audio/mpeg，浏览器可直接播）
const BUILTIN_LIVE = [
  { id: "live-cnr1", title: "CNR-1 中国之声", show: "中央广播电视总台", url: "https://lhttp.qtfm.cn/live/15318317/64k.mp3", live: true },
  { id: "live-intl", title: "国际新闻", show: "国际在线", url: "https://lhttp.qtfm.cn/live/20500172/64k.mp3", live: true },
  { id: "live-music", title: "怀集音乐之声", show: "怀集电台", url: "https://lhttp.qingting.fm/live/4804/64k.mp3", live: true },
  { id: "live-morning", title: "清晨音乐台", show: "清晨音乐台", url: "https://lhttp.qingting.fm/live/4915/64k.mp3", live: true },
];
const RADIO_BROWSER_API = "https://de1.api.radio-browser.info/json/stations/search"
  + "?countrycode=CN&hidebroken=true&limit=20&order=clickcount&reverse=true";

let tab = "radio";
let radioMode = "live"; // 广播档内部：live=实时直播 / vod=新闻点播
const cache = new Map(); // term -> { at, items }
const TTL = 10 * 60 * 1000;
let customTerm = ""; // 搜索框输入（仅对 pod/drama 生效）
let entryOpen = false; // 自定义流 / RSS 订阅录入区是否展开

// 全局唯一播放器：卡片重绘不会打断当前播放（重绘只换 DOM，不动 audio 元素）
let audioEl = null;
let playingId = null;
let current = null; // 正在播放的 item
let onAudioEnd = null;

function ensureAudio() {
  if (audioEl) return audioEl;
  audioEl = document.createElement("audio");
  audioEl.id = "radio-audio";
  audioEl.preload = "metadata";
  audioEl.addEventListener("ended", () => { playingId = null; onAudioEnd?.(); });
  audioEl.addEventListener("error", () => { playingId = null; onAudioEnd?.(); });
  audioEl.addEventListener("timeupdate", () => updateProgress());
  audioEl.addEventListener("loadedmetadata", () => updateProgress());
  document.body.appendChild(audioEl);
  return audioEl;
}

function favorites() {
  if (!Array.isArray(state.radioFavorites)) state.radioFavorites = [];
  return state.radioFavorites;
}
function isFav(id) { return favorites().some((x) => x.id === id); }
function toggleFav(item) {
  const list = favorites();
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) list.splice(i, 1);
  else list.unshift({ ...item, favAt: Date.now() });
  saveState();
  return i < 0;
}

function streams() {
  if (!Array.isArray(state.radioStreams)) state.radioStreams = [];
  return state.radioStreams;
}
function subs() {
  if (!Array.isArray(state.radioSubs)) state.radioSubs = [];
  return state.radioSubs;
}

/// 发布时间 → 短标签："3 天前" / "2 个月前"；直播流返回"直播中"
function dateLabel(iso, live) {
  if (live) return "● 直播中";
  const ms = Date.parse(iso || "");
  if (!isFinite(ms)) return "";
  const d = new Date(ms);
  const diff = Date.now() - ms;
  if (diff < 0) return `${d.getMonth() + 1}月${d.getDate()}日`;
  if (diff < 3600_000) return "刚刚";
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}小时前`;
  if (diff < 30 * 86400_000) return `${Math.floor(diff / 86400_000)}天前`;
  if (diff < 365 * 86400_000) return `${Math.floor(diff / (30 * 86400_000))}个月前`;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function fmtDur(ms) {
  const s = Math.round((Number(ms) || 0) / 1000);
  if (!s) return "";
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// ---------- 实时直播 ----------
async function liveStations() {
  const list = BUILTIN_LIVE.slice();
  for (const s of streams()) {
    if (s.url) list.push({ id: s.id || `custom-${s.url}`, title: s.name || "自定义电台", show: "我的电台", url: s.url, live: true, custom: true });
  }
  try {
    const raw = await invoke("http_get", { url: RADIO_BROWSER_API, headers: { Accept: "application/json" } });
    const arr = JSON.parse(String(raw).replace(/^\uFEFF/, ""));
    for (const x of (Array.isArray(arr) ? arr : [])) {
      const url = String(x.url_resolved || x.url || "");
      // 只收 mp3 直链（m3u8 浏览器原生播不了）
      if (!/\.mp3($|\?)/i.test(url)) continue;
      list.push({ id: `rb-${x.stationuuid || url}`, title: String(x.name || "电台"), show: "网络电台 · " + (x.country || "CN"), url, live: true, art: x.favicon || "" });
    }
  } catch (_) { /* 社区接口挂了用内置 + 自定义 */ }
  // 按 URL 去重
  const seen = new Set();
  return list.filter((x) => { if (seen.has(x.url)) return false; seen.add(x.url); return true; });
}

// ---------- iTunes 点播搜索 ----------
// 单个关键词搜索（不做缓存，缓存交给外层的组合键）
async function searchOne(term, kind) {
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}`
    + "&media=podcast&entity=podcastEpisode&limit=50&country=CN";
  const raw = await invoke("http_get", { url, headers: { Accept: "application/json" } });
  const j = JSON.parse(String(raw).replace(/^\uFEFF/, ""));
  const now = Date.now();
  const age = AGE_MS[kind] || AGE_MS.radio;
  return (j.results || [])
    .filter((r) => r.previewUrl || r.episodeUrl)
    .filter((r) => {
      const t = Date.parse(r.releaseDate || "");
      return !isFinite(t) || (now - t) <= age;
    })
    .map((r) => ({
      id: String(r.trackId || r.collectionId || r.trackName),
      title: String(r.trackName || "（无标题）"),
      show: String(r.collectionName || r.artistName || ""),
      url: r.previewUrl || r.episodeUrl,
      art: r.artworkUrl60 || r.artworkUrl100 || "",
      date: r.releaseDate || "",
      durMs: Number(r.trackTimeMillis) || 0,
      kind,
    }));
}

// 同一节目限流（广播剧/播客列表里，一档节目最多 PER_SHOW 行）
function limitPerShow(items) {
  const seen = new Map();
  return items.filter((it) => {
    const key = it.show || it.title;
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    return n <= PER_SHOW;
  });
}

// 组合搜索：多关键词并发 → 按 URL 去重 → 按发布时间倒序 → 节目限流
async function searchSet(kind) {
  const terms = TERM_BANK[kind];
  if (!terms) return search(itemsForTab());
  const key = `set:${kind}:${terms.join("|")}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.items;
  const settled = await Promise.allSettled(terms.map((t) => searchOne(t, kind)));
  const seen = new Set();
  const merged = settled
    .flatMap((r) => (r.status === "fulfilled" ? r.value : []))
    .filter((it) => { if (seen.has(it.url)) return false; seen.add(it.url); return true; })
    .sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
  const items = limitPerShow(merged).slice(0, MAX_ITEMS);
  cache.set(key, { at: Date.now(), items });
  return items;
}

// 用户主动搜索：只搜这个词，不合并关键词库（他要知道自己搜的是什么）
async function search(term) {
  const key = `one:${tab}:${term}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.items;
  const items = (await searchOne(term, tab))
    .sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0))
    .slice(0, MAX_ITEMS);
  cache.set(key, { at: Date.now(), items });
  return items;
}

// ---------- RSS 订阅（播客 / 广播剧） ----------
async function fetchSub(sub, kind) {
  const raw = await invoke("http_get", { url: sub.url, headers: { Accept: "application/rss+xml, application/xml, text/xml" } });
  const text = String(raw).replace(/^\uFEFF/, "").trim();
  const doc = new DOMParser().parseFromString(text, "text/xml");
  if (doc.querySelector("parsererror")) throw new Error("RSS 格式错误");
  const nodes = [...doc.getElementsByTagName("item")].slice(0, 15);
  return nodes.map((n, i) => {
    const get = (tag) => n.getElementsByTagName(tag)[0]?.textContent?.trim() || "";
    const enc = n.getElementsByTagName("enclosure")[0];
    const url = enc?.getAttribute("url") || "";
    const img = n.getElementsByTagName("itunes:image")[0]?.getAttribute("href")
      || n.getElementsByTagName("image")[0]?.textContent?.trim() || "";
    let durMs = 0;
    const ds = get("itunes:duration");
    if (/^\d+$/.test(ds)) durMs = Number(ds) * 1000;
    else if (ds.includes(":")) {
      const p = ds.split(":").map(Number);
      durMs = (p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]) * 1000;
    }
    return {
      id: `sub-${sub.id}-${get("guid") || i}`,
      title: get("title") || "（无标题）",
      show: sub.name || "我的订阅",
      url, art: img, date: get("pubDate"), durMs, kind, live: false,
    };
  }).filter((x) => x.url);
}

async function subItems(kind) {
  const list = subs().filter((s) => s.kind === kind && s.url);
  if (!list.length) return [];
  const results = await Promise.allSettled(list.map((s) => fetchSub(s, kind)));
  return results.flatMap((r) => (r.status === "fulfilled" ? r.value : []))
    .sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
}

/// 把电台挂进任意容器（音乐卡切到「电台」标签时调用）。
export function mountRadio(body) {
  if (!body) return;
  onAudioEnd = () => { paintList(body); paintPlayer(body); };
  const isRadio = tab === "radio";
  const isSub = tab === "pod" || tab === "drama";
  body.innerHTML = `
    <div class="rmr-tabs" role="tablist">
      ${TABS.map((t) => `<button class="pg-tab${tab === t.id ? " is-on" : ""}" data-rd="${t.id}" role="tab">${t.label}${t.id === "fav" ? ` <span class="rmr-fav-n">${favorites().length}</span>` : ""}</button>`).join("")}
      <button class="cr-refresh rmr-refresh" data-rd-refresh aria-label="换一批">${ICON_REFRESH}</button>
    </div>
    ${isRadio ? `<div class="rmr-subtabs" role="tablist">
      <button class="rmr-subtab${radioMode === "live" ? " is-on" : ""}" data-rdm="live">实时直播</button>
      <button class="rmr-subtab${radioMode === "vod" ? " is-on" : ""}" data-rdm="vod">新闻点播</button>
    </div>` : ""}
    <div class="rmr-search" data-rd-search-wrap ${isSub || (isRadio && radioMode === "vod") ? "" : "hidden"}>
      <span class="rmr-search-ico">${ICON_SEARCH}</span>
      <input class="rmr-search-input" data-rd-search placeholder="搜索${TABS.find((t) => t.id === tab)?.label || ""}，回车搜索" value="${esc(customTerm)}" />
      ${customTerm ? `<button class="rmr-search-clear" data-rd-clear aria-label="清空">×</button>` : ""}
    </div>
    ${(isSub || isRadio) ? `<div class="rmr-entry-bar">
      <button class="rmr-entry-btn${entryOpen ? " is-on" : ""}" data-rd-entry>${ICON_PLUS}<span>${isRadio ? "添加电台" : "订阅 " + (tab === "pod" ? "播客" : "广播剧")}</span></button>
      <span class="rmr-entry-hint">${isRadio ? "自定义直播流地址" : "粘贴 RSS 地址"}</span>
    </div>
    <div class="rmr-entry" data-rd-entry-form ${entryOpen ? "" : "hidden"}></div>` : ""}
    <div class="rmr-list" data-rd-list></div>
    <div class="rmr-player" data-rd-player hidden></div>`;

  body.querySelectorAll("[data-rd]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      tab = b.dataset.rd;
      customTerm = ""; entryOpen = false;
      mountRadio(body); // 结构变化（子标签/录入区）直接重挂
    });
  });
  body.querySelectorAll("[data-rdm]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      radioMode = b.dataset.rdm;
      customTerm = ""; entryOpen = false;
      mountRadio(body);
    });
  });
  body.querySelector("[data-rd-refresh]")?.addEventListener("click", (e) => {
    e.stopPropagation();
    cache.clear(); // 关键词组合也一起失效，否则「换一批」换不出新东西
    loadList(body);
  });
  const inp = body.querySelector("[data-rd-search]");
  inp?.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") { customTerm = inp.value.trim(); loadList(body); }
  });
  body.querySelector("[data-rd-clear]")?.addEventListener("click", (e) => {
    e.stopPropagation();
    customTerm = "";
    if (inp) inp.value = "";
    loadList(body);
  });
  body.querySelector("[data-rd-entry]")?.addEventListener("click", (e) => {
    e.stopPropagation();
    entryOpen = !entryOpen;
    const form = body.querySelector("[data-rd-entry-form]");
    if (form) { form.hidden = !entryOpen; if (entryOpen) paintEntryForm(body, form); }
    body.querySelector("[data-rd-entry]")?.classList.toggle("is-on", entryOpen);
  });
  loadList(body);
  paintPlayer(body);
}

function paintEntryForm(body, form) {
  const isRadio = tab === "radio";
  const items = isRadio ? streams() : subs().filter((s) => s.kind === tab);
  form.innerHTML = `
    ${items.map((s) => `<div class="rmr-entry-row">
      <span class="rmr-entry-name" title="${esc(s.url)}">${esc(s.name || "未命名")}</span>
      <button class="rmr-entry-del" data-entry-del="${esc(s.id)}" aria-label="删除">×</button>
    </div>`).join("")}
    <div class="rmr-entry-inputs">
      <input class="rmr-entry-name-in" data-entry-name placeholder="${isRadio ? "电台名称" : "订阅名称"}" />
      <input class="rmr-entry-url-in" data-entry-url placeholder="${isRadio ? "https://.../live.mp3" : "https://.../feed.xml"}" />
      <button class="rmr-entry-save" data-entry-save>添加</button>
    </div>
    ${isRadio ? "" : `<p class="rmr-entry-tip">来源：iTunes 公开目录 + 你的 RSS 订阅。小众/自有播客请用 RSS。</p>`}`;
  form.querySelectorAll("[data-entry-del]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const arr = isRadio ? streams() : subs();
      const i = arr.findIndex((x) => x.id === b.dataset.entryDel);
      if (i >= 0) { arr.splice(i, 1); saveState(); }
      paintEntryForm(body, form);
      loadList(body);
    });
  });
  form.querySelector("[data-entry-save]")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const name = form.querySelector("[data-entry-name-in]")?.value.trim();
    const url = form.querySelector("[data-entry-url-in]")?.value.trim();
    if (!url || !/^https?:\/\//i.test(url)) { form.querySelector("[data-entry-url-in]")?.focus(); return; }
    const arr = isRadio ? streams() : subs();
    arr.unshift({ id: `${isRadio ? "cs" : "sub"}-${Date.now()}`, name: name || (isRadio ? "我的电台" : "我的订阅"), url, kind: tab });
    saveState();
    paintEntryForm(body, form);
    loadList(body);
  });
}

function itemsForTab() {
  if (tab === "fav") return favorites().slice();
  if (tab === "radio") return radioMode === "live" ? "__live__" : (customTerm || "新闻");
  return customTerm || (TABS.find((t) => t.id === tab)?.term || "");
}

// 每次 loadList 递增；异步回来时若已被更新的请求取代，直接丢弃结果。
// ⛔ 不加这个会出现「切到广播剧，列表却还是广播电台」：广播的 liveStations 要打网络，
//    比广播剧的 iTunes 请求慢，晚回来的旧结果把 body.__items 覆盖了。
let loadSeq = 0;

async function loadList(body) {
  const my = ++loadSeq;
  const myTab = tab;
  const myTerm = customTerm;
  const myMode = radioMode;
  const stale = () => my !== loadSeq || myTab !== tab || myTerm !== customTerm || myMode !== radioMode;

  const list = body.querySelector("[data-rd-list]");
  if (!list) return;
  if (tab === "fav") {
    body.__items = favorites().slice();
    body.__offline = false;
    paintList(body);
    return;
  }
  const label = customTerm || (tab === "radio" ? (radioMode === "live" ? "实时电台" : "新闻点播") : TABS.find((t) => t.id === tab)?.label || "节目");
  list.innerHTML = `<div class="radio-empty">正在加载「${esc(label)}」…</div>`;
  let items = [], offline = false;
  try {
    if (tab === "radio" && radioMode === "live") {
      items = await liveStations();
    } else if (tab === "pod" || tab === "drama") {
      const [itunes, rss] = await Promise.allSettled([
        customTerm ? search(customTerm) : searchSet(tab),
        subItems(tab),
      ]);
      const a = itunes.status === "fulfilled" ? itunes.value : [];
      const b = rss.status === "fulfilled" ? rss.value : [];
      // 订阅优先，iTunes 在后，按 URL 去重
      const seen = new Set();
      items = [...b, ...a].filter((x) => { if (seen.has(x.url)) return false; seen.add(x.url); return true; });
      if (!items.length) offline = true;
    } else {
      items = await search(itemsForTab());
      if (!items.length) offline = true;
    }
  } catch (_) { offline = true; }
  if (stale()) return; // 用户已经切走了，别拿旧数据覆盖新列表
  body.__items = items;
  body.__offline = offline;
  paintList(body);
}

function paintList(body) {
  const list = body.querySelector("[data-rd-list]");
  const items = body.__items || [];
  const offline = body.__offline;
  if (!list) return;
  const favTab = body.querySelector('[data-rd="fav"] .rmr-fav-n');
  if (favTab) favTab.textContent = favorites().length;

  if (!items.length) {
    list.innerHTML = `<div class="radio-empty">${
      tab === "fav" ? "还没有收藏节目，在播客/广播剧里点 ☆ 收藏"
      : offline ? "加载失败（网络不可达），点右上角 ↻ 重试"
      : customTerm ? `没有搜到「${esc(customTerm)}」相关节目` : "没有找到节目"
    }</div>`;
    return;
  }
  const a = ensureAudio();
  list.innerHTML = items.map((it) => `
    <div class="radio-row${playingId === it.id ? " is-playing" : ""}" data-radio-id="${esc(it.id)}" data-url="${esc(it.url)}" data-live="${it.live ? "1" : "0"}">
      <span class="radio-play">${playingId === it.id ? "❚❚" : "▶"}</span>
      ${it.art ? `<img class="radio-art" src="${esc(it.art)}" alt="" loading="lazy" />` : ""}
      <span class="radio-text">
        <span class="radio-title" title="${esc(it.title)}">${esc(it.title)}</span>
        <span class="radio-show" title="${esc(it.show)}">${esc(it.show)}${it.date || it.live ? ` · <span class="radio-date">${esc(dateLabel(it.date, it.live))}</span>` : ""}${it.durMs ? ` · ${fmtDur(it.durMs)}` : ""}</span>
      </span>
      ${it.custom ? `<button class="radio-edit" data-radio-edit="${esc(it.id)}" title="编辑电台">✎</button>` : ""}
      <button class="radio-fav${isFav(it.id) ? " on" : ""}" data-radio-fav="${esc(it.id)}" title="${isFav(it.id) ? "取消收藏" : "收藏"}" aria-label="收藏">${isFav(it.id) ? "★" : "☆"}</button>
    </div>`).join("");

  list.querySelectorAll(".radio-row").forEach((row) => {
    row.addEventListener("click", (e) => {
      e.stopPropagation();
      if (e.target.closest("[data-radio-fav]") || e.target.closest("[data-radio-edit]")) return;
      const id = row.dataset.radioId;
      if (playingId === id) {
        a.pause(); playingId = null; paintList(body); paintPlayer(body); return;
      }
      const item = items.find((x) => x.id === id);
      if (!item) return;
      current = item;
      a.src = row.dataset.url;
      a.play().then(() => {
        playingId = id; paintList(body); paintPlayer(body);
      }).catch(() => { playingId = null; paintList(body); paintPlayer(body); });
    });
  });
  list.querySelectorAll("[data-radio-fav]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.radioFav;
      const item = items.find((x) => x.id === id) || favorites().find((x) => x.id === id);
      if (!item) return;
      const added = toggleFav(item);
      if (tab === "fav" && !added) { body.__items = favorites().slice(); }
      paintList(body);
    });
  });
  list.querySelectorAll("[data-radio-edit]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      entryOpen = true;
      const form = body.querySelector("[data-rd-entry-form]");
      if (form) { form.hidden = false; paintEntryForm(body, form); }
      body.querySelector("[data-rd-entry]")?.classList.add("is-on");
    });
  });
}

// ---------- 播放界面 ----------
function paintPlayer(body) {
  const el = body.querySelector("[data-rd-player]");
  if (!el) return;
  if (!current) { el.hidden = true; el.innerHTML = ""; return; }
  el.hidden = false;
  const live = !!current.live;
  el.innerHTML = `
    <div class="rdp-art">${current.art ? `<img src="${esc(current.art)}" alt="" />` : "♪"}</div>
    <div class="rdp-main">
      <div class="rdp-title">${esc(current.title)}${live ? ' <span class="rdp-live">LIVE</span>' : ""}</div>
      <div class="rdp-show">${esc(current.show)}</div>
      <div class="rdp-bar"><span data-rd-cur>0:00</span><div class="rdp-track"><div class="rdp-fill" data-rd-fill></div></div><span data-rd-dur>${live ? "直播" : (fmtDur(current.durMs) || "--:--")}</span></div>
    </div>
    <div class="rdp-ctrl">
      <button class="rdp-btn" data-rd-toggle aria-label="播放/暂停">${playingId && audioEl && !audioEl.paused ? "❚❚" : "▶"}</button>
      <button class="rdp-btn rdp-btn--close" data-rd-stop aria-label="关闭播放界面">×</button>
    </div>`;
  el.querySelector("[data-rd-toggle]")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const a = ensureAudio();
    if (a.paused) a.play().catch(() => {}); else a.pause();
    paintList(body); paintPlayer(body);
  });
  el.querySelector("[data-rd-stop]")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const a = ensureAudio();
    a.pause(); a.removeAttribute("src"); a.load();
    playingId = null; current = null;
    paintList(body); paintPlayer(body);
  });
  updateProgress();
}

function updateProgress() {
  const a = audioEl;
  const el = document.querySelector("[data-rd-player]");
  if (!a || !el || el.hidden) return;
  const cur = el.querySelector("[data-rd-cur]");
  const dur = el.querySelector("[data-rd-dur]");
  const fill = el.querySelector("[data-rd-fill]");
  if (cur) cur.textContent = liveNow() ? "直播" : fmtDur(a.currentTime * 1000);
  if (dur && !liveNow() && isFinite(a.duration)) dur.textContent = fmtDur(a.duration * 1000);
  if (fill) fill.style.width = (!liveNow() && isFinite(a.duration) && a.duration > 0) ? `${(a.currentTime / a.duration * 100)}%` : "100%";
  const tgl = el.querySelector("[data-rd-toggle]");
  if (tgl) tgl.textContent = a.paused ? "▶" : "❚❚";
}
function liveNow() { return !!(current && current.live); }
