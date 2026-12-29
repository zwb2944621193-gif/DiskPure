export interface DriveInfo {
  letter: string;
  label: string;
  file_system: string;
  total_bytes: number;
  free_bytes: number;
  used_bytes: number;
  is_system_drive: boolean;
  drive_type: string;
}

export interface SystemOverview {
  is_admin: boolean;
  drives: DriveInfo[];
  total_reclaimed_bytes: number;
  total_clean_runs: number;
  active_migrations: number;
  log_path: string;
}

export interface RuleTarget {
  path: string;
  glob_pattern?: string | null;
  dirs_only: boolean;
  files_only: boolean;
  exclude_names: string[];
}

export interface CleanRule {
  id: string;
  name: string;
  category: "system" | "browser" | "office_im" | "developer" | "gpu_media" | "legacy_backup" | string;
  risk: "safe" | "recommended" | "advanced" | string;
  default_checked: boolean;
  description: string;
  warning?: string | null;
  action: string;
  targets: RuleTarget[];
}

export interface ScannedTargetHit {
  path: string;
  size_bytes: number;
  file_count: number;
}

export interface RuleScanResult {
  rule: CleanRule;
  total_bytes: number;
  file_count: number;
  hits: ScannedTargetHit[];
  note?: string | null;
}

export interface CleanFailure {
  path: string;
  reason: string;
}

export interface RuleCleanSummary {
  rule_id: string;
  rule_name: string;
  reclaimed_bytes: number;
  deleted_files: number;
  message: string;
}

export interface CleanExecutionReport {
  reclaimed_bytes: number;
  deleted_files: number;
  failed_count: number;
  used_recycle_bin: boolean;
  rule_summaries: RuleCleanSummary[];
  failures: CleanFailure[];
  duration_ms: number;
}

export interface DirNode {
  name: string;
  path: string;
  size_bytes: number;
  file_count: number;
  dir_count: number;
  is_dir: boolean;
  children: DirNode[];
}

export interface LargeFileEntry {
  name: string;
  path: string;
  extension: string;
  size_bytes: number;
  modified: string;
}

export interface ExtensionStat {
  extension: string;
  total_bytes: number;
  file_count: number;
}

export interface SpaceAnalysisResult {
  root_path: string;
  engine_used: string;
  total_bytes: number;
  total_files: number;
  total_dirs: number;
  duration_ms: number;
  tree: DirNode;
  top_files: LargeFileEntry[];
  extensions: ExtensionStat[];
}

export interface MigrationPreflight {
  can_migrate: boolean;
  blockers: string[];
  warnings: string[];
  source_bytes: number;
  source_files: number;
  target_free_bytes: number;
  suggested_dest_path: string;
}

export interface MigrationRecord {
  id: string;
  source_path: string;
  target_path: string;
  moved_bytes: number;
  file_count: number;
  created_at: string;
  status: "active" | "restored" | "broken" | string;
  backup_path?: string | null;
}

export interface LockingProcess {
  pid: number;
  name: string;
  app_name: string;
  exe_path: string;
  app_type: string;
  is_critical_system: boolean;
  can_terminate_safely: boolean;
}

export interface LockInspectResult {
  target_path: string;
  exists: boolean;
  is_dir: boolean;
  is_protected: boolean;
  protect_reason?: string | null;
  processes: LockingProcess[];
}

export interface InstalledApp {
  id: string;
  name: string;
  publisher: string;
  version: string;
  install_date: string;
  install_location: string;
  uninstall_string: string;
  quiet_uninstall_string: string;
  estimated_size_bytes: number;
  source: string;
  registry_key: string;
  is_broken?: boolean;
  package_full_name?: string | null;
}

export interface LeftoverItem {
  kind: "directory" | "file" | "registry" | string;
  path: string;
  size_bytes: number;
  confidence: "high" | "medium" | string;
  reason: string;
}

export interface OrphanAppLeftover {
  name: string;
  path: string;
  location_label: string;
  size_bytes: number;
  file_count: number;
  last_modified: string;
  inactive_days: number;
  has_executables: boolean;
  confidence: "high" | "medium" | string;
  reason: string;
}

export interface OrphanLeftoverReport {
  items: OrphanAppLeftover[];
  total_bytes: number;
  high_confidence_bytes: number;
  duration_ms: number;
}

export interface AuditEntry {
  timestamp: string;
  module: string;
  action: string;
  summary: string;
  bytes_affected: number;
  success: boolean;
}

export interface AiProjectItem {
  path: string;
  name: string;
  created_at: string;
  modified_at: string;
  total_bytes: number;
  reclaimable_bytes: number;
  file_count: number;
  summary: string;
  tech_tags: string[];
  cleanable_subdirs: string[];
  has_model_weights: boolean;
  is_ai_ecosystem: boolean;
  drive_letter: string;
}

export interface AiProjectGroup {
  group_id: string;
  project_name: string;
  category: "project" | "ai_tool_cache" | "model_store" | string;
  created_at: string;
  modified_at: string;
  total_bytes: number;
  reclaimable_bytes: number;
  total_files: number;
  summary: string;
  tech_tags: string[];
  items: AiProjectItem[];
}

export interface DeletedSessionFinding {
  id: string;
  kind: "deleted_project" | "deleted_worktree" | "deleted_brain" | "orphan_claude_session" | string;
  tool_name: string;
  title: string;
  path: string;
  size_bytes: number;
  file_count: number;
  created_at: string;
  deleted_at: string;
  reason: string;
}

export interface SupersededFileFinding {
  id: string;
  project_name: string;
  name: string;
  path: string;
  is_dir: boolean;
  size_bytes: number;
  modified_at: string;
  category: "older_version" | "backup_archive" | "temp_artifact" | "abandoned_draft" | string;
  replaced_by?: string | null;
  reason: string;
}

export interface AiScanReport {
  groups: AiProjectGroup[];
  total_bytes: number;
  total_reclaimable_bytes: number;
  deleted_sessions: DeletedSessionFinding[];
  superseded_files: SupersededFileFinding[];
  deleted_sessions_bytes: number;
  superseded_files_bytes: number;
  scanned_roots: string[];
  duration_ms: number;
}

export interface AiCleanResult {
  reclaimed_bytes: number;
  removed_count: number;
  failed_count: number;
  message: string;
  failures: string[];
}

export interface ScatterEntry {
  path: string;
  name: string;
  is_dir: boolean;
  size_bytes: number;
  created_at: string;
  product_name: string;
  company_name: string;
  match_reason: string;
}

export interface ScatterShortcutRef {
  lnk_path: string;
  shortcut_name: string;
  target_path: string;
}

export interface ScatterAppGroup {
  group_id: string;
  app_name: string;
  publisher: string;
  confidence: "high" | "medium" | "unclassified" | string;
  created_at: string;
  total_bytes: number;
  suggested_folder: string;
  uninstall_string?: string | null;
  registry_matched: boolean;
  risk_note: string;
  shortcuts: ScatterShortcutRef[];
  entries: ScatterEntry[];
}

export interface ScatterScanReport {
  root_path: string;
  total_scattered_items: number;
  total_scattered_bytes: number;
  groups: ScatterAppGroup[];
  duration_ms: number;
}

export interface MovedEntryPair {
  original_path: string;
  new_path: string;
}

export interface UpdatedShortcutPair {
  lnk_path: string;
  old_target: string;
  new_target: string;
  old_working_dir: string;
  new_working_dir: string;
}

export interface ScatterOrganizeRecord {
  id: string;
  app_name: string;
  root_path: string;
  target_dir: string;
  created_at: string;
  status: "organized" | "restored" | string;
  moved_bytes: number;
  moved_entries: MovedEntryPair[];
  updated_shortcuts: UpdatedShortcutPair[];
}

export interface GameEntry {
  id: string;
  platform: "Steam" | "WeGame" | string;
  app_id: string;
  name: string;
  chinese_name?: string | null;
  install_path: string;
  library_root: string;
  size_bytes: number;
  workshop_bytes: number;
  workshop_path?: string | null;
  shadercache_bytes: number;
  shadercache_path?: string | null;
  last_updated: string;
  is_duplicate: boolean;
  is_orphan: boolean;
  note?: string | null;
}

export interface GameCacheEntry {
  platform: string;
  label: string;
  path: string;
  size_bytes: number;
  file_count: number;
}

export interface GameClipItem {
  path: string;
  file_name: string;
  source: string;
  game_label: string;
  media_kind: "video" | "screenshot" | "replay" | string;
  size_bytes: number;
  created_at: string;
  age_days: number;
}

export interface GameClipGroup {
  source: string;
  game_label: string;
  root_dir: string;
  total_bytes: number;
  clip_count: number;
  is_valorant_moment: boolean;
  clips: GameClipItem[];
}

export interface GameSpaceReport {
  games: GameEntry[];
  platform_caches: GameCacheEntry[];
  clip_groups: GameClipGroup[];
  custom_clip_dirs: string[];
  total_game_bytes: number;
  total_clip_bytes: number;
  total_cache_bytes: number;
  duration_ms: number;
}

export interface QuarantineItem {
  id: string;
  module: string;
  original_path: string;
  staged_path: string;
  is_dir: boolean;
  size_bytes: number;
  created_at: string;
  reason: string;
}

export interface CompressionStats {
  target_path: string;
  logical_bytes: number;
  on_disk_bytes: number;
  saved_bytes: number;
  ratio_percent: number;
  file_count: number;
  algorithm: string;
  duration_ms: number;
  message: string;
}

export interface DuplicateFileItem {
  path: string;
  name: string;
  size_bytes: number;
  modified_at: string;
  recommended_keep: boolean;
}

export interface DuplicateGroup {
  hash: string;
  size_bytes: number;
  reclaimable_bytes: number;
  files: DuplicateFileItem[];
}

export interface DuplicateScanReport {
  root_paths: string[];
  min_size_mb: number;
  groups: DuplicateGroup[];
  total_duplicate_files: number;
  total_reclaimable_bytes: number;
  scanned_files: number;
  duration_ms: number;
}

export interface VirtualDiskItem {
  label: string;
  kind: string;
  path: string;
  size_bytes: number;
  modified_at: string;
}

export type PageTab =
  | "cleaner"
  | "ai_projects"
  | "scatter"
  | "games"
  | "toolbox"
  | "analyzer"
  | "mover"
  | "unlocker"
  | "uninstaller"
  | "audit";
