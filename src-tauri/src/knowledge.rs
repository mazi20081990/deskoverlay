//! 知识库模块：本地索引 Obsidian 库（E:\知识库）中的 .md 文件，提供全文检索。
//!
//! 设计要点：
//! - 纯本地：只读本地文件，不联网、不上传。符合知识库"先本地后外部"的规矩。
//! - 惰性建索引：首次 status/search 触发后台线程扫描，主线程零阻塞。
//! - 全文匹配：对中文按"整句子串 + 2-gram 切片"匹配并统计命中次数排序，
//!   无需引入分词 / 搜索引擎 crate（保持零新增依赖、编译体积可控）。
//! - 返回带出处（绝对路径）与命中片段，供前端交给大模型组织答案时标注来源。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};

// ───────────────────────────── 配置 ─────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeConfig {
    /// Obsidian 库根目录，默认 E:\知识库
    pub vault_path: String,
    /// 建索引时跳过的一级目录（.obsidian / .git 等）
    #[serde(default = "default_excludes")]
    pub exclude_dirs: Vec<String>,
}

fn default_excludes() -> Vec<String> {
    vec![
        ".obsidian".into(),
        ".git".into(),
        ".workbuddy".into(),
        ".smart-env".into(),
        ".llm-wiki".into(),
        ".trash".into(),
    ]
}

impl Default for KnowledgeConfig {
    fn default() -> Self {
        Self {
            vault_path: r"E:\知识库".to_string(),
            exclude_dirs: default_excludes(),
        }
    }
}

fn kb_config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager as _;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位数据目录：{e}"))?;
    Ok(dir.join("knowledge.json"))
}

#[tauri::command]
pub fn kb_load_config(app: tauri::AppHandle) -> Result<KnowledgeConfig, String> {
    let p = kb_config_path(&app)?;
    if !p.exists() {
        return Ok(KnowledgeConfig::default());
    }
    let text = std::fs::read_to_string(&p).map_err(|e| format!("读取 knowledge.json 失败：{e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("knowledge.json 不是合法 JSON：{e}"))
}

#[tauri::command]
pub fn kb_save_config(app: tauri::AppHandle, config: KnowledgeConfig) -> Result<(), String> {
    let p = kb_config_path(&app)?;
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建数据目录失败：{e}"))?;
    }
    let changed_path = {
        let guard = kb_cfg().lock().map_err(|e| e.to_string())?;
        guard.as_ref().map(|c| c.vault_path != config.vault_path).unwrap_or(true)
    };
    let tmp = p.with_extension("json.tmp");
    let data = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, data).map_err(|e| format!("写入配置失败：{e}"))?;
    std::fs::rename(&tmp, &p).map_err(|e| format!("落盘配置失败：{e}"))?;
    // 同步内存里的配置，rebuild / ensure_started 都读它
    if let Ok(mut guard) = kb_cfg().lock() {
        *guard = Some(config.clone());
    }
    // 路径变了就重建索引
    if changed_path {
        rebuild(&config);
    }
    Ok(())
}

// ───────────────────────────── 索引状态 ─────────────────────────────

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Doc {
    pub path: String,
    pub title: String,
    /// 正文（小写化，用于匹配）
    pub body: String,
    /// 原文（保留大小写，用于截取片段展示）
    pub raw: String,
}

#[derive(Default)]
struct IndexInner {
    ready: bool,
    building: bool,
    docs: Vec<Doc>,
    root: String,
}

static KB: OnceLock<Arc<Mutex<IndexInner>>> = OnceLock::new();
static KB_CONFIG: OnceLock<Arc<Mutex<Option<KnowledgeConfig>>>> = OnceLock::new();
static STARTED: AtomicBool = AtomicBool::new(false);
static SCANNED: AtomicUsize = AtomicUsize::new(0);

fn kb() -> &'static Arc<Mutex<IndexInner>> {
    KB.get_or_init(|| Arc::new(Mutex::new(IndexInner::default())))
}
fn kb_cfg() -> &'static Arc<Mutex<Option<KnowledgeConfig>>> {
    KB_CONFIG.get_or_init(|| Arc::new(Mutex::new(None)))
}

/// 应用启动时登记配置目录（不加载），与 file_index::prime 同范式。
pub fn prime(app: &tauri::AppHandle) {
    let cfg = kb_load_config(app.clone()).unwrap_or_default();
    if let Ok(mut g) = kb_cfg().lock() {
        *g = Some(cfg);
    }
}

fn ensure_started() {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let cfg = kb_cfg().lock().ok().and_then(|g| g.clone()).unwrap_or_default();
    rebuild(&cfg);
}

fn rebuild(cfg: &KnowledgeConfig) {
    {
        let mut g = kb().lock().unwrap_or_else(|e| e.into_inner());
        g.ready = false;
        g.building = true;
        g.docs.clear();
        g.root = cfg.vault_path.clone();
    }
    SCANNED.store(0, Ordering::Relaxed);
    let cfg = cfg.clone();
    std::thread::spawn(move || {
        let root = PathBuf::from(&cfg.vault_path);
        if !root.exists() {
            finish(Vec::new(), &cfg.vault_path);
            return;
        }
        let mut docs = Vec::new();
        let mut stack = vec![root];
        while let Some(dir) = stack.pop() {
            let rd = match std::fs::read_dir(&dir) {
                Ok(r) => r,
                Err(_) => continue,
            };
            for entry in rd.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                let path = entry.path();
                if path.is_dir() {
                    if !cfg.exclude_dirs.iter().any(|x| x.eq_ignore_ascii_case(&name)) {
                        stack.push(path);
                    }
                    continue;
                }
                let is_md = path
                    .extension()
                    .and_then(|x| x.to_str())
                    .map(|x| x.eq_ignore_ascii_case("md"))
                    .unwrap_or(false);
                if !is_md {
                    continue;
                }
                if let Ok(raw) = std::fs::read_to_string(&path) {
                    let title = strip_frontmatter_title(&raw)
                        .unwrap_or_else(|| name.trim_end_matches(".md").to_string());
                    docs.push(Doc {
                        path: path.to_string_lossy().into_owned(),
                        title,
                        body: raw.to_lowercase(),
                        raw,
                    });
                    SCANNED.fetch_add(1, Ordering::Relaxed);
                }
            }
        }
        finish(docs, &cfg.vault_path);
    });
}

fn finish(docs: Vec<Doc>, root: &str) {
    let mut g = kb().lock().unwrap_or_else(|e| e.into_inner());
    g.docs = docs;
    g.root = root.to_string();
    g.ready = true;
    g.building = false;
}

/// 从 YAML frontmatter 里取 title，或直接取第一个 # 标题。
fn strip_frontmatter_title(raw: &str) -> Option<String> {
    for line in raw.lines().take(60) {
        let t = line.trim();
        if let Some(v) = t.strip_prefix("title:") {
            let v = v.trim().trim_matches('"').trim_matches('\'').trim();
            if !v.is_empty() {
                return Some(v.to_string());
            }
        }
        if let Some(v) = t.strip_prefix("# ") {
            let v = v.trim();
            if !v.is_empty() {
                return Some(v.to_string());
            }
        }
    }
    None
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeStatus {
    pub ready: bool,
    pub building: bool,
    pub count: usize,
    pub scanned: usize,
    pub root: String,
}

#[tauri::command]
pub fn kb_status() -> KnowledgeStatus {
    ensure_started();
    let g = kb().lock().unwrap_or_else(|e| e.into_inner());
    KnowledgeStatus {
        ready: g.ready,
        building: g.building,
        count: g.docs.len(),
        scanned: SCANNED.load(Ordering::Relaxed),
        root: g.root.clone(),
    }
}

#[tauri::command]
pub fn kb_rebuild() -> bool {
    let cfg = kb_cfg().lock().ok().and_then(|g| g.clone()).unwrap_or_default();
    let g = kb().lock().unwrap_or_else(|e| e.into_inner());
    if g.building {
        return false;
    }
    drop(g);
    rebuild(&cfg);
    true
}

// ───────────────────────────── 检索 ─────────────────────────────

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeHit {
    /// 文件绝对路径（出处）
    pub path: String,
    pub title: String,
    /// 命中片段（围绕关键词截取，保留原文）
    pub snippet: String,
    /// 命中次数（相关性粗排）
    pub score: usize,
}

/// 中文友好的切片：整句 + 2-gram。英文/数字按空白切词。
fn query_terms(q: &str) -> Vec<String> {
    let mut terms = Vec::new();
    let q = q.trim().to_lowercase();
    if q.is_empty() {
        return terms;
    }
    // 整句优先（权重最高，放在最前）
    terms.push(q.clone());
    // 中文 2-gram
    let chars: Vec<char> = q.chars().collect();
    if chars.len() >= 2 {
        for w in chars.windows(2) {
            let s: String = w.iter().collect();
            if !s.trim().is_empty() && !terms.contains(&s) {
                terms.push(s);
            }
        }
    }
    // 按空白切出的英文/数字词
    for word in q.split_whitespace() {
        if word.len() >= 2 && !terms.contains(&word.to_string()) {
            terms.push(word.to_string());
        }
    }
    terms
}

/// 在原文里围绕第一个命中位置截取片段（保留大小写原文）。
fn make_snippet(raw: &str, term: &str, max_chars: usize) -> String {
    let lower = raw.to_lowercase();
    let pos = lower.find(term).unwrap_or(0);
    let chars: Vec<char> = raw.chars().collect();
    // 字节位置 → 字符位置
    let char_pos = raw[..pos].chars().count();
    let start = char_pos.saturating_sub(max_chars / 3);
    let end = (char_pos + max_chars).min(chars.len());
    let mut s: String = chars[start..end].iter().collect();
    if start > 0 {
        s.insert_str(0, "…");
    }
    if end < chars.len() {
        s.push('…');
    }
    s
}

/// 全文检索：返回按命中次数排序的 Top-K 片段。
#[tauri::command]
pub fn kb_search(query: String, limit: Option<usize>) -> Vec<KnowledgeHit> {
    ensure_started();
    let cap = limit.unwrap_or(8).clamp(1, 30);
    let terms = query_terms(&query);
    if terms.is_empty() {
        return Vec::new();
    }
    let g = kb().lock().unwrap_or_else(|e| e.into_inner());
    if !g.ready {
        return Vec::new();
    }
    let mut hits: Vec<KnowledgeHit> = Vec::new();
    for doc in &g.docs {
        let mut score = 0usize;
        let mut first_term = terms[0].as_str();
        for (i, t) in terms.iter().enumerate() {
            let mut from = 0usize;
            let mut n = 0usize;
            while let Some(idx) = doc.body[from..].find(t) {
                n += 1;
                // 整句命中权重 5，2-gram 权重 1
                score += if i == 0 { 5 } else { 1 };
                from += idx + t.len().max(1);
                if from >= doc.body.len() || n >= 50 {
                    break;
                }
            }
            if n > 0 && i > 0 {
                first_term = t;
            }
        }
        if score > 0 {
            hits.push(KnowledgeHit {
                path: doc.path.clone(),
                title: doc.title.clone(),
                snippet: make_snippet(&doc.raw, first_term, 240),
                score,
            });
        }
    }
    hits.sort_by(|a, b| b.score.cmp(&a.score));
    hits.truncate(cap);
    hits
}

/// 读取单个文件全文（前端要展开出处时用）。
#[tauri::command]
pub fn kb_read_file(path: String) -> Result<String, String> {
    // 只允许读索引内已登记的路径，避免任意文件读取
    let g = kb().lock().unwrap_or_else(|e| e.into_inner());
    if !g.docs.iter().any(|d| d.path == path) {
        return Err("该路径不在知识库索引内".to_string());
    }
    std::fs::read_to_string(&path).map_err(|e| format!("读取文件失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_terms_chinese_bigrams() {
        let t = query_terms("光伏减碳");
        assert_eq!(t[0], "光伏减碳");
        assert!(t.contains(&"光伏".to_string()));
        assert!(t.contains(&"伏减".to_string()));
        assert!(t.contains(&"减碳".to_string()));
    }

    #[test]
    fn snippet_keeps_raw_case() {
        let raw = "CIGS 薄膜光伏组件的减碳效益显著，可用于 BIPV。".repeat(20);
        let s = make_snippet(&raw, "减碳", 60);
        assert!(s.contains("减碳"));
        assert!(s.len() <= 70);
    }
}
