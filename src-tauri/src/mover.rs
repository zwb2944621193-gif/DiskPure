use crate::models::{MigrationPreflight, MigrationRecord};
use crate::safety::{
    append_audit, check_protected_path, get_drive_free_bytes, is_reparse_point, migrations_file,
    normalize_lower,
};
use crate::unlocker::inspect_target_locks;
use chrono::Local;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;
use walkdir::WalkDir;

pub fn load_migrations() -> Vec<MigrationRecord> {
    let Ok(text) = fs::read_to_string(migrations_file()) else {
        return Vec::new();
    };
    let mut records: Vec<MigrationRecord> = serde_json::from_str(&text).unwrap_or_default();
    // Refresh live status
    for r in &mut records {
        if r.status == "active" {
            let src = Path::new(&r.source_path);
            let dst = Path::new(&r.target_path);
            let is_junc = junction::exists(src).unwrap_or(false);
            if !is_junc || !dst.exists() {
                r.status = "broken".to_string();
            }
        }
    }
    records
}

fn save_migrations(records: &[MigrationRecord]) {
    if let Ok(json) = serde_json::to_string_pretty(records) {
        let _ = fs::write(migrations_file(), json);
    }
}

fn measure_dir(dir: &Path) -> (u64, u64) {
    let mut bytes = 0u64;
    let mut files = 0u64;
    for entry in WalkDir::new(dir)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.path() == dir || !is_reparse_point(e.path()))
        .flatten()
    {
        if entry.file_type().is_file() {
            if let Ok(m) = entry.metadata() {
                bytes = bytes.saturating_add(m.len());
                files += 1;
            }
        }
    }
    (bytes, files)
}

fn copy_dir_verified(src: &Path, dst: &Path) -> Result<(u64, u64), String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目标目录失败: {}", e))?;
    let mut copied_bytes = 0u64;
    let mut copied_files = 0u64;

    for entry in WalkDir::new(src)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.path() == src || !is_reparse_point(e.path()))
    {
        let entry = entry.map_err(|e| format!("读取源目录项失败: {}", e))?;
        let rel = entry
            .path()
            .strip_prefix(src)
            .map_err(|e| format!("路径计算异常: {}", e))?;
        if rel.as_os_str().is_empty() {
            continue;
        }
        let target_item = dst.join(rel);
        if entry.file_type().is_dir() {
            fs::create_dir_all(&target_item)
                .map_err(|e| format!("创建子目录 {} 失败: {}", target_item.display(), e))?;
        } else if entry.file_type().is_file() {
            if let Some(parent) = target_item.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let n = fs::copy(entry.path(), &target_item)
                .map_err(|e| format!("复制文件 {} 失败: {}", entry.path().display(), e))?;
            copied_bytes = copied_bytes.saturating_add(n);
            copied_files += 1;
        }
    }

    Ok((copied_bytes, copied_files))
}

pub fn preflight_migration(source_path: &str, dest_parent_dir: &str) -> MigrationPreflight {
    let src = PathBuf::from(source_path);
    let dest_parent = PathBuf::from(dest_parent_dir);
    let mut blockers = Vec::new();
    let mut warnings = Vec::new();

    if !src.exists() || !src.is_dir() {
        blockers.push("源路径不存在或不是文件夹".to_string());
    }
    if is_reparse_point(&src) || junction::exists(&src).unwrap_or(false) {
        blockers.push("源文件夹已经是符号链接或目录联接点，不能重复迁移".to_string());
    }
    if let Some(reason) = check_protected_path(&src, true) {
        blockers.push(reason);
    }

    let folder_name = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "MovedFolder".to_string());
    let dest_full = dest_parent.join(&folder_name);

    if !dest_parent.exists() || !dest_parent.is_dir() {
        blockers.push("目标父目录不存在，请先选择有效的目标分区目录".to_string());
    }
    if dest_full.exists() {
        blockers.push(format!(
            "目标目录已存在同名文件夹：{}，请更换位置或清理后重试",
            dest_full.display()
        ));
    }

    let src_norm = normalize_lower(&src);
    let dst_norm = normalize_lower(&dest_full);
    if dst_norm == src_norm || dst_norm.starts_with(&format!("{}\\", src_norm)) {
        blockers.push("目标路径不能位于源文件夹内部".to_string());
    }

    let (source_bytes, source_files) = if blockers.is_empty() {
        measure_dir(&src)
    } else {
        (0, 0)
    };
    let target_free_bytes = get_drive_free_bytes(&dest_parent);
    let required_bytes = source_bytes.saturating_add(source_bytes / 10).saturating_add(100 * 1024 * 1024);
    if blockers.is_empty() && target_free_bytes < required_bytes {
        blockers.push("目标分区可用空间不足（需保留至少源体积 110% + 100MB 安全余量）".to_string());
    }

    if blockers.is_empty() {
        let lock_info = inspect_target_locks(source_path);
        if !lock_info.processes.is_empty() {
            let names: Vec<String> = lock_info
                .processes
                .iter()
                .map(|p| format!("{} (PID {})", p.name, p.pid))
                .collect();
            blockers.push(format!(
                "检测到进程正在占用源目录内文件，请先关闭这些程序后再迁移：{}",
                names.join("、")
            ));
        }
        if source_files == 0 && source_bytes == 0 {
            warnings.push("源目录目前为空目录，迁移不会释放磁盘空间。".to_string());
        }
    }

    MigrationPreflight {
        can_migrate: blockers.is_empty(),
        blockers,
        warnings,
        source_bytes,
        source_files,
        target_free_bytes,
        suggested_dest_path: dest_full.to_string_lossy().to_string(),
    }
}

/// Executes the 6-step transactional folder migration:
/// 1. Preflight -> 2. Copy -> 3. Verify counts & bytes -> 4. Rename source to .bak
/// -> 5. Create NTFS Directory Junction -> 6. Verify readable & optionally remove backup.
pub fn execute_migration(
    source_path: &str,
    dest_parent_dir: &str,
    keep_backup: bool,
) -> Result<MigrationRecord, String> {
    let pf = preflight_migration(source_path, dest_parent_dir);
    if !pf.can_migrate {
        return Err(pf.blockers.join("；"));
    }

    let src = PathBuf::from(source_path);
    let dst = PathBuf::from(&pf.suggested_dest_path);
    let id = Uuid::new_v4().to_string()[..8].to_string();

    // Step 2: Full copy
    let (copied_bytes, copied_files) = match copy_dir_verified(&src, &dst) {
        Ok(res) => res,
        Err(e) => {
            let _ = fs::remove_dir_all(&dst);
            return Err(format!("步骤 2/6 复制失败（已回滚清理目标目录）：{}", e));
        }
    };

    // Step 3: Consistency verification
    if copied_files != pf.source_files || copied_bytes != pf.source_bytes {
        let _ = fs::remove_dir_all(&dst);
        return Err(format!(
            "步骤 3/6 一致性校验未通过（期望 {} 文件 / {} 字节，实际 {} / {}），已安全中止并清理目标目录",
            pf.source_files, pf.source_bytes, copied_files, copied_bytes
        ));
    }

    // Step 4: Atomic rename of original folder to backup
    let bak_name = format!(
        "{}.diskpure_bak_{}",
        src.file_name().unwrap_or_default().to_string_lossy(),
        id
    );
    let bak_path = src
        .parent()
        .ok_or_else(|| "无法获取源目录父级".to_string())?
        .join(bak_name);

    if let Err(e) = fs::rename(&src, &bak_path) {
        let _ = fs::remove_dir_all(&dst);
        return Err(format!(
            "步骤 4/6 原目录可能被程序临时占用，无法重命名切换（源目录完好无损，已清理临时副本）：{}",
            e
        ));
    }

    // Step 5: Create NTFS Directory Junction (target = dst, link = src)
    if let Err(e) = junction::create(&dst, &src) {
        let _ = fs::rename(&bak_path, &src);
        let _ = fs::remove_dir_all(&dst);
        return Err(format!(
            "步骤 5/6 创建 NTFS 目录联接失败（已自动将原目录恢复原位）：{}",
            e
        ));
    }

    // Step 6: Verify junction is readable
    if fs::read_dir(&src).is_err() {
        let _ = junction::delete(&src);
        let _ = fs::remove_dir(&src);
        let _ = fs::rename(&bak_path, &src);
        let _ = fs::remove_dir_all(&dst);
        return Err("步骤 6/6 联接可读性校验失败（已自动回滚到原始状态）".to_string());
    }

    let backup_path = if keep_backup {
        Some(bak_path.to_string_lossy().to_string())
    } else {
        if fs::remove_dir_all(&bak_path).is_err() {
            Some(bak_path.to_string_lossy().to_string())
        } else {
            None
        }
    };

    let record = MigrationRecord {
        id,
        source_path: src.to_string_lossy().to_string(),
        target_path: dst.to_string_lossy().to_string(),
        moved_bytes: copied_bytes,
        file_count: copied_files,
        created_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        status: "active".to_string(),
        backup_path,
    };

    let mut all = load_migrations();
    all.insert(0, record.clone());
    save_migrations(&all);

    append_audit(
        "mover",
        "migrate",
        &format!(
            "无损迁移 {} -> {}（{} 个文件）",
            record.source_path, record.target_path, record.file_count
        ),
        record.moved_bytes,
        true,
    );

    Ok(record)
}

pub fn delete_migration_backup(record_id: &str) -> Result<String, String> {
    let mut records = load_migrations();
    let rec = records
        .iter_mut()
        .find(|r| r.id == record_id)
        .ok_or_else(|| "未找到对应的迁移记录".to_string())?;
    let Some(bak) = rec.backup_path.clone() else {
        return Ok("该迁移记录已无残留备份目录".to_string());
    };
    let bak_path = PathBuf::from(&bak);
    if bak_path.exists() {
        fs::remove_dir_all(&bak_path).map_err(|e| format!("删除备份目录失败: {}", e))?;
    }
    rec.backup_path = None;
    save_migrations(&records);
    append_audit(
        "mover",
        "remove_backup",
        &format!("已清理迁移备份目录: {}", bak),
        0,
        true,
    );
    Ok("备份目录已清理，C 盘空间已完全释放".to_string())
}

/// Reverses a previous junction migration back to a normal folder at its original path.
pub fn restore_migration(record_id: &str) -> Result<String, String> {
    let mut records = load_migrations();
    let rec = records
        .iter_mut()
        .find(|r| r.id == record_id)
        .ok_or_else(|| "未找到对应的迁移记录".to_string())?;

    let src = PathBuf::from(&rec.source_path);
    let dst = PathBuf::from(&rec.target_path);

    if !junction::exists(&src).unwrap_or(false) {
        return Err("原路径当前不是有效的目录联接点，无法自动迁回".to_string());
    }
    if !dst.exists() {
        return Err("目标盘上的真实数据目录不存在，无法迁回".to_string());
    }

    let (need_bytes, need_files) = measure_dir(&dst);
    let src_parent = src.parent().ok_or_else(|| "无法获取原父目录".to_string())?;
    let free = get_drive_free_bytes(src_parent);
    if free < need_bytes.saturating_add(50 * 1024 * 1024) {
        return Err("原分区剩余空间不足，无法迁回".to_string());
    }

    let tmp_restore = src_parent.join(format!(
        "{}.diskpure_restore_{}",
        src.file_name().unwrap_or_default().to_string_lossy(),
        rec.id
    ));

    let (copied_bytes, copied_files) = match copy_dir_verified(&dst, &tmp_restore) {
        Ok(v) => v,
        Err(e) => {
            let _ = fs::remove_dir_all(&tmp_restore);
            return Err(format!("迁回复制失败（已回滚）：{}", e));
        }
    };
    if copied_files != need_files || copied_bytes != need_bytes {
        let _ = fs::remove_dir_all(&tmp_restore);
        return Err("迁回校验不一致，已安全中止".to_string());
    }

    // Remove junction & rename restored folder into place
    if let Err(e) = junction::delete(&src).and_then(|_| fs::remove_dir(&src)) {
        let _ = fs::remove_dir_all(&tmp_restore);
        return Err(format!("移除联接点失败: {}", e));
    }

    if let Err(e) = fs::rename(&tmp_restore, &src) {
        let _ = junction::create(&dst, &src);
        return Err(format!("恢复目录命名失败（已重新挂回联接点）：{}", e));
    }

    let _ = fs::remove_dir_all(&dst);
    if let Some(ref bak) = rec.backup_path {
        let _ = fs::remove_dir_all(bak);
    }
    rec.status = "restored".to_string();
    rec.backup_path = None;
    let msg = format!("已成功将 {} 无损迁回原路径", rec.source_path);
    save_migrations(&records);

    append_audit("mover", "restore", &msg, copied_bytes, true);
    Ok(msg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn junction_roundtrip_works() {
        let base = std::env::temp_dir().join(format!("diskpure_junc_test_{}", Uuid::new_v4()));
        let target = base.join("real_target");
        let link = base.join("link_here");
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("hello.txt"), b"ok").unwrap();

        junction::create(&target, &link).unwrap();
        assert!(junction::exists(&link).unwrap());
        assert_eq!(fs::read_to_string(link.join("hello.txt")).unwrap(), "ok");

        junction::delete(&link).unwrap();
        fs::remove_dir(&link).unwrap();
        fs::remove_dir_all(&base).unwrap();
    }
}
