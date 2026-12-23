use crate::models::{InstalledApp, LeftoverItem, OrphanAppLeftover, OrphanLeftoverReport};
use crate::safety::{
    app_data_dir, append_audit, check_protected_path, is_reparse_point, safe_delete_path,
};
use crate::scatter::collect_active_shortcut_tokens;
use chrono::{DateTime, Local};
use rayon::prelude::*;
use std::collections::HashSet;
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Instant, SystemTime};
use walkdir::WalkDir;
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
use winreg::RegKey;

const CREATE_NO_WINDOW: u32 = 0x08000000;

fn read_uninstall_hive(root: winreg::HKEY, subkey: &str, source_label: &str) -> Vec<InstalledApp> {
    let mut apps = Vec::new();
    let Ok(parent) = RegKey::predef(root).open_subkey_with_flags(subkey, KEY_READ) else {
        return apps;
    };

    for name_res in parent.enum_keys() {
        let Ok(key_name) = name_res else {
            continue;
        };
        let Ok(sk) = parent.open_subkey_with_flags(&key_name, KEY_READ) else {
            continue;
        };
        let display_name: String = sk.get_value("DisplayName").unwrap_or_default();
        if display_name.trim().is_empty() {
            continue;
        }
        let sys_comp: u32 = sk.get_value("SystemComponent").unwrap_or(0);
        if sys_comp == 1 {
            continue;
        }
        let release_type: String = sk.get_value("ReleaseType").unwrap_or_default();
        if release_type.eq_ignore_ascii_case("Security Update")
            || release_type.eq_ignore_ascii_case("Update")
            || release_type.eq_ignore_ascii_case("Hotfix")
        {
            continue;
        }

        let uninstall_string: String = sk.get_value("UninstallString").unwrap_or_default();
        let quiet_uninstall_string: String =
            sk.get_value("QuietUninstallString").unwrap_or_default();
        if uninstall_string.trim().is_empty() && quiet_uninstall_string.trim().is_empty() {
            continue;
        }

        let publisher: String = sk.get_value("Publisher").unwrap_or_default();
        let version: String = sk.get_value("DisplayVersion").unwrap_or_default();
        let install_date: String = sk.get_value("InstallDate").unwrap_or_default();
        let install_location: String = sk.get_value("InstallLocation").unwrap_or_default();
        let est_kb: u32 = sk.get_value("EstimatedSize").unwrap_or(0);

        let hive_prefix = if root == HKEY_LOCAL_MACHINE {
            "HKLM"
        } else {
            "HKCU"
        };
        let full_reg = format!("{}\\{}\\{}", hive_prefix, subkey, key_name);
        let clean_loc = install_location.trim().trim_matches('"').to_string();
        let is_broken = detect_broken_uninstall_entry(&clean_loc, &uninstall_string);

        apps.push(InstalledApp {
            id: format!("{}::{}", source_label, key_name),
            name: display_name.trim().to_string(),
            publisher: publisher.trim().to_string(),
            version: version.trim().to_string(),
            install_date: format_install_date(&install_date),
            install_location: clean_loc,
            uninstall_string,
            quiet_uninstall_string,
            estimated_size_bytes: (est_kb as u64) * 1024,
            source: source_label.to_string(),
            registry_key: full_reg,
            is_broken,
            package_full_name: None,
        });
    }
    apps
}

fn detect_broken_uninstall_entry(install_loc: &str, uninstall_str: &str) -> bool {
    let loc_missing = !install_loc.is_empty() && !Path::new(install_loc).exists();
    let u_low = uninstall_str.trim().to_ascii_lowercase();
    if u_low.contains("msiexec") || u_low.is_empty() {
        return loc_missing;
    }
    // Extract quoted or unquoted exe path before arguments
    let exe_candidate = if let Some(stripped) = uninstall_str.trim().strip_prefix('"') {
        stripped.split('"').next().unwrap_or("")
    } else if let Some(idx) = u_low.find(".exe") {
        &uninstall_str.trim()[..idx + 4]
    } else {
        ""
    };
    if !exe_candidate.is_empty() && exe_candidate.contains('\\') {
        let exe_missing = !Path::new(exe_candidate).exists();
        return exe_missing && (install_loc.is_empty() || loc_missing);
    }
    false
}

/// Lists user-installed, removable Microsoft Store (UWP) apps safely (never system/framework apps).
fn list_store_apps() -> Vec<InstalledApp> {
    let ps_cmd = "Get-AppxPackage | Where-Object { -not $_.IsFramework -and -not $_.NonRemovable -and $_.SignatureKind -eq 'Store' -and $_.InstallLocation } | Select-Object Name, Publisher, Version, InstallLocation, PackageFullName | ConvertTo-Json -Compress";
    let Ok(out) = Command::new("powershell.exe")
        .args(["-NoProfile", "-Command", ps_cmd])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return Vec::new();
    };
    let arr: Vec<serde_json::Value> = match val {
        serde_json::Value::Array(a) => a,
        obj @ serde_json::Value::Object(_) => vec![obj],
        _ => Vec::new(),
    };
    let mut apps = Vec::new();
    for item in arr {
        let raw_name = item
            .get("Name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let pkg_full = item
            .get("PackageFullName")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if raw_name.is_empty() || pkg_full.is_empty() {
            continue;
        }
        // Extra safety: never expose core Windows/Microsoft Store system packages
        let low = raw_name.to_ascii_lowercase();
        if low.starts_with("microsoft.windows")
            || low.starts_with("microsoft.desktopappinstaller")
            || low.starts_with("microsoft.store")
            || low.starts_with("microsoft.vclibs")
            || low.starts_with("microsoft.ui.")
            || low.starts_with("microsoft.net.")
            || low.starts_with("microsoft.sec")
        {
            continue;
        }
        let version = item
            .get("Version")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let loc = item
            .get("InstallLocation")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let display_name = raw_name
            .split('.')
            .last()
            .unwrap_or(&raw_name)
            .to_string();

        apps.push(InstalledApp {
            id: format!("Store::{}", pkg_full),
            name: format!("{} (Store)", display_name),
            publisher: "Microsoft Store".to_string(),
            version,
            install_date: String::new(),
            install_location: loc,
            uninstall_string: format!("Remove-AppxPackage {}", pkg_full),
            quiet_uninstall_string: String::new(),
            estimated_size_bytes: 0,
            source: "Store (UWP)".to_string(),
            registry_key: String::new(),
            is_broken: false,
            package_full_name: Some(pkg_full),
        });
    }
    apps
}

fn backup_registry_key(full_reg_path: &str) -> Option<String> {
    let backup_dir = app_data_dir().join("reg_backups");
    let _ = fs::create_dir_all(&backup_dir);
    let safe_slug: String = full_reg_path
        .chars()
        .rev()
        .take(36)
        .collect::<String>()
        .chars()
        .rev()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    let ts = Local::now().format("%Y%m%d_%H%M%S");
    let out_file = backup_dir.join(format!("{}_{}.reg", ts, safe_slug));
    let out = Command::new("reg.exe")
        .args(["export", full_reg_path, &out_file.to_string_lossy(), "/y"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if out.status.success() {
        Some(out_file.to_string_lossy().to_string())
    } else {
        None
    }
}

pub fn uninstall_store_app(package_full_name: &str, app_name: &str) -> Result<String, String> {
    let trimmed = package_full_name.trim();
    if trimmed.is_empty()
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '~'))
    {
        return Err("非法的 Store 应用包名，已安全拦截".to_string());
    }
    let cmd = format!("Remove-AppxPackage -Package '{}'", trimmed);
    let out = Command::new("powershell.exe")
        .args(["-NoProfile", "-Command", &cmd])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("调用 Remove-AppxPackage 失败: {}", e))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("卸载 Store 应用失败: {}", stderr.trim()));
    }
    append_audit(
        "uninstaller",
        "uninstall_store",
        &format!("已通过官方 Remove-AppxPackage 卸载应用: {}", app_name),
        0,
        true,
    );
    Ok(format!("已安全卸载 Microsoft Store 应用「{}」", app_name))
}

pub fn remove_broken_uninstall_entry(registry_key: &str, app_name: &str) -> Result<String, String> {
    if !registry_key.contains(r"\Microsoft\Windows\CurrentVersion\Uninstall\") {
        return Err("安全拦截：仅允许清理标准 Uninstall 下的僵尸登记项".to_string());
    }
    let backup = backup_registry_key(registry_key);
    let res = if let Some(sub) = registry_key.strip_prefix("HKCU\\") {
        RegKey::predef(HKEY_CURRENT_USER).delete_subkey_all(sub)
    } else if let Some(sub) = registry_key.strip_prefix("HKLM\\") {
        RegKey::predef(HKEY_LOCAL_MACHINE).delete_subkey_all(sub)
    } else {
        return Err("不支持的注册表根键".to_string());
    };
    res.map_err(|e| format!("清理僵尸卸载项失败（HKLM 项需要管理员权限）: {}", e))?;
    let bak_note = backup
        .map(|b| format!("（已自动导出 .reg 备份至 {}）", b))
        .unwrap_or_default();
    let msg = format!("已清理僵尸卸载项「{}」{}", app_name, bak_note);
    append_audit("uninstaller", "remove_broken_entry", &msg, 0, true);
    Ok(msg)
}

fn format_install_date(raw: &str) -> String {
    let s = raw.trim();
    if s.len() == 8 && s.chars().all(|c| c.is_ascii_digit()) {
        format!("{}-{}-{}", &s[0..4], &s[4..6], &s[6..8])
    } else {
        s.to_string()
    }
}

pub fn list_installed_apps() -> Vec<InstalledApp> {
    let mut apps = Vec::new();
    apps.extend(read_uninstall_hive(
        HKEY_LOCAL_MACHINE,
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
        "Win32",
    ));
    apps.extend(read_uninstall_hive(
        HKEY_LOCAL_MACHINE,
        r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
        "Win32 (x86)",
    ));
    apps.extend(read_uninstall_hive(
        HKEY_CURRENT_USER,
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
        "用户安装",
    ));
    apps.extend(list_store_apps());

    // Deduplicate by lowercase name + version
    let mut seen = HashSet::new();
    apps.retain(|a| {
        let key = format!(
            "{}|{}",
            a.name.to_ascii_lowercase(),
            a.version.to_ascii_lowercase()
        );
        seen.insert(key)
    });
    apps.sort_by(|a, b| {
        b.estimated_size_bytes
            .cmp(&a.estimated_size_bytes)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });
    apps
}

pub fn launch_native_uninstaller(uninstall_string: &str, app_name: &str) -> Result<String, String> {
    let cmd = uninstall_string.trim();
    if cmd.is_empty() {
        return Err("该软件未提供标准卸载命令".to_string());
    }
    // Launch via cmd /C start so both msiexec and quoted exe uninstallers open natively
    Command::new("cmd.exe")
        .args(["/C", "start", "", "/WAIT"])
        .raw_arg(cmd)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("启动卸载程序失败: {}", e))?;

    append_audit(
        "uninstaller",
        "launch_uninstaller",
        &format!("已调用官方卸载程序: {}", app_name),
        0,
        true,
    );
    Ok(format!(
        "已启动「{}」的官方卸载程序。卸载完成后可点击“扫描残留”安全清理剩余目录。",
        app_name
    ))
}

fn dir_size(p: &Path) -> u64 {
    if p.is_file() {
        return fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    }
    let mut sum = 0u64;
    for e in WalkDir::new(p)
        .follow_links(false)
        .max_depth(6)
        .into_iter()
        .filter_entry(|ent| ent.path() == p || !is_reparse_point(ent.path()))
        .flatten()
    {
        if e.file_type().is_file() {
            sum = sum.saturating_add(e.metadata().map(|m| m.len()).unwrap_or(0));
        }
    }
    sum
}

const GENERIC_SKIP_TOKENS: &[&str] = &[
    "microsoft",
    "windows",
    "common",
    "system",
    "temp",
    "cache",
    "appdata",
    "program",
    "software",
    "google",
    "adobe",
    "intel",
    "nvidia",
    "amd",
    "packages",
    "tencent",
    "apple",
    "drivers",
];

/// Scans high-confidence leftover directories & HKCU registry keys for a given app.
pub fn scan_app_leftovers(
    app_name: &str,
    publisher: &str,
    install_location: &str,
) -> Vec<LeftoverItem> {
    let mut items = Vec::new();
    let mut seen = HashSet::new();

    // 1. Original install location if still present and safe
    if !install_location.trim().is_empty() {
        let loc = PathBuf::from(install_location.trim());
        if loc.exists()
            && loc.is_dir()
            && check_protected_path(&loc, true).is_none()
            && !is_reparse_point(&loc)
        {
            let lower = loc.to_string_lossy().to_ascii_lowercase();
            // Avoid matching bare Program Files or Drive roots
            let depth = lower.matches('\\').count();
            if depth >= 2 && seen.insert(lower) {
                items.push(LeftoverItem {
                    kind: "directory".to_string(),
                    path: loc.to_string_lossy().to_string(),
                    size_bytes: dir_size(&loc),
                    confidence: "high".to_string(),
                    reason: "软件原安装目录残留".to_string(),
                });
            }
        }
    }

    // Build safe matching tokens (exact normalized app name, first clean word >= 4 chars)
    let clean_name = app_name
        .split('(')
        .next()
        .unwrap_or(app_name)
        .trim()
        .to_ascii_lowercase();
    let mut tokens: Vec<String> = Vec::new();
    if clean_name.len() >= 4 && !GENERIC_SKIP_TOKENS.contains(&clean_name.as_str()) {
        tokens.push(clean_name.clone());
    }
    // Strip version numbers from end, e.g. "FooBar 2.4.1" -> "foobar"
    let base_name: String = clean_name
        .split_whitespace()
        .take_while(|w| !w.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false))
        .collect::<Vec<_>>()
        .join(" ");
    if base_name.len() >= 4
        && base_name != clean_name
        && !GENERIC_SKIP_TOKENS.contains(&base_name.as_str())
    {
        tokens.push(base_name);
    }

    let search_roots = [
        std::env::var("LOCALAPPDATA").ok(),
        std::env::var("APPDATA").ok(),
        std::env::var("ProgramData").ok(),
    ];

    for root_opt in search_roots.into_iter().flatten() {
        let root_path = PathBuf::from(&root_opt);
        let Ok(rd) = fs::read_dir(&root_path) else {
            continue;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            if !p.is_dir() || is_reparse_point(&p) || check_protected_path(&p, false).is_some() {
                continue;
            }
            let dir_name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if GENERIC_SKIP_TOKENS.contains(&dir_name.as_str()) {
                continue;
            }
            let matched = tokens
                .iter()
                .any(|t| dir_name == *t || dir_name.replace([' ', '-', '_'], "") == t.replace([' ', '-', '_'], ""));
            if matched {
                let key = p.to_string_lossy().to_ascii_lowercase();
                if seen.insert(key) {
                    items.push(LeftoverItem {
                        kind: "directory".to_string(),
                        path: p.to_string_lossy().to_string(),
                        size_bytes: dir_size(&p),
                        confidence: "high".to_string(),
                        reason: format!("匹配应用数据目录 ({})", root_path.file_name().unwrap_or_default().to_string_lossy()),
                    });
                }
            }
        }
    }

    // Check HKCU\Software exact match (read-only suggestion)
    if let Ok(sw) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags("Software", KEY_READ) {
        for sub_res in sw.enum_keys() {
            let Ok(sub) = sub_res else { continue };
            let sub_l = sub.to_ascii_lowercase();
            if GENERIC_SKIP_TOKENS.contains(&sub_l.as_str()) {
                continue;
            }
            let matched = tokens.iter().any(|t| sub_l == *t)
                || (!publisher.is_empty()
                    && publisher.len() >= 5
                    && !GENERIC_SKIP_TOKENS.contains(&publisher.to_ascii_lowercase().as_str())
                    && sub_l == publisher.to_ascii_lowercase());
            if matched {
                let reg_path = format!("HKCU\\Software\\{}", sub);
                if seen.insert(reg_path.to_ascii_lowercase()) {
                    items.push(LeftoverItem {
                        kind: "registry".to_string(),
                        path: reg_path,
                        size_bytes: 0,
                        confidence: "medium".to_string(),
                        reason: "当前用户配置注册表键".to_string(),
                    });
                }
            }
        }
    }

    items
}

pub fn clean_confirmed_leftovers(
    items: Vec<LeftoverItem>,
    use_recycle_bin: bool,
) -> Result<String, String> {
    let mut removed = 0usize;
    let mut bytes = 0u64;
    let mut errs = Vec::new();

    for item in items {
        if item.kind == "registry" {
            if let Some(sub) = item.path.strip_prefix("HKCU\\") {
                // Always export .reg backup before deleting user registry leftovers
                let _ = backup_registry_key(&item.path);
                match RegKey::predef(HKEY_CURRENT_USER).delete_subkey_all(sub) {
                    Ok(()) => removed += 1,
                    Err(e) => errs.push(format!("{}: {}", item.path, e)),
                }
            }
        } else {
            let p = PathBuf::from(&item.path);
            match safe_delete_path(&p, use_recycle_bin) {
                Ok(()) => {
                    removed += 1;
                    bytes = bytes.saturating_add(item.size_bytes);
                }
                Err(e) => errs.push(format!("{}: {}", item.path, e)),
            }
        }
    }

    append_audit(
        "uninstaller",
        "clean_leftovers",
        &format!("清理用户确认的软件残留 {} 项，失败 {} 项", removed, errs.len()),
        bytes,
        errs.is_empty(),
    );

    if errs.is_empty() {
        Ok(format!("已安全清理 {} 项残留数据", removed))
    } else {
        Ok(format!(
            "已清理 {} 项，另有 {} 项因占用或权限跳过：{}",
            removed,
            errs.len(),
            errs.into_iter().take(3).collect::<Vec<_>>().join("；")
        ))
    }
}

// ---------------- Historical / Orphan App Leftover Scanner ----------------

const ORPHAN_SYSTEM_WHITELIST: &[&str] = &[
    "microsoft",
    "windows",
    "windowsapps",
    "windowsdefender",
    "windowsnt",
    "windowspowershell",
    "powershell",
    "windowsmail",
    "windowsmediaplayer",
    "internetexplorer",
    "commonfiles",
    "modifiablewindowsapps",
    "msbuild",
    "referenceassemblies",
    "uninstallinformation",
    "packagecache",
    "packages",
    "programs",
    "temp",
    "tmp",
    "crashdumps",
    "d3dscache",
    "elevateddiagnostics",
    "connecteddevicesplatform",
    "comms",
    "publishers",
    "peerdistrepub",
    "virtualstore",
    "squirreltemp",
    "startmenu",
    "drivers",
    "fonts",
    "system",
    "system32",
    "syswow64",
    "serviceprofiles",
    "usoshared",
    "ssh",
    "nvidia",
    "nvidiacorporation",
    "amd",
    "intel",
    "realtek",
    "asus",
    "armourycrate",
    "rog",
    "google",
    "mozilla",
    "apple",
    "adobe",
    "tencent",
    "valve",
    "steam",
    "wegame",
    "riotgames",
    "riotclient",
    "valorant",
    "blackmagicdesign",
    "jetbrains",
    "python",
    "pip",
    "uv",
    "conda",
    "node",
    "nodejs",
    "npm",
    "npmcache",
    "pnpm",
    "yarn",
    "cargo",
    "rust",
    "rustup",
    "git",
    "github",
    "docker",
    "go",
    "gobuild",
    "nuget",
    "gradle",
    "maven",
    "java",
    "oracle",
    "dotnet",
    "opengl",
    "vulkan",
    "khronos",
    "directx",
    "cef",
    "electron",
    "playwright",
    "msplaywright",
    "openai",
    "anthropic",
    "claude",
    "codex",
    "gemini",
    "cursor",
    "code",
    "vscode",
    "t3",
    "t3code",
    "diskpure",
    "kingsoft",
    "wps",
    "wpsoffice",
    "baidu",
    "quark",
    "netease",
    "kook",
    "jianyingpro",
    "larkshell",
    "dingtalk",
    "bytedance",
    "razer",
    "logitech",
    "corsair",
    "steelseries",
    "obsstudio",
    "ffmpeg",
    "7zip",
    "winrar",
    "bandizip",
    "everything",
    "todesk",
    "uuremote",
    "leidian",
    "ldplayer",
    "lxss",
    "onedrive",
    "clash",
    "mihomo",
    "v2ray",
    "singbox",
    "identities",
    "cache",
    "caches",
    "logs",
    "config",
    "local",
    "roaming",
    "iconcache",
    "gtk",
    "qtproject",
    "mesa",
    "webkit",
    "webview",
];

fn compact_token(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric() || !c.is_ascii())
        .collect::<String>()
        .to_ascii_lowercase()
}

fn build_active_app_tokens() -> HashSet<String> {
    let mut tokens = HashSet::new();

    for w in ORPHAN_SYSTEM_WHITELIST {
        tokens.insert((*w).to_string());
    }

    // 1. All currently installed Win32 / WOW64 / User apps
    for app in list_installed_apps() {
        let cname = compact_token(&app.name);
        if cname.len() >= 3 {
            tokens.insert(cname);
        }
        // Individual meaningful words of app name & publisher
        for part in app.name.split(|c: char| !c.is_alphanumeric() && c.is_ascii()) {
            let p = compact_token(part);
            if p.len() >= 4 {
                tokens.insert(p);
            }
        }
        let cpub = compact_token(&app.publisher);
        if cpub.len() >= 3 {
            tokens.insert(cpub);
        }
        for part in app.publisher.split(|c: char| !c.is_alphanumeric() && c.is_ascii()) {
            let p = compact_token(part);
            if p.len() >= 4 {
                tokens.insert(p);
            }
        }
        if !app.install_location.is_empty() {
            for comp in Path::new(&app.install_location).components() {
                let c = compact_token(&comp.as_os_str().to_string_lossy());
                if c.len() >= 3 {
                    tokens.insert(c);
                }
            }
        }
    }

    // 2. Registered App Paths in HKLM & HKCU
    for hive in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        if let Ok(ap) = RegKey::predef(hive).open_subkey_with_flags(
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths",
            KEY_READ,
        ) {
            for k in ap.enum_keys().flatten() {
                let stem = Path::new(&k)
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or(k.clone());
                let c = compact_token(&stem);
                if c.len() >= 3 {
                    tokens.insert(c);
                }
                if let Ok(sk) = ap.open_subkey_with_flags(&k, KEY_READ) {
                    if let Ok(val) = sk.get_value::<String, _>("") {
                        for comp in Path::new(val.trim_matches('"')).components() {
                            let cc = compact_token(&comp.as_os_str().to_string_lossy());
                            if cc.len() >= 3 {
                                tokens.insert(cc);
                            }
                        }
                    }
                }
            }
        }
    }

    // 3. Active Desktop & Start Menu shortcut targets (protects portable apps!)
    for sc_tok in collect_active_shortcut_tokens() {
        tokens.insert(sc_tok);
    }

    tokens
}

fn dir_metrics_and_activity(dir: &Path) -> (u64, u64, Option<SystemTime>, bool) {
    let mut total_bytes = 0u64;
    let mut file_count = 0u64;
    let mut latest_mod = fs::metadata(dir).ok().and_then(|m| m.modified().ok());
    let mut has_exe = false;

    for e in WalkDir::new(dir)
        .follow_links(false)
        .max_depth(6)
        .into_iter()
        .filter_entry(|ent| ent.path() == dir || !is_reparse_point(ent.path()))
        .flatten()
    {
        if e.file_type().is_file() {
            if let Ok(m) = e.metadata() {
                total_bytes = total_bytes.saturating_add(m.len());
                file_count += 1;
                if let Ok(mt) = m.modified() {
                    if latest_mod.map(|cur| mt > cur).unwrap_or(true) {
                        latest_mod = Some(mt);
                    }
                }
            }
            if !has_exe {
                if let Some(ext) = e.path().extension().and_then(|s| s.to_str()) {
                    if ext.eq_ignore_ascii_case("exe") {
                        let fname = e
                            .file_name()
                            .to_string_lossy()
                            .to_ascii_lowercase();
                        // Ignore leftover uninstallers
                        if !fname.starts_with("unins") && !fname.contains("uninstall") {
                            has_exe = true;
                        }
                    }
                }
            }
        }
    }
    (total_bytes, file_count, latest_mod, has_exe)
}

/// Scans LocalAppData, AppData, ProgramData, Program Files, and Program Files (x86)
/// for historical leftover folders from previously uninstalled apps, inspired by BCUninstaller & Reclaim Cleaner.
pub fn scan_orphan_app_leftovers() -> OrphanLeftoverReport {
    let start = Instant::now();
    let active_tokens = build_active_app_tokens();
    let now = Local::now();

    let mut scan_roots: Vec<(PathBuf, &'static str, bool)> = Vec::new();
    if let Ok(v) = std::env::var("LOCALAPPDATA") {
        scan_roots.push((PathBuf::from(v), "AppData\\Local", false));
    }
    if let Ok(v) = std::env::var("APPDATA") {
        scan_roots.push((PathBuf::from(v), "AppData\\Roaming", false));
    }
    if let Ok(v) = std::env::var("ProgramData") {
        scan_roots.push((PathBuf::from(v), "ProgramData", false));
    }
    if let Ok(v) = std::env::var("ProgramFiles") {
        scan_roots.push((PathBuf::from(v), "Program Files", true));
    }
    if let Ok(v) = std::env::var("ProgramFiles(x86)") {
        scan_roots.push((PathBuf::from(v), "Program Files (x86)", true));
    }

    let mut candidates: Vec<(PathBuf, String, &'static str, bool)> = Vec::new();
    for (root, label, is_prog_files) in scan_roots {
        let Ok(rd) = fs::read_dir(&root) else {
            continue;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            if !p.is_dir() || is_reparse_point(&p) || check_protected_path(&p, false).is_some() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            // Skip hidden/dot/GUID system folders
            if name.starts_with('.') || name.starts_with('{') || name.starts_with('$') {
                continue;
            }
            let comp = compact_token(&name);
            if comp.len() < 3 {
                continue;
            }
            // Check exact or substring match against active apps / whitelist
            let is_active = active_tokens.contains(&comp)
                || active_tokens
                    .iter()
                    .any(|t| t.len() >= 5 && (comp.contains(t) || t.contains(&comp)));
            if is_active {
                continue;
            }
            candidates.push((p, name, label, is_prog_files));
        }
    }

    let mut items: Vec<OrphanAppLeftover> = candidates
        .into_par_iter()
        .filter_map(|(path, name, loc_label, is_prog_files)| {
            let (size_bytes, file_count, latest_mod, has_exe) = dir_metrics_and_activity(&path);

            let (last_modified, inactive_days) = match latest_mod {
                Some(st) => {
                    let dt: DateTime<Local> = st.into();
                    let days = (now - dt).num_days().max(0);
                    (dt.format("%Y-%m-%d").to_string(), days)
                }
                None => ("-".to_string(), 0),
            };

            // Skip recently active folders (< 14 days) to avoid touching currently used portable tools
            if inactive_days < 14 && (file_count > 0 || size_bytes > 0) {
                return None;
            }
            // Skip trivial tiny AppData folders (< 256 KB) unless completely empty leftover shell
            if !is_prog_files && size_bytes > 0 && size_bytes < 256 * 1024 {
                return None;
            }

            let (confidence, reason) = if is_prog_files && !has_exe {
                (
                    "high".to_string(),
                    "位于 Program Files 但已无主程序 (.exe)，且未在已安装列表中，大概率为卸载残留目录"
                        .to_string(),
                )
            } else if is_prog_files && has_exe {
                (
                    "medium".to_string(),
                    format!(
                        "未在系统已安装清单中登记，但目录内仍含 .exe（{} 天未变动），请确认是否为绿色便携软件",
                        inactive_days
                    ),
                )
            } else if file_count == 0 {
                (
                    "high".to_string(),
                    "历史应用遗留的空目录，未关联任何当前已安装软件".to_string(),
                )
            } else if inactive_days >= 90 {
                (
                    "high".to_string(),
                    format!(
                        "未匹配当前任何已安装软件或快捷方式，且已超过 {} 天无活动，高度疑似历史卸载残留",
                        inactive_days
                    ),
                )
            } else {
                (
                    "medium".to_string(),
                    format!(
                        "未在已安装列表中找到对应软件（{} 天未变动），建议核对名称后按需清理",
                        inactive_days
                    ),
                )
            };

            Some(OrphanAppLeftover {
                name,
                path: path.to_string_lossy().to_string(),
                location_label: loc_label.to_string(),
                size_bytes,
                file_count,
                last_modified,
                inactive_days,
                has_executables: has_exe,
                confidence,
                reason,
            })
        })
        .collect();

    items.sort_by(|a, b| {
        let rank = |c: &str| if c == "high" { 0 } else { 1 };
        rank(&a.confidence)
            .cmp(&rank(&b.confidence))
            .then_with(|| b.size_bytes.cmp(&a.size_bytes))
    });

    let total_bytes: u64 = items.iter().map(|i| i.size_bytes).sum();
    let high_confidence_bytes: u64 = items
        .iter()
        .filter(|i| i.confidence == "high")
        .map(|i| i.size_bytes)
        .sum();

    OrphanLeftoverReport {
        items,
        total_bytes,
        high_confidence_bytes,
        duration_ms: start.elapsed().as_millis() as u64,
    }
}

pub fn clean_orphan_app_leftovers(
    paths: Vec<String>,
    use_recycle_bin: bool,
) -> Result<String, String> {
    if paths.is_empty() {
        return Err("请先勾选要清理的历史应用残留目录".to_string());
    }
    let mut removed = 0usize;
    let mut bytes = 0u64;
    let mut errs = Vec::new();

    for raw in paths {
        let p = PathBuf::from(&raw);
        if !p.exists() {
            continue;
        }
        let sz = dir_size(&p);
        match safe_delete_path(&p, use_recycle_bin) {
            Ok(()) => {
                removed += 1;
                bytes = bytes.saturating_add(sz);
            }
            Err(e) => errs.push(format!("{}: {}", raw, e)),
        }
    }

    let mode = if use_recycle_bin {
        "移入回收站"
    } else {
        "直接删除"
    };
    let msg = if errs.is_empty() {
        format!(
            "已将 {} 个历史应用残留目录{}，释放 {:.1} MB",
            removed,
            mode,
            bytes as f64 / (1024.0 * 1024.0)
        )
    } else {
        format!(
            "已{} {} 项（释放 {:.1} MB），跳过 {} 项：{}",
            mode,
            removed,
            bytes as f64 / (1024.0 * 1024.0),
            errs.len(),
            errs.iter().take(2).cloned().collect::<Vec<_>>().join("；")
        )
    };
    append_audit("cleaner", "orphan_leftovers", &msg, bytes, errs.is_empty());
    Ok(msg)
}
