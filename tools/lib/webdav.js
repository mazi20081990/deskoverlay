// WebDAV 客户端（零依赖，Node 18+ 内置 fetch）：PROPFIND / GET / PUT / MKCOL / DELETE。
// 对应 Rust 版 nas.rs 的同一命令面，便于将来删除本文件时由 Tauri 无缝接管。
const AUTH_CACHE = new Map();

function basic(cfg) {
  const token = Buffer.from(`${cfg.user || ""}:${cfg.password || ""}`, "utf8").toString("base64");
  return "Basic " + token;
}

function base(cfg) {
  const url = String(cfg.url || "").replace(/\/+$/, "");
  const root = String(cfg.remoteRoot || "").replace(/^\/+|\/+$/g, "");
  return root ? `${url}/${root}` : url;
}

function join(baseUrl, p) {
  const clean = String(p || "").replace(/^\/+/, "");
  return clean ? `${baseUrl}/${clean.split("/").map(encodeURIComponent).join("/")}` : baseUrl + "/";
}

function timeoutMs(cfg) { return Math.max(3, Number(cfg.timeoutSec) || 20) * 1000; }

async function request(cfg, method, target, opts = {}) {
  const u = join(base(cfg), target);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs(cfg));
  try {
    const res = await fetch(u, {
      method,
      headers: {
        Authorization: basic(cfg),
        ...(opts.headers || {}),
      },
      body: opts.body,
      signal: controller.signal,
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

function xmlText(s, tag) {
  const m = s.match(new RegExp(`<[^>]*:${tag}[^>]*>([\\s\\S]*?)</[^>]*:${tag}>`, "i")) ||
            s.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? m[1].replace(/<[^>]+>/g, "").trim() : "";
}

function parsePropfind(xml) {
  const out = [];
  const responses = xml.match(/<[^>]*:response[\s>][\s\S]*?<\/[^>]*:response>/gi) ||
                    xml.match(/<response[\s>][\s\S]*?<\/response>/gi) || [];
  for (const r of responses) {
    let href = xmlText(r, "href") || "";
    try { href = decodeURIComponent(href); } catch (_) {}
    if (!href) continue;
    const name = href.split("/").filter(Boolean).pop() || "/";
    // 飞牛返回 <D:collection xmlns:D="DAV:"/>（带属性），不能假设紧跟 />
    const isDir = /<[^>]*:collection[\s/>]/i.test(r) || /<collection[\s/>]/i.test(r);
    const size = Number(xmlText(r, "getcontentlength") || 0) || 0;
    const mtime = xmlText(r, "getlastmodified") || "";
    out.push({ name, path: href, isDir, size, mtime });
  }
  return out;
}

async function test(cfg) {
  if (!cfg.url) throw new Error("请先填写 WebDAV 服务器地址");
  const res = await request(cfg, "PROPFIND", "", {
    headers: { Depth: "0" },
  });
  if (res.status >= 200 && res.status < 300) return `连接成功（HTTP ${res.status}）`;
  throw new Error(`连接失败：HTTP ${res.status} ${res.statusText}`);
}

async function list(cfg, p) {
  if (!cfg.url) throw new Error("请先配置 NAS 地址");
  const res = await request(cfg, "PROPFIND", p || "", { headers: { Depth: "1" } });
  const text = await res.text();
  if (res.status >= 400) throw new Error(`列目录失败：HTTP ${res.status}`);
  const entries = parsePropfind(text);
  // 去掉目录自身（第一条 href 通常与请求路径相同）
  const target = join(base(cfg), p || "").replace(/\/$/, "");
  return entries.filter((e) => e.path.replace(/\/$/, "") !== target);
}

async function mkdir(cfg, p) {
  const res = await request(cfg, "MKCOL", p);
  if (res.status >= 400 && res.status !== 405) throw new Error(`建目录失败：HTTP ${res.status}`);
  return true;
}

async function remove(cfg, p) {
  const res = await request(cfg, "DELETE", p);
  if (res.status >= 400) throw new Error(`删除失败：HTTP ${res.status}`);
  return true;
}

async function upload(cfg, remotePath, localPath) {
  const fs = require("fs");
  const buf = fs.readFileSync(localPath);
  const res = await request(cfg, "PUT", remotePath, {
    headers: { "Content-Type": "application/octet-stream" },
    body: buf,
  });
  if (res.status >= 400) throw new Error(`上传失败：HTTP ${res.status}`);
  return "ok";
}

async function download(cfg, remotePath, localPath) {
  const fs = require("fs");
  const path = require("path");
  const res = await request(cfg, "GET", remotePath);
  if (res.status >= 400) throw new Error(`下载失败：HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  fs.writeFileSync(localPath, buf);
  return `已下载 ${buf.length} 字节到 ${localPath}`;
}

// 流式代理：视频/音频 Range 请求透传，浏览器可直接播放（含 ffmpeg 转码后的流）
async function stream(cfg, remotePath, req, res) {
  const u = join(base(cfg), remotePath || "");
  const headers = { Authorization: basic(cfg) };
  if (req.headers.range) headers.Range = req.headers.range;
  const upstream = await fetch(u, { headers });
  res.statusCode = upstream.status;
  for (const h of ["content-type", "content-length", "accept-ranges", "content-range"]) {
    const v = upstream.headers.get(h);
    if (v) res.setHeader(h, v);
  }
  // 流式转发：视频动辄几 GB，绝不能整段读进内存再一次性写出。
  // 逐块 pipe 并在背压时等 drain，Range 透传让浏览器能拖动进度条。
  if (!upstream.body) { res.end(); return; }
  const reader = upstream.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.length) {
        if (!res.write(Buffer.from(value))) {
          await new Promise((resolve) => res.once("drain", resolve));
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  res.end();
}

// 找到可用的 ffmpeg（PATH → winget 常见安装目录 → 项目 tools 目录）
function findFfmpeg() {
  const fs = require("fs");
  const path = require("path");
  const base = path.join(__dirname, "..", "..");
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const candidates = [
    "ffmpeg",
    path.join(base, "tools", "ffmpeg.exe"),
    ...fs.readdirSync(path.join(home, "AppData", "Local", "Microsoft", "WinGet", "Packages"))
      .filter((d) => /Gyan\.FFmpeg/i.test(d))
      .map((d) => path.join(home, "AppData", "Local", "Microsoft", "WinGet", "Packages", d, "ffmpeg-9.0.2-full_build", "bin", "ffmpeg.exe")),
  ];
  for (const c of candidates) {
    try {
      if (c === "ffmpeg") {
        const r = require("child_process").spawnSync("ffmpeg", ["-version"], { windowsHide: true });
        if (r.status === 0) return c;
      } else if (fs.existsSync(c)) return c;
    } catch (_) {}
  }
  return null;
}

module.exports = { test, list, mkdir, remove, upload, download, stream, findFfmpeg };
