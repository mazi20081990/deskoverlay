#!/usr/bin/env node
// DeskOverlay 本地开发服务（零依赖，Node 18+）
// 作用：① 静态托管 frontend/web ② /api/invoke 接管 Tauri 命令 ③ /api/events SSE 推送流式回答
// 浏览器模式与 Rust 后端是同一命令面；将来打包 exe 时删掉本文件即可由 Rust 接管。
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { exec, spawn } = require("child_process");
const { URL } = require("url");

const ROOT = path.join(__dirname, "..", "frontend", "web");
const PORT = Number(process.env.PORT) || 1420;
const cfg = require("./lib/config");
const webdav = require("./lib/webdav");
const kb = require("./lib/knowledge");
const desk = require("./lib/deskorganize");
const aiProbe = require("./lib/ai-probe");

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

// 桌面文件列表（文件中心用）：字段对齐 Rust 的 DesktopFile（desktopDir 见文件下方，函数声明会提升）。
function listDesktopFiles() {
  const dir = desktopDir();
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "desktop.ini" || e.name.startsWith(".")) continue;
    const isDir = e.isDirectory();
    out.push({
      name: e.name,
      ext: isDir ? "" : (path.extname(e.name).replace(/^\./, "") || "").toLowerCase(),
      is_dir: isDir,
    });
  }
  return out;
}

// 项目管理清单：扫描指定项目目录下的文件（文件名比对用）。
// ⚠ 只读文件名 / 大小 / 修改时间，不读文件内容；深度与数量都设上限，
//   免得误选到整个 D 盘时把 dev-server 卡死。
const PROJECT_SKIP_DIRS = new Set([
  "node_modules", ".git", ".svn", ".obsidian", "__pycache__", "dist", "build",
  "target", ".venv", "venv", ".idea", ".vscode", "AppData", "System32",
]);
function scanProjectDir(dir) {
  if (typeof dir !== "string" || !dir.trim()) throw new Error("请先填写项目目录");
  const root = path.resolve(dir.trim());
  if (!fs.existsSync(root)) throw new Error(`项目目录不存在：${root}`);
  if (!fs.statSync(root).isDirectory()) throw new Error(`不是目录：${root}`);
  const files = [];
  const stack = [[root, 0]];
  const MAX = 5000;
  while (stack.length && files.length < MAX) {
    const [cur, depth] = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      if (files.length >= MAX) break;
      if (e.name.startsWith(".") || PROJECT_SKIP_DIRS.has(e.name)) continue;
      const full = path.join(cur, e.name);
      let st;
      try { st = fs.statSync(full); } catch (_) { continue; }
      if (e.isDirectory()) {
        if (depth < 6) stack.push([full, depth + 1]);
      } else if (e.isFile()) {
        files.push({ name: e.name, path: full, size: st.size, mtime: st.mtimeMs });
      }
    }
  }
  return { root, files, truncated: files.length >= MAX };
}

// ---------- 命令实现 ----------
const STREAM_CANCEL = new Map();
let eyeCareCfg = { enabled: false, kelvin: 4500, brightness: 90, contrast: 95, mode: "manual" };
const impl = {
  // 状态：与 Rust state.json 共用同一份（路径由 config 决定）
  load_state: () => cfg.loadState(),
  save_state: (a) => cfg.saveState(a.state),

  // 数据目录信息（对用户透明：当前数据存哪、由哪个来源决定）
  data_location: () => cfg.dataLocationInfo(),
  // 设置页「资料保存位置」：写 data-location.json（重启生效）
  set_data_location: (a) => cfg.setDataLocation(a.dir),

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
  kb_list_files: (a) => kb.listFiles(a.limit || 500),

  // 通用 HTTP：基金/诗词/天气等非流式调用。
  // ⚠ 返回值必须与 Rust 版对齐：直接返回响应 body 字符串（不是 {status, body} 对象）。
  //   前端（fund.js / poem.js 等）按「拿到纯文本」写的历史代码，包一层对象会全站
  //   JSON.parse("[object Object]") 静默失败 —— 诗词刷新不了、基金加载失败都是这个根因。
  // GBK 系：新浪行情等老接口返回 GBK/GB18030，Node fetch 按 UTF-8 解会乱码 ——
  //   按 content-type 提取 charset 用对应 TextDecoder 解码（Node 内置，零依赖）。
  http_get: async (a) => {
    // 12s 超时：诗词/电台这些第三方接口偶尔握手卡住，fetch 默认无限等，
    // 前端就一直停在「取诗中…」。超时后抛错 → 前端换源 / 显示兜底。
    const r = await fetch(a.url, { headers: a.headers || {}, signal: AbortSignal.timeout(a.timeoutMs || 12000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    const cs = ct.match(/charset=([\w-]+)/)?.[1] || "";
    if (/^gb/.test(cs)) {
      const buf = Buffer.from(await r.arrayBuffer());
      return new TextDecoder("gb18030").decode(buf); // gb18030 是 gbk/gb2312 的超集，通吃
    }
    return await r.text();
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

  // AI 接口健康探测：判断「Key 是否还有效 / 模型是否还在 / 端点是否写对 / 余额是否够」。
  // 与 Rust 侧 ai_probe.rs 行为契约一致（字段名与判定语义都相同）。
  // 入参由前端 ai-endpoint.js 算好：baseUrl / modelsUrls[] / chatUrl / model / apiKey。
  // ⚠ 探测用的地址必须和实际调用用的地址一致，否则「探测通过但一调就挂」。
  ai_probe: async (a) => aiProbe.probe(a),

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
  // 文件中心专用：Rust 端 DesktopFile{name,ext,is_dir} 的形状。
  // ⛔ 原实现直接复用 desk.scan()，它返回的是整理用的 {isDir,target,ruleId} 且**没有 ext** ——
  //    前端按 f.ext 分类全部落进「其他」，图标一律回形针（YG 2026-11-26 反馈图标没改）。
  list_desktop_files: () => listDesktopFiles(),
  // 项目管理清单：扫描项目目录，前端按清单关键字比对（YG 2026-11-29）
  project_scan: (a) => scanProjectDir(a && a.dir),
  desk_scan: (a) => desk.scan(a.dir),
  desk_rules: () => desk.loadRules(),
  desk_save_rules: (a) => desk.saveRules(a.rules),
  desk_organize_apply: (a) => desk.apply(a.plan, a.batchLimit),
  desk_organize_undo: (a) => desk.undo(a.id),
  desk_organize_log: () => desk.readLog(),

  // 文件对话框：浏览器安全限制下退化为提示，由可填写路径替代
  pick_file: () => { throw new Error("浏览器模式请直接填写本地路径"); },
  pick_folder: () => { throw new Error("浏览器模式请直接填写本地路径"); },

  // ── 护眼：网页版由前端 CSS 暖色滤镜生效（桌面版走显卡 Gamma）──
  //   后端只记录最近一次配置，status 返回 active=enabled，
  //   让前端「已开启但未生效」的判定在网页版不再误报。
  set_eyecare_config: (a) => {
    eyeCareCfg = { ...eyeCareCfg, ...(a || {}) };
    return { ...eyeCareCfg, active: !!eyeCareCfg.enabled };
  },
  eyecare_status: () => ({ ...eyeCareCfg, active: !!eyeCareCfg.enabled, webSim: true }),
  restore_native_color: () => {
    eyeCareCfg = { ...eyeCareCfg, enabled: false };
    return true;
  },

  // ── 文本读写（网页版真实可用）：签到积分快照 / 导出 CSV / 导出 Markdown ──
  read_text_file: (a) => {
    const p = String(a.path || "");
    if (!p) throw new Error("缺少 path");
    return fs.readFileSync(p, "utf8"); // 不存在/无权限 → 抛错，前端 allSettled 降级为「—」
  },
  export_text_file: (a) => {
    const name = String(a.defaultName || "export.txt").replace(/[\\/:*?"<>|]/g, "_");
    // 2026-11-26：支持前端传入目标目录（设置 → 存储 → 笔记导出位置）。
    // 传了就用它（不存在则创建），没传仍是系统「下载」目录。
    // ⛔ 桌面版(Tauri)忽略 dir，仍弹系统另存为 —— 不要以为这里能跨平台统一。
    const custom = String(a.dir || "").trim();
    const dir = custom || path.join(os.homedir(), "Downloads");
    fs.mkdirSync(dir, { recursive: true });
    // 重名不覆盖：追加 (1) (2)…
    let target = path.join(dir, name);
    if (fs.existsSync(target)) {
      const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
      for (let i = 1; fs.existsSync(target); i++) target = path.join(dir, `${base}(${i})${ext}`);
    }
    fs.writeFileSync(target, String(a.content || ""), "utf8");
    return target;
  },

  // ── 主题背景图：浏览器不能 file:// 任意路径 → base64 dataURL ──
  prepare_wallpaper: () => ({ ok: false }), // 前端自动回退 read_bg_data_url
  read_bg_data_url: (a) => {
    const p = String(a.path || "");
    if (!p || !fs.existsSync(p)) throw new Error("背景图不存在：" + p);
    const mime = MIME[path.extname(p).toLowerCase()] || "image/png";
    return `data:${mime};base64,${fs.readFileSync(p).toString("base64")}`;
  },

  // ── 打开文件 / 文件夹（真实可用，调系统默认程序）──
  open_path: (a) => {
    const t = String(a.target || "");
    if (!t || !fs.existsSync(t)) throw new Error("路径不存在：" + t);
    exec(`explorer.exe "${t}"`);
    return true;
  },
  reveal_path: (a) => {
    const t = String(a.target || "");
    if (!t || !fs.existsSync(t)) throw new Error("路径不存在：" + t);
    exec(`explorer.exe /select,"${t}"`);
    return true;
  },
  rename_path: (a) => {
    const t = String(a.target || "");
    const dir = path.dirname(t);
    fs.renameSync(t, path.join(dir, String(a.newName || "")));
    return true;
  },
  delete_path: (a) => {
    const t = String(a.target || "");
    fs.rmSync(t, { recursive: true, force: true });
    return true;
  },

  // ── 桌面文件中心（桌面作用域）──
  open_file: (a) => {
    const p = path.join(desktopDir(), String(a.name || ""));
    if (!fs.existsSync(p)) throw new Error("文件不存在：" + a.name);
    exec(`explorer.exe "${p}"`);
    return true;
  },
  reveal_file: (a) => {
    const p = path.join(desktopDir(), String(a.name || ""));
    if (!fs.existsSync(p)) throw new Error("文件不存在：" + a.name);
    exec(`explorer.exe /select,"${p}"`);
    return true;
  },
  rename_file: (a) => {
    const p = path.join(desktopDir(), String(a.name || ""));
    fs.renameSync(p, path.join(desktopDir(), String(a.newName || "")));
    return true;
  },
  delete_file: (a) => {
    const p = path.join(desktopDir(), String(a.name || ""));
    fs.rmSync(p, { recursive: true, force: true });
    return true;
  },
  // 图片缩略图：网页版直接把桌面图片读成 data URL（限 6MB，避免一次 IPC 塞进几十 MB 字符串）。
  // 失败返回空串 —— 前端已按空串兜底回退到文件类型图标。
  image_thumbnail: (a) => {
    try {
      const p = path.join(desktopDir(), String(a.name || ""));
      const st = fs.statSync(p);
      if (!st.isFile() || st.size > 6 * 1024 * 1024) return "";
      const ext = path.extname(p).toLowerCase();
      const mime = ext === ".png" ? "image/png" : ext === ".gif" ? "image/gif"
        : ext === ".webp" ? "image/webp" : ext === ".bmp" ? "image/bmp"
        : ext === ".svg" ? "image/svg+xml" : "image/jpeg";
      return `data:${mime};base64,${fs.readFileSync(p).toString("base64")}`;
    } catch (_) { return ""; }
  },

  // ── 全盘索引（桌面版 Rust 能力）：网页版明确降级为桌面作用域 ──
  index_status: () => ({ ready: false, web: true }),
  search_files: () => { throw new Error("全盘索引需要桌面版，网页版请用「桌面」作用域搜索"); },
  rebuild_index: () => { throw new Error("全盘索引需要桌面版"); },

  // ── 定时任务：定义/历史是 state 驱动（已可用）；系统级引擎为桌面版能力 ──
  scheduler_status: () => ({ running: false, engine: "web", note: "网页版无系统级调度引擎，任务到点不会自动执行" }),
  scheduler_heat: () => ({}),

  // ── 其余桌面/本机能力：优雅降级，前端均有 catch ──
  set_sedentary_config: () => true,
  set_lock_monitor_enabled: () => true,
  show_reminder: () => true,
  collect_checkin_state: () => { throw new Error("签到需读取本地客户端登录态（WebCrypto），网页版不可用"); },
  ems_refresh_now: () => { throw new Error("禅道抓取需公司内网环境，当前不可用"); },
  taskbar_inset: () => null,
  start_peripheral_sampling: () => ({}),
  broadcast_theme: () => true,
  lyric_commit_display: () => true,
  lyric_menu_ready: () => true,
  lyric_ready: () => true,

  // 纯桌面能力：明确告知不可用，不静默成功
  quit_app: () => { throw new Error("浏览器模式无需退出"); },
  set_autostart: () => { throw new Error("浏览器模式不支持开机自启"); },
  autostart_status: () => false,
  show_lyric: () => { throw new Error("桌面歌词需要桌面版"); },
  hide_lyric: () => { throw new Error("桌面歌词需要桌面版"); },
  show_lock: () => { throw new Error("锁屏需要桌面版"); },
  start_system_sampling: () => ({ cpu: 0, mem: 0 }),
};

// 桌面路径：优先用户主目录 Desktop（兼容 OneDrive 重定向则取注册表太重，先简单探测）
function desktopDir() {
  const home = os.homedir();
  for (const d of [path.join(home, "Desktop"), path.join(home, "OneDrive", "Desktop"), path.join(home, "桌面")]) {
    if (fs.existsSync(d)) return d;
  }
  return path.join(home, "Desktop");
}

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
    // ⛔ 2026-11-30：原来只发 no-cache，Chrome 仍会用启发式缓存拿旧文件 ——
    //    症状是「改完 CSS/HTML 刷新页面没变化」（顶栏改造一度完全没生效）。
    //    开发服务器的意义就是「改完刷新即生效」，所以这里一律 no-store，
    //    并附 mtime+size 的 ETag（既能避免重复下载，也让浏览器必然回源校验）。
    const ext = path.extname(fp).toLowerCase();
    const etag = `W/"${Math.floor(fs.statSync(fp).mtimeMs)}-${data.length}"`;
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, { ETag: etag, "Cache-Control": "no-store" });
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
      Expires: "0",
      ETag: etag,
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

  // NAS 视频实时转码：ffmpeg 从 WebDAV 拉流 → H.264/AAC fMP4 输出，浏览器内嵌 <video> 可播。
  // MKV / H.265 / 10bit 等浏览器原生不支持的格式走这里；start 参数支持从指定秒数开始。
  if (p.startsWith("/api/nas-transcode")) {
    const args = JSON.parse(u.searchParams.get("args") || "{}");
    const exe = webdav.findFfmpeg();
    if (!exe) { res.writeHead(501); res.end("未找到 ffmpeg，无法转码该格式"); return; }
    const c = args.cfg || cfg.loadNas();
    const auth = Buffer.from(`${c.user}:${c.password}`).toString("base64");
    const url = new URL(c.url.replace(/\/$/, "") + "/" + String(args.path || "").replace(/^\//, ""));
    const start = Math.max(0, Number(args.start) || 0);
    const av = [
      "-hide_banner", "-loglevel", "error", "-nostdin",
      "-headers", `Authorization: Basic ${auth}\r\n`,
      "-i", url.toString(),
      ...(start > 0 ? ["-ss", String(start)] : []),
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26", "-pix_fmt", "yuv420p",
      "-vf", "scale='min(1280,iw)':-2",
      "-c:a", "aac", "-b:a", "128k", "-ac", "2",
      "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1",
    ];
    res.writeHead(200, {
      "Content-Type": "video/mp4",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    const ff = spawn(exe, av, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let errBuf = "";
    ff.stderr.on("data", (d) => { errBuf = (errBuf + d.toString()).slice(-3000); });
    const close = () => { if (!ff.killed) ff.kill(); };
    res.on("close", close);
    req.on("close", close);
    ff.stdout.on("data", (chunk) => {
      if (res.writableEnded) return;
      if (!res.write(chunk)) ff.stdout.pause();
    });
    ff.stdout.on("end", () => { if (!res.writableEnded) res.end(); });
    ff.stdout.on("drain", () => ff.stdout.resume());
    ff.on("error", (e) => { if (!res.writableEnded) res.end(); console.error("ffmpeg:", e.message); });
    ff.on("close", (code) => {
      if (!res.writableEnded) res.end();
      if (code && code !== 0 && errBuf) console.error("ffmpeg exit", code, errBuf.slice(-500));
    });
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
