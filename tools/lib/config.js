// 本机配置读写：所有敏感数据只落在本目录，不上传、不进对话。
const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "..", "..", "data-local");
fs.mkdirSync(DATA_DIR, { recursive: true });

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
  file,
  loadState: () => read("state.json", {}),
  saveState: (s) => write("state.json", s),
  loadNas: () => read("nas.json", { url: "", user: "", password: "", remoteRoot: "", timeoutSec: 20 }),
  saveNas: (c) => write("nas.json", c),
  loadKb: () => read("kb.json", { vaultPath: "E:\\知识库", excludeDirs: [".obsidian", ".workbuddy", "node_modules", ".git"] }),
  saveKb: (c) => write("kb.json", c),
};
