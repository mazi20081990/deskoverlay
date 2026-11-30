// CDP 公共辅助（2026-11-30 新增）
//
// 为什么需要它：检查脚本每次都 spawn 一个 headless Chrome，但只 kill 了父进程 ——
// Chrome 的子进程会继续存活并**占住调试端口**。下一次脚本再 spawn 同端口的 Chrome
// 会启动失败（端口已占用），脚本于是连到**上一个旧实例**，看到的是旧页面、旧 CSS、旧状态。
//
// 后果（都真实发生过）：
//   · extras-check 误报「mc-todo 胶囊还在」（实际已删干净）
//   · music-folder-check 误报 4 项失败（曲库功能本来完全正常）
//   · 顶栏改完 CSS 截图仍是旧样式（连到旧实例的页面）
//
// 解决办法：启动前确保端口空闲（必要时杀掉占用者），退出时杀整棵进程树。
const { execSync, spawn } = require("child_process");
const net = require("net");
const os = require("os");
const path = require("path");

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";

/** 端口是否有人在听 */
function portBusy(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(true));
    s.once("listening", () => s.close(() => resolve(false)));
    s.listen(port, "127.0.0.1");
  });
}

/** 杀掉占用指定端口的进程（Windows） */
function killPort(port) {
  try {
    const out = execSync(`netstat -ano -p tcp | findstr :${port}`, { encoding: "utf8" });
    const pids = new Set();
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/LISTENING\s+(\d+)\s*$/i) || line.match(/(\d+)\s*$/);
      if (m) pids.add(m[1]);
    }
    for (const pid of pids) {
      try { execSync(`taskkill /F /T /PID ${pid}`, { stdio: "ignore" }); } catch (_) {}
    }
    return pids.size;
  } catch (_) { return 0; }
}

/** 端口空闲就返回它；被占则杀掉占用者再返回（失败则返回 null） */
async function ensurePortFree(port) {
  if (!(await portBusy(port))) return port;
  killPort(port);
  await new Promise((r) => setTimeout(r, 400));
  return (await portBusy(port)) ? null : port;
}

/**
 * 启动一个干净的 headless Chrome，返回 { port, kill }
 * kill() 会连子进程一起杀干净，避免再留下占端口的僵尸。
 */
async function launchChrome({ port, url, width = 1500, height = 900, tag = "cdp" }) {
  let p = port;
  if (!p) p = 20000 + Math.floor(Math.random() * 30000);
  const free = await ensurePortFree(p);
  if (free === null) p = 20000 + Math.floor(Math.random() * 30000); // 兜底换端口
  const userDir = path.join(os.tmpdir(), `do-${tag}-${Date.now()}-${p}`);
  const proc = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--no-proxy-server",
    `--remote-debugging-port=${p}`, `--user-data-dir=${userDir}`,
    `--window-size=${width},${height}`,
    url || "about:blank",
  ], { stdio: "ignore" });
  const kill = () => {
    try { execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: "ignore" }); } catch (_) {}
    try { killPort(p); } catch (_) {}
  };
  return { port: p, proc, kill, userDir };
}

/** 等 CDP 就绪，返回页面 target 的 webSocketDebuggerUrl */
async function waitForPage(port, { timeoutMs = 12000, match = "" } = {}) {
  const http = require("http");
  const get = (u) => new Promise((res, rej) => {
    http.get(u, (r) => { let d = ""; r.on("data", (c) => d += c); r.on("end", () => res(d)); }).on("error", rej);
  });
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const list = JSON.parse(await get(`http://127.0.0.1:${port}/json/list`));
      const t = list.find((x) => x.type === "page" && (!match || (x.url || "").includes(match)));
      if (t) return t;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

module.exports = { CHROME, portBusy, killPort, ensurePortFree, launchChrome, waitForPage };
