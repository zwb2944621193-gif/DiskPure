import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  ArrowRightLeft,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileWarning,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  MessageSquareOff,
  Minimize2,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api, formatBytes, formatDuration } from "../lib/api";
import { formatScanClock } from "../lib/scanCache";
import type {
  AiCleanResult,
  AiProjectGroup,
  AiProjectItem,
  AiScanReport,
} from "../types";

interface AiProjectsPageProps {
  onRefreshOverview: () => void;
  onSendToMover: (path: string) => void;
  onSendToCompress: (path: string) => void;
}

const CAT_LABELS: Record<string, string> = {
  all: "全部项目与数据",
  c_only: "仅 C 盘项目",
  project: "AI / 开发项目",
  ai_tool_cache: "AI 工具配置与缓存",
  model_store: "本地大模型权重",
};

const SESSION_KIND_LABELS: Record<string, string> = {
  deleted_project: "已删项目目录",
  deleted_worktree: "已删会话 Worktree",
  deleted_brain: "已删会话脑图/缓存",
  orphan_claude_session: "Claude 孤儿会话",
};

const SUPERSEDED_CAT_LABELS: Record<string, string> = {
  older_version: "已被新版替代",
  backup_archive: "历史备份 / 打包副本",
  abandoned_draft: "旧版分支 / 废弃草稿",
  temp_artifact: "中途临时产物",
};

export const AiProjectsPage: React.FC<AiProjectsPageProps> = ({
  onRefreshOverview,
  onSendToMover,
  onSendToCompress,
}) => {
  const [viewMode, setViewMode] = useState<
    "projects" | "deleted_sessions" | "superseded"
  >("projects");
  const [report, setReport] = useState<AiScanReport | null>(null);
  const [lastScannedAt, setLastScannedAt] = useState<Date | null>(null);
  const [customRoots, setCustomRoots] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [category, setCategory] = useState<string>("all");
  const [sortBy, setSortBy] = useState<
    "size" | "reclaimable" | "oldest" | "recent"
  >("size");
  const [query, setQuery] = useState("");
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [selectedSessionPaths, setSelectedSessionPaths] = useState<Set<string>>(
    new Set()
  );
  const [selectedSupersededPaths, setSelectedSupersededPaths] = useState<
    Set<string>
  >(new Set());
  const [promptDismissed, setPromptDismissed] = useState(false);
  const [useRecycleBin, setUseRecycleBin] = useState(true);
  const [cleanResult, setCleanResult] = useState<AiCleanResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    mode: "caches_only" | "full_delete" | "quarantine";
    paths: string[];
    estBytes: number;
    title: string;
    sourceKind: "projects" | "deleted_sessions" | "superseded" | "mixed";
  } | null>(null);

  const runScan = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [data, roots] = await Promise.all([
        api.scanAiProjects(),
        api.listCustomAiRoots(),
      ]);
      setReport(data);
      setLastScannedAt(new Date());
      setCustomRoots(roots);
      setPromptDismissed(false);
      const initExp = new Set<string>();
      for (const g of data.groups.slice(0, 4)) {
        if (g.items.length > 1) initExp.add(g.group_id);
      }
      setExpandedGroups(initExp);
      setSelectedPaths(new Set());
      setSelectedSessionPaths(new Set());
      setSelectedSupersededPaths(new Set());
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void runScan();
  }, []);

  const handleAddRoot = async () => {
    const picked = await api.pickDirectory("添加要扫描的 AI 项目目录");
    if (!picked) return;
    try {
      const next = await api.addCustomAiRoot(picked);
      setCustomRoots(next);
      void runScan();
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleRemoveRoot = async (dir: string) => {
    const next = await api.removeCustomAiRoot(dir);
    setCustomRoots(next);
    void runScan();
  };

  const visibleGroups = useMemo(() => {
    if (!report) return [];
    const q = query.trim().toLowerCase();
    const list = report.groups.filter((g) => {
      if (
        category === "c_only" &&
        !g.items.some((i) => i.drive_letter === "C:")
      ) {
        return false;
      }
      if (
        category !== "all" &&
        category !== "c_only" &&
        g.category !== category
      ) {
        return false;
      }
      if (!q) return true;
      return (
        g.project_name.toLowerCase().includes(q) ||
        g.summary.toLowerCase().includes(q) ||
        g.tech_tags.some((t) => t.toLowerCase().includes(q)) ||
        g.items.some(
          (i) =>
            i.name.toLowerCase().includes(q) ||
            i.path.toLowerCase().includes(q) ||
            i.summary.toLowerCase().includes(q)
        )
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === "reclaimable")
        return b.reclaimable_bytes - a.reclaimable_bytes;
      if (sortBy === "oldest") return a.created_at.localeCompare(b.created_at);
      if (sortBy === "recent")
        return b.modified_at.localeCompare(a.modified_at);
      return b.total_bytes - a.total_bytes;
    });
  }, [report, category, query, sortBy]);

  const filteredDeletedSessions = useMemo(() => {
    const list = report?.deleted_sessions ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.path.toLowerCase().includes(q) ||
        d.tool_name.toLowerCase().includes(q) ||
        d.reason.toLowerCase().includes(q)
    );
  }, [report, query]);

  const filteredSuperseded = useMemo(() => {
    const list = report?.superseded_files ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.project_name.toLowerCase().includes(q) ||
        s.path.toLowerCase().includes(q) ||
        s.reason.toLowerCase().includes(q)
    );
  }, [report, query]);

  const allItemsMap = useMemo(() => {
    const map = new Map<string, AiProjectItem>();
    for (const g of report?.groups ?? []) {
      for (const it of g.items) {
        map.set(it.path, it);
      }
    }
    return map;
  }, [report]);

  const selectedStats = useMemo(() => {
    let totalBytes = 0;
    let cacheBytes = 0;
    const cacheDirs: string[] = [];
    for (const p of selectedPaths) {
      const it = allItemsMap.get(p);
      if (!it) continue;
      totalBytes += it.total_bytes;
      cacheBytes += it.reclaimable_bytes;
      cacheDirs.push(...it.cleanable_subdirs);
    }
    return {
      count: selectedPaths.size,
      totalBytes,
      cacheBytes,
      cacheDirs,
    };
  }, [selectedPaths, allItemsMap]);

  const selectedSessionStats = useMemo(() => {
    let bytes = 0;
    for (const d of report?.deleted_sessions ?? []) {
      if (selectedSessionPaths.has(d.path)) bytes += d.size_bytes;
    }
    return { count: selectedSessionPaths.size, bytes };
  }, [report, selectedSessionPaths]);

  const selectedSupersededStats = useMemo(() => {
    let bytes = 0;
    for (const s of report?.superseded_files ?? []) {
      if (selectedSupersededPaths.has(s.path)) bytes += s.size_bytes;
    }
    return { count: selectedSupersededPaths.size, bytes };
  }, [report, selectedSupersededPaths]);

  const toggleGroupExpand = (gid: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(gid)) next.delete(gid);
      else next.add(gid);
      return next;
    });
  };

  const toggleItemSelect = (path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const toggleGroupSelect = (group: AiProjectGroup) => {
    const allSelected = group.items.every((i) => selectedPaths.has(i.path));
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      for (const it of group.items) {
        if (allSelected) next.delete(it.path);
        else next.add(it.path);
      }
      return next;
    });
  };

  /** Optimistically prune cleaned paths from local state so user doesn't wait for a full disk rescan. */
  const applyLocalPrune = (
    cleanedPaths: string[],
    mode: "caches_only" | "full_delete" | "quarantine"
  ) => {
    const normSet = new Set(cleanedPaths.map((p) => p.toLowerCase()));
    setReport((prev) => {
      if (!prev) return prev;
      const nextDeletedSessions = prev.deleted_sessions.filter(
        (d) => !normSet.has(d.path.toLowerCase())
      );
      const nextSuperseded = prev.superseded_files.filter(
        (s) => !normSet.has(s.path.toLowerCase())
      );
      const nextGroups = prev.groups
        .map((g) => {
          const nextItems = g.items
            .filter(
              (it) =>
                mode === "caches_only" || !normSet.has(it.path.toLowerCase())
            )
            .map((it) => {
              if (mode === "caches_only") {
                const remSub = it.cleanable_subdirs.filter(
                  (sd) => !normSet.has(sd.toLowerCase())
                );
                if (remSub.length !== it.cleanable_subdirs.length) {
                  const freed = remSub.length === 0 ? it.reclaimable_bytes : 0;
                  return {
                    ...it,
                    cleanable_subdirs: remSub,
                    reclaimable_bytes: remSub.length === 0 ? 0 : it.reclaimable_bytes,
                    total_bytes: Math.max(0, it.total_bytes - freed),
                  };
                }
              }
              return it;
            });
          return {
            ...g,
            items: nextItems,
            total_bytes: nextItems.reduce((s, i) => s + i.total_bytes, 0),
            reclaimable_bytes: nextItems.reduce(
              (s, i) => s + i.reclaimable_bytes,
              0
            ),
          };
        })
        .filter((g) => g.items.length > 0);

      return {
        ...prev,
        groups: nextGroups,
        total_bytes: nextGroups.reduce((s, g) => s + g.total_bytes, 0),
        total_reclaimable_bytes: nextGroups.reduce(
          (s, g) => s + g.reclaimable_bytes,
          0
        ),
        deleted_sessions: nextDeletedSessions,
        superseded_files: nextSuperseded,
        deleted_sessions_bytes: nextDeletedSessions.reduce(
          (s, d) => s + d.size_bytes,
          0
        ),
        superseded_files_bytes: nextSuperseded.reduce(
          (s, f) => s + f.size_bytes,
          0
        ),
      };
    });

    setSelectedPaths((prev) => {
      const next = new Set(prev);
      for (const p of cleanedPaths) next.delete(p);
      return next;
    });
    setSelectedSessionPaths((prev) => {
      const next = new Set(prev);
      for (const p of cleanedPaths) next.delete(p);
      return next;
    });
    setSelectedSupersededPaths((prev) => {
      const next = new Set(prev);
      for (const p of cleanedPaths) next.delete(p);
      return next;
    });
  };

  const executeClean = async () => {
    if (!confirmAction) return;
    const req = confirmAction;
    setConfirmAction(null);
    setCleaning(true);
    setErrorMsg(null);
    setCleanResult(null);
    try {
      const res = await api.cleanAiPaths(req.paths, req.mode, useRecycleBin);
      setCleanResult(res);
      if (res.removed_count > 0) {
        // Only prune paths that did not fail
        const failText = res.failures.join("\n").toLowerCase();
        const succeeded = req.paths.filter(
          (p) => !failText.includes(p.toLowerCase())
        );
        applyLocalPrune(succeeded, req.mode);
      }
      onRefreshOverview();
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setCleaning(false);
    }
  };

  const deletedCount = report?.deleted_sessions.length ?? 0;
  const supersededCount = report?.superseded_files.length ?? 0;
  const totalAlertCount = deletedCount + supersededCount;
  const totalAlertBytes =
    (report?.deleted_sessions_bytes ?? 0) + (report?.superseded_files_bytes ?? 0);

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
            <Brain className="w-5 h-5 text-teal-700" />
            AI 项目智能归类与清理
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            自动识别已删会话遗留项目、中途被淘汰旧版/临时文件，并归类项目创建时间与主要内容
            {lastScannedAt && (
              <span className="ml-2 text-teal-700 tabular-nums">
                · 缓存于 {formatScanClock(lastScannedAt)}（切换板块不重扫）
              </span>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => void handleAddRoot()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer"
          >
            <FolderPlus className="w-3.5 h-3.5 text-teal-700" />
            添加扫描目录
          </button>
          <button
            onClick={() => void runScan()}
            disabled={loading || cleaning}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            {loading ? "智能检测中..." : "重新扫描"}
          </button>
        </div>
      </div>

      {/* Mode Switch Tabs + Search */}
      <div className="px-6 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            onClick={() => setViewMode("projects")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
              viewMode === "projects"
                ? "bg-teal-700 text-white"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <Brain className="w-3.5 h-3.5" />
            <span>AI 项目归类 ({report?.groups.length ?? 0})</span>
          </button>

          <button
            onClick={() => setViewMode("deleted_sessions")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
              viewMode === "deleted_sessions"
                ? "bg-rose-600 text-white"
                : deletedCount > 0
                ? "bg-rose-50 text-rose-800 border border-rose-200 hover:bg-rose-100"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <MessageSquareOff className="w-3.5 h-3.5" />
            <span>已删会话残留 ({deletedCount})</span>
            {report && report.deleted_sessions_bytes > 0 && (
              <span
                className={`text-[11px] px-1.5 rounded tabular-nums ${
                  viewMode === "deleted_sessions"
                    ? "bg-white/20 text-white"
                    : "bg-rose-200/70 text-rose-900"
                }`}
              >
                {formatBytes(report.deleted_sessions_bytes)}
              </span>
            )}
          </button>

          <button
            onClick={() => setViewMode("superseded")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
              viewMode === "superseded"
                ? "bg-amber-600 text-white"
                : supersededCount > 0
                ? "bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <FileWarning className="w-3.5 h-3.5" />
            <span>中途被淘汰文件 ({supersededCount})</span>
            {report && report.superseded_files_bytes > 0 && (
              <span
                className={`text-[11px] px-1.5 rounded tabular-nums ${
                  viewMode === "superseded"
                    ? "bg-white/20 text-white"
                    : "bg-amber-200/70 text-amber-900"
                }`}
              >
                {formatBytes(report.superseded_files_bytes)}
              </span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索项目名、会话、文件..."
              className="pl-8 pr-3 py-1 text-xs bg-slate-50 border border-slate-200 rounded-md w-48 focus:outline-none focus:border-teal-600 focus:bg-white"
            />
          </div>
          {viewMode === "projects" && (
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-700 focus:outline-none focus:border-teal-600"
            >
              <option value="size">按总占用排序</option>
              <option value="reclaimable">按可瘦身缓存排序</option>
              <option value="oldest">按创建时间（最旧优先）</option>
              <option value="recent">按最近修改时间</option>
            </select>
          )}
        </div>
      </div>

      {/* Project sub-filter strip */}
      {viewMode === "projects" && (
        <div className="px-6 py-2 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            {Object.entries(CAT_LABELS).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setCategory(k)}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                  category === k
                    ? "bg-slate-900 text-white"
                    : "text-slate-600 hover:bg-slate-200/70"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {customRoots.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap text-xs">
              <span className="text-slate-400">附加目录：</span>
              {customRoots.map((r) => (
                <span
                  key={r}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 font-mono text-[11px] text-slate-700"
                >
                  {r}
                  <button
                    onClick={() => void handleRemoveRoot(r)}
                    className="text-slate-400 hover:text-red-600 cursor-pointer"
                    title="移除附加目录"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {cleanResult && (
          <div className="p-3.5 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-900">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 font-medium">
                <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0" />
                <span>
                  {cleanResult.message}（释放{" "}
                  {formatBytes(cleanResult.reclaimed_bytes)}）
                </span>
              </div>
              <button
                onClick={() => setCleanResult(null)}
                className="text-teal-700 hover:underline cursor-pointer"
              >
                关闭
              </button>
            </div>
            {cleanResult.failures.length > 0 && (
              <div className="mt-2 font-mono text-[11px] text-amber-800 space-y-0.5">
                {cleanResult.failures.slice(0, 5).map((f, idx) => (
                  <div key={idx}>{f}</div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Proactive Interactive Ask Banner for Deleted Sessions & Superseded Files */}
        {report && totalAlertCount > 0 && !promptDismissed && (
          <div className="rounded-xl border border-amber-300 bg-gradient-to-r from-amber-50 via-rose-50/50 to-white p-4 shadow-2xs">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div className="space-y-1 max-w-2xl">
                <div className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    智能检测到 {deletedCount} 处「对应会话已删除」残留 与{" "}
                    {supersededCount} 处「中途被淘汰」文件（共{" "}
                    <span className="text-rose-700 tabular-nums">
                      {formatBytes(totalAlertBytes)}
                    </span>
                    ），是否要现在审阅并清理？
                  </span>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  已比对 T3 Code / Antigravity / Claude Code 活跃会话索引，以及项目内的旧版本号、历史备份与中途临时产物。你可以先逐条核对原因，再选择移入可随时还原的「安全隔离区」或回收站。
                </p>
              </div>

              <div className="flex items-center gap-2 flex-wrap shrink-0">
                {deletedCount > 0 && (
                  <button
                    onClick={() => setViewMode("deleted_sessions")}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-rose-800 bg-white hover:bg-rose-50 border border-rose-300 rounded-md cursor-pointer"
                  >
                    查看已删会话 ({deletedCount})
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
                {supersededCount > 0 && (
                  <button
                    onClick={() => setViewMode("superseded")}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-amber-900 bg-white hover:bg-amber-50 border border-amber-300 rounded-md cursor-pointer"
                  >
                    查看淘汰文件 ({supersededCount})
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  onClick={() => {
                    const allAlertPaths = [
                      ...report.deleted_sessions.map((d) => d.path),
                      ...report.superseded_files.map((s) => s.path),
                    ];
                    setConfirmAction({
                      mode: "quarantine",
                      paths: allAlertPaths,
                      estBytes: totalAlertBytes,
                      title: `将检测到的 ${allAlertPaths.length} 项已删会话与淘汰文件移入安全隔离区`,
                      sourceKind: "mixed",
                    });
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md cursor-pointer"
                >
                  <Archive className="w-3.5 h-3.5" />
                  一键隔离全部建议项
                </button>
                <button
                  onClick={() => setPromptDismissed(true)}
                  className="px-2.5 py-1.5 text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  暂不清理
                </button>
              </div>
            </div>
          </div>
        )}

        {/* KPI cards */}
        {report && (
          <div className="grid grid-cols-4 gap-3">
            <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
              <div className="text-xs text-slate-500">AI 项目与生态总占用</div>
              <div className="text-lg font-semibold text-slate-900 tabular-nums mt-0.5">
                {formatBytes(report.total_bytes)}
              </div>
            </div>
            <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
              <div className="text-xs text-slate-500">可无损瘦身（依赖/缓存）</div>
              <div className="text-lg font-semibold text-teal-700 tabular-nums mt-0.5">
                {formatBytes(report.total_reclaimable_bytes)}
              </div>
            </div>
            <div
              onClick={() => setViewMode("deleted_sessions")}
              className="bg-white rounded-lg border border-rose-200/80 px-4 py-3 cursor-pointer hover:bg-rose-50/40 transition-colors"
            >
              <div className="text-xs text-rose-700">已删会话残留 ({deletedCount})</div>
              <div className="text-lg font-semibold text-rose-700 tabular-nums mt-0.5">
                {formatBytes(report.deleted_sessions_bytes)}
              </div>
            </div>
            <div
              onClick={() => setViewMode("superseded")}
              className="bg-white rounded-lg border border-amber-200/80 px-4 py-3 cursor-pointer hover:bg-amber-50/40 transition-colors"
            >
              <div className="text-xs text-amber-800">
                中途淘汰文件 ({supersededCount}) · {formatDuration(report.duration_ms)}
              </div>
              <div className="text-lg font-semibold text-amber-700 tabular-nums mt-0.5">
                {formatBytes(report.superseded_files_bytes)}
              </div>
            </div>
          </div>
        )}

        {loading && !report ? (
          <div className="py-20 text-center text-sm text-slate-500">
            正在深度扫描 AI 项目、比对已删会话记录并识别中途淘汰文件，请稍候...
          </div>
        ) : null}

        {/* VIEW 1: GROUPED AI PROJECTS */}
        {report && viewMode === "projects" && (
          visibleGroups.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-500 bg-white rounded-xl border border-slate-200">
              当前筛选条件下暂无匹配的 AI 项目目录。可点击右上角“添加扫描目录”指定其他项目位置。
            </div>
          ) : (
            <div className="space-y-3">
              {visibleGroups.map((group) => {
                const expanded = expandedGroups.has(group.group_id);
                const allChecked = group.items.every((i) =>
                  selectedPaths.has(i.path)
                );
                const someChecked =
                  !allChecked &&
                  group.items.some((i) => selectedPaths.has(i.path));
                const groupCacheDirs = group.items.flatMap(
                  (i) => i.cleanable_subdirs
                );

                return (
                  <div
                    key={group.group_id}
                    className="bg-white rounded-xl border border-slate-200 overflow-hidden"
                  >
                    <div className="px-4 py-3.5 flex items-start gap-3 hover:bg-slate-50/70 transition-colors">
                      <input
                        type="checkbox"
                        checked={allChecked}
                        ref={(el) => {
                          if (el) el.indeterminate = someChecked;
                        }}
                        onChange={() => toggleGroupSelect(group)}
                        className="mt-1 h-4 w-4 rounded border-slate-300 text-teal-700 cursor-pointer"
                      />

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold text-slate-900">
                            {group.project_name}
                          </span>
                          <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                            {group.items.length} 处目录
                          </span>
                          {group.category === "model_store" && (
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200">
                              大模型仓库
                            </span>
                          )}
                          {group.category === "ai_tool_cache" && (
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                              AI 工具生态
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 tabular-nums">
                            <Clock className="w-3 h-3" />
                            创建：{group.created_at}
                          </span>
                          <span className="text-[11px] text-slate-400 tabular-nums">
                            最近更新：{group.modified_at}
                          </span>
                        </div>

                        <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                          <strong className="text-slate-700 font-medium">
                            主要内容：
                          </strong>
                          {group.summary}
                        </p>

                        {group.tech_tags.length > 0 && (
                          <div className="flex items-center gap-1.5 flex-wrap mt-2">
                            {group.tech_tags.slice(0, 7).map((tag) => (
                              <span
                                key={tag}
                                className="text-[10px] px-1.5 py-0.5 rounded bg-teal-50/70 text-teal-800 border border-teal-200/70"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0">
                        <div className="text-right tabular-nums">
                          <div className="text-sm font-semibold text-slate-900">
                            {formatBytes(group.total_bytes)}
                          </div>
                          {group.reclaimable_bytes > 0 && (
                            <div className="text-[11px] text-teal-700 font-medium">
                              可瘦身 {formatBytes(group.reclaimable_bytes)}
                            </div>
                          )}
                        </div>

                        {groupCacheDirs.length > 0 && (
                          <button
                            onClick={() =>
                              setConfirmAction({
                                mode: "caches_only",
                                paths: groupCacheDirs,
                                estBytes: group.reclaimable_bytes,
                                title: `仅清理「${group.project_name}」的依赖与构建缓存（完整保留源码）`,
                                sourceKind: "projects",
                              })
                            }
                            disabled={cleaning}
                            className="px-2.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md cursor-pointer"
                            title="只删 node_modules / .venv / target / dist 等可再生缓存，保留代码"
                          >
                            仅清缓存
                          </button>
                        )}

                        <button
                          onClick={() => toggleGroupExpand(group.group_id)}
                          className="p-1.5 rounded hover:bg-slate-200/70 text-slate-500 cursor-pointer"
                          title="展开组内全部关联目录"
                        >
                          {expanded ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    {expanded && (
                      <div className="border-t border-slate-100 bg-slate-50/60 divide-y divide-slate-200/70">
                        {group.items.map((item) => {
                          const checked = selectedPaths.has(item.path);
                          return (
                            <div
                              key={item.path}
                              className="px-5 py-3 flex items-start gap-3 text-xs"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleItemSelect(item.path)}
                                className="mt-1 h-3.5 w-3.5 rounded border-slate-300 text-teal-700 cursor-pointer"
                              />
                              <div className="flex-1 min-w-0 space-y-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-semibold text-slate-800">
                                    {item.name}
                                  </span>
                                  <span className="inline-flex items-center gap-0.5 text-[11px] px-1.5 py-0.2 rounded bg-white border border-slate-200 text-slate-600">
                                    <HardDrive className="w-3 h-3" />
                                    {item.drive_letter}
                                  </span>
                                  <span className="text-[11px] text-slate-500 tabular-nums">
                                    创建于 {item.created_at}
                                  </span>
                                  <span className="text-[11px] text-slate-400 tabular-nums">
                                    {item.file_count.toLocaleString()} 个文件
                                  </span>
                                </div>
                                <div className="font-mono text-[11px] text-slate-500 truncate">
                                  {item.path}
                                </div>
                                <div className="text-slate-600 leading-relaxed">
                                  {item.summary}
                                </div>
                                {item.cleanable_subdirs.length > 0 && (
                                  <div className="text-[11px] text-teal-700">
                                    可无损清理子目录：
                                    {item.cleanable_subdirs
                                      .map((d) => d.split("\\").pop())
                                      .join("、")}
                                    （共 {formatBytes(item.reclaimable_bytes)}）
                                  </div>
                                )}
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <span className="font-semibold text-slate-900 tabular-nums mr-1">
                                  {formatBytes(item.total_bytes)}
                                </span>
                                <button
                                  onClick={() =>
                                    void api.revealInExplorer(item.path)
                                  }
                                  className="p-1.5 rounded bg-white border border-slate-200 hover:bg-slate-100 text-slate-600 cursor-pointer"
                                  title="打开目录"
                                >
                                  <FolderOpen className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  onClick={() => onSendToCompress(item.path)}
                                  className="p-1.5 rounded bg-white border border-slate-200 hover:bg-indigo-50 text-indigo-700 cursor-pointer"
                                  title="NTFS 无损透明压缩瘦身"
                                >
                                  <Minimize2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  onClick={() => onSendToMover(item.path)}
                                  className="p-1.5 rounded bg-white border border-slate-200 hover:bg-teal-50 text-teal-700 cursor-pointer"
                                  title="无损搬家到 D/E/F 盘"
                                >
                                  <ArrowRightLeft className="w-3.5 h-3.5" />
                                </button>
                                {item.cleanable_subdirs.length > 0 && (
                                  <button
                                    onClick={() =>
                                      setConfirmAction({
                                        mode: "caches_only",
                                        paths: item.cleanable_subdirs,
                                        estBytes: item.reclaimable_bytes,
                                        title: `仅清理「${item.name}」内的依赖/构建缓存（保留源码）`,
                                        sourceKind: "projects",
                                      })
                                    }
                                    className="px-2 py-1 rounded bg-teal-50 border border-teal-200 hover:bg-teal-100 text-teal-800 font-medium cursor-pointer"
                                  >
                                    瘦身
                                  </button>
                                )}
                                <button
                                  onClick={() =>
                                    setConfirmAction({
                                      mode: "full_delete",
                                      paths: [item.path],
                                      estBytes: item.total_bytes,
                                      title: `删除整个目录「${item.name}」`,
                                      sourceKind: "projects",
                                    })
                                  }
                                  className="p-1.5 rounded bg-white border border-slate-200 hover:bg-red-50 hover:text-red-700 hover:border-red-200 text-slate-500 cursor-pointer"
                                  title="删除此项目目录"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        )}

        {/* VIEW 2: DELETED SESSION LEFTOVERS */}
        {report && viewMode === "deleted_sessions" && (
          <div className="space-y-3">
            <div className="bg-rose-50/70 border border-rose-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap text-xs">
              <div className="text-rose-950">
                <strong>对应会话已删除的项目与产物</strong>：只读对照 T3 Code
                数据库活跃会话、独立 Worktree、Antigravity 脑图缓存与 Claude Code
                会话路径，自动跳过活跃及 15 分钟内刚修改的会话。
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() =>
                    setSelectedSessionPaths(
                      new Set(filteredDeletedSessions.map((d) => d.path))
                    )
                  }
                  className="px-2.5 py-1 rounded bg-white border border-rose-200 hover:bg-rose-100 text-rose-800 font-medium cursor-pointer"
                >
                  全选 ({filteredDeletedSessions.length})
                </button>
                <button
                  onClick={() => setSelectedSessionPaths(new Set())}
                  className="px-2 py-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  清空
                </button>
              </div>
            </div>

            {filteredDeletedSessions.length === 0 ? (
              <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-xs text-slate-500 space-y-1">
                <ShieldCheck className="w-7 h-7 text-teal-700 mx-auto" />
                <div className="text-sm font-semibold text-slate-800">
                  没有残留的已删会话目录
                </div>
                <p>所有检测到的会话目录均仍关联着活跃会话。</p>
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
                {filteredDeletedSessions.map((d) => {
                  const checked = selectedSessionPaths.has(d.path);
                  return (
                    <div
                      key={d.id}
                      className={`px-4 py-3 flex items-start gap-3 text-xs ${
                        checked ? "bg-rose-50/40" : "hover:bg-slate-50"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setSelectedSessionPaths((prev) => {
                            const next = new Set(prev);
                            if (next.has(d.path)) next.delete(d.path);
                            else next.add(d.path);
                            return next;
                          });
                        }}
                        className="mt-1 h-4 w-4 rounded border-slate-300 text-rose-600 cursor-pointer"
                      />
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200">
                            {SESSION_KIND_LABELS[d.kind] ?? d.kind}
                          </span>
                          <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                            {d.tool_name}
                          </span>
                          <span className="text-sm font-semibold text-slate-900 truncate">
                            {d.title}
                          </span>
                          <span className="text-[11px] text-slate-400 tabular-nums">
                            创建：{d.created_at} · 删除/失效：{d.deleted_at}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 truncate">
                          {d.path}
                        </div>
                        <div className="text-slate-600">{d.reason}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 tabular-nums">
                        <div className="text-right">
                          <div className="text-sm font-semibold text-slate-900">
                            {formatBytes(d.size_bytes)}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {d.file_count.toLocaleString()} 个文件
                          </div>
                        </div>
                        <button
                          onClick={() => void api.revealInExplorer(d.path)}
                          className="p-1.5 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 cursor-pointer"
                          title="打开文件夹确认"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* VIEW 3: SUPERSEDED / ABANDONED INTERMEDIATE FILES */}
        {report && viewMode === "superseded" && (
          <div className="space-y-3">
            <div className="bg-amber-50/70 border border-amber-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap text-xs">
              <div className="text-amber-950">
                <strong>中途被淘汰的旧版与临时产物</strong>：自动识别同目录已被更高版本替代的旧目录、历史归档/备份副本、过时补丁、临时打包压缩包与实验脚本。请核对后选择隔离或清理。
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() =>
                    setSelectedSupersededPaths(
                      new Set(filteredSuperseded.map((s) => s.path))
                    )
                  }
                  className="px-2.5 py-1 rounded bg-white border border-amber-300 hover:bg-amber-100 text-amber-900 font-medium cursor-pointer"
                >
                  全选 ({filteredSuperseded.length})
                </button>
                <button
                  onClick={() => setSelectedSupersededPaths(new Set())}
                  className="px-2 py-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  清空
                </button>
              </div>
            </div>

            {filteredSuperseded.length === 0 ? (
              <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-xs text-slate-500 space-y-1">
                <ShieldCheck className="w-7 h-7 text-teal-700 mx-auto" />
                <div className="text-sm font-semibold text-slate-800">
                  未发现中途被淘汰的旧版或废弃临时文件
                </div>
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
                {filteredSuperseded.map((s) => {
                  const checked = selectedSupersededPaths.has(s.path);
                  return (
                    <div
                      key={s.id}
                      className={`px-4 py-3 flex items-start gap-3 text-xs ${
                        checked ? "bg-amber-50/40" : "hover:bg-slate-50"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setSelectedSupersededPaths((prev) => {
                            const next = new Set(prev);
                            if (next.has(s.path)) next.delete(s.path);
                            else next.add(s.path);
                            return next;
                          });
                        }}
                        className="mt-1 h-4 w-4 rounded border-slate-300 text-amber-600 cursor-pointer"
                      />
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          {s.is_dir ? (
                            <Folder className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          ) : (
                            <FileWarning className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          )}
                          <span className="text-sm font-semibold text-slate-900 truncate">
                            {s.name}
                          </span>
                          <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                            {SUPERSEDED_CAT_LABELS[s.category] ?? s.category}
                          </span>
                          {s.replaced_by && (
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">
                              已有新版：{s.replaced_by}
                            </span>
                          )}
                          <span className="text-[11px] text-slate-400">
                            归属：{s.project_name} · 修改于 {s.modified_at}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 truncate">
                          {s.path}
                        </div>
                        <div className="text-slate-600">{s.reason}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 tabular-nums">
                        <span className="text-sm font-semibold text-slate-900">
                          {formatBytes(s.size_bytes)}
                        </span>
                        <button
                          onClick={() => void api.revealInExplorer(s.path)}
                          className="p-1.5 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 cursor-pointer"
                          title="打开位置确认"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Sticky Action Bar */}
      <div className="px-6 py-3.5 bg-white border-t border-slate-200 flex items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          {viewMode === "projects" && (
            <div className="tabular-nums">
              <div className="text-xs text-slate-500">
                已勾选 {selectedStats.count} 个项目目录
              </div>
              <div className="text-sm font-semibold text-slate-900">
                总体积 {formatBytes(selectedStats.totalBytes)}
                {selectedStats.cacheBytes > 0 && (
                  <span className="text-teal-700 ml-2">
                    （可无损瘦身 {formatBytes(selectedStats.cacheBytes)}）
                  </span>
                )}
              </div>
            </div>
          )}
          {viewMode === "deleted_sessions" && (
            <div className="tabular-nums">
              <div className="text-xs text-slate-500">
                已勾选 {selectedSessionStats.count} 处已删会话残留
              </div>
              <div className="text-sm font-semibold text-rose-700">
                预计释放 {formatBytes(selectedSessionStats.bytes)}
              </div>
            </div>
          )}
          {viewMode === "superseded" && (
            <div className="tabular-nums">
              <div className="text-xs text-slate-500">
                已勾选 {selectedSupersededStats.count} 处中途淘汰文件
              </div>
              <div className="text-sm font-semibold text-amber-700">
                预计释放 {formatBytes(selectedSupersededStats.bytes)}
              </div>
            </div>
          )}

          <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 bg-slate-50 px-3 py-1.5 rounded-md border border-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={useRecycleBin}
              onChange={(e) => setUseRecycleBin(e.target.checked)}
              className="rounded border-slate-300 text-teal-700"
            />
            <ShieldCheck className="w-3.5 h-3.5 text-teal-700" />
            <span>删除时优先移入回收站</span>
          </label>
        </div>

        <div className="flex items-center gap-2">
          {viewMode === "projects" && (
            <>
              <button
                onClick={() =>
                  setConfirmAction({
                    mode: "caches_only",
                    paths: selectedStats.cacheDirs,
                    estBytes: selectedStats.cacheBytes,
                    title: `批量瘦身 ${selectedStats.count} 个项目的依赖与构建缓存（保留源码）`,
                    sourceKind: "projects",
                  })
                }
                disabled={selectedStats.cacheDirs.length === 0 || cleaning}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 disabled:opacity-40 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                仅清依赖缓存（保源码）
              </button>
              <button
                onClick={() =>
                  setConfirmAction({
                    mode: "full_delete",
                    paths: Array.from(selectedPaths),
                    estBytes: selectedStats.totalBytes,
                    title: `删除已勾选的 ${selectedStats.count} 个 AI 项目目录`,
                    sourceKind: "projects",
                  })
                }
                disabled={selectedStats.count === 0 || cleaning}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-40 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除所选项目
              </button>
            </>
          )}

          {viewMode === "deleted_sessions" && (
            <>
              <button
                onClick={() =>
                  setConfirmAction({
                    mode: "quarantine",
                    paths: Array.from(selectedSessionPaths),
                    estBytes: selectedSessionStats.bytes,
                    title: `将 ${selectedSessionStats.count} 处已删会话残留移入安全隔离区`,
                    sourceKind: "deleted_sessions",
                  })
                }
                disabled={selectedSessionStats.count === 0 || cleaning}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 disabled:opacity-40 cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" />
                移入隔离区（可还原）
              </button>
              <button
                onClick={() =>
                  setConfirmAction({
                    mode: "full_delete",
                    paths: Array.from(selectedSessionPaths),
                    estBytes: selectedSessionStats.bytes,
                    title: `清理 ${selectedSessionStats.count} 处已删会话残留`,
                    sourceKind: "deleted_sessions",
                  })
                }
                disabled={selectedSessionStats.count === 0 || cleaning}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-40 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                清理选中残留
              </button>
            </>
          )}

          {viewMode === "superseded" && (
            <>
              <button
                onClick={() =>
                  setConfirmAction({
                    mode: "quarantine",
                    paths: Array.from(selectedSupersededPaths),
                    estBytes: selectedSupersededStats.bytes,
                    title: `将 ${selectedSupersededStats.count} 处中途淘汰文件移入安全隔离区`,
                    sourceKind: "superseded",
                  })
                }
                disabled={selectedSupersededStats.count === 0 || cleaning}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 disabled:opacity-40 cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" />
                移入隔离区（可还原）
              </button>
              <button
                onClick={() =>
                  setConfirmAction({
                    mode: "full_delete",
                    paths: Array.from(selectedSupersededPaths),
                    estBytes: selectedSupersededStats.bytes,
                    title: `清理 ${selectedSupersededStats.count} 处中途淘汰文件`,
                    sourceKind: "superseded",
                  })
                }
                disabled={selectedSupersededStats.count === 0 || cleaning}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-40 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                清理选中淘汰项
              </button>
            </>
          )}
        </div>
      </div>

      {/* Confirmation Modal */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-5 shadow-xl space-y-3">
            <div className="flex items-center gap-2 text-amber-700">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h2 className="text-sm font-semibold text-slate-900">
                {confirmAction.title}
              </h2>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              预计处理{" "}
              <strong className="text-slate-900">
                {formatBytes(confirmAction.estBytes)}
              </strong>
              （共 {confirmAction.paths.length} 个目标）。
              {confirmAction.mode === "quarantine" ? (
                <span className="block mt-1 text-teal-800">
                  将先安全暂存至 DiskPure「隔离区」，可随时一键还原回原路径，确认无误后再彻底销毁。
                </span>
              ) : useRecycleBin ? (
                <span className="block mt-1 text-teal-800">
                  当前已开启「移入回收站」，清理后如后悔可在 Windows 回收站中还原。
                </span>
              ) : (
                <span className="block mt-1 text-red-700 font-medium">
                  注意：当前已关闭回收站，目标将被直接永久删除，无法恢复！
                </span>
              )}
            </p>
            <div className="max-h-36 overflow-y-auto bg-slate-50 border border-slate-200 rounded p-2 font-mono text-[11px] text-slate-600 space-y-1">
              {confirmAction.paths.map((p) => (
                <div key={p} className="truncate">
                  {p}
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setConfirmAction(null)}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => void executeClean()}
                className={`px-4 py-1.5 text-xs font-semibold text-white rounded-md cursor-pointer ${
                  confirmAction.mode === "full_delete"
                    ? "bg-red-600 hover:bg-red-700"
                    : "bg-teal-700 hover:bg-teal-800"
                }`}
              >
                确认执行
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
