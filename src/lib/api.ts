import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AiCleanResult,
  AiScanReport,
  AuditEntry,
  CleanExecutionReport,
  CleanRule,
  CompressionStats,
  DuplicateScanReport,
  GameSpaceReport,
  InstalledApp,
  LeftoverItem,
  LockInspectResult,
  MigrationPreflight,
  MigrationRecord,
  OrphanLeftoverReport,
  QuarantineItem,
  RuleScanResult,
  ScatterOrganizeRecord,
  ScatterScanReport,
  SpaceAnalysisResult,
  SystemOverview,
  VirtualDiskItem,
} from "../types";

export const api = {
  getSystemOverview: () => invoke<SystemOverview>("get_system_overview"),
  getCleanRules: () => invoke<CleanRule[]>("get_clean_rules"),
  scanCleanRules: () => invoke<RuleScanResult[]>("scan_clean_rules"),
  executeCleanRules: (ruleIds: string[], useRecycleBin: boolean) =>
    invoke<CleanExecutionReport>("execute_clean_rules", {
      ruleIds,
      useRecycleBin,
    }),
  analyzeDiskSpace: (rootPath: string) =>
    invoke<SpaceAnalysisResult>("analyze_disk_space", { rootPath }),
  preflightFolderMigration: (sourcePath: string, destParentDir: string) =>
    invoke<MigrationPreflight>("preflight_folder_migration", {
      sourcePath,
      destParentDir,
    }),
  executeFolderMigration: (
    sourcePath: string,
    destParentDir: string,
    keepBackup: boolean
  ) =>
    invoke<MigrationRecord>("execute_folder_migration", {
      sourcePath,
      destParentDir,
      keepBackup,
    }),
  listMigrations: () => invoke<MigrationRecord[]>("list_migrations"),
  deleteMigrationBackup: (recordId: string) =>
    invoke<string>("delete_migration_backup", { recordId }),
  restoreFolderMigration: (recordId: string) =>
    invoke<string>("restore_folder_migration", { recordId }),
  inspectFileLocks: (targetPath: string) =>
    invoke<LockInspectResult>("inspect_file_locks", { targetPath }),
  terminateLockingProcess: (pid: number) =>
    invoke<string>("terminate_locking_process", { pid }),
  deleteFileTarget: (targetPath: string, useRecycleBin: boolean) =>
    invoke<string>("delete_file_target", { targetPath, useRecycleBin }),
  scheduleDeleteOnReboot: (targetPath: string) =>
    invoke<string>("schedule_delete_on_reboot", { targetPath }),
  listInstalledApps: () => invoke<InstalledApp[]>("list_installed_apps"),
  launchAppUninstaller: (uninstallString: string, appName: string) =>
    invoke<string>("launch_app_uninstaller", { uninstallString, appName }),
  scanAppLeftovers: (
    appName: string,
    publisher: string,
    installLocation: string
  ) =>
    invoke<LeftoverItem[]>("scan_app_leftovers", {
      appName,
      publisher,
      installLocation,
    }),
  cleanAppLeftovers: (items: LeftoverItem[], useRecycleBin: boolean) =>
    invoke<string>("clean_app_leftovers", { items, useRecycleBin }),
  scanOrphanAppLeftovers: () =>
    invoke<OrphanLeftoverReport>("scan_orphan_app_leftovers"),
  cleanOrphanAppLeftovers: (paths: string[], useRecycleBin: boolean) =>
    invoke<string>("clean_orphan_app_leftovers", { paths, useRecycleBin }),
  getAuditLogs: (limit = 120) => invoke<AuditEntry[]>("get_audit_logs", { limit }),
  revealInExplorer: (path: string) =>
    invoke<void>("reveal_in_explorer", { path }),
  openFileDefault: (path: string) =>
    invoke<void>("open_file_default", { path }),

  // AI Projects Cleaner
  scanAiProjects: () => invoke<AiScanReport>("scan_ai_projects"),
  cleanAiPaths: (
    paths: string[],
    mode: "caches_only" | "full_delete" | "quarantine",
    useRecycleBin: boolean
  ) =>
    invoke<AiCleanResult>("clean_ai_paths", {
      paths,
      mode,
      useRecycleBin,
    }),
  listCustomAiRoots: () => invoke<string[]>("list_custom_ai_roots"),
  addCustomAiRoot: (dirPath: string) =>
    invoke<string[]>("add_custom_ai_root", { dirPath }),
  removeCustomAiRoot: (dirPath: string) =>
    invoke<string[]>("remove_custom_ai_root", { dirPath }),

  // Scattered Software Organizer
  scanScatteredSoftware: (rootPath: string) =>
    invoke<ScatterScanReport>("scan_scattered_software", { rootPath }),
  organizeScatterEntries: (
    appName: string,
    rootPath: string,
    targetDir: string,
    entryPaths: string[],
    updateShortcuts: boolean
  ) =>
    invoke<ScatterOrganizeRecord>("organize_scatter_entries", {
      appName,
      rootPath,
      targetDir,
      entryPaths,
      updateShortcuts,
    }),
  listScatterRecords: () => invoke<ScatterOrganizeRecord[]>("list_scatter_records"),
  restoreScatterRecord: (recordId: string) =>
    invoke<string>("restore_scatter_record", { recordId }),
  deleteScatterEntries: (entryPaths: string[], useRecycleBin: boolean) =>
    invoke<string>("delete_scatter_entries", { entryPaths, useRecycleBin }),

  // Games & Highlights Manager
  scanGameSpace: () => invoke<GameSpaceReport>("scan_game_space"),
  deleteGameClips: (paths: string[], useRecycleBin: boolean) =>
    invoke<string>("delete_game_clips", { paths, useRecycleBin }),
  deleteGameTarget: (
    targetPath: string,
    label: string,
    useRecycleBin: boolean
  ) =>
    invoke<string>("delete_game_target", { targetPath, label, useRecycleBin }),
  addCustomClipDir: (dirPath: string) =>
    invoke<string[]>("add_custom_clip_dir", { dirPath }),
  removeCustomClipDir: (dirPath: string) =>
    invoke<string[]>("remove_custom_clip_dir", { dirPath }),

  // Custom Rules (Winapp2-inspired)
  importCustomRules: (jsonPath: string) =>
    invoke<string>("import_custom_rules", { jsonPath }),
  exportRulesTemplate: (destPath: string) =>
    invoke<string>("export_rules_template", { destPath }),

  // Quarantine Vault
  listQuarantineItems: () => invoke<QuarantineItem[]>("list_quarantine_items"),
  quarantinePaths: (paths: string[], module: string, reason: string) =>
    invoke<string>("quarantine_paths", { paths, module, reason }),
  restoreQuarantineItem: (id: string) =>
    invoke<string>("restore_quarantine_item", { id }),
  purgeQuarantineItem: (id: string) =>
    invoke<string>("purge_quarantine_item", { id }),
  purgeAllQuarantine: () => invoke<string>("purge_all_quarantine"),

  // Toolbox: NTFS Compression, Exact Duplicates, WSL/Docker VHDX
  inspectFolderCompression: (targetPath: string) =>
    invoke<CompressionStats>("inspect_folder_compression", { targetPath }),
  compressFolderLossless: (targetPath: string, algorithm: string) =>
    invoke<CompressionStats>("compress_folder_lossless", {
      targetPath,
      algorithm,
    }),
  decompressFolderLossless: (targetPath: string) =>
    invoke<CompressionStats>("decompress_folder_lossless", { targetPath }),
  scanExactDuplicates: (
    rootPaths: string[],
    minSizeMb: number,
    skipSystemAndApps: boolean
  ) =>
    invoke<DuplicateScanReport>("scan_exact_duplicates", {
      rootPaths,
      minSizeMb,
      skipSystemAndApps,
    }),
  cleanDuplicateFiles: (
    paths: string[],
    mode: "quarantine" | "recycle_bin" | "permanent"
  ) => invoke<string>("clean_duplicate_files", { paths, mode }),
  scanVirtualDisks: () => invoke<VirtualDiskItem[]>("scan_virtual_disks"),
  compactVirtualDisk: (vhdxPath: string) =>
    invoke<string>("compact_virtual_disk", { vhdxPath }),

  // Enhanced Uninstaller
  uninstallStoreApp: (packageFullName: string, appName: string) =>
    invoke<string>("uninstall_store_app", { packageFullName, appName }),
  removeBrokenUninstallEntry: (registryKey: string, appName: string) =>
    invoke<string>("remove_broken_uninstall_entry", { registryKey, appName }),

  pickDirectory: async (title = "选择文件夹"): Promise<string | null> => {
    const res = await open({ directory: true, multiple: false, title });
    return typeof res === "string" ? res : null;
  },
  pickFile: async (title = "选择文件"): Promise<string | null> => {
    const res = await open({ directory: false, multiple: false, title });
    return typeof res === "string" ? res : null;
  },
  pickSaveJson: async (defaultPath = "diskpure_custom_rules.json"): Promise<string | null> => {
    const res = await save({
      defaultPath,
      filters: [{ name: "JSON 规则文件", extensions: ["json"] }],
    });
    return typeof res === "string" ? res : null;
  },
};

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  const digits = idx === 0 ? 0 : val >= 100 ? 0 : val >= 10 ? 1 : 2;
  return `${val.toFixed(digits)} ${units[idx]}`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} 秒`;
}
