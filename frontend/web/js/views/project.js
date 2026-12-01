// 项目管理 v2（2026-11-29 重写）
// 目标：多项目管理。研发 / 工程 / 合作项目各有自己的资料清单和阶段定义，
//      每个项目独立目录、独立比对结果、独立进度；工作台三张卡是「多项目概览」而不是单项目填空。
// 实现：只读文件名，不读内容；不联网；目录不存在给明确提示，不留空白卡片。
import { state, saveState } from "../state.js";
import { invoke } from "../bus.js";
import { toast } from "../toast.js";
import { esc } from "../utils.js";
import { Tasks } from "../tasks.js";
// AI 齐套分析：与知识库问答共用同一套模型配置（state.fund.ai），不新增第二份 Key。
import { aiConfig, isConfigured as aiConfigured, preflight as aiPreflight, health as aiHealth, isFresh as aiFresh, check as aiCheck } from "../ai-health.js";
import { resolveEndpoint } from "../ai-endpoint.js";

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
      { name: "立项论证", items: [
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
      { name: "合同立项", items: [
        ["contract", "合同 / 技术协议", ["合同", "技术协议"]],
        ["taskbook", "项目任务书 / 立项", ["任务书", "立项"]],
        ["survey", "现场勘查记录", ["勘查", "勘察", "现场调查"]],
        ["requirement", "需求 / 边界条件确认", ["需求确认", "边界条件", "需求规格"]],
      ]},
      { name: "设计", items: [
        ["scheme", "总体 / 施工方案", ["施工方案", "设计方案", "总体设计"]],
        ["drawing", "施工图纸", ["施工图", "图纸", "设计图"]],
        ["bom", "材料清单 / BOM", ["bom", "材料清单", "物料清单"]],
        ["review", "图纸会审 / 设计评审", ["会审", "评审", "会签"]],
      ]},
      { name: "计划", items: [
        ["plan", "项目计划 / 甘特图", ["项目计划", "进度计划", "甘特"]],
        ["milestone", "里程碑节点表", ["里程碑", "节点计划"]],
        ["paymentNode", "付款 / 回款节点表", ["付款节点", "回款", "付款计划", "收款计划"]],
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
    // 合同项目（2026-12-01 新增）：用户要求「合同的几个节点期限」先列标准。
    // 阶段按合同履约顺序：签订 → 预付款 → 交付/实施 → 验收 → 尾款质保。
    id: "contract", name: "合同项目", short: "合同", cls: "contract",
    desc: "合同签订 → 预付款 → 交付/实施 → 验收 → 尾款与质保",
    stages: ["合同签订", "预付款", "交付/实施", "验收", "尾款与质保"],
    cats: [
      { name: "合同签订", items: [
        ["contract", "合同正本 / 补充协议", ["合同", "协议", "补充协议"]],
        ["techagreement", "技术协议 / 技术附件", ["技术协议", "技术附件", "技术要求"]],
        ["commercial", "商务条款 / 报价确认", ["商务条款", "报价", "价格确认"]],
        ["invoiceinfo", "开票信息 / 纳税人资料", ["开票", "纳税人", "发票信息"]],
      ]},
      { name: "预付款", items: [
        ["prepay", "预付款申请 / 付款通知", ["预付款", "付款申请", "付款通知"]],
        ["prepayproof", "预付款凭证 / 银行回单", ["付款凭证", "银行回单", "水单"]],
        ["guarantee", "履约保函 / 保证金凭证", ["保函", "保证金", "履约"]],
      ]},
      { name: "交付/实施", items: [
        ["delivery", "交付清单 / 发货单", ["交付清单", "发货单", "出库单", "送货单"]],
        ["logistics", "物流 / 签收记录", ["物流", "签收", "运单"]],
        ["install", "安装 / 调试记录", ["安装记录", "调试记录", "实施记录"]],
        ["stageaccept", "阶段验收单 / 进度确认", ["阶段验收", "进度确认", "中间验收"]],
      ]},
      { name: "验收", items: [
        ["acceptance", "最终验收报告", ["验收报告", "竣工验收", "最终验收"]],
        ["testreport", "检测 / 测试报告", ["检测报告", "测试报告", "试验报告"]],
        ["rectify", "整改 / 问题闭环记录", ["整改", "问题闭环", "缺陷"]],
      ]},
      { name: "尾款与质保", items: [
        ["finalpay", "尾款申请 / 结算单", ["尾款", "结算", "决算"]],
        ["warranty", "质保书 / 质量保证承诺", ["质保", "质量保证", "保修"]],
        ["service", "售后服务 / 运维承诺", ["售后", "运维", "服务承诺"]],
      ]},
    ],
  },
  {
    id: "coop", name: "合作项目", short: "合作", cls: "coop",
    desc: "协议签署 → 计划启动 → 过程协同 → 成果验收 → 结题归档",
    stages: ["协议签署", "计划启动", "过程协同", "成果验收", "结题归档"],
    cats: [
      { name: "协议签署", items: [
        ["agreement", "合作协议 / 合同", ["合作协议", "协议", "合同"]],
        ["nda", "保密协议", ["保密", "nda"]],
        ["division", "任务分工书", ["分工", "职责"]],
        ["approval", "立项 / 审批文件", ["立项", "审批"]],
      ]},
      { name: "计划启动", items: [
        ["jointplan", "联合实施计划", ["实施计划", "联合计划", "项目计划"]],
        ["milestone", "里程碑 / 交付节点", ["里程碑", "节点"]],
        ["deadline", "关键节点期限表", ["节点期限", "时间节点", "deadline"]],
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
      { name: "立项准备", items: [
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
      { name: "计划推进", items: [
        ["plan", "项目计划 / 甘特图", ["项目计划", "进度计划", "甘特"]],
        ["milestone", "里程碑节点表", ["里程碑", "节点计划"]],
        ["weekly", "周报 / 月报", ["周报", "月报"]],
      ]},
      { name: "测试验证", items: [
        ["testplan", "测试计划 / 大纲", ["测试计划", "测试大纲"]],
        ["testreport", "测试报告", ["测试报告", "试验报告"]],
        ["issues", "问题清单 / 缺陷跟踪", ["问题清单", "缺陷"]],
      ]},
      { name: "交付验收", items: [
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
// ⛔ 必须按 id 找 other，不能写 PROJECT_TYPES[3]：2026-12-01 新增「合同项目」后，
//    other 已从索引 3 移到 4，写死索引会把默认类型错成合同项目。
const DEFAULT_TYPE = () => PROJECT_TYPES.find((t) => t.id === "other") || PROJECT_TYPES[PROJECT_TYPES.length - 1];
export const PROJECT_CHECKLIST = DEFAULT_TYPE().cats.flatMap((c) =>
  c.items.map(([id, title, keys]) => ({ id, cat: c.name, title, keys })));

export function typeOf(id) {
  return PROJECT_TYPES.find((t) => t.id === id) || DEFAULT_TYPE();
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
    // AI 分析结果（2026-12-01 新增）：
    //   checklist = null 表示「用项目类型的标准清单」，只有 AI 生成或用户手动改过才落数组
    //   stages    = null 表示用类型默认阶段
    //   result    = 上一次 AI 比对结果 { at, items:[{title,status,files,note}], summary }
    if (!it.ai || typeof it.ai !== "object" || Array.isArray(it.ai)) it.ai = { checklist: null, stages: null, result: null };
    if (!Array.isArray(it.ai.checklist) || !it.ai.checklist.length) it.ai.checklist = null;
    if (!Array.isArray(it.ai.stages) || !it.ai.stages.length) it.ai.stages = null;
    if (!it.ai.result || typeof it.ai.result !== "object" || Array.isArray(it.ai.result)) it.ai.result = null;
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
// ⚠ 有 AI 结果时**以 AI 为准**：否则页面会出现「摘要 11%（关键词匹配）」和
//   「AI 面板 15/18」两套打架的数字（用户 2026-12-01 截图指出）。
export async function evaluateProject(it, force) {
  const res = await scanDir(it.dir, force);
  const type = typeOf(it.type);
  const stages = type.stages;
  const aiItems = it.ai && it.ai.result && Array.isArray(it.ai.result.items) ? it.ai.result.items : null;
  const aiMode = !!(aiItems && aiItems.length);

  let rows = [];
  let cats = [];
  if (aiMode) {
    rows = aiItems.map((x) => ({
      id: x.id,
      cat: x.stage || "其他",
      title: x.title,
      keys: [],
      hit: (x.files && x.files.length) ? { name: x.files[0] } : null,
      manual: x.status === "manual",
      done: x.status === "found" || x.status === "manual",
      status: x.status,
    }));
    const order = [];
    const map = new Map();
    for (const r of rows) {
      if (!map.has(r.cat)) { map.set(r.cat, []); order.push(r.cat); }
      map.get(r.cat).push(r);
    }
    cats = order.map((name) => {
      const list = map.get(name);
      return { name, done: list.filter((r) => r.done).length, total: list.length };
    });
  } else {
    for (const cat of type.cats) {
      for (const [id, title, keys] of cat.items) {
        const hit = (res.files || []).find((f) => keys.some((k) => norm(f.name).includes(norm(k))));
        const manual = !!it.checked?.[id];
        rows.push({ id, cat: cat.name, title, keys, hit, manual, done: !!(hit || manual), status: (hit || manual) ? "found" : "missing" });
      }
    }
    cats = type.cats.map((c) => {
      const list = rows.filter((r) => r.cat === c.name);
      return { name: c.name, done: list.filter((r) => r.done).length, total: list.length };
    });
  }

  const done = rows.filter((r) => r.done).length;
  const pct = rows.length ? Math.round((done / rows.length) * 100) : 0;

  // 自动阶段：AI 模式按「第一个没齐的阶段」，避免语义匹配把阶段直接推到收尾
  let autoStage;
  if (aiMode) {
    const idx = cats.findIndex((c) => c.done < c.total);
    const name = idx >= 0 ? cats[idx].name : "";
    autoStage = stages.includes(name) ? name : stages[Math.min(Math.max(idx, 0), stages.length - 1)];
  } else {
    let si = Math.min(stages.length - 2, Math.max(0, Math.round((pct / 100) * (stages.length - 1))));
    if (pct >= 100) si = stages.length - 1;
    autoStage = stages[si];
  }
  const stage = it.stage && it.stage !== "auto" && stages.includes(it.stage) ? it.stage : autoStage;
  const progress = it.progress === null || it.progress === undefined ? pct : Number(it.progress);
  return {
    ...res, project: it, type, rows, done, total: rows.length, pct, aiMode,
    progress, stage, stageIndex: stages.indexOf(stage), stages, cats,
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
// ---------------------------------------------------------------------------
// AI 齐套分析（2026-12-01）
// 与知识库问答共用 state.fund.ai 的模型配置；只把「文档类文件名」发给模型，
// 不读文件内容、不上传目录。AI 返回 JSON 清单 + 语义匹配结果，落进 it.ai。
// ---------------------------------------------------------------------------
const AI_DOC_RE = /\.(docx?|pdf|xlsx?|pptx?|txt|md|csv|rtf|odt|dwg|dxf|zip|rar|7z)$/i;
const AI_MAX_FILES = 260;
let aiPanelOpen = null;   // null=默认展开（首次进入即显示双栏工作台）；true/false=用户手动收起/展开过
let aiBusy = false;
let aiAutoScrolled = "";   // 每个项目只自动滚一次，避免配对刷新时页面乱跳

function relPath(root, p) {
  const a = String(root || "").replace(/\\/g, "/").replace(/\/+$/, "");
  const b = String(p || "").replace(/\\/g, "/");
  return a && b.startsWith(a + "/") ? b.slice(a.length + 1) : b;
}

// 从模型输出里抠 JSON：容忍 ```json 包裹、前后解释文字、尾逗号
function extractJson(text) {
  let s = String(text || "").trim();
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  try { return JSON.parse(s); } catch (_) {}
  const i = s.indexOf("{"), j = s.lastIndexOf("}");
  if (i >= 0 && j > i) {
    const cut = s.slice(i, j + 1);
    try { return JSON.parse(cut); } catch (_) {}
    try { return JSON.parse(cut.replace(/,\s*([}\]])/g, "$1")); } catch (_) {}
  }
  return null;
}

// 当前生效的清单：AI 生成/用户改过就用它，否则用类型标准清单
export function checklistOf(it, type) {
  if (Array.isArray(it.ai?.checklist) && it.ai.checklist.length) return it.ai.checklist;
  return type.cats.flatMap((c) => c.items.map(([id, title], i) => ({
    id: id || ("std_" + c.name + "_" + i),
    stage: c.name,
    title,
    required: true,
    files: [],
    note: "",
  })));
}

export function stagesOf(it, type) {
  return Array.isArray(it.ai?.stages) && it.ai.stages.length ? it.ai.stages : type.stages;
}

function aiStatusText() {
  if (!aiConfigured()) return "未配置模型";
  const h = aiHealth();
  if (!h) return "待检测 · 点此刷新";
  // 旧结论不能当现状：超过新鲜期就显示「待检测」，否则一次早已恢复的失败会一直挂着红字
  if (!aiFresh(h)) return "待检测 · 点此刷新";
  if (h.status === "ok") return `模型正常 · ${h.latencyMs || 0}ms`;
  if (h.status === "warn") return "模型可用（有提示）";
  if (h.status === "error") return "模型异常";
  return "待检测 · 点此刷新";
}

function normalizeAiResult(data, scannedFiles) {
  const stages = Array.isArray(data.stages)
    ? data.stages.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 12)
    : null;
  // 校验模型给的文件名必须真实存在于扫描结果里：模型偶尔会「顺手编一个像样的名字」
  // 凑成已具备，前端必须过滤，否则齐套率是假的。
  // 匹配时去掉路径、忽略大小写，并允许包含关系（「合同.pdf」↔「XX合同(1).pdf」）。
  const realFiles = (scannedFiles || []).map((f) => String(f.name || ""));
  const realLower = realFiles.map((n) => n.toLowerCase());
  const resolveReal = (n) => {
    const s = String(n || "").toLowerCase().replace(/^.*[\\/]/, "").trim();
    if (!s) return "";
    let i = realLower.indexOf(s);
    if (i < 0) i = realLower.findIndex((x) => x.includes(s) || s.includes(x));
    return i >= 0 ? realFiles[i] : "";
  };
  const list = Array.isArray(data.checklist) ? data.checklist : [];
  const checklist = list.map((x, i) => ({
    id: "ai_" + Date.now().toString(36) + "_" + i,
    stage: String((x && x.stage) || "其他").trim().slice(0, 20) || "其他",
    title: String((x && x.title) || "").trim().slice(0, 80),
    required: !(x && x.required === false),
    files: Array.isArray(x && x.files)
      ? x.files.map((n) => resolveReal(n)).filter(Boolean).slice(0, 6)
      : [],
    note: String((x && x.note) || "").slice(0, 120),
  })).filter((x) => x.title);
  if (!checklist.length) throw new Error("模型没有给出有效清单项，请重试");
  const items = checklist.map((x) => ({
    id: x.id, title: x.title, stage: x.stage, required: x.required,
    status: x.files.length ? "found" : "missing",
    files: x.files, note: x.note,
  }));
  const found = items.filter((x) => x.status === "found").length;
  return {
    stages: stages && stages.length ? stages : null,
    checklist,
    result: { at: Date.now(), items, summary: { total: items.length, found, missing: items.length - found } },
  };
}

// 调用模型做分析。onProgress(字符数) 用于流式提示。
export async function runProjectAi(it, files, onProgress) {
  if (!aiConfigured()) {
    throw new Error("还没有配置模型：请到「知识库问答」或「基金管家」里填一次 API Key，项目分析会共用这套配置。");
  }
  const blocked = aiPreflight();
  if (blocked) throw new Error(blocked);

  const ai = aiConfig();
  const type = typeOf(it.type);
  const docs = (files || [])
    .filter((f) => AI_DOC_RE.test(f.name || ""))
    .slice(0, AI_MAX_FILES)
    .map((f, i) => `${i + 1}. ${relPath(it.dir, f.path)}`);

  const stageList = stagesOf(it, type);
  const stageText = stageList.map((s) => `「${s}」`).join("、");
  const messages = [
    {
      role: "system",
      content: [
        "你是项目资料齐套性分析助手。只输出一个 JSON 对象，不要解释、不要 markdown 代码块。",
        'JSON 结构：{"stages":["阶段A","阶段B"],"checklist":[{"stage":"阶段A","title":"必备文件名称","required":true,"files":["匹配到的文件名"],"note":"判断依据"}],"summary":{"total":0,"found":0,"missing":0}}',
        "硬性规则：",
        `1. 本项目类型是「${type.name}」，阶段只能是这 ${stageList.length} 个：${stageText}。`,
        "2. 每个清单项的 stage 必须逐字取自上面的阶段名，禁止使用「阶段1」「阶段二」「stage1」这类占位名，也不要自造阶段。",
        `3. stages 字段必须原样返回这 ${stageList.length} 个阶段，顺序不变；清单要覆盖每个阶段（每阶段至少 2 项，除非该阶段确实不适用）。`,
        "4. 现有文件名可能与清单名称不同（缩写、别名、日期前缀、编号），按语义匹配；不要只做字符串相等。",
        "5. 只把确实存在的文件填进 files（写文件名，不要编造路径）；找不到就留空数组。",
        "6. required=false 表示建议项；清单总数 15–35 项。",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        `项目：${it.name}`,
        `类型：${type.name}`,
        `阶段（只能从这里选，逐字使用）：${stageText}`,
        `现有文件（相对路径，共 ${docs.length} 个${(files || []).length > docs.length ? "，仅文档类" : ""}）：`,
        docs.length ? docs.join("\n") : "（目录为空或未设置）",
        "",
        "请输出 JSON；再检查一遍每个 stage 是否都在给定的阶段名里。",
      ].join("\n"),
    },
  ];

  // ⚠ 这里刻意用「非流式」一次性请求，而不是 http_post_stream：
  //   Sage-A1.5 这类推理模型会把大量 token 花在 reasoning 上，流式时 content 可能整段为空
  //   （真实踩过：接口 200、服务端推了几千个 chunk、解析出来却是空串）。
  //   项目分析不需要逐字显示，等 10~20 秒拿完整 JSON 更稳。
  const res = await invoke("http_post", {
    url: resolveEndpoint(ai.baseUrl),
    body: JSON.stringify({ model: ai.model, stream: false, messages, temperature: 0.2, max_tokens: 8000 }),
    headers: { "Content-Type": "application/json", "Authorization": "Bearer " + ai.apiKey },
    timeoutMs: 180000,
  });
  // 两端返回结构不同：浏览器 dev-server 给 {status, body}，Rust 给纯 body 字符串
  const text = typeof res === "string" ? res : (res && res.body) || "";
  const status = res && typeof res === "object" ? Number(res.status || 200) : 200;
  if (status < 200 || status >= 300) throw new Error(`接口返回 ${status}：${text.slice(0, 200)}`);
  if (!text.trim()) throw new Error("接口返回为空，请检查模型配置");

  let payload = null;
  try { payload = JSON.parse(text); } catch (_) {}
  if (!payload) throw new Error("接口返回不是 JSON：" + text.slice(0, 160));
  const choice = (payload.choices && payload.choices[0]) || {};
  const msg = choice.message || {};
  const content = msg.content || "";
  if (!String(content).trim()) {
    const rc = msg.reasoning_content || msg.reasoning || "";
    throw new Error(`模型没有返回正文（推理 ${String(rc).length} 字，finish=${choice.finish_reason || "?"}）——token 可能被思考过程占满，请重试或换模型`);
  }
  if (onProgress) onProgress(String(content).length);
  const data = extractJson(content);
  if (!data) throw new Error("模型返回的不是合法 JSON：" + String(content).slice(0, 140));
  return normalizeAiResult(data, files);
}

function fmtAiTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function aiStatusClass() {
  if (!aiConfigured()) return "is-off";
  const h = aiHealth();
  if (!h || !aiFresh(h)) return "is-off";
  if (h.status === "ok") return "is-ok";
  if (h.status === "warn") return "is-warn";
  if (h.status === "error") return "is-err";
  return "is-off";
}

function filePathOf(name, files) {
  const n = String(name || "").toLowerCase();
  if (!n) return "";
  const list = files || [];
  const hit = list.find((f) => String(f.name || "").toLowerCase() === n)
    || list.find((f) => String(f.name || "").toLowerCase().endsWith(n))
    || list.find((f) => n.endsWith(String(f.name || "").toLowerCase()));
  return hit ? hit.path : "";
}

const AI_STATUS_LABEL = { found: "已具备", manual: "已确认", missing: "缺失", ignored: "不适用" };

// 左右对照工作台：左=必备清单（按阶段分组），右=本地文档文件。
// 手动配对：先点左项、再点右文件；已关联的文件再点一下解除。
function aiWorkspaceHTML(it, items, files, compare = true) {
  const docs = (files || []).filter((f) => AI_DOC_RE.test(f.name || ""));
  const ownerOf = new Map();
  for (const x of items) for (const f of (x.files || [])) ownerOf.set(f, x.id);
  // 未关联的排前面：配对时不用在已关联文件里翻
  docs.sort((a, b) => (ownerOf.has(a.name) ? 1 : 0) - (ownerOf.has(b.name) ? 1 : 0));

  const order = [];
  const byStage = new Map();
  for (const x of items) {
    const s = x.stage || "其他";
    if (!byStage.has(s)) { byStage.set(s, []); order.push(s); }
    byStage.get(s).push(x);
  }

  const left = order.map((s) => {
    const list = byStage.get(s);
    const done = list.filter((x) => x.status === "found" || x.status === "manual").length;
    return `<div class="pj2ai-group" data-stage="${esc(s)}">
      <h5>${esc(s)} <em>${done}/${list.length}</em></h5>
      ${list.map((x) => {
        const file = (x.files || [])[0] || "";
        return `<div class="pj2ai-item is-${esc(x.status)}" data-item="${esc(x.id)}" title="点击选中，再点右侧文件配对">
          <i class="pj2ai-dot" data-pj2ai-cycle="${esc(x.id)}" title="点击切换状态：缺失 → 已确认 → 不适用"></i>
          <span class="pj2ai-name">${esc(x.title)}</span>
          <span class="pj2ai-file">${file ? esc(file) : "未配对"}</span>
          <button class="pj2ai-x" data-pj2ai-del="${esc(x.id)}" title="从清单删除">×</button>
        </div>`;
      }).join("")}
      <button class="pj2ai-addline" data-pj2ai-addstage="${esc(s)}">＋ 添加文件</button>
    </div>`;
  }).join("");

  const right = docs.map((f) => {
    const linked = ownerOf.has(f.name);
    return `<div class="pj2ai-localfile ${linked ? "is-linked" : ""}" data-localfile="${esc(f.name)}" data-lfpath="${esc(f.path)}" title="${esc(f.path)}">
      <span class="pj2ai-lfname">${esc(f.name)}</span>
      <button class="pj2ai-lfopen" data-pj2ai-view="${esc(f.path)}" title="在文件夹中显示">打开</button>
      <span class="pj2ai-lfstate">${linked ? "已关联" : "点此关联"}</span>
    </div>`;
  }).join("");

  return `<div class="pj2ai-workspace${compare ? "" : " is-checklist-only"}">
    <div class="pj2ai-col">
      <div class="pj2ai-col-head">必备文件清单 <span>${items.length} 项</span></div>
      <div class="pj2ai-list pj2ai-list--left">${left || `<div class="pj2ai-empty-mini">还没有清单项，点「AI 分析」生成</div>`}</div>
    </div>
    ${compare ? `<div class="pj2ai-col">
      <div class="pj2ai-col-head">本地文件 <span>${docs.length} 个文档</span></div>
      <input class="pj2ai-search" data-pj2ai-search placeholder="搜索本地文件…" />
      <div class="pj2ai-list pj2ai-list--right" data-pj2ai-localfiles>${right || `<div class="pj2ai-empty-mini">目录里没有文档类文件</div>`}</div>
    </div>` : ""}
  </div>`;
}

// 配对 / 解除（一个本地文件只能挂在一个清单项上）
function aiPair(it, itemId, fileName) {
  const items = it.ai?.result?.items || [];
  const x = items.find((i) => i.id === itemId);
  if (!x) return;
  for (const i of items) if (i.id !== itemId) i.files = (i.files || []).filter((f) => f !== fileName);
  x.files = [fileName];
  x.status = "manual";
  const c = (it.ai.checklist || []).find((i) => i.id === itemId);
  if (c) c.files = [fileName];
  recomputeAiSummary(it);
  saveAi(it);
}

function aiUnpair(it, itemId) {
  const items = it.ai?.result?.items || [];
  const x = items.find((i) => i.id === itemId);
  if (!x) return;
  x.files = [];
  x.status = "missing";
  const c = (it.ai.checklist || []).find((i) => i.id === itemId);
  if (c) c.files = [];
  recomputeAiSummary(it);
  saveAi(it);
}

function aiPanelHTML(it, type, r, compare = true) {
  const res = it.ai && it.ai.result;
  const items = res && Array.isArray(res.items) ? res.items : [];
  const sum = res && res.summary ? res.summary : null;
  const files = r && Array.isArray(r.files) ? r.files : [];
  const total = sum ? sum.total : items.length;
  const found = sum ? sum.found : 0;
  const missing = sum ? sum.missing : 0;

  const loading = `<div class="pj2ai-loading"><span class="pj2ai-spin"></span><b>AI 正在阅读文件清单…</b><span data-pj2ai-progress>已生成 0 字</span></div>`;
  const empty = `<div class="pj2ai-empty">
      <b>还没有分析过</b>
      <span>点右上角「AI 分析」：模型会按${esc(type.name)}的常规流程列出必备文件，再和当前目录里的文件做语义比对（文件名不同也能对上）。</span>
      <span class="pj2ai-tip">生成后可以手动增删；缺失项能一键加入待办，补齐文件后重新分析即可自动匹配。</span>
    </div>`;
  const result = `
    <div class="pj2ai-tools">
      <span class="pj2ai-sum">共 ${total} 项 · 已具备 <b>${found}</b> · 缺失 <b class="is-missing">${missing}</b></span>
      <span class="pj2ai-tools__spacer"></span>
      ${missing > 0 ? `<button class="btn-ghost" data-pj2ai-task-all>缺失项加入待办</button>` : ""}
      ${it.dir ? `<button class="btn-ghost" data-pj2ai-open-dir>打开项目目录</button>` : ""}
    </div>
    ${aiWorkspaceHTML(it, items, files, compare)}
    <div class="pj2ai-foot">${compare
      ? "左列点一项选中，再点右列文件完成配对；已关联的文件再点一下解除。补齐文件后点「重新分析」会自动匹配。"
      : "这里是「项目管理清单」：按阶段增删文件、点圆点切换状态。要看现有文件与清单的对照，请到「项目资料对比」页。"}</div>`;

  const open = aiPanelOpen === null ? true : aiPanelOpen;
  return `<section class="pj2ai ${open ? "is-open" : ""}" data-pj2ai>
    <div class="pj2ai-head">
      <div class="pj2ai-head-main">
        <div class="pj2ai-title">✦ AI 齐套分析
          <button class="pj2ai-model ${aiStatusClass()}" data-pj2ai-check title="点此检测模型连接">${esc(aiStatusText())}</button>
        </div>
        <div class="pj2ai-sub">${res ? `上次分析 ${esc(fmtAiTime(res.at))} · 结果已保存` : "与知识库共用一套模型，不用再填 Key"}</div>
      </div>
      <div class="pj2ai-actions">
        <button class="btn-primary pj2ai-run" data-pj2ai-run ${aiBusy ? "disabled" : ""}>${aiBusy ? "分析中…" : res ? "重新分析" : "AI 分析"}</button>
        <button class="pj2ai-chevron" data-pj2ai-toggle aria-label="${open ? "收起" : "展开"}" aria-expanded="${open}">${open ? "⌃" : "⌄"}</button>
      </div>
    </div>
    <div class="pj2ai-body" data-pj2ai-body ${open ? "" : "hidden"}>${aiBusy ? loading : res ? result : empty}</div>
  </section>`;
}

function saveAi(it) {
  saveState();
}

function recomputeAiSummary(it) {
  const items = it.ai?.result?.items || [];
  const found = items.filter((y) => y.status === "found" || y.status === "manual").length;
  const missing = items.filter((y) => y.status === "missing").length;
  if (it.ai && it.ai.result) it.ai.result.summary = { total: items.length, found, missing };
}

// 状态循环：缺失 → 已确认 → 不适用 → 缺失（已具备点一下变缺失，表示判断有误）
function aiCycle(it, id) {
  const items = it.ai?.result?.items;
  if (!Array.isArray(items)) return;
  const x = items.find((y) => y.id === id);
  if (!x) return;
  x.status = x.status === "missing" ? "manual"
    : x.status === "manual" ? "ignored"
      : "missing";
  recomputeAiSummary(it);
  saveAi(it);
}

// 缺失项加入待办（去重：同文本未完成待办不重复加）
function aiTaskOne(it, x) {
  if (!x) return false;
  const text = `补齐资料：${x.title}（${it.name}${x.stage ? " · " + x.stage : ""}）`;
  const dup = (state.tasks || []).some((t) => !t.done && t.text === text);
  if (dup) { toast("待办里已经有这一条了"); return false; }
  Tasks.add({ text, project: it.name, priority: "P1", tags: ["项目资料"] });
  return true;
}

function aiTaskAll(it) {
  const items = (it.ai?.result?.items || []).filter((x) => x.status === "missing");
  if (!items.length) { toast("当前没有缺失项"); return 0; }
  let n = 0;
  for (const x of items) if (aiTaskOne(it, x)) n++;
  toast(n ? `已把 ${n} 项缺失资料加入待办` : "缺失项都已经在待办里了");
  return n;
}

function aiDelete(it, id) {
  if (!it.ai || !it.ai.result || !Array.isArray(it.ai.result.items)) return;
  it.ai.result.items = it.ai.result.items.filter((x) => x.id !== id);
  if (Array.isArray(it.ai.checklist)) it.ai.checklist = it.ai.checklist.filter((x) => x.id !== id);
  recomputeAiSummary(it);
  saveAi(it);
}

function aiAdd(it, title, stage) {
  const t = String(title || "").trim();
  if (!t) return false;
  const id = "man_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
  if (!it.ai) it.ai = { checklist: null, stages: null, result: null };
  if (!it.ai.checklist) it.ai.checklist = checklistOf(it, typeOf(it.type)).slice();
  it.ai.checklist.push({ id, stage: String(stage || "").trim() || "手动补充", title: t, required: true, files: [], note: "手动添加" });
  if (!it.ai.result) it.ai.result = { at: Date.now(), items: [], summary: { total: 0, found: 0, missing: 0 } };
  it.ai.result.at = Date.now();
  it.ai.result.items.push({ id, title: t, stage: String(stage || "").trim() || "手动补充", required: true, status: "manual", files: [], note: "手动添加" });
  recomputeAiSummary(it);
  saveAi(it);
  return id;
}

function bindAiPanel(host, it, type, refresh, compare = true) {
  const run = host.querySelector("[data-pj2ai-run]");
  if (run) {
    run.addEventListener("click", async () => {
      if (aiBusy) return;
      aiBusy = true;
      aiPanelOpen = true;
      refresh();
      try {
        const scanned = await scanDir(it.dir, true);
        if (scanned.error && scanned.error.includes("未设置")) {
          toast("请先填写项目目录再分析");
          aiBusy = false; refresh();
          return;
        }
        const out = await runProjectAi(it, scanned.files, (n) => {
          const el = host.querySelector("[data-pj2ai-progress]");
          if (el) el.textContent = `已生成 ${n} 字`;
        });
        it.ai = it.ai || { checklist: null, stages: null, result: null };
        it.ai.checklist = out.checklist;
        if (out.stages) it.ai.stages = out.stages;
        it.ai.result = out.result;
        saveAi(it);
        toast(`分析完成：${out.result.summary.found}/${out.result.summary.total} 项已具备`);
      } catch (e) {
        toast(String(e && e.message ? e.message : e));
      } finally {
        aiBusy = false;
        refresh();
        renderProjectCards();
      }
    });
  }
  // 点模型徽章：现场复检一次（旧结论过期时用户不用去翻设置）
  const badge = host.querySelector(".pj2ai-model");
  if (badge) badge.addEventListener("click", async () => {
    if (badge.dataset.busy) return;
    badge.dataset.busy = "1";
    badge.textContent = "检测中…";
    try { await aiCheck({ silent: true }); } catch (_) {}
    badge.dataset.busy = "";
    refresh();
  });
  const toggle = host.querySelector("[data-pj2ai-toggle]");
  if (toggle) toggle.addEventListener("click", () => {
    const sec = toggle.closest("[data-pj2ai]");
    const nowOpen = sec ? sec.classList.contains("is-open") : false;
    aiPanelOpen = !nowOpen;
    refresh();
  });
  // ---- 左右对照：选中 + 手动配对 ----
  let pickedItem = "";
  let pickedFile = "";

  function pickItem(id) {
    if (pickedFile) {
      aiPair(it, id, pickedFile);
      pickedItem = ""; pickedFile = "";
      toast("已配对");
      refresh();
      return;
    }
    pickedItem = pickedItem === id ? "" : id;
    host.querySelectorAll("[data-item]").forEach((el) => {
      el.classList.toggle("is-picked", el.dataset.item === pickedItem);
    });
    toast(pickedItem ? (compare ? "已选中清单项，点右侧文件完成配对" : "已选中清单项，到「项目资料对比」页配对") : "已取消选中");
  }

  function pickFile(name) {
    const items = it.ai?.result?.items || [];
    const owner = items.find((x) => (x.files || []).includes(name));
    if (owner) {
      aiUnpair(it, owner.id);
      toast("已解除配对");
      refresh();
      return;
    }
    if (pickedItem) {
      aiPair(it, pickedItem, name);
      pickedItem = ""; pickedFile = "";
      toast("已配对");
      refresh();
      return;
    }
    pickedFile = pickedFile === name ? "" : name;
    host.querySelectorAll("[data-localfile]").forEach((el) => {
      el.classList.toggle("is-picked", el.dataset.localfile === pickedFile);
    });
    toast(pickedFile ? "已选中文件，点左侧清单项完成配对" : "已取消选中");
  }

  host.querySelectorAll("[data-item]").forEach((el) => el.addEventListener("click", (e) => {
    if (e.target.closest("[data-pj2ai-del]") || e.target.closest("[data-pj2ai-cycle]")) return;
    pickItem(el.dataset.item);
  }));
  host.querySelectorAll("[data-localfile]").forEach((el) => el.addEventListener("click", (e) => {
    if (e.target.closest("[data-pj2ai-view]")) return;
    pickFile(el.dataset.localfile);
  }));

  // 状态点：缺失 → 已确认 → 不适用 循环
  host.querySelectorAll("[data-pj2ai-cycle]").forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    aiCycle(it, b.dataset.pj2aiCycle);
    refresh();
  }));
  // 右侧「打开」：在系统文件夹定位
  host.querySelectorAll("[data-pj2ai-view]").forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    invoke("reveal_file", { path: b.dataset.pj2aiView })
      .catch(() => toast("浏览器预览打不开文件夹，请用桌面版"));
  }));
  const taskAll = host.querySelector("[data-pj2ai-task-all]");
  if (taskAll) taskAll.addEventListener("click", () => { aiTaskAll(it); refresh(); });
  const openDir = host.querySelector("[data-pj2ai-open-dir]");
  if (openDir) openDir.addEventListener("click", () => {
    if (!it.dir) return toast("还没有填写项目目录");
    invoke("open_path", { target: it.dir }).catch(() => toast("浏览器预览打不开目录，请用桌面版"));
  });
  host.querySelectorAll("[data-pj2ai-del]").forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    aiDelete(it, b.dataset.pj2aiDel);
    refresh();
  }));

  // 每个阶段组末尾的「＋ 添加文件」：就地展开输入框
  host.querySelectorAll("[data-pj2ai-addstage]").forEach((btn) => btn.addEventListener("click", () => {
    const group = btn.closest(".pj2ai-group");
    const stage = btn.dataset.pj2aiAddstage;
    if (!group) return;
    const exist = group.querySelector(".pj2ai-addline-box");
    if (exist) { exist.querySelector("input")?.focus(); return; }
    const box = document.createElement("div");
    box.className = "pj2ai-addline-box";
    box.innerHTML = `<input placeholder="文件名称，回车添加" /><button class="pj2ai-mini">添加</button>`;
    btn.after(box);
    const input = box.querySelector("input");
    const commit = () => {
      const v = input.value.trim();
      if (!v) return;
      aiAdd(it, v, stage);
      toast(`已加入「${stage}」`);
      refresh();
    };
    box.querySelector("button").addEventListener("click", commit);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } });
    input.focus();
  }));

  // 右侧文件搜索
  const search = host.querySelector("[data-pj2ai-search]");
  if (search) search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    host.querySelectorAll("[data-localfile]").forEach((el) => {
      el.style.display = !q || String(el.dataset.localfile || "").toLowerCase().includes(q) ? "" : "none";
    });
  });
}

const AI_STYLE = `
/* 合同项目配色（新类型，只在本页注入；style.css 是 GBK，不动它避免编码风险） */
.pj2-type--contract,.pj2-tab__dot.pj2-type--contract{color:#c47a1e;background:rgba(240,160,75,.14);border-color:rgba(240,160,75,.35)}
.pj2ai{margin:14px 0;border:1px solid var(--border);border-radius:16px;background:rgba(255,255,255,.6);overflow:hidden}
.pj2ai-head{display:flex;align-items:flex-start;gap:14px;padding:14px 16px}
.pj2ai-head-main{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}
.pj2ai-title{display:flex;align-items:center;gap:9px;font-size:13.5px;font-weight:700;color:var(--text);white-space:nowrap}
.pj2ai-sub{font-size:11px;color:var(--text-dim);line-height:1.5}
.pj2ai-model{font-size:10.5px;font-weight:600;padding:2px 8px;border-radius:20px;background:rgba(47,127,224,.1);color:#2f7fe0;cursor:pointer;user-select:none;border:0;font-family:inherit}
.pj2ai-actions{display:flex;align-items:center;gap:8px;flex:none}
.pj2ai-run{min-width:94px}
.pj2ai-chevron{width:30px;height:30px;display:grid;place-items:center;border-radius:9px;border:1px solid var(--border);background:transparent;color:var(--text-dim);cursor:pointer;font-size:13px;line-height:1}
.pj2ai-chevron:hover{border-color:#2f7fe0;color:#2f7fe0}
.pj2ai-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.pj2ai-tools__spacer{flex:1}
.pj2ai-foot{margin-top:10px;font-size:11px;color:#8a92ac;line-height:1.5}
.pj2ai-row.is-new{animation:pj2aiNew 2.4s ease}
@keyframes pj2aiNew{0%,60%{background:rgba(47,127,224,.16);box-shadow:inset 0 0 0 1px rgba(47,127,224,.45)}100%{background:transparent;box-shadow:none}}
.pj2ai-model.is-ok{background:rgba(22,169,122,.12);color:#16a97a}
.pj2ai-model.is-warn{background:rgba(210,153,34,.14);color:#a8791a}
.pj2ai-model.is-err{background:rgba(226,86,123,.12);color:#d64a6d}
.pj2ai-model.is-off{background:rgba(29,36,64,.07);color:#8a92ac}
.pj2ai-body{border-top:1px solid var(--line-soft);padding:12px 14px 14px}
.pj2ai-empty{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--text-dim);line-height:1.6}
.pj2ai-empty b{font-size:13px;color:var(--text)}
.pj2ai-tip{font-size:11px;color:#8a92ac}
.pj2ai-loading{display:flex;align-items:center;gap:9px;font-size:12px;color:var(--text-dim);padding:8px 0}
.pj2ai-spin{width:14px;height:14px;border:2px solid rgba(47,127,224,.25);border-top-color:#2f7fe0;border-radius:50%;animation:pj2aiSpin .8s linear infinite}
@keyframes pj2aiSpin{to{transform:rotate(360deg)}}
.pj2ai-sum{font-size:11.5px;color:var(--text-dim)}
.pj2ai-list{max-height:360px;overflow:auto;padding-right:2px}
.pj2ai-sum b{color:var(--text)}
.pj2ai-sum b.is-missing{color:#d64a6d}
.pj2ai-group{margin-bottom:10px}
.pj2ai-group h5{margin:0 0 5px;font-size:11px;font-weight:700;letter-spacing:.06em;color:#7a82a0}
.pj2ai-row{display:grid;grid-template-columns:minmax(0,1.5fr) 74px minmax(0,1.6fr) auto;align-items:center;gap:10px;padding:7px 8px;border-radius:9px;font-size:12px}
.pj2ai-row:hover{background:rgba(47,127,224,.05)}
.pj2ai-row.is-missing{background:rgba(226,86,123,.045)}
.pj2ai-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text);font-weight:550}
.pj2ai-opt{font-style:normal;font-size:10px;color:#8a92ac;margin-left:6px;padding:1px 5px;border-radius:6px;background:rgba(29,36,64,.06)}
.pj2ai-st{font-size:10.5px;font-weight:700;text-align:center;padding:3px 0;border-radius:20px;border:0;cursor:pointer;font-family:inherit;transition:filter .15s}
.pj2ai-st:hover{filter:brightness(.95)}
.pj2ai-st.is-found{background:rgba(22,169,122,.12);color:#16a97a}
.pj2ai-st.is-manual{background:rgba(47,127,224,.12);color:#2f7fe0}
.pj2ai-st.is-missing{background:rgba(226,86,123,.12);color:#d64a6d}
.pj2ai-st.is-ignored{background:rgba(29,36,64,.07);color:#8a92ac}
.pj2ai-files{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:var(--text-dim)}
.pj2ai-ops{display:flex;gap:4px;opacity:.7;transition:opacity .15s}
.pj2ai-row:hover .pj2ai-ops{opacity:1}
.pj2ai-mini{border:1px solid var(--border);background:transparent;color:var(--text-dim);font-size:10.5px;padding:2px 6px;border-radius:6px;cursor:pointer}
.pj2ai-mini:hover{border-color:#2f7fe0;color:#2f7fe0}
.pj2ai-mini--del:hover{border-color:#e2567b;color:#d64a6d}
.pj2ai-mini--task{border-color:rgba(47,127,224,.45);color:#2f7fe0}
/* 左右对照工作台 */
.pj2ai-workspace{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,.85fr);gap:14px;margin-top:4px}
.pj2ai-workspace.is-checklist-only{grid-template-columns:minmax(0,1fr);max-width:920px}
.pj2ai-col{display:flex;flex-direction:column;min-width:0;border:1px solid var(--line-soft);border-radius:12px;overflow:hidden;background:rgba(255,255,255,.4)}
.pj2ai-col-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;font-size:11.5px;font-weight:700;color:var(--text);background:rgba(47,127,224,.05);border-bottom:1px solid var(--line-soft)}
.pj2ai-col-head span{font-weight:500;color:var(--text-dim)}
.pj2ai-list--left,.pj2ai-list--right{max-height:320px;overflow:auto;padding:8px}
.pj2ai-item{display:flex;align-items:center;gap:8px;padding:7px 8px;border-radius:8px;cursor:pointer;font-size:12px;transition:background .12s}
.pj2ai-item:hover{background:rgba(47,127,224,.06)}
.pj2ai-item.is-picked{background:rgba(47,127,224,.13);box-shadow:inset 0 0 0 1px rgba(47,127,224,.42)}
.pj2ai-dot{width:8px;height:8px;border-radius:50%;flex:none;background:#c9cede;cursor:pointer;box-shadow:0 0 0 2px transparent}
.pj2ai-dot:hover{box-shadow:0 0 0 3px rgba(47,127,224,.18)}
.pj2ai-item.is-found .pj2ai-dot{background:#16a97a}
.pj2ai-item.is-manual .pj2ai-dot{background:#2f7fe0}
.pj2ai-item.is-missing .pj2ai-dot{background:#e2567b}
.pj2ai-item.is-ignored .pj2ai-dot{background:#b8bdc9}
.pj2ai-item .pj2ai-file{margin-left:auto;font-size:10.5px;color:var(--text-dim);max-width:44%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pj2ai-item.is-missing .pj2ai-file{color:#c06a84}
.pj2ai-x{border:0;background:transparent;color:#b0b6c6;cursor:pointer;font-size:15px;line-height:1;padding:0 3px;flex:none}
.pj2ai-x:hover{color:#d64a6d}
.pj2ai-addline{border:0;background:transparent;color:#2f7fe0;font-size:11px;cursor:pointer;padding:4px 8px;border-radius:6px;text-align:left}
.pj2ai-addline:hover{background:rgba(47,127,224,.08)}
.pj2ai-addline-box{display:flex;gap:6px;padding:4px 6px 6px}
.pj2ai-addline-box input{flex:1;min-width:0;padding:5px 8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-input);color:var(--text);font-size:11.5px}
.pj2ai-search{width:calc(100% - 16px);margin:8px 8px 0;padding:6px 9px;border-radius:7px;border:1px solid var(--border);background:var(--bg-input);color:var(--text);font-size:11.5px}
.pj2ai-localfile{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:7px;font-size:11.5px;cursor:pointer}
.pj2ai-localfile:hover{background:rgba(47,127,224,.06)}
.pj2ai-localfile.is-picked{background:rgba(47,127,224,.13);box-shadow:inset 0 0 0 1px rgba(47,127,224,.42)}
.pj2ai-localfile.is-linked{background:rgba(22,169,122,.07)}
.pj2ai-lfname{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text)}
.pj2ai-lfopen{border:1px solid var(--border);background:transparent;color:var(--text-dim);font-size:10px;padding:1px 5px;border-radius:5px;cursor:pointer;flex:none;opacity:.7}
.pj2ai-lfopen:hover{opacity:1;border-color:#2f7fe0;color:#2f7fe0}
.pj2ai-lfstate{margin-left:auto;font-size:10px;color:#8a92ac;flex:none}
.pj2ai-localfile.is-linked .pj2ai-lfstate{color:#16a97a;font-weight:650}
.pj2ai-empty-mini{padding:14px 8px;text-align:center;font-size:11px;color:#8a92ac}
/* AI 模式的项目信息条：一行显示项目名 + 类型，点「项目信息」才展开编辑区 */
.pj2-infobar{display:flex;align-items:center;gap:10px;padding:2px 0 8px;min-width:0}
.pj2-infobar>span{font-size:14px;font-weight:700;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.pj2-infobar>select{border:0;background:transparent;font-family:inherit;font-size:14px;font-weight:700;color:var(--text);max-width:58%;min-width:0;overflow:hidden;text-overflow:ellipsis;cursor:pointer;appearance:none;padding:0}
.pj2-infobar>select:focus{outline:none}
.pj2-infobar>em{font-style:normal;font-size:10.5px;font-weight:600;color:#2f7fe0;background:rgba(47,127,224,.1);padding:1px 7px;border-radius:10px;flex:none}
.pj2-infobar>i{font-style:normal;font-size:11px;color:var(--text-dim);flex:none}
.pj2-infobar>button{flex:none}
.pj2-infobar>button[data-pj2-info]{margin-left:auto}
/* AI 模式：隐藏大标题区，tabs 压成小标签，整页把空间让给分析面板 */
.pj2-wrap.is-ai .pj2-toolbar{display:none !important}
/* AI 模式用项目名下拉替代整行标签，省出一行高度给分析面板 */
.pj2-wrap.is-ai .pj2-tabs{display:none !important}
.pj2-wrap.is-ai{padding-top:6px !important}
.pj2-wrap.is-ai .pj2-tab{height:30px !important;min-height:30px !important;padding:0 10px !important;border-radius:9px !important;font-size:11.5px !important}
.pj2-wrap.is-ai .pj2-tab__dot{width:6px !important;height:6px !important}
.pj2-wrap.is-ai .pj2-tab--hint{display:none !important}
.pj2-wrap.is-ai .pj2-editor{padding-top:0 !important}
.pj2-wrap.is-ai .pj2-infobar{padding:0 0 8px !important}
/* AI 模式：左侧旧清单隐藏，右栏（阶段流程/待补资料）占满，避免同一份清单出现两遍 */
.pj2-columns.is-ai{grid-template-columns:1fr !important}
/* 待补资料按阶段分类 */
.pj2-side .pj2-miss{display:flex;flex-direction:column;gap:8px;padding:0;margin:0;list-style:none}
.pj2-miss-group h6{margin:0 0 3px;font-size:10.5px;font-weight:700;letter-spacing:.04em;color:#7a82a0;display:flex;justify-content:space-between;gap:8px}
.pj2-miss-group h6 em{font-style:normal;color:#d64a6d}
.pj2-miss-group ul{margin:0;padding-left:16px;font-size:11.5px;color:var(--text-dim);line-height:1.7}
.pj2-miss-done{font-size:11.5px;color:#16a97a;padding:4px 0}
@media(max-width:980px){.pj2ai-workspace{grid-template-columns:1fr}}
.pj2ai-add{display:flex;gap:8px;align-items:center;margin-top:12px;flex-wrap:wrap}
.pj2ai-add input{flex:1;min-width:160px;padding:7px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-input);color:var(--text);font-size:12px}
@media(max-width:900px){.pj2ai-row{grid-template-columns:minmax(0,1fr) 70px;row-gap:4px}.pj2ai-files{grid-column:1/2;white-space:normal}.pj2ai-ops{grid-column:2/3}}
`;

// 项目进度统计页样式（独立视图，跟 AI 工作台分开；颜色走 var(--accent) 跟随淡蓝主题）
const PROGRESS_STYLE = `
.pjp{display:flex;flex-direction:column;gap:16px;padding-top:10px}
.pjp-hero{display:grid;grid-template-columns:220px minmax(0,1fr);gap:20px;align-items:center;padding:22px;
  border:1px solid var(--border);border-radius:18px;background:var(--panel-tint,rgba(255,255,255,.7))}
.pjp-gauge{width:172px;height:172px;border-radius:50%;position:relative;margin:auto;
  background:conic-gradient(var(--accent) calc(var(--p)*1%),var(--track) 0)}
.pjp-gauge::before{content:"";position:absolute;inset:18px;border-radius:50%;background:var(--bg-input,#fff)}
.pjp-gauge>span{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px}
.pjp-gauge b{font-size:38px;font-weight:800;line-height:1;color:var(--accent)}
.pjp-gauge small{font-size:11px;color:var(--text-dim)}
.pjp-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:12px}
.pjp-kpi{padding:14px;border:1px solid var(--border);border-radius:14px;background:var(--bg-input,rgba(255,255,255,.7))}
.pjp-kpi span{display:block;font-size:11px;color:var(--text-dim);margin-bottom:5px}
.pjp-kpi b{font-size:22px;font-weight:750;color:var(--text)}
.pjp-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px}
.pjp-panel{padding:18px;border:1px solid var(--border);border-radius:18px;background:var(--panel-tint,rgba(255,255,255,.7));min-width:0}
.pjp-panel h3{margin:0 0 16px;font-size:14px;font-weight:750;color:var(--text)}
.pjp-stage{display:grid;grid-template-columns:88px minmax(0,1fr) 52px;gap:10px;align-items:center;margin-bottom:12px;font-size:12px}
.pjp-stage em{font-style:normal;color:var(--text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pjp-bar{height:10px;border-radius:20px;background:var(--track);overflow:hidden}
.pjp-bar i{display:block;height:100%;border-radius:20px;background:linear-gradient(90deg,var(--accent),var(--blue-500,var(--accent)))}
.pjp-stage b{text-align:right;font-size:11.5px;font-variant-numeric:tabular-nums;color:var(--text)}
.pjp-table{width:100%;border-collapse:collapse;font-size:12px;table-layout:fixed}
.pjp-table th,.pjp-table td{padding:10px 8px;border-bottom:1px solid var(--line-soft);text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pjp-table th{color:var(--text-dim);font-weight:600;font-size:11px}
.pjp-table td b{font-variant-numeric:tabular-nums}
.pjp-table tr.is-on td{background:rgba(var(--accent-rgb,59,130,246),.08)}
@media(max-width:980px){.pjp-hero{grid-template-columns:1fr}.pjp-grid{grid-template-columns:1fr}}
`;

// 项目管理拆成三个独立视图（2026-12-01 用户要求）：
//   list     = 项目管理清单：设定项目需要的文件列表（AI 生成后只显示清单，可增删/改状态）
//   docs     = 项目资料对比：本地文件 vs 清单，左右对照手动配对（用户指定的双栏工作台）
//   progress = 项目进度：统计性图表（齐套率/阶段/项目总览）
let pjPageMode = "list";

export function renderProject(view) { renderProjectMode(view, "list"); }
export function renderProjectDocs(view) { renderProjectMode(view, "docs"); }
export function renderProjectProgress(view) { renderProjectMode(view, "progress"); }

// 项目进度统计页：齐套率仪表 + 阶段条 + 多项目总览表（只读，不碰清单数据）
function progressHTML(it, t, r, all) {
  const avg = all.length ? Math.round(all.reduce((s, x) => s + x.pct, 0) / all.length) : 0;
  const stageBars = r.cats.map((c) => {
    const p = c.total ? Math.round((c.done / c.total) * 100) : 0;
    return `<div class="pjp-stage"><em title="${esc(c.name)}">${esc(c.name)}</em>
      <div class="pjp-bar"><i style="width:${p}%"></i></div><b>${c.done}/${c.total}</b></div>`;
  }).join("");
  const rows = all.map((x) => `<tr class="${x.project.id === it.id ? "is-on" : ""}">
      <td title="${esc(x.project.name)}">${esc(x.project.name)}</td>
      <td>${esc(typeOf(x.project.type).short)}</td>
      <td><b>${x.pct}%</b></td><td>${x.done}/${x.total}</td>
      <td title="${esc(x.stage)}">${esc(x.stage)}</td></tr>`).join("");
  return `<div class="pj2-infobar">
      <select data-pj2-switch aria-label="切换项目">${getProjects().map((p) => `<option value="${esc(p.id)}" ${p.id === it.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select><em>${esc(t.short)}</em>
      <i>${r.files.length} 个文件</i>
      <button class="btn-ghost" data-pj2-add>＋ 新增</button>
      <button class="btn-ghost" data-pj2-refresh>重新扫描</button>
      <button class="btn-ghost" data-pj2-info>项目信息</button>
    </div>
    <div class="pjp">
      <div class="pjp-hero">
        <div class="pjp-gauge" style="--p:${r.pct}"><span><b>${r.pct}%</b><small>资料齐套率</small></span></div>
        <div class="pjp-kpis">
          <div class="pjp-kpi"><span>当前阶段</span><b style="font-size:16px">${esc(r.stage)}</b></div>
          <div class="pjp-kpi"><span>已具备 / 总数</span><b>${r.done}<small style="font-size:13px;color:var(--text-dim)"> / ${r.total}</small></b></div>
          <div class="pjp-kpi"><span>待补资料</span><b>${r.missed.length}</b></div>
          <div class="pjp-kpi"><span>项目平均齐套</span><b>${avg}%</b></div>
          <div class="pjp-kpi"><span>项目总数</span><b>${all.length}</b></div>
          <div class="pjp-kpi"><span>扫描文件</span><b>${r.files.length}</b></div>
        </div>
      </div>
      <div class="pjp-grid">
        <section class="pjp-panel"><h3>各阶段齐套率 · ${esc(it.name)}</h3>${stageBars || `<div class="pj2-hint">还没有阶段数据</div>`}</section>
        <section class="pjp-panel"><h3>项目总览</h3><table class="pjp-table"><thead><tr><th>项目</th><th>类型</th><th>齐套率</th><th>资料</th><th>阶段</th></tr></thead><tbody>${rows}</tbody></table></section>
      </div>
    </div>`;
}

function renderProjectMode(view, mode) {
  pjPageMode = mode;
  view.header.style.display = "none";
  const root = view.body;
  ensureProjects();

  // 项目页内容会超过一屏（AI 清单 + 阶段流程），而 #module-page 是 overflow:hidden，
  // 不显式开滚动的话下面半截会被直接裁掉（用户只能看到面板上半部分）。
  root.style.overflowY = "auto";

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

  // ⚠ 必须在 innerHTML 之后注入：innerHTML 会清空容器，先插入的 <style> 会被一起删掉
  const pjStyle = document.createElement("style");
  pjStyle.setAttribute("data-pj2ai", "1");
  pjStyle.textContent = AI_STYLE + PROGRESS_STYLE;
  root.appendChild(pjStyle);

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
    // 独立的「项目进度」页：只做统计图表，不显示清单/对比工作台
    if (pjPageMode === "progress") {
      const all = await evaluateAll(false);
      const w = host.closest(".pj2-wrap");
      if (w) w.classList.add("is-ai");
      host.innerHTML = progressHTML(it, t, r, all);
      const swp = host.querySelector("[data-pj2-switch]");
      if (swp) swp.addEventListener("change", () => {
        setActiveProject(swp.value);
        paintEditor(false).then(renderProjectCards);
      });
      return;
    }
    // list 视图只管「清单设定」，docs 视图才是左右对照的资料对比；
    // 没有 AI 结果时，docs 也显示 AI 面板（空状态引导去分析），不混旧摘要区。
    const showAi = pjPageMode === "docs" || r.aiMode;
    const compare = pjPageMode === "docs";
    // AI 模式给整页打标记：隐藏顶部「项目管理」大标题，把空间让给分析面板
    const wrap = host.closest(".pj2-wrap");
    if (wrap) wrap.classList.toggle("is-ai", showAi);
    const opts = t.stages.map((s) => `<option value="${esc(s)}" ${r.stage === s ? "selected" : ""}>${esc(s)}</option>`).join("");
    // AI 模式：页面以「AI 齐套分析」为主体 —— 项目信息收成一条（点按钮展开），
    // 摘要四格去掉（数字已在面板工具条里），避免把面板挤到首屏以下。
    host.innerHTML = `
      ${showAi ? `<div class="pj2-infobar">
        <select data-pj2-switch aria-label="切换项目">${getProjects().map((p) => `<option value="${esc(p.id)}" ${p.id === it.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select><em>${esc(t.short)}</em>
        <i>${r.files.length} 个文件</i>
        <button class="btn-ghost" data-pj2-add>＋ 新增</button>
        <button class="btn-ghost" data-pj2-refresh>重新扫描</button>
        <button class="btn-ghost" data-pj2-info>项目信息</button>
      </div>` : ""}
      <div class="pj2-basic" ${showAi ? "hidden" : ""}>
        <label>项目名称<input type="text" data-pj2-name value="${esc(it.name)}" /></label>
        <label>项目类型<select data-pj2-type>${PROJECT_TYPES.map((x) => `<option value="${x.id}" ${x.id === it.type ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
        <label class="pj2-basic__dir">项目目录<input type="text" data-pj2-dir value="${esc(it.dir)}" placeholder="项目资料所在文件夹" spellcheck="false" /></label>
        <button class="btn-primary" data-pj2-save>保存</button>
        <button class="btn-ghost" data-pj2-open>打开目录</button>
      </div>
      ${showAi ? "" : `<div class="pj2-type-note">${typeBadge(t)} ${esc(t.desc)}</div>`}
      ${(showAi && !r.error) ? "" : `<div class="pj2-status ${r.error ? "is-err" : ""}">${r.error ? `扫描失败：${esc(r.error)}` : it.dir ? `扫描到 ${r.files.length} 个文件 · 按文件名自动比对，可手动勾选补充` : "未设置目录：可手动勾选清单项确认进度"}</div>`}
      ${showAi ? "" : `<div class="pj2-summary">
        <div><span>资料齐套</span><b>${r.pct}%</b>${bar(r.pct)}<small>按文件名</small></div>
        <div><span>已提供</span><b>${r.done} / ${r.total}</b><small>项</small></div>
        <div><span>当前阶段</span><b>${esc(r.stage)}</b></div>
        <div><span>项目进度</span><b>${r.progress}%</b><small>可手动覆盖</small></div>
      </div>`}
      ${aiPanelHTML(it, t, r, compare)}
      ${showAi ? "" : `<div class="pj2-controls">
        <label>阶段（手动覆盖）<select data-pj2-stage><option value="auto" ${it.stage === "auto" ? "selected" : ""}>自动（按齐套率）</option>${opts}</select></label>
        <label>进度（手动覆盖）<input type="number" min="0" max="100" data-pj2-progress value="${it.progress === null ? "" : it.progress}" placeholder="留空=自动" /></label>
      </div>`}
      ${showAi ? "" : `<div class="pj2-columns">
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
          <div class="pj2-miss">${r.missed.length
            ? r.cats.map((c) => {
                const list = r.missed.filter((x) => x.cat === c.name);
                if (!list.length) return "";
                return `<div class="pj2-miss-group">
                  <h6>${esc(c.name)} <em>${list.length}</em></h6>
                  <ul>${list.slice(0, 8).map((x) => `<li>${esc(x.title)}</li>`).join("")}</ul>
                </div>`;
              }).join("")
            : `<div class="pj2-miss-done">清单已齐套</div>`}</div>
          <h3>扫描到的文件 <em>${r.files.length}</em></h3>
          <div class="pj2-files">${r.files.length ? r.files.slice(0, 50).map((f) => `<div title="${esc(f.path)}">${esc(f.name)}</div>`).join("") : `<div class="pj2-hint">${esc(r.error || "暂无文件")}</div>`}</div>
        </aside>
      </div>`}`;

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
    const sw = host.querySelector("[data-pj2-switch]");
    if (sw) sw.addEventListener("change", () => {
      setActiveProject(sw.value);
      paintTabs();
      paintEditor(false).then(renderProjectCards);
    });
    const infoBtn = host.querySelector("[data-pj2-info]");
    if (infoBtn) infoBtn.addEventListener("click", () => {
      const b = host.querySelector(".pj2-basic");
      if (b) b.hidden = !b.hidden;
      infoBtn.textContent = b && b.hidden ? "项目信息" : "收起信息";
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
    bindAiPanel(host, it, t, () => { paintEditor(false); }, compare);

    // AI 模式：进入项目默认把分析面板顶到视口（项目名/标签向上滚仍可见），
    // 打开就是「顶栏 + 分析面板」，不用先滚过一屏信息。
    if (showAi && aiAutoScrolled !== it.id) {
      aiAutoScrolled = it.id;
      // 用 setTimeout 而不是 requestAnimationFrame：headless/后台标签页里 rAF 会被暂停，
      // 自动定位就永远不执行（实测 scrollTop 一直是 0）。
      setTimeout(() => {
        const ai = host.querySelector(".pj2ai");
        if (!ai) return;
        const top = ai.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop;
        host.scrollTop = Math.max(0, top - 96);
      }, 120);
    }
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
