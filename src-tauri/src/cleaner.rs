use crate::models::{
    CleanExecutionReport, CleanFailure, CleanRule, RuleCleanSummary, RuleScanResult, RuleTarget,
    ScannedTargetHit,
};
use crate::safety::{
    app_data_dir, append_audit, check_protected_path, is_reparse_point, normalize_lower,
    safe_delete_path,
};
use glob::Pattern;
use rayon::prelude::*;
use std::collections::HashSet;
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;
use walkdir::WalkDir;
use windows::core::PCWSTR;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Shell::{SHEmptyRecycleBinW, SHQueryRecycleBinW, SHQUERYRBINFO};

const DEFAULT_RULES_JSON: &str = include_str!("rules_default.json");
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub fn custom_rules_file() -> PathBuf {
    app_data_dir().join("rules_custom.json")
}

pub fn load_rules() -> Vec<CleanRule> {
    let mut rules: Vec<CleanRule> = serde_json::from_str(DEFAULT_RULES_JSON).unwrap_or_default();
    let mut seen: HashSet<String> = rules.iter().map(|r| r.id.clone()).collect();

    if let Ok(custom_txt) = fs::read_to_string(custom_rules_file()) {
        if let Ok(custom_rules) = serde_json::from_str::<Vec<CleanRule>>(&custom_txt) {
            for mut r in custom_rules {
                // Safety: imported custom rules are never auto-checked by default and only allow "files" action
                r.default_checked = false;
                if r.action != "files" {
                    r.action = "files".to_string();
                }
                if seen.insert(r.id.clone()) {
                    rules.push(r);
                }
            }
        }
    }
    rules
}

/// Imports community/user custom JSON cleanup rules (Winapp2-inspired hot extension).
/// All imported targets remain strictly bounded by DiskPure's hard-coded safety guardrails.
pub fn import_custom_rules_from_file(json_path: &str) -> Result<String, String> {
    let txt = fs::read_to_string(json_path).map_err(|e| format!("读取规则文件失败: {}", e))?;
    let parsed: Vec<CleanRule> =
        serde_json::from_str(&txt).map_err(|e| format!("JSON 规则格式解析失败: {}", e))?;
    if parsed.is_empty() {
        return Err("规则文件不包含任何有效规则".to_string());
    }

    let mut existing: Vec<CleanRule> = fs::read_to_string(custom_rules_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let mut seen: HashSet<String> = existing.iter().map(|r| r.id.clone()).collect();

    let mut added = 0usize;
    for mut r in parsed {
        r.default_checked = false;
        r.action = "files".to_string();
        if !r.id.starts_with("custom_") {
            r.id = format!("custom_{}", r.id);
        }
        if seen.insert(r.id.clone()) {
            existing.push(r);
            added += 1;
        }
    }

    let out = serde_json::to_string_pretty(&existing).map_err(|e| e.to_string())?;
    fs::write(custom_rules_file(), out).map_err(|e| format!("保存自定义规则失败: {}", e))?;
    append_audit(
        "cleaner",
        "import_rules",
        &format!("已导入 {} 条自定义 JSON 清理规则", added),
        0,
        true,
    );
    Ok(format!(
        "成功导入 {} 条扩展规则（共 {} 条自定义规则已生效，全部受系统安全红线保护）",
        added,
        existing.len()
    ))
}

pub fn export_rules_template(dest_path: &str) -> Result<String, String> {
    let sample = serde_json::json!([
        {
            "id": "custom_example_app_cache",
            "name": "示例：自定义软件缓存规则",
            "category": "legacy_backup",
            "risk": "recommended",
            "default_checked": false,
            "description": "支持 %LOCALAPPDATA% / %APPDATA% 环境变量、通配符 * 以及 Winapp2 风格 detect_paths 前置检测。",
            "action": "files",
            "detect_paths": ["%LOCALAPPDATA%\\ExampleApp"],
            "targets": [
                { "path": "%LOCALAPPDATA%\\ExampleApp\\Cache" }
            ]
        }
    ]);
    let content = serde_json::to_string_pretty(&sample).map_err(|e| e.to_string())?;
    fs::write(dest_path, content).map_err(|e| format!("导出规则模板失败: {}", e))?;
    Ok(format!("已导出规则模板至 {}", dest_path))
}

/// Expands Windows `%VAR%` environment placeholders in a path template.
pub fn expand_env_vars(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 32);
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '%' {
            if let Some(end_rel) = chars[i + 1..].iter().position(|&c| c == '%') {
                let var_name: String = chars[i + 1..i + 1 + end_rel].iter().collect();
                if let Ok(val) = std::env::var(&var_name) {
                    out.push_str(&val);
                } else {
                    out.push('%');
                    out.push_str(&var_name);
                    out.push('%');
                }
                i += end_rel + 2;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// Resolves wildcard `*` segments in directory templates into concrete existing paths.
fn resolve_template_paths(template: &str) -> Vec<PathBuf> {
    let expanded = expand_env_vars(template);
    if expanded.contains('%') {
        return Vec::new();
    }
    if !expanded.contains('*') {
        let p = PathBuf::from(&expanded);
        return if p.exists() { vec![p] } else { Vec::new() };
    }

    let glob_pattern = expanded.replace('\\', "/");
    let mut results = Vec::new();
    if let Ok(entries) = glob::glob(&glob_pattern) {
        for entry in entries.flatten() {
            if entry.exists() {
                results.push(entry);
            }
        }
    }
    results
}

fn measure_path(path: &Path, target: &RuleTarget) -> (u64, u64) {
    if check_protected_path(path, false).is_some() || is_reparse_point(path) {
        return (0, 0);
    }
    if path.is_file() {
        let sz = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        return (sz, 1);
    }

    let pat = target
        .glob_pattern
        .as_deref()
        .and_then(|g| Pattern::new(&g.to_ascii_lowercase()).ok());
    let excludes: HashSet<String> = target
        .exclude_names
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();

    let mut total_bytes = 0u64;
    let mut file_count = 0u64;

    if pat.is_some() || target.files_only {
        if let Ok(rd) = fs::read_dir(path) {
            for entry in rd.flatten() {
                let p = entry.path();
                if is_reparse_point(&p) || check_protected_path(&p, false).is_some() {
                    continue;
                }
                let fname = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if excludes.contains(&fname) {
                    continue;
                }
                if let Some(ref matcher) = pat {
                    if !matcher.matches(&fname) {
                        continue;
                    }
                }
                if target.files_only && p.is_dir() {
                    continue;
                }
                if p.is_file() {
                    total_bytes = total_bytes
                        .saturating_add(entry.metadata().map(|m| m.len()).unwrap_or(0));
                    file_count += 1;
                }
            }
        }
        return (total_bytes, file_count);
    }

    for entry in WalkDir::new(path)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            let p = e.path();
            if p == path {
                return true;
            }
            if is_reparse_point(p) || check_protected_path(p, false).is_some() {
                return false;
            }
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if excludes.contains(&name.to_ascii_lowercase()) {
                    return false;
                }
            }
            true
        })
        .flatten()
    {
        if entry.file_type().is_file() {
            if let Ok(meta) = entry.metadata() {
                total_bytes = total_bytes.saturating_add(meta.len());
                file_count += 1;
            }
        }
    }

    (total_bytes, file_count)
}

fn query_recycle_bin() -> (u64, u64) {
    let mut info = SHQUERYRBINFO {
        cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32,
        i64Size: 0,
        i64NumItems: 0,
    };
    let ok = unsafe { SHQueryRecycleBinW(PCWSTR::null(), &mut info).is_ok() };
    if ok {
        (info.i64Size.max(0) as u64, info.i64NumItems.max(0) as u64)
    } else {
        (0, 0)
    }
}

pub fn scan_all_rules() -> Vec<RuleScanResult> {
    let rules = load_rules();
    rules
        .into_par_iter()
        .map(|rule| scan_single_rule(rule))
        .collect()
}

fn scan_single_rule(rule: CleanRule) -> RuleScanResult {
    match rule.action.as_str() {
        "recycle_bin" => {
            let (sz, cnt) = query_recycle_bin();
            let hits = if cnt > 0 {
                vec![ScannedTargetHit {
                    path: "所有本地磁盘回收站 ($Recycle.Bin)".to_string(),
                    size_bytes: sz,
                    file_count: cnt,
                }]
            } else {
                Vec::new()
            };
            RuleScanResult {
                rule,
                total_bytes: sz,
                file_count: cnt,
                hits,
                note: None,
            }
        }
        "dism_component_cleanup" => RuleScanResult {
            rule,
            total_bytes: 0,
            file_count: 0,
            hits: Vec::new(),
            note: Some("系统原生 DISM 组件分析需在执行清理时实时回收（通常释放 1–6 GB）".to_string()),
        },
        _ => {
            // Winapp2-inspired pre-detection: if detect_paths are provided and none exist, skip instantly
            if !rule.detect_paths.is_empty() {
                let any_detected = rule
                    .detect_paths
                    .iter()
                    .any(|dp| !resolve_template_paths(dp).is_empty());
                if !any_detected {
                    return RuleScanResult {
                        rule,
                        total_bytes: 0,
                        file_count: 0,
                        hits: Vec::new(),
                        note: None,
                    };
                }
            }

            let mut seen = HashSet::new();
            let mut hits = Vec::new();
            let mut total_bytes = 0u64;
            let mut total_files = 0u64;

            for target in &rule.targets {
                for concrete in resolve_template_paths(&target.path) {
                    let key = format!(
                        "{}|{}",
                        normalize_lower(&concrete),
                        target.glob_pattern.as_deref().unwrap_or("*")
                    );
                    if !seen.insert(key) {
                        continue;
                    }
                    let (sz, cnt) = measure_path(&concrete, target);
                    if cnt > 0 || sz > 0 {
                        total_bytes = total_bytes.saturating_add(sz);
                        total_files = total_files.saturating_add(cnt);
                        hits.push(ScannedTargetHit {
                            path: concrete.to_string_lossy().to_string(),
                            size_bytes: sz,
                            file_count: cnt,
                        });
                    }
                }
            }
            hits.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
            RuleScanResult {
                rule,
                total_bytes,
                file_count: total_files,
                hits,
                note: None,
            }
        }
    }
}

fn clean_directory_contents(
    dir: &Path,
    target: &RuleTarget,
    use_recycle_bin: bool,
    failures: &mut Vec<CleanFailure>,
) -> (u64, u64) {
    if check_protected_path(dir, false).is_some() || is_reparse_point(dir) {
        return (0, 0);
    }

    let pat = target
        .glob_pattern
        .as_deref()
        .and_then(|g| Pattern::new(&g.to_ascii_lowercase()).ok());
    let excludes: HashSet<String> = target
        .exclude_names
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();

    let mut reclaimed = 0u64;
    let mut deleted_files = 0u64;

    if dir.is_file() {
        let sz = fs::metadata(dir).map(|m| m.len()).unwrap_or(0);
        match safe_delete_path(dir, use_recycle_bin) {
            Ok(()) => {
                reclaimed += sz;
                deleted_files += 1;
            }
            Err(e) => {
                if failures.len() < 80 {
                    failures.push(CleanFailure {
                        path: dir.to_string_lossy().to_string(),
                        reason: e,
                    });
                }
            }
        }
        return (reclaimed, deleted_files);
    }

    let Ok(rd) = fs::read_dir(dir) else {
        return (0, 0);
    };

    for entry in rd.flatten() {
        let p = entry.path();
        if is_reparse_point(&p) || check_protected_path(&p, false).is_some() {
            continue;
        }
        let fname = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if excludes.contains(&fname) {
            continue;
        }
        if let Some(ref matcher) = pat {
            if !matcher.matches(&fname) {
                continue;
            }
        }
        if target.files_only && p.is_dir() {
            continue;
        }

        if p.is_file() {
            let sz = entry.metadata().map(|m| m.len()).unwrap_or(0);
            match safe_delete_path(&p, use_recycle_bin) {
                Ok(()) => {
                    reclaimed = reclaimed.saturating_add(sz);
                    deleted_files += 1;
                }
                Err(e) => {
                    if failures.len() < 80 {
                        failures.push(CleanFailure {
                            path: p.to_string_lossy().to_string(),
                            reason: e,
                        });
                    }
                }
            }
        } else if p.is_dir() && pat.is_none() {
            // Try clean inside first so locked files don't block sibling cleanup
            let (sub_bytes, sub_cnt) =
                clean_directory_contents(&p, target, use_recycle_bin, failures);
            reclaimed = reclaimed.saturating_add(sub_bytes);
            deleted_files = deleted_files.saturating_add(sub_cnt);
            // Remove now-empty directory
            let _ = fs::remove_dir(&p);
        }
    }

    (reclaimed, deleted_files)
}

pub fn execute_clean(rule_ids: Vec<String>, use_recycle_bin: bool) -> CleanExecutionReport {
    let start = Instant::now();
    let selected: HashSet<String> = rule_ids.into_iter().collect();
    let rules: Vec<CleanRule> = load_rules()
        .into_iter()
        .filter(|r| selected.contains(&r.id))
        .collect();

    let mut total_reclaimed = 0u64;
    let mut total_deleted = 0u64;
    let mut failures = Vec::new();
    let mut rule_summaries = Vec::new();

    for rule in rules {
        match rule.action.as_str() {
            "recycle_bin" => {
                let (before_sz, before_cnt) = query_recycle_bin();
                // SHERB_NOCONFIRMATION (1) | SHERB_NOPROGRESSUI (2) | SHERB_NOSOUND (4)
                let res = unsafe { SHEmptyRecycleBinW(HWND::default(), PCWSTR::null(), 0x7) };
                if res.is_ok() {
                    total_reclaimed = total_reclaimed.saturating_add(before_sz);
                    total_deleted = total_deleted.saturating_add(before_cnt);
                    rule_summaries.push(RuleCleanSummary {
                        rule_id: rule.id,
                        rule_name: rule.name,
                        reclaimed_bytes: before_sz,
                        deleted_files: before_cnt,
                        message: "回收站已安全清空".to_string(),
                    });
                } else {
                    rule_summaries.push(RuleCleanSummary {
                        rule_id: rule.id,
                        rule_name: rule.name,
                        reclaimed_bytes: 0,
                        deleted_files: 0,
                        message: "回收站为空或部分项目无法清空".to_string(),
                    });
                }
            }
            "dism_component_cleanup" => {
                let free_before = crate::safety::get_drive_free_bytes(Path::new("C:\\"));
                let out = Command::new("dism.exe")
                    .args(["/Online", "/Cleanup-Image", "/StartComponentCleanup"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .output();
                match out {
                    Ok(o) if o.status.success() => {
                        let free_after = crate::safety::get_drive_free_bytes(Path::new("C:\\"));
                        let gained = free_after.saturating_sub(free_before);
                        total_reclaimed = total_reclaimed.saturating_add(gained);
                        rule_summaries.push(RuleCleanSummary {
                            rule_id: rule.id,
                            rule_name: rule.name,
                            reclaimed_bytes: gained,
                            deleted_files: 0,
                            message: "原生 DISM 组件清理完成".to_string(),
                        });
                    }
                    Ok(o) => {
                        let msg = format!(
                            "DISM 返回状态码 {:?}（需管理员权限且无进行中的系统更新）",
                            o.status.code()
                        );
                        failures.push(CleanFailure {
                            path: "WinSxS (DISM)".to_string(),
                            reason: msg.clone(),
                        });
                        rule_summaries.push(RuleCleanSummary {
                            rule_id: rule.id,
                            rule_name: rule.name,
                            reclaimed_bytes: 0,
                            deleted_files: 0,
                            message: msg,
                        });
                    }
                    Err(e) => {
                        let msg = format!("无法启动 dism.exe: {}", e);
                        failures.push(CleanFailure {
                            path: "WinSxS (DISM)".to_string(),
                            reason: msg.clone(),
                        });
                        rule_summaries.push(RuleCleanSummary {
                            rule_id: rule.id,
                            rule_name: rule.name,
                            reclaimed_bytes: 0,
                            deleted_files: 0,
                            message: msg,
                        });
                    }
                }
            }
            _ => {
                let mut rule_bytes = 0u64;
                let mut rule_files = 0u64;
                let mut seen = HashSet::new();
                for target in &rule.targets {
                    for concrete in resolve_template_paths(&target.path) {
                        let key = format!(
                            "{}|{}",
                            normalize_lower(&concrete),
                            target.glob_pattern.as_deref().unwrap_or("*")
                        );
                        if !seen.insert(key) {
                            continue;
                        }
                        let (b, f) = clean_directory_contents(
                            &concrete,
                            target,
                            use_recycle_bin,
                            &mut failures,
                        );
                        rule_bytes = rule_bytes.saturating_add(b);
                        rule_files = rule_files.saturating_add(f);
                    }
                }
                total_reclaimed = total_reclaimed.saturating_add(rule_bytes);
                total_deleted = total_deleted.saturating_add(rule_files);
                rule_summaries.push(RuleCleanSummary {
                    rule_id: rule.id,
                    rule_name: rule.name,
                    reclaimed_bytes: rule_bytes,
                    deleted_files: rule_files,
                    message: if rule_files > 0 {
                        format!("已清理 {} 个文件", rule_files)
                    } else {
                        "无新增可清理文件或已被跳过".to_string()
                    },
                });
            }
        }
    }

    let duration_ms = start.elapsed().as_millis() as u64;
    let mode_label = if use_recycle_bin {
        "移入回收站"
    } else {
        "直接删除"
    };
    append_audit(
        "cleaner",
        "clean",
        &format!(
            "执行 {} 条规则（{}），共清理 {} 个文件，跳过/失败 {} 项",
            rule_summaries.len(),
            mode_label,
            total_deleted,
            failures.len()
        ),
        total_reclaimed,
        true,
    );

    CleanExecutionReport {
        reclaimed_bytes: total_reclaimed,
        deleted_files: total_deleted,
        failed_count: failures.len() as u64,
        used_recycle_bin: use_recycle_bin,
        rule_summaries,
        failures,
        duration_ms,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_rules_are_valid_and_safe_by_default() {
        let rules = load_rules();
        assert!(rules.len() >= 35, "Expected >= 35 rules, got {}", rules.len());
        let mut ids = HashSet::new();
        for r in &rules {
            assert!(ids.insert(r.id.clone()), "Duplicate rule id: {}", r.id);
            if r.default_checked {
                assert_eq!(
                    r.risk, "safe",
                    "Only safe rules may be default_checked: {}",
                    r.id
                );
            }
        }
    }
}
