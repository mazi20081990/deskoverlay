// 项目 AI 齐套分析自检（2026-12-01）
// 用本地 mock 的 OpenAI 兼容服务返回固定 JSON，走真实的
//   http_post_stream → fund-ai://stream → extractJson → 渲染 → 手动增删 → 持久化 全链路。
// ⚠ 会临时改 state.fund.ai 和 project.items，结束时（含异常）恢复备份。
const { execFile, spawn } = require("child_process");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const cfg = require("./lib/config.js");
const cdp = require("./lib/cdp.js");

const APP_PORT = 1420;
const MOCK_PORT = 14598;
const CDP_PORT = 9381;
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const ROOT = path.join(__dirname, "..");
const STATE = path.join(cfg.DATA_DIR, "state.json");
const TEST_DIR = "C:/Users/mazi2/WorkBuddy/2026-11-26-11-51-28/_pjai-test";

const MOCK_JSON = {
  stages: ["立项论证", "方案设计", "试验验证", "成果产出", "结题归档"],
  checklist: [
    { stage: "立项论证", title: "项目立项书", required: true, files: ["项目立项书.docx"] },
    { stage: "方案设计", title: "总体技术方案", required: true, files: ["总体技术方案.pdf"] },
    { stage: "试验验证", title: "第三方检测报告", required: true, files: ["2026年度测试报告.docx"], note: "名称不同，按语义匹配" },
    { stage: "成果产出", title: "专利申请文件", required: true, files: [] },
    { stage: "结题归档", title: "归档清单", required: true, files: [] },
  ],
  summary: { total: 5, found: 3, missing: 2 },
};

let pass = 0, fail = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { pass++; console.log("  ✓ " + name); }
  else { fail++; failures.push(name + (detail ? " → " + JSON.stringify(detail) : "")); console.log("  ✗ " + name + (detail ? "  " + JSON.stringify(detail) : "")); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function get(p) {
  return new Promise((res, rej) => http.get({ host: "127.0.0.1", port: CDP_PORT, path: p }, (r) => {
    let s = ""; r.on("data", (d) => (s += d)); r.on("end", () => { try { res(JSON.parse(s)); } catch (e) { rej(e); } });
  }).on("error", rej));
}

// mock OpenAI：POST /v1/chat/completions 返回 SSE 分块
function startMock() {
  const body = JSON.stringify(MOCK_JSON);
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      if (!req.url.includes("/chat/completions")) {
        res.writeHead(404, { "Content-Type": "application/json" });
        return res.end('{"error":{"message":"not found"}}');
      }
      // 前端已改为非流式（http_post）；仍兼容 stream:true 的调用，便于以后切回
      let reqBody = {};
      try { reqBody = JSON.parse(raw || "{}"); } catch (_) {}
      if (!reqBody.stream) {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: body } }] }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
      const step = 180;
      for (let i = 0; i < body.length; i += step) {
        const piece = body.slice(i, i + step);
        res.write("data: " + JSON.stringify({ choices: [{ delta: { content: piece } }] }) + "\n\n");
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  return new Promise((r) => server.listen(MOCK_PORT, "127.0.0.1", () => r(server)));
}

(async () => {
  // 测试目录自建（可重复运行，不依赖上次留下的文件）
  for (const [dir, name] of [
    ["立项论证", "项目立项书.docx"],
    ["方案设计", "总体技术方案.pdf"],
    ["试验验证", "2026年度测试报告.docx"],
    ["结题归档", "归档清单.docx"],
  ]) {
    fs.mkdirSync(path.join(TEST_DIR, dir), { recursive: true });
    fs.writeFileSync(path.join(TEST_DIR, dir, name), "x");
  }

  const backupRaw = fs.readFileSync(STATE, "utf8");
  const backupJson = JSON.parse(backupRaw);
  // ⚠ 不能整份还原：测试期间用户可能新建/编辑项目，整份覆盖会把他的改动抹掉
  //   （2026-12-01 真实踩过：用户项目被测试清空）。只记原 AI 配置和原项目列表，
  //   结束时合并回去，测试项目按 id 删除。
  const origAi = backupJson.fund && backupJson.fund.ai ? JSON.parse(JSON.stringify(backupJson.fund.ai)) : null;
  const origProject = JSON.parse(JSON.stringify(backupJson.project || { items: [], activeId: "" }));
  const TEST_PID = "pj_ai_test";
  const mock = await startMock();
  let ws = null;
  try {
    // 1) 临时把模型指向 mock，清掉旧体检结论，注入测试项目
    const st = JSON.parse(backupRaw);
    if (!st.fund) st.fund = {};
    st.fund.ai = { ...(st.fund.ai || {}), baseUrl: "http://127.0.0.1:" + MOCK_PORT, model: "mock-model", apiKey: "mock-key" };
    st.ai = st.ai || {};
    st.ai.health = null;
    st.project = st.project || { items: [], activeId: "" };
    const pid = TEST_PID;
    st.project.items = [{
      id: pid, name: "AI 分析自检项目", type: "rd", dir: TEST_DIR,
      checked: {}, progress: null, stage: "auto", note: "", createdAt: Date.now(),
      ai: { checklist: null, stages: null, result: null },
    }];
    st.project.activeId = pid;
    st.currentModule = null;
    fs.writeFileSync(STATE, JSON.stringify(st));

    // 2) 启动无头 Chrome
    cdp.killPort(CDP_PORT);
    execFile(CHROME, [
      "--headless=new", `--remote-debugging-port=${CDP_PORT}`, "--no-first-run", "--no-default-browser-check",
      "--user-data-dir=" + path.join(os.tmpdir(), "do-pjai-" + Date.now()),
      "--window-size=1440,900", "--hide-scrollbars", "about:blank",
    ]);
    let tab;
    for (let i = 0; i < 30; i++) { await sleep(300); try { const t = await get("/json/list"); tab = t.find((x) => x.type === "page"); if (tab) break; } catch (_) {} }
    ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let seq = 0; const pending = new Map();
    ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
    const evJS = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); return r.result.result.value; };

    await send("Page.enable");
    await send("Page.navigate", { url: `http://127.0.0.1:${APP_PORT}/` });
    await sleep(3200);
    await evJS(`document.querySelector('#module-tabs [data-mtab="projectDocs"]')?.click()`);
    await sleep(1200);

    // 3) 点 AI 分析
    await evJS(`document.querySelector('[data-pj2ai-run]')?.click()`);
    await sleep(600);
    let rows = 0;
    for (let i = 0; i < 40; i++) {
      await sleep(400);
      rows = await evJS(`document.querySelectorAll('.pj2ai-item').length`);
      if (rows > 0) break;
    }
    if (rows === 0) {
      console.log("DEBUG page:", await evJS(`!!document.querySelector('.pj2-wrap')`));
      console.log("DEBUG runBtn:", await evJS(`!!document.querySelector('[data-pj2ai-run]')`));
      console.log("DEBUG body:", String(await evJS(`document.querySelector('.pj2ai-body')?.innerText || ''`)).slice(0, 400));
      console.log("DEBUG toast:", await evJS(`document.getElementById('do-toast')?.textContent || ''`));
      console.log("DEBUG errors:", await evJS(`(window.__pageErrors||[]).slice(-3)`));
    }
    check("AI 分析后生成清单行", rows === 5, { rows });

    const stats = await evJS(`(() => ({
      found: document.querySelectorAll('.pj2ai-item.is-found').length,
      missing: document.querySelectorAll('.pj2ai-item.is-missing').length,
      matched: [...document.querySelectorAll('.pj2ai-item .pj2ai-file')].map(e=>e.textContent.trim()),
      localFiles: document.querySelectorAll('[data-localfile]').length,
      sum: document.querySelector('.pj2ai-sum')?.textContent.replace(/\\s+/g,' ').trim()
    }))()`);
    check("已具备 3 项 / 缺失 2 项", stats.found === 3 && stats.missing === 2, stats);
    check("语义匹配到「2026年度测试报告.docx」", stats.matched.some((t) => t.includes("2026年度测试报告")), stats.matched);
    check("右列列出本地文档文件", stats.localFiles === 4, stats);
    const missGroups = await evJS(`(() => ({
      // AI 工作台左列按阶段分组（.pj2ai-group），缺失项在对应阶段组内（.pj2ai-item.is-missing）
      stageGroups: document.querySelectorAll('.pj2ai-group').length,
      missingVisible: [...document.querySelectorAll('.pj2ai-item.is-missing .pj2ai-name')].map(e=>e.textContent.trim())
    }))()`);
    check("待补资料按阶段分组", missGroups.stageGroups >= 2 && missGroups.missingVisible.length >= 1, missGroups);

    // 留一张结果图（含已具备/缺失两种状态）；先滚到 AI 区，避免被任务栏截掉
    try {
      await evJS(`document.querySelector('.pj2ai')?.scrollIntoView({ block: 'start' })`);
      await sleep(500);
      const shot = await send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync("C:/Users/mazi2/WorkBuddy/2026-11-26-11-51-28/项目AI-结果.png", Buffer.from(shot.result.data, "base64"));
    } catch (_) {}

    // 4) 缺失项批量加入待办
    await evJS(`document.querySelector('[data-pj2ai-task-all]')?.click()`);
    await sleep(600);
    const toastText = await evJS(`document.getElementById('do-toast')?.textContent || ''`);
    check("缺失项可加入待办", /待办/.test(toastText), { toastText });

    // 5) 状态循环：缺失 → 已确认 → 不适用
    await evJS(`document.querySelector('.pj2ai-item.is-missing [data-pj2ai-cycle]')?.click()`);
    await sleep(500);
    check("点状态点标已确认", await evJS(`document.querySelectorAll('.pj2ai-item.is-manual').length >= 1`));
    await evJS(`document.querySelector('.pj2ai-item.is-manual [data-pj2ai-cycle]')?.click()`);
    await sleep(500);
    check("再点变不适用", await evJS(`document.querySelectorAll('.pj2ai-item.is-ignored').length >= 1`));

    // 6) 左右手动配对：选「归档清单」项，再点右列同名文件
    await evJS(`(() => { const el=[...document.querySelectorAll('.pj2ai-item.is-missing')].find(e=>e.textContent.includes('归档清单')); el?.click(); })()`);
    await sleep(300);
    await evJS(`(() => { const f=[...document.querySelectorAll('[data-localfile]')].find(e=>e.dataset.localfile.includes('归档清单') && !e.classList.contains('is-linked')); f?.click(); })()`);
    await sleep(800);
    const paired = await evJS(`(() => { const el=[...document.querySelectorAll('.pj2ai-item')].find(e=>e.textContent.includes('归档清单')); return !!el && el.classList.contains('is-manual') && el.textContent.includes('归档清单.docx'); })()`);
    check("左右手动配对生效", paired);

    // 7) 每个阶段组内添加
    await evJS(`document.querySelector('[data-pj2ai-addstage]')?.click()`);
    await sleep(300);
    await evJS(`(() => { const box=document.querySelector('.pj2ai-addline-box'); if(!box) return; const inp=box.querySelector('input'); inp.value='并网验收报告'; inp.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); })()`);
    await sleep(900);
    check("每个阶段可添加文件", await evJS(`document.querySelectorAll('.pj2ai-item').length === 6`), await evJS(`document.querySelectorAll('.pj2ai-item').length`));

    // 8) 删除一项
    await evJS(`document.querySelectorAll('[data-pj2ai-del]')[0]?.click()`);
    await sleep(600);
    check("清单项可删除", await evJS(`document.querySelectorAll('.pj2ai-item').length === 5`));

    // 9) 刷新后持久化
    await send("Page.reload");
    await sleep(3200);
    await evJS(`document.querySelector('#module-tabs [data-mtab="projectDocs"]')?.click()`);
    await sleep(1200);
    await evJS(`document.querySelector('[data-pj2ai-toggle]')?.click()`);
    await sleep(500);
    const after = await evJS(`(() => ({ rows: document.querySelectorAll('.pj2ai-item').length, hasNew: [...document.querySelectorAll('.pj2ai-name')].some(e=>e.textContent.includes('并网验收报告')) }))()`);
    check("刷新后清单仍在（持久化）", after.rows === 5 && after.hasNew, after);

    // 9) 无 JS 报错
    const errs = await evJS(`(window.__pageErrors || []).length`);
    check("无未捕获 JS 错误", !errs, { errs });

    console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
    if (fail) console.log("失败项：\n - " + failures.join("\n - "));
  } catch (e) {
    console.error("FAILED:", e && e.stack || e);
    fail++;
  } finally {
    // 合并式收尾：恢复 AI 配置、删测试项目、把用户原项目加回（测试期间新建的也保留）
    try {
      const cur = JSON.parse(fs.readFileSync(STATE, "utf8"));
      if (cur.fund && origAi) cur.fund.ai = origAi;
      cur.project = cur.project || { items: [], activeId: "" };
      const kept = (Array.isArray(cur.project.items) ? cur.project.items : []).filter((p) => p.id !== TEST_PID);
      const byId = new Map(kept.map((p) => [p.id, p]));
      for (const p of (origProject.items || [])) if (!byId.has(p.id)) byId.set(p.id, p);
      cur.project.items = [...byId.values()];
      if (!cur.project.items.some((p) => p.id === cur.project.activeId)) {
        cur.project.activeId = origProject.activeId || cur.project.items[0]?.id || "";
      }
      cur.currentModule = null;
      fs.writeFileSync(STATE, JSON.stringify(cur));
      console.log("已恢复 AI 配置并合并原项目（删除测试项目）");
    } catch (e) { console.log("恢复失败：", e.message); }
    try { mock.close(); } catch (_) {}
    try { ws && ws.close(); } catch (_) {}
    cdp.killPort(CDP_PORT);
    process.exit(fail ? 1 : 0);
  }
})();
