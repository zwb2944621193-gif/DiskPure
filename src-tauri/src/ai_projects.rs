use crate::models::{AiCleanResult, AiProjectGroup, AiProjectItem, AiScanReport};
use crate::safety::{
    app_data_dir, append_audit, check_protected_path, is_reparse_point, normalize_lower,
    safe_delete_path,
};
use chrono::{DateTime, Local};
use rayon::prelude::*;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime};
use walkdir::WalkDir;

const CLEANABLE_DIR_NAMES: &[&str] = &[
    "node_modules",
    "target",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".vite",
    ".turbo",
    ".parcel-cache",
    ".cache",
    "wheels",
    ".gradle",
    "obj",
    "out",
];

const MODEL_EXTENSIONS: &[&str] = &["safetensors", "gguf", "ggml", "pt", "pth", "ckpt", "onnx"];

const EXCLUDED_DOC_DIRS: &[&str] = &[
    "adobe",
    "blackmagic design",
    "wechat files",
    "xwechat_files",
    "tencent files",
    "euro truck simulator 2",
    "rockstar games",
    "frontier developments",
    "cfsystem",
    "kook",
    "tencentmeeting",
    "feedbackhub",
    "my music",
    "my pictures",
    "my videos",
    "自定义 office 模板",
    "marvel's spider-man miles morales",
    "leidian9",
    "leidian14",
];

const EXCLUDED_PROFILE_DIRS: &[&str] = &[
    "appdata",
    "application data",
    "contacts",
    "cookies",
    "desktop",
    "documents",
    "downloads",
    "favorites",
    "links",
    "local settings",
    "music",
    "my documents",
    "nethood",
    "onedrive",
    "pictures",
    "printhood",
    "recent",
    "saved games",
    "searches",
    "sendto",
    "start menu",
    "templates",
    "videos",
    "ansel",
    "intelgraphicsprofiles",
    ".ssh",
    ".android",
    ".cargo",
    ".rustup",
    ".npm",
    ".idlerc",
    ".jssc",
    ".mixly",
    ".jianying",
    ".ld9virtualbox",
    ".limpc",
    ".insomniac",
    ".local",
    ".cache",
];

fn custom_roots_file() -> PathBuf {
    app_data_dir().join("ai_scan_roots.json")
}

pub fn load_custom_ai_roots() -> Vec<String> {
    fs::read_to_string(custom_roots_file())
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
}

pub fn save_custom_ai_roots(roots: &[String]) {
    if let Ok(json) = serde_json::to_string_pretty(roots) {
        let _ = fs::write(custom_roots_file(), json);
    }
}

pub fn add_custom_ai_root(dir_path: &str) -> Result<Vec<String>, String> {
    let p = PathBuf::from(dir_path.trim());
    if !p.exists() || !p.is_dir() {
        return Err("所选路径不存在或不是文件夹".to_string());
    }
    let mut roots = load_custom_ai_roots();
    let norm = normalize_lower(&p);
    if !roots.iter().any(|r| normalize_lower(Path::new(r)) == norm) {
        roots.push(p.to_string_lossy().to_string());
        save_custom_ai_roots(&roots);
    }
    Ok(roots)
}

pub fn remove_custom_ai_root(dir_path: &str) -> Vec<String> {
    let norm = normalize_lower(Path::new(dir_path));
    let mut roots = load_custom_ai_roots();
    roots.retain(|r| normalize_lower(Path::new(r)) != norm);
    save_custom_ai_roots(&roots);
    roots
}

fn fmt_systime(st: Option<SystemTime>) -> String {
    st.map(|t| {
        let dt: DateTime<Local> = t.into();
        dt.format("%Y-%m-%d %H:%M").to_string()
    })
    .unwrap_or_else(|| "-".to_string())
}

fn read_text_head(path: &Path, max_bytes: usize) -> Option<String> {
    let mut f = fs::File::open(path).ok()?;
    let mut buf = vec![0u8; max_bytes];
    let n = f.read(&mut buf).ok()?;
    buf.truncate(n);
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

fn extract_readme_summary(dir: &Path) -> Option<String> {
    for name in ["README.md", "readme.md", "README.zh.md", "README_CN.md", "SKILL.md"] {
        let p = dir.join(name);
        if let Some(txt) = read_text_head(&p, 4096) {
            let mut title: Option<String> = None;
            let mut body: Option<String> = None;
            let mut in_frontmatter = false;
            for (idx, raw_line) in txt.lines().enumerate() {
                let line = raw_line.trim();
                if idx == 0 && line == "---" {
                    in_frontmatter = true;
                    continue;
                }
                if in_frontmatter {
                    if line == "---" {
                        in_frontmatter = false;
                    } else if let Some(rest) = line.strip_prefix("description:") {
                        let d = rest.trim().trim_matches('"').trim_matches('\'');
                        if !d.is_empty() {
                            return Some(truncate_chars(d, 100));
                        }
                    }
                    continue;
                }
                if line.is_empty()
                    || line.starts_with("![")
                    || line.starts_with("[![")
                    || line.starts_with("<img")
                    || line.starts_with("```")
                    || line.starts_with("---")
                    || line.starts_with("===")
                {
                    continue;
                }
                if let Some(h) = line.strip_prefix('#') {
                    let clean = h.trim_start_matches('#').trim();
                    if !clean.is_empty() && title.is_none() {
                        title = Some(clean.to_string());
                    }
                    continue;
                }
                if line.len() >= 6 {
                    let clean = line
                        .replace("**", "")
                        .replace('`', "")
                        .trim_start_matches(['-', '*', '>', ' '])
                        .trim()
                        .to_string();
                    if !clean.is_empty() {
                        body = Some(clean);
                        break;
                    }
                }
            }
            match (title, body) {
                (Some(t), Some(b)) if t != b => {
                    return Some(truncate_chars(&format!("{} — {}", t, b), 108));
                }
                (Some(t), _) => return Some(truncate_chars(&t, 100)),
                (_, Some(b)) => return Some(truncate_chars(&b, 100)),
                _ => {}
            }
        }
    }
    None
}

fn extract_manifest_info(dir: &Path, tags: &mut BTreeSet<String>) -> Option<String> {
    let mut desc: Option<String> = None;

    // package.json
    let pkg_path = dir.join("package.json");
    if let Some(txt) = read_text_head(&pkg_path, 16384) {
        tags.insert("Node.js".to_string());
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
            if let Some(d) = v.get("description").and_then(|x| x.as_str()) {
                let d = d.trim();
                if !d.is_empty() && desc.is_none() {
                    desc = Some(truncate_chars(d, 100));
                }
            }
            let lower = txt.to_ascii_lowercase();
            if lower.contains("\"react\"") {
                tags.insert("React".to_string());
            }
            if lower.contains("\"next\"") {
                tags.insert("Next.js".to_string());
            }
            if lower.contains("\"@tauri-apps") {
                tags.insert("Tauri".to_string());
            }
            if lower.contains("\"electron\"") {
                tags.insert("Electron".to_string());
            }
            if lower.contains("openai")
                || lower.contains("anthropic")
                || lower.contains("langchain")
                || lower.contains("modelcontextprotocol")
                || lower.contains("deepseek")
            {
                tags.insert("AI/LLM".to_string());
            }
        }
    }

    // pyproject.toml / requirements.txt
    for py_manifest in ["pyproject.toml", "requirements.txt"] {
        let p = dir.join(py_manifest);
        if let Some(txt) = read_text_head(&p, 16384) {
            tags.insert("Python".to_string());
            let lower = txt.to_ascii_lowercase();
            if lower.contains("torch") || lower.contains("transformers") || lower.contains("diffusers") {
                tags.insert("PyTorch/深度学习".to_string());
            }
            if lower.contains("openai")
                || lower.contains("anthropic")
                || lower.contains("langchain")
                || lower.contains("mcp")
                || lower.contains("litellm")
            {
                tags.insert("AI Agent".to_string());
            }
            if lower.contains("fastapi") || lower.contains("uvicorn") || lower.contains("gradio") {
                tags.insert("Web/API 服务".to_string());
            }
            if desc.is_none() && py_manifest == "pyproject.toml" {
                for line in txt.lines() {
                    let trimmed = line.trim();
                    if let Some(rest) = trimmed.strip_prefix("description") {
                        if let Some(val) = rest.split('=').nth(1) {
                            let clean = val.trim().trim_matches('"').trim_matches('\'');
                            if !clean.is_empty() {
                                desc = Some(truncate_chars(clean, 100));
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    // Cargo.toml
    for cargo_p in [dir.join("Cargo.toml"), dir.join("src-tauri").join("Cargo.toml")] {
        if let Some(txt) = read_text_head(&cargo_p, 8192) {
            tags.insert("Rust".to_string());
            if desc.is_none() {
                for line in txt.lines() {
                    let trimmed = line.trim();
                    if let Some(rest) = trimmed.strip_prefix("description") {
                        if let Some(val) = rest.split('=').nth(1) {
                            let clean = val.trim().trim_matches('"');
                            if !clean.is_empty() {
                                desc = Some(truncate_chars(clean, 100));
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    if dir.join(".git").exists() {
        tags.insert("Git 仓库".to_string());
    }
    if dir.join("Dockerfile").exists() || dir.join("docker-compose.yml").exists() {
        tags.insert("Docker".to_string());
    }

    desc
}

/// Checks if a directory looks like a project / AI workspace / dataset / environment.
fn is_candidate_project_dir(dir: &Path) -> bool {
    let markers = [
        ".git",
        "package.json",
        "pyproject.toml",
        "requirements.txt",
        "Cargo.toml",
        "src-tauri",
        "README.md",
        "readme.md",
        "Dockerfile",
        "go.mod",
        "CMakeLists.txt",
        "node_modules",
        ".venv",
        "venv",
        "pyvenv.cfg",
        "SKILL.md",
    ];
    for m in markers {
        if dir.join(m).exists() {
            return true;
        }
    }
    // Or contains Python/TS/JS/model/notebook/archive files at top level
    if let Ok(rd) = fs::read_dir(dir) {
        let mut code_or_ai_hits = 0usize;
        for entry in rd.flatten().take(40) {
            let p = entry.path();
            if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                let el = ext.to_ascii_lowercase();
                if matches!(
                    el.as_str(),
                    "py" | "ipynb"
                        | "ts"
                        | "tsx"
                        | "js"
                        | "rs"
                        | "safetensors"
                        | "gguf"
                        | "pt"
                        | "pth"
                        | "ckpt"
                        | "onnx"
                        | "jsonl"
                        | "parquet"
                        | "csv"
                        | "md"
                        | "docx"
                        | "pdf"
                        | "zip"
                        | "whl"
                ) {
                    code_or_ai_hits += 1;
                    if code_or_ai_hits >= 1 {
                        return true;
                    }
                }
            }
            if p.is_dir() {
                let sub = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if matches!(
                    sub.as_str(),
                    "src" | "app" | "models" | "scripts" | "prompts" | "agents" | "data" | "output" | "outputs" | "dist" | "lib" | "bin"
                ) {
                    return true;
                }
            }
        }
    }
    false
}

/// Normalizes folder names into a shared Project Family key & display name
/// so related copies, backups, worktrees, frontends/backends, and runner dirs cluster together.
pub fn derive_project_family(folder_name: &str, is_ai_ecosystem: bool) -> (String, String) {
    let raw = folder_name.trim().trim_start_matches('.');
    let lower = raw.to_ascii_lowercase();

    // Known general AI tools & model ecosystems
    if lower.starts_with("t3code") || lower.starts_with("t3-") || lower.starts_with("t3_") || lower == "t3" {
        return ("t3code".to_string(), "T3 Code / T3 生态".to_string());
    }
    if lower.starts_with("deepseek") || lower.starts_with("dsh") || lower.starts_with("dsh-") {
        return ("deepseek-harness".to_string(), "DeepSeek 工作区".to_string());
    }
    if lower.starts_with("claude") {
        return ("claude-ai".to_string(), "Claude AI 工具与配置".to_string());
    }
    if lower.starts_with("codex") {
        return ("codex-ai".to_string(), "Codex AI 工具与配置".to_string());
    }
    if lower.starts_with("gemini") || lower.starts_with("antigravity") {
        return ("antigravity-gemini".to_string(), "Gemini / Antigravity 数据".to_string());
    }
    if lower.starts_with("cursor") {
        return ("cursor-ai".to_string(), "Cursor AI 数据".to_string());
    }
    if lower.starts_with("workbuddy") || lower.starts_with("codebuddy") {
        return ("workbuddy".to_string(), "WorkBuddy / CodeBuddy AI".to_string());
    }
    if lower.starts_with("agent-") || lower == "agents" {
        return ("agent-hub".to_string(), "Agent Desktop / Hub 工具".to_string());
    }
    if lower.contains("lmstudio")
        || lower == "ollama"
        || lower == "huggingface"
        || lower == "modelscope"
        || lower == "torch"
        || lower == "models"
        || lower.contains("comfyui")
        || lower.contains("stable-diffusion")
    {
        return (
            format!("model_{}", lower),
            match lower.as_str() {
                "lmstudio" => "LM Studio 本地大模型".to_string(),
                "ollama" => "Ollama 本地大模型".to_string(),
                "huggingface" => "HuggingFace 模型缓存".to_string(),
                "modelscope" => "ModelScope 魔搭模型缓存".to_string(),
                "torch" => "PyTorch 权重缓存".to_string(),
                "models" => "本地 AI 模型仓库 (models)".to_string(),
                _ => format!("AI 模型缓存 ({})", raw),
            },
        );
    }
    if lower.starts_with("edge-profile") || lower.starts_with("edge-cookies") {
        return ("browser-automation".to_string(), "浏览器自动化抓取配置".to_string());
    }
    if is_ai_ecosystem {
        return (format!("eco_{}", lower), format!("AI 工具数据 ({})", raw));
    }

    // Generic family normalization: strip version / date / archive / role suffixes
    let mut tokens: Vec<&str> = raw
        .split(|c: char| c == '-' || c == '_' || c == ' ')
        .filter(|s| !s.is_empty())
        .collect();

    let suffix_noise = [
        "github", "git", "frontend", "backend", "server", "client", "web", "app", "release",
        "worktree", "backup", "bak", "public", "private", "main", "dev", "test", "copy", "old",
        "new", "data", "pack", "memory", "colleague", "stage", "runner", "mobile", "desktop",
        "v1", "v2", "v3", "beta", "alpha", "归档", "本机归档", "备份", "副本", "测试",
    ];
    while tokens.len() > 1 {
        let last = tokens[tokens.len() - 1].to_ascii_lowercase();
        let is_date_or_ver = last.chars().all(|c| c.is_ascii_digit() || c == '.');
        if is_date_or_ver || suffix_noise.contains(&last.as_str()) {
            tokens.pop();
        } else {
            break;
        }
    }
    let stem = tokens.join("-");
    if stem.is_empty() {
        (lower, raw.to_string())
    } else {
        (stem.to_ascii_lowercase(), stem)
    }
}

fn inspect_project_item(
    dir: &Path,
    is_ai_ecosystem: bool,
    exclude_subdir_names: &[&str],
) -> Option<AiProjectItem> {
    if !dir.exists() || !dir.is_dir() || is_reparse_point(dir) {
        return None;
    }

    let meta = fs::metadata(dir).ok()?;
    let created_at = fmt_systime(meta.created().ok());
    let mut latest_mod = meta.modified().ok();

    let name = dir
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| dir.to_string_lossy().to_string());

    let mut tags: BTreeSet<String> = BTreeSet::new();
    let readme_desc = extract_readme_summary(dir);
    let manifest_desc = extract_manifest_info(dir, &mut tags);

    let mut total_bytes = 0u64;
    let mut reclaimable_bytes = 0u64;
    let mut file_count = 0u64;
    let mut cleanable_subdirs: Vec<String> = Vec::new();
    let mut cleanable_seen: HashSet<String> = HashSet::new();
    let mut has_model_weights = false;
    let mut model_bytes = 0u64;
    let mut ext_counts: HashMap<String, u64> = HashMap::new();

    let exclude_lower: HashSet<String> = exclude_subdir_names
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();

    // First identify cleanable subdirs up to depth 3 so we can measure them cleanly without double-counting
    let mut cleanable_roots: Vec<PathBuf> = Vec::new();

    for entry in WalkDir::new(dir)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            let p = e.path();
            if p == dir {
                return true;
            }
            if is_reparse_point(p) {
                return false;
            }
            if e.depth() == 1 && !exclude_lower.is_empty() {
                if let Some(n) = p.file_name().and_then(|s| s.to_str()) {
                    if exclude_lower.contains(&n.to_ascii_lowercase()) {
                        return false;
                    }
                }
            }
            true
        })
        .flatten()
    {
        let p = entry.path();
        if entry.file_type().is_dir() && entry.depth() >= 1 && entry.depth() <= 3 {
            if let Some(dn) = p.file_name().and_then(|s| s.to_str()) {
                let dl = dn.to_ascii_lowercase();
                if CLEANABLE_DIR_NAMES.contains(&dl.as_str()) {
                    // Ensure not already nested inside another cleanable dir
                    let nested = cleanable_roots.iter().any(|cr| p.starts_with(cr));
                    if !nested {
                        cleanable_roots.push(p.to_path_buf());
                        if cleanable_seen.insert(normalize_lower(p)) {
                            cleanable_subdirs.push(p.to_string_lossy().to_string());
                        }
                        match dl.as_str() {
                            "node_modules" => {
                                tags.insert("含 node_modules".to_string());
                            }
                            ".venv" | "venv" => {
                                tags.insert("含 Python 虚拟环境".to_string());
                            }
                            "target" => {
                                tags.insert("含 Rust target 编译产物".to_string());
                            }
                            "dist" | "build" | ".next" => {
                                tags.insert("含构建产物".to_string());
                            }
                            _ => {}
                        }
                    }
                }
            }
        } else if entry.file_type().is_file() {
            if let Ok(m) = entry.metadata() {
                let sz = m.len();
                total_bytes = total_bytes.saturating_add(sz);
                file_count += 1;

                if entry.depth() <= 2 {
                    if let Ok(mt) = m.modified() {
                        if latest_mod.map(|cur| mt > cur).unwrap_or(true) {
                            latest_mod = Some(mt);
                        }
                    }
                }

                let in_cleanable = cleanable_roots.iter().any(|cr| p.starts_with(cr));
                if in_cleanable {
                    reclaimable_bytes = reclaimable_bytes.saturating_add(sz);
                }

                if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                    let el = ext.to_ascii_lowercase();
                    if MODEL_EXTENSIONS.contains(&el.as_str()) || (el == "bin" && sz >= 50 * 1024 * 1024) {
                        has_model_weights = true;
                        model_bytes = model_bytes.saturating_add(sz);
                        tags.insert("含 AI 模型权重".to_string());
                    }
                    if !in_cleanable {
                        *ext_counts.entry(el).or_insert(0) += 1;
                    }
                }
            }
        }
    }

    // Ignore tiny empty folders (< 100 KB and < 2 files) unless it's a real git/manifest project
    if total_bytes < 100 * 1024 && file_count < 2 && readme_desc.is_none() && manifest_desc.is_none() {
        return None;
    }

    if is_ai_ecosystem {
        tags.insert("AI 工具数据".to_string());
    }

    // Compose human-readable "主要内容" summary
    let mut summary_parts: Vec<String> = Vec::new();
    if let Some(rd) = readme_desc {
        summary_parts.push(rd);
    } else if let Some(md) = manifest_desc {
        summary_parts.push(md);
    }

    if has_model_weights && model_bytes > 0 {
        summary_parts.push(format!(
            "内含大模型/权重文件（约 {:.1} MB）",
            model_bytes as f64 / (1024.0 * 1024.0)
        ));
    }

    if summary_parts.is_empty() {
        // Summarize top file types inside this folder
        let mut ext_vec: Vec<(String, u64)> = ext_counts.into_iter().collect();
        ext_vec.sort_by(|a, b| b.1.cmp(&a.1));
        let desc_exts: Vec<String> = ext_vec
            .into_iter()
            .take(3)
            .map(|(e, c)| format!(".{} ×{}", e, c))
            .collect();
        if !desc_exts.is_empty() {
            summary_parts.push(format!("主要文件构成：{}", desc_exts.join("、")));
        } else if is_ai_ecosystem {
            summary_parts.push("AI 工具本地配置、会话缓存或运行时环境".to_string());
        } else {
            summary_parts.push(format!("包含 {} 个文件的工作目录", file_count));
        }
    }

    if reclaimable_bytes >= 5 * 1024 * 1024 {
        summary_parts.push(format!(
            "可无损瘦身缓存 {:.1} MB（保留源码）",
            reclaimable_bytes as f64 / (1024.0 * 1024.0)
        ));
    }

    let path_str = dir.to_string_lossy().to_string();
    let drive_letter = if path_str.len() >= 2 && path_str.as_bytes()[1] == b':' {
        path_str[0..2].to_ascii_uppercase()
    } else {
        "C:".to_string()
    };

    Some(AiProjectItem {
        path: path_str,
        name,
        created_at,
        modified_at: fmt_systime(latest_mod),
        total_bytes,
        reclaimable_bytes,
        file_count,
        summary: summary_parts.join("；"),
        tech_tags: tags.into_iter().collect(),
        cleanable_subdirs,
        has_model_weights,
        is_ai_ecosystem,
        drive_letter,
    })
}

/// Discovers AI projects, coding workspaces, and AI tool/model data primarily on C: (plus known AI roots & custom roots),
/// clusters files belonging to the same project into groups, and reports creation time & content summary.
pub fn scan_ai_projects() -> AiScanReport {
    let start = Instant::now();
    let mut candidates: Vec<(PathBuf, bool, Vec<&'static str>)> = Vec::new();
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut scanned_roots: Vec<String> = Vec::new();

    let mut push_candidate = |p: PathBuf, is_eco: bool, excludes: Vec<&'static str>| {
        if !p.exists() || !p.is_dir() || is_reparse_point(&p) {
            return;
        }
        let key = normalize_lower(&p);
        if seen_paths.insert(key) {
            candidates.push((p, is_eco, excludes));
        }
    };

    let user_profile = std::env::var("USERPROFILE").map(PathBuf::from).ok();

    if let Some(ref up) = user_profile {
        scanned_roots.push(up.to_string_lossy().to_string());

        // 1. Documents & nested AI workspaces (e.g. deepseek-harness\default-workspace)
        let docs = up.join("Documents");
        if docs.exists() {
            if let Ok(rd) = fs::read_dir(&docs) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if !p.is_dir() || is_reparse_point(&p) {
                        continue;
                    }
                    let name_l = entry.file_name().to_string_lossy().to_ascii_lowercase();
                    if EXCLUDED_DOC_DIRS.contains(&name_l.as_str()) {
                        continue;
                    }
                    // If this directory is a workspace container (like deepseek-harness), expand its workspace subprojects
                    let def_ws = p.join("default-workspace");
                    if def_ws.exists() && def_ws.is_dir() {
                        scanned_roots.push(def_ws.to_string_lossy().to_string());
                        if let Ok(ws_rd) = fs::read_dir(&def_ws) {
                            for ws_ent in ws_rd.flatten() {
                                let wp = ws_ent.path();
                                if wp.is_dir() && !is_reparse_point(&wp) {
                                    let wn = ws_ent.file_name().to_string_lossy().to_ascii_lowercase();
                                    if wn == ".agents" || wn == "__pycache__" {
                                        continue;
                                    }
                                    push_candidate(wp, false, vec![]);
                                }
                            }
                        }
                    } else if is_candidate_project_dir(&p) {
                        push_candidate(p, false, vec![]);
                    }
                }
            }
        }

        // 2. Antigravity / Gemini scratch projects
        let scratch = up.join(".gemini").join("antigravity").join("scratch");
        if scratch.exists() {
            scanned_roots.push(scratch.to_string_lossy().to_string());
            if let Ok(rd) = fs::read_dir(&scratch) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if p.is_dir() && !is_reparse_point(&p) {
                        push_candidate(p, false, vec![]);
                    }
                }
            }
        }

        // 3. Top-level user profile projects & AI tool ecosystems
        if let Ok(rd) = fs::read_dir(up) {
            for entry in rd.flatten() {
                let p = entry.path();
                if !p.is_dir() || is_reparse_point(&p) {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                let name_l = name.to_ascii_lowercase();
                if EXCLUDED_PROFILE_DIRS.contains(&name_l.as_str()) {
                    continue;
                }
                let is_known_ai_eco = name_l.starts_with('.')
                    && (name_l.contains("claude")
                        || name_l.contains("codex")
                        || name_l.contains("gemini")
                        || name_l.contains("antigravity")
                        || name_l.contains("t3")
                        || name_l.contains("lmstudio")
                        || name_l.contains("ollama")
                        || name_l.contains("dsh")
                        || name_l.contains("agent")
                        || name_l.contains("buddy")
                        || name_l.contains("cursor")
                        || name_l.contains("windsurf")
                        || name_l.contains("continue"));

                if name_l == ".gemini" {
                    // Exclude antigravity/scratch from .gemini eco measurement? Handled at depth 1 by not double counting scratch
                    push_candidate(p, true, vec!["antigravity"]);
                } else if is_known_ai_eco {
                    push_candidate(p, true, vec![]);
                } else if !name_l.starts_with('.') && is_candidate_project_dir(&p) {
                    push_candidate(p, false, vec![]);
                }
            }
        }

        // 4. Global AI model caches under %USERPROFILE%\.cache
        let dot_cache = up.join(".cache");
        for sub in ["huggingface", "modelscope", "torch", "whisper", "clip", "ms-playwright"] {
            let cp = dot_cache.join(sub);
            if cp.exists() && cp.is_dir() {
                push_candidate(cp, true, vec![]);
            }
        }

        // 5. Desktop project folders (only directories with project markers)
        let desktop = up.join("Desktop");
        if desktop.exists() {
            if let Ok(rd) = fs::read_dir(&desktop) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if p.is_dir() && !is_reparse_point(&p) && is_candidate_project_dir(&p) {
                        push_candidate(p, false, vec![]);
                    }
                }
            }
        }
    }

    // 6. C:\ root AI/dev directories (e.g. C:\ai-env, C:\Projects, C:\Code, C:\AI)
    if let Ok(rd) = fs::read_dir(Path::new("C:\\")) {
        for entry in rd.flatten() {
            let p = entry.path();
            if !p.is_dir() || is_reparse_point(&p) || check_protected_path(&p, true).is_some() {
                continue;
            }
            let nl = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if nl.contains("ai")
                || nl.contains("llm")
                || nl.contains("model")
                || nl.contains("project")
                || nl.contains("workspace")
                || nl.contains("conda")
                || nl.contains("comfy")
                || nl.contains("ollama")
                || nl == "code"
                || nl == "dev"
            {
                push_candidate(p, nl.contains("env") || nl.contains("conda"), vec![]);
            }
        }
    }

    // 7. User-added custom scan roots
    for custom in load_custom_ai_roots() {
        let cp = PathBuf::from(&custom);
        if cp.exists() && cp.is_dir() {
            scanned_roots.push(custom);
            if is_candidate_project_dir(&cp) && cp.join(".git").exists() {
                push_candidate(cp, false, vec![]);
            } else if let Ok(rd) = fs::read_dir(&cp) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if p.is_dir() && !is_reparse_point(&p) {
                        push_candidate(p, false, vec![]);
                    }
                }
            }
        }
    }

    // Inspect all candidates in parallel
    let items: Vec<AiProjectItem> = candidates
        .into_par_iter()
        .filter_map(|(path, is_eco, excludes)| inspect_project_item(&path, is_eco, &excludes))
        .collect();

    // Group items belonging to the same project
    let mut group_map: HashMap<String, (String, Vec<AiProjectItem>)> = HashMap::new();
    for item in items {
        let (fam_key, fam_name) = derive_project_family(&item.name, item.is_ai_ecosystem);
        let entry = group_map
            .entry(fam_key)
            .or_insert_with(|| (fam_name, Vec::new()));
        entry.1.push(item);
    }

    let mut groups: Vec<AiProjectGroup> = group_map
        .into_iter()
        .map(|(group_id, (project_name, mut group_items))| {
            group_items.sort_by(|a, b| b.total_bytes.cmp(&a.total_bytes));

            let total_bytes: u64 = group_items.iter().map(|i| i.total_bytes).sum();
            let reclaimable_bytes: u64 = group_items.iter().map(|i| i.reclaimable_bytes).sum();
            let total_files: u64 = group_items.iter().map(|i| i.file_count).sum();

            let created_at = group_items
                .iter()
                .map(|i| i.created_at.as_str())
                .filter(|s| *s != "-")
                .min()
                .unwrap_or("-")
                .to_string();
            let modified_at = group_items
                .iter()
                .map(|i| i.modified_at.as_str())
                .filter(|s| *s != "-")
                .max()
                .unwrap_or("-")
                .to_string();

            let mut tag_set: BTreeSet<String> = BTreeSet::new();
            for it in &group_items {
                for t in &it.tech_tags {
                    tag_set.insert(t.clone());
                }
            }

            let category = if group_id.starts_with("model_")
                || group_items.iter().all(|i| i.has_model_weights && i.is_ai_ecosystem)
            {
                "model_store".to_string()
            } else if group_items.iter().all(|i| i.is_ai_ecosystem) {
                "ai_tool_cache".to_string()
            } else {
                "project".to_string()
            };

            let summary = if group_items.len() == 1 {
                group_items[0].summary.clone()
            } else {
                let lead = &group_items[0].summary;
                format!(
                    "已自动归拢同项目关联目录共 {} 处；主要内容：{}",
                    group_items.len(),
                    lead
                )
            };

            AiProjectGroup {
                group_id,
                project_name,
                category,
                created_at,
                modified_at,
                total_bytes,
                reclaimable_bytes,
                total_files,
                summary,
                tech_tags: tag_set.into_iter().collect(),
                items: group_items,
            }
        })
        .collect();

    groups.sort_by(|a, b| b.total_bytes.cmp(&a.total_bytes));

    let total_bytes: u64 = groups.iter().map(|g| g.total_bytes).sum();
    let total_reclaimable_bytes: u64 = groups.iter().map(|g| g.reclaimable_bytes).sum();

    AiScanReport {
        groups,
        total_bytes,
        total_reclaimable_bytes,
        scanned_roots,
        duration_ms: start.elapsed().as_millis() as u64,
    }
}

fn dir_bytes(p: &Path) -> u64 {
    if p.is_file() {
        return fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    }
    WalkDir::new(p)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.path() == p || !is_reparse_point(e.path()))
        .flatten()
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| e.metadata().ok())
        .map(|m| m.len())
        .sum()
}

/// Cleans only cleanable dependency/build cache subdirectories (e.g., node_modules, .venv, target, dist)
/// or full project folders as explicitly requested by the user.
pub fn clean_ai_paths(
    paths: Vec<String>,
    mode: &str, // "caches_only" | "full_delete"
    use_recycle_bin: bool,
) -> AiCleanResult {
    let mut reclaimed = 0u64;
    let mut removed = 0usize;
    let mut failures = Vec::new();

    for raw_path in paths {
        let p = PathBuf::from(&raw_path);
        if !p.exists() {
            continue;
        }
        if mode == "caches_only" {
            // Verify basename is actually a known cleanable cache/dependency dir
            let name_l = p
                .file_name()
                .map(|s| s.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            if !CLEANABLE_DIR_NAMES.contains(&name_l.as_str()) {
                failures.push(format!("安全跳过非缓存目录: {}", raw_path));
                continue;
            }
        }

        let sz = dir_bytes(&p);
        match safe_delete_path(&p, use_recycle_bin) {
            Ok(()) => {
                reclaimed = reclaimed.saturating_add(sz);
                removed += 1;
            }
            Err(e) => failures.push(format!("{} — {}", raw_path, e)),
        }
    }

    let action_label = if mode == "caches_only" {
        "AI 项目依赖/构建缓存瘦身"
    } else {
        "AI 项目目录清理"
    };
    let method = if use_recycle_bin {
        "移入回收站"
    } else {
        "直接删除"
    };
    let msg = format!(
        "{}完成（{}）：成功处理 {} 项，失败/跳过 {} 项",
        action_label,
        method,
        removed,
        failures.len()
    );

    append_audit("ai_projects", mode, &msg, reclaimed, failures.is_empty());

    AiCleanResult {
        reclaimed_bytes: reclaimed,
        removed_count: removed,
        failed_count: failures.len(),
        message: msg,
        failures,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clusters_related_ai_projects_together() {
        let (k1, _) = derive_project_family("myagent-2.0-github", false);
        let (k2, _) = derive_project_family("myagent-frontend", false);
        let (k3, _) = derive_project_family(".myagent-runner", false);
        let (k4, _) = derive_project_family("MyAgent-本机归档-2026-11-28", false);
        assert_eq!(k1, k2);
        assert_eq!(k2, k3);
        assert_eq!(k3, k4);

        let (t1, _) = derive_project_family("t3-desktop-control", false);
        let (t2, _) = derive_project_family("t3code-mobile-web", false);
        assert_eq!(t1, t2);
    }
}
