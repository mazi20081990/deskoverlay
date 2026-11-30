// 本机配置读写：所有敏感数据只落在数据目录，不上传、不进对话。
//
// 数据目录解析优先级（从高到低）：
//   1) 环境变量 DESKOVERLAY_DATA_DIR
//   2) 项目根目录 data-location.json（内容：{ "dataDir": "C:\\DeskOverlayData" }）
//   3) 默认：<项目根>/data-local
//
// 设置 / 查看入口：
//   - 双击项目根目录的「设置数据目录.bat」（调 tools/set-data-dir.ps1）
//   - 或手动编辑项目根目录的 data-location.json
// data-location.json 是本机各自的配置，已加入 .gitignore，不随仓库分发。
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");

function resolveDataDir() {
  if (process.env.DESKOVERLAY_DATA_DIR) return process.env.DESKOVERLAY_DATA_DIR;
  try {
    // 去掉 UTF-8 BOM（PowerShell Set-Content -Encoding UTF8 会写入 BOM）
    const raw = fs.readFileSync(path.join(ROOT, "data-location.json"), "utf8")
      .replace(/^\uFEFF/, "");
    const j = JSON.parse(raw);
    if (j && typeof j.dataDir === "string" && j.dataDir.trim()) {
      return j.dataDir.trim();
    }
  } catch (_) {
    // 没有指针文件或格式不对 → 走默认
  }
  return path.join(ROOT, "data-local");
}

const DATA_DIR = resolveDataDir();
fs.mkdirSync(DATA_DIR, { recursive: true });

/** 数据目录与来源（供界面/诊断展示，保持对用户透明） */
function dataLocationInfo() {
  let source = "default";
  if (process.env.DESKOVERLAY_DATA_DIR) {
    source = "env:DESKOVERLAY_DATA_DIR";
  } else {
    try {
      JSON.parse(
        fs.readFileSync(path.join(ROOT, "data-location.json"), "utf8")
          .replace(/^\uFEFF/, "")
      );
      source = "data-location.json";
    } catch (_) { /* ignore */ }
  }
  return { dataDir: DATA_DIR, source };
}

/**
 * 改数据目录（设置页「资料保存位置」用）。
 * 行为：建目录 → 把旧目录里的文件复制过去（不删旧的，防手滑）→ 写 data-location.json。
 * 返回 { changed, dataDir, previous, restartRequired }：DATA_DIR 是进程启动时算好的，
 * 运行中改不了，必须重启服务才生效 —— 这点要如实告诉前端。
 */
function setDataLocation(dir) {
  const next = String(dir || "").trim();
  if (!next) throw new Error("目录不能为空");
  if (!path.isAbsolute(next)) throw new Error("请填绝对路径，例如 D:////DeskOverlayData");
  fs.mkdirSync(next, { recursive: true });
  const changed = path.resolve(next) !== path.resolve(DATA_DIR);
  if (changed && fs.existsSync(DATA_DIR)) {
    for (const name of fs.readdirSync(DATA_DIR)) {
      const src = path.join(DATA_DIR, name);
      const dst = path.join(next, name);
      if (fs.existsSync(dst)) continue; // 已有就跳过，绝不覆盖用户在目标盘上的数据
      try { fs.cpSync(src, dst, { recursive: true }); } catch (_) { /* 个别文件失败不阻断 */ }
    }
  }
  fs.writeFileSync(
    path.join(ROOT, "data-location.json"),
    JSON.stringify({ dataDir: next, updatedAt: new Date().toISOString() }, null, 2) + "\n",
    "utf8"
  );
  return { changed, dataDir: next, previous: DATA_DIR, restartRequired: changed };
}

function file(name) { return path.join(DATA_DIR, name); }

function read(name, fallback) {
  try {
    const raw = fs.readFileSync(file(name), "utf8");
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function write(name, value) {
  fs.writeFileSync(file(name), JSON.stringify(value, null, 2), "utf8");
  return true;
}

module.exports = {
  DATA_DIR,
  dataLocationInfo,
  setDataLocation,
  file,
  loadState: () => read("state.json", {}),
  saveState: (s) => write("state.json", s),
  loadNas: () => read("nas.json", { url: "", user: "", password: "", remoteRoot: "", timeoutSec: 20 }),
  saveNas: (c) => write("nas.json", c),
  loadKb: () => read("kb.json", { vaultPath: "E:\\知识库", excludeDirs: [".obsidian", ".workbuddy", "node_modules", ".git"] }),
  saveKb: (c) => write("kb.json", c),
};
