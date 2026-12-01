// 一次性验收截图：工作桌 / 生活桌 / 项目清单 / 资料对比 / 项目进度
const { execFile } = require("child_process");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9348;
require("./lib/cdp.js").killPort(PORT);
const OUT = "C:/Users/mazi2/WorkBuddy/2026-11-26-11-51-28";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function get(p) { return new Promise((resolve, reject) => {
  http.get({ host: "127.0.0.1", port: PORT, path: p }, (r) => {
    let s = ""; r.on("data", (d) => (s += d)); r.on("end", () => resolve(JSON.parse(s)));
  }).on("error", reject);
}); }

(async () => {
  execFile(CHROME, [
    "--headless=new", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, "--user-data-dir=" + path.join(os.tmpdir(), "do-shot-verify"),
    "--window-size=1500,940", "--hide-scrollbars", "http://localhost:1420/",
  ]);
  let tab;
  for (let i = 0; i < 40; i++) { await sleep(300); try { const t = await get("/json/list"); tab = t.find((x) => x.type === "page" && x.url.includes("1420")); if (tab) break; } catch (_) {} }
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0; const pending = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  const evJS = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); return r.result?.result?.value; };
  const shot = async (name) => {
    const r = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, "base64"));
    console.log("截图:", name);
  };
  await send("Runtime.enable");
  await sleep(3000);
  await evJS(`document.querySelector('#module-tabs [data-mtab=desktop]')?.click()`); await sleep(900);
  await evJS(`document.querySelector('[data-space=work]')?.click()`); await sleep(1000);
  await shot("验收-工作桌-淡蓝.png");
  await evJS(`document.querySelector('[data-space=life]')?.click()`); await sleep(1200);
  await shot("验收-生活桌-诗词.png");
  for (const [id, name] of [["project", "验收-项目清单.png"], ["projectDocs", "验收-资料对比.png"], ["projectProgress", "验收-项目进度.png"]]) {
    await evJS(`document.querySelector('#module-tabs [data-mtab="${id}"]')?.click()`); await sleep(1300);
    await shot(name);
  }
  const probe = await evJS(`(() => ({
    railUpgrade: !!document.querySelector('.gd-rail__upgrade'),
    periph: !!document.getElementById('tb-periph'),
    poemTitle: document.querySelector('.poem-title')?.textContent,
    poemWrap: document.querySelector('.poem-title') ? getComputedStyle(document.querySelector('.poem-title')).whiteSpace : '',
    accent: getComputedStyle(document.documentElement).getPropertyValue('--gd-accent').trim(),
    tabs: [...document.querySelectorAll('#module-tabs [data-mtab]')].map(e=>e.textContent.trim()),
    progress: !!document.querySelector('.pjp-gauge')
  }))()`);
  console.log("页面状态:", JSON.stringify(probe, null, 1));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
