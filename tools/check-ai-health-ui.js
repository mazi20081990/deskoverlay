// AI 接口体检：端到端 UI 验证（顶栏胶囊 + 知识库检测按钮 + 发问拦截）
const { execFile } = require("child_process");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9341;
require("./lib/cdp.js").killPort(PORT);
const OUT_DIR = "C:/Users/mazi2/WorkBuddy/2026-11-26-11-51-28";
// ⚠ 本测试会往界面写入假 Key 并点「检测连接」，结论会落盘到 state.json。
//    不备份恢复的话，跑一次就把用户的真实健康状态改成 auth_failed ——
//    下次跑断言必然失败，用户界面还会一直显示红色的假异常。
const STATE = path.join(require("./lib/config.js").DATA_DIR, "state.json");
const STATE_BACKUP = fs.existsSync(STATE) ? fs.readFileSync(STATE, "utf8") : null;
const restoreState = () => {
  if (STATE_BACKUP !== null) { try { fs.writeFileSync(STATE, STATE_BACKUP, "utf8"); } catch (_) {} }
};

function get(p) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: PORT, path: p }, (r) => {
      let s = ""; r.on("data", (d) => (s += d)); r.on("end", () => resolve(JSON.parse(s)));
    }).on("error", reject);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  execFile(CHROME, [
    "--headless=new", `--remote-debugging-port=${PORT}`, "--no-first-run", "--no-default-browser-check",
    "--user-data-dir=" + path.join(os.tmpdir(), "do-aihealth"),
    "--window-size=1500,940", "--hide-scrollbars", "--no-proxy-server",
    "about:blank",
  ]);
  let tab;
  for (let i = 0; i < 30; i++) {
    await sleep(300);
    try { const t = await get("/json/list"); tab = t.find((x) => x.type === "page"); if (tab) break; } catch (_) {}
  }
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0; const pending = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  const evalJS = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return { __err: r.result.exceptionDetails.text };
    return r.result && r.result.result ? r.result.result.value : undefined;
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: "http://localhost:1420/" });
  await sleep(3200);

  let pass = 0, fail = 0;
  const check = (n, ok, d) => { if (ok) { pass++; console.log("  ✓ " + n); } else { fail++; console.log("  ✗ " + n + (d !== undefined ? "  (" + JSON.stringify(d) + ")" : "")); } };

  // ① 顶栏有「模型状态」胶囊
  const cap = await evalJS(`(() => { const e = document.getElementById('mc-ai'); return e ? { text: e.querySelector('[data-val]')?.textContent, tone: e.dataset.tone, label: e.querySelector('.mce-label')?.textContent } : null; })()`);
  check("① 顶栏存在「模型状态」胶囊", !!cap, cap);
  check("① 胶囊标签正确", cap && cap.label === "模型状态", cap);
  // 初始状态取决于用户当前配置（未配置=idle、已配好=ok、上次探测失败=error），
  // 写死 idle 会导致「用户配好了反而测不过」。只要求落在四种合法状态内。
  check("① 初始 tone 为合法状态", cap && ["idle", "ok", "warning", "error"].includes(cap.tone), cap);

  // ② 点胶囊弹出详情浮层
  await evalJS(`document.getElementById('mc-ai').click()`);
  await sleep(600);
  const pop = await evalJS(`(() => { const p = document.querySelector('.mc-ai-pop'); return p ? { title: p.querySelector('.mai-title')?.textContent, hasBtn: !!p.querySelector('[data-act="recheck"]'), txt: p.textContent.slice(0,120) } : null; })()`);
  check("② 点胶囊弹出详情浮层", !!pop, pop);
  check("② 浮层含「重新检测」按钮", pop && pop.hasBtn, pop);
  await evalJS(`document.querySelector('.mc-ai-pop [data-act="close"]')?.click()`);
  await sleep(300);

  // ③ 知识库模块：进模块页 → 有「检测连接」按钮和状态条
  await evalJS(`document.getElementById('tb-knowledge')?.click()`);
  await sleep(1600);
  const kb = await evalJS(`(() => ({ btn: !!document.getElementById('kb-check'), status: document.getElementById('kb-ai-status')?.textContent || '', cfg: !!document.getElementById('kb-cfg') }))()`);
  check("③ 知识库模块有「检测连接」按钮", kb && kb.btn, kb);

  // ④ 填入假配置 → 点检测 → 状态条应报错（401 之类）
  await evalJS(`document.getElementById('kb-cfg-toggle').click()`);
  await sleep(400);
  await evalJS(`(() => {
    const u = document.getElementById('kb-url'), m = document.getElementById('kb-model'), k = document.getElementById('kb-key');
    u.value = 'https://api.deepseek.com'; m.value = 'deepseek-chat'; k.value = 'sk-definitely-invalid-key-for-test';
    return true;
  })()`);
  await evalJS(`document.getElementById('kb-check').click()`);
  await sleep(6000);
  const kbAfter = await evalJS(`(() => { const e = document.getElementById('kb-ai-status'); return { text: e?.textContent || '', cls: e?.className || '' }; })()`);
  check("④ 假 Key 检测后状态条显示异常", /异常|失效|无效|余额|失败/.test(kbAfter.text), kbAfter);
  check("④ 状态条标红", /is-error/.test(kbAfter.cls), kbAfter);

  // ⑤ 顶栏胶囊同步变红
  const cap2 = await evalJS(`(() => { const e = document.getElementById('mc-ai'); return { tone: e.dataset.tone, text: e.querySelector('[data-val]')?.textContent }; })()`);
  check("⑤ 顶栏胶囊同步为异常态", cap2 && cap2.tone === "error", cap2);

  // ⑥ 拦截生效：此时发问应被直接拦下（不发请求）
  const blocked = await evalJS(`(() => {
    const before = document.querySelectorAll('#kb-chat .kb-msg').length;
    document.getElementById('kb-q').value = '测试拦截';
    document.getElementById('kb-send').click();
    return { before };
  })()`);
  await sleep(1200);
  const after = await evalJS(`(() => ({
    msgs: document.querySelectorAll('#kb-chat .kb-msg').length,
    toast: document.getElementById('do-toast')?.textContent || '',
  }))()`);
  check("⑥ 失效状态下发问被拦下（未产生回答）", after.msgs <= blocked.before + 1, after);
  check("⑥ 提示了接口异常原因", /异常|失效|无效|余额/.test(after.toast), after);

  // ⑦ 截图留证
  const shot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT_DIR, "工作台预览-AI体检.png"), Buffer.from(shot.result.data, "base64"));
  console.log("  · 截图已保存：工作台预览-AI体检.png");

  // ⑧ 控制台无报错
  const errs = await evalJS(`(window.__errs || []).length`);
  check("⑧ 无 JS 错误", !errs || errs === 0, errs);

  restoreState();
  console.log(`\n结果：${pass} 通过 / ${fail} 失败（已恢复测试前 state.json）`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { restoreState(); console.error("异常：", e); process.exit(1); });
