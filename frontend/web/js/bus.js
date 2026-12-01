// 事件总线 + 命令桥 —— 模拟 Tauri 的 invoke / listen(provider-emit) 解耦模型，
// 同时无缝桥接真实 Tauri 运行时（通过 withGlobalTauri 暴露的 window.__TAURI__）。
//
// 运行环境分两类：
//   1) 浏览器开发态（node serve.js）：无 __TAURI__，invoke 回退到 Bus 模拟，
//      provider-emit 由前端 providers.js 模拟源驱动。
//   2) 真实 Tauri 桌面态：invoke 调用 Rust 命令；Rust 经事件系统 emit 的
//      provider-emit 被桥接进 Bus，前端渲染器无需感知环境差异。

const listeners = new Map();

// 是否处于真实 Tauri 运行时（tauri.conf.json 需开启 app.withGlobalTauri）。
const TAURI = (typeof window !== "undefined" && window.__TAURI__) || null;

export const Bus = {
  on(event, fn) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => listeners.get(event)?.delete(fn);
  },
  emit(event, payload) {
    listeners.get(event)?.forEach((fn) => {
      try { fn(payload); } catch (e) { console.error(`[bus:${event}]`, e); }
    });
  },
};

// 统一秒级心跳：各模块（时钟/提醒/锁定）把每秒回调注册到这里，共享一个 setInterval，
// 避免常驻主窗口里多个 1s 定时器各自叠加与重复唤醒。on() 返回取消函数。
const beats = new Set();
let beatTimer = null;
function beatTick() {
  beats.forEach((f) => { try { f(); } catch (e) {} });
}
export const Heartbeat = {
  on(fn) {
    beats.add(fn);
    if (!beatTimer) beatTimer = setInterval(beatTick, 1000);
    return () => this.off(fn);
  },
  off(fn) {
    beats.delete(fn);
    if (beats.size === 0 && beatTimer) { clearInterval(beatTimer); beatTimer = null; }
  },
};

// 命令面：三态路由
//   1) Tauri 桌面态 → Rust 命令（失败必须抛升，不静默降级）
//   2) 本地服务态（tools/dev-server.js 已启动）→ HTTP /api/invoke，命令由 Node 实现，
//      与 Rust 同一命令面。这样浏览器里能真实操作 NAS / 知识库 / AI 流式问答。
//   3) 裸静态态（node serve.js，无后端）→ Bus 模拟（cmd:<command>），只有 UI 壳。
let LOCAL_SERVICE = null; // null=未知, true=可用, false=不可用
async function hasLocalService() {
  if (LOCAL_SERVICE !== null) return LOCAL_SERVICE;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 700);
    const r = await fetch("/api/status", { signal: ctl.signal });
    clearTimeout(t);
    LOCAL_SERVICE = r.ok && (await r.json()).web === true;
  } catch (_) { LOCAL_SERVICE = false; }
  return LOCAL_SERVICE;
}

export async function invoke(command, args = {}) {
  if (TAURI && TAURI.core && typeof TAURI.core.invoke === "function") {
    return await TAURI.core.invoke(command, args);
  }
  if (await hasLocalService()) {
    const r = await fetch("/api/invoke", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command, args }),
    });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || `命令 ${command} 失败`);
    return j.result;
  }
  Bus.emit(`cmd:${command}`, args);
  return Promise.resolve();
}

// 通用事件订阅：模块要用 Rust emit 的事件时统一走这里，避免各自去摸 window.__TAURI__。
// 真实 Tauri 态订阅 Tauri 事件系统（payload 直接进回调）；浏览器 dev 态回退到 Bus。
// 返回的取消函数是异步落地的 —— 调用方应 await 后再保留（或在 onDestroy 里用 await）。
export async function listen(event, fn) {
  if (TAURI && TAURI.event && typeof TAURI.event.listen === "function") {
    const un = await TAURI.event.listen(event, (e) => {
      try { fn(e.payload); } catch (err) { console.error(`[bus:${event}]`, err); }
    });
    return () => un();
  }
  {
    // 本地服务 SSE：后端 http_post_stream 把每个 chunk / done 推成前端同名事件。
    // ⛔ 不再用 hasLocalService() 再判一次：那个结果会被缓存，页面早期一次探测失败就
    //    永久走 Bus.on（本地总线），表现为「服务端明明推了、页面永远收不到」。
    //    只要不是 Tauri，就直接订阅 /api/events；连不上时 EventSource 自己会重试。
    const wrapped = (p) => { try { fn(p); } catch (err) { console.error(`[bus:${event}]`, err); } };
    const handler = (e) => {
      try { wrapped(JSON.parse(e.data)); } catch (_) {}
    };
    let es = sseBridge();
    // ⚠ 刚打开页面就发流式请求时，EventSource 可能还在 CONNECTING(0)，
    //   这期间后端推的 chunk 会丢（真实踩过：项目 AI 首次分析恒为空）。
    //   等连接 OPEN 再注册，最多等 1.5s，超时也继续（下次会自动重连）。
    if (es.readyState === 0) {
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 1500);
        es.addEventListener("open", () => { clearTimeout(t); resolve(); }, { once: true });
      });
    }
    // 等完仍是 CLOSED（服务刚重启等）→ 重建一次再注册
    if (es.readyState === 2) {
      try { es.close(); } catch (_) {}
      _sse = null;
      es = sseBridge();
    }
    es.addEventListener(event, handler);
    return () => es.removeEventListener(event, handler);
  }
  return Bus.on(event, fn);
}

// 单一 SSE 连接复用：所有 listen() 共享，按 event 名分发。
let _sse = null;
function sseBridge() {
  // ⚠ readyState=2（CLOSED）必须重建：浏览器在服务端重启/长空闲后可能不再重连，
  //   继续往旧对象上 addEventListener 永远收不到事件（真实踩过：项目 AI 第二次分析为空，
  //   而新建的 EventSource 能正常收到）。CONNECTING(0) 保留，由 listen 等 open。
  if (_sse && _sse.readyState !== 2) return _sse;
  try { _sse && _sse.close(); } catch (_) {}
  _sse = new EventSource("/api/events");
  _sse.onerror = () => { /* 浏览器会自动重连；CLOSED 时下次 listen 会重建 */ };
  return _sse;
}

// 将 Rust 经 Tauri 事件系统推送的 provider-emit / im-notify 桥接进 Bus，
// 使前端渲染器与 IM 角标无需区分运行环境即可消费真实数据。
if (TAURI && TAURI.event && typeof TAURI.event.listen === "function") {
  TAURI.event
    .listen("provider-emit", (e) => Bus.emit("provider-emit", e.payload))
    .catch((err) => console.warn("[bridge] provider-emit 监听失败：", err));
  TAURI.event
    .listen("im-notify", (e) => Bus.emit("im-notify", e.payload))
    .catch((err) => console.warn("[bridge] im-notify 监听失败：", err));
  // 久坐提醒触发事件：桥接进 Bus，供 UI 层订阅（后端触发了才会发出）。
  TAURI.event
    .listen("sedentary-fire", (e) => Bus.emit("sedentary-fire", e.payload))
    .catch((err) => console.warn("[bridge] sedentary-fire 监听失败：", err));
  // 桌面歌词窗口拖动结束的位置回写：桥接进 Bus，由音乐模块写入 state（主窗口是唯一写者）。
  TAURI.event
    .listen("lyric://moved", (e) => Bus.emit("lyric://moved", e.payload))
    .catch((err) => console.warn("[bridge] lyric://moved 监听失败：", err));
  // 歌词窗口被其自身关闭按钮销毁 → 桥接进 Bus，供主窗口复位「桌面歌词」按钮态。
  TAURI.event
    .listen("lyric-hidden", (e) => Bus.emit("lyric-hidden", e.payload))
    .catch((err) => console.warn("[bridge] lyric-hidden 监听失败：", err));
  // 歌词条形态/样式/字号变更（歌词页右键菜单发起）→ 桥接进 Bus，由主窗口落盘。
  // 歌词页不能自己写 state.json（它是整体覆盖写，且歌词页只有启动时的旧快照）。
  TAURI.event
    .listen("lyric://display", (e) => Bus.emit("lyric://display", e.payload))
    .catch((err) => console.warn("[bridge] lyric://display 监听失败：", err));
  // 护眼被外部程序覆盖 / 推送失败（守护线程发出）→ 桥接进 Bus，供状态行与胶囊刷新。
  TAURI.event
    .listen("eyecare-overridden", (e) => Bus.emit("eyecare-overridden", e.payload))
    .catch((err) => console.warn("[bridge] eyecare-overridden 监听失败：", err));
  TAURI.event
    .listen("eyecare-failed", (e) => Bus.emit("eyecare-failed", e.payload))
    .catch((err) => console.warn("[bridge] eyecare-failed 监听失败：", err));
  // 定时任务：运行开始 / 增量输出 / 运行结束。
  // 由调度线程（含定时触发，前端此前毫不知情）发出 → 桥接进 Bus，
  // 使面板无论是否可见都能如实反映「谁在跑、跑到哪了」。
  for (const ev of ["scheduler://started", "scheduler://log", "scheduler://done"]) {
    TAURI.event
      .listen(ev, (e) => Bus.emit(ev, e.payload))
      .catch((err) => console.warn(`[bridge] ${ev} 监听失败：`, err));
  }
}
