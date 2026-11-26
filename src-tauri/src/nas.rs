//! NAS 模块：通过 WebDAV / HTTPS 访问飞牛 NAS。
//!
//! 设计要点：
//! - 所有请求走 ureq 阻塞 I/O，统一在 spawn_blocking 里执行，绝不冻结主线程。
//! - 配置（地址 / 用户 / 密码）存 app_data_dir/nas.json，原子写，绝不入库、不上传。
//! - 支持 WebDAV 标准方法：PROPFIND（列目录）、GET（下载）、PUT（上传）、
//!   MKCOL（建目录）、DELETE（删除）。飞牛 NAS 的 WebDAV 走 HTTPS 401 Basic 认证。
//! - 目录项用手写的极简 DAV XML 解析（不引额外 crate），容纳常见的 <d:...> 与无前缀两种写法。

use std::io::Read;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};

// ───────────────────────────── 配置 ─────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NasConfig {
    /// WebDAV 根地址，例如 https://192.168.1.50:5006
    pub url: String,
    pub user: String,
    pub password: String,
    /// NAS 上 WebDAV 服务的挂载路径前缀，例如 /dav。为空表示根路径。
    pub remote_root: String,
    /// 单个请求超时秒数
    #[serde(default = "default_timeout")]
    pub timeout_sec: u64,
}

fn default_timeout() -> u64 {
    20
}

fn nas_config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager as _;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位数据目录：{e}"))?;
    Ok(dir.join("nas.json"))
}

#[tauri::command]
pub fn nas_load_config(app: tauri::AppHandle) -> Result<NasConfig, String> {
    let p = nas_config_path(&app)?;
    if !p.exists() {
        return Ok(NasConfig::default());
    }
    let text = std::fs::read_to_string(&p).map_err(|e| format!("读取 nas.json 失败：{e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("nas.json 不是合法 JSON：{e}"))
}

#[tauri::command]
pub fn nas_save_config(app: tauri::AppHandle, config: NasConfig) -> Result<(), String> {
    let p = nas_config_path(&app)?;
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建数据目录失败：{e}"))?;
    }
    // 原子写：先临时文件再 rename，避免中途崩溃损坏配置
    let tmp = p.with_extension("json.tmp");
    let data = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, data).map_err(|e| format!("写入配置失败：{e}"))?;
    std::fs::rename(&tmp, &p).map_err(|e| format!("落盘配置失败：{e}"))?;
    Ok(())
}

// ───────────────────────────── 工具 ─────────────────────────────

static AGENT: OnceLock<ureq::Agent> = OnceLock::new();
fn agent() -> &'static ureq::Agent {
    AGENT.get_or_init(|| ureq::AgentBuilder::new().build())
}

/// 把用户在 UI 里填的地址 / 相对路径拼成完整 WebDAV URL。
/// - base 必须以 http(s) 开头
/// - rel 为 NAS 内部相对路径，用 / 分隔；自动补前导 /
fn build_url(cfg: &NasConfig, rel: &str) -> Result<String, String> {
    let base = cfg.url.trim().trim_end_matches('/');
    if !(base.starts_with("http://") || base.starts_with("https://")) {
        return Err("服务器地址必须以 http:// 或 https:// 开头".to_string());
    }
    let root = cfg.remote_root.trim().trim_matches('/');
    let rel = rel.trim().trim_matches('/');
    let mut parts: Vec<&str> = Vec::new();
    if !root.is_empty() {
        parts.push(root);
    }
    if !rel.is_empty() {
        parts.push(rel);
    }
    if parts.is_empty() {
        Ok(base.to_string() + "/")
    } else {
        Ok(format!("{}/{}", base, parts.join("/")))
    }
}

/// 构造带 Basic 认证的请求：手动 base64 编码 "user:pass" 并设置 Authorization 头。
/// ureq 2.x 没有 .auth() 方法，必须自己拼。账号为空则不加认证（匿名访问）。
fn with_auth(req: ureq::Request, cfg: &NasConfig) -> ureq::Request {
    use base64::Engine as _;
    let r = req.set(
        "User-Agent",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DeskOverlay/0.3.0",
    );
    if !cfg.user.is_empty() {
        let token = base64::engine::general_purpose::STANDARD.encode(
            format!("{}:{}", cfg.user, cfg.password).as_bytes(),
        );
        r.set("Authorization", &format!("Basic {}", token))
    } else {
        r
    }
}

/// 统一错误：把 HTTP 状态码与响应体摘要带回来，便于前端展示真实原因。
fn err_of(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(code, resp) => {
            let mut body = String::new();
            let _ = resp.into_reader().take(200).read_to_string(&mut body);
            format!("HTTP {code}：{}", body.trim().chars().take(120).collect::<String>())
        }
        other => format!("网络错误：{other}"),
    }
}

// ───────────────────────────── 目录项 + DAV XML 解析 ─────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NasEntry {
    /// 显示名
    pub name: String,
    /// 相对 NAS WebDAV 根的路径（供后续进入 / 下载）
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    /// 最后修改时间（服务器原始字符串）
    pub modified: String,
}

/// 极简解析 PROPFIND 的 207 XML。只取每个 <response> 的 href / resourcetype / getcontentlength /
/// getlastmodified。用标签局部名匹配，兼容 <d:href>、<D:href>、<href>。
fn parse_propfind(xml: &str, cfg: &NasConfig, rel_dir: &str) -> Vec<NasEntry> {
    let mut out = Vec::new();
    // 以 response 切块（大小写不敏感）
    let lower = xml.to_ascii_lowercase();
    let mut pos = 0usize;
    while let Some(rel) = lower[pos..].find("<response") {
        let start = pos + rel;
        // 找到该 response 的结束
        let end_rel = lower[start..].find("</response>").unwrap_or(lower.len() - start);
        let end = start + end_rel + "</response>".len().min(lower.len() - start);
        let block = &xml[start..end.min(xml.len())];
        pos = end.min(xml.len());

        let href = match tag_value(block, "href") {
            Some(h) => decode_uri(&h),
            None => continue,
        };
        // href 是 URL 路径，需要还原成 NAS 内部相对路径
        let path = href_to_relative(&href, cfg);
        // 跳过请求目录本身（PROPFIND Depth:1 会把它也列出来）
        let req_rel = rel_dir.trim().trim_matches('/');
        if path.is_empty() || path.trim_matches('/') == req_rel {
            continue;
        }
        let is_dir = has_tag(block, "collection");
        let size = tag_value(block, "getcontentlength")
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(0);
        let modified = tag_value(block, "getlastmodified").unwrap_or_default();
        let name = path.rsplit('/').next().unwrap_or(&path).to_string();
        out.push(NasEntry { name, path, is_dir, size, modified });
    }
    out
}

/// 取某个标签的文本内容（按局部名匹配，忽略命名空间前缀与大小写）。
fn tag_value(block: &str, local: &str) -> Option<String> {
    let lower = block.to_ascii_lowercase();
    let pat_open = format!("<{}", local.to_ascii_lowercase());
    let mut search = 0usize;
    while let Some(i) = lower[search..].find(&pat_open) {
        let abs = search + i;
        let after = &block[abs + pat_open.len()..];
        // 下一个字符必须是 '>'、空格、':' 或属性开始；排除 collection 命中 collect 之类
        let first = after.chars().next()?;
        if !(first == '>' || first == ' ' || first == ':' || first == '/') {
            search = abs + pat_open.len();
            continue;
        }
        let open_end_rel = lower[abs..].find('>')?;
        let content_start = abs + open_end_rel + 1;
        let close_pat = format!("</{}", local.to_ascii_lowercase());
        // 闭合标签可能带前缀，找 "local>" 结尾
        let close_rel = lower[content_start..].find(&close_pat)?;
        let content_end = content_start + close_rel;
        return Some(block[content_start..content_end].trim().to_string());
    }
    None
}

fn has_tag(block: &str, local: &str) -> bool {
    let lower = block.to_ascii_lowercase();
    let pat = format!("<{}", local.to_ascii_lowercase());
    let mut search = 0usize;
    while let Some(i) = lower[search..].find(&pat) {
        let abs = search + i;
        let after = &lower[abs + pat.len()..];
        if let Some(c) = after.chars().next() {
            if c == '>' || c == ' ' || c == ':' || c == '/' {
                return true;
            }
        }
        search = abs + pat.len();
    }
    false
}

/// URI 百分号解码（%XX → 字节）。WebDAV href 里的中文通常是 %E4%B8%AD 形式。
fn decode_uri(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push(h * 16 + l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// 把 href（形如 /dav/文件夹/文件.md 或 https://host/dav/...）转成相对 remote_root 的路径。
fn href_to_relative(href: &str, cfg: &NasConfig) -> String {
    // 去掉 scheme://host
    let mut p = href.to_string();
    if let Some(i) = p.find("://") {
        let rest = &p[i + 3..];
        if let Some(slash) = rest.find('/') {
            p = rest[slash..].to_string();
        }
    }
    p = p.trim_matches('/').to_string();
    let root = cfg.remote_root.trim().trim_matches('/');
    if !root.is_empty() {
        let prefix = format!("{}/", root);
        if p.starts_with(&prefix) {
            p = p[prefix.len()..].to_string();
        } else if p == root {
            p.clear();
        }
    }
    p
}

// ───────────────────────────── Tauri 命令 ─────────────────────────────

/// 测试连接：对根目录发 PROPFIND Depth:0，成功即认为配置可用。
#[tauri::command]
pub async fn nas_test_connection(cfg: NasConfig) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let url = build_url(&cfg, "")?;
        let resp = with_auth(agent().request("PROPFIND", &url), &cfg)
            .set("Depth", "0")
            .set("Content-Type", "application/xml; charset=utf-8")
            .timeout(Duration::from_secs(cfg.timeout_sec))
            .send_string("<?xml version=\"1.0\"?><d:propfind xmlns:d=\"DAV:\"><d:prop><d:displayname/></d:prop></d:propfind>")
            .map_err(err_of)?;
        Ok(format!("连接成功（HTTP {}）", resp.status()))
    })
    .await
    .map_err(|e| format!("网络任务执行失败：{e}"))?
}

/// 列出目录内容。
#[tauri::command]
pub async fn nas_list(cfg: NasConfig, path: String) -> Result<Vec<NasEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let url = build_url(&cfg, &path)?;
        let body = "<?xml version=\"1.0\"?><d:propfind xmlns:d=\"DAV:\"><d:allprop/></d:propfind>";
        let resp = with_auth(agent().request("PROPFIND", &url), &cfg)
            .set("Depth", "1")
            .set("Content-Type", "application/xml; charset=utf-8")
            .timeout(Duration::from_secs(cfg.timeout_sec))
            .send_string(body)
            .map_err(err_of)?;
        let mut xml = String::new();
        resp.into_reader()
            .take(8 * 1024 * 1024)
            .read_to_string(&mut xml)
            .map_err(|e| format!("读取目录响应失败：{e}"))?;
        let mut entries = parse_propfind(&xml, &cfg, &path);
        // 目录在前，其次按名字排序
        entries.sort_by(|a, b| {
            b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(entries)
    })
    .await
    .map_err(|e| format!("网络任务执行失败：{e}"))?
}

/// 从 NAS 下载文件到本地路径。
#[tauri::command]
pub async fn nas_download(
    cfg: NasConfig,
    remote_path: String,
    local_path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let url = build_url(&cfg, &remote_path)?;
        let resp = with_auth(agent().get(&url), &cfg)
            .timeout(Duration::from_secs(cfg.timeout_sec))
            .call()
            .map_err(err_of)?;
        let mut reader = resp.into_reader();
        let mut file = std::fs::File::create(&local_path)
            .map_err(|e| format!("创建本地文件失败：{e}"))?;
        std::io::copy(&mut reader, &mut file)
            .map_err(|e| format!("写入本地文件失败：{e}"))?;
        Ok(local_path)
    })
    .await
    .map_err(|e| format!("网络任务执行失败：{e}"))?
}

/// 上传本地文件到 NAS（PUT）。
#[tauri::command]
pub async fn nas_upload(
    cfg: NasConfig,
    local_path: String,
    remote_path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&local_path).map_err(|e| format!("读取本地文件失败：{e}"))?;
        let url = build_url(&cfg, &remote_path)?;
        with_auth(agent().put(&url), &cfg)
            .set("Content-Type", "application/octet-stream")
            .timeout(Duration::from_secs(cfg.timeout_sec))
            .send_bytes(&bytes)
            .map_err(err_of)?;
        Ok(remote_path)
    })
    .await
    .map_err(|e| format!("网络任务执行失败：{e}"))?
}

/// 新建目录（MKCOL）。
#[tauri::command]
pub async fn nas_mkdir(cfg: NasConfig, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let url = build_url(&cfg, &path)?;
        with_auth(agent().request("MKCOL", &url), &cfg)
            .timeout(Duration::from_secs(cfg.timeout_sec))
            .call()
            .map_err(err_of)?;
        Ok(())
    })
    .await
    .map_err(|e| format!("网络任务执行失败：{e}"))?
}

/// 删除文件或目录（DELETE）。
#[tauri::command]
pub async fn nas_delete(cfg: NasConfig, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let url = build_url(&cfg, &path)?;
        with_auth(agent().delete(&url), &cfg)
            .timeout(Duration::from_secs(cfg.timeout_sec))
            .call()
            .map_err(err_of)?;
        Ok(())
    })
    .await
    .map_err(|e| format!("网络任务执行失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> NasConfig {
        NasConfig {
            url: "https://192.168.1.50:5006".into(),
            user: "admin".into(),
            password: "pw".into(),
            remote_root: "dav".into(),
            timeout_sec: 20,
        }
    }

    #[test]
    fn build_url_joins_root_and_rel() {
        assert_eq!(build_url(&cfg(), "文件夹/a.md").unwrap(), "https://192.168.1.50:5006/dav/文件夹/a.md");
        assert_eq!(build_url(&cfg(), "").unwrap(), "https://192.168.1.50:5006/dav/");
    }

    #[test]
    fn decode_uri_handles_chinese() {
        assert_eq!(decode_uri("%E6%96%87%E4%BB%B6.md"), "文件.md");
    }

    #[test]
    fn parse_propfind_extracts_entries() {
        let xml = r#"<?xml version="1.0"?>
          <d:multistatus xmlns:d="DAV:">
            <d:response>
              <d:href>/dav/</d:href>
              <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat>
            </d:response>
            <d:response>
              <d:href>/dav/%E6%96%87%E4%BB%B6%E5%A4%B9/</d:href>
              <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype>
              <d:getlastmodified>Mon, 01 Jan 2024 00:00:00 GMT</d:getlastmodified></d:prop></d:propstat>
            </d:response>
            <d:response>
              <d:href>/dav/a.md</d:href>
              <d:propstat><d:prop><d:resourcetype/><d:getcontentlength>123</d:getcontentlength></d:prop></d:propstat>
            </d:response>
          </d:multistatus>"#;
        let entries = parse_propfind(xml, &cfg(), "");
        assert_eq!(entries.len(), 2, "应跳过根目录自身");
        assert!(entries.iter().any(|e| e.name == "文件夹" && e.is_dir));
        assert!(entries.iter().any(|e| e.name == "a.md" && e.size == 123 && !e.is_dir));
    }
}
