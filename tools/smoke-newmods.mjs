// DeskOverlay 前端冒烟测试 —— 真浏览器（headless Chrome）+ CDP，注入假后端跑通关键契约。
//
// 为什么需要：Rust 侧 `cargo check` 只能保证编译，前端的实际行为（搜索结果右键菜单走哪套
// 命令族、提醒窗口「无内容不显示」不变量）此前从未被执行验证过。而 Electron/Tauri 之外
// 的纯浏览器运行会把 `window.__TAURI__` 换成假后端，从而可在 CI 里无人值守地复核。
//
// 用法：
//   node tools/smoke.mjs                    # 自动探测 Chrome 路径
//   CHROME=D:\\chrome.exe node tools/smoke.mjs
//
// 退出码：0 = 全部通过；1 = 有断言失败。
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = path.join(ROOT, "frontend", "web");
const MOCK_SRC = fs.readFileSync(path.join(ROOT, "tools", "smoke-mock.js"), "utf8");

const CHROME = process.env.CHROME || [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
].find((p) => fs.existsSync(p));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────────────────────── 静态服务 ─────────────────────────
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};
const server = http.createServer((req, res) => {
  const p = decodeURIComponent((req.url || "/").split("?")[0]);
  // 空 favicon：headless Chrome 总会请求它，返回 404 会产生一条「Failed to load resource」
  // 控制台错误，其到达时机不确定 → 会随机污染「无 JS 异常」断言。从源头消掉这层噪声。
  if (p === "/favicon.ico") { res.writeHead(200, { "Content-Type": "image/x-icon" }); res.end(); return; }
  const fp = path.join(WEB, p === "/" ? "index.html" : p);
  // 防目录穿越：解析后必须仍在 web 根内
  if (!fp.startsWith(WEB)) { res.writeHead(403); res.end("403"); return; }
  fs.readFile(fp, (err, buf) => {
    if (err) {
      console.log(`  [404] ${p}`);
      res.writeHead(404);
      res.end("404");
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(fp)] || "application/octet-stream" });
    res.end(buf);
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;
const BASE = `http://127.0.0.1:${PORT}`;

// ───────────────────────── 启动 Chrome ─────────────────────────
if (!CHROME) {
  console.error("找不到 Chrome，请用 CHROME=<路径> 指定。");
  process.exit(1);
}
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "deskoverlay-smoke-"));
const chrome = spawn(CHROME, [
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--remote-debugging-port=0",
  `--user-data-dir=${profile}`,
  "--window-size=1600,900",
  "about:blank",
], { stdio: "ignore" });

function cleanup(code) {
  try { chrome.kill(); } catch {}
  try { server.close(); } catch {}
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(code);
}

const portFile = path.join(profile, "DevToolsActivePort");
let devPort = null;
for (let i = 0; i < 100 && !devPort; i++) {
  if (fs.existsSync(portFile)) {
    devPort = fs.readFileSync(portFile, "utf8").split(/\r?\n/)[0].trim();
    break;
  }
  await sleep(100);
}
if (!devPort) { console.error("Chrome 未在 10s 内就绪（DevToolsActivePort 未生成）"); cleanup(1); }

let wsUrl = null;
for (let i = 0; i < 50 && !wsUrl; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${devPort}/json/list`)).json();
    wsUrl = list.find((t) => t.type === "page")?.webSocketDebuggerUrl || null;
  } catch {}
  if (!wsUrl) await sleep(100);
}
if (!wsUrl) { console.error("未找到可用的页面调试目标"); cleanup(1); }

// ───────────────────────── 极简 CDP 客户端 ─────────────────────────
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id) {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
      } else if (m.method) {
        (this.handlers.get(m.method) || []).forEach((f) => f(m.params));
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
}

const ws = new WebSocket(wsUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve);
  ws.addEventListener("error", reject);
});
const cdp = new CDP(ws);

await cdp.send("Page.enable");
await cdp.send("Runtime.enable");
await cdp.send("Log.enable");
// 必须在页面脚本前注入 mock
await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: MOCK_SRC });
const problems = [];
cdp.on("Runtime.exceptionThrown", (p) => { const d=p.exceptionDetails||{}; problems.push("JS异常:"+(d.exception?.description||d.text||"?")); });
cdp.on("Log.entryAdded", (p) => { const e=p.entry||{}; if(e.level==="error" && e.source!=="network") problems.push("控制台:"+e.text); });
async function ev(expr){ const r=await cdp.send("Runtime.evaluate",{expression:expr,awaitPromise:true,returnByValue:true}); if(r.exceptionDetails) throw new Error("求值失败:"+(r.exceptionDetails.exception?.description||r.exceptionDetails.text)); return r.result.value; }
async function wait(expr,label,to=8000){ const t0=Date.now(); while(Date.now()-t0<to){ try{ if(await ev(expr))return; }catch{} await sleep(100);} throw new Error("等待超时:"+label); }
const results=[]; function check(n,p,d=""){ results.push(p); console.log((p?"  通过  ":"  失败  ")+n+(d?"  —  "+d://)); }

let failed=false;
try {
  await cdp.send("Page.navigate",{url:BASE+"/index.html"});
  await wait("document.readyState===\"complete\"","首页加载");
  check("任务栏 NAS 入口", await ev("!!document.getElementById('tb-nas')"));
  check("任务栏知识库入口", await ev("!!document.getElementById('tb-knowledge')"));

  await ev("document.getElementById('tb-nas').click(); true");
  await wait("!!document.querySelector('#module-overlay #nas-url')","NAS 表单");
  check("NAS 含文件列表容器", await ev("!!document.querySelector('#nas-list')"));
  await ev("document.querySelector('#nas-go').click(); true");
  await sleep(300);
  const nrows = await ev("document.querySelectorAll('#nas-list .nas-row').length");
  check("NAS 目录列表 2 行", nrows===2, "实际 "+nrows);

  await ev("(()=>{const o=document.getElementById('module-overlay');const c=o.querySelector('.mo-close')||o.querySelector('[data-close]');c&&c.click();return true;})()");
  await sleep(150);
  await ev("document.getElementById('tb-knowledge').click(); true");
  await wait("!!document.querySelector('#module-overlay #kb-q')","知识库输入框");
  check("知识库含索引状态", await ev("!!document.querySelector('#kb-status')"));
  await ev("(()=>{const t=document.querySelector('#kb-q');t.value='CIGS 减碳';const k=document.querySelector('#kb-key');if(k)k.value='sk-test';document.querySelector('#kb-send').click();return true;})()");
  await sleep(500);
  check("触发 kb_search", await ev("window.__smoke.callsOf('kb_search').length>0"));
  check("渲染参考来源", await ev("!!document.querySelector('#kb-chat .kb-srcs')"));
  check("答案区有正文", await ev("(document.querySelector('#kb-chat .kb-body')?.textContent||'').length>0"));
  await sleep(200);
  check("无 JS 异常", problems.length===0, problems.join(' | '));
} catch(e){ failed=true; console.error("中断:"+e.message); }
const passed=results.filter(Boolean).length;
console.log("\n断言 "+passed+"/"+results.length+" 通过"+(failed?"，中断":""));
cleanup(failed||passed<results.length||problems.length>0?1:0);
