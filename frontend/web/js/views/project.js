// 项目管理 v2（2026-11-29 重写）
// 目标：多项目管理。研发 / 工程 / 合作项目各有自己的资料清单和阶段定义，
//      每个项目独立目录、独立比对结果、独立进度；工作台三张卡是「多项目概览」而不是单项目填空。
// 实现：只读文件名，不读内容；不联网；目录不存在给明确提示，不留空白卡片。
import { state, saveState } from "../state.js";
import { invoke } from "../bus.js";
import { toast } from "../toast.js";
import { esc } from "../utils.js";

// ---------------------------------------------------------------------------
// 项目类型：清单 + 阶段，每种类型完全不同
// 清单项格式：[id, 显示名, 命中关键词数组]
// ---------------------------------------------------------------------------
export const PROJECT_TYPES = [
  {
    id: "rd", name: "研发项目", short: "研发", cls: "rd",
    desc: "立项论证 → 方案设计 → 试验验证 → 成果产出 → 结题归档",
    stages: ["立项论证", "方案设计", "试验验证", "成果产出", "结题归档"],
    cats: [
      { name: "立项与论证", items: [
        ["charter", "项目立项书 / 任务书", ["立项", "任务书", "项目建议"]],
        ["feasibility", "可行性研究报告", ["可行性", "可研"]],
        ["requirement", "研发需求 / 技术指标书", ["需求", "技术指标", "需求规格"]],
        ["patent-search", "专利 / 技术检索报告", ["专利检索", "技术检索", "查新"]],
      ]},
      { name: "方案设计", items: [
        ["scheme", "总体技术方案", ["技术方案", "总体设计", "设计方案"]],
        ["drawing", "设计图纸 / BOM", ["图纸", "bom", "物料清单", "设计图"]],
        ["review", "设计评审记录", ["评审", "会签"]],
        ["plan", "研发计划 / 甘特图", ["研发计划", "项目计划", "进度计划", "甘特"]],
      ]},
      { name: "试验验证", items: [
        ["labnote", "试验 / 实验记录", ["实验记录", "试验记录", "实验日志"]],
        ["testplan", "测试大纲 / 测试计划", ["测试大纲", "测试计划", "试验大纲"]],
        ["testreport", "测试 / 试验报告", ["测试报告", "试验报告", "检测报告"]],
        ["thirdparty", "第三方检测 / 型式试验", ["第三方", "型式试验", "委托检测"]],
      ]},
      { name: "成果产出", items: [
        ["sample", "样品 / 样机记录", ["样品", "样机", "试制"]],
        ["patent", "专利 / 软著申请", ["专利", "软著", "知识产权"]],
        ["paper", "论文 / 技术总结", ["论文", "技术总结", "研究成果"]],
        ["process", "工艺文件 / 配方单", ["工艺文件", "作业指导", "配方"]],
      ]},
      { name: "结题归档", items: [
        ["closure", "结题 / 总结报告", ["结题", "总结报告", "项目总结"]],
        ["acceptance", "成果验收报告", ["验收", "成果验收"]],
        ["archive", "归档清单", ["归档", "档案清单"]],
      ]},
    ],
  },
  {
    id: "eng", name: "工程项目", short: "工程", cls: "eng",
    desc: "合同立项 → 设计 → 计划 → 采购施工 → 质量安全 → 交付验收",
    stages: ["合同立项", "设计", "计划", "采购施工", "质量安全", "交付验收"],
    cats: [
      { name: "合同与立项", items: [
        ["contract", "合同 / 技术协议", ["合同", "技术协议"]],
        ["taskbook", "项目任务书 / 立项", ["任务书", "立项"]],
        ["survey", "现场勘查记录", ["勘查", "勘察", "现场调查"]],
        ["requirement", "需求 / 边界条件确认", ["需求确认", "边界条件", "需求规格"]],
      ]},
      { name: "设计阶段", items: [
        ["scheme", "总体 / 施工方案", ["施工方案", "设计方案", "总体设计"]],
        ["drawing", "施工图纸", ["施工图", "图纸", "设计图"]],
        ["bom", "材料清单 / BOM", ["bom", "材料清单", "物料清单"]],
        ["review", "图纸会审 / 设计评审", ["会审", "评审", "会签"]],
      ]},
      { name: "计划管理", items: [
        ["plan", "项目计划 / 甘特图", ["项目计划", "进度计划", "甘特"]],
        ["milestone", "里程碑节点表", ["里程碑", "节点计划"]],
        ["weekly", "周报 / 月报", ["周报", "月报", "进度报告"]],
      ]},
      { name: "采购施工", items: [
        ["purchase", "采购申请 / 合同", ["采购", "订购"]],
        ["incoming", "到货 / 入库验收", ["到货", "入库", "收货"]],
        ["construction", "施工 / 安装记录", ["施工记录", "安装记录", "施工日志"]],
        ["change", "设计 / 工程变更单", ["变更", "洽商"]],
      ]},
      { name: "质量安全", items: [
        ["qualityplan", "质量计划 / 保证大纲", ["质量计划", "质量保证"]],
        ["inspection", "检验 / 质检记录", ["检验", "质检", "质量记录"]],
        ["safety", "安全检查 / 交底记录", ["安全", "交底"]],
        ["issues", "问题清单 / 整改闭环", ["问题清单", "整改", "缺陷"]],
      ]},
      { name: "交付验收", items: [
        ["acceptance", "竣工 / 验收报告", ["验收", "竣工"]],
        ["delivery", "交付 / 发货清单", ["交付清单", "发货清单", "出库单"]],
        ["manual", "操作 / 维护手册", ["说明书", "操作手册", "运维手册"]],
        ["training", "培训记录 / 材料", ["培训"]],
      ]},
    ],
  },
  {
    id: "coop", name: "合作项目", short: "合作", cls: "coop",
    desc: "协议签署 → 计划启动 → 过程协同 → 成果验收 → 结题归档",
    stages: ["协议签署", "计划启动", "过程协同", "成果验收", "结题归档"],
    cats: [
      { name: "协议与立项", items: [
        ["agreement", "合作协议 / 合同", ["合作协议", "协议", "合同"]],
        ["nda", "保密协议", ["保密", "nda"]],
        ["division", "任务分工书", ["分工", "职责"]],
        ["approval", "立项 / 审批文件", ["立项", "审批"]],
      ]},
      { name: "计划启动", items: [
        ["jointplan", "联合实施计划", ["实施计划", "联合计划", "项目计划"]],
        ["milestone", "里程碑 / 交付节点", ["里程碑", "节点"]],
        ["kickoff", "启动会纪要", ["启动会", " kickoff"]],
      ]},
      { name: "过程协同", items: [
        ["minutes", "会议纪要", ["会议纪要", "纪要"]],
        ["letter", "往来函件 / 邮件确认", ["函件", "往来", "确认函"]],
        ["deliverable", "阶段交付物", ["阶段交付", "交付物", "中期"]],
        ["budget", "经费 / 结算记录", ["经费", "结算", "付款"]],
      ]},
      { name: "成果验收", items: [
        ["jointtest", "联合测试 / 评估报告", ["联合测试", "评估", "测试报告"]],
        ["acceptance", "验收报告", ["验收"]],
        ["ownership", "成果归属 / 知识产权确认", ["成果归属", "知识产权", "权属"]],
      ]},
      { name: "结题归档", items: [
        ["closure", "结题报告", ["结题", "总结报告"]],
        ["archive", "归档清单", ["归档", "档案清单"]],
        ["publicity", "宣传 / 成果材料", ["宣传", "成果材料", "新闻"]],
      ]},
    ],
  },
  {
    id: "other", name: "其他项目", short: "其他", cls: "other",
    desc: "通用清单：立项 → 设计 → 计划 → 测试 → 质量 → 交付 → 收尾",
    stages: ["立项准备", "设计开发", "计划推进", "测试验证", "交付验收", "项目收尾"],
    cats: [
      { name: "立项与合同", items: [
        ["charter", "项目立项书", ["立项", "任务书"]],
        ["contract", "合同 / 技术协议", ["合同", "技术协议"]],
        ["requirement", "需求规格 / 确认单", ["需求规格", "需求确认"]],
      ]},
      { name: "设计开发", items: [
        ["design", "总体设计方案", ["设计方案", "总体设计"]],
        ["drawing", "图纸 / BOM 清单", ["图纸", "bom", "物料清单"]],
        ["review", "设计评审记录", ["评审", "会签"]],
        ["risk", "风险评估 / 风险清单", ["风险"]],
      ]},
      { name: "计划进度", items: [
        ["plan", "项目计划 / 甘特图", ["项目计划", "进度计划", "甘特"]],
        ["milestone", "里程碑节点表", ["里程碑", "节点计划"]],
        ["weekly", "周报 / 月报", ["周报", "月报"]],
      ]},
      { name: "测试验证", items: [
        ["testplan", "测试计划 / 大纲", ["测试计划", "测试大纲"]],
        ["testreport", "测试报告", ["测试报告", "试验报告"]],
        ["issues", "问题清单 / 缺陷跟踪", ["问题清单", "缺陷"]],
      ]},
      { name: "质量与交付", items: [
        ["inspection", "检验 / 质量记录", ["检验", "质检", "质量记录"]],
        ["acceptance", "验收报告", ["验收"]],
        ["manual", "说明书 / 操作手册", ["说明书", "操作手册"]],
      ]},
      { name: "项目收尾", items: [
        ["summary", "项目总结报告", ["总结报告", "项目总结"]],
        ["archive", "归档清单", ["归档", "档案清单"]],
      ]},
    ],
  },
];

// 兼容旧引用（其他模块若 import 了 PROJECT_CHECKLIST）
export const PROJECT_CHECKLIST = PROJECT_TYPES[3].cats.flatMap((c) =>
  c.items.map(([id, title, keys]) => ({ id, cat: c.name, title, keys })));

export function typeOf(id) {
  return PROJECT_TYPES.find((t) => t.id === id) || PROJECT_TYPES[3];
}

// ---------------------------------------------------------------------------
// 多项目状态：state.project = { items: [...], activeId: "..." }
// 每个项目：{ id, name, type, dir, checked:{}, progress:null|number, stage:"auto"|阶段名, note, createdAt }
// 旧存档 { checked:{}, dirOverride:"" } 自动迁移成一个项目，不丢数据。
// ---------------------------------------------------------------------------
function uid() {
  return "pj_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

export function ensureProjects() {
  if (!state.project || typeof state.project !== "object" || Array.isArray(state.project)) {
    state.project = { items: [], activeId: "" };
  }
  const p = state.project;
  if (!Array.isArray(p.items)) {
    const legacy = {
      id: uid(), name: "我的项目", type: "rd",
      dir: String(p.dirOverride || state.settings?.paths?.project || ""),
      checked: (p.checked && typeof p.checked === "object") ? { ...p.checked } : {},
      progress: null, stage: "auto", note: "", createdAt: Date.now(),
    };
    p.items = Object.keys(legacy.checked).length || legacy.dir ? [legacy] : [];
    p.activeId = p.items[0]?.id || "";
    delete p.checked; delete p.dirOverride;
    saveState();
  }
  p.items = p.items.filter((x) => x && typeof x === "object" && x.id);
  for (const it of p.items) {
    if (typeof it.name !== "string") it.name = "未命名项目";
    it.type = typeOf(it.type).id;
    if (typeof it.dir !== "string") it.dir = "";
    if (!it.checked || typeof it.checked !== "object" || Array.isArray(it.checked)) it.checked = {};
    if (it.progress !== null && (!Number.isFinite(Number(it.progress)) || Number(it.progress) < 0 || Number(it.progress) > 100)) it.progress = null;
    if (typeof it.stage !== "string") it.stage = "auto";
    if (typeof it.note !== "string") it.note = "";
  }
  if (!p.items.some((x) => x.id === p.activeId)) p.activeId = p.items[0]?.id || "";
  return p;
}

export function getProjects() { return ensureProjects().items; }
export function activeProject() {
  const p = ensureProjects();
  return p.items.find((x) => x.id === p.activeId) || null;
}

export function setActiveProject(id) {
  const p = ensureProjects();
  if (!p.items.some((x) => x.id === id)) return false;
  p.activeId = id;
  saveState();
  return true;
}

export function addProject({ name, type, dir } = {}) {
  const p = ensureProjects();
  const item = {
    id: uid(),
    name: String(name || "").trim() || `新项目 ${p.items.length + 1}`,
    type: typeOf(type).id,
    dir: String(dir || "").trim(),
    checked: {}, progress: null, stage: "auto", note: "", createdAt: Date.now(),
  };
  p.items.push(item);
  p.activeId = item.id;
  saveState();
  return item;
}

export function updateProject(id, patch) {
  const p = ensureProjects();
  const it = p.items.find((x) => x.id === id);
  if (!it) return null;
  const allowed = ["name", "type", "dir", "progress", "stage", "note"];
  for (const k of allowed) if (Object.prototype.hasOwnProperty.call(patch, k)) it[k] = patch[k];
  it.type = typeOf(it.type).id;
  if (it.progress !== null && (!Number.isFinite(Number(it.progress)) || Number(it.progress) < 0 || Number(it.progress) > 100)) it.progress = null;
  saveState();
  return it;
}

export function removeProject(id) {
  const p = ensureProjects();
  const i = p.items.findIndex((x) => x.id === id);
  if (i < 0) return false;
  p.items.splice(i, 1);
  if (p.activeId === id) p.activeId = p.items[Math.max(0, i - 1)]?.id || "";
  saveState();
  return true;
}

// ---------------------------------------------------------------------------
// 扫描与比对
// ---------------------------------------------------------------------------
const CACHE_TTL = 30 * 1000;
const scanCache = new Map(); // dir -> { at, files, error }

function norm(s) {
  return String(s || "").toLowerCase().replace(/[\s_－—-]/g, "");
}

export async function scanDir(dir, force) {
  const d = String(dir || "").trim();
  if (!d) return { root: "", files: [], error: "未设置项目目录" };
  const hit = scanCache.get(d);
  if (!force && hit && Date.now() - hit.at < CACHE_TTL) return { root: d, files: hit.files, error: hit.error };
  let next;
  try {
    const r = await invoke("project_scan", { dir: d });
    next = { files: Array.isArray(r?.files) ? r.files : [], error: "" };
  } catch (e) {
    next = { files: [], error: String(e?.message || e) };
  }
  const val = { at: Date.now(), ...next };
  scanCache.set(d, val);
  return { root: d, files: val.files, error: val.error };
}

// 一个项目的完整比对结果
export async function evaluateProject(it, force) {
  const res = await scanDir(it.dir, force);
  const type = typeOf(it.type);
  const rows = [];
  for (const cat of type.cats) {
    for (const [id, title, keys] of cat.items) {
      const hit = (res.files || []).find((f) => keys.some((k) => norm(f.name).includes(norm(k))));
      const manual = !!it.checked?.[id];
      rows.push({ id, cat: cat.name, title, keys, hit, manual, done: !!(hit || manual) });
    }
  }
  const done = rows.filter((r) => r.done).length;
  const pct = rows.length ? Math.round((done / rows.length) * 100) : 0;
  const stages = type.stages;
  let si = Math.min(stages.length - 2, Math.max(0, Math.round((pct / 100) * (stages.length - 1))));
  if (pct >= 100) si = stages.length - 1;
  const autoStage = stages[si];
  const stage = it.stage && it.stage !== "auto" && stages.includes(it.stage) ? it.stage : autoStage;
  const progress = it.progress === null || it.progress === undefined ? pct : Number(it.progress);
  return {
    ...res, project: it, type, rows, done, total: rows.length, pct,
    progress, stage, stageIndex: stages.indexOf(stage), stages,
    cats: type.cats.map((c) => {
      const list = rows.filter((r) => r.cat === c.name);
      return { name: c.name, done: list.filter((r) => r.done).length, total: list.length };
    }),
    missed: rows.filter((r) => !r.done),
  };
}

async function evaluateAll(force) {
  const items = getProjects();
  return Promise.all(items.map((it) => evaluateProject(it, force)));
}

function bar(pct, cls) {
  return `<div class="pj2-bar ${cls || ""}"><i style="width:${Math.max(0, Math.min(100, pct))}%"></i></div>`;
}

function typeBadge(type) {
  return `<span class="pj2-type pj2-type--${type.cls}">${esc(type.short)}</span>`;
}

// ---------------------------------------------------------------------------
// 工作台三张卡：全部是多项目视图，内容撑满卡片、不留大片空白
// ---------------------------------------------------------------------------
let cardClickBound = false;
function bindCardClicks() {
  if (cardClickBound) return;
  cardClickBound = true;
  // capture 阶段：先切到被点的项目，再让工作台的冒泡监听打开模块页
  document.addEventListener("click", (e) => {
    const row = e.target.closest?.("[data-pj-card-open]");
    if (row) setActiveProject(row.dataset.pjCardOpen);
  }, true);
}

export function renderProjectCards() {
  bindCardClicks();
  evaluateAll(false).then((list) => {
    renderProjectListCard(document.querySelector('#widget-grid [data-card="project"]'), list);
    renderProjectDocsCard(document.querySelector('#widget-grid [data-card="projectDocs"]'), list);
    renderProjectProgressCard(document.querySelector('#widget-grid [data-card="projectProgress"]'), list);
  }).catch(() => {
    for (const id of ["project", "projectDocs", "projectProgress"]) {
      const el = document.querySelector(`#widget-grid [data-card="${id}"]`);
      const body = el?.querySelector("[data-body]");
      if (body) body.innerHTML = `<div class="pj2-hint">项目数据读取失败，点卡片打开项目管理重试</div>`;
    }
  });
}

// 卡 1：多项目清单（每行 = 一个项目）
function renderProjectListCard(el, list) {
  if (!el) return;
  const body = el.querySelector("[data-body]");
  const extra = el.querySelector("[data-extra]");
  if (!body) return;
  if (extra) extra.textContent = list.length ? `${list.length} 个项目` : "暂无项目";
  if (!list.length) {
    body.innerHTML = `<div class="pj2-empty"><span class="pj2-empty__ico">▤</span><b>还没有项目</b><span>点卡片新增：研发 / 工程 / 合作项目各自带专属清单</span></div>`;
    return;
  }
  const rows = list.slice(0, 4).map((r) => `
    <div class="pj2-prow${r.project.id === activeProject()?.id ? " is-active" : ""}" data-pj-card-open="${esc(r.project.id)}">
      ${typeBadge(r.type)}
      <span class="pj2-prow__name" title="${esc(r.project.name)}">${esc(r.project.name)}</span>
      <span class="pj2-prow__stage">${esc(r.stage)}</span>
      <span class="pj2-prow__pct">${r.progress}%</span>
      ${bar(r.progress)}
    </div>`).join("");
  const more = list.length > 4 ? `<div class="pj2-more">还有 ${list.length - 4} 个项目 · 点卡片查看全部</div>` : "";
  const avg = Math.round(list.reduce((s, r) => s + r.progress, 0) / list.length);
  body.innerHTML = `${rows}${more}
    <div class="pj2-card-foot"><span>平均进度 <b>${avg}%</b></span><span>待补资料 <b>${list.reduce((s, r) => s + r.missed.length, 0)}</b> 项</span></div>`;
}

// 卡 2：当前项目的分类资料比对（分类格子）
function renderProjectDocsCard(el, list) {
  if (!el) return;
  const body = el.querySelector("[data-body]");
  const extra = el.querySelector("[data-extra]");
  if (!body) return;
  const cur = list.find((r) => r.project.id === activeProject()?.id) || list[0];
  if (!cur) {
    if (extra) extra.textContent = "无项目";
    body.innerHTML = `<div class="pj2-empty"><span class="pj2-empty__ico">▦</span><b>没有可比对的项目</b><span>新增项目后按类型自动列出资料分类</span></div>`;
    return;
  }
  if (extra) extra.textContent = `${cur.type.short} · ${cur.done}/${cur.total}`;
  const cells = cur.cats.map((c) => {
    const pct = Math.round((c.done / c.total) * 100);
    return `<div class="pj2-cat">
      <span class="pj2-cat__name">${esc(c.name)}</span>
      <span class="pj2-cat__num ${c.done === c.total ? "is-full" : ""}">${c.done}/${c.total}</span>
      ${bar(pct, "pj2-bar--thin")}
    </div>`;
  }).join("");
  body.innerHTML = `<div class="pj2-cats">${cells}</div>`;
}

// 卡 3：当前项目阶段流程 + 全部项目进度条
function renderProjectProgressCard(el, list) {
  if (!el) return;
  const body = el.querySelector("[data-body]");
  const extra = el.querySelector("[data-extra]");
  if (!body) return;
  const cur = list.find((r) => r.project.id === activeProject()?.id) || list[0];
  if (!cur) {
    if (extra) extra.textContent = "无项目";
    body.innerHTML = `<div class="pj2-empty"><span class="pj2-empty__ico">◷</span><b>暂无进度</b><span>每个项目有独立阶段与进度</span></div>`;
    return;
  }
  if (extra) extra.textContent = cur.type.name;
  const steps = cur.stages.map((s, i) => `<span class="pj2-step ${i < cur.stageIndex ? "is-done" : i === cur.stageIndex ? "is-now" : ""}">${esc(s)}</span>`).join('<i class="pj2-arrow">›</i>');
  const others = list.filter((r) => r.project.id !== cur.project.id).slice(0, 2).map((r) => `
    <div class="pj2-mini"><span>${typeBadge(r.type)}${esc(r.project.name)}</span><b>${r.progress}%</b>${bar(r.progress, "pj2-bar--thin")}</div>`).join("");
  body.innerHTML = `
    <div class="pj2-headline"><b>${cur.progress}<small>%</small></b><span>${esc(cur.stage)}<em>${cur.done}/${cur.total} 项资料</em></span></div>
    <div class="pj2-steps">${steps}</div>
    ${others ? `<div class="pj2-minis">${others}</div>` : `<div class="pj2-minis pj2-minis--single">${bar(cur.pct)}<span>${cur.missed.length ? `待补 ${cur.missed.length} 项：${esc(cur.missed[0].title)}` : "资料已齐套"}</span></div>`}`;
}

// ---------------------------------------------------------------------------
// 模块页：多项目管理
// ---------------------------------------------------------------------------
export function renderProject(view) {
  view.header.style.display = "none";
  const root = view.body;
  ensureProjects();

  root.innerHTML = `<div class="pj2-wrap">
    <div class="pj2-toolbar">
      <div class="pj2-toolbar-title"><b>项目管理</b><span>多项目 · 按类型区分清单与阶段 · 扫描目录自动比对</span></div>
      <div class="pj2-toolbar-actions">
        <button class="btn-primary" data-pj2-add>＋ 新增项目</button>
        <button class="btn-ghost" data-pj2-refresh>重新扫描</button>
      </div>
    </div>
    <div class="pj2-tabs" data-pj2-tabs></div>
    <div class="pj2-addform" data-pj2-addform hidden>
      <label>项目名称<input type="text" data-pj2-new-name placeholder="例如 CIGS 组件研发" /></label>
      <label>项目类型<select data-pj2-new-type>${PROJECT_TYPES.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select></label>
      <label class="pj2-addform__dir">项目目录<input type="text" data-pj2-new-dir placeholder="可稍后再填，例如 F:\\projects\\demo" spellcheck="false" /></label>
      <button class="btn-primary" data-pj2-new-ok>添加</button>
      <button class="btn-ghost" data-pj2-new-cancel>取消</button>
    </div>
    <div class="pj2-editor" data-pj2-editor></div>
  </div>`;

  const $ = (s) => root.querySelector(s);

  function paintTabs() {
    const items = getProjects();
    $("[data-pj2-tabs]").innerHTML = items.length ? items.map((it) => {
      const t = typeOf(it.type);
      return `<div class="pj2-tab ${it.id === ensureProjects().activeId ? "is-active" : ""}" data-pj2-tab="${esc(it.id)}">
        <span class="pj2-tab__dot pj2-type--${t.cls}"></span>
        <span class="pj2-tab__name">${esc(it.name)}</span>
        <span class="pj2-tab__type">${esc(t.short)}</span>
        <span class="pj2-tab__del" data-pj2-del="${esc(it.id)}" title="删除项目">×</span>
      </div>`;
    }).join("") + `<div class="pj2-tab pj2-tab--hint">共 ${items.length} 个项目 · 点击切换</div>`
      : `<div class="pj2-tabs-empty">还没有项目，点右上角「新增项目」开始。研发 / 工程 / 合作项目各有专属资料清单。</div>`;
  }

  async function paintEditor(force) {
    const host = $("[data-pj2-editor]");
    const it = activeProject();
    if (!it) {
      host.innerHTML = `<div class="pj2-no-project"><b>空空如也</b><span>新增一个项目，按类型自动带出资料清单与阶段</span></div>`;
      return;
    }
    const t = typeOf(it.type);
    const r = await evaluateProject(it, force);
    const opts = t.stages.map((s) => `<option value="${esc(s)}" ${r.stage === s ? "selected" : ""}>${esc(s)}</option>`).join("");
    host.innerHTML = `
      <div class="pj2-basic">
        <label>项目名称<input type="text" data-pj2-name value="${esc(it.name)}" /></label>
        <label>项目类型<select data-pj2-type>${PROJECT_TYPES.map((x) => `<option value="${x.id}" ${x.id === it.type ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
        <label class="pj2-basic__dir">项目目录<input type="text" data-pj2-dir value="${esc(it.dir)}" placeholder="项目资料所在文件夹" spellcheck="false" /></label>
        <button class="btn-primary" data-pj2-save>保存</button>
        <button class="btn-ghost" data-pj2-open>打开目录</button>
      </div>
      <div class="pj2-type-note">${typeBadge(t)} ${esc(t.desc)}</div>
      <div class="pj2-status ${r.error ? "is-err" : ""}">${r.error ? `扫描失败：${esc(r.error)}` : it.dir ? `扫描到 ${r.files.length} 个文件 · 按文件名自动比对，可手动勾选补充` : "未设置目录：可手动勾选清单项确认进度"}</div>
      <div class="pj2-summary">
        <div><span>资料齐套</span><b>${r.pct}%</b>${bar(r.pct)}</div>
        <div><span>已提供</span><b>${r.done} / ${r.total}</b><small>项</small></div>
        <div><span>当前阶段</span><b>${esc(r.stage)}</b></div>
        <div><span>项目进度</span><b>${r.progress}%</b><small>可手动覆盖</small></div>
      </div>
      <div class="pj2-controls">
        <label>阶段（手动覆盖）<select data-pj2-stage><option value="auto" ${it.stage === "auto" ? "selected" : ""}>自动（按齐套率）</option>${opts}</select></label>
        <label>进度（手动覆盖）<input type="number" min="0" max="100" data-pj2-progress value="${it.progress === null ? "" : it.progress}" placeholder="留空=自动" /></label>
      </div>
      <div class="pj2-columns">
        <section class="pj2-panel"><h3>${esc(t.name)}资料清单 <em>${r.done}/${r.total}</em></h3><div class="pj2-list">
          ${r.cats.map((c) => {
            const rows = r.rows.filter((x) => x.cat === c.name);
            return `<div class="pj2-group"><h4>${esc(c.name)} <em>${c.done}/${c.total}</em></h4>
              ${rows.map((x) => `<div class="pj2-row ${x.done ? "is-done" : ""}">
                <label><input type="checkbox" data-pj2-check="${esc(x.id)}" ${x.done ? "checked" : ""}/><span>${esc(x.title)}</span></label>
                <span class="pj2-row-src">${x.manual ? "手动确认" : x.hit ? esc(x.hit.name) : "未提供"}</span>
              </div>`).join("")}</div>`;
          }).join("")}
        </div></section>
        <aside class="pj2-panel pj2-side">
          <h3>阶段流程</h3>
          <div class="pj2-steps pj2-steps--page">${r.stages.map((s, i) => `<span class="pj2-step ${i < r.stageIndex ? "is-done" : i === r.stageIndex ? "is-now" : ""}">${esc(s)}</span>`).join('<i class="pj2-arrow">›</i>')}</div>
          <h3>待补资料 <em>${r.missed.length}</em></h3>
          <ul class="pj2-miss">${r.missed.length ? r.missed.slice(0, 14).map((x) => `<li>${esc(x.title)}</li>`).join("") : "<li>清单已齐套</li>"}</ul>
          <h3>扫描到的文件 <em>${r.files.length}</em></h3>
          <div class="pj2-files">${r.files.length ? r.files.slice(0, 50).map((f) => `<div title="${esc(f.path)}">${esc(f.name)}</div>`).join("") : `<div class="pj2-hint">${esc(r.error || "暂无文件")}</div>`}</div>
        </aside>
      </div>`;

    // 清单勾选（手动确认，只记用户勾的，自动命中不落盘）
    host.querySelectorAll("[data-pj2-check]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const p = ensureProjects();
        const cur = p.items.find((x) => x.id === p.activeId);
        if (!cur) return;
        cur.checked[cb.dataset.pj2Check] = cb.checked;
        saveState();
        paintEditor(false).then(renderProjectCards);
      });
    });
    const bind = (sel, ev, fn) => { const n = host.querySelector(sel); if (n) n.addEventListener(ev, fn); };
    bind("[data-pj2-save]", "click", async () => {
      updateProject(it.id, {
        name: host.querySelector("[data-pj2-name]").value.trim(),
        type: host.querySelector("[data-pj2-type]").value,
        dir: host.querySelector("[data-pj2-dir]").value.trim(),
      });
      toast("项目已保存");
      paintTabs(); await paintEditor(true); renderProjectCards();
    });
    bind("[data-pj2-open]", "click", () => {
      const d = host.querySelector("[data-pj2-dir]").value.trim();
      if (!d) return toast("请先填写项目目录");
      invoke("open_path", { target: d }).catch(() => toast("浏览器版无法打开系统目录"));
    });
    bind("[data-pj2-stage]", "change", (e) => {
      updateProject(it.id, { stage: e.target.value });
      paintEditor(false).then(renderProjectCards);
    });
    bind("[data-pj2-progress]", "change", (e) => {
      const v = e.target.value === "" ? null : Number(e.target.value);
      updateProject(it.id, { progress: v });
      paintEditor(false).then(renderProjectCards);
    });
  }

  // 事件委托：tabs / 新增表单 / 工具栏，只绑定一次
  root.addEventListener("click", async (e) => {
    const del = e.target.closest("[data-pj2-del]");
    if (del) {
      e.stopPropagation();
      const id = del.dataset.pj2Del;
      const it = getProjects().find((x) => x.id === id);
      if (it && removeProject(id)) {
        toast(`已删除「${it.name}」`);
        paintTabs(); paintEditor(false).then(renderProjectCards);
      }
      return;
    }
    const tab = e.target.closest("[data-pj2-tab]");
    if (tab) {
      setActiveProject(tab.dataset.pj2Tab);
      paintTabs(); paintEditor(false).then(renderProjectCards);
      return;
    }
    if (e.target.closest("[data-pj2-add]")) {
      const f = $("[data-pj2-addform]");
      f.hidden = !f.hidden;
      if (!f.hidden) $("[data-pj2-new-name]").focus();
      return;
    }
    if (e.target.closest("[data-pj2-new-cancel]")) { $("[data-pj2-addform]").hidden = true; return; }
    if (e.target.closest("[data-pj2-new-ok]")) {
      const name = $("[data-pj2-new-name]").value.trim();
      const type = $("[data-pj2-new-type]").value;
      const dir = $("[data-pj2-new-dir]").value.trim();
      const it = addProject({ name, type, dir });
      $("[data-pj2-addform]").hidden = true;
      $("[data-pj2-new-name]").value = ""; $("[data-pj2-new-dir]").value = "";
      toast(`已新增「${it.name}」`);
      paintTabs(); paintEditor(false).then(renderProjectCards);
      return;
    }
    if (e.target.closest("[data-pj2-refresh]")) {
      await paintEditor(true); renderProjectCards(); toast("已重新扫描");
    }
  });
  root.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.closest("[data-pj2-addform]")) {
      e.preventDefault();
      $("[data-pj2-new-ok]").click();
    }
  });

  paintTabs();
  paintEditor(false).then(renderProjectCards);
}
