// 项目管理 v2 端到端验证：多项目 / 类型清单 / 阶段进度 / 卡片不空白
// 用法：先启动 node tools/dev-server.js，再 node tools/project-v2-check.js
const { spawn } = require("child_process");
const http = require("http");
const os = require("os");
const path = require("path");
const fs = require("fs");

const CHROME = process.env.CHROME || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL = process.env.URL || "http://localhost:1420";
const PORT = 9335;
// 2026-11-30：清掉占用调试端口的残留 headless Chrome —— 否则本脚本会连到
// 上一轮的旧实例，看到旧页面/旧 CSS，产生假失败（已多次踩坑）。
require("./lib/cdp.js").killPort(PORT);
const USERDIR = path.join(os.tmpdir(), "deskoverlay-pjv2-" + Date.now());
// 状态文件：跟 dev-server 运行时用同一套目录解析（data-location.json > data-local）
const PROJ_DOCS = path.join(__dirname, "..", "docs");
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

  // 1. 切到工作桌，三张项目卡有实际内容（不是空白卡）
  await evalJS("document.querySelector('[data-space=work]').click()");
  await sleep(600);
  const cards = await evalJS(`(() => {
    const ids = ['project','projectDocs','projectProgress'];
    return ids.map(id => { const el = document.querySelector('[data-card="'+id+'"]');
      return { id, exists: !!el, text: (el?.querySelector('[data-body]')?.textContent||'').trim().slice(0,60),
        chars: (el?.querySelector('[data-body]')?.textContent||'').trim().length }; });
  })()`);
  check("工作桌三张项目卡存在且非空", cards, Array.isArray(cards) && cards.length === 3 && cards.every((c) => c.exists && c.chars > 5));

  // 2. 打开项目模块
  await evalJS("document.querySelector('[data-card=project]').click()");
  await sleep(700);
  const opened = await evalJS("!!document.querySelector('.pj2-wrap') && !!document.querySelector('[data-pj2-add]')");
  check("项目管理模块已打开", opened, opened === true);

  // 3. 依次新增研发 / 工程 / 合作项目，各自清单条数不同
  async function add(name, type) {
    await evalJS(`(() => { const f=document.querySelector('[data-pj2-addform]'); if(f.hidden) document.querySelector('[data-pj2-add]').click();
      document.querySelector('[data-pj2-new-name]').value=${JSON.stringify(name)};
      document.querySelector('[data-pj2-new-type]').value=${JSON.stringify(type)};
      document.querySelector('[data-pj2-new-ok]').click(); })()`);
    await sleep(450);
    return evalJS(`({tabs:document.querySelectorAll('[data-pj2-tab]').length,
      rows:document.querySelectorAll('[data-pj2-check]').length,
      note:(document.querySelector('.pj2-type-note')?.textContent||'').trim().slice(0,20),
      stages:document.querySelectorAll('.pj2-steps--page .pj2-step').length})`);
  }
  const rd = await add("CIGS 组件研发", "rd");
  const eng = await add("光伏路灯示范工程", "eng");
  const coop = await add("碲化镉瓦合作", "coop");
  check("三个项目均已建立", [rd, eng, coop], coop.tabs === rd.tabs + 2 && eng.tabs === rd.tabs + 1);
  // 2026-12-01：工程补「付款/回款节点表」、合作补「关键节点期限表」，各 +1
  check("研发/工程/合作清单条数各不相同", [rd.rows, eng.rows, coop.rows], rd.rows === 19 && eng.rows === 24 && coop.rows === 18);
  check("阶段数按类型区分", [rd.stages, eng.stages, coop.stages], rd.stages === 5 && eng.stages === 6 && coop.stages === 5);

  // 4. 切换项目：清单随类型变化
  await evalJS(`(()=>{const t=Array.from(document.querySelectorAll('[data-pj2-tab]')).find(x=>(x.textContent||'').includes('光伏路灯示范工程'));if(t)t.click()})()`);
  await sleep(500);
  if (process.env.SHOT2) {
    const shot2 = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(process.env.SHOT2, Buffer.from(shot2.result.data, "base64"));
    console.log("模块页截图已保存:", process.env.SHOT2);
  }
  const switched = await evalJS(`({rows:document.querySelectorAll('[data-pj2-check]').length,
    active:document.querySelector('[data-pj2-tab].is-active .pj2-tab__name')?.textContent})`);
  check("切换项目后加载对应类型清单", switched, switched.rows === 24 && switched.active === "光伏路灯示范工程");

  // 5. 目录扫描 + 手动覆盖进度
  await evalJS(`(() => { const d=document.querySelector('[data-pj2-dir]'); d.value=${JSON.stringify(PROJ_DOCS)};
    document.querySelector('[data-pj2-save]').click(); })()`);
  await sleep(900);
  const scanned = await evalJS(`({status:document.querySelector('.pj2-status')?.textContent||'', files:document.querySelectorAll('.pj2-files > div').length})`);
  check("项目目录扫描有结果", scanned, scanned.status.includes("扫描到") && !scanned.status.includes("扫描失败"));

  await evalJS(`(() => { const e=document.querySelector('[data-pj2-progress]'); e.value=66;
    e.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await sleep(700);
  const overridden = await evalJS(`document.querySelector('.pj2-summary')?.textContent.includes('66%')`);
  check("手动进度覆盖生效", overridden, overridden === true);

  // 6. 回到工作桌，卡片显示三个项目
  await evalJS(`document.querySelector('[data-mtab=desktop]').click()`);
  await sleep(800);
  const after = await evalJS(`(() => { const b=document.querySelector('[data-card=project] [data-body]');
    return {rows:document.querySelectorAll('.pj2-prow').length, text:(b?.textContent||'').slice(0,120)}; })()`);
  check("卡片渲染多项目列表", after, after.rows >= 3);

  if (process.env.SHOT) {
    const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(process.env.SHOT, Buffer.from(shot.result.data, "base64"));
    console.log("截图已保存:", process.env.SHOT);
  }

  check("无 JS 控制台错误", logs, logs.length === 0);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  ws.close(); chrome.kill();
  if (backup !== null) { try { fs.writeFileSync(STATE, backup, "utf8"); console.log("已恢复测试前 state.json"); } catch (e) { console.error("恢复 state.json 失败:", e.message); } }
  process.exit(pass === results.length ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
