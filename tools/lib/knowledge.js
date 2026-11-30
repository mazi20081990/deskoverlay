// 本地知识库索引：扫描 Obsidian vault 的 Markdown，建内存索引，检索片段返回给 AI 重组。
// AI 只做「按指定语言重新组织摘要枢纽」，所以枢纽目录（维基/枢纽）命中优先加权。
const fs = require("fs");
const path = require("path");

const EXCLUDE_DEFAULT = [".obsidian", ".workbuddy", "node_modules", ".git", ".trash"];
const state = { docs: [], building: false, scanned: 0, root: "", builtAt: 0 };

function walk(dir, exclude, out, depth) {
  if (depth > 12) return;
  let items;
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const it of items) {
    if (exclude.some((x) => it.name.toLowerCase() === x.toLowerCase())) continue;
    const p = path.join(dir, it.name);
    if (it.isDirectory()) walk(p, exclude, out, depth + 1);
    else if (it.isFile() && /\.md$/i.test(it.name)) out.push(p);
  }
}

function build(cfg) {
  if (state.building) return false;
  const root = String(cfg.vaultPath || "").trim();
  if (!root || !fs.existsSync(root)) {
    state.docs = []; state.root = root; state.scanned = 0; state.builtAt = Date.now();
    return true;
  }
  state.building = true;
  state.scanned = 0;
  try {
    const exclude = [...EXCLUDE_DEFAULT, ...(cfg.excludeDirs || [])];
    const files = [];
    walk(root, exclude, files, 0);
    const docs = [];
    for (const f of files) {
      state.scanned++;
      let text = "";
      try { text = fs.readFileSync(f, "utf8"); } catch (_) { continue; }
      const rel = path.relative(root, f).replace(/\\/g, "/");
      // 枢纽/摘要类文档加权：这是 WorkBuddy 已整理好的成品，正是要重组的材料
      const hub = /(枢纽|摘要|索引|MOC|README)/i.test(rel);
      docs.push({
        path: f,
        rel,
        title: path.basename(f, ".md"),
        text: text.slice(0, 200000),
        weight: hub ? 2.2 : 1,
      });
    }
    state.docs = docs;
    state.root = root;
    state.builtAt = Date.now();
    return true;
  } finally {
    state.building = false;
  }
}

function status() {
  return {
    ready: state.builtAt > 0 && !state.building,
    building: state.building,
    count: state.docs.length,
    scanned: state.scanned,
    root: state.root,
  };
}

// 中文检索：整句命中 > 2-gram 命中；词频 + 位置 + 文档权重打分。
function tokenize(q) {
  const s = String(q || "").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, " ").trim();
  if (!s) return [];
  const parts = s.split(/\s+/).filter(Boolean);
  const grams = new Set();
  // 停用 2-gram：这些太常见，单独出现几乎无区分度，只会把「项目」匹配到开源项目。
  const STOP2 = new Set(["项目", "工作", "时间", "内容", "我们", "可以", "一个", "进行", "使用", "这个", "相关", "资料", "文件", "系统", "需要", "通过", "以及", "目前", "已经", "什么", "如何", "设置", "问题"]);
  for (const p of parts) {
    grams.add(p);
    if (p.length <= 1) continue;
    if (p.length > 3) grams.add(p);
    for (let i = 0; i < p.length - 1; i++) {
      const g = p.slice(i, i + 2);
      if (!STOP2.has(g)) grams.add(g);
    }
    if (p.length > 4) grams.add(p.slice(0, 3));
  }
  return Array.from(grams);
}

function search(query, limit = 6) {
  const terms = tokenize(query);
  if (!terms.length || !state.docs.length) return [];
  // 长词（≥3 字）才是有效信号；2-gram 只作辅助，不能单独把文档送进结果。
  const strong = terms.filter((t) => t.length >= 3);
  const weak = terms.filter((t) => t.length === 2);
  if (!strong.length) return []; // 只有 2 字短词 → 区分度不够，宁可不答
  const raw = [];
  for (const d of state.docs) {
    const text = d.text.toLowerCase();
    const title = d.title.toLowerCase();
    let score = 0, strongHits = 0;
    for (const t of strong) {
      const inTitle = title.includes(t);
      let idx = text.indexOf(t);
      if (inTitle) { score += 12; strongHits++; }
      if (idx >= 0) {
        strongHits++;
        score += 4 + (idx < 500 ? 1 : 0);
        let extra = 0;
        while ((idx = text.indexOf(t, idx + 1)) >= 0 && extra < 4) extra++;
        score += extra * 0.5;
      }
    }
    if (!strongHits) continue; // 必须命中至少一个长词
    for (const t of weak) if (text.includes(t)) score += 0.3;
    score *= d.weight;
    raw.push({ doc: d, score });
  }
  raw.sort((a, b) => b.score - a.score);
  // 绝对门槛：乱码/纯通用词查询分数很低，宁可返回空让 AI 不编答案。
  if (raw.length && raw[0].score < 10) return [];
  return raw.slice(0, limit).map(({ doc, score }) => {
    const lower = doc.text.toLowerCase();
    let best = 0;
    for (const t of terms) {
      const i = lower.indexOf(t);
      if (i >= 0) { best = i; break; }
    }
    const start = Math.max(0, best - 200);
    const snippet = doc.text.slice(start, start + 900).replace(/\r/g, "").trim();
    return { title: doc.title, path: doc.path, rel: doc.rel, snippet, score: Number(score.toFixed(1)) };
  });
}

function readFile(p) {
  const abs = String(p || "");
  if (!fs.existsSync(abs)) throw new Error("文件不存在：" + abs);
  // 只读白名单：必须是当前索引根目录下的 .md
  const root = path.resolve(state.root || "");
  const target = path.resolve(abs);
  if (!target.startsWith(root)) throw new Error("只允许读取索引目录内的文件");
  return fs.readFileSync(abs, "utf8");
}

// 全量文件清单（问答页右栏用）：按目录排序，只回必要字段，不携带正文。
function listFiles(limit = 500) {
  const docs = state.docs.slice(0, limit).map((d) => ({
    title: d.title,
    path: d.path,
    rel: d.rel,
  }));
  docs.sort((a, b) => a.rel.localeCompare(b.rel, "zh-Hans-CN"));
  return docs;
}

module.exports = { build, status, search, readFile, listFiles };
