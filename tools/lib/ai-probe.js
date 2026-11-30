// AI 接口健康探测（零依赖，Node 18+ 内置 fetch）
//
// 目的：在用户真正发问之前就把「Key 失效 / 余额不足 / 模型下架 / 端点写错」揪出来。
// 真实提问要等 30~120 秒才报错，用户体验极差；这里改成几十毫秒内给结论。
//
// ── 探测阶梯（刻意从「不花钱」往下走）────────────────────────────
//   ① GET {base}/models      —— 列出模型，**不消耗任何 token**
//                               顺带能看出配置的 model 是否还在列表里
//   ② POST {base}/chat/completions（max_tokens=1）—— 只在服务不支持 /models 时才走
//                               极小的 token 消耗，换来「端点+Key+模型」三者全验证
//   任何一步返回 401/403/402 都会**立刻终止**后续步骤（结论已经明确，再试只是浪费）
//
// ── 与 Rust 侧 ai_probe.rs 的行为契约（务必保持一致）──────────────
//   返回字段：ok / level / httpStatus / latencyMs / code / message / models / detail
//   code 取值：ok | not_configured | auth_failed | quota_exhausted | rate_limited
//               | model_not_found | model_not_listed | bad_endpoint | server_error
//               | network_error | timeout | unknown
//
// ⚠️ 关键约束：**探测用的端点必须和实际调用用的端点完全一致**。
//    所以端点拼接规则不在这里各写一套，而是由前端 ai-endpoint.js 算好后
//    把 baseUrl / modelsUrls / chatUrl 一起传进来（见 ai_probe 的入参约定）。

const PROBE_TIMEOUT_MS = 12000;
const BODY_LIMIT = 600;

/** 把响应体里可能出现的 Key 打码 —— 错误回显里偶尔会带上请求头原文 */
function redact(text, key) {
  let s = String(text == null ? "" : text);
  if (key) s = s.split(key).join("***");
  return s.slice(0, BODY_LIMIT);
}

/** 从各家的错误体里抠出人话（各家字段名不一样，挨个试） */
function extractErrorMessage(body) {
  if (!body) return "";
  let obj = null;
  try { obj = JSON.parse(body); } catch (_) { /* 不是 JSON 就按纯文本处理 */ }
  if (obj && typeof obj === "object") {
    const e = obj.error;
    if (typeof e === "string") return e.slice(0, 200);
    if (e && typeof e === "object") {
      if (typeof e.message === "string") return e.message.slice(0, 200);
      if (typeof e.code === "string") return e.code.slice(0, 200);
    }
    if (typeof obj.message === "string") return obj.message.slice(0, 200);
    if (typeof obj.detail === "string") return obj.detail.slice(0, 200);
  }
  const raw = String(body).replace(/\s+/g, " ").trim();
  return raw ? raw.slice(0, 200) : "";
}

/**
 * 按 HTTP 状态码 + 错误体判定失败类型。
 * 返回 code（机器可读）与 message（给用户看的中文）。
 */
function classify(status, body) {
  const msg = extractErrorMessage(body);
  const low = (msg || "").toLowerCase();

  // 有些服务用 400 报「模型不存在」，要靠文案识别，不能只看状态码
  if (/model.+not.+found|model_not_found|does not exist|模型不存在|无可用模型|invalid model/i.test(low)) {
    return { code: "model_not_found", message: "模型名不存在或已下架：" + (msg || "接口未给出原因") };
  }
  if (/insufficient|quota|billing|balance|欠费|余额|额度/i.test(low)) {
    return { code: "quota_exhausted", message: "账户余额或额度不足：" + (msg || "接口未给出原因") };
  }
  if (/rate.?limit|too many requests|请求过于频繁|限流/i.test(low)) {
    return { code: "rate_limited", message: "被限流了：" + (msg || "接口未给出原因") };
  }

  if (status === 401) return { code: "auth_failed", message: "API Key 无效或已被撤销" };
  if (status === 403) return { code: "auth_failed", message: "API Key 无访问权限（可能未开通该模型或账号受限）" };
  if (status === 402) return { code: "quota_exhausted", message: "账户余额不足，需要充值" };
  if (status === 429) return { code: "rate_limited", message: "被限流了，稍后重试" };
  if (status === 404) return { code: "bad_endpoint", message: "接口地址不对（404）：" + (msg || "请检查 API 地址与版本段") };
  if (status >= 500) return { code: "server_error", message: "服务端错误（HTTP " + status + "）" + (msg ? "：" + msg : "") };
  if (status >= 400) return { code: "bad_endpoint", message: "请求被拒绝（HTTP " + status + "）" + (msg ? "：" + msg : "") };
  return { code: "unknown", message: msg || ("HTTP " + status) };
}

/** 判断 /models 的响应体是不是「模型列表」，而不是填错域名落到的 HTML 页面 */
function parseModels(body) {
  let obj = null;
  try { obj = JSON.parse(body); } catch (_) { return null; }
  if (!obj || typeof obj !== "object") return null;
  const arr = Array.isArray(obj.data) ? obj.data
    : Array.isArray(obj.models) ? obj.models
    : Array.isArray(obj) ? obj : null;
  if (!arr) return null;
  const ids = [];
  for (const it of arr) {
    if (typeof it === "string") ids.push(it);
    else if (it && typeof it === "object" && typeof it.id === "string") ids.push(it.id);
  }
  return ids.length ? ids : null;
}

async function fetchProbe(url, headers, method, body, timeoutMs) {
  const t0 = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      method,
      headers,
      body: method === "POST" ? body : undefined,
      signal: ctl.signal,
    });
    const text = await r.text();
    return { status: r.status, body: text, elapsed: Date.now() - t0, transportError: null, aborted: false };
  } catch (e) {
    const aborted = e && (e.name === "AbortError" || e.code === "ABORT_ERR");
    return {
      status: 0,
      body: "",
      elapsed: Date.now() - t0,
      transportError: aborted ? "请求超时" : String((e && e.message) || e),
      aborted: !!aborted,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 执行一次完整探测。
 * @param {object} cfg
 *   baseUrl    —— 必填，用户填的 API 地址（用于展示）
 *   modelsUrls —— GET 候选地址数组（由前端 ai-endpoint.js 算好，按优先级排序）
 *   chatUrl    —— POST 探测地址（降级用）
 *   model      —— 配的模型名（用于核对 /models 列表）
 *   apiKey     —— Bearer token
 *   timeoutMs  —— 单次请求超时
 */
async function probe(cfg) {
  const c = cfg || {};
  const key = String(c.apiKey || "");
  const model = String(c.model || "").trim();
  const baseUrl = String(c.baseUrl || "").trim();
  const timeoutMs = Math.max(3000, Math.min(30000, Number(c.timeoutMs) || PROBE_TIMEOUT_MS));
  const t0 = Date.now();

  const fail = (code, message, extra) => Object.assign({
    ok: false, level: "none", httpStatus: 0, latencyMs: Date.now() - t0,
    code, message, models: [], detail: "",
  }, extra || {});

  if (!baseUrl) return fail("not_configured", "还没填 API 地址");
  if (!key) return fail("not_configured", "还没填 API Key");
  if (!model) return fail("not_configured", "还没填模型名称");

  const authHeaders = {
    "Content-Type": "application/json",
    "Authorization": "Bearer " + key,
    "Accept": "application/json",
  };

  // ── ① GET /models：不花 token，先探这一步 ──────────────────────
  const candidates = Array.isArray(c.modelsUrls) ? c.modelsUrls.filter(Boolean) : (c.modelsUrl ? [c.modelsUrl] : []);
  let modelsAuthFail = null;   // 鉴权类失败：立刻终止，不再往下试
  let modelsLastStatus = 0;
  let modelsLastBody = "";

  for (const url of candidates) {
    const r = await fetchProbe(url, authHeaders, "GET", null, timeoutMs);
    if (r.transportError) {
      const code = r.aborted ? "timeout" : "network_error";
      return fail(code, r.aborted ? "探测超时，接口可能不可达" : "连不上接口：" + r.transportError,
        { httpStatus: 0, latencyMs: r.elapsed, detail: redact(r.transportError, key) });
    }
    if (r.status >= 200 && r.status < 300) {
      const ids = parseModels(r.body);
      if (ids) {
        // 模型不在列表里 → 标黄（不算失败：部分服务 /models 不全），但要提示
        const listed = ids.includes(model);
        return {
          ok: true, level: "models", httpStatus: r.status, latencyMs: r.elapsed,
          code: listed ? "ok" : "model_not_listed",
          message: listed
            ? "接口正常，模型 " + model + " 可用"
            : "接口正常，但 /models 列表里没看到 " + model + "（部分服务不列全，可先试着用）",
          models: ids.slice(0, 60),
          detail: "",
        };
      }
      // 2xx 但不是模型列表 —— 多半是把网关首页当接口了
      return fail("bad_endpoint", "接口返回的不是模型列表，请检查 API 地址",
        { httpStatus: r.status, latencyMs: r.elapsed, detail: redact(r.body, key) });
    }
    // 明确的鉴权/额度类错误 —— 立刻终止，不必再试 chat
    if ([401, 403, 402, 429].includes(r.status)) {
      const c2 = classify(r.status, r.body);
      return fail(c2.code, c2.message,
        { httpStatus: r.status, latencyMs: r.elapsed, detail: redact(extractErrorMessage(r.body) || r.body, key) });
    }
    // 404（该服务没开 /models）等 → 换下一个候选地址
    modelsLastStatus = r.status;
    modelsLastBody = r.body;
  }

  // ── ② POST /chat/completions（max_tokens=1）：服务不支持 /models 时的兜底 ──
  if (c.chatUrl) {
    const payload = JSON.stringify({
      model,
      messages: [{ role: "user", content: "ping" }],
      max_tokens: 1,
      temperature: 0,
      stream: false,
    });
    const r = await fetchProbe(c.chatUrl, authHeaders, "POST", payload, timeoutMs);
    if (r.transportError) {
      const code = r.aborted ? "timeout" : "network_error";
      return fail(code, r.aborted ? "探测超时，接口可能不可达" : "连不上接口：" + r.transportError,
        { httpStatus: 0, latencyMs: r.elapsed, detail: redact(r.transportError, key) });
    }
    if (r.status >= 200 && r.status < 300) {
      return {
        ok: true, level: "chat", httpStatus: r.status, latencyMs: r.elapsed,
        code: "ok", message: "接口正常，模型 " + model + " 可用（已做一次最小调用）",
        models: [], detail: "",
      };
    }
    const c2 = classify(r.status, r.body);
    return fail(c2.code, c2.message,
      { level: "chat", httpStatus: r.status, latencyMs: r.elapsed, detail: redact(extractErrorMessage(r.body) || r.body, key) });
  }

  // 没有 chat 兜底地址：把 models 阶段的失败结论报出来
  const c2 = classify(modelsLastStatus || 0, modelsLastBody);
  return fail(c2.code, c2.message,
    { httpStatus: modelsLastStatus, detail: redact(extractErrorMessage(modelsLastBody) || modelsLastBody, key) });
}

module.exports = { probe, classify, parseModels };
