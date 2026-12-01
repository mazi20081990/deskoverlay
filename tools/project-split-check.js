// 2026-12-01 全局整改验收：三视图独立 / 诗词标题 / 侧栏 / 外设 / 色调 / 顶栏按钮
const { execFile } = require("child_process");
const http = require("http");
const path = require("path");
const os = require("os");

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9349;
require("./lib/cdp.js").killPort(PORT);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function get(p) { return new Promise((resolve, reject) => {
  http.get({ host: "127.0.0.1", port: PORT, path: p }, (r) => {
    let s = ""; r.on("data", (d) => (s += d)); r.on("end", () => resolve(JSON.parse(s)));
  }).on("error", reject);
}); }
const results = [];
const check = (name, value, ok) => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${JSON.stringify(value)}`); };

(async () => {
  execFile(CHROME, [
    "--headless=new", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, "--user-data-dir=" + path.join(os.tmpdir(), "do-split-check"),
    "--window-size=1500,940", "--hide-scrollbars", "http://localhost:1420/",
  ]);
  let tab;
  for (let i = 0; i < 40; i++) { await sleep(300); try { const t = await get("/json/list"); tab = t.find((x) => x.type === "page" && x.url.includes("1420")); if (tab) break; } catch (_) {} }
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0; const pending = new Map(); const errors = [];
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.text); };
  const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  const evJS = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); return r.result?.result?.value; };
  await send("Runtime.enable"); await sleep(3000);

  const chrome = await evJS(`(() => ({
    rail: !!document.querySelector('.gd-rail__upgrade'),
    periph: !!document.getElementById('tb-periph'),
    accent: getComputedStyle(document.documentElement).getPropertyValue('--gd-accent').trim(),
    tabs: [...document.querySelectorAll('#module-tabs [data-mtab]')].map(e=>e.dataset.mtab),
    topbar: [...document.querySelectorAll('.main-clock > [id]')].map(e => ({ id: e.id, h: Math.round(e.getBoundingClientRect().height), cur: getComputedStyle(e).cursor }))
  }))()`);
  check("左下本地工作台卡片已删", chrome.rail, chrome.rail === false);
  check("外设状态胶囊已删", chrome.periph, chrome.periph === false);
  check("主色为淡蓝", chrome.accent, chrome.accent === "#2f7fe0");
  check("三个项目页标签齐全", chrome.tabs, ["project", "projectDocs", "projectProgress"].every((x) => chrome.tabs.includes(x)));
  check("顶栏按钮高度统一且可点", chrome.topbar, chrome.topbar.filter((x) => x.h > 10).length >= 5 && chrome.topbar.filter((x) => x.h > 10).every((x) => x.h === chrome.topbar[0].h && x.cur === "pointer"));

  for (const [id, expr, name] of [
    ["project", `!!document.querySelector('.pj2ai-workspace.is-checklist-only') && !document.querySelector('.pj2ai-localfile')`, "清单页只显示清单"],
    ["projectDocs", `!!document.querySelector('.pj2ai-workspace:not(.is-checklist-only)') && document.querySelectorAll('.pj2ai-localfile').length > 0`, "资料对比页显示双栏"],
    ["projectProgress", `!!document.querySelector('.pjp-gauge') && document.querySelectorAll('.pjp-stage').length > 0`, "进度页显示统计图表"],
  ]) {
    await evJS(`document.querySelector('#module-tabs [data-mtab="${id}"]')?.click()`); await sleep(1200);
    const v = await evJS(expr); check(name, v, v === true);
  }
  const noOld = await evJS(`!document.querySelector('.pj2-columns')`);
  check("AI 模式下旧摘要区已移除", noOld, noOld === true);

  const back = await evJS(`(() => { const e = document.querySelector('.view-back'); return e ? { text: e.textContent.trim(), h: Math.round(e.getBoundingClientRect().height) } : null; })()`);
  check("模块页有返回桌面按钮", back, !!back && back.text.includes("返回桌面") && back.h >= 24);
  await evJS(`document.querySelector('.view-back')?.click()`); await sleep(700);
  const backOk = await evJS(`document.getElementById('module-page').hidden && !document.getElementById('widget-grid').hidden`);
  check("返回按钮可回到桌面", backOk, backOk === true);

  await evJS(`document.querySelector('#module-tabs [data-mtab=desktop]')?.click()`); await sleep(500);
  await evJS(`document.querySelector('[data-space=life]')?.click()`); await sleep(900);
  const poem = await evJS(`(() => { const e = document.querySelector('.poem-title'); return e ? { text: e.textContent.trim(), ws: getComputedStyle(e).whiteSpace, clip: e.scrollWidth > e.clientWidth + 2 } : null; })()`);
  check("每日诗词标题不裁切", poem, poem && poem.ws === "normal" && poem.clip === false);
  check("无 JS 异常", errors, errors.length === 0);

  const pass = results.filter(Boolean).length;
  console.log(`\n${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
