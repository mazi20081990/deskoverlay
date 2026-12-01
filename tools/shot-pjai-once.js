// 一次性验证：项目管理 AI 模式（真实数据）截图
const { execFile } = require("child_process");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9346;
require("./lib/cdp.js").killPort(PORT);
const OUT = "C:/Users/mazi2/WorkBuddy/2026-11-26-11-51-28/项目AI-整改后真实截图.png";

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
    "--user-data-dir=" + path.join(os.tmpdir(), "do-shot-pjai"), "--window-size=1500,940", "--hide-scrollbars",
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
  // 打开项目管理模块（AI 模式）
  await send("Runtime.evaluate", { expression: `document.querySelector('#module-tabs [data-mtab="projectDocs"]')?.click()` });
  await sleep(1800);
  // 顶部信息栏选中真实项目（第一个下拉项即当前活动项目，直接截图）
  const probe = await send("Runtime.evaluate", { expression: `(() => ({
    hasAi: !!document.querySelector('[data-pj2ai]'),
    isOpen: document.querySelector('[data-pj2ai]')?.classList.contains('is-open'),
    chevron: document.querySelector('[data-pj2ai-toggle]')?.textContent,
    oldSideGone: !document.querySelector('.pj2-columns.is-ai'),
    groups: document.querySelectorAll('.pj2ai-group').length,
    items: document.querySelectorAll('.pj2ai-item').length,
    sum: document.querySelector('.pj2ai-sum')?.textContent.replace(/\\s+/g,' ').trim(),
    errors: (window.__pageErrors||[]).length
  }))()`, returnByValue: true });
  console.log("页面状态:", JSON.stringify(probe.result.result.value, null, 1));
  await send("Runtime.evaluate", { expression: `document.querySelector('.pj2ai')?.scrollIntoView({block:'start'})` });
  await sleep(600);
  const shot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(OUT, Buffer.from(shot.result.data, "base64"));
  console.log("截图完成:", OUT);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
