// 桌面文件收纳：只读扫描 → 生成方案 → 用户确认后分批移动 → 可一键撤销。
// 安全铁律：① 永不删除 ② 只移动到桌面下的分类夹 ③ 单批 ≤10 ④ 每次留 JSON 撤销记录 ⑤ 目标存在同名则跳过不覆盖。
const fs = require("fs");
const path = require("path");
const cfg = require("./config");

const LOG = cfg.file("desk-organize-log.json");

const RULES_DEFAULT = [
  { id: "docs", name: "文档", target: "文档", exts: [".doc", ".docx", ".pdf", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".md", ".csv"], enabled: true },
  { id: "images", name: "图片截图", target: "图片", exts: [".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".svg", ".heic"], enabled: true },
  { id: "media", name: "视频音频", target: "影音", exts: [".mp3", ".wav", ".flac", ".m4a", ".aac", ".mp4", ".mkv", ".avi", ".mov", ".flv", ".webm"], enabled: true },
  { id: "archives", name: "压缩包 / 安装包", target: "安装包", exts: [".zip", ".rar", ".7z", ".tar", ".gz", ".exe", ".msi", ".dmg", ".apk"], enabled: true },
  { id: "work", name: "光伏项目资料", target: "工作", keywords: ["CIGS", "光伏", "凯盛", "碲化镉", "施工", "惠成", "项目", "方案", "报告", "图纸"], enabled: true },
];

function rules() { return cfg.read; } // 占位，下方重新定义
function loadRules() {
  try {
    const r = JSON.parse(fs.readFileSync(cfg.file("desk-rules.json"), "utf8"));
    if (Array.isArray(r) && r.length) return r;
  } catch (_) {}
  return JSON.parse(JSON.stringify(RULES_DEFAULT));
}
function saveRules(r) {
  fs.writeFileSync(cfg.file("desk-rules.json"), JSON.stringify(r, null, 2), "utf8");
  return true;
}

function desktopDir() { return path.join(process.env.USERPROFILE || "", "Desktop"); }

function scan(dir) {
  const root = dir || desktopDir();
  if (!fs.existsSync(root)) throw new Error("桌面目录不存在：" + root);
  const rs = loadRules();
  const out = [];
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (e.name === "desktop.ini" || e.name.startsWith(".")) continue;
    const p = path.join(root, e.name);
    if (e.isDirectory()) {
      // 已是分类夹的不再纳入整理
      if (rs.some((r) => r.target === e.name)) continue;
      out.push({ name: e.name, path: p, isDir: true, size: 0, mtime: "", target: "保留原位", ruleId: "" });
      continue;
    }
    let size = 0, mtime = "";
    try { const st = fs.statSync(p); size = st.size; mtime = st.mtime.toISOString(); } catch (_) {}
    const ext = path.extname(e.name).toLowerCase();
    const nameLow = e.name.toLowerCase();
    let matched = null;
    // 关键词规则优先（光伏项目资料），否则按扩展名
    for (const r of rs) {
      if (!r.enabled) continue;
      if ((r.keywords || []).some((k) => nameLow.includes(String(k).toLowerCase()))) { matched = r; break; }
    }
    if (!matched) matched = rs.find((r) => r.enabled && (r.exts || []).includes(ext));
    out.push({
      name: e.name, path: p, isDir: false, size, mtime,
      target: matched ? `桌面/${matched.target}` : "保留原位",
      ruleId: matched ? matched.id : "",
    });
  }
  return out;
}

function readLog() {
  try { return JSON.parse(fs.readFileSync(LOG, "utf8")); } catch (_) { return []; }
}

// plan: [{path, target}] —— 前端可改每一项的去处；只处理"桌面/xxx"，"保留原位"跳过
function apply(plan, batchLimit = 10) {
  const items = (plan || []).filter((x) => x && x.path && x.target && x.target !== "保留原位");
  if (!items.length) throw new Error("没有需要移动的文件");
  const limit = Math.max(1, Math.min(10, Number(batchLimit) || 10));
  const todo = items.slice(0, limit);
  const moved = [], skipped = [];
  const desktop = desktopDir();
  for (const it of todo) {
    if (!fs.existsSync(it.path)) { skipped.push({ ...it, why: "源文件不存在" }); continue; }
    const folder = path.basename(String(it.target).replace(/\\/g, "/"));
    if (!folder || folder.includes("..")) { skipped.push({ ...it, why: "目标文件夹非法" }); continue; }
    const destDir = path.join(desktop, folder);
    const dest = path.join(destDir, path.basename(it.path));
    if (fs.existsSync(dest)) { skipped.push({ ...it, why: "目标已存在同名文件，未覆盖" }); continue; }
    try {
      fs.mkdirSync(destDir, { recursive: true });
      fs.renameSync(it.path, dest);
      moved.push({ from: it.path, to: dest });
    } catch (e) {
      skipped.push({ ...it, why: "移动失败：" + e.message });
    }
  }
  if (moved.length) {
    const log = readLog();
    log.push({ id: "org-" + Date.now(), time: new Date().toISOString(), moved });
    fs.writeFileSync(LOG, JSON.stringify(log.slice(-20), null, 2), "utf8");
  }
  return { moved, skipped, total: todo.length };
}

function undo(id) {
  const log = readLog();
  const idx = id ? log.findIndex((x) => x.id === id) : log.length - 1;
  if (idx < 0) throw new Error("没有可撤销的整理记录");
  const rec = log[idx];
  const restored = [], skipped = [];
  for (const m of rec.moved) {
    if (!fs.existsSync(m.to)) { skipped.push({ ...m, why: "目标文件已不存在" }); continue; }
    if (fs.existsSync(m.from)) { skipped.push({ ...m, why: "原位置已有同名文件，未覆盖" }); continue; }
    try { fs.renameSync(m.to, m.from); restored.push(m); }
    catch (e) { skipped.push({ ...m, why: "还原失败：" + e.message }); }
  }
  log.splice(idx, 1);
  fs.writeFileSync(LOG, JSON.stringify(log, null, 2), "utf8");
  return { restored, skipped, record: rec.id };
}

module.exports = { scan, apply, undo, loadRules, saveRules, readLog, desktopDir };
