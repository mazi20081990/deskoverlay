// UI 偏好端到端验证：卡片尺寸 +/–、行高、字号、模块字号、标签色、持久化
const { spawn } = require("child_process");
const http = require("http");
const os = require("os");
const path = require("path");
const fs = require("fs");

const CHROME = process.env.CHROME || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL = process.env.URL || "http://localhost:1420";
const PORT = 9336;
// 2026-11-30：清掉占用调试端口的残留 headless Chrome —— 否则本脚本会连到
// 上一轮的旧实例，看到旧页面/旧 CSS，产生假失败（已多次踩坑）。
require("./lib/cdp.js").killPort(PORT);
const USERDIR = path.join(os.tmpdir(), "deskoverlay-uiprefs-" + Date.now());
// 状态文件：跟 dev-server 运行时用同一套目录解析（data-location.json > data-local）
const STATE = path.join(require("./lib/config.js").DATA_DIR, "state.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function get(u) { return new Promise((resolve, reject) => {
  http.get(u, (res) => { let d = ""; res.on("data", (c) => d += c); res.on("end", () => resolve(d)); }).on("error", reject);
}); }

async function main() {
  const backup = fs.existsSync(STATE) ? fs.readFileSync(STATE, "utf8") : null;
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

  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener("open", r, { once: true }); ws.addEventListener("error", j, { once: true }); });
  let seq = 0; const pending = new Map(); const logs = [];
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error")
      logs.push(m.params.args.map((a) => a.value || a.description).join(" "));
    if (m.method === "Runtime.exceptionThrown") logs.push("EXCEPTION: " + (m.params.exceptionDetails.text || ""));
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJS = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return { error: r.result.exceptionDetails.text };
    return r.result && r.result.result && r.result.result.value;
  };
  const results = [];
  const check = (name, value, ok) => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${JSON.stringify(value)}`); };

  await send("Runtime.enable");
  await sleep(2200);

  // 1. 切到工作桌（projectDocs 卡在那里），编辑态出现尺寸条，点 +/− 改卡片宽高
  await evalJS(`document.querySelector('[data-space="work"]').click()`);
  await sleep(400);
  await evalJS("document.getElementById('tb-edit').click()");
  await sleep(300);
  const sizer = await evalJS(`(() => {
    const c = document.querySelector('[data-card="projectDocs"]');
    return { exists: !!c?.querySelector('.widget__sizer'),
      visible: getComputedStyle(c.querySelector('.widget__sizer')).display,
      span: c.dataset.span, row: c.dataset.row }; })()`);
  check("编辑态尺寸条可见", sizer, sizer.exists && sizer.visible === "flex");

  await evalJS(`(() => { const c=document.querySelector('[data-card="projectDocs"]');
    c.querySelector('[data-size-dim="span"][data-size-step="1"]').click(); })()`);
  await sleep(250);
  const grown = await evalJS(`(() => { const c=document.querySelector('[data-card="projectDocs"]');
    return {span:c.dataset.span, row:c.dataset.row, num:c.querySelector('[data-size-num="span"]').textContent}; })()`);
  check("点＋加宽卡片并更新数字", grown, Number(grown.span) === Number(sizer.span) + 1 && grown.num === grown.span);

  await evalJS(`(() => { const c=document.querySelector('[data-card="projectDocs"]');
    c.querySelector('[data-size-dim="span"][data-size-step="-1"]').click(); })()`);
  await sleep(200);
  await evalJS("document.getElementById('tb-edit').click()");
  await sleep(200);

  // 2. 设置 → 文字分区：字号 / 行高 / 模块字号 / 标签色
  await evalJS("document.getElementById('tb-settings').click()");
  await sleep(600);
  await evalJS(`document.querySelector('[data-pane="text"]').click()`);
  await sleep(300);
  const pane = await evalJS(`({ hasFont:!!document.querySelector('#ui-font'),
    hasRowWork:!!document.querySelector('#ui-row-work'),
    hasModule:!!document.querySelector('#ui-mod-project'),
    hasLabel:!!document.querySelector('#ui-label-rd') })`);
  check("文字分区控件齐全", pane, Object.values(pane).every(Boolean));

  await evalJS(`(() => { const e=document.querySelector('#ui-font'); e.value=120;
    e.dispatchEvent(new Event('input',{bubbles:true}));
    e.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await sleep(300);
  const font = await evalJS(`({scale:getComputedStyle(document.documentElement).getPropertyValue('--ui-font-scale-global').trim(),
    textXs:getComputedStyle(document.documentElement).getPropertyValue('--text-xs').trim()})`);
  check("全局字号生效", font, font.scale === "1.2" && font.textXs.includes("calc"));

  await evalJS(`(() => { const e=document.querySelector('#ui-row-work'); e.value=150;
    e.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await sleep(250);
  const row = await evalJS(`getComputedStyle(document.documentElement).getPropertyValue('--ui-row-work').trim()`);
  check("工作桌行高生效", row, row === "150px");

  await evalJS(`(() => { const e=document.querySelector('#ui-mod-project'); e.value=110;
    e.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await sleep(250);
  const mod = await evalJS(`JSON.parse(localStorage.getItem('__x')||'null'); (() => {
    const s = window.__state || null; return s; })()`);

  await evalJS(`(() => { const e=document.querySelector('#ui-label-rd'); e.value='#ff0000';
    e.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await sleep(250);
  const label = await evalJS(`getComputedStyle(document.documentElement).getPropertyValue('--label-rd').trim()`);
  check("标签配色生效", label, label.toLowerCase() === "#ff0000");

  // 3. 持久化：读 state.json 确认已落盘
  await sleep(400);
  let persisted = null;
  try { const s = JSON.parse(fs.readFileSync(STATE, "utf8")); persisted = s?.settings?.uiPrefs; } catch (_) {}
  check("偏好已落盘 state.json", persisted, persisted && persisted.fontScale === 1.2 && persisted.rowWork === 150 && persisted.labelColors?.rd === "#ff0000" && persisted.moduleScale?.project === 1.1);

  if (process.env.SHOT) {
    const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(process.env.SHOT, Buffer.from(shot.result.data, "base64"));
    console.log("截图已保存:", process.env.SHOT);
  }
  check("无 JS 控制台错误", logs, logs.length === 0);
  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  ws.close(); chrome.kill();
  if (backup !== null) { try { fs.writeFileSync(STATE, backup, "utf8"); console.log("已恢复测试前 state.json"); } catch (e) { console.error("恢复失败:", e.message); } }
  process.exit(pass === results.length ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
