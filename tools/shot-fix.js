// 截图：顶部胶囊 / 世界时钟菜单 / 广播剧列表 / 桌面收纳
const { spawn } = require("child_process");
const http = require("http");
const os = require("os");
const path = require("path");
const fs = require("fs");

const CHROME = process.env.CHROME || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL = "http://localhost:1420";
const PORT = 9341;
// 2026-11-30：清掉占用调试端口的残留 headless Chrome —— 否则本脚本会连到
// 上一轮的旧实例，看到旧页面/旧 CSS，产生假失败（已多次踩坑）。
require("./lib/cdp.js").killPort(PORT);
const USERDIR = path.join(os.tmpdir(), "deskoverlay-shot-" + Date.now());
const OUT = path.join(__dirname, "..", "shots-fix");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (u) => new Promise((res, rej) => http.get(u, (r) => { let d = ""; r.on("data", (c) => d += c); r.on("end", () => res(d)); }).on("error", rej));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${USERDIR}`, "--window-size=1500,950", URL], { stdio: "ignore" });
  let tabs;
  for (let i = 0; i < 40; i++) { try { tabs = JSON.parse(await get(`http://127.0.0.1:${PORT}/json/list`)); if (tabs.find((t) => t.type === "page" && t.url.includes("1420"))) break; } catch (_) {} await sleep(250); }
  const tab = tabs.find((t) => t.type === "page" && t.url.includes("1420"));
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let seq = 0; const pend = new Map();
  ws.addEventListener("message", (ev) => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pend.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }); return r.result?.result?.value; };
  const shot = async (name, clip) => {
    const r = await send("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, "base64"));
    console.log("saved", name);
  };
  await sleep(2600);
  for (let i = 0; i < 3; i++) {
    const st = await ev(`(()=>{const ov=document.getElementById('module-overlay');const pg=document.getElementById('module-page');return {ov:!!ov&&!ov.hidden,pg:!!pg&&!!pg.hidden&&false}})()`);
    if (st.ov) await ev(`document.getElementById('mo-close')?.click()`);
    const pgOpen = await ev(`!!document.querySelector('#module-tabs:not([hidden])')`);
    if (pgOpen) await ev(`document.querySelector('#module-tabs [data-mtab="desktop"]')?.click()`);
    await sleep(350);
  }

  // 1) 顶部整条（含胶囊）
  const bar = await ev(`(()=>{const r=document.getElementById('main-clock').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()`);
  await shot("topbar.png", bar);

  // 2) 世界时钟菜单
  await ev(`document.getElementById('mc-world').click()`);
  await sleep(300);
  const pop = await ev(`(()=>{const r=document.querySelector('.mc-world-pop').getBoundingClientRect();return {x:r.x-10,y:r.y-10,width:r.width+20,height:r.height+20}})()`);
  await shot("world-menu.png", pop);
  await ev(`document.querySelector('.mc-world-pop .mwp-item[data-city="北京"]')?.click()`);
  await sleep(200);

  // 3) 广播剧
  await ev(`document.querySelector('#space-switch [data-space="life"]')?.click()`);
  await sleep(700);
  await ev(`document.querySelector('#widget-grid [data-card="music"] [data-mt="radio"]')?.click()`);
  await sleep(900);
  await ev(`document.querySelector('[data-rd="drama"]')?.click()`);
  await sleep(4000);
  const card = await ev(`(()=>{const c=document.querySelector('#widget-grid [data-card="music"]');if(!c)return null;const r=c.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height, rows:document.querySelectorAll('.radio-row').length}})()`);
  console.log("drama rows", card && card.rows);
  if (card) await shot("drama.png", { x: card.x, y: card.y, width: card.width, height: card.height });

  // 4) 桌面收纳
  await ev(`document.getElementById('tb-deskorganize')?.click()`);
  await sleep(1800);
  await shot("deskorganize.png");

  ws.close(); chrome.kill();
})();
