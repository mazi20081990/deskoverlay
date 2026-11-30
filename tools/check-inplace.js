// 原地切换专项检查（2026-11-27）：NAS/知识库/桌面收纳/基金管家 四模块不弹层，
// 点卡片像切标签一样原地换画面 —— 网格隐藏、模块页淡入、标签条出现。
// 流程：点任务栏 NAS 入口 → 验证网格隐藏/页可见/标签高亮 → 标签条切知识库 →
//       点「桌面」切回 → 网格恢复 → Esc 再开再关 → 刷新持久化（停在 NAS 页）。
const { execFile } = require("child_process");
const http = require("http");

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9344;
// 2026-11-30：清掉占用调试端口的残留 headless Chrome —— 否则本脚本会连到
// 上一轮的旧实例，看到旧页面/旧 CSS，产生假失败（已多次踩坑）。
require("./lib/cdp.js").killPort(PORT);

function get(path) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: PORT, path }, (r) => {
      let s = ""; r.on("data", (d) => (s += d)); r.on("end", () => resolve(JSON.parse(s)));
    }).on("error", reject);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  execFile(CHROME, [
    "--headless=new", `--remote-debugging-port=${PORT}`, "--no-first-run", "--no-default-browser-check",
    "--user-data-dir=" + require("os").tmpdir() + "/do-inplace-check", "--window-size=1500,900",
    "about:blank",
  ]);
  let tab;
  for (let i = 0; i < 30; i++) { await sleep(300); try { const t = await get("/json/list"); tab = t.find((x) => x.type === "page"); if (tab) break; } catch (_) {} }
  if (!tab) throw new Error("CDP 未就绪");

  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0;
  const pending = new Map();
  const logs = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      logs.push("EXCEPTION: " + (d.exception?.description || d.exception?.value || d.text) + " @ " + (d.url || "?") + ":" + (d.lineNumber ?? "?"));
    }
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
      logs.push("console.error: " + m.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
    }
  };
  const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  await send("Runtime.enable");

  await send("Page.navigate", { url: "http://localhost:1420/" });
  await sleep(2500);

  const evalJs = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) logs.push("EVAL EXCEPTION: " + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
    return r.result?.result?.value;
  };

  const snap = async () => evalJs(`(() => {
    const page = document.getElementById('module-page');
    const grid = document.getElementById('widget-grid');
    const tabs = document.getElementById('module-tabs');
    const sw = document.getElementById('space-switch');
    return JSON.stringify({
      gridHidden: grid ? grid.hidden : null,
      pageHidden: page ? page.hidden : null,
      pageView: page ? (page.querySelector('.view') ? 'yes' : 'empty') : null,
      tabsHidden: tabs ? tabs.hidden : null,
      activeTab: tabs ? (tabs.querySelector('.mtab.active')?.dataset.mtab || '') : '',
      swHidden: sw ? sw.hidden : null,
    });
  })()`);

  const results = [];
  const check = (name, ok, detail) => { results.push([ok, name, detail || ""]); };

  // 1) 点底部任务栏的 NAS 入口（2026-11-30：NAS 已从桌面卡片改为任务栏入口 tb-nas）
  await evalJs(`document.getElementById('tb-nas').click(); 'ok'`);
  await sleep(800);
  let s = JSON.parse(await snap());
  check("点NAS后网格隐藏", s.gridHidden === true, `gridHidden=${s.gridHidden}`);
  check("点NAS后模块页可见", s.pageHidden === false && s.pageView === "yes", `pageHidden=${s.pageHidden} view=${s.pageView}`);
  check("标签条出现且NAS高亮", s.tabsHidden === false && s.activeTab === "nas", `tabsHidden=${s.tabsHidden} active=${s.activeTab}`);
  check("桌面切换器隐藏", s.swHidden === true, `swHidden=${s.swHidden}`);

  // 2) 标签条原地切到知识库（不经过桌面）
  await evalJs(`document.querySelector('#module-tabs [data-mtab="knowledge"]').click(); 'ok'`);
  await sleep(900);
  s = JSON.parse(await snap());
  check("标签切知识库原地换页", s.pageHidden === false && s.pageView === "yes" && s.activeTab === "knowledge", `active=${s.activeTab} view=${s.pageView}`);

  // 3) 点「桌面」标签切回
  await evalJs(`document.querySelector('#module-tabs [data-mtab="desktop"]').click(); 'ok'`);
  await sleep(800);
  s = JSON.parse(await snap());
  check("点桌面标签切回网格", s.gridHidden === false && s.pageHidden === true && s.tabsHidden === true && s.swHidden === false,
    `gridHidden=${s.gridHidden} pageHidden=${s.pageHidden} tabsHidden=${s.tabsHidden} swHidden=${s.swHidden}`);

  // 4) 再开 NAS → Esc 关闭
  await evalJs(`document.getElementById('tb-nas').click(); 'ok'`);
  await sleep(700);
  await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'ok'`);
  await sleep(500);
  s = JSON.parse(await snap());
  check("Esc关闭模块页", s.gridHidden === false && s.pageHidden === true, `gridHidden=${s.gridHidden} pageHidden=${s.pageHidden}`);

  // 5) 打开 NAS → 刷新 → 应恢复停在 NAS 页（启动恢复 currentModule）
  await evalJs(`document.getElementById('tb-nas').click(); 'ok'`);
  await sleep(900);
  await send("Page.navigate", { url: "http://localhost:1420/" });
  await sleep(2500);
  s = JSON.parse(await snap());
  check("刷新后恢复NAS页", s.pageHidden === false && s.activeTab === "nas" && s.gridHidden === true,
    `pageHidden=${s.pageHidden} active=${s.activeTab} gridHidden=${s.gridHidden}`);

  // 收尾：切回桌面，给用户留干净默认态
  await evalJs(`document.querySelector('#module-tabs [data-mtab="desktop"]').click(); 'ok'`);
  await sleep(500);

  let fail = 0;
  for (const [ok, name, detail] of results) {
    console.log(ok ? "PASS" : "FAIL", name, detail);
    if (!ok) fail++;
  }
  if (logs.length) { console.log("---- 控制台问题 ----"); logs.forEach((l) => console.log(l)); fail++; }
  else console.log("PASS 无控制台错误");
  ws.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
