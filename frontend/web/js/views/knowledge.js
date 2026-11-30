// 知识库问答模块：本地检索 E:\知识库 的 md 文件 → 把相关片段交给 DeepSeek 生成带出处的答案。
// 数据流：kb_search（本地、离线）拿到 Top-K 片段 → 拼 prompt → http_post_stream（DeepSeek）流式输出
//         → 答案下方列出「参考来源」（本地文件路径，可点开读全文）。
// 数据边界：默认只答本地知识库，库里没有就明确说没有（prompt 里约束）；是否联网由 API 端决定。
import { invoke, listen } from "../bus.js";
import { esc } from "../utils.js";
import { toast } from "../toast.js";
import { state } from "../state.js";
import { showDialog } from "./common.js";
import { ICON_SEARCH, ICON_AI } from "../icons.js";
// 端点拼接统一走 ai-endpoint.js：探测端点与实际调用端点必须一致，
// 否则会出现「体检说正常、一发问就 404」的割裂。
import { resolveEndpoint, normalizeBaseUrl } from "../ai-endpoint.js";
// AI 接口体检：发问前拦截 + 配置区「检测连接」按钮
import { check as aiCheck, preflight as aiPreflight, health as aiHealth, isConfigured as aiConfigured, invalidate as aiInvalidate } from "../ai-health.js";

const STYLE = `
.kb-wrap{display:grid;grid-template-columns:1fr 300px;gap:12px;height:100%;min-height:0}
.kb-main{display:flex;flex-direction:column;gap:12px;min-height:0;min-width:0}
.kb-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.kb-bar .spacer{flex:1}
.kb-status{font-size:12px;color:var(--text-dim,#8b929d)}
.kb-status.ready{color:#5ec27a}.kb-status.building{color:#e3b341}
/* AI 接口体检状态条：与顶栏「模型状态」胶囊同一套语义（绿=正常 黄=有隐患 红=异常） */
.kb-ai-status{font-size:12px;color:transparent;display:none}
.kb-ai-status:not(:empty){display:inline}
.kb-ai-status.is-ok{color:#5ec27a}
.kb-ai-status.is-warn{color:#e3b341}
.kb-ai-status.is-error{color:#ff7b72}
.kb-ai-status.is-idle{color:var(--text-faint,#6b7280)}
.kb-cfg{display:grid;grid-template-columns:1fr;gap:8px;padding:12px;border-radius:12px;
  border:1px solid var(--border,#3a3f4a);background:var(--bg-panel,#252a34)}
.kb-cfg label{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-dim,#9aa0aa)}
.kb-cfg input{flex:1;min-width:0;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#3a3f4a);
  background:var(--bg-input,#1e222b);color:var(--text,#e8eaed);font-size:13px}
.kb-chat{flex:1;min-height:140px;overflow:auto;display:flex;flex-direction:column;gap:12px;
  padding:12px;border-radius:12px;border:1px solid var(--border,#3a3f4a)}
.kb-msg{max-width:92%;padding:10px 12px;border-radius:10px;font-size:13px;line-height:1.6;white-space:pre-wrap;word-break:break-word}
.kb-msg.q{align-self:flex-end;background:#2b5bd0;color:#fff}
.kb-msg.a{align-self:flex-start;background:var(--bg-panel,#252a34);color:var(--text,#e8eaed)}
.kb-msg.a .kb-srcs{margin-top:10px;padding-top:8px;border-top:1px solid var(--border,#3a3f4a);font-size:11px;color:var(--text-dim,#8b929d)}
.kb-src{display:block;padding:3px 0;color:#7ab0ff;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kb-src:hover{text-decoration:underline}
.kb-src::before{content:"▸ ";color:#5ec27a}
.kb-composer{display:flex;gap:8px;align-items:flex-end}
.kb-composer textarea{flex:1;min-height:44px;max-height:140px;resize:none;padding:10px;border-radius:10px;
  border:1px solid var(--border,#3a3f4a);background:var(--bg-input,#1e222b);color:var(--text,#e8eaed);font-size:13px}
.kb-empty{color:var(--text-dim,#8b929d);font-size:13px;text-align:center;padding:24px}
.kb-thinking{color:var(--text-dim,#8b929d);font-style:italic}
/* ── 右栏：知识库文件列表（稍窄，只放文件） ── */
.kb-side{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0;
  border:1px solid var(--border,#3a3f4a);border-radius:12px;padding:10px;background:var(--bg-panel,#252a34)}
.kb-side-head{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--text,#e8eaed);
  flex:0 0 auto;min-height:20px}
/* ⛔ 头部图标必须钉死尺寸：SVG 在无约束的 flex 容器里会撑满整栏，渲染成一个巨大黑圆 */
.kb-side-head svg{width:14px;height:14px;flex:0 0 auto}
.kb-side-head .kb-side-count{margin-left:auto;font-size:11px;font-weight:400;color:var(--text-dim,#8b929d)}
.kb-side-search{padding:7px 9px;border-radius:8px;border:1px solid var(--border,#3a3f4a);
  background:var(--bg-input,#1e222b);color:var(--text,#e8eaed);font-size:12px;flex:0 0 auto}
/* ⛔ flex:1 + overflow:auto 的滚动区里，子项默认 flex-shrink:1 会被压扁重叠 —— 必须禁止收缩 */
.kb-filelist{flex:1 1 0;overflow-y:auto;overflow-x:hidden;display:flex;flex-direction:column;gap:2px;min-height:0}
.kb-file{flex:0 0 auto;min-width:0;padding:7px 9px;border-radius:8px;cursor:pointer;font-size:12px;
  color:var(--text,#e8eaed);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.4}
.kb-file:hover{background:var(--bg-input,#1e222b)}
.kb-file.active{background:#2b5bd033;color:#7ab0ff}
.kb-file .kb-file-rel{display:block;font-size:10px;color:var(--text-dim,#8b929d);overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap;margin-top:2px}
.kb-side-empty{color:var(--text-dim,#8b929d);font-size:12px;text-align:center;padding:20px;flex:0 0 auto}
/* 窄屏（浮层宽度不足时右栏折叠到底部） */
@media (max-width: 1000px){
  .kb-wrap{grid-template-columns:1fr}
  .kb-side{max-height:220px}
}
`;

// 从 API Key 里推断 baseUrl（用户可能只填了 key）
// ⚠ 端点拼接已统一到 ai-endpoint.js 的 resolveEndpoint ——
//   原来这里自己拼 `baseUrl + "/chat/completions"`，遇到需要带 /v1 的服务（OpenAI 系、
//   DeepSeek 官方文档写法）就会 404；而且与基金 AI 的拼接规则不一致，
//   同一个地址在两处表现不同。现在两处共用同一份规则。
function normalizeUrl(u) {
  return normalizeBaseUrl(u) || "https://api.deepseek.com";
}

export function renderKnowledge(view) {
  view.header.style.display = "none";
  const el = view.body;
  if (!el.querySelector("style[data-kb]")) {
    const s = document.createElement("style");
    s.setAttribute("data-kb", "1");
    s.textContent = STYLE;
    el.appendChild(s);
  }

  // AI 配置复用 state.fund.ai（唯一真相），与基金管家 AI 共用一套 key。
  let ai = { baseUrl: "https://api.deepseek.com", model: "deepseek-chat", apiKey: "", temperature: 0.3, maxTokens: 1500 };
  let kbCfg = { vaultPath: "E:\\知识库", excludeDirs: [] };
  let hits = [];
  let busy = false;
  let unlisten = null;
  let streamId = null;

  el.insertAdjacentHTML("beforeend", `
    <div class="kb-wrap">
      <div class="kb-main">
        <div class="kb-bar">
          <span class="kb-status" id="kb-status">索引状态：检查中…</span>
          <span class="kb-ai-status" id="kb-ai-status"></span>
          <span class="spacer"></span>
          <button class="btn-ghost" id="kb-check">检测连接</button>
          <button class="btn-ghost" id="kb-rebuild">重建索引</button>
          <button class="btn-ghost" id="kb-cfg-toggle">配置</button>
        </div>
        <div class="kb-cfg" id="kb-cfg" style="display:none">
          <label>知识库路径<input id="kb-path" spellcheck="false" /></label>
          <label>排除文件夹<input id="kb-exclude" placeholder="如：归档, 私密, node_modules" spellcheck="false" /></label>
          <label>API 地址<input id="kb-url" placeholder="https://api.deepseek.com" spellcheck="false" /></label>
          <label>模型<input id="kb-model" placeholder="deepseek-chat" spellcheck="false" /></label>
          <label>API Key<input id="kb-key" type="password" placeholder="sk-…（与基金管家 AI 共用）" autocomplete="off" /></label>
          <div class="nas-bar" style="display:flex;gap:8px">
            <button class="btn-primary" id="kb-save">保存配置</button>
            <span class="kb-status">Key 只存本机，不上传；排除文件夹按名字过滤（逗号分隔），保存后自动重建索引</span>
          </div>
        </div>
        <div class="kb-chat" id="kb-chat">
          <div class="kb-empty">问一个知识库里的问题，例如「CIGS 薄膜光伏的减碳效益有哪些？」</div>
        </div>
        <div class="kb-composer">
          <textarea id="kb-q" placeholder="输入问题，Enter 直接发送，Shift+Enter 换行…"></textarea>
          <button class="btn-primary" id="kb-send">${ICON_AI} 问</button>
        </div>
      </div>
      <aside class="kb-side">
        <div class="kb-side-head">${ICON_SEARCH}知识库文件<span class="kb-side-count" id="kb-file-count"></span></div>
        <input class="kb-side-search" id="kb-file-filter" placeholder="按文件名过滤…" spellcheck="false" />
        <div class="kb-filelist" id="kb-filelist">
          <div class="kb-side-empty">加载中…</div>
        </div>
      </aside>
    </div>
  `);

  const $ = (id) => el.querySelector("#" + id);
  const chat = $("kb-chat");

  // ── 右栏：知识库文件清单（可过滤、点开读全文） ──
  let kbFiles = [];
  function renderFileList() {
    const kw = ($("kb-file-filter").value || "").trim().toLowerCase();
    const list = kw ? kbFiles.filter((f) => (f.title + " " + f.rel).toLowerCase().includes(kw)) : kbFiles;
    $("kb-file-count").textContent = `${list.length} 篇`;
    const box = $("kb-filelist");
    if (!list.length) { box.innerHTML = `<div class="kb-side-empty">${kw ? "没有匹配的文件" : "知识库为空或未配置"}</div>`; return; }
    box.innerHTML = list.map((f, i) =>
      `<div class="kb-file" data-i="${i}" title="${esc(f.path)}">${esc(f.title)}<span class="kb-file-rel">${esc(f.rel)}</span></div>`).join("");
    box.querySelectorAll(".kb-file").forEach((n) => {
      n.addEventListener("click", async () => {
        const f = list[Number(n.dataset.i)];
        try {
          const full = await invoke("kb_read_file", { path: f.path });
          await showDialog({ title: f.title, message: full.slice(0, 6000), okText: "关闭", showCancel: false });
        } catch (e) { toast("读取失败：" + (typeof e === "string" ? e : e.message)); }
      });
    });
  }
  invoke("kb_list_files", { limit: 2000 }).then((files) => {
    kbFiles = Array.isArray(files) ? files : [];
    renderFileList();
  }).catch(() => {
    $("kb-filelist").innerHTML = `<div class="kb-side-empty">文件列表不可用</div>`;
  });
  $("kb-file-filter").addEventListener("input", renderFileList);

  // 读知识库配置 + 索引状态
  invoke("kb_load_config").then((c) => {
    if (!c) return;
    kbCfg = { ...kbCfg, ...c };
    $("kb-path").value = kbCfg.vaultPath || "";
    $("kb-exclude").value = Array.isArray(kbCfg.excludeDirs) ? kbCfg.excludeDirs.join(", ") : "";
  }).catch(() => {});

  // 读 AI 配置（复用 fund.ai）
  invoke("load_state").then((s) => {
    const a = s && s.fund && s.fund.ai;
    if (a) {
      ai = { ...ai, ...a };
      $("kb-url").value = ai.baseUrl || "";
      $("kb-model").value = ai.model || "";
      $("kb-key").value = ai.apiKey || "";
    }
  }).catch(() => {});

  async function refreshStatus() {
    const st = await invoke("kb_status").catch(() => null);
    const s = $("kb-status");
    if (!st) { s.textContent = "索引状态：不可用"; s.className = "kb-status"; return; }
    if (st.building) {
      s.textContent = `索引构建中… 已扫描 ${st.scanned} 个文件`;
      s.className = "kb-status building";
      setTimeout(refreshStatus, 1500);
    } else {
      s.textContent = `索引就绪：${st.count} 篇文档（${st.root}）`;
      s.className = "kb-status ready";
    }
  }
  refreshStatus();

  $("kb-rebuild").addEventListener("click", async () => {
    const ok = await invoke("kb_rebuild").catch(() => false);
    toast(ok ? "已开始重建索引" : "索引正在构建中");
    refreshStatus();
  });

  $("kb-cfg-toggle").addEventListener("click", () => {
    const box = $("kb-cfg");
    box.style.display = box.style.display === "none" ? "grid" : "none";
  });

  $("kb-save").addEventListener("click", async () => {
    kbCfg.vaultPath = $("kb-path").value.trim();
    // 排除文件夹：逗号/中文逗号分隔；系统内置排除（.obsidian/.git 等）后端已带，无需重复填
    kbCfg.excludeDirs = $("kb-exclude").value
      .split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    ai.baseUrl = normalizeUrl($("kb-url").value);
    ai.model = $("kb-model").value.trim() || "deepseek-chat";
    ai.apiKey = $("kb-key").value.trim();
    try {
      await invoke("kb_save_config", { config: kbCfg });
      // 写回 state.fund.ai（保持与基金管家同一份 key）
      const s = await invoke("load_state").catch(() => ({})) || {};
      s.fund = s.fund || {};
      s.fund.ai = { ...(s.fund.ai || {}), ...ai };
      await invoke("save_state", { state: s });
      // 同步内存里的 state 单例 —— ai-health.js / 基金 AI 都直接读它。
      // 原来这里只 invoke("save_state") 直写磁盘，内存里的 state.fund.ai 还是旧值，
      // 会出现「刚保存的新 Key，体检却还在用旧 Key 探」的不一致。
      state.fund = state.fund || {};
      state.fund.ai = { ...(state.fund.ai || {}), ...ai };
      // 配置变了 → 旧的体检结论作废（否则新 Key 会被旧结论误拦）
      aiInvalidate();
      toast("配置已保存（Key 仅存本机）");
      refreshStatus();
      renderAiStatus();
    } catch (e) { toast("保存失败：" + (typeof e === "string" ? e : e.message)); }
  });

  const $q = $("kb-q");
  $q.addEventListener("keydown", (e) => {
    // Enter 直接发送（Shift+Enter / Ctrl+Enter 换行，符合聊天软件习惯）
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); }
  });
  $("kb-send").addEventListener("click", ask);

  // ── AI 接口检测 ──────────────────────────────────────────────
  // 「检测连接」按钮：立刻探一次，把结论写在工具条上（绿/黄/红）。
  // 不只是给个「好/坏」，还要说清是哪一类问题（Key 失效？余额不足？地址写错？）
  function renderAiStatus(res) {
    const el = $("kb-ai-status");
    if (!el) return;
    const h = res || aiHealth();
    if (!h || !h.checkedAt) { el.textContent = ""; el.className = "kb-ai-status"; return; }
    const tone = h.status === "ok" ? "ok" : h.status === "warn" ? "warn"
      : h.status === "unconfigured" ? "idle" : "error";
    const label = h.status === "ok" ? "模型接口正常" : (h.message || "接口异常");
    el.textContent = label;
    el.className = "kb-ai-status is-" + tone;
    el.title = `${h.message || ""}${h.detail ? "\n" + h.detail : ""}`;
  }

  $("kb-check").addEventListener("click", async () => {
    const btn = $("kb-check");
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = "检测中…";
    // 用界面上已填的值来探（还没保存时也能测），而不是 state 里的旧值
    const cfg = {
      baseUrl: normalizeBaseUrl($("kb-url").value) || (ai.baseUrl || ""),
      model: ($("kb-model").value || ai.model || "").trim(),
      apiKey: ($("kb-key").value || ai.apiKey || "").trim(),
    };
    const res = await aiCheck({ cfg, force: true });
    renderAiStatus(res);
    btn.disabled = false;
    btn.textContent = old;
    toast(res && res.status === "ok" ? "检测通过：" + res.message
      : res && res.status === "unconfigured" ? "请先填写接口地址、模型和 API Key"
      : "检测未通过：" + (res ? res.message : "未知错误"));
  });

  renderAiStatus();

  function addMsg(role, text) {
    if (chat.querySelector(".kb-empty")) chat.innerHTML = "";
    const div = document.createElement("div");
    div.className = "kb-msg " + (role === "q" ? "q" : "a");
    if (role === "q") {
      div.textContent = text;
    } else {
      // 出处由 appendSources() 在检索成功后插入，这里只建正文容器
      div.innerHTML = `<span class="kb-body"></span>`;
    }
    chat.appendChild(div);
    chat.scrollTop = chat.scrollHeight;
    return div;
  }

  // 出处区渲染（检索成功即调用；点击出处读全文）
  function appendSources(msgEl, sourceHits) {
    if (!sourceHits || !sourceHits.length || msgEl.querySelector(".kb-srcs")) return;
    const box = document.createElement("div");
    box.className = "kb-srcs";
    box.innerHTML = `<div style="margin-bottom:4px">参考来源（本地知识库）：</div>` +
      sourceHits.map((h, i) =>
        `<span class="kb-src" data-i="${i}" title="${esc(h.path)}">${esc(h.title || h.path.split(/[\\/]/).pop())}</span>`).join("");
    box.querySelectorAll(".kb-src").forEach((sp) => {
      sp.addEventListener("click", async () => {
        const h = sourceHits[Number(sp.dataset.i)];
        try {
          const full = await invoke("kb_read_file", { path: h.path });
          await showDialog({ title: h.path.split(/[\\/]/).pop(), message: full.slice(0, 6000), okText: "关闭", showCancel: false });
        } catch (e) { toast("读取失败：" + (typeof e === "string" ? e : e.message)); }
      });
    });
    msgEl.appendChild(box);
  }

  async function ask() {
    if (busy) { toast("正在回答中，请稍候"); return; }
    const q = $q.value.trim();
    if (!q) return;
    // 用户在配置面板里填了 key 但没点保存也能直接问：ask 时兜底读输入框。
    const keyInput = ($("kb-key").value || "").trim();
    if (keyInput) ai.apiKey = keyInput;
    const urlInput = ($("kb-url").value || "").trim();
    if (urlInput) ai.baseUrl = urlInput;
    const modelInput = ($("kb-model").value || "").trim();
    if (modelInput) ai.model = modelInput;
    if (!ai.apiKey) { toast("请点「配置」填入 DeepSeek API Key"); return; }

    // ── 发问前拦截（关键）──────────────────────────────────────
    // 后台体检已经知道接口坏着（Key 失效 / 余额不足 / 端点写错），就别再发一次
    // 等 30~120 秒才报错的请求。直接把原因摆出来，并提示怎么修。
    // 只在结论「新鲜」时拦 —— 太旧的结论可能已经过时，拦了反而误伤。
    const blocked = aiPreflight();
    if (blocked) {
      toast("接口异常：" + blocked);
      $("kb-cfg").style.display = "grid";   // 顺手把配置区摊开，让用户能直接改
      renderAiStatus();
      return;
    }
    busy = true;
    $("kb-send").disabled = true;
    addMsg("q", q);
    const answerEl = addMsg("a", "");
    const bodyEl = answerEl.querySelector(".kb-body");
    bodyEl.innerHTML = `<span class="kb-thinking">正在检索本地知识库…</span>`;

    try {
      // 1) 本地检索
      hits = await invoke("kb_search", { query: q, limit: 6 }).catch(() => []);
      if (!hits || !hits.length) {
        bodyEl.textContent = "本地知识库里没有检索到相关内容。按你定的规矩，我不凭空编答案——请换个说法，或确认资料是否已进库。";
        busy = false; $("kb-send").disabled = false;
        return;
      }
      bodyEl.textContent = "已找到相关资料，正在组织答案…";
      // 检索到就立刻展示出处（不等 AI 回答完，用户能马上确认依据）
      appendSources(answerEl, hits);

      // 2) 拼 prompt（严格基于本地片段）
      const context = hits.map((h, i) =>
        `【资料${i + 1}】${h.title}\n来源：${h.path}\n内容：${h.snippet}`).join("\n\n");
      const messages = [
        { role: "system", content: "你是知识库问答助手。只能根据用户提供的【资料】回答，不要编造资料里没有的内容。如果资料不足以回答，就明确说「本地知识库里没有足够信息」。回答用中文，条理清晰，并在关键结论后用 [资料N] 标注出处编号。" },
        { role: "user", content: `问题：${q}\n\n${context}` },
      ];

      // 3) 流式调用 DeepSeek
      streamId = "kb-" + Date.now();
      let answer = "";
      let streamError = "";
      const parser = makeSseParser((chunk) => {
        answer += chunk;
        bodyEl.textContent = answer;
        chat.scrollTop = chat.scrollHeight;
      });
      unlisten = await listen("fund-ai://stream", (p) => {
        if (!p || p.id !== streamId) return;
        if (p.chunk) parser.feed(p.chunk);
        if (p.error) streamError = String(p.error);
        if (p.done) {
          if (!answer.trim()) bodyEl.textContent = "模型未返回内容：" + (streamError || parser.error || "请检查 API Key 与模型设置");
          cleanup();
        }
      });
      await invoke("http_post_stream", {
        streamId,
        url: resolveEndpoint(ai.baseUrl),
        body: JSON.stringify({ model: ai.model, stream: true, messages, temperature: ai.temperature ?? 0.3, max_tokens: ai.maxTokens ?? 1500 }),
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + ai.apiKey },
        timeoutMs: 120000,
      });
      // 兜底：若 5s 内没收到 done，也解除 busy（防止事件丢失卡死）
      setTimeout(() => { if (busy) cleanup(); }, 120000);
    } catch (e) {
      bodyEl.textContent = "问答失败：" + (typeof e === "string" ? e : e.message);
      cleanup();
    }

    function cleanup() {
      busy = false;
      $("kb-send").disabled = false;
      try { unlisten && unlisten(); } catch (_) {}
      unlisten = null;
      if (streamId) invoke("http_stream_cancel", { streamId }).catch(() => {});
    }
  }

  view.onDestroy(() => {
    try { unlisten && unlisten(); } catch (_) {}
    if (streamId) invoke("http_stream_cancel", { streamId }).catch(() => {});
  });
}

// 精简 SSE 解析：逐块喂入，回调纯文本增量。与 fund-ai.js 的 createStreamParser 同协议。
function makeSseParser(onDelta) {
  let carry = "";
  let error = "";
  const api = {
    get error() { return error; },
    feed(chunk) {
      carry += chunk;
      let idx;
      while ((idx = carry.indexOf("\n")) >= 0) {
        const line = carry.slice(0, idx).trim();
        carry = carry.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        let j;
        try { j = JSON.parse(data); } catch (_) { continue; }
        if (j && j.error) { error = String(j.error.message || j.error.code || "接口报错"); continue; }
        const ch = Array.isArray(j && j.choices) ? j.choices[0] : null;
        if (!ch) continue;
        const d = ch.delta || {};
        let piece = d.content;
        if (Array.isArray(piece)) piece = piece.map((p) => (typeof p === "string" ? p : (p && p.text) || "")).join("");
        if (typeof piece === "string" && piece) onDelta(piece);
      }
    },
  };
  return api;
}
