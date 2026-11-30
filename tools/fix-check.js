// 第三轮反馈验证：待办/专注胶囊重复、世界时钟选择、桌面收纳点击、广播剧内容量、专注计时卡删除。
// 用法：先启动 node tools/dev-server.js，再 node tools/fix-check.js
const { spawn } = require("child_process");
const http = require("http");
const os = require("os");
const path = require("path");

const CHROME = process.env.CHROME || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL = process.env.URL || "http://localhost:1420";
const PORT = 9337;
// 2026-11-30：清掉占用调试端口的残留 headless Chrome —— 否则本脚本会连到
// 上一轮的旧实例，看到旧页面/旧 CSS，产生假失败（已多次踩坑）。
require("./lib/cdp.js").killPort(PORT);
const USERDIR = path.join(os.tmpdir(), "deskoverlay-fix-" + Date.now());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function get(u) { return new Promise((resolve, reject) => {
  http.get(u, (res) => { let d = ""; res.on("data", (c) => d += c); res.on("end", () => resolve(d)); }).on("error", reject);
}); }

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = typeof want === "function" ? want(got) : JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}\n      实际: ${JSON.stringify(got)}`); }
}

async function main() {
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${USERDIR}`,
    "--window-size=1500,950", URL,
  ], { stdio: "ignore" });

  let tabs = null;
  for (let i = 0; i < 40; i++) {
    try { tabs = JSON.parse(await get(`http://127.0.0.1:${PORT}/json/list`)); if (tabs.find((t) => t.type === "page" && t.url.includes("1420"))) break; }
    catch (_) {}
    await sleep(250);
  }
  const tab = tabs && tabs.find((t) => t.type === "page" && t.url.includes("1420"));
  if (!tab) { console.error("FAIL: 无法连接 Chrome"); chrome.kill(); process.exit(1); }

  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener("open", r, { once: true }); ws.addEventListener("error", j, { once: true }); });
  let seq = 0;
  const pending = new Map();
  const logs = [];
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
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
  await sleep(2600);

  // 关掉启动恢复的模块/浮层，回到桌面
  for (let i = 0; i < 3; i++) {
    const st = await evalJS(`(()=>{const ov=document.getElementById('module-overlay');const pg=document.getElementById('module-page');return {ov:!!ov&&!ov.hidden,pg:!!pg&&!pg.hidden}})()`);
    if (st.ov) await evalJS(`document.getElementById('mo-close')?.click()`);
    if (st.pg) await evalJS(`document.querySelector('#module-tabs [data-mtab="desktop"]')?.click()`);
    await sleep(350);
    if (!st.ov && !st.pg) break;
  }

  console.log("\n== 1. 顶部胶囊：专注不再重复 ==");
  check("#mc-focus 已删除", await evalJS(`!!document.getElementById('mc-focus')`), false);
  check("番茄钟胶囊仍在", await evalJS(`!!document.getElementById('mc-pomo')`), true);
  check("待办胶囊已删除（与待办事项卡重复）", await evalJS(`!!document.getElementById('mc-todo')`), false);
  check("待办事项卡仍在", await evalJS(`!!document.querySelector('#widget-grid [data-card="tasks"]')`), true);

  console.log("\n== 2. 世界时钟：点开是选择，不是直接变 ==");
  const before = await evalJS(`document.querySelector('#mc-world [data-val]')?.textContent`);
  await evalJS(`document.getElementById('mc-world').click()`);
  await sleep(250);
  check("弹出城市菜单", await evalJS(`!!document.querySelector('.mc-world-pop')`), true);
  check("城市数量 ≥ 10", await evalJS(`document.querySelectorAll('.mc-world-pop .mwp-item').length`), (v) => v >= 10);
  check("点开时数值没变", await evalJS(`document.querySelector('#mc-world [data-val]')?.textContent`), before);
  await evalJS(`[...document.querySelectorAll('.mc-world-pop .mwp-item')].find(b=>b.dataset.city==='伦敦')?.click()`);
  await sleep(350);
  check("选完菜单关闭", await evalJS(`!!document.querySelector('.mc-world-pop')`), false);
  check("胶囊切到伦敦", await evalJS(`document.querySelector('#mc-world [data-val]')?.textContent`), (v) => /伦敦/.test(v || ""));
  check("选择已落盘", await evalJS(`(async()=>{const m=await import('/js/state.js');return m.state.settings.worldCity})()`), "伦敦");

  // 测试选择不留档：还原成默认（下次打开仍是北京）
  await evalJS(`(async()=>{const m=await import('/js/state.js');delete m.state.settings.worldCity;m.saveStateNow();})()`);
  await sleep(300);

  console.log("\n== 3. 卡片库：专注计时卡已移除 ==");
  await evalJS(`document.querySelector('#space-switch [data-space="work"]')?.click()`);
  await sleep(600);
  await evalJS(`document.getElementById('tb-edit')?.click()`);
  await sleep(300);
  await evalJS(`document.getElementById('tb-card-library')?.click()`);
  await sleep(400);
  const libText = await evalJS(`document.getElementById('card-library')?.innerText || ""`);
  check("卡片库不含「专注计时」", /专注计时/.test(libText), false);
  check("卡片库仍有「速记便签」", /速记便签/.test(libText), true);
  check("桌面无 focusTimer 卡", await evalJS(`!!document.querySelector('#widget-grid [data-card="focusTimer"]')`), false);
  await evalJS(`document.getElementById('tb-edit')?.click()`);
  await sleep(300);

  console.log("\n== 4. 桌面收纳：文件/文件夹可以点击打开 ==");
  // 拦截 open_file，避免测试真的弹资源管理器
  await evalJS(`(()=>{window.__of=[];const of=window.fetch;
    window.fetch=async(...a)=>{const b=a[1]&&a[1].body?String(a[1].body):"";
      if(b.includes('"open_file"')){window.__of.push(JSON.parse(b));return new Response(JSON.stringify({ok:true,result:true}),{status:200,headers:{'Content-Type':'application/json'}});}
      return of(...a);};})()`);
  await evalJS(`document.getElementById('tb-deskorganize')?.click()`);
  await sleep(1600);
  const fileCount = await evalJS(`document.querySelectorAll('.rz-desk [data-file]').length`);
  check("桌面收纳扫到文件", fileCount, (v) => v > 0);

  const nodeSame = await evalJS(`(()=>{const n=document.querySelector('.rz-desk [data-file]');if(!n)return 'no-node';
    window.__ref=n;const r=n.getBoundingClientRect();
    const o={bubbles:true,clientX:r.left+8,clientY:r.top+8,pointerId:1,button:0};
    n.dispatchEvent(new PointerEvent('pointerdown',o));n.dispatchEvent(new PointerEvent('pointerup',o));
    return {same:document.querySelector('.rz-desk [data-file]')===n, sel:n.classList.contains('sel')};})()`);
  check("点选不重建图标节点（双击才可能生效）", nodeSame, (v) => v && v.same === true && v.sel === true);

  // 第二次点击 = 双击 → 打开
  await evalJS(`(()=>{const n=window.__ref;const r=n.getBoundingClientRect();
    const o={bubbles:true,clientX:r.left+8,clientY:r.top+8,pointerId:1,button:0};
    n.dispatchEvent(new PointerEvent('pointerdown',o));n.dispatchEvent(new PointerEvent('pointerup',o));})()`);
  await sleep(500);
  check("双击文件触发 open_file", await evalJS(`window.__of.length`), (v) => v >= 1);
  check("open_file 带文件名", await evalJS(`window.__of[0]?.args?.name || ""`), (v) => !!v);

  // 右键菜单有「打开」
  await evalJS(`(()=>{const n=window.__ref;const r=n.getBoundingClientRect();
    n.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:r.left+8,clientY:r.top+8}));})()`);
  await sleep(250);
  check("右键菜单有「打开」", await evalJS(`[...document.querySelectorAll('.file-menu button')].some(b=>b.textContent.trim()==='打开')`), true);
  await evalJS(`document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`);

  console.log("\n== 5. 广播剧：不再只有 3 条 ==");
  // 真实 UI：先回桌面（上一步停在桌面收纳模块页），再切生活桌 → 音乐卡 → 电台 → 广播剧
  await evalJS(`document.querySelector('#module-tabs [data-mtab="desktop"]')?.click()`);
  await sleep(600);
  await evalJS(`document.querySelector('#space-switch [data-space="life"]')?.click()`);
  await sleep(700);
  await evalJS(`document.querySelector('#widget-grid [data-card="music"] [data-mt="radio"]')?.click()`);
  await sleep(900);
  await evalJS(`document.querySelector('[data-rd="drama"]')?.click()`);
  await sleep(5000);
  const rows = await evalJS(`[...document.querySelectorAll('.radio-row')].map(r=>r.querySelector('.radio-title')?.textContent||'')`);
  console.log("     广播剧行数：", rows.length, "| 前四：", rows.slice(0, 4).join(" / "));
  check("广播剧列表 ≥ 8 行", rows.length, (v) => v >= 8);
  const shows = await evalJS(`[...document.querySelectorAll('.radio-row .radio-show')].map(s=>s.textContent.split(' · ')[0])`);
  check("节目不止一档（无单档刷屏）", new Set(shows).size, (v) => v >= 5);

  check("全程无 JS 报错", logs.filter((l) => !/favicon|net::ERR/.test(l)), (v) => v.length === 0);
  if (logs.length) console.log("     日志：", logs.slice(0, 6));

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  ws.close();
  chrome.kill();
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
