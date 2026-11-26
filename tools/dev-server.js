#!/usr/bin/env node
// DeskOverlay 本地开发服务（零依赖，Node 18+）
// 作用：① 静态托管 frontend/web ② /api/invoke 接管 Tauri 命令 ③ /api/events SSE 推送流式回答
// 浏览器模式与 Rust 后端是同一命令面；将来打包 exe 时删掉本文件即可由 Rust 接管。
const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const ROOT = path.join(__dirname, "..", "frontend", "web");
const PORT = Number(process.env.PORT) || 1420;
const cfg = require("./lib/config");
const webdav = require("./lib/webdav");
const kb = require("./lib/knowledge");
const desk = require("./lib/deskorganize");

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".png": "image/png",
  ".woff2": "font/woff2", ".mp3": "audio/mpeg", ".mp4": "video/mp4",
};

// ---------- SSE 事件总线 ----------
const sseClients = new Set();
function emit(event, payload) {
  const line = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try { res.write(line); } catch (_) { sseClients.delete(res); }
  }
}

// ---------- 命令实现 ----------
const STREAM_CANCEL = new Map();
const impl = {
  // 状态：与 Rust state.json 共用同一份（路径由 config 决定）
  load_state: () => cfg.loadState(),
  save_state: (a) => cfg.saveState(a.state),

  // 数据目录信息（对用户透明：当前数据存哪、由哪个来源决定）
  data_location: () => cfg.dataLocationInfo(),

  // NAS
  nas_load_config: () => cfg.loadNas(),
  nas_save_config: (a) => cfg.saveNas(a.config),
  nas_test_connection: (a) => webdav.test(a.cfg || cfg.loadNas()),
  nas_list: (a) => webdav.list(a.cfg || cfg.loadNas(), a.path),
  nas_mkdir: (a) => webdav.mkdir(a.cfg || cfg.loadNas(), a.path),
  nas_delete: (a) => webdav.remove(a.cfg || cfg.loadNas(), a.path),
  nas_upload: (a) => webdav.upload(a.cfg || cfg.loadNas(), a.remotePath, a.localPath),
  nas_download: (a) => webdav.download(a.cfg || cfg.loadNas(), a.remotePath, a.localPath),

  // 知识库
  kb_load_config: () => cfg.loadKb(),
  kb_save_config: (a) => {
    cfg.saveKb(a.config);
    kb.build(a.config);
    return true;
  },
  kb_status: () => kb.status(),
  kb_rebuild: () => kb.build(cfg.loadKb()),
  kb_search: (a) => kb.search(a.query, a.limit || 6),
  kb_read_file: (a) => kb.readFile(a.path),

  // 通用 HTTP：基金 AI 等非流式调用
  http_get: async (a) => {
    const r = await fetch(a.url, { headers: a.headers || {} });
    return { status: r.status, body: await r.text() };
  },
  http_post: async (a) => {
    const r = await fetch(a.url, {
      method: "POST",
      headers: a.headers || { "Content-Type": "application/json" },
      body: typeof a.body === "string" ? a.body : JSON.stringify(a.body || {}),
    });
    return { status: r.status, body: await r.text() };
  },
  http_get_bytes: async (a) => {
    const r = await fetch(a.url, { headers: a.headers || {} });
    const b = Buffer.from(await r.arrayBuffer());
    return { status: r.status, base64: b.toString("base64") };
  },

  // 流式 POST：OpenAI 兼容接口（端砚/DeepSeek/OpenAI/自定义均可）
  http_post_stream: async (a) => {
    const id = a.streamId || "s" + Date.now();
    const controller = new AbortController();
    STREAM_CANCEL.set(id, controller);
    (async () => {
      try {
        const r = await fetch(a.url, {
          method: "POST",
          headers: a.headers || { "Content-Type": "application/json" },
          body: typeof a.body === "string" ? a.body : JSON.stringify(a.body || {}),
          signal: controller.signal,
        });
        if (!r.ok) {
          const txt = (await r.text()).slice(0, 500);
          emit("fund-ai://stream", { id, error: `HTTP ${r.status}: ${txt}` });
          emit("fund-ai://stream", { id, done: true });
          return;
        }
        const decoder = new TextDecoder("utf-8");
        let carry = "";
        for await (const buf of r.body) {
          carry += decoder.decode(buf, { stream: true });
          let i;
          while ((i = carry.indexOf("\n")) >= 0) {
            const line = carry.slice(0, i).trim();
            carry = carry.slice(i + 1);
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (data === "[DONE]") continue;
            let j;
            try { j = JSON.parse(data); } catch (_) { continue; }
            if (j.error) {
              emit("fund-ai://stream", { id, error: String(j.error.message || j.error.code || "接口报错") });
              continue;
            }
            const ch = Array.isArray(j.choices) ? j.choices[0] : null;
            const d = ch && ch.delta;
            if (!d) continue;
            let piece = d.content;
            if (Array.isArray(piece)) piece = piece.map((p) => (typeof p === "string" ? p : (p && p.text) || "")).join("");
            if (typeof piece === "string" && piece) emit("fund-ai://stream", { id, chunk: piece });
          }
        }
      } catch (e) {
        if (e.name !== "AbortError") emit("fund-ai://stream", { id, error: String(e.message || e) });
      } finally {
        STREAM_CANCEL.delete(id);
        emit("fund-ai://stream", { id, done: true });
      }
    })();
    return null;
  },
  http_stream_cancel: (a) => {
    const c = STREAM_CANCEL.get(a.streamId);
    if (c) { c.abort(); STREAM_CANCEL.delete(a.streamId); }
    return true;
  },

  // 桌面收纳：扫描只读；整理需显式确认；可撤销
  list_desktop_files: (a) => desk.scan(a.dir),
  desk_scan: (a) => desk.scan(a.dir),
  desk_rules: () => desk.loadRules(),
  desk_save_rules: (a) => desk.saveRules(a.rules),
  desk_organize_apply: (a) => desk.apply(a.plan, a.batchLimit),
  desk_organize_undo: (a) => desk.undo(a.id),
  desk_organize_log: () => desk.readLog(),

  // 文件对话框：浏览器安全限制下退化为提示，由可填写路径替代
  pick_file: () => { throw new Error("浏览器模式请直接填写本地路径"); },
  pick_folder: () => { throw new Error("浏览器模式请直接填写本地路径"); },

  // 纯桌面能力：明确告知不可用，不静默成功
  quit_app: () => { throw new Error("浏览器模式无需退出"); },
  set_autostart: () => { throw new Error("浏览器模式不支持开机自启"); },
  autostart_status: () => false,
  set_eyecare_config: () => { throw new Error("护眼色温需要桌面版"); },
  eyecare_status: () => ({ enabled: false }),
  show_lyric: () => { throw new Error("桌面歌词需要桌面版"); },
  hide_lyric: () => { throw new Error("桌面歌词需要桌面版"); },
  show_lock: () => { throw new Error("锁屏需要桌面版"); },
  start_system_sampling: () => ({ cpu: 0, mem: 0 }),
};

// 未知命令：返回明确错误，避免前端把 undefined 当成功
async function dispatch(command, args) {
  const fn = impl[command];
  if (!fn) throw new Error(`命令 ${command} 在浏览器模式下未实现（需桌面版或后续阶段）`);
  return await fn(args || {});
}

// ---------- HTTP 服务 ----------
function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" });
  res.end(body);
}

function serveStatic(req, res, urlPath) {
  if (urlPath === "/") urlPath = "/index.html";
  const fp = path.normalize(path.join(ROOT, urlPath));
  if (!fp.startsWith(ROOT)) { res.writeHead(403); res.end("Forbidden"); return; }
  fs.readFile(fp, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("404 Not Found: " + urlPath);
      return;
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(fp).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://localhost");
  const p = decodeURIComponent(u.pathname);

  if (p === "/api/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });
    res.write(": connected\n\n");
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
    return;
  }

  if (p === "/api/invoke" && req.method === "POST") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    try {
      const { command, args } = JSON.parse(raw || "{}");
      const result = await dispatch(command, args);
      json(res, 200, { ok: true, result: result === undefined ? null : result });
    } catch (e) {
      json(res, 200, { ok: false, error: String(e && e.message ? e.message : e) });
    }
    return;
  }

  if (p === "/api/status") {
    json(res, 200, { ok: true, web: true, kb: kb.status(), port: PORT });
    return;
  }

  if (p.startsWith("/api/nas-stream")) {
    try {
      const args = JSON.parse(u.searchParams.get("args") || "{}");
      const c = args.cfg || cfg.loadNas();
      await webdav.stream(c, args.path, req, res);
    } catch (e) {
      res.writeHead(500); res.end(String(e.message || e));
    }
    return;
  }

  if (p.startsWith("/api/")) { json(res, 404, { ok: false, error: "no such api" }); return; }
  serveStatic(req, res, p);
});

// 启动即建索引（静默，失败不影响页面）
kb.build(cfg.loadKb());
server.listen(PORT, () => {
  console.log(`DeskOverlay 本地服务已启动：http://localhost:${PORT}`);
  console.log(`静态目录：${ROOT}`);
  console.log(`知识库索引：${kb.status().count} 篇（${kb.status().root || '未配置'}）`);
});
