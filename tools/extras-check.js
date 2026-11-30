// 表头胶囊 + 卡片库扩充卡（第二版）回归验证
// 深度操作验证见 tools/extras-audit.js；这里只跑「能进卡片库 → 能添加 → 有内容 → 不跳转」的快速回归。
const { spawn } = require("child_process");
const http = require("http");
const os = require("os");
const path = require("path");
const fs = require("fs");

const CHROME = process.env.CHROME || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL = process.env.URL || "http://localhost:1420";
const PORT = 9355;
// 2026-11-30：清掉占用调试端口的残留 headless Chrome —— 否则本脚本会连到
// 上一轮的旧实例，看到旧页面/旧 CSS，产生假失败（已多次踩坑）。
require("./lib/cdp.js").killPort(PORT);
const USERDIR = path.join(os.tmpdir(), "deskoverlay-extras-" + Date.now());
// 状态文件：跟 dev-server 运行时用同一套目录解析（data-location.json > data-local）
const STATE = path.join(require("./lib/config.js").DATA_DIR, "state.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (u) => new Promise((resolve, reject) => {
  http.get(u, (res) => { let d = ""; res.on("data", (c) => d += c); res.on("end", () => resolve(d)); }).on("error", reject);
});

async function main() {
  const backup = fs.existsSync(STATE) ? fs.readFileSync(STATE, "utf8") : null;
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${USERDIR}`,
    "--window-size=1440,900", URL,
  ], { stdio: "ignore" });

  let tabs = null;
  for (let i = 0; i < 40; i++) {
    try { tabs = JSON.parse(await get(`http://127.0.0.1:${PORT}/json/list`)); if (tabs.find((t) => t.type === "page" && t.url.includes("1420"))) break; } catch (_) {}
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
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") logs.push(m.params.args.map((a) => a.value || a.description).join(" "));
    if (m.method === "Runtime.exceptionThrown") logs.push("EXCEPTION: " + (m.params.exceptionDetails.text || ""));
  });
  const send = (method, params = {}) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  const evalJS = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) return { __err: r.result.exceptionDetails.text };
    return r.result?.result?.value;
  };
  const results = [];
  const check = (name, value, ok) => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${JSON.stringify(value)}`); };

  try {
    await send("Runtime.enable");
    await sleep(2400);
    for (let i = 0; i < 3; i++) {
      const st = await evalJS(`(()=>({o:!document.getElementById('module-overlay').hidden,p:!document.getElementById('module-page').hidden}))()`);
      if (!st.o && !st.p) break;
      if (st.o) await evalJS(`document.getElementById('mo-close')?.click()`);
      if (st.p) await evalJS(`document.querySelector('#module-tabs [data-mtab="desktop"]')?.click()`);
      await sleep(350);
    }

    // 1. 表头胶囊：世界时钟 / 喝水（专注、搜索、久坐、待办已因重复删除）
    const caps = await evalJS(`(()=>{const ids=['mc-world','mc-water'];
      return ids.map(id=>{const e=document.getElementById(id);return {id,ok:!!e,val:e?.querySelector('[data-val]')?.textContent||''}})})()`);
    check("表头2胶囊存在且有数值", caps, caps.every((c) => c.ok) && caps.every((c) => c.val && c.val !== "—"));
    const gone = await evalJS(`['mc-focus','mc-search','mc-sedentary','mc-todo'].filter(id=>!!document.getElementById(id))`);
    check("重复胶囊已删除", gone, Array.isArray(gone) && gone.length === 0);

    // 2. 喝水胶囊：点击 +1
    const w0 = await evalJS(`document.querySelector('#mc-water [data-val]').textContent`);
    await evalJS(`document.getElementById('mc-water').click()`);
    await sleep(250);
    const w1 = await evalJS(`document.querySelector('#mc-water [data-val]').textContent`);
    check("喝水打卡+1", { w0, w1 }, w1 !== w0 && /杯/.test(w1));

    // 4. 世界时钟：点开是菜单（不是点一下就换）
    const g0 = await evalJS(`document.querySelector('#mc-world [data-val]').textContent`);
    await evalJS(`document.getElementById('mc-world').click()`);
    await sleep(250);
    const menu = await evalJS(`!!document.querySelector('.mc-world-pop')`);
    const gMid = await evalJS(`document.querySelector('#mc-world [data-val]').textContent`);
    check("世界时钟：点开弹菜单且数值不变", { g0, gMid, menu }, menu === true && g0 === gMid);
    // 选一个「当前没选中」的城市，避免测试恰好停在东京导致「选了没变化」
    const picked = await evalJS(`(()=>{const b=[...document.querySelectorAll('.mc-world-pop .mwp-item')].find(x=>!x.classList.contains('is-on'));
      if(!b)return '';const n=b.dataset.city;b.click();return n;})()`);
    await sleep(300);
    const g1 = await evalJS(`document.querySelector('#mc-world [data-val]').textContent`);
    check("世界时钟：选城市才变化", { picked, g0, g1 }, !!picked && g1.includes(picked) && g1 !== g0);

    // 5. 工作桌卡片库：只剩 1 张独立扩充卡（专注计时已因与番茄钟重复删除）
    await evalJS(`document.querySelector('[data-space="work"]').click()`);
    await sleep(500);
    await evalJS(`document.getElementById('tb-edit').click()`);
    await sleep(300);
    await evalJS(`document.getElementById('tb-card-library').click()`);
    await sleep(300);
    const lib = await evalJS(`Array.from(document.querySelectorAll('#card-library [data-library-card]')).map(i=>i.querySelector('.card-library__name')?.textContent||'')`);
    check("工作桌扩充卡只有速记便签", lib, lib.includes("速记便签") && !lib.includes("专注计时"));

    // 6. 添加「速记便签」：无 ↗ 按钮、有输入框
    await evalJS(`document.querySelector('#card-library [data-library-card="stickyNote"]').click()`);
    await sleep(450);
    const stickyCheck = await evalJS(`(()=>{const c=document.querySelector('#widget-grid [data-card="stickyNote"]');if(!c)return null;
      return {open:!!c.querySelector('[data-open]'),noOpen:c.hasAttribute('data-no-open'),
        note:!!c.querySelector('.ec-note'),inLib:!!document.querySelector('#card-library [data-library-card="focusTimer"]')}})()`);
    check("速记便签卡：无展开键 + 有输入框", stickyCheck, stickyCheck && !stickyCheck.open && stickyCheck.noOpen && stickyCheck.note);
    check("卡片库已无专注计时", stickyCheck.inLib, stickyCheck.inLib === false);

    // 7. 生活桌卡片库：6 张
    await evalJS(`document.querySelector('[data-space="life"]').click()`);
    await sleep(500);
    await evalJS(`document.getElementById('tb-card-library').click()`);
    await sleep(300);
    const libLife = await evalJS(`Array.from(document.querySelectorAll('#card-library [data-library-card]')).map(i=>i.querySelector('.card-library__name')?.textContent||'')`);
    check("生活桌扩充卡(6)", libLife, ["月历", "纪念日", "习惯打卡", "心情记录", "下班倒计时", "天气预报"].every((n) => libLife.includes(n)));

    // 8. 添加「心情记录」并点表情 → 写盘
    await evalJS(`document.querySelector('#card-library [data-library-card="moodCard"]').click()`);
    await sleep(450);
    await evalJS(`document.querySelector('#widget-grid [data-card="moodCard"] [data-ec-mood]').click()`);
    await sleep(300);
    const moodSaved = (() => { try { const s = JSON.parse(fs.readFileSync(STATE, "utf8")); return Object.keys(s.moodLogs || {}).length > 0; } catch (_) { return false; } })();
    check("心情记录写盘", moodSaved, moodSaved === true);

    // 9. 点卡片本体不打开模块
    const nav = await evalJS(`(()=>{const c=document.querySelector('#widget-grid [data-card="moodCard"]');
      const b=c.querySelector('[data-body]');const r=b.getBoundingClientRect();
      (document.elementFromPoint(r.left+r.width/2,r.top+3)||b).dispatchEvent(new MouseEvent('click',{bubbles:true}));
      return !document.getElementById('module-overlay').hidden})()`);
    check("扩充卡点击不跳模块页", nav, nav === false);

    check("无 JS 控制台错误", logs.slice(0, 2), logs.length === 0);
  } finally {
    ws.close(); chrome.kill();
    if (backup !== null) { try { fs.writeFileSync(STATE, backup, "utf8"); } catch (_) {} }
  }
  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  console.log("已恢复测试前 state.json");
  process.exit(pass === results.length ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
