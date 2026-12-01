// 模块定义 — 一屏卡片工作台 + 全屏浮层（无侧边导航、无拖拽重排之外的模式）。
// 每个模块对应一张卡片与一个浮层视图。
// icon 为线性 SVG（stroke currentColor），卡片/指令条统一渲染。
//
// ⚠️ 注意：system（系统健康）**不在**这张表里 —— 它的浮层已整体移除，
// CPU / 内存 / 磁盘改为底部任务栏常驻读数（见 workspace.js 的 bindTaskbarSystem）。
// 因此不要把它加回来：一加回来，卡片补卡逻辑与指令条都会立刻多出这条入口。
import { ICON_HOME, ICON_MUSIC, ICON_NOTES, ICON_GEAR, ICON_EXTERNAL, ICON_FUND, ICON_CLOCK, ICON_IDEA, ICON_CLOUD, ICON_SEARCH, ICON_DESKORGANIZE, ICON_KANBAN } from "./icons.js";

export const MODULES = [
  { id: "dashboard", title: "今日概览", icon: ICON_HOME },
  { id: "quickaccess", title: "快捷访问", icon: ICON_EXTERNAL },
  { id: "ideabox", title: "灵感碎片", icon: ICON_IDEA },
  // 原「AI 资讯」模块已移除（资讯列表 / 模型与免费额度 / AI 弹窗全部删除）。
  // ⛔ 签到积分卡也已删除（YG 2026-11-26：能力做不实 + 每次关浮层/切窗口都弹说明窗）。
  //   连带的 state.ai.checkin 只剩数据兼容用途，没有任何界面在读它；
  //   不要再把 credits 卡或签到模块加回来，否则那个弹窗会跟着复活。
  // 原「电子木鱼」「禅道」已整体移除（YG 2026-11-26）：木鱼删除；禅道改为
  // 首页「四象分析」卡（workspace.js 的 kind:"quad"，数据来自待办自动推导）。
  // ⛔ 别把 muyu / ems-stats 加回来 —— 补卡逻辑会立刻给它们各生成一张卡。
  { id: "scheduler", title: "定时任务", icon: ICON_CLOCK },
  { id: "fund", title: "基金管家", icon: ICON_FUND },
  { id: "music", title: "在线音乐", icon: ICON_MUSIC },
  { id: "notes", title: "笔记列表", icon: ICON_NOTES },
  { id: "nas", title: "飞牛 NAS", icon: ICON_CLOUD },
  { id: "knowledge", title: "知识库问答", icon: ICON_SEARCH },
  { id: "deskorganize", title: "桌面收纳", icon: ICON_DESKORGANIZE },
  // 项目管理清单（YG 2026-11-29）：内置资料清单 → 扫描项目目录比对 → 得出进度。
  { id: "project", title: "项目管理清单", icon: ICON_KANBAN },
  { id: "projectDocs", title: "项目资料对比", icon: ICON_KANBAN },
  { id: "projectProgress", title: "项目进度统计", icon: ICON_KANBAN },
  { id: "settings", title: "系统设置", icon: ICON_GEAR },
];

// 待办状态枚举
export const TASK_STATUSES = ["pending", "doing", "paused", "done"];
export const STATUS_LABEL = {
  pending: "待开始", doing: "进行中", paused: "已暂停", done: "已完成",
};

// 优先级中文标签
export const PRIORITY_LABEL = { P0: "紧急", P1: "高", P2: "中", P3: "低", P4: "较低" };

// 提醒无预置内容，完全由用户在时钟块的配置弹窗里增删 / 启停 / 配置。
// 字段语义（写提醒功能时照此实现）：
//   type: "daily"（每日固定时刻触发） | "interval"（每 N 分钟滚动触发）
//   daily 用 time("HH:MM") + lastTriggeredDate（当日防重复）；interval 用 intervalMin + lastAt

// ─── 签到结果目录 ───
// 唯一真相在这里：state.js 的默认结构与老数据迁移、首页签到卡的读取，全部引用这个常量。
// ⚠ **脚本侧另有一份对应物**：签到脚本目录下的 `checkin_paths.py`（其 RESULT_DIR 常量）。
//    改路径必须两边同时改，只改一边会出现「脚本写了、面板读不到」的静默失配。
// 放在仓库内的 .workbuddy/ 下：该目录已在 .gitignore 里，结果文件不会污染仓库。
export const CHECKIN_RESULT_DIR = "C:\\TraeProjects\\deskoverlay\\.workbuddy\\checkin-logs";

// 旧路径的后缀。老 state.json 里存的是完整旧路径，**非空** ⇒ 只改默认值不会生效，
// 必须就地升级，否则面板会一直读旧目录、而脚本已写新目录 = 静默失配。
// 用后缀匹配而不是写死完整旧路径：免得把个人用户名再写回 git 跟踪的源码。
const LEGACY_CHECKIN_RESULT_DIR_RE = /workbuddy-checkin[\\/]+logs[\\/]*$/i;

/// 归一化结果目录：缺失 / 空 / 仍是旧路径 ⇒ 返回 CHECKIN_RESULT_DIR，否则原样保留用户设置。
/// state.js（loadState 归一化）与 workspace.js 的签到卡共用这一条规则。
export function normalizeCheckinResultDir(dir) {
  return typeof dir === "string" && dir && !LEGACY_CHECKIN_RESULT_DIR_RE.test(dir)
    ? dir
    : CHECKIN_RESULT_DIR;
}
