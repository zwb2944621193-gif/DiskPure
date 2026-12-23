use crate::models::{DirNode, ExtensionStat, LargeFileEntry, SpaceAnalysisResult};
use chrono::{DateTime, Local};
use rayon::prelude::*;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Instant, SystemTime};
use windows::core::PCWSTR;
use windows::Win32::Storage::FileSystem::{
    FindClose, FindExInfoBasic, FindExSearchNameMatch, FindFirstFileExW, FindNextFileW,
    FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FIND_FIRST_EX_LARGE_FETCH,
    WIN32_FIND_DATAW,
};

struct RawNode {
    name: String,
    path: String,
    size_bytes: u64,
    file_count: u64,
    dir_count: u64,
    is_dir: bool,
    children: Vec<RawNode>,
}

struct SharedCollector {
    top_files: Vec<LargeFileEntry>,
    extensions: HashMap<String, (u64, u64)>,
}

fn filetime_to_string(low: u32, high: u32) -> String {
    let ticks = ((high as u64) << 32) | (low as u64);
    // Windows FILETIME epoch: 1601-01-01, Unix epoch diff: 11644473600 seconds
    let secs_since_1601 = ticks / 10_000_000;
    if secs_since_1601 < 11_644_473_600 {
        return String::new();
    }
    let unix_secs = secs_since_1601 - 11_644_473_600;
    let st = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(unix_secs);
    let dt: DateTime<Local> = st.into();
    dt.format("%Y-%m-%d %H:%M").to_string()
}

fn wide_name(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

/// Fast parallel Win32 FindFirstFileExW (FIND_FIRST_EX_LARGE_FETCH + FindExInfoBasic) scanner.
/// Automatically skips NTFS reparse points / junctions to avoid double-counting or cycles.
fn scan_dir_fast(
    dir: &Path,
    depth: usize,
    collector: &Mutex<SharedCollector>,
) -> RawNode {
    let dir_str = dir.to_string_lossy().to_string();
    let dir_name = dir
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| dir_str.clone());

    let pattern = if dir_str.ends_with('\\') {
        format!("{}*", dir_str)
    } else {
        format!("{}\\*", dir_str)
    };
    let wide_pat: Vec<u16> = pattern.encode_utf16().chain(std::iter::once(0)).collect();

    let mut subdirs: Vec<PathBuf> = Vec::new();
    let mut local_files: Vec<RawNode> = Vec::new();
    let mut local_ext: HashMap<String, (u64, u64)> = HashMap::new();
    let mut local_large: Vec<LargeFileEntry> = Vec::new();
    let mut direct_bytes = 0u64;
    let mut direct_files = 0u64;

    unsafe {
        let mut data = WIN32_FIND_DATAW::default();
        if let Ok(handle) = FindFirstFileExW(
            PCWSTR(wide_pat.as_ptr()),
            FindExInfoBasic,
            &mut data as *mut _ as *mut _,
            FindExSearchNameMatch,
            None,
            FIND_FIRST_EX_LARGE_FETCH,
        ) {
            loop {
                let name = wide_name(&data.cFileName);
                if name != "." && name != ".." {
                    let attrs = data.dwFileAttributes;
                    let is_reparse = (attrs & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0;
                    let is_dir = (attrs & FILE_ATTRIBUTE_DIRECTORY.0) != 0;

                    if !is_reparse {
                        let child_path = dir.join(&name);
                        if is_dir {
                            subdirs.push(child_path);
                        } else {
                            let sz = ((data.nFileSizeHigh as u64) << 32) | (data.nFileSizeLow as u64);
                            direct_bytes = direct_bytes.saturating_add(sz);
                            direct_files += 1;

                            let ext = Path::new(&name)
                                .extension()
                                .and_then(|e| e.to_str())
                                .map(|s| format!(".{}", s.to_ascii_lowercase()))
                                .unwrap_or_else(|| "(无扩展名)".to_string());
                            let entry = local_ext.entry(ext.clone()).or_insert((0, 0));
                            entry.0 = entry.0.saturating_add(sz);
                            entry.1 += 1;

                            // Track files >= 10 MB for Top 100 list (or >= 1 MB for smaller subtrees)
                            if sz >= 10 * 1024 * 1024 || (depth <= 2 && sz >= 1024 * 1024) {
                                local_large.push(LargeFileEntry {
                                    name: name.clone(),
                                    path: child_path.to_string_lossy().to_string(),
                                    extension: ext,
                                    size_bytes: sz,
                                    modified: filetime_to_string(
                                        data.ftLastWriteTime.dwLowDateTime,
                                        data.ftLastWriteTime.dwHighDateTime,
                                    ),
                                });
                            }

                            if depth < 4 && sz >= 1024 * 1024 {
                                local_files.push(RawNode {
                                    name,
                                    path: child_path.to_string_lossy().to_string(),
                                    size_bytes: sz,
                                    file_count: 1,
                                    dir_count: 0,
                                    is_dir: false,
                                    children: Vec::new(),
                                });
                            }
                        }
                    }
                }
                if FindNextFileW(handle, &mut data).is_err() {
                    break;
                }
            }
            let _ = FindClose(handle);
        }
    }

    // Merge local stats into shared collector
    if !local_ext.is_empty() || !local_large.is_empty() {
        if let Ok(mut guard) = collector.lock() {
            for (k, (sz, cnt)) in local_ext {
                let e = guard.extensions.entry(k).or_insert((0, 0));
                e.0 = e.0.saturating_add(sz);
                e.1 += cnt;
            }
            if !local_large.is_empty() {
                guard.top_files.extend(local_large);
                if guard.top_files.len() > 400 {
                    guard.top_files.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
                    guard.top_files.truncate(120);
                }
            }
        }
    }

    // Parallelize upper levels with rayon for blazing multi-core SSD throughput
    let child_dirs: Vec<RawNode> = if depth < 2 && subdirs.len() > 1 {
        subdirs
            .par_iter()
            .map(|sd| scan_dir_fast(sd, depth + 1, collector))
            .collect()
    } else {
        subdirs
            .iter()
            .map(|sd| scan_dir_fast(sd, depth + 1, collector))
            .collect()
    };

    let mut total_bytes = direct_bytes;
    let mut total_files = direct_files;
    let mut total_dirs = child_dirs.len() as u64;

    for cd in &child_dirs {
        total_bytes = total_bytes.saturating_add(cd.size_bytes);
        total_files = total_files.saturating_add(cd.file_count);
        total_dirs = total_dirs.saturating_add(cd.dir_count);
    }

    let mut kept_children = Vec::new();
    if depth < 4 {
        kept_children.extend(child_dirs);
        kept_children.extend(local_files);
        kept_children.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
        let max_children = match depth {
            0 => 40,
            1 => 25,
            2 => 15,
            _ => 10,
        };
        kept_children.truncate(max_children);
    }

    RawNode {
        name: dir_name,
        path: dir_str,
        size_bytes: total_bytes,
        file_count: total_files,
        dir_count: total_dirs,
        is_dir: true,
        children: kept_children,
    }
}

fn to_dir_node(raw: RawNode) -> DirNode {
    DirNode {
        name: raw.name,
        path: raw.path,
        size_bytes: raw.size_bytes,
        file_count: raw.file_count,
        dir_count: raw.dir_count,
        is_dir: raw.is_dir,
        children: raw.children.into_iter().map(to_dir_node).collect(),
    }
}

pub fn analyze_space(root_path: &str) -> Result<SpaceAnalysisResult, String> {
    let path = PathBuf::from(root_path);
    if !path.exists() {
        return Err(format!("路径不存在: {}", root_path));
    }
    let start = Instant::now();
    let collector = Mutex::new(SharedCollector {
        top_files: Vec::new(),
        extensions: HashMap::new(),
    });

    let root_node = scan_dir_fast(&path, 0, &collector);
    let duration_ms = start.elapsed().as_millis() as u64;

    let mut guard = collector.into_inner().map_err(|e| e.to_string())?;
    guard.top_files.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    guard.top_files.truncate(100);

    let mut extensions: Vec<ExtensionStat> = guard
        .extensions
        .into_iter()
        .map(|(extension, (total_bytes, file_count))| ExtensionStat {
            extension,
            total_bytes,
            file_count,
        })
        .collect();
    extensions.sort_by(|a, b| b.total_bytes.cmp(&a.total_bytes));
    extensions.truncate(20);

    let total_bytes = root_node.size_bytes;
    let total_files = root_node.file_count;
    let total_dirs = root_node.dir_count;

    Ok(SpaceAnalysisResult {
        root_path: root_path.to_string(),
        engine_used: "Win32 LargeFetch 多核并行引擎（自动跳过联接点）".to_string(),
        total_bytes,
        total_files,
        total_dirs,
        duration_ms,
        tree: to_dir_node(root_node),
        top_files: guard.top_files,
        extensions,
    })
}
