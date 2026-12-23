use crate::models::{GameCacheEntry, GameClipGroup, GameClipItem, GameEntry, GameSpaceReport};
use crate::safety::{
    app_data_dir, append_audit, is_reparse_point, list_drives, normalize_lower, safe_delete_path,
};
use chrono::{DateTime, Local, TimeZone};
use rayon::prelude::*;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime};
use walkdir::WalkDir;
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
use winreg::RegKey;

const VIDEO_EXTS: &[&str] = &["mp4", "mkv", "avi", "mov", "webm", "flv", "ts", "wmv", "m4v"];
const REPLAY_EXTS: &[&str] = &["dem", "cfr", "rofl", "replay", "rec"];
const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp"];

fn custom_clip_dirs_file() -> PathBuf {
    app_data_dir().join("custom_clip_dirs.json")
}

pub fn load_custom_clip_dirs() -> Vec<String> {
    fs::read_to_string(custom_clip_dirs_file())
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
}

pub fn add_custom_clip_dir(dir_path: &str) -> Result<Vec<String>, String> {
    let p = PathBuf::from(dir_path.trim());
    if !p.exists() || !p.is_dir() {
        return Err("所选录制目录不存在或不是文件夹".to_string());
    }
    let mut dirs = load_custom_clip_dirs();
    let norm = normalize_lower(&p);
    if !dirs.iter().any(|d| normalize_lower(Path::new(d)) == norm) {
        dirs.push(p.to_string_lossy().to_string());
        if let Ok(json) = serde_json::to_string_pretty(&dirs) {
            let _ = fs::write(custom_clip_dirs_file(), json);
        }
    }
    Ok(dirs)
}

pub fn remove_custom_clip_dir(dir_path: &str) -> Vec<String> {
    let norm = normalize_lower(Path::new(dir_path));
    let mut dirs = load_custom_clip_dirs();
    dirs.retain(|d| normalize_lower(Path::new(d)) != norm);
    if let Ok(json) = serde_json::to_string_pretty(&dirs) {
        let _ = fs::write(custom_clip_dirs_file(), json);
    }
    dirs
}

fn steam_chinese_name(app_id: &str) -> Option<&'static str> {
    match app_id {
        "730" => Some("反恐精英 2 (CS2)"),
        "570" => Some("Dota 2"),
        "578080" => Some("绝地求生 (PUBG)"),
        "1172470" => Some("Apex 英雄"),
        "1203220" => Some("永劫无间"),
        "2358720" => Some("黑神话：悟空"),
        "1551360" => Some("极限竞速：地平线 5"),
        "1293830" => Some("极限竞速：地平线 4"),
        "227300" => Some("欧洲卡车模拟 2"),
        "255710" => Some("城市：天际线"),
        "949230" => Some("城市：天际线 2"),
        "1623730" => Some("幻兽帕鲁"),
        "3240220" => Some("侠盗猎车手 5 增强版 (GTA V)"),
        "271590" => Some("侠盗猎车手 5 (GTA V)"),
        "1817190" => Some("漫威蜘蛛侠：迈尔斯·莫拉莱斯"),
        "1817070" => Some("漫威蜘蛛侠 重制版"),
        "728880" => Some("胡闹厨房 2"),
        "703080" => Some("动物园之星"),
        "714010" => Some("Aimlabs 瞄准训练"),
        "431960" => Some("壁纸引擎 (Wallpaper Engine)"),
        "2669320" => Some("EA SPORTS FC 25"),
        "2195250" => Some("EA SPORTS FC 24"),
        "2483190" => Some("三角洲行动 (Delta Force)"),
        "2507950" => Some("三角洲行动 (全球版)"),
        "1245620" => Some("艾尔登法环"),
        "1091500" => Some("赛博朋克 2077"),
        "1174180" => Some("荒野大镖客：救赎 2"),
        "1086940" => Some("博德之门 3"),
        "292030" => Some("巫师 3：狂猎"),
        "1426210" => Some("双人成行"),
        "582010" => Some("怪物猎人：世界"),
        "1446780" => Some("怪物猎人：崛起"),
        "2246340" => Some("怪物猎人：荒野"),
        "381210" => Some("黎明杀机"),
        "359550" => Some("彩虹六号：围攻"),
        "1938090" => Some("使命召唤 (Call of Duty)"),
        "252490" => Some("腐蚀 (Rust)"),
        "105600" => Some("泰拉瑞亚"),
        "413150" => Some("星露谷物语"),
        "892970" => Some("英灵神殿 (Valheim)"),
        "1145360" => Some("哈迪斯 (Hades)"),
        "774171" => Some("喵斯快跑 (Muse Dash)"),
        "386940" => Some("超级鸡马 (Ultimate Chicken Horse)"),
        "228980" => Some("Steamworks 公共运行库"),
        "850190" => Some("双点医院 / 模拟经营游戏"),
        _ => None,
    }
}

pub fn wegame_game_name_by_id(game_id: &str) -> Option<&'static str> {
    match game_id {
        "2001715" => Some("无畏契约 (VALORANT)"),
        "2001918" => Some("三角洲行动 (Delta Force)"),
        "26" | "2000317" => Some("英雄联盟 (League of Legends)"),
        "2000018" => Some("穿越火线 (CF)"),
        "2000001" => Some("地下城与勇士 (DNF)"),
        "2001509" => Some("永劫无间"),
        "2001978" => Some("黑神话：悟空"),
        "2001610" => Some("命运方舟"),
        "2001053" => Some("暗区突围：无限"),
        "2000516" => Some("NBA2K Online 2"),
        "2000289" => Some("FC Online (FIFA OL4)"),
        "2000033" => Some("QQ飞车"),
        "2000034" => Some("逆战"),
        "2000035" => Some("炫舞时代"),
        "2000218" => Some("天涯明月刀"),
        "2000297" => Some("剑灵"),
        "2001264" => Some("流放之路"),
        "2001925" => Some("卡拉彼丘"),
        "2002127" => Some("WeGame 游戏扩展组件 (2002127)"),
        "2002327" => Some("WeGame 游戏扩展组件 (2002327)"),
        "999998" => Some("WeGame 公共运行依赖"),
        _ => None,
    }
}

fn dir_size_and_count(dir: &Path) -> (u64, u64) {
    if !dir.exists() {
        return (0, 0);
    }
    if dir.is_file() {
        return (fs::metadata(dir).map(|m| m.len()).unwrap_or(0), 1);
    }
    let mut bytes = 0u64;
    let mut count = 0u64;
    for e in WalkDir::new(dir)
        .follow_links(false)
        .into_iter()
        .filter_entry(|ent| ent.path() == dir || !is_reparse_point(ent.path()))
        .flatten()
    {
        if e.file_type().is_file() {
            if let Ok(m) = e.metadata() {
                bytes = bytes.saturating_add(m.len());
                count += 1;
            }
        }
    }
    (bytes, count)
}

fn fmt_unix_secs(secs: i64) -> String {
    if secs <= 0 {
        return "-".to_string();
    }
    Local
        .timestamp_opt(secs, 0)
        .single()
        .map(|dt| dt.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| "-".to_string())
}

fn fmt_systime(st: Option<SystemTime>) -> (String, i64) {
    let Some(t) = st else {
        return ("-".to_string(), 0);
    };
    let dt: DateTime<Local> = t.into();
    let now = Local::now();
    let age_days = (now - dt).num_days().max(0);
    (dt.format("%Y-%m-%d %H:%M").to_string(), age_days)
}

/// Parses key-value pairs inside Valve VDF / ACF text files.
fn parse_vdf_kv(text: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in text.lines() {
        let mut quoted = Vec::new();
        let mut in_q = false;
        let mut cur = String::new();
        let mut chars = line.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '"' {
                if in_q {
                    quoted.push(cur.clone());
                    cur.clear();
                    in_q = false;
                } else {
                    in_q = true;
                }
            } else if in_q {
                if c == '\\' {
                    if let Some(&next_c) = chars.peek() {
                        if next_c == '\\' || next_c == '"' {
                            cur.push(chars.next().unwrap());
                            continue;
                        }
                    }
                }
                cur.push(c);
            }
        }
        if quoted.len() == 2 {
            map.insert(quoted[0].to_ascii_lowercase(), quoted[1].clone());
        }
    }
    map
}

fn discover_steam_libraries() -> (Option<PathBuf>, Vec<PathBuf>) {
    let mut steam_root: Option<PathBuf> = None;

    if let Ok(k) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(r"Software\Valve\Steam", KEY_READ) {
        if let Ok(p) = k.get_value::<String, _>("SteamPath") {
            let pb = PathBuf::from(p.replace('/', "\\"));
            if pb.exists() {
                steam_root = Some(pb);
            }
        }
    }
    if steam_root.is_none() {
        if let Ok(k) = RegKey::predef(HKEY_LOCAL_MACHINE)
            .open_subkey_with_flags(r"SOFTWARE\WOW6432Node\Valve\Steam", KEY_READ)
        {
            if let Ok(p) = k.get_value::<String, _>("InstallPath") {
                let pb = PathBuf::from(p);
                if pb.exists() {
                    steam_root = Some(pb);
                }
            }
        }
    }

    let mut libs: Vec<PathBuf> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut push_lib = |p: PathBuf| {
        if p.join("steamapps").exists() {
            let k = normalize_lower(&p);
            if seen.insert(k) {
                libs.push(p);
            }
        }
    };

    if let Some(ref sr) = steam_root {
        push_lib(sr.clone());
        let vdf = sr.join("steamapps").join("libraryfolders.vdf");
        if let Ok(txt) = fs::read_to_string(&vdf) {
            for line in txt.lines() {
                let kv = parse_vdf_kv(line);
                if let Some(path_val) = kv.get("path") {
                    push_lib(PathBuf::from(path_val));
                }
            }
        }
    }

    // Also scan all drive roots for SteamLibrary / Steam
    for drv in list_drives() {
        let root = PathBuf::from(&drv.letter);
        for candidate in [
            root.join("SteamLibrary"),
            root.join("Steam"),
            root.join("Program Files (x86)").join("Steam"),
            root.join("Program Files").join("Steam"),
        ] {
            push_lib(candidate);
        }
    }

    (steam_root, libs)
}

fn scan_steam_games(caches: &mut Vec<GameCacheEntry>) -> (Option<PathBuf>, Vec<GameEntry>) {
    let (steam_root, libs) = discover_steam_libraries();
    let mut games: Vec<GameEntry> = Vec::new();

    for lib in &libs {
        let steamapps = lib.join("steamapps");
        let common_dir = steamapps.join("common");
        let workshop_dir = steamapps.join("workshop").join("content");
        let shader_dir = steamapps.join("shadercache");

        // Unfinished downloading cache
        let dl_dir = steamapps.join("downloading");
        if dl_dir.exists() {
            let (sz, cnt) = dir_size_and_count(&dl_dir);
            if sz > 0 {
                caches.push(GameCacheEntry {
                    platform: "Steam".to_string(),
                    label: format!("Steam 未完成下载缓存 ({})", lib.display()),
                    path: dl_dir.to_string_lossy().to_string(),
                    size_bytes: sz,
                    file_count: cnt,
                });
            }
        }

        let mut known_install_dirs: HashSet<String> = HashSet::new();
        let mut manifests: Vec<(String, String, String, u64, i64)> = Vec::new();

        if let Ok(rd) = fs::read_dir(&steamapps) {
            for entry in rd.flatten() {
                let p = entry.path();
                let fname = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if !fname.starts_with("appmanifest_") || !fname.ends_with(".acf") {
                    continue;
                }
                if let Ok(txt) = fs::read_to_string(&p) {
                    let kv = parse_vdf_kv(&txt);
                    let app_id = kv.get("appid").cloned().unwrap_or_default();
                    let name = kv.get("name").cloned().unwrap_or_else(|| format!("Steam App {}", app_id));
                    let installdir = kv.get("installdir").cloned().unwrap_or_default();
                    let size_on_disk = kv
                        .get("sizeondisk")
                        .and_then(|s| s.parse::<u64>().ok())
                        .unwrap_or(0);
                    let last_updated = kv
                        .get("lastupdated")
                        .and_then(|s| s.parse::<i64>().ok())
                        .unwrap_or(0);
                    if !app_id.is_empty() && !installdir.is_empty() {
                        known_install_dirs.insert(installdir.to_ascii_lowercase());
                        manifests.push((app_id, name, installdir, size_on_disk, last_updated));
                    }
                }
            }
        }

        // Measure workshop & shadercache in parallel for each game
        let lib_games: Vec<GameEntry> = manifests
            .into_par_iter()
            .filter_map(|(app_id, name, installdir, size_on_disk, last_updated)| {
                let install_path = common_dir.join(&installdir);
                let size_bytes = if size_on_disk > 0 && install_path.exists() {
                    size_on_disk
                } else if install_path.exists() {
                    dir_size_and_count(&install_path).0
                } else {
                    0
                };

                let ws_path = workshop_dir.join(&app_id);
                let (workshop_bytes, workshop_path) = if ws_path.exists() {
                    let (sz, _) = dir_size_and_count(&ws_path);
                    (sz, if sz > 0 { Some(ws_path.to_string_lossy().to_string()) } else { None })
                } else {
                    (0, None)
                };

                let sc_path = shader_dir.join(&app_id);
                let (shadercache_bytes, shadercache_path) = if sc_path.exists() {
                    let (sz, _) = dir_size_and_count(&sc_path);
                    (sz, if sz > 0 { Some(sc_path.to_string_lossy().to_string()) } else { None })
                } else {
                    (0, None)
                };

                let total_any = size_bytes + workshop_bytes + shadercache_bytes;
                if total_any == 0 && !install_path.exists() {
                    return None;
                }

                Some(GameEntry {
                    id: format!("steam::{}::{}", app_id, normalize_lower(&install_path)),
                    platform: "Steam".to_string(),
                    app_id: app_id.clone(),
                    name,
                    chinese_name: steam_chinese_name(&app_id).map(|s| s.to_string()),
                    install_path: install_path.to_string_lossy().to_string(),
                    library_root: lib.to_string_lossy().to_string(),
                    size_bytes,
                    workshop_bytes,
                    workshop_path,
                    shadercache_bytes,
                    shadercache_path,
                    last_updated: fmt_unix_secs(last_updated),
                    is_duplicate: false,
                    is_orphan: !install_path.exists(),
                    note: None,
                })
            })
            .collect();

        games.extend(lib_games);

        // Orphaned folders in steamapps\common (no appmanifest)
        if common_dir.exists() {
            if let Ok(rd) = fs::read_dir(&common_dir) {
                let orphan_dirs: Vec<PathBuf> = rd
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| {
                        p.is_dir()
                            && !is_reparse_point(p)
                            && p.file_name()
                                .and_then(|s| s.to_str())
                                .map(|n| !known_install_dirs.contains(&n.to_ascii_lowercase()))
                                .unwrap_or(false)
                    })
                    .collect();

                let orphan_entries: Vec<GameEntry> = orphan_dirs
                    .into_par_iter()
                    .filter_map(|p| {
                        let (sz, _) = dir_size_and_count(&p);
                        if sz < 5 * 1024 * 1024 {
                            return None;
                        }
                        let folder_name = p
                            .file_name()
                            .map(|s| s.to_string_lossy().to_string())
                            .unwrap_or_default();
                        Some(GameEntry {
                            id: format!("steam_orphan::{}", normalize_lower(&p)),
                            platform: "Steam".to_string(),
                            app_id: "-".to_string(),
                            name: folder_name,
                            chinese_name: None,
                            install_path: p.to_string_lossy().to_string(),
                            library_root: lib.to_string_lossy().to_string(),
                            size_bytes: sz,
                            workshop_bytes: 0,
                            workshop_path: None,
                            shadercache_bytes: 0,
                            shadercache_path: None,
                            last_updated: "-".to_string(),
                            is_duplicate: false,
                            is_orphan: true,
                            note: Some("未在 Steam 清单中登记（可能是卸载后的游戏残留目录）".to_string()),
                        })
                    })
                    .collect();
                games.extend(orphan_entries);
            }
        }
    }

    (steam_root, games)
}

fn extract_wegame_game_id(dir: &Path, folder_name: &str) -> String {
    // 1. rail_files\rail_game_identify.json -> {"game_id": 2001715}
    let id_file = dir.join("rail_files").join("rail_game_identify.json");
    if let Ok(txt) = fs::read_to_string(&id_file) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt) {
            if let Some(id_num) = val.get("game_id").and_then(|v| v.as_u64()) {
                return id_num.to_string();
            }
            if let Some(id_str) = val.get("game_id").and_then(|v| v.as_str()) {
                return id_str.to_string();
            }
        }
    }
    // 2. Parse trailing (123456) from folder name
    if let Some(open) = folder_name.rfind('(') {
        if let Some(close) = folder_name[open..].find(')') {
            let inside = folder_name[open + 1..open + close].trim();
            if !inside.is_empty() && inside.chars().all(|c| c.is_ascii_digit()) {
                return inside.to_string();
            }
        }
    }
    String::new()
}

fn scan_wegame_games(caches: &mut Vec<GameCacheEntry>) -> Vec<GameEntry> {
    let mut wegame_apps_roots: Vec<PathBuf> = Vec::new();
    let mut wegame_client_roots: Vec<PathBuf> = Vec::new();
    let mut seen = HashSet::new();

    for drv in list_drives() {
        let root = PathBuf::from(&drv.letter);
        for cand in [
            root.join("WeGameApps"),
            root.join("Program Files").join("WeGameApps"),
            root.join("Program Files (x86)").join("WeGameApps"),
        ] {
            if cand.exists() && cand.is_dir() && seen.insert(normalize_lower(&cand)) {
                wegame_apps_roots.push(cand);
            }
        }
        for client_cand in [
            root.join("WeGame"),
            root.join("Program Files (x86)").join("WeGame"),
            root.join("Program Files").join("WeGame"),
        ] {
            if client_cand.exists() && client_cand.is_dir() && seen.insert(normalize_lower(&client_cand)) {
                wegame_client_roots.push(client_cand);
            }
        }
    }

    // Platform client caches (log / cachedata / TLog)
    for client in &wegame_client_roots {
        for (sub, label) in [
            ("cachedata", "WeGame 客户端界面缓存"),
            ("log", "WeGame 客户端日志"),
            ("TLog", "WeGame 遥测日志 (TLog)"),
        ] {
            let p = client.join(sub);
            if p.exists() {
                let (sz, cnt) = dir_size_and_count(&p);
                if sz >= 1024 * 1024 {
                    caches.push(GameCacheEntry {
                        platform: "WeGame".to_string(),
                        label: format!("{} ({})", label, p.display()),
                        path: p.to_string_lossy().to_string(),
                        size_bytes: sz,
                        file_count: cnt,
                    });
                }
            }
        }
    }

    // ACLOS (Valorant CN highlight recorder) log caches from HKCU\Software\Tencent\ACLOS
    let (_, aclos_inst, aclos_runtime) = read_aclos_registry_info();
    for aclos_root in [aclos_inst, aclos_runtime].into_iter().flatten() {
        let log_dir = aclos_root.join("Cross").join("Log");
        if log_dir.exists() && seen.insert(normalize_lower(&log_dir)) {
            let (sz, cnt) = dir_size_and_count(&log_dir);
            if sz >= 512 * 1024 {
                caches.push(GameCacheEntry {
                    platform: "WeGame".to_string(),
                    label: format!("无畏契约 ACLOS 录制组件日志 ({})", log_dir.display()),
                    path: log_dir.to_string_lossy().to_string(),
                    size_bytes: sz,
                    file_count: cnt,
                });
            }
        }
    }

    let mut candidate_game_dirs: Vec<(PathBuf, PathBuf)> = Vec::new();
    for apps_root in &wegame_apps_roots {
        // Unfinished downloads
        let dl = apps_root.join("downloading");
        if dl.exists() {
            let (sz, cnt) = dir_size_and_count(&dl);
            if sz > 0 {
                caches.push(GameCacheEntry {
                    platform: "WeGame".to_string(),
                    label: format!("WeGame 未完成下载/更新包 ({})", dl.display()),
                    path: dl.to_string_lossy().to_string(),
                    size_bytes: sz,
                    file_count: cnt,
                });
            }
        }

        // rail_apps\*
        let rail_apps = apps_root.join("rail_apps");
        if let Ok(rd) = fs::read_dir(&rail_apps) {
            for entry in rd.flatten() {
                let p = entry.path();
                if !p.is_dir() || is_reparse_point(&p) {
                    continue;
                }
                let nl = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if nl == "wegame" || nl == "wegameinstaller" {
                    continue;
                }
                candidate_game_dirs.push((apps_root.clone(), p));
            }
        }

        // rail_user_data\<id> (show as labeled cache/user data if large)
        let user_data = apps_root.join("rail_user_data");
        if let Ok(rd) = fs::read_dir(&user_data) {
            for entry in rd.flatten() {
                let p = entry.path();
                if !p.is_dir() || is_reparse_point(&p) {
                    continue;
                }
                let id_str = entry.file_name().to_string_lossy().to_string();
                let (sz, cnt) = dir_size_and_count(&p);
                if sz >= 10 * 1024 * 1024 {
                    let gname = wegame_game_name_by_id(&id_str)
                        .map(|s| format!("{} 用户缓存数据", s))
                        .unwrap_or_else(|| format!("WeGame 游戏用户数据 ({})", id_str));
                    caches.push(GameCacheEntry {
                        platform: "WeGame".to_string(),
                        label: format!("{} ({})", gname, p.display()),
                        path: p.to_string_lossy().to_string(),
                        size_bytes: sz,
                        file_count: cnt,
                    });
                }
            }
        }
    }

    // Measure all WeGame game folders in parallel
    let games: Vec<GameEntry> = candidate_game_dirs
        .into_par_iter()
        .filter_map(|(apps_root, game_dir)| {
            let folder_name = game_dir
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            let (sz, _) = dir_size_and_count(&game_dir);
            if sz < 1024 * 1024 {
                return None;
            }
            let game_id = extract_wegame_game_id(&game_dir, &folder_name);
            let mapped = wegame_game_name_by_id(&game_id).map(|s| s.to_string());
            let clean_dir_name = folder_name
                .split('(')
                .next()
                .unwrap_or(&folder_name)
                .trim()
                .to_string();

            let (name, chinese_name) = match mapped {
                Some(cn) => (clean_dir_name, Some(cn)),
                None => (clean_dir_name, None),
            };

            let update_cache = game_dir.join("update-cache");
            let (sc_bytes, sc_path) = if update_cache.exists() {
                let (usz, _) = dir_size_and_count(&update_cache);
                (
                    usz,
                    if usz > 0 {
                        Some(update_cache.to_string_lossy().to_string())
                    } else {
                        None
                    },
                )
            } else {
                (0, None)
            };

            let mod_time = fs::metadata(&game_dir)
                .ok()
                .and_then(|m| m.modified().ok())
                .map(|t| {
                    let dt: DateTime<Local> = t.into();
                    dt.format("%Y-%m-%d").to_string()
                })
                .unwrap_or_else(|| "-".to_string());

            Some(GameEntry {
                id: format!("wegame::{}::{}", game_id, normalize_lower(&game_dir)),
                platform: "WeGame".to_string(),
                app_id: if game_id.is_empty() {
                    "-".to_string()
                } else {
                    game_id
                },
                name,
                chinese_name,
                install_path: game_dir.to_string_lossy().to_string(),
                library_root: apps_root.to_string_lossy().to_string(),
                size_bytes: sz,
                workshop_bytes: 0,
                workshop_path: None,
                shadercache_bytes: sc_bytes,
                shadercache_path: sc_path,
                last_updated: mod_time,
                is_duplicate: false,
                is_orphan: false,
                note: if sc_bytes > 0 {
                    Some("含 update-cache 更新临时缓存，可安全清理".to_string())
                } else {
                    None
                },
            })
        })
        .collect();

    games
}

fn read_aclos_registry_info() -> (Option<PathBuf>, Option<PathBuf>, Option<PathBuf>) {
    let Ok(k) = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(r"Software\Tencent\ACLOS", KEY_READ)
    else {
        return (None, None, None);
    };
    let get_dir = |name: &str| -> Option<PathBuf> {
        k.get_value::<String, _>(name)
            .ok()
            .map(|s| PathBuf::from(s.trim()))
            .filter(|p| p.exists() && p.is_dir())
    };
    let highlight_cache = get_dir("HightLightCache").or_else(|| get_dir("HighlightCache"));
    let inst_path = get_dir("InstPath");
    let runtime_path = get_dir("RuntimePath");
    (highlight_cache, inst_path, runtime_path)
}

fn read_nvidia_shadowplay_dir() -> Option<PathBuf> {
    let k = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(r"Software\NVIDIA Corporation\Global\ShadowPlay\NVSPCAPS", KEY_READ)
        .ok()?;
    let val = k.get_raw_value("DefaultPathW").ok()?;
    let bytes = val.bytes;
    if bytes.len() < 4 {
        return None;
    }
    let u16s: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .take_while(|&w| w != 0)
        .collect();
    let s = String::from_utf16_lossy(&u16s);
    let p = PathBuf::from(s.trim());
    if p.exists() && p.is_dir() {
        Some(p)
    } else {
        None
    }
}

fn classify_clip_game(path_lower: &str, default_game: &str) -> (String, bool) {
    if path_lower.contains("无畏")
        || path_lower.contains("valorant")
        || path_lower.contains("val_helper")
        || path_lower.contains("2001715")
    {
        return ("无畏契约 · 无畏时刻".to_string(), true);
    }
    if path_lower.contains("deltaforce") || path_lower.contains("2001918") || path_lower.contains("三角洲") {
        return ("三角洲行动 (Delta Force)".to_string(), false);
    }
    if path_lower.contains("league of legends") || path_lower.contains("英雄时刻") || path_lower.contains("lol") {
        return ("英雄联盟 · 英雄时刻".to_string(), false);
    }
    if path_lower.contains("cfsystem") || path_lower.contains("crossfire") {
        return ("穿越火线 (CF) 回放".to_string(), false);
    }
    if path_lower.contains("counter-strike") || path_lower.contains("cs2") {
        return ("反恐精英 2 (CS2)".to_string(), false);
    }
    if path_lower.contains("apex") {
        return ("Apex 英雄".to_string(), false);
    }
    if path_lower.contains("pubg") {
        return ("绝地求生 (PUBG)".to_string(), false);
    }
    if path_lower.contains("ldrecord") {
        return ("雷电模拟器录屏".to_string(), false);
    }
    (default_game.to_string(), false)
}

fn scan_clip_directory(
    root: &Path,
    source_name: &str,
    default_game: &str,
    include_images: bool,
    force_valorant: bool,
    seen_files: &mut HashSet<String>,
) -> Vec<GameClipItem> {
    if !root.exists() || !root.is_dir() {
        return Vec::new();
    }
    let mut items = Vec::new();
    for entry in WalkDir::new(root)
        .follow_links(false)
        .max_depth(5)
        .into_iter()
        .filter_entry(|e| e.path() == root || !is_reparse_point(e.path()))
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let p = entry.path();
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();

        let media_kind = if VIDEO_EXTS.contains(&ext.as_str()) {
            "video"
        } else if REPLAY_EXTS.contains(&ext.as_str()) {
            "replay"
        } else if include_images && IMAGE_EXTS.contains(&ext.as_str()) {
            "screenshot"
        } else {
            continue;
        };

        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let sz = meta.len();
        // Skip tiny thumbnails (< 80 KB)
        if sz < 80 * 1024 {
            continue;
        }
        let key = normalize_lower(p);
        if !seen_files.insert(key.clone()) {
            continue;
        }

        let (game_label, _) = if force_valorant {
            ("无畏契约 · 无畏时刻".to_string(), true)
        } else {
            classify_clip_game(&key, default_game)
        };
        let (created_at, age_days) = fmt_systime(meta.created().ok().or_else(|| meta.modified().ok()));

        items.push(GameClipItem {
            path: p.to_string_lossy().to_string(),
            file_name: p
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default(),
            source: source_name.to_string(),
            game_label,
            media_kind: media_kind.to_string(),
            size_bytes: sz,
            created_at,
            age_days,
        });
    }
    items
}

fn scan_all_game_clips(steam_root: Option<&PathBuf>) -> Vec<GameClipGroup> {
    struct ClipTarget {
        dir: PathBuf,
        source: String,
        default_game: String,
        include_images: bool,
        force_valorant: bool,
    }

    let mut targets: Vec<ClipTarget> = Vec::new();
    let mut seen_dirs: HashSet<String> = HashSet::new();

    let mut add_target = |dir: PathBuf, source: &str, game: &str, images: bool, force_val: bool| {
        if dir.exists() && dir.is_dir() {
            let k = normalize_lower(&dir);
            if seen_dirs.insert(k) {
                targets.push(ClipTarget {
                    dir,
                    source: source.to_string(),
                    default_game: game.to_string(),
                    include_images: images,
                    force_valorant: force_val,
                });
            }
        }
    };

    // 1. Valorant Moments / val_helper / Demos / ACLOS HightLightCache
    let (aclos_hl, aclos_inst, aclos_runtime) = read_aclos_registry_info();
    if let Some(hl_dir) = aclos_hl {
        let hl_norm = normalize_lower(&hl_dir);
        let is_drive_root = hl_norm.len() <= 3 && hl_norm.ends_with(':');
        if !is_drive_root {
            add_target(
                hl_dir,
                "无畏时刻 · ACLOS 注册表高光缓存目录",
                "无畏契约 · 无畏时刻",
                true,
                true,
            );
        } else {
            // If HightLightCache points to a drive root (e.g. F:\), check known highlight subfolders safely
            for sub in [
                "HightLightCache",
                "HighlightCache",
                "ACLOS",
                "无畏时刻",
                "ValorantMoments",
                "Highlights",
                "Record",
            ] {
                add_target(
                    hl_dir.join(sub),
                    "无畏时刻 · ACLOS 高光缓存目录",
                    "无畏契约 · 无畏时刻",
                    true,
                    true,
                );
            }
        }
    }
    for aclos_root in [aclos_inst, aclos_runtime].into_iter().flatten() {
        for rel in [
            r"Cross\cut\output",
            r"Cross\recorder-release\output",
            r"Cross\Apps\valorant\record",
            r"Cross\Apps\valorant\video",
        ] {
            add_target(
                aclos_root.join(rel),
                "无畏时刻 · ACLOS 录屏输出",
                "无畏契约 · 无畏时刻",
                true,
                true,
            );
        }
    }

    if let Ok(ad) = std::env::var("APPDATA") {
        let val_img = PathBuf::from(&ad).join("Tencent").join("val_helper").join("image");
        add_target(val_img, "无畏契约助手 · 自动精彩截图", "无畏契约 · 无畏时刻", true, true);

        let val_video = PathBuf::from(&ad).join("Tencent").join("val_helper").join("video");
        add_target(val_video, "无畏时刻 · 视频录制", "无畏契约 · 无畏时刻", false, true);
    }
    if let Ok(lad) = std::env::var("LOCALAPPDATA") {
        let val_demos = PathBuf::from(&lad).join("VALORANT").join("Saved").join("Demos");
        add_target(val_demos, "无畏契约 · 本地回放", "无畏契约 · 无畏时刻", false, true);
        let val_shots = PathBuf::from(&lad).join("VALORANT").join("Saved").join("Screenshots");
        add_target(val_shots, "无畏契约 · 游戏截图", "无畏契约 · 无畏时刻", true, true);
    }

    // 2. Standard User Videos / Documents
    if let Ok(up) = std::env::var("USERPROFILE") {
        let up_path = PathBuf::from(&up);
        let videos = up_path.join("Videos");
        let docs = up_path.join("Documents");

        add_target(videos.join("无畏时刻"), "无畏时刻 · 视频录制", "无畏契约 · 无畏时刻", true, true);
        add_target(videos.join("无畏契约"), "无畏时刻 · 视频录制", "无畏契约 · 无畏时刻", true, true);
        add_target(videos.join("VALORANT"), "无畏时刻 · 视频录制", "无畏契约 · 无畏时刻", true, true);
        add_target(videos.join("英雄时刻"), "WeGame 英雄时刻", "英雄联盟 · 英雄时刻", false, false);
        add_target(videos.join("Captures"), "Xbox Game Bar 录制", "Xbox 游戏录制", true, false);
        add_target(videos.join("NVIDIA"), "NVIDIA ShadowPlay 精彩时刻", "NVIDIA 游戏录制", true, false);
        add_target(videos.join("Radeon ReLive"), "AMD Radeon ReLive 录制", "AMD 游戏录制", true, false);

        // Also scan NVIDIA custom path from registry
        if let Some(nv_dir) = read_nvidia_shadowplay_dir() {
            if normalize_lower(&nv_dir) != normalize_lower(&videos) {
                add_target(nv_dir, "NVIDIA ShadowPlay 精彩时刻", "NVIDIA 游戏录制", true, false);
            }
        }

        // Documents game highlights / replays
        add_target(docs.join("WeGame"), "WeGame 录制与时刻", "WeGame 游戏录制", false, false);
        add_target(docs.join("无畏时刻"), "无畏时刻 · 视频录制", "无畏契约 · 无畏时刻", true, true);
        add_target(docs.join("CFSystem").join("Replay"), "穿越火线 · 手动回放", "穿越火线 (CF) 回放", false, false);
        add_target(docs.join("CFSystem").join("AutoSaveReplay"), "穿越火线 · 自动回放", "穿越火线 (CF) 回放", false, false);
    }

    // 3. Scan across all drives for GameVideos, RazerCortexGameClips, WeGame record, 无畏时刻, 英雄时刻, ldrecord
    for drv in list_drives() {
        let root = PathBuf::from(&drv.letter);
        add_target(root.join("GameVideos"), "腾讯/WeGame 游戏精彩录制", "游戏精彩时刻", false, false);
        add_target(root.join("RazerCortexGameClips"), "Razer Cortex 雷蛇精彩时刻", "雷蛇游戏剪辑", true, false);
        add_target(root.join("无畏时刻"), "无畏时刻 · 视频录制", "无畏契约 · 无畏时刻", true, true);
        add_target(root.join("英雄时刻"), "WeGame 英雄时刻", "英雄联盟 · 英雄时刻", false, false);
        add_target(root.join("WeGame").join("record"), "WeGame 客户端录制", "WeGame 游戏录制", false, false);
        add_target(root.join("WeGameApps").join("rail_user_data").join("2001715"), "WeGame 无畏契约用户时刻", "无畏契约 · 无畏时刻", true, true);

        // Shallow scan (depth 1..2) for folders explicitly named 无畏时刻 / 英雄时刻 / deltaForceRecord / ldrecord / Highlights
        if let Ok(rd) = fs::read_dir(&root) {
            for ent in rd.flatten() {
                let p = ent.path();
                if !p.is_dir() || is_reparse_point(&p) {
                    continue;
                }
                let nl = ent.file_name().to_string_lossy().to_ascii_lowercase();
                if nl.contains("无畏时刻") || nl.contains("valorant") && nl.contains("moment") {
                    add_target(p.clone(), "无畏时刻 · 视频录制", "无畏契约 · 无畏时刻", true, true);
                } else if nl == "gamevideos" {
                    // Add each subfolder of GameVideos as its own clean group!
                    if let Ok(sub_rd) = fs::read_dir(&p) {
                        for sub in sub_rd.flatten() {
                            let sp = sub.path();
                            if sp.is_dir() {
                                let sn = sub.file_name().to_string_lossy().to_string();
                                let (glabel, is_val) = classify_clip_game(&sn.to_ascii_lowercase(), &sn);
                                add_target(sp, &format!("游戏录制 ({})", sn), &glabel, false, is_val);
                            }
                        }
                    }
                } else if nl == "leidian" {
                    if let Ok(sub_rd) = fs::read_dir(&p) {
                        for sub in sub_rd.flatten() {
                            let rec = sub.path().join("ldrecord");
                            add_target(rec, "雷电模拟器录屏", "雷电模拟器录屏", false, false);
                        }
                    }
                }
            }
        }
    }

    // 4. Steam Game Recordings (userdata\*\gamerecordings)
    if let Some(sr) = steam_root {
        let ud = sr.join("userdata");
        if let Ok(rd) = fs::read_dir(&ud) {
            for ent in rd.flatten() {
                let rec = ent.path().join("gamerecordings");
                add_target(rec, "Steam 原生游戏录制", "Steam 游戏录制", false, false);
            }
        }
    }

    // 5. User custom clip directories (e.g. custom 无畏时刻 save folder)
    for custom in load_custom_clip_dirs() {
        let p = PathBuf::from(&custom);
        let (glabel, is_val) = classify_clip_game(&custom.to_ascii_lowercase(), "自定义精彩时刻目录");
        add_target(p, "自定义游戏录制目录", &glabel, true, is_val);
    }

    let mut seen_files: HashSet<String> = HashSet::new();
    let mut groups: Vec<GameClipGroup> = Vec::new();

    for t in targets {
        let mut clips = scan_clip_directory(
            &t.dir,
            &t.source,
            &t.default_game,
            t.include_images,
            t.force_valorant,
            &mut seen_files,
        );
        if clips.is_empty() {
            continue;
        }
        clips.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
        let total_bytes: u64 = clips.iter().map(|c| c.size_bytes).sum();
        let is_valorant_moment = t.force_valorant
            || clips
                .iter()
                .any(|c| c.game_label.contains("无畏") || c.source.contains("无畏"));
        let game_label = clips
            .first()
            .map(|c| c.game_label.clone())
            .unwrap_or(t.default_game);

        groups.push(GameClipGroup {
            source: t.source,
            game_label,
            root_dir: t.dir.to_string_lossy().to_string(),
            total_bytes,
            clip_count: clips.len(),
            is_valorant_moment,
            clips,
        });
    }

    // Sort: Valorant moments first, then by total_bytes descending
    groups.sort_by(|a, b| {
        b.is_valorant_moment
            .cmp(&a.is_valorant_moment)
            .then_with(|| b.total_bytes.cmp(&a.total_bytes))
    });

    groups
}

/// Scans Steam & WeGame game libraries with exact Chinese/English game names,
/// detects duplicate multi-drive installs, platform caches, and game recordings (esp. Valorant Moments).
pub fn scan_game_space() -> GameSpaceReport {
    let start = Instant::now();
    let mut caches: Vec<GameCacheEntry> = Vec::new();

    let (steam_root, mut steam_games) = scan_steam_games(&mut caches);
    let mut wegame_games = scan_wegame_games(&mut caches);

    let mut games = Vec::new();
    games.append(&mut steam_games);
    games.append(&mut wegame_games);

    // Mark duplicate installations across multiple drives (same platform + app_id != "-")
    let mut id_counts: HashMap<String, usize> = HashMap::new();
    for g in &games {
        if g.app_id != "-" && !g.app_id.is_empty() {
            let key = format!("{}::{}", g.platform, g.app_id);
            *id_counts.entry(key).or_insert(0) += 1;
        }
    }
    for g in &mut games {
        let key = format!("{}::{}", g.platform, g.app_id);
        if id_counts.get(&key).copied().unwrap_or(0) > 1 {
            g.is_duplicate = true;
            g.note = Some(
                "检测到此游戏在多个磁盘分区存在重复安装目录！请确认当前运行的版本后清理旧副本。".to_string(),
            );
        }
    }

    games.sort_by(|a, b| {
        let total_a = a.size_bytes + a.workshop_bytes + a.shadercache_bytes;
        let total_b = b.size_bytes + b.workshop_bytes + b.shadercache_bytes;
        total_b.cmp(&total_a)
    });

    // SteamCleaner-inspired scan: detect redundant post-install redistributable installers (_CommonRedist, DirectX, vcredist, etc.)
    let redist_rel_paths = [
        "_CommonRedist",
        "Redist",
        "redist",
        "__Installer\\vc",
        "__Installer\\directx",
        "DirectX",
        "vcredist",
        "DotNet",
    ];
    let mut redist_seen: HashSet<String> = HashSet::new();
    for g in &games {
        let base = Path::new(&g.install_path);
        if !base.exists() || !base.is_dir() {
            continue;
        }
        let gname = g.chinese_name.as_deref().unwrap_or(&g.name);
        for rel in redist_rel_paths {
            let cand = base.join(rel);
            if cand.exists() && cand.is_dir() && !is_reparse_point(&cand) {
                let norm = normalize_lower(&cand);
                if redist_seen.insert(norm) {
                    let (sz, cnt) = dir_size_and_count(&cand);
                    if sz >= 2 * 1024 * 1024 {
                        caches.push(GameCacheEntry {
                            platform: g.platform.clone(),
                            label: format!("{} · 冗余运行库安装包 ({})", gname, rel),
                            path: cand.to_string_lossy().to_string(),
                            size_bytes: sz,
                            file_count: cnt,
                        });
                    }
                }
            }
        }
    }

    caches.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));

    let clip_groups = scan_all_game_clips(steam_root.as_ref());

    let total_game_bytes: u64 = games
        .iter()
        .map(|g| g.size_bytes + g.workshop_bytes + g.shadercache_bytes)
        .sum();
    let total_clip_bytes: u64 = clip_groups.iter().map(|c| c.total_bytes).sum();
    let total_cache_bytes: u64 = caches.iter().map(|c| c.size_bytes).sum();

    GameSpaceReport {
        games,
        platform_caches: caches,
        clip_groups,
        custom_clip_dirs: load_custom_clip_dirs(),
        total_game_bytes,
        total_clip_bytes,
        total_cache_bytes,
        duration_ms: start.elapsed().as_millis() as u64,
    }
}

/// Deletes selected game highlight videos / screenshots / replays safely.
pub fn delete_game_clips(paths: Vec<String>, use_recycle_bin: bool) -> Result<String, String> {
    if paths.is_empty() {
        return Err("请先勾选要删除的游戏录制或精彩时刻文件".to_string());
    }
    let mut deleted = 0usize;
    let mut reclaimed = 0u64;
    let mut errs = Vec::new();
    let mut touched_parents: HashSet<PathBuf> = HashSet::new();

    for raw in paths {
        let p = PathBuf::from(&raw);
        if !p.exists() {
            continue;
        }
        let sz = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
        if let Some(parent) = p.parent() {
            touched_parents.insert(parent.to_path_buf());
        }
        match safe_delete_path(&p, use_recycle_bin) {
            Ok(()) => {
                deleted += 1;
                reclaimed = reclaimed.saturating_add(sz);
            }
            Err(e) => errs.push(format!("{}: {}", raw, e)),
        }
    }

    // Clean up now-empty match clip folders gently (only removes if strictly empty)
    for parent in touched_parents {
        let _ = fs::remove_dir(&parent);
    }

    let mode = if use_recycle_bin {
        "移入回收站"
    } else {
        "直接彻底删除"
    };
    let msg = if errs.is_empty() {
        format!(
            "已将 {} 个游戏精彩时刻/录制文件{}，释放 {:.1} MB",
            deleted,
            mode,
            reclaimed as f64 / (1024.0 * 1024.0)
        )
    } else {
        format!(
            "已{} {} 个文件（释放 {:.1} MB），跳过 {} 项：{}",
            mode,
            deleted,
            reclaimed as f64 / (1024.0 * 1024.0),
            errs.len(),
            errs.iter().take(2).cloned().collect::<Vec<_>>().join("；")
        )
    };

    append_audit("games", "delete_clips", &msg, reclaimed, errs.is_empty());
    Ok(msg)
}

/// Safely deletes a game cache folder (shadercache, workshop, downloading) or a confirmed game folder.
pub fn delete_game_target(
    target_path: String,
    label: String,
    use_recycle_bin: bool,
) -> Result<String, String> {
    let p = PathBuf::from(&target_path);
    if !p.exists() {
        return Err("目标路径已不存在".to_string());
    }
    let (sz, _) = dir_size_and_count(&p);
    safe_delete_path(&p, use_recycle_bin)?;
    let mode = if use_recycle_bin {
        "移入回收站"
    } else {
        "直接删除"
    };
    let msg = format!(
        "已将「{}」{}，释放 {:.1} MB",
        label,
        mode,
        sz as f64 / (1024.0 * 1024.0)
    );
    append_audit("games", "delete_target", &msg, sz, true);
    Ok(msg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_steam_vdf_lines_correctly() {
        let sample = r#"
        "AppState"
        {
            "appid"     "730"
            "name"      "Counter-Strike 2"
            "installdir" "Counter-Strike Global Offensive"
            "SizeOnDisk" "73963861286"
        }
        "#;
        let kv = parse_vdf_kv(sample);
        assert_eq!(kv.get("appid").map(|s| s.as_str()), Some("730"));
        assert_eq!(kv.get("name").map(|s| s.as_str()), Some("Counter-Strike 2"));
        assert_eq!(steam_chinese_name("730"), Some("反恐精英 2 (CS2)"));
        assert_eq!(wegame_game_name_by_id("2001715"), Some("无畏契约 (VALORANT)"));
        assert_eq!(wegame_game_name_by_id("2001918"), Some("三角洲行动 (Delta Force)"));
    }
}
