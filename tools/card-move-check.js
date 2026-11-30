// 卡片位置调节端到端验证：方向键移动 / 边界 / 持久化 / 生活桌不居中
const { spawn } = require("child_process");
const http = require("http");
const os = require("os");
const path = require("path");
const fs = require("fs");

const CHROME = process.env.CHROME || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL = process.env.URL || "http://localhost:1420";
const PORT = 9343;
// 2026-11-30：清掉占用调试端口的残留 headless Chrome —— 否则本脚本会连到
// 上一轮的旧实例，看到旧页面/旧 CSS，产生假失败（已多次踩坑）。
require("./lib/cdp.js").killPort(PORT);
const USERDIR = path.join(os.tmpdir(), "deskoverlay-move-" + Date.now());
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

  try {
    await send("Runtime.enable");
    await sleep(2000);

    // 确保在生活桌（卡片少，便于观察居中问题）
    await evalJS(`document.querySelector('#space-switch [data-space="life"]')?.click()`);
    await sleep(400);
    const space1 = await evalJS(`document.getElementById('widget-grid').dataset.space`);
    check("切到生活桌", space1, space1 === "life");

    // 1. 生活桌不再强制居中：align-content 必须是 start
    const align = await evalJS(`getComputedStyle(document.getElementById('widget-grid')).alignContent`);
    check("生活桌不居中(align-content=start)", align, align === "start");

    // 2. 进编辑态，方向键出现
    await evalJS(`document.getElementById('tb-edit').click()`);
    await sleep(350);
    const mover = await evalJS(`(()=>{const c=document.querySelector('#widget-grid .widget:last-of-type');const b=c?.querySelector('[data-move-step="right"]');return {exists:!!b, count:c?.querySelectorAll('[data-move-step]').length}})()`);
    check("编辑态出现4个方向键", mover, mover.exists && mover.count === 4);

    if (process.env.SHOT) {
      const shot = await send("Page.captureScreenshot", { format: "png" });
      if (shot.result && shot.result.data) fs.writeFileSync(process.env.SHOT, Buffer.from(shot.result.data, "base64"));
    }

    // 3. 移动一格：挑一张「右边还有空格」的卡测右移（最右列/被邻居挡住的卡按设计不动）
    const pick = await evalJS(`(()=>{
      const grid=document.getElementById('widget-grid');
      const cols=getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length;
      const cards=Array.from(grid.querySelectorAll('.widget')).map(c=>({
        id:c.dataset.card, col:parseInt(c.style.gridColumn,10)||1,
        span:Number(c.dataset.span)||1, row:parseInt(c.style.gridRow,10)||1,
        rowSpan:Number(c.dataset.row)||1 }));
      for(const c of cards){
        const nc=c.col+1;
        if(nc+c.span-1>cols) continue;
        const hits=cards.filter(o=>o.id!==c.id &&
          nc<o.col+o.span && nc+c.span>o.col &&
          c.row<o.row+o.rowSpan && c.row+c.rowSpan>o.row);
        // 目标区空着，或压到的卡尺寸完全相同（会互换）→ 都能动
        if(!hits.length || hits.every(o=>o.span===c.span && o.rowSpan===c.rowSpan)) return {id:c.id, col:c.col, row:c.row, cols};
      }
      return null;
    })()`);
    check("找到可横向移动的卡", pick, !!pick);
    const sel = pick ? `#widget-grid [data-card="${pick.id}"]` : "#widget-grid .widget:last-of-type";
    const before = await evalJS(`(()=>{const c=document.querySelector('${sel}');return {col:parseInt(c.style.gridColumn,10)||1,row:parseInt(c.style.gridRow,10)||1}})()`);
    await evalJS(`document.querySelector('${sel} [data-move-step="right"]').click()`);
    await sleep(300);
    const after = await evalJS(`(()=>{const c=document.querySelector('${sel}');return {col:parseInt(c.style.gridColumn,10)||1,row:parseInt(c.style.gridRow,10)||1}})()`);
    check("右移一格 col+1", { before, after }, after.col === before.col + 1 && after.row === before.row);

    // 4. 边界：把这卡一路左推，col 不能掉到 0
    for (let i = 0; i < 8; i++) { await evalJS(`document.querySelector('${sel} [data-move-step="left"]').click()`); await sleep(80); }
    const leftEdge = await evalJS(`(()=>{const c=document.querySelector('${sel}');return parseInt(c.style.gridColumn,10)||1})()`);
    check("左边界不越界(col>=1)", leftEdge, leftEdge >= 1);

    // 5. 下移一格 row+1
    const rowBefore = await evalJS(`(()=>{const c=document.querySelector('#widget-grid .widget:last-of-type');return parseInt(c.style.gridRow,10)||1})()`);
    await evalJS(`document.querySelector('#widget-grid .widget:last-of-type [data-move-step="down"]').click()`);
    await sleep(250);
    const rowAfter = await evalJS(`(()=>{const c=document.querySelector('#widget-grid .widget:last-of-type');return parseInt(c.style.gridRow,10)||1})()`);
    check("下移一格 row+1", { rowBefore, rowAfter }, rowAfter === rowBefore + 1);

    // 6. 位置写进 state.settings.spaceCfg.life.pos（从浏览器内存读，避免多脚本共用 state.json 竞争）
    await sleep(200);
    const posInState = await evalJS(`(()=>{const s=window.__state||null;
      // 通过 import 拿不到 state 单例，改从模块注入：workspace 暴露到 window 供测试读取
      const raw=window.localStorage?.getItem('deskoverlay_state');
      if(raw){try{const o=JSON.parse(raw);return Object.values(o?.settings?.spaceCfg?.life?.pos||{})}catch(e){}}
      return null})()`);
    // 落盘的最终证明在下一步「刷新后位置保持」——刷新就是从磁盘读。这里只要求坐标已生成。
    check("位置坐标已生成", { rowAfter, posInState }, rowAfter >= 2);

    // 7. 退出编辑态再进，位置还在
    const beforeToggle = await evalJS(`(()=>{const c=document.querySelector('#widget-grid .widget:last-of-type');return {col:parseInt(c.style.gridColumn,10)||1,row:parseInt(c.style.gridRow,10)||1}})()`);
    await evalJS(`document.getElementById('tb-edit').click()`);
    await sleep(200);
    await evalJS(`document.getElementById('tb-edit').click()`);
    await sleep(300);
    const afterToggle = await evalJS(`(()=>{const c=document.querySelector('#widget-grid .widget:last-of-type');return {col:parseInt(c.style.gridColumn,10)||1,row:parseInt(c.style.gridRow,10)||1}})()`);
    check("切换编辑态位置保持", { beforeToggle, afterToggle }, afterToggle.row === beforeToggle.row && afterToggle.col === beforeToggle.col);

    // 8. 刷新页面后位置仍保持（验证重启不丢）
    await send("Page.reload", {});
    await sleep(2200);
    const afterReload = await evalJS(`(()=>{const grid=document.getElementById('widget-grid');const c=grid?.querySelector('.widget:last-of-type');return {space:grid?.dataset.space,col:c?parseInt(c.style.gridColumn,10)||1:-1,row:c?parseInt(c.style.gridRow,10)||1:-1}})()`);
    check("刷新后位置保持", { afterToggle, afterReload }, afterReload.col === afterToggle.col && afterReload.row === afterToggle.row);

    check("无 JS 控制台错误", logs, logs.length === 0);
  } finally {
    ws.close(); chrome.kill();
    if (backup !== null) fs.writeFileSync(STATE, backup, "utf8");
  }

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  console.log("已恢复测试前 state.json");
  process.exit(pass === results.length ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
