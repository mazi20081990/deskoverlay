// 原地模块页截图：NAS 页（含标签条）+ 基金管家页（生活桌）
const { execFile } = require("child_process");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9345;
// 2026-11-30：清掉占用调试端口的残留 headless Chrome —— 否则本脚本会连到
// 上一轮的旧实例，看到旧页面/旧 CSS，产生假失败（已多次踩坑）。
require("./lib/cdp.js").killPort(PORT);
const OUT_DIR = "C:/Users/mazi2/WorkBuddy/2026-11-26-11-51-28";

function get(p) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: PORT, path: p }, (r) => {
      let s = ""; r.on("data", (d) => (s += d)); r.on("end", () => resolve(JSON.parse(s)));
    }).on("error", reject);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  execFile(CHROME, [
    "--headless=new", `--remote-debugging-port=${PORT}`, "--no-first-run", "--no-default-browser-check",
    "--user-data-dir=" + path.join(os.tmpdir(), "do-shot-page"), "--window-size=1500,940", "--hide-scrollbars",
    "about:blank",
  ]);
  let tab;
  for (let i = 0; i < 30; i++) { await sleep(300); try { const t = await get("/json/list"); tab = t.find((x) => x.type === "page"); if (tab) break; } catch (_) {} }
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0; const pending = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });

  await send("Page.enable");
  await send("Page.navigate", { url: "http://localhost:1420/" });
  await sleep(2800);

  // 打开 NAS 原地模块页
  await send("Runtime.evaluate", { expression: `document.querySelector('#widget-grid [data-open="nas"]').click()` });
  await sleep(1500);
  let shot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT_DIR, "工作台预览-NAS模块页.png"), Buffer.from(shot.result.data, "base64"));
  console.log("NAS 模块页截图完成");

  // 标签条原地切到知识库
  await send("Runtime.evaluate", { expression: `document.querySelector('#module-tabs [data-mtab="knowledge"]').click()` });
  await sleep(1500);
  shot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT_DIR, "工作台预览-知识库模块页.png"), Buffer.from(shot.result.data, "base64"));
  console.log("知识库模块页截图完成");

  // 切回桌面 → 生活桌 → 开基金管家页
  await send("Runtime.evaluate", { expression: `document.querySelector('#module-tabs [data-mtab="desktop"]').click()` });
  await sleep(700);
  await send("Runtime.evaluate", { expression: `document.querySelector('#space-switch [data-space="life"]').click()` });
  await sleep(1000);
  await send("Runtime.evaluate", { expression: `document.querySelector('#widget-grid [data-open="fund"]').click()` });
  await sleep(1500);
  shot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT_DIR, "工作台预览-基金模块页.png"), Buffer.from(shot.result.data, "base64"));
  console.log("基金模块页截图完成");

  // 收尾：切回工作桌面干净默认态
  await send("Runtime.evaluate", { expression: `document.querySelector('#module-tabs [data-mtab="desktop"]').click()` });
  await sleep(500);
  await send("Runtime.evaluate", { expression: `document.querySelector('#space-switch [data-space="work"]').click()` });
  ws.close();
  process.exit(0);
})().catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
