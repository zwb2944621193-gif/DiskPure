use crate::models::{LockInspectResult, LockingProcess};
use crate::safety::{append_audit, check_protected_path, safe_delete_path};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, ERROR_MORE_DATA, ERROR_SUCCESS};
use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_DELAY_UNTIL_REBOOT};
use windows::Win32::System::RestartManager::{
    RmEndSession, RmGetList, RmRegisterResources, RmStartSession, CCH_RM_SESSION_KEY,
    RM_PROCESS_INFO,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_NAME_FORMAT,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
};

const CRITICAL_PROCESSES: &[&str] = &[
    "system",
    "idle",
    "smss.exe",
    "csrss.exe",
    "wininit.exe",
    "services.exe",
    "lsass.exe",
    "winlogon.exe",
    "svchost.exe",
    "dwm.exe",
    "explorer.exe",
    "fontdrvhost.exe",
    "sihost.exe",
    "taskhostw.exe",
    "msmpeng.exe",
    "securityhealthservice.exe",
    "diskpure.exe",
];

fn query_process_exe(pid: u32) -> String {
    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return String::new();
        };
        let mut buf = vec![0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_FORMAT(0),
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        if ok && len > 0 {
            String::from_utf16_lossy(&buf[..len as usize])
        } else {
            String::new()
        }
    }
}

fn rm_app_type_label(t: i32) -> &'static str {
    match t {
        0 => "未知应用",
        1 => "主窗口应用",
        2 => "后台应用",
        3 => "Windows 服务",
        4 => "资源管理器",
        5 => "控制台程序",
        1000 => "系统关键进程",
        _ => "其他进程",
    }
}

/// Inspects which processes currently hold file locks on `target_path` using Windows Restart Manager API.
/// Zero kernel drivers required.
pub fn inspect_locks_for_files(files: &[PathBuf]) -> Vec<LockingProcess> {
    if files.is_empty() {
        return Vec::new();
    }
    let mut session: u32 = 0;
    let mut session_key = vec![0u16; (CCH_RM_SESSION_KEY + 1) as usize];
    let start_res = unsafe { RmStartSession(&mut session, 0, PWSTR(session_key.as_mut_ptr())) };
    if start_res != ERROR_SUCCESS {
        return Vec::new();
    }

    let wide_paths: Vec<Vec<u16>> = files
        .iter()
        .take(120)
        .map(|p| {
            p.to_string_lossy()
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect()
        })
        .collect();
    let ptrs: Vec<PCWSTR> = wide_paths.iter().map(|w| PCWSTR(w.as_ptr())).collect();

    let reg_res = unsafe { RmRegisterResources(session, Some(&ptrs), None, None) };
    let mut results = Vec::new();

    if reg_res == ERROR_SUCCESS {
        let mut needed: u32 = 0;
        let mut count: u32 = 0;
        let mut reboot_reasons: u32 = 0;

        let first = unsafe {
            RmGetList(
                session,
                &mut needed,
                &mut count,
                None,
                &mut reboot_reasons,
            )
        };

        if first == ERROR_MORE_DATA && needed > 0 {
            let mut infos = vec![RM_PROCESS_INFO::default(); needed as usize];
            count = needed;
            let second = unsafe {
                RmGetList(
                    session,
                    &mut needed,
                    &mut count,
                    Some(infos.as_mut_ptr()),
                    &mut reboot_reasons,
                )
            };
            if second == ERROR_SUCCESS {
                let mut seen_pids = HashSet::new();
                for info in infos.into_iter().take(count as usize) {
                    let pid = info.Process.dwProcessId;
                    if !seen_pids.insert(pid) {
                        continue;
                    }
                    let app_name_len = info
                        .strAppName
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(info.strAppName.len());
                    let app_name = String::from_utf16_lossy(&info.strAppName[..app_name_len]);
                    let exe_path = query_process_exe(pid);
                    let proc_name = Path::new(&exe_path)
                        .file_name()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_else(|| app_name.clone());

                    let lower = proc_name.to_ascii_lowercase();
                    let app_type_raw = info.ApplicationType.0;
                    let is_critical = app_type_raw == 1000
                        || app_type_raw == 3
                        || CRITICAL_PROCESSES.contains(&lower.as_str())
                        || pid <= 4;

                    results.push(LockingProcess {
                        pid,
                        name: proc_name,
                        app_name,
                        exe_path,
                        app_type: rm_app_type_label(app_type_raw).to_string(),
                        is_critical_system: is_critical,
                        can_terminate_safely: !is_critical,
                    });
                }
            }
        }
    }

    unsafe {
        let _ = RmEndSession(session);
    }
    results
}

pub fn inspect_target_locks(target_path: &str) -> LockInspectResult {
    let p = PathBuf::from(target_path);
    let exists = p.exists();
    let is_dir = p.is_dir();
    let protect_reason = check_protected_path(&p, false);
    let is_protected = protect_reason.is_some();

    let mut files = Vec::new();
    if exists {
        if is_dir {
            for entry in WalkDir::new(&p)
                .follow_links(false)
                .max_depth(4)
                .into_iter()
                .flatten()
            {
                if entry.file_type().is_file() {
                    files.push(entry.into_path());
                    if files.len() >= 100 {
                        break;
                    }
                }
            }
        } else {
            files.push(p);
        }
    }

    let processes = inspect_locks_for_files(&files);
    LockInspectResult {
        target_path: target_path.to_string(),
        exists,
        is_dir,
        is_protected,
        protect_reason,
        processes,
    }
}

pub fn terminate_non_critical_process(pid: u32) -> Result<String, String> {
    if pid <= 4 {
        return Err("禁止结束系统内核进程".to_string());
    }
    let exe_path = query_process_exe(pid);
    let proc_name = Path::new(&exe_path)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| format!("PID {}", pid));
    if CRITICAL_PROCESSES.contains(&proc_name.to_ascii_lowercase().as_str()) {
        return Err(format!("安全拦截：禁止结束系统关键进程 {}", proc_name));
    }

    unsafe {
        let handle = OpenProcess(PROCESS_TERMINATE, false, pid)
            .map_err(|e| format!("无法打开进程 (可能需要管理员权限): {}", e))?;
        let res = TerminateProcess(handle, 1);
        let _ = CloseHandle(handle);
        res.map_err(|e| format!("结束进程失败: {}", e))?;
    }

    append_audit(
        "unlocker",
        "terminate_process",
        &format!("已安全结束占用进程 {} (PID {})", proc_name, pid),
        0,
        true,
    );
    Ok(format!("已结束进程 {} (PID {})", proc_name, pid))
}

pub fn delete_unlocked_target(target_path: &str, use_recycle_bin: bool) -> Result<String, String> {
    let p = PathBuf::from(target_path);
    safe_delete_path(&p, use_recycle_bin)?;
    let mode = if use_recycle_bin {
        "移入回收站"
    } else {
        "直接删除"
    };
    append_audit(
        "unlocker",
        "delete_target",
        &format!("已{}目标: {}", mode, target_path),
        0,
        true,
    );
    Ok(format!("已成功{}：{}", mode, target_path))
}

/// Schedules a locked file or empty directory for safe deletion on next Windows reboot
/// via the official Win32 MoveFileExW(MOVEFILE_DELAY_UNTIL_REBOOT) mechanism.
pub fn schedule_delete_on_reboot(target_path: &str) -> Result<String, String> {
    let p = PathBuf::from(target_path);
    if let Some(reason) = check_protected_path(&p, false) {
        return Err(format!("安全拦截：{}", reason));
    }
    if !p.exists() {
        return Err("目标路径不存在".to_string());
    }

    let mut targets = Vec::new();
    if p.is_dir() {
        // Post-order: files first, deepest dirs next, root dir last
        let mut all: Vec<PathBuf> = WalkDir::new(&p)
            .follow_links(false)
            .contents_first(true)
            .into_iter()
            .flatten()
            .map(|e| e.into_path())
            .collect();
        if all.len() > 2000 {
            return Err("目录内文件超过 2000 个，不建议使用重启删除队列，请先关闭占用程序后再删除".to_string());
        }
        targets.append(&mut all);
    } else {
        targets.push(p);
    }

    for item in &targets {
        let wide: Vec<u16> = item
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        unsafe {
            MoveFileExW(
                PCWSTR(wide.as_ptr()),
                PCWSTR::null(),
                MOVEFILE_DELAY_UNTIL_REBOOT,
            )
            .map_err(|e| format!("登记重启删除失败（需管理员权限）: {}", e))?;
        }
    }

    append_audit(
        "unlocker",
        "schedule_reboot_delete",
        &format!(
            "已将 {}（共 {} 项）登记至系统下次重启自动删除队列",
            target_path,
            targets.len()
        ),
        0,
        true,
    );
    Ok(format!(
        "已登记 {} 项到 Windows 重启删除队列，下次重启电脑时系统将自动安全移除。",
        targets.len()
    ))
}
