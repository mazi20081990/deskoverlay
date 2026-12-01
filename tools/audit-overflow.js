// 全局截断/遮挡审计：逐页检查文字被 overflow hidden 裁掉、按钮越界。
// 用法：node tools/audit-overflow.js
const { execFile } = require("child_process");
const http = require("http");
const path = require("path");
const os = require("os");

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9347;
require("./lib/cdp.js").killPort(PORT);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function get(p) { return new Promise((resolve, reject) => {
  http.get({ host: "127.0.0.1", port: PORT, path: p }, (r) => {
    let s = ""; r.on("data", (d) => (s += d)); r.on("end", () => resolve(JSON.parse(s)));
  }).on("error", reject);
}); }

(async () => {
  execFile(CHROME, [
    "--headless=new", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, "--user-data-dir=" + path.join(os.tmpdir(), "do-audit"),
    "--window-size=1500,940", "--hide-scrollbars", "http://localhost:1420/",
  ]);
  let tab;
  for (let i = 0; i < 40; i++) { await sleep(300); try { const t = await get("/json/list"); tab = t.find((x) => x.type === "page" && x.url.includes("1420")); if (tab) break; } catch (_) {} }
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0; const pending = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  const evJS = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); return r.result?.result?.value; };

  await send("Runtime.enable");
  await sleep(3000);
  const AUDIT = `(() => {
    const out = [];
    const root = document.querySelector('#module-page:not([hidden])') || document.querySelector('#widget-grid:not([hidden])') || document.body;
    const nodes = root.querySelectorAll('*');
    for (const el of nodes) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const txt = (el.textContent || '').trim();
      if (!txt || el.children.length > 3) continue;
      const ox = cs.overflowX, oy = cs.overflowY;
      const clipX = (ox === 'hidden' || ox === 'clip') && el.scrollWidth > el.clientWidth + 3;
      const clipY = (oy === 'hidden' || oy === 'clip') && el.scrollHeight > el.clientHeight + 3;
      if (!clipX && !clipY) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 10) continue;
      out.push({ tag: el.tagName.toLowerCase(), cls: (el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '').toString().slice(0, 70),
        text: txt.slice(0, 42), c: el.clientWidth + 'x' + el.clientHeight, s: el.scrollWidth + 'x' + el.scrollHeight, axis: clipX ? (clipY ? 'XY' : 'X') : 'Y', te: cs.textOverflow });
    }
    // 越界按钮：右/下超出所在模块页或卡片边界 2px 以上
    const host = root.getBoundingClientRect();
    root.querySelectorAll('button,[role=button]').forEach((b) => {
      const r = b.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return;
      if (r.right > host.right + 2 || r.bottom > host.bottom + 2 || r.left < host.left - 2) {
        out.push({ tag: 'BUTTON-OUT', cls: String(b.className || '').slice(0, 60), text: (b.textContent || '').trim().slice(0, 30),
          rect: [r.left, r.top, r.right, r.bottom].map(Math.round).join(','), host: [host.left, host.top, host.right, host.bottom].map(Math.round).join(',') });
      }
    });
    return out.slice(0, 60);
  })()`;

  const pages = [
    ["工作桌", null], ["生活桌", "life"],
    ["项目清单", "project"], ["资料对比", "projectDocs"], ["项目进度", "projectProgress"],
    ["NAS", "nas"], ["知识库", "knowledge"], ["桌面收纳", "deskorganize"], ["基金管家", "fund"],
    ["每日概览", "dashboard"], ["快捷访问", "quickaccess"], ["定时任务", "scheduler"],
    ["在线音乐", "music"], ["笔记列表", "notes"], ["灵感碎片", "ideabox"],
  ];
  for (const [name, id] of pages) {
    if (id === null) await evJS(`document.querySelector('[data-space=work]')?.click()`);
    else if (id === "life") await evJS(`document.querySelector('[data-space=life]')?.click()`);
    else await evJS(`document.querySelector('#module-tabs [data-mtab="${id}"]')?.click()`);
    await sleep(900);
    const issues = await evJS(AUDIT);
    console.log(`\n===== ${name} (${issues?.length || 0}) =====`);
    (issues || []).slice(0, 18).forEach((x) => console.log(`  [${x.axis}/${x.te}] ${x.tag}.${x.cls} | ${x.text} | ${x.c || x.rect} → ${x.s || x.host}`));
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
