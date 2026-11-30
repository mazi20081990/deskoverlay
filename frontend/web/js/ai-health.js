// AI 接口健康巡检（前端）
//
// 要解决的问题：模型 API 或 Key 失效时，用户是**在发问之后**才发现的 ——
// 而且往往要等 30~120 秒、流式吐了半句才报错。这套机制把「事后崩溃」变成「事前预警」。
//
// 做什么：
//   1. 定时体检：后台每隔一段时间探一次接口，结果落 state.ai.health（重启不丢）
//   2. 用前拦截：发问前先看体检结果，明确坏着就直接拦下并说明原因，不让用户白等
//   3. 状态可视：顶栏一个胶囊显示「正常 / 有问题 / 未配置」，点开看详情
//   4. 手动复检：配置面板里一个「检测连接」按钮，随时验证
//
// 关键设计：
//   · 探测**不消耗 token**（先走 GET /models），只有服务不支持时才做一次 max_tokens=1 的最小调用
//   · 探测端点由 ai-endpoint.js 统一算，和实际调用端点**必须一致**
//   · 体检结论有「新鲜度」概念：太旧的结论不再用来拦截（避免误伤刚恢复的接口）
//
// 数据落盘位置：state.ai.health
//   { status, code, message, detail, checkedAt, latencyMs, httpStatus, level, models }

import { state, saveState } from "./state.js";
import { invoke } from "./bus.js";
import { resolveProbeTargets } from "./ai-endpoint.js";

/** 体检结论多久算「新鲜」（超过就重新探，不拿旧结论拦人） */
export const FRESH_MS = 30 * 60 * 1000;
/** 后台自动体检间隔 */
export const AUTO_CHECK_MS = 60 * 60 * 1000;
/** 启动后多久做第一次体检（避开启动高峰，别跟首屏抢资源） */
const FIRST_DELAY_MS = 20 * 1000;

let timer = 0;
let firstTimer = 0;
let running = false;
/** 状态变更回调（顶栏胶囊等订阅） */
const listeners = new Set();

/** 取当前生效的 AI 配置（唯一真相：state.fund.ai，知识库问答与基金 AI 共用） */
export function aiConfig() {
  const a = (state.fund && state.fund.ai) || {};
  return {
    baseUrl: typeof a.baseUrl === "string" ? a.baseUrl : "",
    model: typeof a.model === "string" ? a.model : "",
    apiKey: typeof a.apiKey === "string" ? a.apiKey : "",
  };
}

/** 读当前体检结论 */
export function health() {
  const h = state.ai && state.ai.health;
  return h && typeof h === "object" ? h : null;
}

/** 结论是否还新鲜（可以用来决定「要不要重新探」） */
export function isFresh(h) {
  if (!h || !h.checkedAt) return false;
  return Date.now() - h.checkedAt < FRESH_MS;
}

/** 是否已经配置过（有地址 + Key + 模型）—— 没配就不该探，也不该报警 */
export function isConfigured() {
  const c = aiConfig();
  return !!(c.baseUrl && c.apiKey && c.model);
}

/**
 * 立即做一次体检。
 * @param {object} opts
 *   force   —— 即使刚探过也再探一次（手动点「检测连接」时用）
 *   silent  —— 不弹 toast（后台定时体检用）
 *   cfg     —— 指定配置（默认用 state.fund.ai）
 */
export async function check(opts = {}) {
  if (running) return health();
  const cfg = opts.cfg || aiConfig();

  // 没配就没什么好探的 —— 直接记一笔「未配置」，别去打扰服务端
  if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) {
    const res = {
      status: "unconfigured", code: "not_configured",
      message: "尚未配置模型接口（地址 / Key / 模型）",
      detail: "", checkedAt: Date.now(), latencyMs: 0, httpStatus: 0,
      level: "none", models: [],
    };
    saveHealth(res, opts);
    return res;
  }

  running = true;
  try {
    const targets = resolveProbeTargets(cfg.baseUrl);
    const raw = await invoke("ai_probe", {
      baseUrl: targets.baseUrl,
      modelsUrls: targets.modelsUrls,
      chatUrl: targets.chatUrl,
      model: cfg.model,
      apiKey: cfg.apiKey,
      timeoutMs: 15000,
    }).catch((e) => ({
      ok: false, code: "probe_failed",
      message: "检测通道不可用：" + (typeof e === "string" ? e : (e && e.message) || e),
      detail: "", httpStatus: 0, latencyMs: 0, level: "none", models: [],
    }));

    const res = normalize(raw, cfg);
    saveHealth(res, opts);
    return res;
  } finally {
    running = false;
  }
}

/** 把后端返回的原始结果整理成前端统一结构 */
function normalize(raw, cfg) {
  const r = raw || {};
  const ok = r.ok === true;
  let status;
  if (ok) {
    // model_not_listed 算「有隐患」而不是「正常」—— 模型不在列表里，多半是拼错了
    status = r.code === "model_not_listed" ? "warn" : "ok";
  } else if (r.code === "not_configured") {
    status = "unconfigured";
  } else {
    status = "error";
  }
  return {
    status,
    code: String(r.code || (ok ? "ok" : "unknown")),
    message: String(r.message || (ok ? "接口正常" : "检测失败")),
    detail: String(r.detail || ""),
    checkedAt: Date.now(),
    latencyMs: Number(r.latencyMs) || 0,
    httpStatus: Number(r.httpStatus) || 0,
    level: String(r.level || "none"),
    models: Array.isArray(r.models) ? r.models : [],
    endpoint: cfg.baseUrl || "",
    model: cfg.model || "",
  };
}

/** 落盘 + 通知订阅者 */
function saveHealth(res, opts = {}) {
  if (!state.ai || typeof state.ai !== "object") state.ai = {};
  const prev = state.ai.health;
  state.ai.health = res;
  saveState();

  for (const fn of listeners) {
    try { fn(res, prev); } catch (_) { /* 订阅者出错不能影响体检本身 */ }
  }

  // 状态**从好变坏**时才主动提醒：好→坏是用户必须知道的事，坏→好不必刷屏
  if (!opts.silent && prev && prev.status === "ok" && res.status === "error") {
    // 顶层 toast 由调用方决定要不要弹，这里只标记
  }
  return res;
}

/** 订阅体检结论变化，返回取消函数 */
export function onHealth(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * 作废当前结论（改了配置之后调用）。
 *
 * 为什么需要：体检结论里带着「用的是哪把 Key、哪个地址」。
 * 用户刚换了一把新 Key，旧的「Key 失效」结论还挂着 —— 继续用它拦截，
 * 就会把一个已经修好的接口拦住。所以配置一变，结论立刻作废。
 */
export function invalidate() {
  if (!state.ai || typeof state.ai !== "object") state.ai = {};
  const prev = state.ai.health || null;
  if (!prev || !prev.checkedAt) return;
  state.ai.health = Object.assign({}, prev, { checkedAt: 0, status: "unconfigured", code: "", message: "" });
  saveState();
  for (const fn of listeners) {
    try { fn(state.ai.health, prev); } catch (_) { /* 订阅者出错不影响体检本身 */ }
  }
}

/**
 * 发问前的拦截。
 * 返回 null 表示「放行」；返回字符串表示「拦下了，这是原因」。
 *
 * 只在结论**新鲜**且明确坏掉时拦截 —— 旧结论或「未配置」都不拦
 * （未配置时真正调用会给出更贴切的提示，没必要在这里重复）。
 */
export function preflight() {
  const h = health();
  if (!h || !isFresh(h)) return null;
  if (h.status === "ok") return null;
  if (h.status === "warn") return null;   // 黄色状态：提示但不拦（可能只是列表不全）
  if (h.status === "unconfigured") return null;
  // status === "error" 且结论新鲜 → 拦
  return h.message || "模型接口检测未通过";
}

/** 启动后台巡检 */
export function startAutoCheck() {
  if (timer) return;
  // 启动后先缓一会儿：应用刚起来时网络往往还没稳，立刻探容易误报
  firstTimer = setTimeout(() => {
    check({ silent: true }).catch(() => {});
  }, FIRST_DELAY_MS);
  timer = setInterval(() => {
    // 没配置就跳过 —— 没必要定时去打扰人家服务器
    if (!isConfigured()) return;
    check({ silent: true }).catch(() => {});
  }, AUTO_CHECK_MS);
}

export function stopAutoCheck() {
  clearTimeout(firstTimer);
  clearInterval(timer);
  firstTimer = 0;
  timer = 0;
}

/** 供 UI 显示的一行摘要 */
export function summary() {
  const h = health();
  if (!h) return { text: "未检测", tone: "idle", message: "还没有做过检测" };
  if (h.status === "ok") {
    const ms = h.latencyMs ? ` · ${h.latencyMs}ms` : "";
    return { text: "正常" + ms, tone: "ok", message: h.message || "接口正常" };
  }
  if (h.status === "warn") return { text: "有隐患", tone: "warn", message: h.message || "" };
  if (h.status === "unconfigured") return { text: "未配置", tone: "idle", message: h.message || "尚未配置模型接口" };
  return { text: "异常", tone: "error", message: h.message || "接口异常" };
}
