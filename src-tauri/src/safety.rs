use crate::models::{AuditEntry, DriveInfo};
use chrono::Local;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
use windows::Win32::Storage::FileSystem::{
    GetDiskFreeSpaceExW, GetDriveTypeW, GetFileAttributesW, GetLogicalDrives, GetVolumeInformationW,
    FILE_ATTRIBUTE_REPARSE_POINT, INVALID_FILE_ATTRIBUTES,
};
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

/// System-critical paths that DiskPure NEVER allows deleting or migrating.
const PROTECTED_EXACT_OR_PREFIX_REL: &[&str] = &[
    "windows\\system32",
    "windows\\syswow64",
    "windows\\winsxs",
    "windows\\boot",
    "windows\\fonts",
    "windows\\servicing",
    "windows\\security",
    "windows\\systemapps",
    "program files\\windowsapps",
    "program files\\windows defender",
    "system volume information",
    "recovery",
    "boot",
    "efi",
];

const PROTECTED_ROOT_DIRS: &[&str] = &[
    "windows",
    "program files",
    "program files (x86)",
    "programdata",
    "users",
];

const PROTECTED_FILENAME_EXACT: &[&str] = &[
    "pagefile.sys",
    "swapfile.sys",
    "hiberfil.sys",
    "bootmgr",
    "bootnxt",
    "ntldr",
    "ntuser.dat",
    "usrclass.dat",
    "desktop.ini",
];

/// Paths that must NEVER be deleted during recursive cleanup (WSL rootfs, OneDrive cloud stubs, etc.)
const EXCLUDED_SUBSTRINGS: &[&str] = &[
    "\\appdata\\local\\lxss",
    "\\localstate\\rootfs",
    "\\onedrive",
    "\\system volume information",
    "\\$recycle.bin",
];

pub fn app_data_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    let dir = base.join("DiskPure");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn audit_log_file() -> PathBuf {
    app_data_dir().join("audit_log.jsonl")
}

pub fn migrations_file() -> PathBuf {
    app_data_dir().join("migrations.json")
}

pub fn append_audit(module: &str, action: &str, summary: &str, bytes_affected: u64, success: bool) {
    let entry = AuditEntry {
        timestamp: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        module: module.to_string(),
        action: action.to_string(),
        summary: summary.to_string(),
        bytes_affected,
        success,
    };
    if let Ok(line) = serde_json::to_string(&entry) {
        if let Ok(mut f) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(audit_log_file())
        {
            let _ = writeln!(f, "{}", line);
        }
    }
}

pub fn read_audit_logs(limit: usize) -> Vec<AuditEntry> {
    let Ok(text) = fs::read_to_string(audit_log_file()) else {
        return Vec::new();
    };
    let mut entries: Vec<AuditEntry> = text
        .lines()
        .filter_map(|l| serde_json::from_str::<AuditEntry>(l).ok())
        .collect();
    entries.reverse();
    entries.truncate(limit);
    entries
}

pub fn audit_totals() -> (u64, usize) {
    let Ok(text) = fs::read_to_string(audit_log_file()) else {
        return (0, 0);
    };
    let mut bytes = 0u64;
    let mut runs = 0usize;
    for line in text.lines() {
        if let Ok(e) = serde_json::from_str::<AuditEntry>(line) {
            if e.success
                && (e.module == "cleaner"
                    || e.module == "ai_projects"
                    || e.module == "games"
                    || e.module == "toolbox"
                    || (e.module == "quarantine"
                        && (e.action == "purge" || e.action == "purge_all"))
                    || (e.module == "scatter" && e.action == "delete"))
            {
                bytes = bytes.saturating_add(e.bytes_affected);
                runs += 1;
            }
        }
    }
    (bytes, runs)
}

pub fn normalize_lower(path: &Path) -> String {
    let s = path.to_string_lossy().replace('/', "\\");
    let trimmed = s.strip_prefix(r"\\?\").unwrap_or(&s);
    trimmed.trim_end_matches('\\').to_ascii_lowercase()
}

pub fn is_reparse_point(path: &Path) -> bool {
    let mut wide: Vec<u16> = path.as_os_str().to_string_lossy().encode_utf16().collect();
    wide.push(0);
    let attrs = unsafe { GetFileAttributesW(PCWSTR(wide.as_ptr())) };
    if attrs == INVALID_FILE_ATTRIBUTES {
        return false;
    }
    (attrs & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0
}

/// Checks if a path is in DiskPure's hard-coded protection guardrails.
/// Returns Some(reason) if protected, None if safe to operate on.
pub fn check_protected_path(path: &Path, for_migration: bool) -> Option<String> {
    let norm = normalize_lower(path);
    if norm.len() <= 3 && norm.ends_with(':') {
        return Some("禁止直接操作磁盘根目录".to_string());
    }
    if norm.contains("..") {
        return Some("路径包含非法相对跳转 (..)".to_string());
    }

    // Extract path after drive prefix "c:\"
    let rel = if norm.len() >= 3 && norm.as_bytes()[1] == b':' && norm.as_bytes()[2] == b'\\' {
        &norm[3..]
    } else {
        norm.as_str()
    };

    if rel.is_empty() {
        return Some("禁止操作磁盘根目录".to_string());
    }

    // Protect exact root system directories (e.g., C:\Windows, C:\Users)
    for root_dir in PROTECTED_ROOT_DIRS {
        if rel == *root_dir {
            return Some(format!("受保护的系统顶级目录: {}", root_dir));
        }
    }

    // Protect user profile root (e.g., C:\Users\username)
    let parts: Vec<&str> = rel.split('\\').collect();
    if parts.len() == 2 && parts[0] == "users" {
        return Some("禁止直接删除或整目录迁移 Windows 用户配置根目录".to_string());
    }

    // Protect deep critical system subtrees
    for pref in PROTECTED_EXACT_OR_PREFIX_REL {
        if rel == *pref || rel.starts_with(&format!("{}\\", pref)) {
            // Allow specific safe Windows\WinSxS\ManifestCache for cleaner, never for migration
            if !for_migration && rel.starts_with("windows\\winsxs\\manifestcache") {
                continue;
            }
            return Some(format!("受保护的系统关键目录: {}", pref));
        }
    }

    // Protect sensitive filenames
    if let Some(fname) = path.file_name().and_then(|n| n.to_str()) {
        let fl = fname.to_ascii_lowercase();
        if PROTECTED_FILENAME_EXACT.contains(&fl.as_str()) {
            return Some(format!("受保护的系统关键文件: {}", fname));
        }
    }

    // For migration, additionally block all of C:\Windows, ProgramData, OneDrive, WSL
    if for_migration {
        if rel.starts_with("windows\\") || rel == "windows" {
            return Some("禁止迁移 Windows 系统目录下的任何文件夹".to_string());
        }
        if rel.starts_with("programdata\\microsoft\\windows") {
            return Some("禁止迁移 Windows 核心配置目录".to_string());
        }
        if norm.contains("\\onedrive") {
            return Some("禁止迁移 OneDrive 同步目录（易导致云端文件误删）".to_string());
        }
        if norm.contains("\\appdata\\local\\packages") {
            return Some("禁止迁移 UWP/Store 应用沙箱目录（会导致应用损坏）".to_string());
        }
    }

    // Global exclusion substrings (WSL rootfs, OneDrive, etc.)
    for sub in EXCLUDED_SUBSTRINGS {
        if norm.contains(sub) {
            return Some(format!("命中安全排除规则 ({})", sub.trim_start_matches('\\')));
        }
    }

    None
}

/// Safely deletes a single file or directory.
/// - Never deletes protected paths.
/// - Never follows symlinks/junctions into their targets.
/// - Uses Windows Recycle Bin when `use_recycle_bin` is true.
pub fn safe_delete_path(path: &Path, use_recycle_bin: bool) -> Result<(), String> {
    if let Some(reason) = check_protected_path(path, false) {
        return Err(reason);
    }
    if !path.exists() && !is_reparse_point(path) {
        return Ok(());
    }
    // Never follow reparse point targets; only remove the link itself if requested directly
    if is_reparse_point(path) {
        return Err("跳过符号链接/联接点以防跨盘误删".to_string());
    }

    if use_recycle_bin {
        trash::delete(path).map_err(|e| format!("移入回收站失败: {}", e))
    } else if path.is_dir() {
        fs::remove_dir_all(path).map_err(|e| format!("删除目录失败: {}", e))
    } else {
        fs::remove_file(path).map_err(|e| format!("删除文件失败: {}", e))
    }
}

pub fn is_elevated() -> bool {
    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut ret_len = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut elevation as *mut _ as *mut _),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        )
        .is_ok();
        let _ = CloseHandle(token);
        ok && elevation.TokenIsElevated != 0
    }
}

pub fn list_drives() -> Vec<DriveInfo> {
    let sys_drive = std::env::var("SystemDrive")
        .unwrap_or_else(|_| "C:".to_string())
        .to_ascii_uppercase();
    let mask = unsafe { GetLogicalDrives() };
    let mut drives = Vec::new();

    for i in 0..26u8 {
        if (mask & (1 << i)) == 0 {
            continue;
        }
        let letter_char = (b'A' + i) as char;
        let root_str = format!("{}:\\", letter_char);
        let wide_root: Vec<u16> = root_str.encode_utf16().chain(std::iter::once(0)).collect();

        let dtype = unsafe { GetDriveTypeW(PCWSTR(wide_root.as_ptr())) };
        // Only fixed (3) and removable (2) drives
        if dtype != 3 && dtype != 2 {
            continue;
        }
        let drive_type = if dtype == 3 {
            "本地磁盘".to_string()
        } else {
            "可移动磁盘".to_string()
        };

        let mut free_avail = 0u64;
        let mut total_bytes = 0u64;
        let mut total_free = 0u64;
        let ok_space = unsafe {
            GetDiskFreeSpaceExW(
                PCWSTR(wide_root.as_ptr()),
                Some(&mut free_avail),
                Some(&mut total_bytes),
                Some(&mut total_free),
            )
            .is_ok()
        };
        if !ok_space || total_bytes == 0 {
            continue;
        }

        let mut vol_name = [0u16; 260];
        let mut fs_name = [0u16; 64];
        let _ = unsafe {
            GetVolumeInformationW(
                PCWSTR(wide_root.as_ptr()),
                Some(&mut vol_name),
                None,
                None,
                None,
                Some(&mut fs_name),
            )
        };
        let label = String::from_utf16_lossy(
            &vol_name[..vol_name.iter().position(|&c| c == 0).unwrap_or(0)],
        );
        let file_system = String::from_utf16_lossy(
            &fs_name[..fs_name.iter().position(|&c| c == 0).unwrap_or(0)],
        );

        let letter_colon = format!("{}:", letter_char);
        drives.push(DriveInfo {
            letter: root_str,
            label: if label.is_empty() {
                "本地磁盘".to_string()
            } else {
                label
            },
            file_system,
            total_bytes,
            free_bytes: total_free,
            used_bytes: total_bytes.saturating_sub(total_free),
            is_system_drive: letter_colon == sys_drive,
            drive_type,
        });
    }

    drives
}

pub fn get_drive_free_bytes(path: &Path) -> u64 {
    let s = path.to_string_lossy();
    let root = if s.len() >= 2 && s.as_bytes()[1] == b':' {
        format!("{}\\", &s[0..2])
    } else {
        "C:\\".to_string()
    };
    let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
    let mut free_avail = 0u64;
    let mut total = 0u64;
    let mut total_free = 0u64;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            PCWSTR(wide.as_ptr()),
            Some(&mut free_avail),
            Some(&mut total),
            Some(&mut total_free),
        )
        .is_ok()
    };
    if ok {
        free_avail
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protects_critical_system_paths() {
        assert!(check_protected_path(Path::new(r"C:\"), false).is_some());
        assert!(check_protected_path(Path::new(r"C:\Windows"), false).is_some());
        assert!(check_protected_path(Path::new(r"C:\Windows\System32\cmd.exe"), false).is_some());
        assert!(check_protected_path(Path::new(r"C:\Users\Alice"), false).is_some());
        assert!(check_protected_path(Path::new(r"C:\Users\Alice\OneDrive\Docs"), false).is_some());
        assert!(check_protected_path(Path::new(r"C:\pagefile.sys"), false).is_some());
        assert!(check_protected_path(Path::new(r"C:\Windows\Temp"), true).is_some());
    }

    #[test]
    fn allows_safe_cache_paths() {
        assert!(check_protected_path(Path::new(r"C:\Windows\Temp\abc.tmp"), false).is_none());
        assert!(
            check_protected_path(Path::new(r"C:\Users\Alice\AppData\Local\Temp\foo.log"), false)
                .is_none()
        );
        assert!(check_protected_path(Path::new(r"C:\Games\MyGame"), true).is_none());
    }
}
