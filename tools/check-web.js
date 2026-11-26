// 端到端验证：无头 Chrome + CDP，确认浏览器模式下页面能加载、新模块能开、命令能调。
// 用法：先启动 node tools/dev-server.js，再 node tools/check-web.js
const { spawn } = require("child_process");
const http = require("http");
const os = require("os");
const path = require("path");
const fs = require("fs");

const CHROME = process.env.CHROME || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL = process.env.URL || "http://localhost:1420";
const PORT = 9333;
const USERDIR = path.join(os.tmpdir(), "deskoverlay-check-" + Date.now());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function get(u) { return new Promise((resolve, reject) => {
  http.get(u, (res) => { let d = ""; res.on("data", (c) => d += c); res.on("end", () => resolve(d)); }).on("error", reject);
}); }

async function main() {
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${USERDIR}`,
    "--window-size=1440,900", URL,
  ], { stdio: "ignore" });

  let tabs = null;
  for (let i = 0; i < 40; i++) {
    try { tabs = JSON.parse(await get(`http://127.0.0.1:${PORT}/json/list`)); if (tabs.find((t) => t.type === "page" && t.url.includes("1420"))) break; }
    catch (_) {}
    await sleep(250);
  }
  const tab = tabs && tabs.find((t) => t.type === "page" && t.url.includes("1420"));
  if (!tab) { console.error("FAIL: 无法连接 Chrome 页面"); chrome.kill(); process.exit(1); }

  // Node 22+ 内置 WebSocket，零依赖
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener("open", r, { once: true }); ws.addEventListener("error", j, { once: true }); });
  let seq = 0;
  const pending = new Map();
  const logs = [];
  ws.addEventListener("message", (ev) => {
    const raw = typeof ev.data === "string" ? ev.data : String(ev.data);
    const m = JSON.parse(raw);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error")
      logs.push(m.params.args.map((a) => a.value || a.description).join(" "));
    if (m.method === "Runtime.exceptionThrown")
      logs.push("EXCEPTION: " + (m.params.exceptionDetails.text || ""));
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJS = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return { error: r.result.exceptionDetails.text };
    return r.result && r.result.result && r.result.result.value;
  };

  await send("Runtime.enable");
  await sleep(2500);

  const results = [];
  const check = (name, value, ok) => { results.push({ name, value, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${JSON.stringify(value)}`); };

  const title = await evalJS("document.title");
  check("页面标题", title, /DeskOverlay/.test(title || ""));

  const cards = await evalJS("document.querySelectorAll('.widget').length");
  check("首页卡片已渲染", cards, cards >= 8);

  const tb = await evalJS("!!document.getElementById('tb-deskorganize')");
  check("桌面收纳任务栏入口", tb, tb === true);

  // 直接调用总线命令（验证 HTTP 桥）
  const kb = await evalJS(`(async()=>{try{const m=await import('/js/bus.js');const s=await m.invoke('kb_status');return s;}catch(e){return {error:String(e)}}})()`);
  check("kb_status 经 HTTP 桥", kb && kb.count, kb && kb.count > 0);

  const scan = await evalJS(`(async()=>{try{const m=await import('/js/bus.js');const r=await m.invoke('desk_scan');return Array.isArray(r)?r.length:r;}catch(e){return {error:String(e)}}})()`);
  check("desk_scan 经 HTTP 桥", scan, typeof scan === "number" && scan > 0);

  const bad = await evalJS(`(async()=>{const m=await import('/js/bus.js');try{await m.invoke('__no_such_command__');return 'NO_ERROR'}catch(e){return String(e.message||e)}})()`);
  check("未知命令明确报错", bad, typeof bad === "string" && !bad.includes("NO_ERROR"));

  check("无 JS 控制台错误", logs, logs.length === 0);

  ws.close(); chrome.kill();
  try { fs.rmSync(USERDIR, { recursive: true, force: true }); } catch (_) {}

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
