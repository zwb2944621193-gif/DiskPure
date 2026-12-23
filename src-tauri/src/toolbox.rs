use crate::models::{
    CompressionStats, DuplicateFileItem, DuplicateGroup, DuplicateScanReport, VirtualDiskItem,
};
use crate::quarantine::quarantine_paths;
use crate::safety::{
    append_audit, check_protected_path, is_elevated, is_reparse_point, normalize_lower,
    safe_delete_path,
};
use chrono::{DateTime, Local};
use rayon::prelude::*;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Instant, SystemTime};
use uuid::Uuid;
use walkdir::WalkDir;
use windows::core::PCWSTR;
use windows::Win32::Storage::FileSystem::{GetCompressedFileSizeW, INVALID_FILE_SIZE};

const CREATE_NO_WINDOW: u32 = 0x08000000;

fn fmt_systime(st: Option<SystemTime>) -> String {
    st.map(|t| {
        let dt: DateTime<Local> = t.into();
        dt.format("%Y-%m-%d %H:%M").to_string()
    })
    .unwrap_or_else(|| "-".to_string())
}

/// Returns the actual physical bytes allocated on disk for a file (reflecting NTFS WOF compression).
fn get_file_on_disk_bytes(path: &Path, fallback_logical: u64) -> u64 {
    let wide: Vec<u16> = path
        .as_os_str()
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut high: u32 = 0;
    let low = unsafe { GetCompressedFileSizeW(PCWSTR(wide.as_ptr()), Some(&mut high)) };
    if low == INVALID_FILE_SIZE && high == 0 {
        return fallback_logical;
    }
    ((high as u64) << 32) | (low as u64)
}

fn measure_compression(dir: &Path) -> (u64, u64, u64) {
    let mut logical = 0u64;
    let mut on_disk = 0u64;
    let mut files = 0u64;

    if dir.is_file() {
        let sz = fs::metadata(dir).map(|m| m.len()).unwrap_or(0);
        return (sz, get_file_on_disk_bytes(dir, sz), 1);
    }

    for e in WalkDir::new(dir)
        .follow_links(false)
        .into_iter()
        .filter_entry(|ent| ent.path() == dir || !is_reparse_point(ent.path()))
        .flatten()
    {
        if e.file_type().is_file() {
            if let Ok(m) = e.metadata() {
                let sz = m.len();
                logical = logical.saturating_add(sz);
                let phys = get_file_on_disk_bytes(e.path(), sz);
                on_disk = on_disk.saturating_add(phys.min(sz));
                files += 1;
            }
        }
    }
    (logical, on_disk, files)
}

/// Inspects current NTFS transparent compression savings of a folder without modifying anything.
pub fn inspect_folder_compression(target_path: &str) -> Result<CompressionStats, String> {
    let start = Instant::now();
    let p = PathBuf::from(target_path.trim());
    if !p.exists() || !p.is_dir() {
        return Err("目录不存在或不是有效文件夹".to_string());
    }
    if let Some(reason) = check_protected_path(&p, true) {
        return Err(format!("安全拦截（不允许压缩系统核心目录）：{}", reason));
    }

    let (logical, on_disk, files) = measure_compression(&p);
    let saved = logical.saturating_sub(on_disk);
    let ratio = if logical > 0 {
        (saved as f64 / logical as f64) * 100.0
    } else {
        0.0
    };

    Ok(CompressionStats {
        target_path: target_path.to_string(),
        logical_bytes: logical,
        on_disk_bytes: on_disk,
        saved_bytes: saved,
        ratio_percent: (ratio * 10.0).round() / 10.0,
        file_count: files,
        algorithm: "检测状态".to_string(),
        duration_ms: start.elapsed().as_millis() as u64,
        message: if saved > 1024 * 1024 {
            format!("当前已处于 NTFS 压缩状态，已节省 {:.1}% 物理空间", ratio)
        } else {
            "当前尚未启用 NTFS 透明压缩，可执行无损压缩瘦身".to_string()
        },
    })
}

/// Losslessly compresses a folder in-place using Windows native NTFS WOF (CompactGUI mechanism).
/// Games and applications keep running normally without manual decompression.
pub fn compress_folder_lossless(
    target_path: &str,
    algorithm: &str,
) -> Result<CompressionStats, String> {
    let start = Instant::now();
    let p = PathBuf::from(target_path.trim());
    if !p.exists() || !p.is_dir() {
        return Err("目录不存在或不是有效文件夹".to_string());
    }
    if is_reparse_point(&p) {
        return Err("目标为符号链接/目录联接点，请直接选择真实目标目录".to_string());
    }
    if let Some(reason) = check_protected_path(&p, true) {
        return Err(format!("安全拦截（不允许压缩系统关键目录）：{}", reason));
    }

    let algo = match algorithm.to_ascii_uppercase().as_str() {
        "XPRESS4K" => "XPRESS4K",
        "XPRESS8K" => "XPRESS8K",
        "XPRESS16K" => "XPRESS16K",
        "LZX" => "LZX",
        _ => "XPRESS8K",
    };

    let (_, before_on_disk, _) = measure_compression(&p);

    // /C compress, /S:<dir> recursive, /I ignore errors on locked files, /Q quiet, /EXE:<algo> modern WOF compression
    let out = Command::new("compact.exe")
        .args([
            "/C",
            &format!("/S:{}", p.to_string_lossy()),
            "/I",
            "/Q",
            &format!("/EXE:{}", algo),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("无法调用系统 compact.exe: {}", e))?;

    if !out.status.success() {
        return Err(format!(
            "compact.exe 返回异常退出码 {:?}（请确认目标位于 NTFS 分区且具有写入权限）",
            out.status.code()
        ));
    }

    let (logical, after_on_disk, files) = measure_compression(&p);
    let saved_total = logical.saturating_sub(after_on_disk);
    let newly_saved = before_on_disk.saturating_sub(after_on_disk);
    let ratio = if logical > 0 {
        (saved_total as f64 / logical as f64) * 100.0
    } else {
        0.0
    };

    let msg = format!(
        "无损压缩完成（{}）：逻辑 {:.1} MB → 物理占用 {:.1} MB，总计节省 {:.1} MB（{:.1}%），程序与游戏可直接正常运行",
        algo,
        logical as f64 / (1024.0 * 1024.0),
        after_on_disk as f64 / (1024.0 * 1024.0),
        saved_total as f64 / (1024.0 * 1024.0),
        ratio
    );
    append_audit("toolbox", "ntfs_compress", &msg, newly_saved, true);

    Ok(CompressionStats {
        target_path: target_path.to_string(),
        logical_bytes: logical,
        on_disk_bytes: after_on_disk,
        saved_bytes: saved_total,
        ratio_percent: (ratio * 10.0).round() / 10.0,
        file_count: files,
        algorithm: algo.to_string(),
        duration_ms: start.elapsed().as_millis() as u64,
        message: msg,
    })
}

/// Restores a compressed folder back to standard uncompressed NTFS allocation.
pub fn decompress_folder_lossless(target_path: &str) -> Result<CompressionStats, String> {
    let start = Instant::now();
    let p = PathBuf::from(target_path.trim());
    if !p.exists() || !p.is_dir() {
        return Err("目录不存在或不是有效文件夹".to_string());
    }
    if let Some(reason) = check_protected_path(&p, true) {
        return Err(format!("安全拦截：{}", reason));
    }

    let out = Command::new("compact.exe")
        .args(["/U", &format!("/S:{}", p.to_string_lossy()), "/I", "/Q", "/EXE"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("无法调用系统 compact.exe: {}", e))?;

    if !out.status.success() {
        return Err(format!("还原解压失败，退出码 {:?}", out.status.code()));
    }

    let (logical, on_disk, files) = measure_compression(&p);
    let saved = logical.saturating_sub(on_disk);
    let ratio = if logical > 0 {
        (saved as f64 / logical as f64) * 100.0
    } else {
        0.0
    };

    let msg = format!("已将 {} 还原为标准未压缩状态", target_path);
    append_audit("toolbox", "ntfs_decompress", &msg, 0, true);

    Ok(CompressionStats {
        target_path: target_path.to_string(),
        logical_bytes: logical,
        on_disk_bytes: on_disk,
        saved_bytes: saved,
        ratio_percent: (ratio * 10.0).round() / 10.0,
        file_count: files,
        algorithm: "已还原解压".to_string(),
        duration_ms: start.elapsed().as_millis() as u64,
        message: msg,
    })
}

// ---------------- Exact Duplicate Large File Finder (Czkawka 3-Stage Pipeline) ----------------

const DUP_SKIP_DIR_NAMES: &[&str] = &[
    "$recycle.bin",
    "system volume information",
    "windows",
    "program files",
    "program files (x86)",
    "programdata",
    "appdata",
    "node_modules",
    ".git",
    "target",
    ".venv",
    "venv",
    "steamlibrary",
    "wegameapps",
    "wegame",
    "onedrive",
    "recovery",
    "perflogs",
    "quarantine",
];

fn hash_head_tail(path: &Path, size: u64) -> Option<String> {
    let mut f = File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let chunk = 4096usize;
    let mut buf = vec![0u8; chunk];

    let n1 = f.read(&mut buf).ok()?;
    hasher.update(&buf[..n1]);

    if size > (chunk as u64) * 2 {
        let _ = f.seek(SeekFrom::End(-(chunk as i64))).ok()?;
        let n2 = f.read(&mut buf).ok()?;
        hasher.update(&buf[..n2]);
    }
    Some(format!("{:x}", hasher.finalize()))
}

fn hash_full_file(path: &Path) -> Option<String> {
    let mut f = File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Some(format!("{:x}", hasher.finalize()))
}

/// Scans for 100% byte-identical duplicate large files (NO perceptual/similar photo or video matching).
/// Uses Czkawka's 3-stage pipeline: Size -> Head+Tail 8KB Hash -> Full SHA-256 Hash.
pub fn scan_exact_duplicates(
    root_paths: Vec<String>,
    min_size_mb: u64,
    skip_system_and_apps: bool,
) -> Result<DuplicateScanReport, String> {
    if root_paths.is_empty() {
        return Err("请至少选择一个扫描目录或分区".to_string());
    }
    let start = Instant::now();
    let min_bytes = min_size_mb.max(1) * 1024 * 1024;

    // Stage 1: Group files by exact byte length
    let mut by_size: HashMap<u64, Vec<(PathBuf, Option<SystemTime>)>> = HashMap::new();
    let mut scanned_files = 0u64;
    let mut seen_paths: HashSet<String> = HashSet::new();

    for raw_root in &root_paths {
        let root = PathBuf::from(raw_root);
        if !root.exists() {
            continue;
        }
        for entry in WalkDir::new(&root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| {
                let p = e.path();
                if p == root {
                    return true;
                }
                if is_reparse_point(p) || check_protected_path(p, false).is_some() {
                    return false;
                }
                if e.file_type().is_dir() && skip_system_and_apps {
                    if let Some(dn) = p.file_name().and_then(|s| s.to_str()) {
                        if DUP_SKIP_DIR_NAMES.contains(&dn.to_ascii_lowercase().as_str()) {
                            return false;
                        }
                    }
                }
                true
            })
            .flatten()
        {
            if !entry.file_type().is_file() {
                continue;
            }
            scanned_files += 1;
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let sz = meta.len();
            if sz < min_bytes {
                continue;
            }
            let p = entry.into_path();
            if seen_paths.insert(normalize_lower(&p)) {
                by_size.entry(sz).or_default().push((p, meta.modified().ok()));
            }
        }
    }

    // Keep only sizes with >= 2 files
    let size_candidates: Vec<(u64, PathBuf, Option<SystemTime>)> = by_size
        .into_iter()
        .filter(|(_, list)| list.len() >= 2)
        .flat_map(|(sz, list)| list.into_iter().map(move |(p, mt)| (sz, p, mt)))
        .collect();

    // Stage 2: Parallel head+tail 8KB partial hash
    let partial_hashed: Vec<(String, u64, PathBuf, Option<SystemTime>)> = size_candidates
        .into_par_iter()
        .filter_map(|(sz, p, mt)| {
            let ph = hash_head_tail(&p, sz)?;
            Some((format!("{}:{}", sz, ph), sz, p, mt))
        })
        .collect();

    let mut by_partial: HashMap<String, Vec<(u64, PathBuf, Option<SystemTime>)>> = HashMap::new();
    for (k, sz, p, mt) in partial_hashed {
        by_partial.entry(k).or_default().push((sz, p, mt));
    }

    let full_candidates: Vec<(u64, PathBuf, Option<SystemTime>)> = by_partial
        .into_iter()
        .filter(|(_, list)| list.len() >= 2)
        .flat_map(|(_, list)| list.into_iter())
        .collect();

    // Stage 3: Parallel full SHA-256 verification (100% byte-identical guarantee)
    let full_hashed: Vec<(String, u64, PathBuf, Option<SystemTime>)> = full_candidates
        .into_par_iter()
        .filter_map(|(sz, p, mt)| {
            let fh = hash_full_file(&p)?;
            Some((fh, sz, p, mt))
        })
        .collect();

    let mut by_full: HashMap<String, Vec<(u64, PathBuf, Option<SystemTime>)>> = HashMap::new();
    for (hash, sz, p, mt) in full_hashed {
        by_full.entry(hash).or_default().push((sz, p, mt));
    }

    let mut groups: Vec<DuplicateGroup> = by_full
        .into_iter()
        .filter(|(_, list)| list.len() >= 2)
        .map(|(hash, mut list)| {
            // Keep the oldest / shortest path copy as recommended_keep
            list.sort_by(|a, b| {
                a.2.cmp(&b.2)
                    .then_with(|| a.1.to_string_lossy().len().cmp(&b.1.to_string_lossy().len()))
            });
            let size_bytes = list[0].0;
            let reclaimable_bytes = size_bytes.saturating_mul((list.len() - 1) as u64);
            let files: Vec<DuplicateFileItem> = list
                .into_iter()
                .enumerate()
                .map(|(idx, (sz, p, mt))| DuplicateFileItem {
                    name: p
                        .file_name()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_default(),
                    path: p.to_string_lossy().to_string(),
                    size_bytes: sz,
                    modified_at: fmt_systime(mt),
                    recommended_keep: idx == 0,
                })
                .collect();

            DuplicateGroup {
                hash: hash[..16].to_string(),
                size_bytes,
                reclaimable_bytes,
                files,
            }
        })
        .collect();

    groups.sort_by(|a, b| b.reclaimable_bytes.cmp(&a.reclaimable_bytes));
    groups.truncate(150);

    let total_duplicate_files: usize = groups.iter().map(|g| g.files.len() - 1).sum();
    let total_reclaimable_bytes: u64 = groups.iter().map(|g| g.reclaimable_bytes).sum();

    Ok(DuplicateScanReport {
        root_paths,
        min_size_mb,
        groups,
        total_duplicate_files,
        total_reclaimable_bytes,
        scanned_files,
        duration_ms: start.elapsed().as_millis() as u64,
    })
}

pub fn clean_duplicate_files(paths: Vec<String>, mode: &str) -> Result<String, String> {
    if paths.is_empty() {
        return Err("请先勾选要清理的重复文件副本".to_string());
    }
    if mode == "quarantine" {
        return quarantine_paths(paths, "toolbox", "精确重复大文件副本");
    }

    let use_recycle = mode != "permanent";
    let mut removed = 0usize;
    let mut reclaimed = 0u64;
    let mut errs = Vec::new();
    for raw in paths {
        let p = PathBuf::from(&raw);
        if !p.exists() || !p.is_file() {
            continue;
        }
        let sz = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
        match safe_delete_path(&p, use_recycle) {
            Ok(()) => {
                removed += 1;
                reclaimed = reclaimed.saturating_add(sz);
            }
            Err(e) => errs.push(format!("{}: {}", raw, e)),
        }
    }
    let label = if use_recycle { "移入回收站" } else { "直接删除" };
    let msg = if errs.is_empty() {
        format!(
            "已将 {} 个重复文件副本{}，释放 {:.1} MB",
            removed,
            label,
            reclaimed as f64 / (1024.0 * 1024.0)
        )
    } else {
        format!(
            "已{} {} 个副本（释放 {:.1} MB），跳过 {} 项：{}",
            label,
            removed,
            reclaimed as f64 / (1024.0 * 1024.0),
            errs.len(),
            errs.iter().take(2).cloned().collect::<Vec<_>>().join("；")
        )
    };
    append_audit("toolbox", "dedupe_clean", &msg, reclaimed, errs.is_empty());
    Ok(msg)
}

// ---------------- WSL2 / Docker Virtual Disk (.vhdx) Detector & Safe Compactor ----------------

pub fn scan_virtual_disks() -> Vec<VirtualDiskItem> {
    let mut results = Vec::new();
    let mut seen = HashSet::new();

    let mut push_vhdx = |p: PathBuf, label: String, kind: &str| {
        if !p.exists() || !p.is_file() {
            return;
        }
        if !seen.insert(normalize_lower(&p)) {
            return;
        }
        if let Ok(m) = fs::metadata(&p) {
            results.push(VirtualDiskItem {
                label,
                kind: kind.to_string(),
                path: p.to_string_lossy().to_string(),
                size_bytes: m.len(),
                modified_at: fmt_systime(m.modified().ok()),
            });
        }
    };

    if let Ok(lad) = std::env::var("LOCALAPPDATA") {
        let lad_p = PathBuf::from(&lad);
        // 1. Docker Desktop WSL2 virtual disks
        let docker_wsl = lad_p.join("Docker").join("wsl");
        if docker_wsl.exists() {
            for e in WalkDir::new(&docker_wsl).max_depth(3).into_iter().flatten() {
                if e.file_type().is_file()
                    && e.path()
                        .extension()
                        .and_then(|s| s.to_str())
                        .map(|s| s.eq_ignore_ascii_case("vhdx"))
                        .unwrap_or(false)
                {
                    let parent_name = e
                        .path()
                        .parent()
                        .and_then(|pr| pr.file_name())
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_else(|| "Docker".to_string());
                    push_vhdx(
                        e.into_path(),
                        format!("Docker Desktop WSL2 ({})", parent_name),
                        "Docker",
                    );
                }
            }
        }

        // 2. WSL2 Distros under Packages\*\LocalState\ext4.vhdx
        let packages = lad_p.join("Packages");
        if let Ok(rd) = fs::read_dir(&packages) {
            for ent in rd.flatten() {
                let vhdx = ent.path().join("LocalState").join("ext4.vhdx");
                if vhdx.exists() {
                    let pkg_name = ent.file_name().to_string_lossy().to_string();
                    let short = pkg_name.split('_').next().unwrap_or(&pkg_name).to_string();
                    push_vhdx(vhdx, format!("WSL2 Linux 发行版 ({})", short), "WSL2");
                }
            }
        }
    }

    results.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    results
}

/// Safely compacts a WSL2/Docker ext4.vhdx file using official `wsl --shutdown` + `diskpart` readonly compact.
/// Requires Administrator privileges; never deletes Linux files inside the image.
pub fn compact_virtual_disk(vhdx_path: &str) -> Result<String, String> {
    let p = PathBuf::from(vhdx_path.trim());
    if !p.exists() || !p.is_file() {
        return Err("虚拟磁盘文件不存在".to_string());
    }
    let is_vhdx = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.eq_ignore_ascii_case("vhdx"))
        .unwrap_or(false);
    if !is_vhdx {
        return Err("仅允许对 .vhdx 虚拟磁盘执行安全压实".to_string());
    }
    if !is_elevated() {
        return Err(
            "压缩 WSL2/Docker 虚拟磁盘需要管理员权限。请右键桌面 DiskPure 图标选择「以管理员身份运行」后再执行此操作。"
                .to_string(),
        );
    }

    let before_bytes = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);

    // 1. Gracefully shut down WSL so the vhdx is cleanly unmounted and flushed
    let _ = Command::new("wsl.exe")
        .arg("--shutdown")
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    // 2. Write a temporary diskpart script using readonly attach + compact vdisk
    let script_path = std::env::temp_dir().join(format!("diskpure_vhdx_{}.txt", Uuid::new_v4()));
    let escaped = vhdx_path.replace('"', "");
    let script = format!(
        "select vdisk file=\"{}\"\r\nattach vdisk readonly\r\ncompact vdisk\r\ndetach vdisk\r\nexit\r\n",
        escaped
    );
    fs::write(&script_path, script).map_err(|e| format!("生成 diskpart 脚本失败: {}", e))?;

    let out = Command::new("diskpart.exe")
        .args(["/s", &script_path.to_string_lossy()])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let _ = fs::remove_file(&script_path);

    let out = out.map_err(|e| format!("调用 diskpart 失败: {}", e))?;
    if !out.status.success() {
        return Err(
            "diskpart 压实失败（可能 Docker Desktop 或 WSL 仍在占用该磁盘，请先退出 Docker Desktop 后重试）"
                .to_string(),
        );
    }

    let after_bytes = fs::metadata(&p).map(|m| m.len()).unwrap_or(before_bytes);
    let saved = before_bytes.saturating_sub(after_bytes);
    let msg = format!(
        "虚拟磁盘无损压实完成：{}（{:.1} MB → {:.1} MB，实际回收 {:.1} MB）",
        vhdx_path,
        before_bytes as f64 / (1024.0 * 1024.0),
        after_bytes as f64 / (1024.0 * 1024.0),
        saved as f64 / (1024.0 * 1024.0)
    );
    append_audit("toolbox", "compact_vhdx", &msg, saved, true);
    Ok(msg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_duplicate_finder_detects_identical_files_only() {
        let base = std::env::temp_dir().join(format!("diskpure_dup_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&base).unwrap();
        let payload_a = vec![b'A'; 1024 * 1024 + 64];
        let payload_b = vec![b'B'; 1024 * 1024 + 64];

        fs::write(base.join("a1.bin"), &payload_a).unwrap();
        fs::write(base.join("a2.bin"), &payload_a).unwrap();
        fs::write(base.join("b1.bin"), &payload_b).unwrap();

        let rep = scan_exact_duplicates(vec![base.to_string_lossy().to_string()], 1, false).unwrap();
        assert_eq!(rep.groups.len(), 1);
        assert_eq!(rep.groups[0].files.len(), 2);
        assert_eq!(rep.total_duplicate_files, 1);

        fs::remove_dir_all(&base).unwrap();
    }
}
