use crate::models::{
    MovedEntryPair, ScatterAppGroup, ScatterEntry, ScatterOrganizeRecord, ScatterScanReport,
    ScatterShortcutRef, UpdatedShortcutPair,
};
use crate::safety::{
    app_data_dir, append_audit, check_protected_path, is_reparse_point, normalize_lower,
    safe_delete_path,
};
use crate::uninstaller::list_installed_apps;
use crate::unlocker::inspect_target_locks;
use chrono::{DateTime, Local};
use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use walkdir::WalkDir;
use windows::core::{Interface, PCWSTR};
use windows::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW, WIN32_FIND_DATAW,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED, STGM_READ,
};
use windows::Win32::UI::Shell::{IShellLinkW, ShellLink, SLGP_RAWPATH};

const SKIP_ROOT_NAMES: &[&str] = &[
    "$recycle.bin",
    "system volume information",
    "program files",
    "program files (x86)",
    "programdata",
    "windows",
    "users",
    "recovery",
    "boot",
    "efi",
    "perflogs",
    "config.msi",
    "onedrivetemp",
    "documents and settings",
    "steamlibrary",
    "wegameapps",
    "wegame",
    "xboxgames",
    "gamevideos",
    "razercortexgameclips",
    "organizedapps",
    "diskpuremoved",
    "pagefile.sys",
    "swapfile.sys",
    "hiberfil.sys",
    "dumpstack.log",
    "dumpstack.log.tmp",
    "bootmgr",
    "bootnxt",
    ".gamingroot",
];

/// Common framework/runtime/plugin folder names that typically indicate an installer dumped its files into a drive root.
const FRAGMENT_DIR_NAMES: &[&str] = &[
    "qt",
    "qtgraphicaleffects",
    "qtqml",
    "qtquick",
    "qtquick.2",
    "platforms",
    "imageformats",
    "sqldrivers",
    "scenegraph",
    "plugins",
    "skins",
    "locales",
    "resources",
    "audio",
    "electron",
    "fusion",
    "canonluts",
    "control",
    "pgtools",
    "extension",
    "licenses",
    "node_modules",
    "swiftshader",
    "translations",
    "styles",
    "iconengines",
    "mediaservice",
    "printsupport",
    "bearer",
    "tls",
    "platformthemes",
    "qml",
    "qmltooling",
    "position",
    "sensors",
    "webview",
    "lib",
    "bin",
    "share",
    "include",
];

fn scatter_records_file() -> PathBuf {
    app_data_dir().join("scatter_records.json")
}

pub fn load_scatter_records() -> Vec<ScatterOrganizeRecord> {
    fs::read_to_string(scatter_records_file())
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<ScatterOrganizeRecord>>(&s).ok())
        .unwrap_or_default()
}

fn save_scatter_records(records: &[ScatterOrganizeRecord]) {
    if let Ok(json) = serde_json::to_string_pretty(records) {
        let _ = fs::write(scatter_records_file(), json);
    }
}

fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn fmt_time(st: Option<SystemTime>) -> String {
    st.map(|t| {
        let dt: DateTime<Local> = t.into();
        dt.format("%Y-%m-%d %H:%M").to_string()
    })
    .unwrap_or_else(|| "-".to_string())
}

fn unix_secs(st: Option<SystemTime>) -> Option<i64> {
    st.and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
}

fn query_ver_string(buf: &[u8], sub_block: &str) -> Option<String> {
    let wide_sub = to_wide_null(sub_block);
    let mut ptr: *mut c_void = std::ptr::null_mut();
    let mut len: u32 = 0;
    let ok = unsafe {
        VerQueryValueW(
            buf.as_ptr() as *const c_void,
            PCWSTR(wide_sub.as_ptr()),
            &mut ptr,
            &mut len,
        )
        .as_bool()
    };
    if !ok || ptr.is_null() || len == 0 {
        return None;
    }
    let slice = unsafe { std::slice::from_raw_parts(ptr as *const u16, len as usize) };
    let nul_pos = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    let s = String::from_utf16_lossy(&slice[..nul_pos]).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

/// Reads PE FileVersionInfo (ProductName, CompanyName, FileDescription) using Win32 API.
fn read_pe_version_info(path: &Path) -> (String, String, String) {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if ext != "exe" && ext != "dll" {
        return (String::new(), String::new(), String::new());
    }

    let wide = to_wide_null(&path.to_string_lossy());
    let mut handle = 0u32;
    let size = unsafe { GetFileVersionInfoSizeW(PCWSTR(wide.as_ptr()), Some(&mut handle)) };
    if size == 0 {
        return (String::new(), String::new(), String::new());
    }

    let mut buf = vec![0u8; size as usize];
    if unsafe { GetFileVersionInfoW(PCWSTR(wide.as_ptr()), 0, size, buf.as_mut_ptr() as *mut c_void) }
        .is_err()
    {
        return (String::new(), String::new(), String::new());
    }

    let mut lang_cp_candidates: Vec<(u16, u16)> = Vec::new();
    let trans_sub = to_wide_null(r"\VarFileInfo\Translation");
    let mut ptr: *mut c_void = std::ptr::null_mut();
    let mut len: u32 = 0;
    if unsafe {
        VerQueryValueW(
            buf.as_ptr() as *const c_void,
            PCWSTR(trans_sub.as_ptr()),
            &mut ptr,
            &mut len,
        )
        .as_bool()
    } && !ptr.is_null()
        && len >= 4
    {
        let pairs = unsafe { std::slice::from_raw_parts(ptr as *const u16, (len / 2) as usize) };
        for chunk in pairs.chunks_exact(2) {
            lang_cp_candidates.push((chunk[0], chunk[1]));
        }
    }
    // Common fallbacks: en-US Unicode, zh-CN Unicode, neutral Unicode
    lang_cp_candidates.push((0x0409, 0x04B0));
    lang_cp_candidates.push((0x0804, 0x04B0));
    lang_cp_candidates.push((0x0409, 0x04E4));

    let mut product = String::new();
    let mut company = String::new();
    let mut desc = String::new();

    for (lang, cp) in lang_cp_candidates {
        let prefix = format!(r"\StringFileInfo\{:04x}{:04x}", lang, cp);
        if product.is_empty() {
            if let Some(p) = query_ver_string(&buf, &format!(r"{}\ProductName", prefix)) {
                product = p;
            }
        }
        if company.is_empty() {
            if let Some(c) = query_ver_string(&buf, &format!(r"{}\CompanyName", prefix)) {
                company = c;
            }
        }
        if desc.is_empty() {
            if let Some(d) = query_ver_string(&buf, &format!(r"{}\FileDescription", prefix)) {
                desc = d;
            }
        }
        if !product.is_empty() && !company.is_empty() {
            break;
        }
    }

    (product, company, desc)
}

fn is_generic_runtime_dll(file_name_lower: &str, product: &str, company: &str) -> bool {
    if file_name_lower.starts_with("api-ms-win-")
        || file_name_lower.starts_with("ext-ms-win-")
        || file_name_lower.starts_with("vcruntime")
        || file_name_lower.starts_with("msvcp")
        || file_name_lower.starts_with("msvcr")
        || file_name_lower.starts_with("concrt")
        || file_name_lower.starts_with("ucrtbase")
        || file_name_lower.starts_with("vcomp")
        || file_name_lower.starts_with("d3dcompiler")
        || file_name_lower.starts_with("qt5")
        || file_name_lower.starts_with("qt6")
        || file_name_lower.starts_with("icu")
        || file_name_lower.starts_with("libeay")
        || file_name_lower.starts_with("ssleay")
        || file_name_lower.starts_with("libcrypto")
        || file_name_lower.starts_with("libssl")
        || file_name_lower.starts_with("zlib")
        || file_name_lower.starts_with("ffmpeg")
        || file_name_lower.starts_with("avcodec")
        || file_name_lower.starts_with("avformat")
        || file_name_lower.starts_with("avutil")
        || file_name_lower.starts_with("swscale")
        || file_name_lower.starts_with("swresample")
        || file_name_lower.starts_with("libcurl")
        || file_name_lower.starts_with("opengl")
        || file_name_lower.starts_with("vulkan")
        || file_name_lower.starts_with("cuda")
        || file_name_lower.starts_with("cudnn")
        || file_name_lower.starts_with("cublas")
    {
        return true;
    }
    let pl = product.to_ascii_lowercase();
    let cl = company.to_ascii_lowercase();
    if cl.contains("microsoft")
        && (pl.contains("windows") || pl.contains("visual studio") || pl.contains("visual c++"))
        && file_name_lower.ends_with(".dll")
    {
        return true;
    }
    false
}

/// Reads `.lnk` target path and working directory using Win32 COM IShellLinkW.
fn read_shortcut(lnk_path: &Path) -> Option<(String, String)> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let shell_link: IShellLinkW =
            CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let persist: IPersistFile = shell_link.cast().ok()?;
        let wide_lnk = to_wide_null(&lnk_path.to_string_lossy());
        if persist.Load(PCWSTR(wide_lnk.as_ptr()), STGM_READ).is_err() {
            CoUninitialize();
            return None;
        }
        let mut target_buf = [0u16; 1024];
        let mut find_data = WIN32_FIND_DATAW::default();
        let _ = shell_link.GetPath(&mut target_buf, &mut find_data, SLGP_RAWPATH.0 as u32);
        let tlen = target_buf
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(target_buf.len());
        let target = String::from_utf16_lossy(&target_buf[..tlen]);

        let mut work_buf = [0u16; 1024];
        let _ = shell_link.GetWorkingDirectory(&mut work_buf);
        let wlen = work_buf
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(work_buf.len());
        let work_dir = String::from_utf16_lossy(&work_buf[..wlen]);

        CoUninitialize();
        if target.is_empty() {
            None
        } else {
            Some((target, work_dir))
        }
    }
}

fn update_shortcut(lnk_path: &Path, new_target: &str, new_working_dir: &str) -> Result<(), String> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let res = (|| -> Result<(), String> {
            let shell_link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("初始化 ShellLink 失败: {}", e))?;
            let persist: IPersistFile = shell_link
                .cast()
                .map_err(|e| format!("获取 IPersistFile 失败: {}", e))?;
            let wide_lnk = to_wide_null(&lnk_path.to_string_lossy());
            persist
                .Load(PCWSTR(wide_lnk.as_ptr()), STGM_READ)
                .map_err(|e| format!("加载快捷方式失败: {}", e))?;

            let wide_target = to_wide_null(new_target);
            shell_link
                .SetPath(PCWSTR(wide_target.as_ptr()))
                .map_err(|e| format!("设置快捷方式目标失败: {}", e))?;

            let wide_work = to_wide_null(new_working_dir);
            shell_link
                .SetWorkingDirectory(PCWSTR(wide_work.as_ptr()))
                .map_err(|e| format!("设置快捷方式工作目录失败: {}", e))?;

            persist
                .Save(PCWSTR(wide_lnk.as_ptr()), true)
                .map_err(|e| format!("保存快捷方式失败: {}", e))?;
            Ok(())
        })();
        CoUninitialize();
        res
    }
}

fn collect_shortcuts_for_root(root_norm: &str) -> Vec<ScatterShortcutRef> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(up) = std::env::var("USERPROFILE") {
        dirs.push(PathBuf::from(&up).join("Desktop"));
    }
    if let Ok(pub_dir) = std::env::var("PUBLIC") {
        dirs.push(PathBuf::from(&pub_dir).join("Desktop"));
    }
    if let Ok(ad) = std::env::var("APPDATA") {
        dirs.push(
            PathBuf::from(&ad)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
        );
    }
    if let Ok(pd) = std::env::var("ProgramData") {
        dirs.push(
            PathBuf::from(&pd)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
        );
    }

    let mut refs = Vec::new();
    let mut seen = HashSet::new();

    for d in dirs {
        if !d.exists() {
            continue;
        }
        for entry in WalkDir::new(&d).max_depth(3).into_iter().flatten() {
            if !entry.file_type().is_file() {
                continue;
            }
            let p = entry.path();
            let is_lnk = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("lnk"))
                .unwrap_or(false);
            if !is_lnk {
                continue;
            }
            if let Some((target, _)) = read_shortcut(p) {
                let tp = Path::new(&target);
                if let Some(parent) = tp.parent() {
                    if normalize_lower(parent) == root_norm {
                        let lnk_str = p.to_string_lossy().to_string();
                        if seen.insert(lnk_str.to_ascii_lowercase()) {
                            refs.push(ScatterShortcutRef {
                                lnk_path: lnk_str,
                                shortcut_name: p
                                    .file_stem()
                                    .map(|s| s.to_string_lossy().to_string())
                                    .unwrap_or_default(),
                                target_path: target,
                            });
                        }
                    }
                }
            }
        }
    }
    refs
}

/// Collects normalized folder names and executable stems referenced by all Desktop / Start Menu shortcuts,
/// used by the orphan app leftover scanner to avoid flagging active portable apps.
pub fn collect_active_shortcut_tokens() -> HashSet<String> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(up) = std::env::var("USERPROFILE") {
        dirs.push(PathBuf::from(&up).join("Desktop"));
    }
    if let Ok(pub_dir) = std::env::var("PUBLIC") {
        dirs.push(PathBuf::from(&pub_dir).join("Desktop"));
    }
    if let Ok(ad) = std::env::var("APPDATA") {
        dirs.push(
            PathBuf::from(&ad)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
        );
    }
    if let Ok(pd) = std::env::var("ProgramData") {
        dirs.push(
            PathBuf::from(&pd)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
        );
    }

    let mut tokens = HashSet::new();
    for d in dirs {
        if !d.exists() {
            continue;
        }
        for entry in WalkDir::new(&d).max_depth(3).into_iter().flatten() {
            if !entry.file_type().is_file() {
                continue;
            }
            let p = entry.path();
            if !p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("lnk"))
                .unwrap_or(false)
            {
                continue;
            }
            if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                let norm = stem.to_ascii_lowercase().replace([' ', '-', '_'], "");
                if norm.len() >= 3 {
                    tokens.insert(norm);
                }
            }
            if let Some((target, _)) = read_shortcut(p) {
                for comp in Path::new(&target).components() {
                    let s = comp.as_os_str().to_string_lossy().to_ascii_lowercase();
                    let compact = s.replace([' ', '-', '_'], "");
                    if compact.len() >= 3 {
                        tokens.insert(compact);
                    }
                    if let Some(st) = Path::new(&s).file_stem().and_then(|x| x.to_str()) {
                        let st_c = st.replace([' ', '-', '_'], "");
                        if st_c.len() >= 3 {
                            tokens.insert(st_c);
                        }
                    }
                }
            }
        }
    }
    tokens
}

fn dir_size_quick(p: &Path) -> u64 {
    if p.is_file() {
        return fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    }
    let mut sum = 0u64;
    for e in WalkDir::new(p)
        .follow_links(false)
        .max_depth(5)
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

fn sanitize_folder_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "OrganizedApp".to_string()
    } else {
        trimmed.to_string()
    }
}

fn normalize_brand_key(product: &str, company: &str, exe_stem: &str) -> Option<(String, String, String)> {
    let p_low = product.to_ascii_lowercase();
    let c_low = company.to_ascii_lowercase();
    let s_low = exe_stem.to_ascii_lowercase();

    if p_low.contains("davinci")
        || p_low.contains("fusion studio")
        || c_low.contains("blackmagic")
        || s_low == "resolve"
        || s_low.contains("davinci")
        || s_low.contains("bmdpanel")
        || s_low == "fuscript"
        || s_low == "vstscanner"
        || s_low == "ofxloader"
        || s_low.contains("paneldaemon")
    {
        return Some((
            "davinci-resolve".to_string(),
            "DaVinci Resolve".to_string(),
            "Blackmagic Design".to_string(),
        ));
    }
    if p_low == "qq" || p_low == "qqex" || s_low == "qq" || s_low == "qqex" {
        return Some(("tencent-qq".to_string(), "QQ".to_string(), "Tencent".to_string()));
    }
    if !product.trim().is_empty() {
        let key = product
            .trim()
            .to_ascii_lowercase()
            .replace(['®', '™', '©'], "")
            .trim()
            .to_string();
        return Some((key, product.trim().to_string(), company.trim().to_string()));
    }
    if !company.trim().is_empty() && !c_low.contains("microsoft") {
        let key = company.trim().to_ascii_lowercase();
        return Some((key, company.trim().to_string(), company.trim().to_string()));
    }
    None
}

struct RawRootItem {
    path: PathBuf,
    name: String,
    is_dir: bool,
    size_bytes: u64,
    created_secs: Option<i64>,
    created_at: String,
    product: String,
    company: String,
    is_exe: bool,
    is_runtime_dll: bool,
    is_fragment_dir: bool,
}

/// Scans a drive root (e.g. `D:\`, `E:\`, `F:\`) or directory to discover scattered software installations,
/// clusters files & fragment folders belonging to the same software via PE metadata, registry, shortcuts, and timestamps.
pub fn scan_scattered_software(root_path: &str) -> Result<ScatterScanReport, String> {
    let start = Instant::now();
    let root = PathBuf::from(root_path);
    if !root.exists() || !root.is_dir() {
        return Err(format!("路径不存在或不是目录: {}", root_path));
    }

    let root_norm = normalize_lower(&root);
    let rd = fs::read_dir(&root).map_err(|e| format!("无法读取目录: {}", e))?;

    let mut raw_items: Vec<RawRootItem> = Vec::new();
    for entry in rd.flatten() {
        let p = entry.path();
        if is_reparse_point(&p) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let name_l = name.to_ascii_lowercase();
        if SKIP_ROOT_NAMES.contains(&name_l.as_str()) {
            continue;
        }
        if check_protected_path(&p, false).is_some() {
            continue;
        }

        let is_dir = p.is_dir();
        let meta = entry.metadata().ok();
        let created = meta.as_ref().and_then(|m| m.created().ok());
        let created_secs = unix_secs(created);
        let created_at = fmt_time(created);

        let (product, company, _desc) = if is_dir {
            (String::new(), String::new(), String::new())
        } else {
            read_pe_version_info(&p)
        };

        let is_exe = !is_dir && name_l.ends_with(".exe");
        let is_runtime_dll = !is_dir && is_generic_runtime_dll(&name_l, &product, &company);
        let is_fragment_dir = is_dir && FRAGMENT_DIR_NAMES.contains(&name_l.as_str());

        raw_items.push(RawRootItem {
            path: p,
            name,
            is_dir,
            size_bytes: if is_dir {
                0
            } else {
                meta.map(|m| m.len()).unwrap_or(0)
            },
            created_secs,
            created_at,
            product,
            company,
            is_exe,
            is_runtime_dll,
            is_fragment_dir,
        });
    }

    // Load installed apps & shortcuts pointing directly to root_path
    let installed_apps = list_installed_apps();
    let shortcuts = collect_shortcuts_for_root(&root_norm);

    // Map exe filename (lower) -> shortcut refs
    let mut shortcut_by_exe: HashMap<String, Vec<ScatterShortcutRef>> = HashMap::new();
    for sc in &shortcuts {
        if let Some(fname) = Path::new(&sc.target_path).file_name().and_then(|s| s.to_str()) {
            shortcut_by_exe
                .entry(fname.to_ascii_lowercase())
                .or_default()
                .push(sc.clone());
        }
    }

    // Registry apps installed directly at root_path (or with uninstall/exe in root_path)
    let mut reg_root_apps = Vec::new();
    for app in &installed_apps {
        let loc_norm = normalize_lower(Path::new(&app.install_location));
        let uninst_low = app.uninstall_string.to_ascii_lowercase();
        let root_prefix = format!("{}\\", root_norm);
        if (!loc_norm.is_empty() && loc_norm == root_norm)
            || (uninst_low.contains(&root_prefix)
                && !uninst_low.contains(&format!("{}program files", root_prefix)))
        {
            reg_root_apps.push(app.clone());
        }
    }

    // Step 1: Identify anchor groups from non-runtime EXEs / branded DLLs
    struct GroupBucket {
        app_name: String,
        publisher: String,
        confidence: String,
        anchor_times: Vec<i64>,
        uninstall_string: Option<String>,
        registry_matched: bool,
        shortcuts: Vec<ScatterShortcutRef>,
        entries: Vec<ScatterEntry>,
    }

    let mut groups: HashMap<String, GroupBucket> = HashMap::new();
    let mut assigned: Vec<bool> = vec![false; raw_items.len()];

    // Pass A: Anchor EXEs and branded non-runtime DLLs
    for (idx, item) in raw_items.iter().enumerate() {
        if item.is_dir || item.is_runtime_dll {
            continue;
        }
        let stem = Path::new(&item.name)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| item.name.clone());
        let name_l = item.name.to_ascii_lowercase();

        if let Some((key, app_name, publisher)) =
            normalize_brand_key(&item.product, &item.company, &stem)
        {
            let b = groups.entry(key).or_insert_with(|| GroupBucket {
                app_name,
                publisher,
                confidence: "high".to_string(),
                anchor_times: Vec::new(),
                uninstall_string: None,
                registry_matched: false,
                shortcuts: Vec::new(),
                entries: Vec::new(),
            });
            if let Some(ts) = item.created_secs {
                b.anchor_times.push(ts);
            }
            if let Some(scs) = shortcut_by_exe.get(&name_l) {
                for sc in scs {
                    if !b.shortcuts.iter().any(|x| x.lnk_path == sc.lnk_path) {
                        b.shortcuts.push(sc.clone());
                    }
                }
            }
            b.entries.push(ScatterEntry {
                path: item.path.to_string_lossy().to_string(),
                name: item.name.clone(),
                is_dir: false,
                size_bytes: item.size_bytes,
                created_at: item.created_at.clone(),
                product_name: item.product.clone(),
                company_name: item.company.clone(),
                match_reason: if !item.product.is_empty() {
                    format!("PE 版本指纹 ({})", item.product)
                } else {
                    "程序名特征匹配".to_string()
                },
            });
            assigned[idx] = true;
        } else if item.is_exe
            && !name_l.starts_with("uninst")
            && name_l != "zip.exe"
            && name_l != "keygen.exe"
        {
            // Standalone EXE without PE metadata (e.g. portable tools, custom launchers)
            let scs = shortcut_by_exe.get(&name_l).cloned().unwrap_or_default();
            let app_display = scs
                .first()
                .map(|s| s.shortcut_name.clone())
                .unwrap_or_else(|| stem.clone());
            let key = format!("exe_{}", stem.to_ascii_lowercase());
            let b = groups.entry(key).or_insert_with(|| GroupBucket {
                app_name: app_display,
                publisher: String::new(),
                confidence: if !scs.is_empty() { "high" } else { "medium" }.to_string(),
                anchor_times: Vec::new(),
                uninstall_string: None,
                registry_matched: false,
                shortcuts: scs.clone(),
                entries: Vec::new(),
            });
            if let Some(ts) = item.created_secs {
                b.anchor_times.push(ts);
            }
            b.entries.push(ScatterEntry {
                path: item.path.to_string_lossy().to_string(),
                name: item.name.clone(),
                is_dir: false,
                size_bytes: item.size_bytes,
                created_at: item.created_at.clone(),
                product_name: item.product.clone(),
                company_name: item.company.clone(),
                match_reason: if !scs.is_empty() {
                    "桌面/开始菜单快捷方式指向此程序".to_string()
                } else {
                    "根目录散落可执行程序".to_string()
                },
            });
            assigned[idx] = true;
        }
    }

    // Also pull in known DaVinci / Blackmagic anchor timestamp from fragment dirs like Fusion/CanonLUTs if Resolve.exe had older PE timestamp
    let mut group_extra_times: HashMap<String, Vec<i64>> = HashMap::new();
    for item in &raw_items {
        if item.is_dir {
            let nl = item.name.to_ascii_lowercase();
            if matches!(nl.as_str(), "fusion" | "canonluts" | "pgtools" | "qtquick.2") {
                if let Some(ts) = item.created_secs {
                    group_extra_times
                        .entry("davinci-resolve".to_string())
                        .or_default()
                        .push(ts);
                }
            }
        }
    }
    for (k, ts_list) in group_extra_times {
        if let Some(b) = groups.get_mut(&k) {
            b.anchor_times.extend(ts_list);
        }
    }

    // Pass B: Attach remaining scattered files & fragment/co-created folders by timestamp proximity (±180s)
    // Only include directories if they are known fragment dirs OR co-created within ±90s of an anchor group!
    for (idx, item) in raw_items.iter().enumerate() {
        if assigned[idx] {
            continue;
        }
        // Skip normal standalone folders (dirs that are NOT fragment dirs and NOT co-created with any scattered exe)
        let mut best_group: Option<(String, i64)> = None;
        if let Some(ts) = item.created_secs {
            let max_window = if item.is_dir && !item.is_fragment_dir {
                60
            } else {
                240
            };
            for (gkey, bucket) in &groups {
                for &at in &bucket.anchor_times {
                    let diff = (ts - at).abs();
                    if diff <= max_window {
                        if best_group.as_ref().map(|(_, d)| diff < *d).unwrap_or(true) {
                            best_group = Some((gkey.clone(), diff));
                        }
                    }
                }
            }
        }

        if let Some((gkey, diff)) = best_group {
            // Protect obviously standalone named folders unless fragment dir or exact batch match
            let sz = if item.is_dir {
                dir_size_quick(&item.path)
            } else {
                item.size_bytes
            };
            if let Some(bucket) = groups.get_mut(&gkey) {
                let reason = if item.is_fragment_dir {
                    format!("框架/运行库碎片目录 · 同批安装 (±{}秒)", diff)
                } else if item.is_runtime_dll {
                    format!("随程序释放的运行库 DLL · 同批安装 (±{}秒)", diff)
                } else {
                    format!("同批安装时间聚类 (±{}秒)", diff)
                };
                bucket.entries.push(ScatterEntry {
                    path: item.path.to_string_lossy().to_string(),
                    name: item.name.clone(),
                    is_dir: item.is_dir,
                    size_bytes: sz,
                    created_at: item.created_at.clone(),
                    product_name: item.product.clone(),
                    company_name: item.company.clone(),
                    match_reason: reason,
                });
                assigned[idx] = true;
            }
        } else if !item.is_dir || item.is_fragment_dir {
            // Unclassified scattered file or stray fragment directory
            let sz = if item.is_dir {
                dir_size_quick(&item.path)
            } else {
                item.size_bytes
            };
            let b = groups
                .entry("unclassified".to_string())
                .or_insert_with(|| GroupBucket {
                    app_name: "未自动归类的散落文件与碎片".to_string(),
                    publisher: String::new(),
                    confidence: "unclassified".to_string(),
                    anchor_times: Vec::new(),
                    uninstall_string: None,
                    registry_matched: false,
                    shortcuts: Vec::new(),
                    entries: Vec::new(),
                });
            b.entries.push(ScatterEntry {
                path: item.path.to_string_lossy().to_string(),
                name: item.name.clone(),
                is_dir: item.is_dir,
                size_bytes: sz,
                created_at: item.created_at.clone(),
                product_name: item.product.clone(),
                company_name: item.company.clone(),
                match_reason: if item.is_fragment_dir {
                    "疑似散落的运行库/插件子目录".to_string()
                } else {
                    "根目录散落文件（无明确产品签名）".to_string()
                },
            });
            assigned[idx] = true;
        }
    }

    // Match groups against registry installed apps
    for bucket in groups.values_mut() {
        let name_l = bucket.app_name.to_ascii_lowercase();
        let pub_l = bucket.publisher.to_ascii_lowercase();
        for reg in &installed_apps {
            let rn = reg.name.to_ascii_lowercase();
            let rp = reg.publisher.to_ascii_lowercase();
            let loc_norm = normalize_lower(Path::new(&reg.install_location));
            let is_match = (rn.contains(&name_l) || name_l.contains(&rn))
                && (!name_l.is_empty() && name_l.len() >= 2)
                && (loc_norm == root_norm
                    || reg.uninstall_string.to_ascii_lowercase().contains(&format!("{}\\", root_norm))
                    || (!pub_l.is_empty() && rp.contains(&pub_l)));
            if is_match {
                bucket.registry_matched = true;
                if bucket.uninstall_string.is_none() {
                    let u = if !reg.uninstall_string.is_empty() {
                        reg.uninstall_string.clone()
                    } else {
                        reg.quiet_uninstall_string.clone()
                    };
                    if !u.is_empty() {
                        bucket.uninstall_string = Some(u);
                    }
                }
                break;
            }
        }
        // Check direct root reg apps fallback
        if !bucket.registry_matched {
            for reg in &reg_root_apps {
                let rn = reg.name.to_ascii_lowercase();
                if rn.contains(&name_l) || name_l.contains(&rn) {
                    bucket.registry_matched = true;
                    if !reg.uninstall_string.is_empty() {
                        bucket.uninstall_string = Some(reg.uninstall_string.clone());
                    }
                    break;
                }
            }
        }
    }

    // Build final sorted list
    let drive_prefix = if root_path.len() >= 2 && root_path.as_bytes()[1] == b':' {
        format!("{}\\", &root_path[0..2])
    } else {
        root_path.to_string()
    };

    let mut result_groups: Vec<ScatterAppGroup> = groups
        .into_iter()
        .filter(|(_, b)| !b.entries.is_empty())
        .map(|(gid, mut b)| {
            b.entries.sort_by(|a, b2| b2.size_bytes.cmp(&a.size_bytes));
            let total_bytes: u64 = b.entries.iter().map(|e| e.size_bytes).sum();
            let created_at = b
                .entries
                .iter()
                .map(|e| e.created_at.as_str())
                .filter(|s| *s != "-")
                .min()
                .unwrap_or("-")
                .to_string();

            let suggested_folder = PathBuf::from(&drive_prefix)
                .join("OrganizedApps")
                .join(sanitize_folder_name(&b.app_name))
                .to_string_lossy()
                .to_string();

            let risk_note = if b.confidence == "unclassified" {
                "这些文件缺少明确产品签名，请人工勾选确认后再收纳或移入回收站。".to_string()
            } else if b.registry_matched {
                "该软件在 Windows 注册表中有登记：最稳妥做法是点击「官方卸载」后重装到独立文件夹；若选择「一键收纳」，系统会自动修复桌面/开始菜单快捷方式并保留一键还原能力。".to_string()
            } else {
                "未检测到强注册表绑定（偏绿色/便携软件），一键收纳到独立文件夹并自动更新快捷方式通常可直接正常运行，且支持随时一键还原。".to_string()
            };

            ScatterAppGroup {
                group_id: gid,
                app_name: b.app_name,
                publisher: b.publisher,
                confidence: b.confidence,
                created_at,
                total_bytes,
                suggested_folder,
                uninstall_string: b.uninstall_string,
                registry_matched: b.registry_matched,
                risk_note,
                shortcuts: b.shortcuts,
                entries: b.entries,
            }
        })
        .collect();

    // Sort: high confidence & most entries/bytes first, unclassified last
    result_groups.sort_by(|a, b| {
        let rank = |c: &str| match c {
            "high" => 0,
            "medium" => 1,
            _ => 2,
        };
        rank(&a.confidence)
            .cmp(&rank(&b.confidence))
            .then_with(|| b.entries.len().cmp(&a.entries.len()))
            .then_with(|| b.total_bytes.cmp(&a.total_bytes))
    });

    let total_scattered_items: usize = result_groups.iter().map(|g| g.entries.len()).sum();
    let total_scattered_bytes: u64 = result_groups.iter().map(|g| g.total_bytes).sum();

    Ok(ScatterScanReport {
        root_path: root_path.to_string(),
        total_scattered_items,
        total_scattered_bytes,
        groups: result_groups,
        duration_ms: start.elapsed().as_millis() as u64,
    })
}

/// Safely organizes selected scattered files/folders into a dedicated subfolder on the same drive.
/// Atomic rename with rollback on error, optional shortcut target update, and full undo record.
pub fn organize_scatter_entries(
    app_name: String,
    root_path: String,
    target_dir: String,
    entry_paths: Vec<String>,
    update_shortcuts: bool,
) -> Result<ScatterOrganizeRecord, String> {
    if entry_paths.is_empty() {
        return Err("请至少勾选一个要收纳的文件或目录".to_string());
    }
    let dst_dir = PathBuf::from(&target_dir);
    if let Some(reason) = check_protected_path(&dst_dir, true) {
        return Err(format!("目标收纳路径受保护：{}", reason));
    }

    // Verify none of the selected entries are protected or currently locked
    for raw in &entry_paths {
        let p = PathBuf::from(raw);
        if let Some(reason) = check_protected_path(&p, false) {
            return Err(format!("安全拦截（{}）：{}", raw, reason));
        }
        if !p.exists() {
            continue;
        }
        let lock = inspect_target_locks(raw);
        if !lock.processes.is_empty() {
            let names: Vec<String> = lock
                .processes
                .iter()
                .map(|pr| format!("{} (PID {})", pr.name, pr.pid))
                .collect();
            return Err(format!(
                "检测到程序正在占用 {}，请先关闭相关程序后再收纳：{}",
                raw,
                names.join("、")
            ));
        }
    }

    fs::create_dir_all(&dst_dir).map_err(|e| format!("创建独立收纳文件夹失败: {}", e))?;

    let mut moved_entries: Vec<MovedEntryPair> = Vec::new();
    let mut moved_bytes = 0u64;

    for raw in &entry_paths {
        let src = PathBuf::from(raw);
        if !src.exists() {
            continue;
        }
        let fname = src
            .file_name()
            .ok_or_else(|| format!("无法解析文件名: {}", raw))?;
        let new_path = dst_dir.join(fname);
        if new_path.exists() {
            // Rollback previously moved entries
            for prev in moved_entries.iter().rev() {
                let _ = fs::rename(&prev.new_path, &prev.original_path);
            }
            return Err(format!(
                "目标目录已存在同名项 {}，已自动中止并回滚，未产生任何改动",
                new_path.display()
            ));
        }
        let sz = if src.is_dir() {
            dir_size_quick(&src)
        } else {
            fs::metadata(&src).map(|m| m.len()).unwrap_or(0)
        };
        if let Err(e) = fs::rename(&src, &new_path) {
            for prev in moved_entries.iter().rev() {
                let _ = fs::rename(&prev.new_path, &prev.original_path);
            }
            return Err(format!(
                "移动 {} 失败（已全部自动回滚原位，可能跨分区或被占用）：{}",
                raw, e
            ));
        }
        moved_bytes = moved_bytes.saturating_add(sz);
        moved_entries.push(MovedEntryPair {
            original_path: src.to_string_lossy().to_string(),
            new_path: new_path.to_string_lossy().to_string(),
        });
    }

    // Update shortcuts pointing to any moved file
    let mut updated_shortcuts: Vec<UpdatedShortcutPair> = Vec::new();
    if update_shortcuts {
        let root_norm = normalize_lower(Path::new(&root_path));
        let all_sc = collect_shortcuts_for_root(&root_norm);
        let moved_map: HashMap<String, String> = moved_entries
            .iter()
            .map(|m| (normalize_lower(Path::new(&m.original_path)), m.new_path.clone()))
            .collect();

        for sc in all_sc {
            let t_norm = normalize_lower(Path::new(&sc.target_path));
            if let Some(new_target) = moved_map.get(&t_norm) {
                let lnk_p = PathBuf::from(&sc.lnk_path);
                let old_work = read_shortcut(&lnk_p).map(|(_, w)| w).unwrap_or_default();
                let new_work = dst_dir.to_string_lossy().to_string();
                if update_shortcut(&lnk_p, new_target, &new_work).is_ok() {
                    updated_shortcuts.push(UpdatedShortcutPair {
                        lnk_path: sc.lnk_path,
                        old_target: sc.target_path,
                        new_target: new_target.clone(),
                        old_working_dir: old_work,
                        new_working_dir: new_work,
                    });
                }
            }
        }
    }

    let rec = ScatterOrganizeRecord {
        id: Uuid::new_v4().to_string()[..8].to_string(),
        app_name: app_name.clone(),
        root_path,
        target_dir: dst_dir.to_string_lossy().to_string(),
        created_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        status: "organized".to_string(),
        moved_bytes,
        moved_entries,
        updated_shortcuts,
    };

    let mut all = load_scatter_records();
    all.insert(0, rec.clone());
    save_scatter_records(&all);

    append_audit(
        "scatter",
        "organize",
        &format!(
            "已将「{}」的 {} 个散落项收纳至 {}（同步修复 {} 个快捷方式）",
            rec.app_name,
            rec.moved_entries.len(),
            rec.target_dir,
            rec.updated_shortcuts.len()
        ),
        rec.moved_bytes,
        true,
    );

    Ok(rec)
}

/// Restores all files and shortcuts from a previous scatter organization back to their original locations.
pub fn restore_scatter_record(record_id: &str) -> Result<String, String> {
    let mut all = load_scatter_records();
    let rec = all
        .iter_mut()
        .find(|r| r.id == record_id)
        .ok_or_else(|| "未找到对应的收纳记录".to_string())?;

    if rec.status == "restored" {
        return Ok("该收纳记录此前已还原".to_string());
    }

    let mut restored_files = 0usize;
    let mut errs = Vec::new();
    for pair in &rec.moved_entries {
        let cur = Path::new(&pair.new_path);
        let orig = Path::new(&pair.original_path);
        if !cur.exists() {
            continue;
        }
        if orig.exists() {
            errs.push(format!("原路径已存在同名文件: {}", pair.original_path));
            continue;
        }
        match fs::rename(cur, orig) {
            Ok(()) => restored_files += 1,
            Err(e) => errs.push(format!("还原 {} 失败: {}", pair.new_path, e)),
        }
    }

    let mut restored_sc = 0usize;
    for sc in &rec.updated_shortcuts {
        let p = Path::new(&sc.lnk_path);
        if p.exists() && update_shortcut(p, &sc.old_target, &sc.old_working_dir).is_ok() {
            restored_sc += 1;
        }
    }

    // Remove target dir if now empty
    let _ = fs::remove_dir(&rec.target_dir);

    if errs.is_empty() {
        rec.status = "restored".to_string();
    }
    let app_name = rec.app_name.clone();
    let bytes = rec.moved_bytes;
    save_scatter_records(&all);

    let msg = if errs.is_empty() {
        format!(
            "已将「{}」的 {} 个文件及 {} 个快捷方式完整还原回原位置",
            app_name, restored_files, restored_sc
        )
    } else {
        format!(
            "已还原 {} 项，另有 {} 项遇到冲突：{}",
            restored_files,
            errs.len(),
            errs.iter().take(2).cloned().collect::<Vec<_>>().join("；")
        )
    };
    append_audit("scatter", "restore", &msg, bytes, errs.is_empty());
    Ok(msg)
}

/// Safely deletes selected scattered entries (default to Recycle Bin).
pub fn delete_scatter_entries(entry_paths: Vec<String>, use_recycle_bin: bool) -> Result<String, String> {
    let mut removed = 0usize;
    let mut bytes = 0u64;
    let mut errs = Vec::new();

    for raw in entry_paths {
        let p = PathBuf::from(&raw);
        if !p.exists() {
            continue;
        }
        let sz = dir_size_quick(&p);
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
        format!("已将 {} 个散落文件/目录{}", removed, mode)
    } else {
        format!(
            "已{} {} 项，跳过 {} 项：{}",
            mode,
            removed,
            errs.len(),
            errs.iter().take(2).cloned().collect::<Vec<_>>().join("；")
        )
    };
    append_audit("scatter", "delete", &msg, bytes, errs.is_empty());
    Ok(msg)
}
