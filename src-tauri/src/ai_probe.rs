//! AI 接口健康探测（Rust 侧）。
//!
//! 与 Node 侧 `tools/lib/ai-probe.js` 是**同一套行为契约**：字段名、判定顺序、
//! code 取值、错误文案都必须一致 —— 浏览器调试（Node 后端）与打包 exe（Rust 后端）
//! 走的是同一个命令名 `ai_probe`，前端不该、也不需要区分背后是谁在跑。
//!
//! 目的：在用户真正发问之前就把「Key 失效 / 余额不足 / 模型下架 / 端点写错」揪出来。
//! 真实提问要等 30~120 秒才报错（甚至流式吐出半句才报错），体验极差。
//!
//! ── 探测阶梯（刻意从「不花钱」往下走）────────────────────────────
//!   ① GET {base}/models      —— 列出模型，**不消耗任何 token**
//!   ② POST {base}/chat/completions（max_tokens=1）—— 只在服务不支持 /models 时才走
//!   任何一步返回 401/403/402/429 都会**立刻终止**后续步骤（结论已明确，再试只是浪费）
//!
//! ── 入参约定 ────────────────────────────────────────────────────
//!   baseUrl    用户填的 API 地址（展示用）
//!   modelsUrls GET 候选地址数组（由前端 ai-endpoint.js 算好，按优先级排序）
//!   chatUrl    POST 探测地址（降级用）
//!   model      配的模型名（用于核对 /models 列表）
//!   apiKey     Bearer token
//!
//! ⚠️ 关键约束：**探测端点必须和实际调用端点一致**，否则探测毫无意义。

use serde::{Deserialize, Serialize};
use std::io::Read;
use std::time::{Duration, Instant};

/// 探测入参（serde 默认按字段名匹配；前端用 camelCase，故显式 rename）
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProbeArgs {
    pub base_url: String,
    #[serde(default)]
    pub models_urls: Vec<String>,
    #[serde(default)]
    pub chat_url: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

/// 探测结果（前端 ai-health.js 直接消费这个结构）
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProbeResult {
    pub ok: bool,
    /// 探测到哪一级："models" | "chat" | "none"
    pub level: String,
    pub http_status: u16,
    pub latency_ms: u64,
    /// 机器可读的失败分类
    pub code: String,
    /// 给用户看的中文说明
    pub message: String,
    /// 服务端返回的模型列表（探测到 models 级时）
    pub models: Vec<String>,
    /// 错误详情（已脱敏），给排查用
    pub detail: String,
}

const BODY_LIMIT: usize = 600;

/// 把响应体里可能出现的 Key 打码 —— 错误回显里偶尔会带上请求头原文
fn redact(text: &str, key: &str) -> String {
    let mut s = text.to_string();
    if !key.is_empty() {
        s = s.replace(key, "***");
    }
    if s.chars().count() > BODY_LIMIT {
        s = s.chars().take(BODY_LIMIT).collect();
    }
    s
}

/// 从各家的错误体里抠出人话（各家字段名不一样，挨个试）
fn extract_error_message(body: &str) -> String {
    if body.is_empty() {
        return String::new();
    }
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(err) = v.get("error") {
            if let Some(s) = err.as_str() {
                return s.chars().take(200).collect();
            }
            if let Some(m) = err.get("message").and_then(|x| x.as_str()) {
                return m.chars().take(200).collect();
            }
            if let Some(c) = err.get("code").and_then(|x| x.as_str()) {
                return c.chars().take(200).collect();
            }
        }
        if let Some(m) = v.get("message").and_then(|x| x.as_str()) {
            return m.chars().take(200).collect();
        }
        if let Some(d) = v.get("detail").and_then(|x| x.as_str()) {
            return d.chars().take(200).collect();
        }
    }
    let raw: String = body.split_whitespace().collect::<Vec<_>>().join(" ");
    raw.chars().take(200).collect()
}

fn contains_any(haystack: &str, needles: &[&str]) -> bool {
    let h = haystack.to_lowercase();
    needles.iter().any(|n| h.contains(n))
}

/// 按 HTTP 状态码 + 错误体判定失败类型（与 Node 侧 classify 一一对应）
fn classify(status: u16, body: &str) -> (String, String) {
    let msg = extract_error_message(body);
    let low = msg.to_lowercase();

    // 有些服务用 400 报「模型不存在」，要靠文案识别，不能只看状态码
    if contains_any(
        &low,
        &["model_not_found", "model not found", "does not exist", "模型不存在", "无可用模型", "invalid model"],
    ) {
        let m = if msg.is_empty() { "接口未给出原因".to_string() } else { msg.clone() };
        return ("model_not_found".into(), format!("模型名不存在或已下架：{m}"));
    }
    if contains_any(&low, &["insufficient", "quota", "billing", "balance", "欠费", "余额", "额度"]) {
        let m = if msg.is_empty() { "接口未给出原因".to_string() } else { msg.clone() };
        return ("quota_exhausted".into(), format!("账户余额或额度不足：{m}"));
    }
    if contains_any(&low, &["rate limit", "rate_limit", "too many requests", "请求过于频繁", "限流"]) {
        let m = if msg.is_empty() { "接口未给出原因".to_string() } else { msg.clone() };
        return ("rate_limited".into(), format!("被限流了：{m}"));
    }

    match status {
        401 => ("auth_failed".into(), "API Key 无效或已被撤销".into()),
        403 => (
            "auth_failed".into(),
            "API Key 无访问权限（可能未开通该模型或账号受限）".into(),
        ),
        402 => ("quota_exhausted".into(), "账户余额不足，需要充值".into()),
        429 => ("rate_limited".into(), "被限流了，稍后重试".into()),
        404 => {
            let m = if msg.is_empty() { "请检查 API 地址与版本段".to_string() } else { msg.clone() };
            ("bad_endpoint".into(), format!("接口地址不对（404）：{m}"))
        }
        s if s >= 500 => {
            let m = if msg.is_empty() { String::new() } else { format!("：{msg}") };
            ("server_error".into(), format!("服务端错误（HTTP {s}）{m}"))
        }
        s if s >= 400 => {
            let m = if msg.is_empty() { String::new() } else { format!("：{msg}") };
            ("bad_endpoint".into(), format!("请求被拒绝（HTTP {s}）{m}"))
        }
        _ => ("unknown".into(), if msg.is_empty() { format!("HTTP {status}") } else { msg.clone() }),
    }
}

/// 判断 /models 的响应体是不是「模型列表」，而不是填错域名落到的 HTML 页面
fn parse_models(body: &str) -> Option<Vec<String>> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let arr = if let Some(d) = v.get("data").and_then(|x| x.as_array()) {
        d
    } else if let Some(m) = v.get("models").and_then(|x| x.as_array()) {
        m
    } else if v.is_array() {
        v.as_array().unwrap()
    } else {
        return None;
    };
    let mut ids = Vec::new();
    for it in arr {
        if let Some(s) = it.as_str() {
            ids.push(s.to_string());
        } else if let Some(id) = it.get("id").and_then(|x| x.as_str()) {
            ids.push(id.to_string());
        }
    }
    if ids.is_empty() {
        None
    } else {
        Some(ids)
    }
}

/// 单次探测请求的结果
struct ProbeResp {
    status: u16,
    body: String,
    elapsed: u64,
    /// 传输层错误（网络不通 / 超时），此时 status 为 0
    transport_error: Option<String>,
    aborted: bool,
}

fn fetch_probe(
    url: &str,
    method: &str,
    body: Option<&str>,
    auth: &str,
    timeout: Duration,
) -> ProbeResp {
    let t0 = Instant::now();
    let agent = ureq::AgentBuilder::new().build();
    let req = if method == "POST" {
        agent.post(url)
    } else {
        agent.get(url)
    };
    let req = req
        .set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DeskOverlay/0.3.0")
        .set("Authorization", auth)
        .set("Content-Type", "application/json")
        .set("Accept", "application/json")
        .timeout(timeout);

    let call = match body {
        Some(b) => req.send_string(b),
        None => req.call(),
    };

    match call {
        Ok(resp) => {
            let status = resp.status();
            let mut buf = Vec::new();
            let _ = resp.into_reader().take(5 * 1024 * 1024).read_to_end(&mut buf);
            ProbeResp {
                status,
                body: String::from_utf8_lossy(&buf).to_string(),
                elapsed: t0.elapsed().as_millis() as u64,
                transport_error: None,
                aborted: false,
            }
        }
        // ureq 把 4xx/5xx 也当成 Err，但响应体仍在里面 —— 必须取出来，
        // 否则「Key 无效」这类错误就只剩一个状态码，判不出原因。
        Err(ureq::Error::Status(code, resp)) => {
            let mut buf = Vec::new();
            let _ = resp.into_reader().take(5 * 1024 * 1024).read_to_end(&mut buf);
            ProbeResp {
                status: code,
                body: String::from_utf8_lossy(&buf).to_string(),
                elapsed: t0.elapsed().as_millis() as u64,
                transport_error: None,
                aborted: false,
            }
        }
        Err(ureq::Error::Transport(t)) => {
            let s = t.to_string();
            let aborted = s.contains("timed out") || s.contains("timeout");
            ProbeResp {
                status: 0,
                body: String::new(),
                elapsed: t0.elapsed().as_millis() as u64,
                transport_error: Some(s),
                aborted,
            }
        }
    }
}

fn fail(code: &str, message: String, level: &str, status: u16, latency: u64, detail: String) -> AiProbeResult {
    AiProbeResult {
        ok: false,
        level: level.to_string(),
        http_status: status,
        latency_ms: latency,
        code: code.to_string(),
        message,
        models: Vec::new(),
        detail,
    }
}

/// 执行一次完整探测（阻塞部分；由命令包装成 async）
pub fn probe_blocking(args: AiProbeArgs) -> AiProbeResult {
    let t0 = Instant::now();
    let key = args.api_key.trim().to_string();
    let model = args.model.trim().to_string();
    let base_url = args.base_url.trim().to_string();
    let timeout_ms = args.timeout_ms.unwrap_or(12_000).clamp(3_000, 30_000);
    let timeout = Duration::from_millis(timeout_ms);
    let auth = format!("Bearer {key}");

    if base_url.is_empty() {
        return fail("not_configured", "还没填 API 地址".into(), "none", 0, 0, String::new());
    }
    if key.is_empty() {
        return fail("not_configured", "还没填 API Key".into(), "none", 0, 0, String::new());
    }
    if model.is_empty() {
        return fail("not_configured", "还没填模型名称".into(), "none", 0, 0, String::new());
    }

    // ── ① GET /models：不花 token ──────────────────────────────
    let mut models_last_status: u16 = 0;
    let mut models_last_body = String::new();
    for url in args.models_urls.iter().filter(|u| !u.is_empty()) {
        let r = fetch_probe(url, "GET", None, &auth, timeout);
        if let Some(err) = &r.transport_error {
            let (code, msg) = if r.aborted {
                ("timeout", "探测超时，接口可能不可达".to_string())
            } else {
                ("network_error", format!("连不上接口：{err}"))
            };
            return fail(code, msg, "none", 0, r.elapsed, redact(&err, &key));
        }
        if (200..300).contains(&r.status) {
            if let Some(ids) = parse_models(&r.body) {
                let listed = ids.iter().any(|m| m == &model);
                let (code, message) = if listed {
                    ("ok", format!("接口正常，模型 {model} 可用"))
                } else {
                    (
                        "model_not_listed",
                        format!("接口正常，但 /models 列表里没看到 {model}（部分服务不列全，可先试着用）"),
                    )
                };
                return AiProbeResult {
                    ok: true,
                    level: "models".into(),
                    http_status: r.status,
                    latency_ms: r.elapsed,
                    code: code.into(),
                    message,
                    models: ids.into_iter().take(60).collect(),
                    detail: String::new(),
                };
            }
            // 2xx 但不是模型列表 —— 多半是把网关首页当接口了
            return fail(
                "bad_endpoint",
                "接口返回的不是模型列表，请检查 API 地址".into(),
                "models",
                r.status,
                r.elapsed,
                redact(&r.body, &key),
            );
        }
        // 明确的鉴权/额度类错误 —— 立刻终止
        if matches!(r.status, 401 | 403 | 402 | 429) {
            let (code, message) = classify(r.status, &r.body);
            let detail = redact(&extract_error_message(&r.body), &key);
            return fail(&code, message, "models", r.status, r.elapsed, detail);
        }
        // 404（该服务没开 /models）等 → 换下一个候选地址
        models_last_status = r.status;
        models_last_body = r.body.clone();
    }

    // ── ② POST /chat/completions（max_tokens=1）：不支持 /models 时的兜底 ──
    if !args.chat_url.is_empty() {
        let payload = serde_json::json!({
            "model": model,
            "messages": [{ "role": "user", "content": "ping" }],
            "max_tokens": 1,
            "temperature": 0,
            "stream": false,
        })
        .to_string();
        let r = fetch_probe(&args.chat_url, "POST", Some(&payload), &auth, timeout);
        if let Some(err) = &r.transport_error {
            let (code, msg) = if r.aborted {
                ("timeout", "探测超时，接口可能不可达".to_string())
            } else {
                ("network_error", format!("连不上接口：{err}"))
            };
            return fail(code, msg, "chat", 0, r.elapsed, redact(&err, &key));
        }
        if (200..300).contains(&r.status) {
            return AiProbeResult {
                ok: true,
                level: "chat".into(),
                http_status: r.status,
                latency_ms: r.elapsed,
                code: "ok".into(),
                message: format!("接口正常，模型 {model} 可用（已做一次最小调用）"),
                models: Vec::new(),
                detail: String::new(),
            };
        }
        let (code, message) = classify(r.status, &r.body);
        let detail = redact(&extract_error_message(&r.body), &key);
        return fail(&code, message, "chat", r.status, r.elapsed, detail);
    }

    // 没有 chat 兜底地址：把 models 阶段的失败结论报出来
    let (code, message) = classify(models_last_status, &models_last_body);
    let detail = redact(&extract_error_message(&models_last_body), &key);
    fail(
        &code,
        message,
        "models",
        models_last_status,
        t0.elapsed().as_millis() as u64,
        detail,
    )
}

/// Tauri 命令：AI 接口健康探测。
#[tauri::command]
pub async fn ai_probe(args: AiProbeArgs) -> Result<AiProbeResult, String> {
    // probe_blocking 内部已把「网络不通」等情形转成结构化的 AiProbeResult（code=network_error），
    // 不走 Err —— 所以这里直接 Ok 包一层，只有「任务本身跑不起来」才是真错误。
    Ok(tauri::async_runtime::spawn_blocking(move || probe_blocking(args))
        .await
        .map_err(|e| format!("网络任务执行失败: {e}"))?)
}
