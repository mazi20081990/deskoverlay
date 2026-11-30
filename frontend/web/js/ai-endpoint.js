// AI 接口地址解析 —— 全站唯一真相
//
// 为什么单独抽一个模块：
//   改造前 knowledge.js 用 `normalizeUrl(baseUrl) + "/chat/completions"`，
//   fund-ai.js 用 `resolveEndpoint(baseUrl)`，两套规则各写各的。
//   同一个 baseUrl 在知识库问答里能通、在基金 AI 里 404 的情况，真的会发生。
//   而「探测端点」如果和「实际调用端点」算得不一样，探测就毫无意义 ——
//   探测说 OK、实际一调就 404，比没有探测更让人困惑。
//   所以这里把两套规则合并成一套，两处调用方与探测逻辑共用。
//
// 各家 OpenAI 兼容服务的基址深浅不一：
//   DeepSeek  https://api.deepseek.com            → /v1/chat/completions（也认不带 /v1）
//   智谱      https://open.bigmodel.cn/api/paas/v4 → /api/paas/v4/chat/completions
//   通义      https://dashscope.aliyuncs.com/compatible-mode/v1
//   OpenAI    https://api.openai.com/v1
//   端砚/浦语 https://…/v1 或带自有路径前缀
// 因此按「是否已带版本段」判断，而不是硬拼 /v1。

/** 去掉末尾斜杠 */
function trim(u) {
  return String(u || "").trim().replace(/\/+$/, "");
}

/**
 * 把用户填的「接口地址」补成完整的 chat/completions 端点。
 * 已带 /chat/completions 的原样返回；带版本段（/v1、/v4…）的补一段；
 * 只给了主机名/路径前缀的补 /v1/chat/completions。
 */
export function resolveEndpoint(baseUrl) {
  const u = trim(baseUrl);
  if (!u) return "";
  if (/\/chat\/completions$/i.test(u)) return u;             // 已经是完整端点
  if (/\/v\d+[a-z]*$/i.test(u)) return u + "/chat/completions"; // …/v1、…/v4
  return u + "/v1/chat/completions";
}

/**
 * 算出探测用的 GET /models 候选地址（按优先级）。
 *
 * 为什么是「候选数组」而不是单个地址：
 *   有的服务把模型列表挂在 {base}/models（DeepSeek 文档写的就是这个），
 *   有的挂在 {base}/v1/models（OpenAI 系）。同一个 baseUrl 两种都可能出现，
 *   与其猜，不如挨个试 —— GET /models 不花钱，试错没有代价。
 */
export function resolveModelsUrls(baseUrl) {
  const u = trim(baseUrl);
  if (!u) return [];
  // 已经填到 /models 上的，直接用
  if (/\/models$/i.test(u)) return [u];

  const out = [];
  const versioned = /\/v\d+[a-z]*$/i.test(u);
  if (versioned) {
    // 已带版本段：优先 {base}/models，其次 {base}/v1/models（兼容「基址其实没带版本」的写法）
    out.push(u + "/models");
    out.push(u.replace(/(\/v\d+[a-z]*)$/i, "") + "/v1/models");
  } else {
    // 未带版本段：DeepSeek 风格 {base}/models 优先，OpenAI 风格 {base}/v1/models 兜底
    out.push(u + "/models");
    out.push(u + "/v1/models");
  }
  // 去重（某些 base 变形后可能撞车）
  return Array.from(new Set(out));
}

/**
 * 归一化用户填的 baseUrl（存进 state 的就是它）：
 * 去掉末尾斜杠，但**不**擅自补 /v1 —— 用户看到的地址要和填的一致，
 * 免得「我填的和界面上显示的不一样」这种困惑。
 */
export function normalizeBaseUrl(baseUrl) {
  return trim(baseUrl);
}

/**
 * 一次性算出探测所需的全部地址。
 * @returns {{baseUrl:string, modelsUrls:string[], chatUrl:string}}
 */
export function resolveProbeTargets(baseUrl) {
  const u = trim(baseUrl);
  return {
    baseUrl: u,
    modelsUrls: resolveModelsUrls(u),
    chatUrl: resolveEndpoint(u),
  };
}
