use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveInfo {
    pub letter: String,
    pub label: String,
    pub file_system: String,
    pub total_bytes: u64,
    pub free_bytes: u64,
    pub used_bytes: u64,
    pub is_system_drive: bool,
    pub drive_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemOverview {
    pub is_admin: bool,
    pub drives: Vec<DriveInfo>,
    pub total_reclaimed_bytes: u64,
    pub total_clean_runs: usize,
    pub active_migrations: usize,
    pub log_path: String,
}

// ---------------- Cleaner Models ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleTarget {
    pub path: String,
    #[serde(default)]
    pub glob_pattern: Option<String>,
    #[serde(default)]
    pub dirs_only: bool,
    #[serde(default)]
    pub files_only: bool,
    #[serde(default)]
    pub exclude_names: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanRule {
    pub id: String,
    pub name: String,
    pub category: String, // system | browser | office_im | developer | gpu_media | legacy_backup
    pub risk: String,     // safe | recommended | advanced
    pub default_checked: bool,
    pub description: String,
    #[serde(default)]
    pub warning: Option<String>,
    #[serde(default = "default_action")]
    pub action: String, // files | recycle_bin | dism_component_cleanup
    #[serde(default)]
    pub detect_paths: Vec<String>, // Winapp2-inspired pre-detection: skip scanning if none exist
    #[serde(default)]
    pub targets: Vec<RuleTarget>,
}

fn default_action() -> String {
    "files".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScannedTargetHit {
    pub path: String,
    pub size_bytes: u64,
    pub file_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleScanResult {
    pub rule: CleanRule,
    pub total_bytes: u64,
    pub file_count: u64,
    pub hits: Vec<ScannedTargetHit>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanFailure {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanExecutionReport {
    pub reclaimed_bytes: u64,
    pub deleted_files: u64,
    pub failed_count: u64,
    pub used_recycle_bin: bool,
    pub rule_summaries: Vec<RuleCleanSummary>,
    pub failures: Vec<CleanFailure>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleCleanSummary {
    pub rule_id: String,
    pub rule_name: String,
    pub reclaimed_bytes: u64,
    pub deleted_files: u64,
    pub message: String,
}

// ---------------- Space Analyzer Models ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirNode {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub file_count: u64,
    pub dir_count: u64,
    pub is_dir: bool,
    pub children: Vec<DirNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LargeFileEntry {
    pub name: String,
    pub path: String,
    pub extension: String,
    pub size_bytes: u64,
    pub modified: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtensionStat {
    pub extension: String,
    pub total_bytes: u64,
    pub file_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpaceAnalysisResult {
    pub root_path: String,
    pub engine_used: String, // "NTFS MFT + Parallel" or "Parallel Walk"
    pub total_bytes: u64,
    pub total_files: u64,
    pub total_dirs: u64,
    pub duration_ms: u64,
    pub tree: DirNode,
    pub top_files: Vec<LargeFileEntry>,
    pub extensions: Vec<ExtensionStat>,
}

// ---------------- Folder Mover Models ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MigrationPreflight {
    pub can_migrate: bool,
    pub blockers: Vec<String>,
    pub warnings: Vec<String>,
    pub source_bytes: u64,
    pub source_files: u64,
    pub target_free_bytes: u64,
    pub suggested_dest_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MigrationRecord {
    pub id: String,
    pub source_path: String,
    pub target_path: String,
    pub moved_bytes: u64,
    pub file_count: u64,
    pub created_at: String,
    pub status: String, // "active" | "restored" | "broken"
    pub backup_path: Option<String>,
}

// ---------------- Unlocker Models ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LockingProcess {
    pub pid: u32,
    pub name: String,
    pub app_name: String,
    pub exe_path: String,
    pub app_type: String,
    pub is_critical_system: bool,
    pub can_terminate_safely: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LockInspectResult {
    pub target_path: String,
    pub exists: bool,
    pub is_dir: bool,
    pub is_protected: bool,
    pub protect_reason: Option<String>,
    pub processes: Vec<LockingProcess>,
}

// ---------------- Uninstaller Models ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstalledApp {
    pub id: String,
    pub name: String,
    pub publisher: String,
    pub version: String,
    pub install_date: String,
    pub install_location: String,
    pub uninstall_string: String,
    pub quiet_uninstall_string: String,
    pub estimated_size_bytes: u64,
    pub source: String, // "Win32" | "Win32 (x86)" | "用户安装" | "Store (UWP)"
    pub registry_key: String,
    #[serde(default)]
    pub is_broken: bool,
    #[serde(default)]
    pub package_full_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeftoverItem {
    pub kind: String, // "directory" | "file" | "registry"
    pub path: String,
    pub size_bytes: u64,
    pub confidence: String, // "high" | "medium"
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrphanAppLeftover {
    pub name: String,
    pub path: String,
    pub location_label: String,
    pub size_bytes: u64,
    pub file_count: u64,
    pub last_modified: String,
    pub inactive_days: i64,
    pub has_executables: bool,
    pub confidence: String, // "high" | "medium"
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrphanLeftoverReport {
    pub items: Vec<OrphanAppLeftover>,
    pub total_bytes: u64,
    pub high_confidence_bytes: u64,
    pub duration_ms: u64,
}

// ---------------- Audit Log ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEntry {
    pub timestamp: String,
    pub module: String,
    pub action: String,
    pub summary: String,
    pub bytes_affected: u64,
    pub success: bool,
}

// ---------------- AI Projects Cleaner Models ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiProjectItem {
    pub path: String,
    pub name: String,
    pub created_at: String,
    pub modified_at: String,
    pub total_bytes: u64,
    pub reclaimable_bytes: u64,
    pub file_count: u64,
    pub summary: String,
    pub tech_tags: Vec<String>,
    pub cleanable_subdirs: Vec<String>,
    pub has_model_weights: bool,
    pub is_ai_ecosystem: bool,
    pub drive_letter: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiProjectGroup {
    pub group_id: String,
    pub project_name: String,
    pub category: String, // "project" | "ai_tool_cache" | "model_store"
    pub created_at: String,
    pub modified_at: String,
    pub total_bytes: u64,
    pub reclaimable_bytes: u64,
    pub total_files: u64,
    pub summary: String,
    pub tech_tags: Vec<String>,
    pub items: Vec<AiProjectItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeletedSessionFinding {
    pub id: String,
    pub kind: String,      // "deleted_project" | "deleted_worktree" | "deleted_brain" | "orphan_claude_session"
    pub tool_name: String, // "T3 Code" | "Antigravity" | "Claude Code"
    pub title: String,
    pub path: String,
    pub size_bytes: u64,
    pub file_count: u64,
    pub created_at: String,
    pub deleted_at: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SupersededFileFinding {
    pub id: String,
    pub project_name: String,
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub modified_at: String,
    pub category: String, // "older_version" | "backup_archive" | "temp_artifact" | "abandoned_draft"
    pub replaced_by: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiScanReport {
    pub groups: Vec<AiProjectGroup>,
    pub total_bytes: u64,
    pub total_reclaimable_bytes: u64,
    pub deleted_sessions: Vec<DeletedSessionFinding>,
    pub superseded_files: Vec<SupersededFileFinding>,
    pub deleted_sessions_bytes: u64,
    pub superseded_files_bytes: u64,
    pub scanned_roots: Vec<String>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiCleanResult {
    pub reclaimed_bytes: u64,
    pub removed_count: usize,
    pub failed_count: usize,
    pub message: String,
    pub failures: Vec<String>,
}

// ---------------- Scattered Software Organizer Models ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScatterEntry {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub created_at: String,
    pub product_name: String,
    pub company_name: String,
    pub match_reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScatterShortcutRef {
    pub lnk_path: String,
    pub shortcut_name: String,
    pub target_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScatterAppGroup {
    pub group_id: String,
    pub app_name: String,
    pub publisher: String,
    pub confidence: String, // "high" | "medium" | "unclassified"
    pub created_at: String,
    pub total_bytes: u64,
    pub suggested_folder: String,
    pub uninstall_string: Option<String>,
    pub registry_matched: bool,
    pub risk_note: String,
    pub shortcuts: Vec<ScatterShortcutRef>,
    pub entries: Vec<ScatterEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScatterScanReport {
    pub root_path: String,
    pub total_scattered_items: usize,
    pub total_scattered_bytes: u64,
    pub groups: Vec<ScatterAppGroup>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MovedEntryPair {
    pub original_path: String,
    pub new_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdatedShortcutPair {
    pub lnk_path: String,
    pub old_target: String,
    pub new_target: String,
    pub old_working_dir: String,
    pub new_working_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScatterOrganizeRecord {
    pub id: String,
    pub app_name: String,
    pub root_path: String,
    pub target_dir: String,
    pub created_at: String,
    pub status: String, // "organized" | "restored"
    pub moved_bytes: u64,
    pub moved_entries: Vec<MovedEntryPair>,
    pub updated_shortcuts: Vec<UpdatedShortcutPair>,
}

// ---------------- Games & Highlights Models ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GameEntry {
    pub id: String,
    pub platform: String, // "Steam" | "WeGame"
    pub app_id: String,
    pub name: String,
    pub chinese_name: Option<String>,
    pub install_path: String,
    pub library_root: String,
    pub size_bytes: u64,
    pub workshop_bytes: u64,
    pub workshop_path: Option<String>,
    pub shadercache_bytes: u64,
    pub shadercache_path: Option<String>,
    pub last_updated: String,
    pub is_duplicate: bool,
    pub is_orphan: bool,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GameCacheEntry {
    pub platform: String,
    pub label: String,
    pub path: String,
    pub size_bytes: u64,
    pub file_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GameClipItem {
    pub path: String,
    pub file_name: String,
    pub source: String,     // e.g. "无畏时刻 / 无畏契约", "三角洲行动录制", "NVIDIA ShadowPlay", "Xbox Game Bar"
    pub game_label: String, // 具体游戏标注
    pub media_kind: String, // "video" | "screenshot" | "replay"
    pub size_bytes: u64,
    pub created_at: String,
    pub age_days: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GameClipGroup {
    pub source: String,
    pub game_label: String,
    pub root_dir: String,
    pub total_bytes: u64,
    pub clip_count: usize,
    pub is_valorant_moment: bool,
    pub clips: Vec<GameClipItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GameSpaceReport {
    pub games: Vec<GameEntry>,
    pub platform_caches: Vec<GameCacheEntry>,
    pub clip_groups: Vec<GameClipGroup>,
    pub custom_clip_dirs: Vec<String>,
    pub total_game_bytes: u64,
    pub total_clip_bytes: u64,
    pub total_cache_bytes: u64,
    pub duration_ms: u64,
}

// ---------------- Quarantine (Reversible Safe Staging) ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuarantineItem {
    pub id: String,
    pub module: String,
    pub original_path: String,
    pub staged_path: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub created_at: String,
    pub reason: String,
}

// ---------------- Toolbox: NTFS Compression, Exact Duplicates, WSL/Docker VHDX ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompressionStats {
    pub target_path: String,
    pub logical_bytes: u64,
    pub on_disk_bytes: u64,
    pub saved_bytes: u64,
    pub ratio_percent: f64,
    pub file_count: u64,
    pub algorithm: String,
    pub duration_ms: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateFileItem {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
    pub modified_at: String,
    pub recommended_keep: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateGroup {
    pub hash: String,
    pub size_bytes: u64,
    pub reclaimable_bytes: u64,
    pub files: Vec<DuplicateFileItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateScanReport {
    pub root_paths: Vec<String>,
    pub min_size_mb: u64,
    pub groups: Vec<DuplicateGroup>,
    pub total_duplicate_files: usize,
    pub total_reclaimable_bytes: u64,
    pub scanned_files: u64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VirtualDiskItem {
    pub label: String,
    pub kind: String, // "WSL2" | "Docker" | "VHDX"
    pub path: String,
    pub size_bytes: u64,
    pub modified_at: String,
}
