import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Minimize2,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api, formatBytes, formatDuration } from "../lib/api";
import type { AiCleanResult, AiProjectGroup, AiProjectItem, AiScanReport } from "../types";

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

export const AiProjectsPage: React.FC<AiProjectsPageProps> = ({
  onRefreshOverview,
  onSendToMover,
  onSendToCompress,
}) => {
  const [report, setReport] = useState<AiScanReport | null>(null);
  const [customRoots, setCustomRoots] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [category, setCategory] = useState<string>("all");
  const [sortBy, setSortBy] = useState<"size" | "reclaimable" | "oldest" | "recent">("size");
  const [query, setQuery] = useState("");
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [useRecycleBin, setUseRecycleBin] = useState(true);
  const [cleanResult, setCleanResult] = useState<AiCleanResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    mode: "caches_only" | "full_delete";
    paths: string[];
    estBytes: number;
    title: string;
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
      setCustomRoots(roots);
      // Auto-expand top 3 multi-item groups so user immediately sees grouped files
      const initExp = new Set<string>();
      for (const g of data.groups.slice(0, 4)) {
        if (g.items.length > 1) initExp.add(g.group_id);
      }
      setExpandedGroups(initExp);
      setSelectedPaths(new Set());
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
      if (category === "c_only" && !g.items.some((i) => i.drive_letter === "C:")) {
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
      if (sortBy === "reclaimable") return b.reclaimable_bytes - a.reclaimable_bytes;
      if (sortBy === "oldest") return a.created_at.localeCompare(b.created_at);
      if (sortBy === "recent") return b.modified_at.localeCompare(a.modified_at);
      return b.total_bytes - a.total_bytes;
    });
  }, [report, category, query, sortBy]);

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
      onRefreshOverview();
      await runScan();
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setCleaning(false);
    }
  };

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
            自动聚拢同一 AI 项目的源码、备份、worktree 与缓存，展示创建时间与主要内容摘要，支持「仅瘦身依赖保留源码」或「移入回收站」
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
            {loading ? "智能归类中..." : "重新扫描"}
          </button>
        </div>
      </div>

      {/* Filter & Sort bar */}
      <div className="px-6 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          {Object.entries(CAT_LABELS).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setCategory(k)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                category === k
                  ? "bg-teal-700 text-white"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索项目名、内容或技术栈..."
              className="pl-8 pr-3 py-1 text-xs bg-slate-50 border border-slate-200 rounded-md w-52 focus:outline-none focus:border-teal-600 focus:bg-white"
            />
          </div>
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
        </div>
      </div>

      {/* Custom scan roots strip */}
      {customRoots.length > 0 && (
        <div className="px-6 py-2 bg-slate-50 border-b border-slate-200 flex items-center gap-2 flex-wrap text-xs">
          <span className="text-slate-500">附加目录：</span>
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
                  {cleanResult.message}（释放 {formatBytes(cleanResult.reclaimed_bytes)}）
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

        {/* KPI cards */}
        {report && (
          <div className="grid grid-cols-4 gap-3">
            <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
              <div className="text-xs text-slate-500">已归类 AI 项目组</div>
              <div className="text-lg font-semibold text-slate-900 tabular-nums mt-0.5">
                {report.groups.length} 组
              </div>
            </div>
            <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
              <div className="text-xs text-slate-500">AI 项目与生态总占用</div>
              <div className="text-lg font-semibold text-slate-900 tabular-nums mt-0.5">
                {formatBytes(report.total_bytes)}
              </div>
            </div>
            <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
              <div className="text-xs text-slate-500">可无损瘦身（依赖/构建缓存）</div>
              <div className="text-lg font-semibold text-teal-700 tabular-nums mt-0.5">
                {formatBytes(report.total_reclaimable_bytes)}
              </div>
            </div>
            <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
              <div className="text-xs text-slate-500">分析耗时</div>
              <div className="text-lg font-semibold text-slate-700 tabular-nums mt-0.5">
                {formatDuration(report.duration_ms)}
              </div>
            </div>
          </div>
        )}

        {loading && !report ? (
          <div className="py-20 text-center text-sm text-slate-500">
            正在深度扫描并归类 C 盘 AI 项目、工作区与模型缓存，请稍候...
          </div>
        ) : visibleGroups.length === 0 ? (
          <div className="py-16 text-center text-xs text-slate-500 bg-white rounded-xl border border-slate-200">
            当前筛选条件下暂无匹配的 AI 项目目录。可点击右上角“添加扫描目录”指定其他项目位置。
          </div>
        ) : (
          <div className="space-y-3">
            {visibleGroups.map((group) => {
              const expanded = expandedGroups.has(group.group_id);
              const allChecked = group.items.every((i) => selectedPaths.has(i.path));
              const someChecked =
                !allChecked && group.items.some((i) => selectedPaths.has(i.path));
              const groupCacheDirs = group.items.flatMap((i) => i.cleanable_subdirs);

              return (
                <div
                  key={group.group_id}
                  className="bg-white rounded-xl border border-slate-200 overflow-hidden"
                >
                  {/* Group header */}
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

                      {/* Main Content summary */}
                      <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                        <strong className="text-slate-700 font-medium">主要内容：</strong>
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

                  {/* Expanded sub-items */}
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
                                onClick={() => void api.revealInExplorer(item.path)}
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
        )}
      </div>

      {/* Bottom Sticky Action Bar */}
      <div className="px-6 py-3.5 bg-white border-t border-slate-200 flex items-center justify-between gap-4">
        <div className="flex items-center gap-4">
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

          <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 bg-slate-50 px-3 py-1.5 rounded-md border border-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={useRecycleBin}
              onChange={(e) => setUseRecycleBin(e.target.checked)}
              className="rounded border-slate-300 text-teal-700"
            />
            <ShieldCheck className="w-3.5 h-3.5 text-teal-700" />
            <span>优先移入回收站（可反悔）</span>
          </label>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() =>
              setConfirmAction({
                mode: "caches_only",
                paths: selectedStats.cacheDirs,
                estBytes: selectedStats.cacheBytes,
                title: `批量瘦身 ${selectedStats.count} 个项目的依赖与构建缓存（保留源码）`,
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
              })
            }
            disabled={selectedStats.count === 0 || cleaning}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-40 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            删除所选项目
          </button>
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
              预计释放{" "}
              <strong className="text-slate-900">
                {formatBytes(confirmAction.estBytes)}
              </strong>
              （共 {confirmAction.paths.length} 个目标目录）。
              {useRecycleBin ? (
                <span className="block mt-1 text-teal-800">
                  当前已开启「移入回收站」，清理后如后悔可在 Windows 回收站中还原。
                </span>
              ) : (
                <span className="block mt-1 text-red-700 font-medium">
                  注意：当前已关闭回收站，目标目录将被直接永久删除，无法恢复！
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
                  confirmAction.mode === "caches_only"
                    ? "bg-teal-700 hover:bg-teal-800"
                    : "bg-red-600 hover:bg-red-700"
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
