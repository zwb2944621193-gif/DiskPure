use crate::models::QuarantineItem;
use crate::safety::{app_data_dir, append_audit, check_protected_path, is_reparse_point};
use chrono::Local;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;
use walkdir::WalkDir;

fn quarantine_root() -> PathBuf {
    let dir = app_data_dir().join("Quarantine");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn quarantine_index_file() -> PathBuf {
    app_data_dir().join("quarantine_index.json")
}

pub fn list_quarantine_items() -> Vec<QuarantineItem> {
    let Ok(text) = fs::read_to_string(quarantine_index_file()) else {
        return Vec::new();
    };
    let mut items: Vec<QuarantineItem> = serde_json::from_str(&text).unwrap_or_default();
    // Keep only entries whose staged payload still exists
    items.retain(|it| Path::new(&it.staged_path).exists());
    items
}

fn save_quarantine_items(items: &[QuarantineItem]) {
    if let Ok(json) = serde_json::to_string_pretty(items) {
        let _ = fs::write(quarantine_index_file(), json);
    }
}

fn measure_item(p: &Path) -> u64 {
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

fn copy_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    if src.is_file() {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::copy(src, dst).map_err(|e| e.to_string())?;
        return Ok(());
    }
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in WalkDir::new(src)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.path() == src || !is_reparse_point(e.path()))
    {
        let entry = entry.map_err(|e| e.to_string())?;
        let rel = entry.path().strip_prefix(src).map_err(|e| e.to_string())?;
        if rel.as_os_str().is_empty() {
            continue;
        }
        let target = dst.join(rel);
        if entry.file_type().is_dir() {
            fs::create_dir_all(&target).map_err(|e| e.to_string())?;
        } else if entry.file_type().is_file() {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            fs::copy(entry.path(), &target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn move_across_volumes(src: &Path, dst: &Path) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建隔离目录失败: {}", e))?;
    }
    // Fast path: same-volume atomic rename
    if fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    // Cross-volume safe fallback: copy first, then delete original
    if let Err(e) = copy_recursive(src, dst) {
        let _ = if dst.is_dir() {
            fs::remove_dir_all(dst)
        } else {
            fs::remove_file(dst)
        };
        return Err(format!("跨分区移入隔离区失败（原文件完好）: {}", e));
    }
    let rm_res = if src.is_dir() {
        fs::remove_dir_all(src)
    } else {
        fs::remove_file(src)
    };
    if let Err(e) = rm_res {
        let _ = if dst.is_dir() {
            fs::remove_dir_all(dst)
        } else {
            fs::remove_file(dst)
        };
        return Err(format!("原路径被占用无法移出（已回滚）: {}", e));
    }
    Ok(())
}

/// Moves selected files or directories into DiskPure's reversible Quarantine vault.
pub fn quarantine_paths(
    paths: Vec<String>,
    module: &str,
    reason: &str,
) -> Result<String, String> {
    if paths.is_empty() {
        return Err("未选择要移入隔离区的目标".to_string());
    }
    let mut items = list_quarantine_items();
    let mut staged_count = 0usize;
    let mut total_bytes = 0u64;
    let mut errs = Vec::new();

    for raw in paths {
        let src = PathBuf::from(&raw);
        if let Some(protect) = check_protected_path(&src, false) {
            errs.push(format!("安全拦截 {}: {}", raw, protect));
            continue;
        }
        if !src.exists() {
            continue;
        }
        if is_reparse_point(&src) {
            errs.push(format!("跳过符号链接: {}", raw));
            continue;
        }

        let is_dir = src.is_dir();
        let sz = measure_item(&src);
        let id = Uuid::new_v4().to_string()[..8].to_string();
        let fname = src
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "item".to_string());
        let staged = quarantine_root().join(&id).join(&fname);

        match move_across_volumes(&src, &staged) {
            Ok(()) => {
                items.insert(
                    0,
                    QuarantineItem {
                        id,
                        module: module.to_string(),
                        original_path: raw,
                        staged_path: staged.to_string_lossy().to_string(),
                        is_dir,
                        size_bytes: sz,
                        created_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
                        reason: reason.to_string(),
                    },
                );
                staged_count += 1;
                total_bytes = total_bytes.saturating_add(sz);
            }
            Err(e) => errs.push(format!("{}: {}", raw, e)),
        }
    }

    save_quarantine_items(&items);
    let msg = if errs.is_empty() {
        format!(
            "已将 {} 项安全移入 DiskPure 隔离区（共 {:.1} MB），可随时在「安全日志与隔离区」一键还原或彻底清空",
            staged_count,
            total_bytes as f64 / (1024.0 * 1024.0)
        )
    } else {
        format!(
            "已移入隔离区 {} 项，跳过 {} 项：{}",
            staged_count,
            errs.len(),
            errs.iter().take(2).cloned().collect::<Vec<_>>().join("；")
        )
    };
    append_audit("quarantine", "stage", &msg, 0, errs.is_empty());
    Ok(msg)
}

/// Restores a single quarantined item back to its exact original path.
pub fn restore_quarantine_item(id: &str) -> Result<String, String> {
    let mut items = list_quarantine_items();
    let idx = items
        .iter()
        .position(|i| i.id == id)
        .ok_or_else(|| "未找到对应的隔离区项目".to_string())?;
    let item = items[idx].clone();

    let staged = PathBuf::from(&item.staged_path);
    let orig = PathBuf::from(&item.original_path);
    if !staged.exists() {
        items.remove(idx);
        save_quarantine_items(&items);
        return Err("隔离区副本已不存在".to_string());
    }
    if orig.exists() {
        return Err(format!(
            "原路径 {} 已存在同名文件或目录，为防止覆盖已取消还原",
            item.original_path
        ));
    }

    move_across_volumes(&staged, &orig)?;
    if let Some(parent) = staged.parent() {
        let _ = fs::remove_dir(parent);
    }
    items.remove(idx);
    save_quarantine_items(&items);

    let msg = format!("已成功将 {} 还原回原位置", item.original_path);
    append_audit("quarantine", "restore", &msg, item.size_bytes, true);
    Ok(msg)
}

/// Permanently deletes a single quarantined item to actually reclaim disk space.
pub fn purge_quarantine_item(id: &str) -> Result<String, String> {
    let mut items = list_quarantine_items();
    let idx = items
        .iter()
        .position(|i| i.id == id)
        .ok_or_else(|| "未找到对应的隔离区项目".to_string())?;
    let item = items[idx].clone();

    let staged = PathBuf::from(&item.staged_path);
    if staged.exists() {
        if staged.is_dir() {
            fs::remove_dir_all(&staged).map_err(|e| format!("彻底清除失败: {}", e))?;
        } else {
            fs::remove_file(&staged).map_err(|e| format!("彻底清除失败: {}", e))?;
        }
    }
    if let Some(parent) = staged.parent() {
        let _ = fs::remove_dir(parent);
    }
    items.remove(idx);
    save_quarantine_items(&items);

    let msg = format!(
        "已彻底清理隔离项 {}，释放 {:.1} MB",
        item.original_path,
        item.size_bytes as f64 / (1024.0 * 1024.0)
    );
    append_audit("quarantine", "purge", &msg, item.size_bytes, true);
    Ok(msg)
}

/// Permanently empties the entire DiskPure Quarantine vault.
pub fn purge_all_quarantine() -> Result<String, String> {
    let items = list_quarantine_items();
    let mut total_bytes = 0u64;
    let mut count = 0usize;
    let mut remaining = Vec::new();

    for item in items {
        let staged = PathBuf::from(&item.staged_path);
        let ok = if !staged.exists() {
            true
        } else if staged.is_dir() {
            fs::remove_dir_all(&staged).is_ok()
        } else {
            fs::remove_file(&staged).is_ok()
        };
        if ok {
            if let Some(parent) = staged.parent() {
                let _ = fs::remove_dir(parent);
            }
            total_bytes = total_bytes.saturating_add(item.size_bytes);
            count += 1;
        } else {
            remaining.push(item);
        }
    }
    save_quarantine_items(&remaining);

    let msg = format!(
        "已彻底清空隔离区 {} 项，释放 {:.1} MB",
        count,
        total_bytes as f64 / (1024.0 * 1024.0)
    );
    append_audit("quarantine", "purge_all", &msg, total_bytes, remaining.is_empty());
    Ok(msg)
}
