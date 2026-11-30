// 双桌面专项检查：控制台错误详情 + 两张桌面卡片数 + 点击切换验证
const { execFile } = require("child_process");
const http = require("http");

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9333;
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
    "--user-data-dir=" + require("os").tmpdir() + "/do-space-check", "--window-size=1500,900",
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

  const countWork = await evalJs(`document.querySelectorAll('#widget-grid .widget').length`);
  const workCards = await evalJs(`Array.from(document.querySelectorAll('#widget-grid .widget')).map(c => c.dataset.card).join(',')`);
  const switcherOn = await evalJs(`!!document.getElementById('space-switch')`);

  // 点击「生活」
  await evalJs(`document.querySelector('#space-switch [data-space="life"]').click(); 'ok'`);
  await sleep(900);
  const countLife = await evalJs(`document.querySelectorAll('#widget-grid .widget').length`);
  const lifeCards = await evalJs(`Array.from(document.querySelectorAll('#widget-grid .widget')).map(c => c.dataset.card).join(',')`);
  const lifeActive = await evalJs(`document.querySelector('#space-switch [data-space="life"]').classList.contains('active')`);

  // 点击「工作」切回
  await evalJs(`document.querySelector('#space-switch [data-space="work"]').click(); 'ok'`);
  await sleep(900);
  const backCount = await evalJs(`document.querySelectorAll('#widget-grid .widget').length`);

  // 再切到生活 → 刷新页面 → 应停留在生活桌面（持久化验证）
  await evalJs(`document.querySelector('#space-switch [data-space="life"]').click(); 'ok'`);
  await sleep(900);
  await send("Page.navigate", { url: "http://localhost:1420/" });
  await sleep(2000);
  const afterReloadCount = await evalJs(`document.querySelectorAll('#widget-grid .widget').length`);
  const afterReloadFirst = await evalJs(`document.querySelector('#widget-grid .widget')?.dataset.card || ''`);
  const lifeActiveAfterReload = await evalJs(`document.querySelector('#space-switch [data-space="life"]').classList.contains('active')`);

  // 切回工作桌面收尾（给用户留干净默认态）
  await evalJs(`document.querySelector('#space-switch [data-space="work"]').click(); 'ok'`);
  await sleep(600);

  console.log("PASS 切换器存在:", switcherOn);
  console.log("工作桌面卡片:", countWork, "→", workCards);
  console.log("点击生活后卡片:", countLife, "→", lifeCards);
  console.log("生活按钮高亮:", lifeActive);
  console.log("切回工作后卡片:", backCount);
  console.log("刷新后仍停留生活桌面:", lifeActiveAfterReload ? "PASS" : "FAIL", "首卡:", afterReloadFirst, "卡数:", afterReloadCount);
  if (logs.length) { console.log("---- 控制台问题 ----"); logs.forEach((l) => console.log(l)); }
  else console.log("PASS 无控制台错误");
  ws.close();
  process.exit(0);
})().catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
