// 每日诗词：首页 span-2 卡，显示**整首**诗（原文分行）+ 题目/朝代/作者，右上角刷新换一首。
//
// 数据源（按顺序接力，全挂才用兜底）：
//   1. 诗泉 poetry.palemoky.com/api/poems/random —— 免 key，返回整首（data.content 为句子数组）
//      ⚠ 这是 2026-11-26 实测**唯一稳定可用**的免 key 整首接口
//   2. 今日诗词 v1.jinrishici.com —— 只返回「一句」，作为备用（缺整首时降级显示一句）
//      ⚠ 本机 https 握手失败（curl exit 35）、http 有时被劫持返回 HTML，故排在后面
//
// ⛔ 2026-11-26 换源记录（YG 要求「显示整首诗」）：
//    - CSDN 那篇文章里的 apiopen.top（recommendPoetry / getTangPoetry）实测已经死了：
//      返回 200 但内容是 SPA 的 index.html，不是 JSON。不要再接回去。
//    - 天聚数行 tianapi 没有诗词接口，且要 key；诗词一律免 key。
import { invoke } from "../bus.js";
import { esc } from "../utils.js";
import { ICON_REFRESH } from "../icons.js";

const SOURCES = [
  { name: "诗泉", url: "https://poetry.palemoky.com/api/poems/random", pick: pickShiquan },
  { name: "今日诗词", url: "http://v1.jinrishici.com/all.json", pick: pickJinrishici },
  { name: "今日诗词(https)", url: "https://v1.jinrishici.com/all.json", pick: pickJinrishici },
];

// 诗泉：{ data: { title, content: ["句1","句2",...], dynasty:{name}, author:{name}, type:{name} } }
function pickShiquan(json) {
  const d = json && json.data;
  if (!d || !Array.isArray(d.content) || !d.content.length) throw new Error("诗泉返回异常");
  return {
    title: String(d.title || "无题"),
    dynasty: String((d.dynasty && d.dynasty.name) || ""),
    author: String((d.author && d.author.name) || "佚名"),
    lines: d.content.map((s) => String(s || "").trim()).filter(Boolean),
    whole: false,
  };
}

// 今日诗词：只有一句，origin 可能是字符串或对象
function pickJinrishici(json) {
  if (!json || !json.content) throw new Error("今日诗词返回异常");
  const o = json.origin;
  const title = typeof o === "string" ? o : (o && (o.title || o.name)) || "无题";
  const author = (typeof o === "object" && o && o.author) || json.author || "佚名";
  return {
    title: String(title || "无题"),
    dynasty: "",
    author: String(author || "佚名"),
    lines: [String(json.content)],
    whole: false,
  };
}

async function fetchPoem() {
  const errs = [];
  for (const src of SOURCES) {
    try {
      const raw = await invoke("http_get", { url: src.url, headers: { Accept: "application/json" } });
      const text = String(raw).replace(/^\uFEFF/, "").trim();
      // 被劫持/被换成网页时 JSON.parse 会抛错 —— 这正是我们要的「换下一个源」
      const json = JSON.parse(text);
      return { ...src.pick(json), source: src.name };
    } catch (e) {
      errs.push(`${src.name}: ${e && e.message ? e.message : e}`);
    }
  }
  throw new Error(errs.join(" / "));
}

// 兜底：接口全挂/离线时不空白
const FALLBACK = {
  title: "望月怀远", dynasty: "唐", author: "张九龄",
  lines: ["海上生明月，天涯共此时。", "情人怨遥夜，竟夕起相思。"],
  source: "内置",
  offline: true,
};

export function renderPoemCard(card) {
  if (!card) return;
  const body = card.querySelector("[data-body]");
  const extra = card.querySelector("[data-extra]");
  if (!body) return;

  if (extra) {
    extra.innerHTML = `<button class="cr-refresh" data-poem-refresh aria-label="换一首">${ICON_REFRESH}</button>`;
    const btn = extra.querySelector("[data-poem-refresh]");
    if (btn) {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        loadCard(body, btn);
      });
    }
  }
  loadCard(body, extra?.querySelector("[data-poem-refresh]"), true);
}

async function loadCard(body, btn, first) {
  btn?.classList.add("is-busy");
  if (first) body.innerHTML = `<div class="poem-card"><p class="poem-meta">取诗中…</p></div>`;
  try {
    const p = await fetchPoem();
    paintCard(body, p);
  } catch (_) {
    paintCard(body, FALLBACK);
  } finally {
    btn?.classList.remove("is-busy");
  }
}

function paintCard(body, p) {
  // 1 格窄卡只放两句 + 放大字号（YG 2026-11-29：字太小、卡太大、不匀称）；
  // 全文仍在 title 里悬停可看；宽卡维持整首显示。
  const narrow = !!body.closest(".span-1");
  const lines = (p.lines || []).slice(0, narrow ? 2 : 16);
  // title 属性放全文：卡片只有 2 格宽，长调/散文一次显不完，悬停可看完整一首。
  const full = `${p.title}${p.dynasty ? "（" + p.dynasty + "）" : ""} ${p.author}\n${lines.join("\n")}`;
  body.innerHTML = `<div class="poem-card${p.offline ? " poem-offline" : ""}" data-poem-card title="${esc(full)}">
    <p class="poem-title">${esc(p.title)}</p>
    <div class="poem-body">${lines.map((l) => `<p class="poem-verse">${esc(l)}</p>`).join("")}</div>
    <p class="poem-meta">
      <span class="poem-origin">${esc([p.dynasty, p.author].filter(Boolean).join(" · "))}</span>
      <span class="poem-src">${esc(p.source || "")}</span>
    </p>
  </div>`;
}
