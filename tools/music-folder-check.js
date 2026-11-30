// NAS 音乐「加文件夹」端到端验证（2026-11-29 YG 要求）。
// 覆盖：曲库入口 → 我的音乐文件夹分区 → 收藏本目录 → 递归统计 → 整夹连播 → 刷新保持 → 移除。
// 需要 NAS 可访问（192.168.1.31:5005，/music 下有 wav）；NAS 不通时自动跳过联网断言，只验 UI。
const { spawn } = require("child_process");
const http = require("http");
const os = require("os");
const path = require("path");
const fs = require("fs");

const CHROME = process.env.CHROME || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const URL = process.env.URL || "http://localhost:1420";
const PORT = 9361;
// 2026-11-30：清掉占用调试端口的残留 headless Chrome —— 否则本脚本会连到
// 上一轮的旧实例，看到旧页面/旧 CSS，产生假失败（已多次踩坑）。
require("./lib/cdp.js").killPort(PORT);
const USERDIR = path.join(os.tmpdir(), "deskoverlay-musiclib-" + Date.now());
// 状态文件：跟 dev-server 运行时用同一套目录解析（data-location.json > data-local）
const STATE = path.join(require("./lib/config.js").DATA_DIR, "state.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function get(u) { return new Promise((resolve, reject) => {
  http.get(u, (res) => { let d = ""; res.on("data", (c) => d += c); res.on("end", () => resolve(d)); }).on("error", reject);
}); }

async function main() {
  const backup = fs.existsSync(STATE) ? fs.readFileSync(STATE, "utf8") : null;
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--autoplay-policy=no-user-gesture-required",
    "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${USERDIR}`,
    "--window-size=1440,900", URL,
  ], { stdio: "ignore" });

  let tabs = null;
  for (let i = 0; i < 40; i++) {
    try { tabs = JSON.parse(await get(`http://127.0.0.1:${PORT}/json/list`)); if (tabs.find((t) => t.type === "page" && t.url.includes("1420"))) break; }
    catch (_) {}
    await sleep(250);
  }
  const tab = tabs && tabs.find((t) => t.type === "page" && t.url.includes("1420"));
  if (!tab) { console.error("FAIL: 无法连接 Chrome 页面"); chrome.kill(); process.exit(1); }

  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener("open", r, { once: true }); ws.addEventListener("error", j, { once: true }); });
  let seq = 0; const pending = new Map(); const logs = [];
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error")
      logs.push(m.params.args.map((a) => a.value || a.description).join(" "));
    if (m.method === "Runtime.exceptionThrown") logs.push("EXCEPTION: " + (m.params.exceptionDetails.text || ""));
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJS = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return { error: r.result.exceptionDetails.text + ":" + (r.result.exceptionDetails.exception?.description || "") };
    return r.result && r.result.result && r.result.result.value;
  };
  const results = [];
  const check = (name, value, ok) => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${JSON.stringify(value)}`); };

  try {
    await send("Runtime.enable");
    await sleep(2300);

    // 先清空历史文件夹条目，保证断言可复现
    await evalJS(`(async()=>{const m=await import('/js/state.js'); m.state.musicFolders=[]; m.state.musicTracks=[]; m.saveStateNow(); return true})()`);
    await sleep(200);

    // 1. 切到生活桌 → 打开音乐卡里的「曲库」
    await evalJS(`document.querySelector('[data-space="life"]').click()`);
    await sleep(500);
    const opened = await evalJS(`(()=>{const b=document.querySelector('[data-card="music"] [data-wm-lib]'); if(b){b.click();return true} return false})()`);
    check("打开音乐模块（曲库入口存在）", opened, opened === true);
    await sleep(700);

    const libOpen = await evalJS(`(()=>{const b=document.getElementById('mc-lib'); if(!b)return false; b.click(); return true})()`);
    check("曲库视图可打开", libOpen, libOpen === true);
    await sleep(900);

    // 2. UI：分区标题 + 收藏本目录 / 播放本目录按钮 + 空态提示
    const ui = await evalJS(`(()=>{
      const secs=Array.from(document.querySelectorAll('.ml-sec')).map(e=>e.textContent.trim().slice(0,12));
      return { secs, addcur:!!document.querySelector('[data-ml-addcur]'), playall:!!document.querySelector('[data-ml-playall]'),
        favSec:secs.some(s=>s.indexOf('我的音乐文件夹')===0), empty:!!document.querySelector('.ml-empty--slim') };
    })()`);
    check("曲库有文件夹分区与整目录按钮", ui, ui?.favSec && ui?.addcur && ui?.playall);

    // 3. 进入 music 目录（若存在），收藏本目录
    const hasMusic = await evalJS(`(()=>{const r=Array.from(document.querySelectorAll('[data-ml-dir]')).find(e=>e.dataset.mlDir==='music'); if(!r)return false; r.click(); return true})()`);
    check("可进入 NAS /music 目录", hasMusic, hasMusic === true);
    await sleep(1200);

    const curPath = await evalJS(`document.querySelector('.ml-path')?.textContent||''`);
    check("当前路径已是 music", curPath, /music/.test(String(curPath)));

    const addBtn = await evalJS(`(()=>{const b=document.querySelector('[data-ml-addcur]'); if(!b||b.disabled)return 'disabled'; b.click(); return 'clicked'})()`);
    check("收藏本目录按钮可点", addBtn, addBtn === "clicked");
    // 收藏只读当前层（1 条 PROPFIND），很快就回来
    await sleep(1800);

    const fav1 = await evalJS(`(async()=>{const m=await import('/js/state.js'); const f=(m.state.musicFolders||[])[0]; return f?{name:f.name,path:f.path,count:f.count}:null})()`);
    check("文件夹已进曲库且统计出曲目数", fav1, fav1 && /music/.test(fav1.path) && Number(fav1.count) > 0);

    const rowRendered = await evalJS(`(()=>{const r=document.querySelector('[data-ml-fav]'); return r?{name:r.querySelector('.ml-row-name')?.textContent, meta:r.querySelector('.ml-row-meta')?.textContent, play:!!r.querySelector('[data-ml-fav-play]'), del:!!r.querySelector('[data-ml-fav-del]')}:null})()`);
    check("曲库行渲染（名称/曲目数/播放/移除）", rowRendered, !!rowRendered && !!rowRendered.play && !!rowRendered.del && /\d+\s*首/.test(String(rowRendered.meta)));

    // 4. 整夹连播：应把整个文件夹的多首塞进播放队列（不是在浏览器弹窗/单曲）
    await evalJS(`document.querySelector('[data-ml-fav-play]').click()`);
    await sleep(3500);
    const playing = await evalJS(`(async()=>{
      const m=await import('/js/state.js');
      const pb=m.state.playback||{};
      return { title:pb.song&&pb.song.title||'', url:String(pb.song&&pb.song.url||'').slice(0,120),
               q:(pb.queue||[]).length, playing:!!pb.playing };
    })()`);
    check("整夹连播已开始（音频源走 NAS 代理）", playing, /nas-stream/.test(String(playing?.url)) && !!playing?.title && Number(playing?.q) > 1);

    // 5. 刷新后仍在（落盘）
    await send("Page.reload", {});
    await sleep(2600);
    await evalJS(`document.querySelector('[data-space="life"]').click()`);
    await sleep(400);
    await evalJS(`document.querySelector('[data-card="music"] [data-wm-lib]')?.click()`);
    await sleep(800);
    await evalJS(`document.getElementById('mc-lib')?.click()`);
    await sleep(1200);
    const afterReload = await evalJS(`(()=>{const r=document.querySelector('[data-ml-fav]'); return r?{name:r.querySelector('.ml-row-name')?.textContent,meta:r.querySelector('.ml-row-meta')?.textContent}:null})()`);
    check("刷新后曲库文件夹仍在", afterReload, !!afterReload && !!afterReload.name);

    // 6. 移除
    await evalJS(`document.querySelector('[data-ml-fav-del]').click()`);
    await sleep(500);
    const removed = await evalJS(`(async()=>{const m=await import('/js/state.js'); return {n:(m.state.musicFolders||[]).length, rows:document.querySelectorAll('[data-ml-fav]').length}})()`);
    check("移除文件夹生效", removed, removed?.n === 0 && removed?.rows === 0);

    check("无 JS 控制台错误", logs.slice(0, 3), logs.length === 0);

    if (process.env.SHOT) {
      // 走进 music 目录并点目录行「＋」，截真实的「已收藏文件夹」状态
      await evalJS(`(()=>{const r=Array.from(document.querySelectorAll('[data-ml-dir]')).find(e=>e.dataset.mlDir==='music'); r&&r.click(); return true})()`);
      await sleep(1500);
      await evalJS(`document.querySelector('[data-ml-addcur]')?.click()`);
      await sleep(1800);
      const shot = await send("Page.captureScreenshot", { format: "png" });
      if (shot.result && shot.result.data) fs.writeFileSync(process.env.SHOT, Buffer.from(shot.result.data, "base64"));
    }
  } finally {
    const pass = results.filter(Boolean).length;
    console.log(`\n${pass}/${results.length} 通过`);
    try { ws.close(); } catch (_) {}
    chrome.kill();
    // 恢复 state 基线，避免污染其它测试
    if (backup != null) { try { fs.writeFileSync(STATE, backup, "utf8"); } catch (_) {} }
    process.exit(pass === results.length ? 0 : 1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
