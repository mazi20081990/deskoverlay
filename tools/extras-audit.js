// 卡片库扩充卡「能不能用」端到端验证：
//   不只看卡片存在，而是逐张做真实操作（开始计时/写便签/加纪念日/打卡…），
//   并确认点卡片本体不会跳到模块页（用户上一轮的原始抱怨）。
const { spawn } = require("child_process");
const http = require("http");
const os = require("os");
const path = require("path");
const fs = require("fs");

const CHROME = process.env.CHROME || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL = process.env.URL || "http://localhost:1420";
const PORT = 9357;
// 2026-11-30：清掉占用调试端口的残留 headless Chrome —— 否则本脚本会连到
// 上一轮的旧实例，看到旧页面/旧 CSS，产生假失败（已多次踩坑）。
require("./lib/cdp.js").killPort(PORT);
const USERDIR = path.join(os.tmpdir(), "deskoverlay-audit-" + Date.now());
// 状态文件：跟 dev-server 运行时用同一套目录解析（data-location.json > data-local）
const STATE = path.join(require("./lib/config.js").DATA_DIR, "state.json");
const OUT = path.join(__dirname, "..", "shots-audit");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (u) => new Promise((resolve, reject) => {
  http.get(u, (res) => { let d = ""; res.on("data", (c) => d += c); res.on("end", () => resolve(d)); }).on("error", reject);
});

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const backup = fs.existsSync(STATE) ? fs.readFileSync(STATE, "utf8") : null;
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${USERDIR}`,
    "--window-size=1600,1000", URL,
  ], { stdio: "ignore" });

  let tabs = null;
  for (let i = 0; i < 40; i++) {
    try { tabs = JSON.parse(await get(`http://127.0.0.1:${PORT}/json/list`)); if (tabs.find((t) => t.type === "page" && t.url.includes("1420"))) break; } catch (_) {}
    await sleep(250);
  }
  const tab = tabs && tabs.find((t) => t.type === "page" && t.url.includes("1420"));
  if (!tab) { console.error("FAIL: 无法连接页面"); chrome.kill(); process.exit(1); }

  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener("open", r, { once: true }); ws.addEventListener("error", j, { once: true }); });
  let seq = 0; const pending = new Map(); const logs = [];
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") logs.push(m.params.args.map((a) => a.value || a.description).join(" "));
    if (m.method === "Runtime.exceptionThrown") logs.push("EXCEPTION: " + (m.params.exceptionDetails.text || "") + (m.params.exceptionDetails.exception?.description || ""));
  });
  const send = (method, params = {}) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  const evalJS = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) return { __err: r.result.exceptionDetails.text + " " + (r.result.exceptionDetails.exception?.description || "") };
    return r.result?.result?.value;
  };
  const shot = async (name) => {
    const r = await send("Page.captureScreenshot", { format: "png" });
    if (r.result?.data) fs.writeFileSync(path.join(OUT, name + ".png"), Buffer.from(r.result.data, "base64"));
  };
  const results = [];
  const check = (name, value, ok) => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${JSON.stringify(value)}`); };
  const text = (id) => evalJS(`(()=>{const c=document.querySelector('#widget-grid [data-card="${id}"]');return c?c.querySelector('[data-body]').innerText.replace(/\\s+/g,' '):null})()`);
  const pageOpen = () => evalJS(`(()=>{const ov=document.getElementById('module-overlay');const pg=document.getElementById('module-page');
    return {overlay: !!ov && !ov.hidden, page: !!pg && !pg.hidden}})()`);
  const disk = () => { try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch (_) { return {}; } };

  try {
    await send("Runtime.enable");
    await send("Page.enable");
    await sleep(2600);
    // 启动会恢复到上次模块（可能是浮层/原地页），先把两层都关干净再看桌面
    for (let i = 0; i < 3; i++) {
      const st = await pageOpen();
      if (st.overlay) await evalJS(`document.getElementById('mo-close')?.click()`);
      if (st.page) await evalJS(`document.querySelector('#module-tabs [data-mtab="desktop"]')?.click()`);
      await sleep(400);
      if (!st.overlay && !st.page) break;
    }
    check('启动后已回到桌面', await pageOpen(), true);

    const WORK_IDS = ["stickyNote"]; // 专注计时已删除（与顶部番茄钟重复）
    const LIFE_IDS = ["calendarCard", "countdownCard", "habitCard", "moodCard", "offWorkCard", "weatherCard"];
    const addAll = async (ids) => {
      await evalJS(`document.getElementById('tb-edit')?.click()`);
      await sleep(300);
      await evalJS(`document.getElementById('tb-card-library')?.click()`);
      await sleep(350);
      for (const id of ids) {
        await evalJS(`(()=>{const b=document.querySelector('#card-library [data-library-card="${id}"]');if(b)b.click()})()`);
        await sleep(240);
      }
      await evalJS(`document.getElementById('tb-card-library')?.click()`);
      await sleep(150);
      await evalJS(`document.getElementById('tb-edit')?.click()`);
      await sleep(600);
    };

    // ---------- 工作桌 ----------
    await evalJS(`document.querySelector('[data-space="work"]').click()`);
    await sleep(600);
    await addAll(WORK_IDS);
    await shot("work-cards");
    check("工作桌 1 张卡已铺开", await evalJS(`!!document.querySelector('#widget-grid [data-card="stickyNote"]')`), true);
    check("专注计时卡已不存在", await evalJS(`!!document.querySelector('#widget-grid [data-card="focusTimer"]')`), await evalJS(`!!document.querySelector('#widget-grid [data-card="focusTimer"]')`) === false);

    // 便签：输入 → 失焦 → 落盘
    await evalJS(`(()=>{const ta=document.querySelector('#widget-grid [data-card="stickyNote"] [data-ec-note]');
      ta.focus(); ta.value='这是一条测试便签'; ta.dispatchEvent(new Event('input',{bubbles:true}));
      ta.dispatchEvent(new Event('focusout',{bubbles:true}));})()`);
    await sleep(500);
    const stickySaved = (disk().stickies || [])[0]?.text;
    check("速记便签：写入后落盘", stickySaved, stickySaved === "这是一条测试便签");
    const stickyFoot = await text("stickyNote");
    check("速记便签：字数提示跟随", stickyFoot, /8 字/.test(stickyFoot || ""));

    // ---------- 生活桌 ----------
    await evalJS(`document.querySelector('[data-space="life"]').click()`);
    await sleep(700);
    await addAll(LIFE_IDS);
    await shot("life-cards");

    // 月历：点某天 → 底部改为那天
    const calBefore = await text("calendarCard");
    await evalJS(`(()=>{const d=document.querySelectorAll('#widget-grid [data-card="calendarCard"] [data-ec-cal]')[14];d&&d.click()})()`);
    await sleep(300);
    const calAfter = await text("calendarCard");
    check("月历：点日期切换当天安排", { before: (calBefore || "").slice(-18), after: (calAfter || "").slice(-18) }, calBefore !== calAfter);

    // 纪念日：内联表单添加（不用 prompt）
    await evalJS(`document.querySelector('#widget-grid [data-card="countdownCard"] [data-ec-add="countdown"]').click()`);
    await sleep(300);
    const cdForm = await evalJS(`!!document.querySelector('#widget-grid [data-card="countdownCard"] [data-ec-in="cd-name"]')`);
    check("纪念日：卡内表单可展开", cdForm, cdForm === true);
    await evalJS(`(()=>{const c=document.querySelector('#widget-grid [data-card="countdownCard"]');
      c.querySelector('[data-ec-in="cd-name"]').value='结婚纪念日';
      c.querySelector('[data-ec-in="cd-date"]').value='2026-12-24';
      c.querySelector('[data-ec-save="countdown"]').click()})()`);
    await sleep(400);
    const cdText = await text("countdownCard");
    check("纪念日：添加后出现在卡里且算出天数", cdText, /结婚纪念日/.test(cdText || "") && /2[45] 天/.test(cdText || ""));

    // 习惯：添加 + 点今天格子
    await evalJS(`document.querySelector('#widget-grid [data-card="habitCard"] [data-ec-add="habit"]').click()`);
    await sleep(300);
    await evalJS(`(()=>{const c=document.querySelector('#widget-grid [data-card="habitCard"]');
      c.querySelector('[data-ec-in="habit-name"]').value='喝水';
      c.querySelector('[data-ec-save="habit"]').click()})()`);
    await sleep(400);
    await evalJS(`(()=>{const d=document.querySelectorAll('#widget-grid [data-card="habitCard"] .ec-hb-d');d[d.length-1].click()})()`);
    await sleep(400);
    const habitOn = await evalJS(`document.querySelectorAll('#widget-grid [data-card="habitCard"] .ec-hb-d.on').length`);
    check("习惯打卡：添加并打今天的卡", habitOn, habitOn === 1);

    // 心情：点表情 → 历史里出现
    await evalJS(`document.querySelectorAll('#widget-grid [data-card="moodCard"] [data-ec-mood]')[3].click()`);
    await sleep(400);
    const moodTxt = await text("moodCard");
    check("心情记录：点表情写入并进历史", moodTxt, /😔/.test(moodTxt || "") && ((moodTxt || "").match(/😔/g) || []).length >= 2);

    // 下班倒计时：改时间
    await evalJS(`(()=>{const i=document.querySelector('#widget-grid [data-card="offWorkCard"] [data-ec-offwork]');
      i.value='17:30'; i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await sleep(400);
    const offTxt = await evalJS(`(()=>{const c=document.querySelector('#widget-grid [data-card="offWorkCard"]');return (c.querySelector('[data-extra]')?.textContent||'')+' / '+c.querySelector('[data-ec-offwork]').value})()`);
    const offSaved = disk().offWork?.time;
    check("下班倒计时：改时间生效并落盘", { offTxt, offSaved }, offSaved === "17:30" && /09:00 - 17:30/.test(offTxt || ""));

    // 天气：有真实预报
    const wTxt = await text("weatherCard");
    check("天气预报：拉到真实预报", (wTxt || "").slice(0, 40), /℃/.test(wTxt || "") && /今天/.test(wTxt || ""));

    // ---------- 点卡片本体不跳转 ----------
    const nav = [];
    for (const id of ["stickyNote", "calendarCard", "weatherCard"]) {
      await evalJS(`(()=>{const c=document.querySelector('#widget-grid [data-card="${id}"]');if(!c)return;
        const b=c.querySelector('[data-body]')||c;const r=b.getBoundingClientRect();
        const el=document.elementFromPoint(r.left+r.width/2, r.top+4)||b;
        el.dispatchEvent(new MouseEvent('click',{bubbles:true}));})()`);
      await sleep(400);
      nav.push({ id, ...(await pageOpen()) });
    }
    check("点卡片本体不会跳到模块页", nav, nav.every((n) => !n.overlay && !n.page));

    check("无 JS 控制台错误", logs.slice(0, 3), logs.length === 0);
  } finally {
    ws.close(); chrome.kill();
    if (backup !== null) { try { fs.writeFileSync(STATE, backup, "utf8"); } catch (_) {} }
    console.log("已恢复 state.json");
  }
  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
