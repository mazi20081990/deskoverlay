// 飞牛 NAS 模块：WebDAV 连接配置 + 文件浏览（进入目录 / 返回上级）+ 上传 / 下载 / 新建目录 / 删除。
// 数据流：配置只在设置面板里改 → 存后端 nas.json（本机）；文件列表每次从 NAS 实时拉取。
import { invoke } from "../bus.js";
import { esc } from "../utils.js";
import { toast } from "../toast.js";
import { showDialog } from "./common.js";
import { ICON_CLOUD, ICON_DOWNLOAD, ICON_UPLOAD, ICON_FOLDER, ICON_SEARCH } from "../icons.js";

const STYLE = `
.nas-wrap{display:flex;flex-direction:column;gap:14px;height:100%;min-height:0}
.nas-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.nas-bar .spacer{flex:1}
.nas-path{flex:1;min-width:180px;padding:7px 10px;border-radius:8px;border:1px solid var(--border,#3a3f4a);
  background:var(--bg-input,#1e222b);color:var(--text,#e8eaed);font-size:13px}
.nas-config{display:block;padding:0;border-radius:12px;border:1px solid var(--border,#3a3f4a);
  background:var(--bg-panel,#252a34);overflow:hidden}
.nas-cfg-head{display:flex;align-items:center;gap:9px;padding:10px 14px;cursor:pointer;
  user-select:none;font-size:12.5px;transition:background .15s ease}
.nas-cfg-head:hover{background:var(--bg-hover,#2c313c)}
.nas-cfg-dot{width:8px;height:8px;border-radius:50%;background:#8b929d;flex:none}
.nas-cfg-dot.ok{background:#5ec27a;box-shadow:0 0 8px rgba(94,194,122,.6)}
.nas-cfg-dot.err{background:#ff8f8f}
.nas-cfg-head b{font-size:13px;font-weight:650;color:var(--text,#e8eaed)}
.nas-cfg-sum{font-size:11.5px;color:var(--text-dim,#8b929d)}
.nas-cfg-spacer{flex:1}
.nas-cfg-body{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 14px;
  padding:12px 14px 14px;border-top:1px solid var(--border,#333844)}
.nas-config.is-collapsed .nas-cfg-body{display:none}
.nas-config .full{grid-column:1/-1}
.nas-config label{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--text-dim,#9aa0aa)}
.nas-config input{width:100%;padding:8px 10px;border-radius:8px;border:1px solid var(--border,#3a3f4a);
  background:var(--bg-input,#1e222b);color:var(--text,#e8eaed);font-size:13px;box-sizing:border-box}
.nas-config .hint{font-size:11px;color:var(--text-dim,#7f8692)}
.nas-list{flex:1;min-height:120px;overflow:auto;border-radius:12px;border:1px solid var(--border,#3a3f4a)}
.nas-row{display:flex;align-items:center;gap:10px;padding:9px 12px;border-bottom:1px solid var(--border,#333844);
  cursor:default;font-size:13px}
.nas-row:hover{background:var(--bg-hover,#2c313c)}
.nas-row:last-child{border-bottom:none}
.nas-row .ico{width:18px;height:18px;flex:none;color:#7ab0ff}
.nas-row .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nas-row .nm.dir{cursor:pointer;color:#8ec5ff}
.nas-row .sz{color:var(--text-dim,#8b929d);font-size:12px;min-width:64px;text-align:right}
.nas-row .ops{display:flex;gap:6px}
.nas-mini{padding:4px 8px;border-radius:6px;border:1px solid var(--border,#3a3f4a);
  background:transparent;color:var(--text-dim,#c3c9d2);cursor:pointer;font-size:12px}
.nas-mini:hover{border-color:#5b8def;color:#8ec5ff}
.nas-mini.danger:hover{border-color:#e05a5a;color:#ff9b9b}
.nas-empty{padding:28px;text-align:center;color:var(--text-dim,#8b929d);font-size:13px}
.nas-status{font-size:12px;color:var(--text-dim,#8b929d)}
.nas-status.ok{color:#5ec27a}.nas-status.err{color:#ff8f8f}
/* 内嵌播放器：视频/音频直接在本页播放，不弹窗 */
.nas-player{margin:0 0 12px;border-radius:12px;border:1px solid var(--border,#3a3f4a);
  background:#000;overflow:hidden;display:flex;flex-direction:column}
.nas-player video,.nas-player audio{width:100%;max-height:62vh;display:block;background:#000}
.nas-player audio{max-height:none;padding:14px}
.nas-player-head{display:flex;align-items:center;gap:8px;padding:7px 12px;background:var(--bg-panel,#252a34)}
.nas-player-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font-size:12.5px;color:var(--text,#e8eaed)}
.nas-player-mode{font-size:10.5px;padding:2px 7px;border-radius:20px;background:rgba(122,176,255,.15);color:#8ec5ff}
.nas-player-close{border:0;background:transparent;color:var(--text-dim,#9aa0aa);cursor:pointer;font-size:18px;line-height:1}
.nas-player-close:hover{color:#ff9b9b}
.nas-row .play{color:#8ec5ff;border-color:rgba(122,176,255,.5)}
`;

function fmtSize(n) {
  if (!n) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}

// 媒体类型判定：浏览器原生支持的走直连（可拖动），不支持的走 ffmpeg 转码。
const VIDEO_DIRECT = /\.(mp4|webm|ogv|ogg)$/i;        // 注意 mp4 内的 H.265 仍可能播不了，播放失败自动降级转码
const VIDEO_NEED_TRANS = /\.(mkv|avi|mov|flv|wmv|m4v|ts|m2ts|rmvb|rm|3gp)$/i;
const AUDIO_EXT = /\.(mp3|m4a|aac|flac|wav|ogg)$/i;
function mediaKind(name) {
  if (VIDEO_NEED_TRANS.test(name)) return "video-trans";
  if (VIDEO_DIRECT.test(name)) return "video-direct";
  if (AUDIO_EXT.test(name)) return "audio";
  return "";
}

export function renderNas(view) {
  view.header.style.display = "none";
  const el = view.body;
  if (!el.querySelector("style[data-nas]")) {
    const s = document.createElement("style");
    s.setAttribute("data-nas", "1");
    s.textContent = STYLE;
    el.appendChild(s);
  }

  let cfg = { url: "", user: "", password: "", remoteRoot: "", timeoutSec: 20 };
  let curPath = "";
  const stack = [];

  // 配置区默认收起（用户 2026-12-01：保存过配置后它还常驻，把 NAS 文件列表挤得很小）。
  // 折叠头始终显示「连接状态 + 主机」，点「配置」才展开表单；保存后自动收起。
  el.insertAdjacentHTML("beforeend", `
    <div class="nas-wrap">
      <div class="nas-config is-collapsed" id="nas-cfg">
        <div class="nas-cfg-head" id="nas-cfg-head" role="button" tabindex="0" aria-expanded="false">
          <span class="nas-cfg-dot" id="nas-cfg-dot" aria-hidden="true"></span>
          <b>NAS 连接</b>
          <span class="nas-cfg-sum" id="nas-cfg-sum">未配置</span>
          <span class="nas-cfg-spacer"></span>
          <button class="nas-mini" id="nas-cfg-toggle" type="button">配置</button>
        </div>
        <div class="nas-cfg-body" id="nas-cfg-body">
          <label>服务器地址（WebDAV）
            <input id="nas-url" placeholder="https://192.168.1.50:5006" spellcheck="false" />
          </label>
          <label>挂载路径前缀（可留空）
            <input id="nas-root" placeholder="dav" spellcheck="false" />
            <span class="hint">飞牛 WebDAV 通常挂在 /dav，留空则从根路径开始</span>
          </label>
          <label>用户名<input id="nas-user" autocomplete="off" /></label>
          <label>密码<input id="nas-pass" type="password" autocomplete="off" /></label>
          <div class="full nas-bar">
            <button class="btn-primary" id="nas-save">保存配置</button>
            <button class="btn-ghost" id="nas-test">测试连接</button>
            <span class="nas-status" id="nas-status">未连接</span>
          </div>
        </div>
      </div>
      <div class="nas-bar">
        <button class="btn-ghost" id="nas-up" title="返回上级">↑ 上级</button>
        <input class="nas-path" id="nas-path" placeholder="/ 为根目录" spellcheck="false" />
        <button class="btn-ghost" id="nas-go">前往</button>
        <span class="spacer"></span>
        <button class="btn-ghost" id="nas-mkdir">＋ 新建目录</button>
        <button class="btn-ghost" id="nas-upload">↑ 上传</button>
        <button class="btn-ghost" id="nas-refresh">刷新</button>
      </div>
      <div id="nas-player-host"></div>
      <div class="nas-list" id="nas-list"><div class="nas-empty">配置好连接后点「前往」或「刷新」浏览文件</div></div>
    </div>
  `);

  const $ = (id) => el.querySelector("#" + id);

  // ---- 配置区折叠（2026-12-01）----
  // 默认收起，头行只显示「连接状态 + 主机」；点「配置」展开，保存后自动收起。
  const cfgBox = $("nas-cfg");
  const cfgHead = $("nas-cfg-head");
  const cfgToggle = $("nas-cfg-toggle");
  const cfgSum = $("nas-cfg-sum");
  const cfgDot = $("nas-cfg-dot");
  let cfgOpen = false;

  function shortHost(u) {
    return String(u || "").replace(/^https?:\/\//i, "").split("/")[0] || "";
  }
  function showCfgSummary() {
    if (!cfgSum) return;
    const host = shortHost(cfg.url);
    cfgSum.textContent = host || "未配置";
  }
  function setCfgOpen(open) {
    cfgOpen = open;
    cfgBox.classList.toggle("is-collapsed", !open);
    if (cfgToggle) cfgToggle.textContent = open ? "收起" : "配置";
    if (cfgHead) cfgHead.setAttribute("aria-expanded", String(open));
  }

  const status = (msg, kind = "") => {
    const s = $("nas-status");
    if (s) { s.textContent = msg; s.className = "nas-status " + kind; }
    if (cfgDot) cfgDot.className = "nas-cfg-dot" + (kind === "ok" ? " ok" : kind === "err" ? " err" : "");
  };

  if (cfgToggle) cfgToggle.addEventListener("click", (e) => { e.stopPropagation(); setCfgOpen(!cfgOpen); });
  if (cfgHead) {
    cfgHead.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      setCfgOpen(!cfgOpen);
    });
    cfgHead.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setCfgOpen(!cfgOpen); }
    });
  }
  setCfgOpen(false);

  // 读取配置：读到地址就保持收起，没配置过则展开让用户填
  invoke("nas_load_config").then((c) => {
    if (!c) { setCfgOpen(true); showCfgSummary(); return; }
    cfg = { ...cfg, ...c };
    $("nas-url").value = cfg.url || "";
    $("nas-user").value = cfg.user || "";
    $("nas-pass").value = cfg.password || "";
    $("nas-root").value = cfg.remoteRoot || "";
    showCfgSummary();
    setCfgOpen(!cfg.url);
  }).catch(() => { setCfgOpen(true); showCfgSummary(); });

  const collectCfg = () => {
    cfg.url = $("nas-url").value.trim();
    cfg.user = $("nas-user").value.trim();
    cfg.password = $("nas-pass").value;
    cfg.remoteRoot = $("nas-root").value.trim();
    return cfg;
  };

  $("nas-save").addEventListener("click", async () => {
    try {
      await invoke("nas_save_config", { config: collectCfg() });
      toast("配置已保存到本机");
      status("配置已保存", "ok");
      showCfgSummary();
      setCfgOpen(false);   // 保存后立即收起，把空间还给文件列表
    } catch (e) { toast("保存失败：" + (typeof e === "string" ? e : e.message)); }
  });

  $("nas-test").addEventListener("click", async () => {
    status("测试中…");
    try {
      const msg = await invoke("nas_test_connection", { cfg: collectCfg() });
      status(msg, "ok");
      showCfgSummary();
      toast(msg);
    } catch (e) {
      status("连接失败", "err");
      toast("连接失败：" + (typeof e === "string" ? e : e.message));
    }
  });

  async function list(path) {
    const box = $("nas-list");
    box.innerHTML = `<div class="nas-empty">加载中…</div>`;
    try {
      const entries = await invoke("nas_list", { cfg: collectCfg(), path });
      curPath = path;
      $("nas-path").value = path;
      if (!entries || !entries.length) {
        box.innerHTML = `<div class="nas-empty">此目录为空</div>`;
        return;
      }
      box.innerHTML = entries.map((e) => {
        const mk = e.isDir ? "" : mediaKind(e.name);
        return `
        <div class="nas-row" data-path="${esc(e.path)}" data-dir="${e.isDir ? "1" : "0"}">
          <span class="ico">${e.isDir ? ICON_FOLDER : ICON_CLOUD}</span>
          <span class="nm ${e.isDir ? "dir" : ""}" data-act="${e.isDir ? "enter" : "download"}">${esc(e.name)}</span>
          <span class="sz">${e.isDir ? "目录" : fmtSize(e.size)}</span>
          <span class="ops">
            ${mk ? `<button class="nas-mini play" data-act="play" data-mk="${mk}" title="在本页播放">▶ 播放</button>` : ""}
            ${e.isDir ? "" : `<button class="nas-mini" data-act="download" title="下载到本地">下载</button>`}
            <button class="nas-mini danger" data-act="delete" title="删除">删除</button>
          </span>
        </div>`;
      }).join("");
      status(`共 ${entries.length} 项`, "ok");
    } catch (e) {
      box.innerHTML = `<div class="nas-empty">加载失败：${esc(typeof e === "string" ? e : e.message)}</div>`;
      status("加载失败", "err");
    }
  }

  // 内嵌播放：直连走 Range 流（可拖动进度），转码走 ffmpeg 实时 fMP4。
  function play(path, name, mk) {
    const host = $("nas-player-host");
    const args = { path, cfg: collectCfg() };
    const transcode = mk === "video-trans";
    const url = transcode
      ? `/api/nas-transcode?args=${encodeURIComponent(JSON.stringify(args))}`
      : `/api/nas-stream?args=${encodeURIComponent(JSON.stringify(args))}`;
    const isAudio = mk === "audio";
    host.innerHTML = `<div class="nas-player">
      <div class="nas-player-head">
        <span class="nas-player-name">${esc(name)}</span>
        <span class="nas-player-mode" id="nas-play-mode">${transcode ? "实时转码" : "直连播放"}</span>
        ${!transcode ? `<button class="nas-mini" id="nas-play-trans" title="画面黑屏时点此：用 ffmpeg 转码后再播">转码播放</button>` : ""}
        <button class="nas-player-close" id="nas-play-close" title="关闭播放器">×</button>
      </div>
      ${isAudio
        ? `<audio controls autoplay src="${esc(url)}"></audio>`
        : `<video controls autoplay playsinline src="${esc(url)}"></video>`}
    </div>`;
    const media = host.querySelector(isAudio ? "audio" : "video");
    const fallback = () => {
      if (transcode || media.dataset.fallback) {
        toast("播放失败：该格式浏览器无法解码，请点「下载」用本地播放器打开");
        return;
      }
      media.dataset.fallback = "1";
      const args2 = { path, cfg: collectCfg() };
      media.src = `/api/nas-transcode?args=${encodeURIComponent(JSON.stringify(args2))}`;
      const mode = $("nas-play-mode");
      if (mode) mode.textContent = "实时转码（直连黑屏已降级）";
      media.play().catch(() => {});
      toast("该视频浏览器无法直接解码，已自动切换转码播放");
    };
    media.addEventListener("error", fallback);
    // H.265 / 10bit 的 MP4 可能只黑屏不报错（不触发 error），
    // 因此提供手动「转码播放」按钮，用户看到黑屏时点一下即可，不靠猜测自动降级。
    $("nas-play-trans")?.addEventListener("click", () => {
      media.dataset.fallback = "1";
      const args2 = { path, cfg: collectCfg() };
      media.src = `/api/nas-transcode?args=${encodeURIComponent(JSON.stringify(args2))}`;
      const mode = $("nas-play-mode");
      if (mode) mode.textContent = "实时转码";
      media.play().catch(() => {});
      toast("已切换转码播放（首次出画面需几秒）");
    });
    $("nas-play-close").addEventListener("click", () => { media.pause(); host.innerHTML = ""; });
    media.play().catch(() => {});
  }

  boxClick();
  function boxClick() {
    $("nas-list").addEventListener("click", async (ev) => {
      const row = ev.target.closest(".nas-row");
      if (!row) return;
      const path = row.dataset.path;
      const act = ev.target.dataset.act || (row.dataset.dir === "1" ? "enter" : "");
      if (act === "enter") {
        stack.push(curPath);
        list(path);
      } else if (act === "play") {
        play(path, row.querySelector(".nm").textContent, row.querySelector("[data-act=play]").dataset.mk);
      } else if (act === "download") {
        const local = await invoke("pick_folder").catch(() => null);
        if (!local) return;
        try {
          const name = path.split("/").pop();
          await invoke("nas_download", { cfg: collectCfg(), remotePath: path, localPath: local + "\\" + name });
          toast("已下载到 " + local);
        } catch (e) { toast("下载失败：" + (typeof e === "string" ? e : e.message)); }
      } else if (act === "delete") {
        const ok = await showDialog({ title: "确认删除", message: "确定删除 " + path + " ？此操作不可撤销。", okText: "删除", danger: true });
        if (!ok) return;
        try {
          await invoke("nas_delete", { cfg: collectCfg(), path });
          toast("已删除");
          list(curPath);
        } catch (e) { toast("删除失败：" + (typeof e === "string" ? e : e.message)); }
      }
    });
  }

  $("nas-up").addEventListener("click", () => {
    const parent = stack.pop();
    if (parent === undefined) { toast("已在根目录"); return; }
    list(parent);
  });
  $("nas-go").addEventListener("click", () => list($("nas-path").value.trim()));
  $("nas-path").addEventListener("keydown", (e) => {
    if (e.key === "Enter") list($("nas-path").value.trim());
  });
  $("nas-refresh").addEventListener("click", () => list(curPath));

  $("nas-mkdir").addEventListener("click", async () => {
    const name = await showDialog({ title: "新建目录", message: "输入目录名（在当前目录下创建）", okText: "创建", input: true });
    if (!name) return;
    const full = (curPath ? curPath + "/" : "") + name;
    try {
      await invoke("nas_mkdir", { cfg: collectCfg(), path: full });
      toast("已创建");
      list(curPath);
    } catch (e) { toast("创建失败：" + (typeof e === "string" ? e : e.message)); }
  });

  $("nas-upload").addEventListener("click", async () => {
    const local = await invoke("pick_file").catch(() => null);
    if (!local) return;
    const name = local.split(/[\\/]/).pop();
    const remote = (curPath ? curPath + "/" : "") + name;
    try {
      await invoke("nas_upload", { cfg: collectCfg(), localPath: local, remotePath: remote });
      toast("已上传 " + name);
      list(curPath);
    } catch (e) { toast("上传失败：" + (typeof e === "string" ? e : e.message)); }
  });

  view.onDestroy(() => { /* 事件随 DOM 销毁自动回收 */ });
}
