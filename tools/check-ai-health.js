// AI 接口体检机制专项检查（tools/check-ai-health.js）
//
// 目的：验证「防止模型 API / Key 失效」这套机制真的能用，不只是代码存在。
// 手法：起一个本地 mock 服务器，把各种故障形态都演一遍，
//       然后逐个调 ai_probe，断言它给出的分类是否符合预期。
//
//   覆盖分支：
//     ① /models 正常列出模型且含目标模型 → ok
//     ② /models 正常但不含目标模型      → model_not_listed（黄，不算失败）
//     ③ /models 返回 401                → auth_failed
//     ④ /models 返回 402                → quota_exhausted
//     ⑤ /models 404 → 降级 chat 成功   → ok（level=chat）
//     ⑥ chat 返回 401                   → auth_failed
//     ⑦ chat 返回 400「model not found」→ model_not_found
//     ⑧ chat 返回 429                   → rate_limited
//     ⑨ 端点完全不通（连不上）          → network_error
//     ⑩ 响应体不是模型列表（HTML 首页）  → bad_endpoint
//
//   用法：node tools/check-ai-health.js
//   依赖：本地服务在 http://localhost:1420（node tools/dev-server.js）

const http = require("http");
const path = require("path");
const { spawn } = require("child_process");

const PORT = 1420;
const MOCK_PORT = 14599;
const ROOT = path.join(__dirname, "..");

// ⛔ 不能 killPort(PORT)：PORT=1420 是 dev-server 自己的端口，
//    killPort 会把被测服务一起杀掉，后面必然报「本地服务未启动」。
//    这里只需清掉上一轮 mock 服务器可能残留的端口。
require("./lib/cdp.js").killPort(MOCK_PORT);

let pass = 0, fail = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { pass++; console.log("  ✓ " + name); }
  else { fail++; failures.push(name + (detail ? " → " + detail : "")); console.log("  ✗ " + name + (detail ? "  (" + detail + ")" : "")); }
}

async function invoke(command, args) {
  const r = await fetch(`http://localhost:${PORT}/api/invoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command, args }),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || "invoke 失败");
  return j.result;
}

// ── mock 服务器：按路径返回不同形态 ────────────────────────────
const mock = http.createServer((req, res) => {
  const p = req.url.split("?")[0];
  const send = (code, body, type) => {
    res.writeHead(code, { "Content-Type": type || "application/json" });
    res.end(body);
  };
  if (p === "/ok/models") {
    return send(200, JSON.stringify({ object: "list", data: [{ id: "gpt-test" }, { id: "other-model" }] }));
  }
  if (p === "/nomodel/models") {
    return send(200, JSON.stringify({ object: "list", data: [{ id: "some-other-model" }] }));
  }
  if (p === "/unauth/models") {
    return send(401, JSON.stringify({ error: { message: "Authentication Fails, Your api key is invalid" } }));
  }
  if (p === "/noquota/models") {
    return send(402, JSON.stringify({ error: { message: "Insufficient Balance" } }));
  }
  if (p === "/html/models") {
    return send(200, "<!doctype html><html><body>Welcome to Gateway</body></html>", "text/html");
  }
  if (p === "/noroute/models") {
    return send(404, JSON.stringify({ error: { message: "no such endpoint" } }));
  }
  if (p === "/chat401/chat/completions") {
    return send(401, JSON.stringify({ error: { message: "Invalid API key" } }));
  }
  if (p === "/chat400/chat/completions") {
    return send(400, JSON.stringify({ error: { message: "The model `ghost-model` does not exist" } }));
  }
  if (p === "/chat429/chat/completions") {
    return send(429, JSON.stringify({ error: { message: "Rate limit reached, please slow down" } }));
  }
  if (p === "/chatok/chat/completions") {
    return send(200, JSON.stringify({
      id: "x", object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }));
  }
  send(404, JSON.stringify({ error: "not found" }));
});

function base(url) { return `http://127.0.0.1:${MOCK_PORT}` + url; }

async function probe(paths, model) {
  return invoke("ai_probe", {
    baseUrl: base(paths.root),
    modelsUrls: (paths.models || []).map(base),
    chatUrl: paths.chat ? base(paths.chat) : "",
    model: model || "gpt-test",
    apiKey: "sk-test-key-value",
    timeoutMs: 8000,
  });
}

(async () => {
  console.log("── AI 接口体检机制检查 ──\n");

  // 启动 mock 与本地服务
  await new Promise((r) => mock.listen(MOCK_PORT, "127.0.0.1", r));
  let srv = null;
  try {
    const probe0 = await fetch(`http://localhost:${PORT}/api/status`).catch(() => null);
    if (!probe0 || !probe0.ok) {
      srv = spawn(process.execPath, [path.join(ROOT, "tools", "dev-server.js")], {
        cwd: ROOT, detached: true, stdio: "ignore",
      });
      srv.unref();
      await new Promise((r) => setTimeout(r, 2500));
    }
  } catch (_) { /* 下面统一报错 */ }

  try {
    const st = await fetch(`http://localhost:${PORT}/api/status`).catch(() => null);
    if (!st || !st.ok) throw new Error("本地服务未启动（node tools/dev-server.js）");
  } catch (e) {
    console.log("✗ 无法连接本地服务：" + e.message);
    mock.close();
    process.exit(1);
  }

  // ① 正常：/models 列出模型且含目标模型
  let r = await probe({ root: "/ok", models: ["/ok/models"], chat: "/chatok/chat/completions" });
  check("① /models 正常且含目标模型 → ok", r.ok === true && r.code === "ok", JSON.stringify(r));
  check("① 返回模型列表", Array.isArray(r.models) && r.models.includes("gpt-test"), JSON.stringify(r.models));

  // ② /models 正常但不含目标模型 → model_not_listed（不算失败）
  r = await probe({ root: "/nomodel", models: ["/nomodel/models"], chat: "/chatok/chat/completions" }, "gpt-test");
  check("② /models 不含目标模型 → model_not_listed", r.code === "model_not_listed", JSON.stringify(r));
  check("② model_not_listed 不算硬失败（ok=true）", r.ok === true, JSON.stringify(r));

  // ③ 401 → auth_failed
  r = await probe({ root: "/unauth", models: ["/unauth/models"], chat: "/chatok/chat/completions" });
  check("③ 401 → auth_failed", r.code === "auth_failed", JSON.stringify(r));
  check("③ 错误详情不含明文 Key", !String(r.detail || "").includes("sk-test-key-value"), r.detail);

  // ④ 402 → quota_exhausted
  r = await probe({ root: "/noquota", models: ["/noquota/models"], chat: "/chatok/chat/completions" });
  check("④ 402 → quota_exhausted", r.code === "quota_exhausted", JSON.stringify(r));

  // ⑤ /models 404 → 降级 chat 成功 → ok（level=chat）
  r = await probe({ root: "/noroute", models: ["/noroute/models"], chat: "/chatok/chat/completions" });
  check("⑤ /models 404 降级 chat 成功 → ok", r.ok === true && r.level === "chat", JSON.stringify(r));

  // ⑥ chat 401 → auth_failed
  r = await probe({ root: "/chat401", models: ["/chat401/models"], chat: "/chat401/chat/completions" });
  check("⑥ chat 401 → auth_failed", r.code === "auth_failed", JSON.stringify(r));

  // ⑦ chat 400 + model 不存在 → model_not_found
  r = await probe({ root: "/chat400", models: ["/chat400/models"], chat: "/chat400/chat/completions" }, "ghost-model");
  check("⑦ chat 400 模型不存在 → model_not_found", r.code === "model_not_found", JSON.stringify(r));

  // ⑧ chat 429 → rate_limited
  r = await probe({ root: "/chat429", models: ["/chat429/models"], chat: "/chat429/chat/completions" });
  check("⑧ chat 429 → rate_limited", r.code === "rate_limited", JSON.stringify(r));

  // ⑨ 端点不通 → network_error
  r = await invoke("ai_probe", {
    baseUrl: "http://127.0.0.1:1",
    modelsUrls: ["http://127.0.0.1:1/models"],
    chatUrl: "http://127.0.0.1:1/v1/chat/completions",
    model: "gpt-test", apiKey: "sk-test-key-value", timeoutMs: 5000,
  });
  check("⑨ 端点不通 → network_error", r.code === "network_error", JSON.stringify(r));

  // ⑩ 响应体不是模型列表 → bad_endpoint
  r = await probe({ root: "/html", models: ["/html/models"], chat: "/chatok/chat/completions" });
  check("⑩ 返回 HTML 而非模型列表 → bad_endpoint", r.code === "bad_endpoint", JSON.stringify(r));

  // ⑪ 未配置 → not_configured
  r = await invoke("ai_probe", { baseUrl: "", modelsUrls: [], chatUrl: "", model: "", apiKey: "" });
  check("⑪ 未配置 → not_configured", r.code === "not_configured", JSON.stringify(r));

  // ⑫ 端点解析规则：/v1 与不带版本段的各家写法
  // ⚠ 动态 import 在 Windows 必须用 file:// URL，直接给绝对路径会报 ERR_UNSUPPORTED_ESM_URL_SCHEME
  const { pathToFileURL } = require("url");
  const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
  const ep = await imp("frontend/web/js/ai-endpoint.js");
  const cases = [
    ["https://api.openai.com/v1", "https://api.openai.com/v1/chat/completions"],
    ["https://api.deepseek.com", "https://api.deepseek.com/v1/chat/completions"],
    ["https://open.bigmodel.cn/api/paas/v4", "https://open.bigmodel.cn/api/paas/v4/chat/completions"],
    ["https://x.com/compatible-mode/v1", "https://x.com/compatible-mode/v1/chat/completions"],
    ["https://x.com/v1/chat/completions", "https://x.com/v1/chat/completions"],
  ];
  for (const [inp, want] of cases) {
    const got = ep.resolveEndpoint(inp);
    check("⑫ 端点解析 " + inp, got === want, "得到 " + got + "，期望 " + want);
  }
  const mu = ep.resolveModelsUrls("https://api.deepseek.com");
  check("⑫ /models 候选含裸路径与 /v1 路径",
    mu.includes("https://api.deepseek.com/models") && mu.includes("https://api.deepseek.com/v1/models"),
    JSON.stringify(mu));

  // ⑬ 前端体检模块：preflight 只在「新鲜 + 明确异常」时拦截
  const ah = await imp("frontend/web/js/ai-health.js");
  const { state } = await imp("frontend/web/js/state.js");
  state.ai = state.ai || {};
  state.ai.health = { status: "error", code: "auth_failed", message: "API Key 无效或已被撤销", checkedAt: Date.now() };
  check("⑬ 新鲜的失败结论会拦截", !!ah.preflight(), "preflight 返回 " + ah.preflight());
  state.ai.health = { status: "ok", code: "ok", message: "正常", checkedAt: Date.now() };
  check("⑬ 正常状态不拦截", ah.preflight() === null, String(ah.preflight()));
  state.ai.health = { status: "error", code: "auth_failed", message: "旧结论", checkedAt: Date.now() - 40 * 60 * 1000 };
  check("⑬ 过期的失败结论不拦截（避免误伤已恢复的接口）", ah.preflight() === null, String(ah.preflight()));
  state.ai.health = { status: "warn", code: "model_not_listed", message: "不在列表", checkedAt: Date.now() };
  check("⑬ 黄色状态不拦截（只提示）", ah.preflight() === null, String(ah.preflight()));

  // ⑭ 失效后调用 invalidate，结论不再拦截
  state.ai.health = { status: "error", code: "auth_failed", message: "Key 失效", checkedAt: Date.now() };
  ah.invalidate();
  check("⑭ invalidate 后不再拦截", ah.preflight() === null, String(ah.preflight()));

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail) {
    console.log("\n失败项：");
    failures.forEach((f) => console.log("  · " + f));
  }
  mock.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("检查脚本异常：", e);
  mock.close();
  process.exit(1);
});
