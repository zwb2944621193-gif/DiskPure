mod ai_projects;
mod analyzer;
mod cleaner;
mod games;
mod models;
mod mover;
mod quarantine;
mod safety;
mod scatter;
mod toolbox;
mod uninstaller;
mod unlocker;

use models::{
    AiCleanResult, AiScanReport, AuditEntry, CleanExecutionReport, CleanRule, CompressionStats,
    DuplicateScanReport, GameSpaceReport, InstalledApp, LeftoverItem, LockInspectResult,
    MigrationPreflight, MigrationRecord, OrphanLeftoverReport, QuarantineItem, RuleScanResult,
    ScatterOrganizeRecord, ScatterScanReport, SpaceAnalysisResult, SystemOverview, VirtualDiskItem,
};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;

const CREATE_NO_WINDOW: u32 = 0x08000000;

#[tauri::command]
async fn get_system_overview() -> Result<SystemOverview, String> {
    tokio::task::spawn_blocking(|| {
        let is_admin = safety::is_elevated();
        let drives = safety::list_drives();
        let (total_reclaimed_bytes, total_clean_runs) = safety::audit_totals();
        let active_migrations = mover::load_migrations()
            .into_iter()
            .filter(|m| m.status == "active")
            .count();
        let log_path = safety::audit_log_file().to_string_lossy().to_string();
        SystemOverview {
            is_admin,
            drives,
            total_reclaimed_bytes,
            total_clean_runs,
            active_migrations,
            log_path,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_clean_rules() -> Vec<CleanRule> {
    cleaner::load_rules()
}

#[tauri::command]
async fn scan_clean_rules() -> Result<Vec<RuleScanResult>, String> {
    tokio::task::spawn_blocking(cleaner::scan_all_rules)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn execute_clean_rules(
    rule_ids: Vec<String>,
    use_recycle_bin: bool,
) -> Result<CleanExecutionReport, String> {
    tokio::task::spawn_blocking(move || cleaner::execute_clean(rule_ids, use_recycle_bin))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn analyze_disk_space(root_path: String) -> Result<SpaceAnalysisResult, String> {
    tokio::task::spawn_blocking(move || analyzer::analyze_space(&root_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn preflight_folder_migration(
    source_path: String,
    dest_parent_dir: String,
) -> Result<MigrationPreflight, String> {
    tokio::task::spawn_blocking(move || mover::preflight_migration(&source_path, &dest_parent_dir))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn execute_folder_migration(
    source_path: String,
    dest_parent_dir: String,
    keep_backup: bool,
) -> Result<MigrationRecord, String> {
    tokio::task::spawn_blocking(move || {
        mover::execute_migration(&source_path, &dest_parent_dir, keep_backup)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn list_migrations() -> Vec<MigrationRecord> {
    mover::load_migrations()
}

#[tauri::command]
async fn delete_migration_backup(record_id: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || mover::delete_migration_backup(&record_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn restore_folder_migration(record_id: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || mover::restore_migration(&record_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn inspect_file_locks(target_path: String) -> Result<LockInspectResult, String> {
    tokio::task::spawn_blocking(move || unlocker::inspect_target_locks(&target_path))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn terminate_locking_process(pid: u32) -> Result<String, String> {
    unlocker::terminate_non_critical_process(pid)
}

#[tauri::command]
fn delete_file_target(target_path: String, use_recycle_bin: bool) -> Result<String, String> {
    unlocker::delete_unlocked_target(&target_path, use_recycle_bin)
}

#[tauri::command]
fn schedule_delete_on_reboot(target_path: String) -> Result<String, String> {
    unlocker::schedule_delete_on_reboot(&target_path)
}

#[tauri::command]
async fn list_installed_apps() -> Result<Vec<InstalledApp>, String> {
    tokio::task::spawn_blocking(uninstaller::list_installed_apps)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn launch_app_uninstaller(uninstall_string: String, app_name: String) -> Result<String, String> {
    uninstaller::launch_native_uninstaller(&uninstall_string, &app_name)
}

#[tauri::command]
async fn scan_app_leftovers(
    app_name: String,
    publisher: String,
    install_location: String,
) -> Result<Vec<LeftoverItem>, String> {
    tokio::task::spawn_blocking(move || {
        uninstaller::scan_app_leftovers(&app_name, &publisher, &install_location)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn clean_app_leftovers(
    items: Vec<LeftoverItem>,
    use_recycle_bin: bool,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        uninstaller::clean_confirmed_leftovers(items, use_recycle_bin)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn scan_orphan_app_leftovers() -> Result<OrphanLeftoverReport, String> {
    tokio::task::spawn_blocking(uninstaller::scan_orphan_app_leftovers)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn clean_orphan_app_leftovers(
    paths: Vec<String>,
    use_recycle_bin: bool,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        uninstaller::clean_orphan_app_leftovers(paths, use_recycle_bin)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_audit_logs(limit: Option<usize>) -> Vec<AuditEntry> {
    safety::read_audit_logs(limit.unwrap_or(100))
}

// ---------------- AI Projects Commands ----------------

#[tauri::command]
async fn scan_ai_projects() -> Result<AiScanReport, String> {
    tokio::task::spawn_blocking(ai_projects::scan_ai_projects)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn clean_ai_paths(
    paths: Vec<String>,
    mode: String,
    use_recycle_bin: bool,
) -> Result<AiCleanResult, String> {
    tokio::task::spawn_blocking(move || ai_projects::clean_ai_paths(paths, &mode, use_recycle_bin))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_custom_ai_roots() -> Vec<String> {
    ai_projects::load_custom_ai_roots()
}

#[tauri::command]
fn add_custom_ai_root(dir_path: String) -> Result<Vec<String>, String> {
    ai_projects::add_custom_ai_root(&dir_path)
}

#[tauri::command]
fn remove_custom_ai_root(dir_path: String) -> Vec<String> {
    ai_projects::remove_custom_ai_root(&dir_path)
}

// ---------------- Scattered Software Organizer Commands ----------------

#[tauri::command]
async fn scan_scattered_software(root_path: String) -> Result<ScatterScanReport, String> {
    tokio::task::spawn_blocking(move || scatter::scan_scattered_software(&root_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn organize_scatter_entries(
    app_name: String,
    root_path: String,
    target_dir: String,
    entry_paths: Vec<String>,
    update_shortcuts: bool,
) -> Result<ScatterOrganizeRecord, String> {
    tokio::task::spawn_blocking(move || {
        scatter::organize_scatter_entries(
            app_name,
            root_path,
            target_dir,
            entry_paths,
            update_shortcuts,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn list_scatter_records() -> Vec<ScatterOrganizeRecord> {
    scatter::load_scatter_records()
}

#[tauri::command]
async fn restore_scatter_record(record_id: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || scatter::restore_scatter_record(&record_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn delete_scatter_entries(
    entry_paths: Vec<String>,
    use_recycle_bin: bool,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        scatter::delete_scatter_entries(entry_paths, use_recycle_bin)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------- Games & Highlights Commands ----------------

#[tauri::command]
async fn scan_game_space() -> Result<GameSpaceReport, String> {
    tokio::task::spawn_blocking(games::scan_game_space)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn delete_game_clips(
    paths: Vec<String>,
    use_recycle_bin: bool,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || games::delete_game_clips(paths, use_recycle_bin))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn delete_game_target(
    target_path: String,
    label: String,
    use_recycle_bin: bool,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        games::delete_game_target(target_path, label, use_recycle_bin)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn add_custom_clip_dir(dir_path: String) -> Result<Vec<String>, String> {
    games::add_custom_clip_dir(&dir_path)
}

#[tauri::command]
fn remove_custom_clip_dir(dir_path: String) -> Vec<String> {
    games::remove_custom_clip_dir(&dir_path)
}

#[tauri::command]
fn open_file_default(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err("文件不存在".to_string());
    }
    Command::new("cmd.exe")
        .args(["/C", "start", "", &path])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("无法打开文件: {}", e))?;
    Ok(())
}

// ---------------- Custom Rules (Winapp2-inspired) ----------------

#[tauri::command]
fn import_custom_rules(json_path: String) -> Result<String, String> {
    cleaner::import_custom_rules_from_file(&json_path)
}

#[tauri::command]
fn export_rules_template(dest_path: String) -> Result<String, String> {
    cleaner::export_rules_template(&dest_path)
}

// ---------------- Quarantine (Reversible Vault) ----------------

#[tauri::command]
fn list_quarantine_items() -> Vec<QuarantineItem> {
    quarantine::list_quarantine_items()
}

#[tauri::command]
async fn quarantine_paths(
    paths: Vec<String>,
    module: String,
    reason: String,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || quarantine::quarantine_paths(paths, &module, &reason))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn restore_quarantine_item(id: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || quarantine::restore_quarantine_item(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn purge_quarantine_item(id: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || quarantine::purge_quarantine_item(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn purge_all_quarantine() -> Result<String, String> {
    tokio::task::spawn_blocking(quarantine::purge_all_quarantine)
        .await
        .map_err(|e| e.to_string())?
}

// ---------------- Toolbox: Compression, Exact Duplicates, WSL/Docker VHDX ----------------

#[tauri::command]
async fn inspect_folder_compression(target_path: String) -> Result<CompressionStats, String> {
    tokio::task::spawn_blocking(move || toolbox::inspect_folder_compression(&target_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn compress_folder_lossless(
    target_path: String,
    algorithm: String,
) -> Result<CompressionStats, String> {
    tokio::task::spawn_blocking(move || toolbox::compress_folder_lossless(&target_path, &algorithm))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn decompress_folder_lossless(target_path: String) -> Result<CompressionStats, String> {
    tokio::task::spawn_blocking(move || toolbox::decompress_folder_lossless(&target_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn scan_exact_duplicates(
    root_paths: Vec<String>,
    min_size_mb: u64,
    skip_system_and_apps: bool,
) -> Result<DuplicateScanReport, String> {
    tokio::task::spawn_blocking(move || {
        toolbox::scan_exact_duplicates(root_paths, min_size_mb, skip_system_and_apps)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn clean_duplicate_files(paths: Vec<String>, mode: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || toolbox::clean_duplicate_files(paths, &mode))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn scan_virtual_disks() -> Result<Vec<VirtualDiskItem>, String> {
    tokio::task::spawn_blocking(toolbox::scan_virtual_disks)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn compact_virtual_disk(vhdx_path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || toolbox::compact_virtual_disk(&vhdx_path))
        .await
        .map_err(|e| e.to_string())?
}

// ---------------- Enhanced Uninstaller (Store UWP + Broken Entries) ----------------

#[tauri::command]
async fn uninstall_store_app(package_full_name: String, app_name: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        uninstaller::uninstall_store_app(&package_full_name, &app_name)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn remove_broken_uninstall_entry(registry_key: String, app_name: String) -> Result<String, String> {
    uninstaller::remove_broken_uninstall_entry(&registry_key, &app_name)
}

#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err("路径不存在".to_string());
    }
    if p.is_file() {
        Command::new("explorer.exe")
            .arg(format!("/select,{}", path))
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
    } else {
        Command::new("explorer.exe")
            .arg(&path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_system_overview,
            get_clean_rules,
            scan_clean_rules,
            execute_clean_rules,
            analyze_disk_space,
            preflight_folder_migration,
            execute_folder_migration,
            list_migrations,
            delete_migration_backup,
            restore_folder_migration,
            inspect_file_locks,
            terminate_locking_process,
            delete_file_target,
            schedule_delete_on_reboot,
            list_installed_apps,
            launch_app_uninstaller,
            scan_app_leftovers,
            clean_app_leftovers,
            scan_orphan_app_leftovers,
            clean_orphan_app_leftovers,
            get_audit_logs,
            reveal_in_explorer,
            open_file_default,
            scan_ai_projects,
            clean_ai_paths,
            list_custom_ai_roots,
            add_custom_ai_root,
            remove_custom_ai_root,
            scan_scattered_software,
            organize_scatter_entries,
            list_scatter_records,
            restore_scatter_record,
            delete_scatter_entries,
            scan_game_space,
            delete_game_clips,
            delete_game_target,
            add_custom_clip_dir,
            remove_custom_clip_dir,
            import_custom_rules,
            export_rules_template,
            list_quarantine_items,
            quarantine_paths,
            restore_quarantine_item,
            purge_quarantine_item,
            purge_all_quarantine,
            inspect_folder_compression,
            compress_folder_lossless,
            decompress_folder_lossless,
            scan_exact_duplicates,
            clean_duplicate_files,
            scan_virtual_disks,
            compact_virtual_disk,
            uninstall_store_app,
            remove_broken_uninstall_entry,
        ])
        .run(tauri::generate_context!())
        .expect("error while running DiskPure application");
}
