// 本地持久化层 — Tauri 态走 Rust（state.json 落盘 app_data_dir），
// 浏览器 dev 态回退 localStorage。Store.load/save 均为异步。
import { invoke } from "./bus.js";

const KEY = "deskoverlay.state.v1";
const DEFAULTS = { currentModule: "dashboard", tasks: [], notes: [] };
const TAURI = typeof window !== "undefined" && window.__TAURI__;

export const Store = {
  async load() {
    // ① 命令桥优先：Tauri 态 = Rust（app_data_dir/state.json）；
    //    浏览器 dev 态 = 本地服务 HTTP（tools/data-local/state.json）。
    //    服务端有数据 → 直接用（浏览器模式从 localStorage 迁移到服务端后的正源）。
    try {
      const st = await invoke("load_state");
      if (st && typeof st === "object" && Object.keys(st).length) return st;
    } catch (e) {
      console.warn("[store] 命令桥 load 失败，回退 localStorage", e);
    }
    // ② 服务端为空 / 无本地服务：读 localStorage 旧数据；若本地服务可用，
    //    把它复制（不删除）到服务端完成迁移 —— file:// 裸静态模式仍留有 localStorage 副本。
    let localState = null;
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) localState = { ...structuredClone(DEFAULTS), ...JSON.parse(raw) };
    } catch (e) {
      console.warn("[store] localStorage 读取失败", e);
    }
    if (localState) {
      try { await invoke("save_state", { state: localState }); } catch (_) {}
      return localState;
    }
    // ③ 全空 → 默认
    return structuredClone(DEFAULTS);
  },

  async save(state) {
    // 命令桥优先。⛔ 必须检查返回值：裸静态态（file:// 无本地服务）下 bus 的 invoke
    // 会静默 resolve(undefined)，那样数据就丢了 —— 返回空视为「没存上」，回退 localStorage。
    try {
      const r = await invoke("save_state", { state });
      if (r !== undefined && r !== null) return;
      console.warn("[store] save_state 无本地服务，回退 localStorage");
    } catch (e) {
      console.warn("[store] 命令桥 save 失败，回退 localStorage", e);
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch (e) {
      console.warn("[store] localStorage 写入失败", e);
    }
  },

  async reset() {
    if (TAURI) {
      try {
        await invoke("save_state", { state: structuredClone(DEFAULTS) });
        return;
      } catch (e) {
        console.warn("[store] Rust reset 失败，回退 localStorage", e);
      }
    }
    localStorage.removeItem(KEY);
  },
};
