// 音乐曲库（2026-11-29 YG 要求）：播放器不只是「弹对话框」，要能直接加 NAS 音乐、加音乐源。
// 作为音乐模块里的一个子面板，挂在「在线」浮层内；入口在 renderMusic 的「曲库」按钮。
//
// 2026-11-29 追加（YG）：「加音乐不能只能加单首歌，要能加文件夹」。
//   - 收藏文件夹：{ id, name, path, count }，整夹连播，默认递归子目录（深度 4、最多 600 首）
//   - 收藏单曲：  { id, name, path, size }
//   - 浏览 NAS 时可直接「收藏本目录 / 播放本目录」，单个目录行也有「＋」
//
// NAS 音频走 WebDAV 列目录（nas_list），播放地址走本地代理 /api/nas-stream：
//   - 网页版：dev-server 已有该路由，直接 <audio src> 即可（后端带 Basic 认证，浏览器不碰密码）
//   - 桌面版：Tauri 没有该路由 → 用 http_get_bytes 取回 base64 再转 blob 播放（限于小文件）
// 音乐源复用 music.js 的 addMusicSource / removeMusicSource（插件解析与持久化同一套）。
import { invoke } from "../bus.js";
import { esc, uid } from "../utils.js";
import { state, saveStateNow } from "../state.js";
import { toast } from "../toast.js";
import { playCustomTracks, appendCustomTracks, addMusicSource, removeMusicSource } from "./music.js";

const AUDIO_EXT = /\.(mp3|m4a|aac|wav|flac|ogg|oga|opus|wma|ape|aiff?)$/i;
const MAX_DEPTH = 4;   // 递归层数：再深容易把整盘扫一遍
const MAX_FILES = 2000; // 单个文件夹最多收集多少首（/music 实测 2776 首，2000 已覆盖绝大部分）
const DESKTOP_CAP = 60; // 桌面版要逐首取字节转 blob，不能一次几百首

let curPath = "";
let entries = [];
let libTab = "nas"; // nas | sources

const isDesktop = () => !!(window.__TAURI__ && window.__TAURI__.core);

/// 把 WebDAV href 归一成「相对 NAS 根」的路径，去掉 remoteRoot 前缀。
function relOf(cfg, href) {
  let p = String(href || "").replace(/^\/+/, "");
  const root = String(cfg && cfg.remoteRoot || "").replace(/^\/+|\/+$/g, "");
  if (root && (p === root || p.startsWith(root + "/"))) p = p.slice(root.length).replace(/^\/+/, "");
  return p;
}

/// 组装 NAS 音频的可播放地址。网页版用代理，桌面版用字节流转 blob。
async function playableUrl(entry, cfg) {
  const remote = relOf(cfg, entry.path) || String(entry.path || "").replace(/^\/+/, "");
  if (!isDesktop()) return `/api/nas-stream?args=${encodeURIComponent(JSON.stringify({ path: remote }))}`;
  const base = String(cfg.url || "").replace(/\/$/, "");
  const url = `${base}/${remote.split("/").map(encodeURIComponent).join("/")}`;
  const b64 = await invoke("http_get_bytes", { url, headers: {} });
  const bytes = Uint8Array.from(atob(String(b64)), (c) => c.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
}

/// 递归收集某个目录下的音频文件（包含子目录），返回 [{ path, name, size }]。
/// opts.onFirst(batch)：顶层目录读完就回调一次（用于「先播这一层，后台继续扫」）。
/// 顶层目录读不到会抛错（提示连接问题）；子目录读不到就跳过，不中断整批。
async function collectAudio(cfg, startPath, opts = {}) {
  const maxDepth = Number(opts.depth) || MAX_DEPTH;
  const maxFiles = Number(opts.limit) || MAX_FILES;
  const out = [];
  const seen = new Set();
  let firstFired = false;
  async function walk(p, depth) {
    if (out.length >= maxFiles) return;
    let items;
    try {
      items = await invoke("nas_list", { cfg, path: p });
    } catch (e) {
      if (depth === 0) throw e;
      return;
    }
    const subs = [];
    for (const e of items || []) {
      const rel = relOf(cfg, e.path) || (p ? `${p}/${e.name}` : e.name);
      if (e.isDir) {
        if (depth < maxDepth && rel && !seen.has(rel)) subs.push(rel);
      } else if (AUDIO_EXT.test(e.name)) {
        if (seen.has(rel)) continue;
        seen.add(rel);
        out.push({ path: rel, name: e.name, size: e.size || 0 });
        if (out.length >= maxFiles) break;
      }
    }
    // 顶层这一层已读完：先交给调用方开播，再继续往子目录里扫（大文件夹不用干等）
    if (depth === 0 && !firstFired) {
      firstFired = true;
      if (out.length && typeof opts.onFirst === "function") {
        try { await opts.onFirst(out.map((x) => ({ ...x }))); } catch (_) {}
      }
    }
    for (const s of subs) {
      if (out.length >= maxFiles) break;
      seen.add(s);
      await walk(s, depth + 1);
    }
  }
  await walk(startPath || "", 0);
  out.sort((a, b) => a.path.localeCompare(b.path, "zh-CN", { numeric: true }));
  return out;
}

/// 快速统计（只读当前一层，一条 PROPFIND）：收藏时用，避免为了数字深扫几十秒。
async function quickCount(cfg, path) {
  const items = await invoke("nas_list", { cfg, path });
  let files = 0, dirs = 0;
  for (const e of items || []) {
    if (e.isDir) dirs++;
    else if (AUDIO_EXT.test(e.name)) files++;
  }
  return { files, dirs };
}

/// 把一批音频文件送进播放器。桌面版一次最多 DESKTOP_CAP 首（blob 很吃内存）。
async function playFiles(root, files, startIdx = 0, label = "") {
  const list = (files || []).filter((f) => f && f.path);
  if (!list.length) { toast("这个位置没有找到音频文件（支持 mp3/flac/wav/m4a/ogg…）"); return; }
  const capped = isDesktop() ? list.slice(0, DESKTOP_CAP) : list;
  try {
    const urls = await Promise.all(capped.map((f) => playableUrl(f, root.__cfg)));
    const tracks = capped.map((f, i) => ({
      title: f.name.replace(/\.[^.]+$/, ""), artist: "NAS",
      url: urls[i], type: "NAS", song: { ...f }, srcId: null,
    }));
    playCustomTracks(tracks, Math.max(0, Math.min(Number(startIdx) || 0, tracks.length - 1)));
    const tail = list.length > capped.length ? `（桌面版一次最多 ${DESKTOP_CAP} 首，已取前 ${capped.length} 首）` : "";
    toast(`${label || "正在播放"}：${tracks.length} 首${tail}`);
  } catch (err) {
    toast("播放失败：" + String(err && err.message || err));
  }
}

/// 播放一整个目录：顶层先开播，剩余子目录文件后台追加进队列（不干等深扫）。
async function playFolderPath(root, path, label, onStarted) {
  let firstN = 0;
  const files = await collectAudio(root.__cfg, path, {
    onFirst: async (batch) => {
      firstN = batch.length;
      await playFiles(root, batch, 0, label);
      try { onStarted && onStarted(); } catch (_) {}
    },
  });
  if (!firstN) { await playFiles(root, files, 0, label); return files; }
  if (files.length > firstN) {
    const rest = files.slice(firstN);
    const room = isDesktop() ? Math.max(0, DESKTOP_CAP - firstN) : rest.length;
    const capped = rest.slice(0, room);
    try {
      const urls = await Promise.all(capped.map((x) => playableUrl(x, root.__cfg)));
      const added = appendCustomTracks(capped.map((x, i) => ({
        title: x.name.replace(/\.[^.]+$/, ""), artist: "NAS",
        url: urls[i], type: "NAS", song: { ...x }, srcId: null,
      })));
      if (added) toast(`「${label.replace(/^(正在)?播放/, "").replace(/[「」]/g, "") || "文件夹"}」共 ${firstN + added} 首已入队`);
    } catch (_) {}
  }
  return files;
}

// ---------------------------------------------------------------- 曲库增删
function addFolder(cfg, path, name, info) {
  const p = relOf(cfg, path);
  if (!p) { toast("根目录不用收藏，直接浏览即可"); return false; }
  const list = state.musicFolders || (state.musicFolders = []);
  if (list.some((f) => f.path === p)) { toast("这个文件夹已经在曲库里了"); return false; }
  const files = Number(info && info.files) || 0;
  const dirs = Number(info && info.dirs) || 0;
  list.push({ id: uid("mf"), name: name || p.split("/").pop() || p, path: p, count: files, sub: dirs > 0 });
  saveStateNow();
  return true;
}
function removeFolder(id) {
  const i = (state.musicFolders || []).findIndex((f) => f.id === id);
  if (i < 0) return;
  const [gone] = state.musicFolders.splice(i, 1);
  saveStateNow();
  toast(`已移出曲库「${gone.name}」`);
}

function addTrack(cfg, entry) {
  const p = relOf(cfg, entry.path);
  if (!p) return false;
  const list = state.musicTracks || (state.musicTracks = []);
  if (list.some((t) => t.path === p)) { toast("这首歌已经在曲库里了"); return false; }
  list.push({ id: uid("mt"), name: entry.name || p.split("/").pop(), path: p, size: entry.size || 0 });
  saveStateNow();
  return true;
}

function removeTrack(id) {
  const i = (state.musicTracks || []).findIndex((t) => t.id === id);
  if (i < 0) return;
  const [gone] = state.musicTracks.splice(i, 1);
  saveStateNow();
  toast(`已移出曲库「${gone.name}」`);
}

// ---------------------------------------------------------------- 渲染
function folderRows() {
  const list = state.musicFolders || [];
  if (!list.length) return `<div class="ml-empty ml-empty--slim">还没有收藏文件夹。点下面目录行的「＋」收藏，或点「收藏本目录」整夹连播。</div>`;
  return list.map((f) => {
    const meta = f.count
      ? `${f.count} 首${f.sub ? " +子目录" : ""}`
      : (f.sub ? "含子目录" : "未统计");
    return `<div class="ml-row ml-row--fav" data-ml-fav="${esc(f.id)}" title="${esc(f.path)}">
    <span class="ml-row-ico">▣</span>
    <span class="ml-row-name">${esc(f.name)}</span>
    <span class="ml-row-meta">${meta}</span>
    <button class="ml-row-btn" data-ml-fav-play="${esc(f.id)}" aria-label="播放整个文件夹">▶</button>
    <button class="ml-row-del" data-ml-fav-del="${esc(f.id)}" aria-label="移除">×</button>
  </div>`;
  }).join("");
}

function trackRows() {
  const list = state.musicTracks || [];
  if (!list.length) return "";
  return list.map((t) => `<div class="ml-row" data-ml-trk="${esc(t.id)}" title="${esc(t.path)}">
    <span class="ml-row-ico">♪</span>
    <span class="ml-row-name">${esc(t.name)}</span>
    <span class="ml-row-size">${t.size ? (t.size / 1048576).toFixed(1) + "M" : ""}</span>
    <button class="ml-row-btn" data-ml-trk-play="${esc(t.id)}" aria-label="播放">▶</button>
    <button class="ml-row-del" data-ml-trk-del="${esc(t.id)}" aria-label="移除">×</button>
  </div>`).join("");
}

function audioRows(cfg) {
  const files = audioList();
  if (!files.length) return `<div class="ml-empty ml-empty--slim">本目录没有音频文件（支持 mp3/flac/wav/m4a/ogg…）</div>`;
  return files.map((e, i) => `<div class="ml-row" data-ml-play="${i}">
    <span class="ml-row-ico">♪</span><span class="ml-row-name">${esc(e.name)}</span>
    <span class="ml-row-size">${e.size ? (e.size / 1048576).toFixed(1) + "M" : ""}</span>
    <button class="ml-row-btn" data-ml-track-add="${i}" aria-label="收藏这首歌">＋</button>
  </div>`).join("");
}

// 当前目录下「可点的目录 / 音频」清单：渲染与点击索引必须用同一份，避免过滤后错位
const visibleDirs = () => entries.filter((e) => e.isDir && e.name && e.name !== "/");
const audioList = () => entries.filter((e) => !e.isDir && AUDIO_EXT.test(e.name));

function dirRows() {
  const dirs = visibleDirs();
  if (!dirs.length) return "";
  return dirs.map((e, i) => `<div class="ml-row ml-row--dir" data-ml-dir="${esc(e.name)}">
    <span class="ml-row-ico">▸</span><span class="ml-row-name">${esc(e.name)}</span>
    <button class="ml-row-btn" data-ml-dir-add="${i}" aria-label="收藏这个文件夹">＋</button>
  </div>`).join("");
}

function sourceRows() {
  const list = Array.isArray(state.musicSources) ? state.musicSources : [];
  if (!list.length) return `<div class="ml-empty">还没有安装音乐源。可在下方粘贴音源 JS 地址安装。</div>`;
  return list.map((s, i) => `<div class="ml-row" data-ml-src="${esc(s.id)}">
    <span class="ml-row-ico">⚙</span><span class="ml-row-name">${esc(s.name)}</span>
    <button class="ml-row-del" data-ml-src-del="${esc(s.id)}" aria-label="删除">×</button>
  </div>`).join("");
}

function paint(root) {
  const body = root.querySelector("[data-ml-body]");
  if (!body) return;
  root.querySelectorAll("[data-ml-tab]").forEach((b) => b.classList.toggle("is-on", b.dataset.mlTab === libTab));
  if (libTab === "nas") {
    const cfg = root.__cfg;
    const base = cfg?.url || "未配置";
    const nAudio = audioList().length;
    const nDir = visibleDirs().length;
    const nFav = (state.musicFolders || []).length;
    const nTrk = (state.musicTracks || []).length;
    body.innerHTML = `
      <div class="ml-bar">
        <button class="ml-up" data-ml-up ${curPath ? "" : "disabled"}>↑ 上级</button>
        <span class="ml-path" title="${esc(curPath)}">${esc(curPath || "/")}</span>
        <button class="ml-act" data-ml-addcur ${curPath ? "" : "disabled"}>＋ 收藏本目录</button>
        <button class="ml-act ml-act--play" data-ml-playall ${nAudio ? "" : "disabled"}>▶ 播放本目录</button>
      </div>
      <div class="ml-nas-tip">NAS 地址：${esc(base)}（在「设置 → 存储」或 NAS 模块修改）</div>
      ${`<div class="ml-sec">我的音乐文件夹<span>${nFav}</span></div>
      <div class="ml-list">${folderRows()}</div>`}
      ${nTrk ? `<div class="ml-sec">收藏单曲<span>${nTrk}</span></div>
      <div class="ml-list">${trackRows()}</div>` : ""}
      <div class="ml-sec">浏览 NAS<span>${nDir} 个文件夹 · ${nAudio} 首</span></div>
      <div class="ml-list">${dirRows()}${audioRows(cfg)}</div>`;

    body.querySelector("[data-ml-up]")?.addEventListener("click", (e) => {
      e.stopPropagation();
      curPath = curPath.includes("/") ? curPath.replace(/\/[^/]*$/, "") : "";
      loadNas(root);
    });

    body.querySelectorAll("[data-ml-dir]").forEach((row) => row.addEventListener("click", (e) => {
      e.stopPropagation();
      curPath = curPath ? `${curPath}/${row.dataset.mlDir}` : row.dataset.mlDir;
      loadNas(root);
    }));

    // 目录行「＋」：收藏该子文件夹（只快速数当前层，深扫留到播放时）
    body.querySelectorAll("[data-ml-dir-add]").forEach((b) => b.addEventListener("click", async (e) => {
      e.stopPropagation();
      const dirs = visibleDirs();
      const d = dirs[Number(b.dataset.mlDirAdd)];
      if (!d) return;
      const p = relOf(root.__cfg, d.path) || (curPath ? `${curPath}/${d.name}` : d.name);
      let info = null;
      try { info = await quickCount(root.__cfg, p); } catch (_) {}
      if (!addFolder(root.__cfg, p, d.name, info)) return;
      paint(root);
      toast(info && info.dirs
        ? `已收藏「${d.name}」：本层 ${info.files} 首，含 ${info.dirs} 个子目录（播放时递归连播）`
        : `已收藏「${d.name}」：${info ? info.files : 0} 首`);
    }));

    // 单曲行「＋」：收藏单曲
    body.querySelectorAll("[data-ml-track-add]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const files = audioList();
      const f = files[Number(b.dataset.mlTrackAdd)];
      if (!f) return;
      if (addTrack(root.__cfg, f)) { toast(`已收藏单曲「${f.name}」`); paint(root); }
    }));

    // 单击音频行：播放本目录（从这首开始，整目录连播）
    body.querySelectorAll("[data-ml-play]").forEach((b) => b.addEventListener("click", async (e) => {
      e.stopPropagation();
      const files = audioList();
      const idx = Number(b.dataset.mlPlay);
      const f = files[idx];
      if (!f) return;
      const list = files.map((x) => ({ path: relOf(root.__cfg, x.path), name: x.name, size: x.size || 0 }));
      await playFiles(root, list, idx, `正在播放 ${curPath || "根目录"}`);
    }));

    // 播放本目录（递归子目录：顶层先播，其余后台入队）
    body.querySelector("[data-ml-playall]")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      const btn = e.currentTarget;
      const old = btn.textContent;
      btn.disabled = true; btn.textContent = "读取中…";
      const restore = () => { btn.disabled = false; btn.textContent = old; };
      try {
        await playFolderPath(root, curPath, `播放 ${curPath || "根目录"}`, restore);
      } catch (err) { toast("读取失败：" + String(err && err.message || err)); }
      finally { restore(); }
    });

    // 收藏本目录（只快速数当前层，深扫留到播放时）
    body.querySelector("[data-ml-addcur]")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      const p = curPath;
      if (!p) return;
      const name = p.split("/").pop() || p;
      let info = null;
      try { info = await quickCount(root.__cfg, p); } catch (_) {}
      if (!addFolder(root.__cfg, p, name, info)) return;
      paint(root);
      toast(info && info.dirs
        ? `已收藏「${name}」：本层 ${info.files} 首 + ${info.dirs} 个子目录`
        : `已收藏「${name}」：${info ? info.files : 0} 首`);
    });

    // 收藏夹：整夹连播 / 移除（单击行也是连播）
    let favBusy = "";
    const playFav = async (id) => {
      const f = (state.musicFolders || []).find((x) => x.id === id);
      if (!f) return;
      if (favBusy === id) return; // 连点防抖：深扫期间重复点会重复入队
      favBusy = id;
      toast(`正在读取「${f.name}」…（先播当前层，其余后台入队）`);
      try {
        const files = await playFolderPath(root, f.path, `播放「${f.name}」`);
        f.count = files.length; saveStateNow();
        if (files.length >= MAX_FILES) toast(`曲目较多，已到 ${MAX_FILES} 首上限`);
        paint(root);
      } catch (err) { toast("读取失败：" + String(err && err.message || err)); }
      finally { favBusy = ""; }
    };
    body.querySelectorAll("[data-ml-fav]").forEach((row) => row.addEventListener("click", (e) => {
      if (e.target.closest("[data-ml-fav-del]")) return;
      e.stopPropagation();
      playFav(row.dataset.mlFav);
    }));
    body.querySelectorAll("[data-ml-fav-play]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation(); playFav(b.dataset.mlFavPlay);
    }));
    body.querySelectorAll("[data-ml-fav-del]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation(); removeFolder(b.dataset.mlFavDel); paint(root);
    }));

    // 收藏单曲：播放 / 移除
    body.querySelectorAll("[data-ml-trk]").forEach((row) => row.addEventListener("click", async (e) => {
      if (e.target.closest("[data-ml-trk-del]")) return;
      e.stopPropagation();
      const list = state.musicTracks || [];
      const idx = list.findIndex((t) => t.id === row.dataset.mlTrk);
      if (idx < 0) return;
      await playFiles(root, list.map((t) => ({ path: t.path, name: t.name, size: t.size })), idx, "播放收藏单曲");
    }));
    body.querySelectorAll("[data-ml-trk-play]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const list = state.musicTracks || [];
      const idx = list.findIndex((t) => t.id === b.dataset.mlTrkPlay);
      if (idx < 0) return;
      playFiles(root, list.map((t) => ({ path: t.path, name: t.name, size: t.size })), idx, "播放收藏单曲");
    }));
    body.querySelectorAll("[data-ml-trk-del]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation(); removeTrack(b.dataset.mlTrkDel); paint(root);
    }));
  } else {
    body.innerHTML = `
      <div class="ml-src-add">
        <input data-ml-src-url placeholder="粘贴音源 JS 地址（MusicFree / 洛雪格式）" />
        <button data-ml-src-add>安装</button>
      </div>
      <div class="ml-list">${sourceRows()}</div>`;
    body.querySelector("[data-ml-src-add]")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      const inp = body.querySelector("[data-ml-src-url]");
      const url = inp?.value.trim();
      if (!url || !/^https?:\/\//i.test(url)) { toast("请输入 http(s) 音源地址"); return; }
      const btn = e.currentTarget; btn.disabled = true;
      try {
        const code = await invoke("http_get", { url });
        if (!code || !code.trim()) throw new Error("拉取内容为空");
        const name = addMusicSource(url, code);
        toast(`已安装音源：${name}`);
        paint(root);
      } catch (err) { toast("安装失败：" + String(err && err.message || err)); }
      finally { btn.disabled = false; }
    });
    body.querySelectorAll("[data-ml-src-del]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      removeMusicSource(b.dataset.mlSrcDel);
      paint(root);
    }));
  }
}

async function loadNas(root) {
  const body = root.querySelector("[data-ml-body]");
  if (!body) return;
  body.innerHTML = `<div class="ml-empty">正在读取 NAS 目录…</div>`;
  try {
    const cfg = root.__cfg || (await invoke("nas_load_config"));
    root.__cfg = cfg;
    entries = await invoke("nas_list", { cfg, path: curPath });
    paint(root);
  } catch (e) {
    body.innerHTML = `<div class="ml-empty">NAS 读取失败：${esc(String(e && e.message || e))}<br>请先到「NAS」模块确认连接。</div>`;
  }
}

/// 挂载到音乐模块页里的曲库容器（整页子视图，非弹窗）。
export function mountMusicLibrary(host) {
  if (!host) return;
  host.innerHTML = `
    <div class="ml-view">
      <div class="ml-tabs" role="tablist">
        <button class="ml-tab${libTab === "nas" ? " is-on" : ""}" data-ml-tab="nas">NAS 音乐</button>
        <button class="ml-tab${libTab === "sources" ? " is-on" : ""}" data-ml-tab="sources">音乐源</button>
      </div>
      <div class="ml-body" data-ml-body></div>
    </div>`;
  host.querySelectorAll("[data-ml-tab]").forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    libTab = b.dataset.mlTab;
    paint(host);
    if (libTab === "nas" && !entries.length) loadNas(host);
  }));
  invoke("nas_load_config").then((cfg) => { host.__cfg = cfg; return cfg; }).catch(() => null);
  if (libTab === "nas") loadNas(host); else paint(host);
}
