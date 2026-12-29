import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  FolderOpen,
  History,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { api, formatBytes, formatDuration } from "../lib/api";
import { formatScanClock } from "../lib/scanCache";
import type {
  CleanExecutionReport,
  OrphanLeftoverReport,
  RuleScanResult,
} from "../types";

const CATEGORY_LABELS: Record<string, string> = {
  all: "全部分类",
  system: "系统垃圾",
  browser: "浏览器缓存",
  office_im: "微信与办公",
  developer: "开发者缓存",
  gpu_media: "显卡与影音",
  legacy_backup: "旧版与残余",
};

const RISK_META: Record<
  string,
  { label: string; badgeClass: string; tip: string }
> = {
  safe: {
    label: "安全",
    badgeClass: "bg-teal-50 text-teal-800 border-teal-200",
    tip: "可再生缓存，清理不影响数据",
  },
  recommended: {
    label: "推荐",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
    tip: "建议按需清理，不影响个人文件",
  },
  advanced: {
    label: "进阶",
    badgeClass: "bg-red-50 text-red-700 border-red-200",
    tip: "涉及系统组件或大仓库，请阅读说明后再选",
  },
};

interface CleanerPageProps {
  onRefreshOverview: () => void;
}

export const CleanerPage: React.FC<CleanerPageProps> = ({
  onRefreshOverview,
}) => {
  const [viewMode, setViewMode] = useState<"rules" | "orphans">("rules");
  const [results, setResults] = useState<RuleScanResult[]>([]);
  const [lastScannedAt, setLastScannedAt] = useState<Date | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [category, setCategory] = useState<string>("all");
  const [scanning, setScanning] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [useRecycleBin, setUseRecycleBin] = useState(true);
  const [report, setReport] = useState<CleanExecutionReport | null>(null);
  const [confirmAdvancedOpen, setConfirmAdvancedOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Historical / Orphan uninstalled app leftover state
  const [orphanReport, setOrphanReport] = useState<OrphanLeftoverReport | null>(null);
  const [orphanLoading, setOrphanLoading] = useState(false);
  const [orphanSelected, setOrphanSelected] = useState<Set<string>>(new Set());
  const [orphanFeedback, setOrphanFeedback] = useState<string | null>(null);

  const runOrphanScan = async () => {
    setOrphanLoading(true);
    setErrorMsg(null);
    setOrphanFeedback(null);
    try {
      const data = await api.scanOrphanAppLeftovers();
      setOrphanReport(data);
      // Do not auto-select medium confidence; leave unchecked by default for safety, user can click "仅选高置信度"
      setOrphanSelected(new Set());
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setOrphanLoading(false);
    }
  };

  const handleOpenOrphans = () => {
    setViewMode("orphans");
    if (!orphanReport && !orphanLoading) {
      void runOrphanScan();
    }
  };

  const orphanSelectedStats = useMemo(() => {
    let bytes = 0;
    for (const item of orphanReport?.items ?? []) {
      if (orphanSelected.has(item.path)) bytes += item.size_bytes;
    }
    return { count: orphanSelected.size, bytes };
  }, [orphanReport, orphanSelected]);

  const pruneOrphansLocally = (removedPaths: string[]) => {
    const rmSet = new Set(removedPaths.map((p) => p.toLowerCase()));
    setOrphanReport((prev) => {
      if (!prev) return prev;
      const items = prev.items.filter((it) => !rmSet.has(it.path.toLowerCase()));
      return {
        ...prev,
        items,
        total_bytes: items.reduce((s, i) => s + i.size_bytes, 0),
        high_confidence_bytes: items
          .filter((i) => i.confidence === "high")
          .reduce((s, i) => s + i.size_bytes, 0),
      };
    });
    setOrphanSelected(new Set());
  };

  const handleCleanOrphans = async () => {
    if (orphanSelected.size === 0) return;
    const chosen = Array.from(orphanSelected);
    setCleaning(true);
    setErrorMsg(null);
    try {
      const msg = await api.cleanOrphanAppLeftovers(chosen, useRecycleBin);
      setOrphanFeedback(msg);
      pruneOrphansLocally(chosen);
      onRefreshOverview();
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setCleaning(false);
    }
  };

  const handleQuarantineOrphans = async () => {
    if (orphanSelected.size === 0) return;
    const chosen = Array.from(orphanSelected);
    setCleaning(true);
    setErrorMsg(null);
    try {
      const msg = await api.quarantinePaths(
        chosen,
        "cleaner",
        "历史已卸载应用残留目录"
      );
      setOrphanFeedback(msg);
      pruneOrphansLocally(chosen);
      onRefreshOverview();
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setCleaning(false);
    }
  };

  const handleImportRules = async () => {
    const file = await api.pickFile("选择自定义清理规则 JSON 文件");
    if (!file) return;
    setErrorMsg(null);
    try {
      const msg = await api.importCustomRules(file);
      setOrphanFeedback(msg);
      await runScan();
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleExportTemplate = async () => {
    const dest = await api.pickSaveJson("diskpure_custom_rules_template.json");
    if (!dest) return;
    setErrorMsg(null);
    try {
      const msg = await api.exportRulesTemplate(dest);
      setOrphanFeedback(msg);
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const runScan = async () => {
    setScanning(true);
    setErrorMsg(null);
    setReport(null);
    try {
      const data = await api.scanCleanRules();
      setResults(data);
      setLastScannedAt(new Date());
      const nextSel = new Set<string>();
      for (const item of data) {
        if (item.rule.default_checked && item.total_bytes > 0) {
          nextSel.add(item.rule.id);
        }
      }
      setSelectedIds(nextSel);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    void runScan();
  }, []);

  const categoryCounts = useMemo(() => {
    const map: Record<string, { count: number; bytes: number }> = {
      all: { count: results.length, bytes: 0 },
    };
    for (const r of results) {
      map.all.bytes += r.total_bytes;
      const cat = r.rule.category;
      if (!map[cat]) map[cat] = { count: 0, bytes: 0 };
      map[cat].count += 1;
      map[cat].bytes += r.total_bytes;
    }
    return map;
  }, [results]);

  const visibleResults = useMemo(() => {
    const filtered =
      category === "all"
        ? results
        : results.filter((r) => r.rule.category === category);
    return [...filtered].sort((a, b) => b.total_bytes - a.total_bytes);
  }, [results, category]);

  const selectedStats = useMemo(() => {
    let bytes = 0;
    let files = 0;
    let hasAdvanced = false;
    for (const r of results) {
      if (selectedIds.has(r.rule.id)) {
        bytes += r.total_bytes;
        files += r.file_count;
        if (r.rule.risk === "advanced" || r.rule.action === "recycle_bin") {
          hasAdvanced = true;
        }
      }
    }
    return { bytes, files, count: selectedIds.size, hasAdvanced };
  }, [results, selectedIds]);

  const toggleRule = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectPreset = (mode: "safe" | "safe_rec" | "none") => {
    if (mode === "none") {
      setSelectedIds(new Set());
      return;
    }
    const next = new Set<string>();
    for (const r of results) {
      if (mode === "safe" && r.rule.risk === "safe" && r.rule.action !== "recycle_bin" && r.total_bytes > 0) {
        next.add(r.rule.id);
      } else if (
        mode === "safe_rec" &&
        (r.rule.risk === "safe" || r.rule.risk === "recommended") &&
        r.rule.action !== "recycle_bin" &&
        r.total_bytes > 0
      ) {
        next.add(r.rule.id);
      }
    }
    setSelectedIds(next);
  };

  const performClean = async () => {
    setConfirmAdvancedOpen(false);
    setCleaning(true);
    setErrorMsg(null);
    try {
      const rep = await api.executeCleanRules(
        Array.from(selectedIds),
        useRecycleBin
      );
      setReport(rep);
      // Optimistically update cleaned rules locally without triggering a full disk rescan
      const summaryById = new Map(rep.rule_summaries.map((s) => [s.rule_id, s]));
      setResults((prev) =>
        prev.map((item) => {
          const sum = summaryById.get(item.rule.id);
          if (!sum) return item;
          const remBytes = Math.max(0, item.total_bytes - sum.reclaimed_bytes);
          const remFiles = Math.max(0, item.file_count - sum.deleted_files);
          return {
            ...item,
            total_bytes: remBytes,
            file_count: remFiles,
            hits: remBytes === 0 ? [] : item.hits,
          };
        })
      );
      setSelectedIds(new Set());
      onRefreshOverview();
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setCleaning(false);
    }
  };

  const handleCleanClick = () => {
    if (selectedStats.count === 0) return;
    if (selectedStats.hasAdvanced || !useRecycleBin) {
      setConfirmAdvancedOpen(true);
    } else {
      void performClean();
    }
  };

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">全量垃圾清理</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            覆盖系统缓存、浏览器、微信/办公、开发者依赖与显卡残余，所有命中路径透明可查
            {lastScannedAt && (
              <span className="ml-2 text-teal-700 tabular-nums">
                · 缓存于 {formatScanClock(lastScannedAt)}（切换板块不重扫）
              </span>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => void handleImportRules()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 rounded-md border border-slate-200 transition-colors cursor-pointer"
            title="导入 Winapp2 风格自定义 JSON 清理规则"
          >
            <Upload className="w-3.5 h-3.5 text-teal-700" />
            导入规则
          </button>
          <button
            onClick={() => void handleExportTemplate()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-white hover:bg-slate-50 rounded-md border border-slate-200 transition-colors cursor-pointer"
            title="导出自定义规则 JSON 模板"
          >
            <Download className="w-3.5 h-3.5" />
            模板
          </button>
          <button
            onClick={() => selectPreset("safe")}
            className="px-2.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 rounded-md border border-teal-200 transition-colors cursor-pointer"
          >
            仅选安全项
          </button>
          <button
            onClick={() => selectPreset("safe_rec")}
            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 rounded-md border border-slate-200 transition-colors cursor-pointer"
          >
            安全 + 推荐
          </button>
          <button
            onClick={() => selectPreset("none")}
            className="px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:text-slate-800 px-2 py-1.5 cursor-pointer"
          >
            清空勾选
          </button>
          <button
            onClick={() => void runScan()}
            disabled={scanning || cleaning}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? "animate-spin" : ""}`} />
            {scanning ? "扫描中..." : "重新扫描"}
          </button>
        </div>
      </div>

      {/* Category filter strip */}
      <div className="px-6 py-2.5 bg-white border-b border-slate-200 flex items-center gap-1.5 overflow-x-auto">
        {Object.entries(CATEGORY_LABELS).map(([key, label]) => {
          const stat = categoryCounts[key];
          const active = viewMode === "rules" && category === key;
          return (
            <button
              key={key}
              onClick={() => {
                setViewMode("rules");
                setCategory(key);
              }}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors cursor-pointer flex items-center gap-1.5 ${
                active
                  ? "bg-teal-700 text-white"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <span>{label}</span>
              {stat && stat.bytes > 0 && (
                <span
                  className={`tabular-nums text-[11px] px-1.5 py-0.2 rounded ${
                    active
                      ? "bg-white/20 text-white"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {formatBytes(stat.bytes)}
                </span>
              )}
            </button>
          );
        })}

        <div className="h-4 w-px bg-slate-200 mx-1 shrink-0" />

        <button
          onClick={handleOpenOrphans}
          className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
            viewMode === "orphans"
              ? "bg-amber-600 text-white"
              : "text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200"
          }`}
        >
          <History className="w-3.5 h-3.5" />
          <span>历史应用残留检查</span>
          {orphanReport && orphanReport.items.length > 0 && (
            <span
              className={`tabular-nums text-[11px] px-1.5 py-0.2 rounded ${
                viewMode === "orphans"
                  ? "bg-white/20 text-white"
                  : "bg-amber-200/70 text-amber-900"
              }`}
            >
              {orphanReport.items.length}
            </span>
          )}
        </button>
      </div>

      {/* Main list */}
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {viewMode === "orphans" ? (
          <div className="space-y-3">
            {orphanFeedback && (
              <div className="p-3.5 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-900 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0" />
                  <span>{orphanFeedback}</span>
                </div>
                <button
                  onClick={() => setOrphanFeedback(null)}
                  className="text-teal-700 hover:underline cursor-pointer"
                >
                  关闭
                </button>
              </div>
            )}

            <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-4 flex items-center justify-between gap-4 flex-wrap text-xs">
              <div className="space-y-1">
                <div className="font-semibold text-amber-950 flex items-center gap-1.5">
                  <History className="w-4 h-4 text-amber-700" />
                  历史已卸载应用残留检查（AppData / ProgramData / Program Files）
                </div>
                <p className="text-amber-900/85">
                  交叉比对当前全部已安装程序、App Paths 注册表、桌面与开始菜单快捷方式及近 14 天活跃度，找出早已卸载但仍遗留在 C 盘的孤儿文件夹。清理默认移入回收站，安全可反悔。
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => {
                    const next = new Set<string>();
                    for (const it of orphanReport?.items ?? []) {
                      if (it.confidence === "high") next.add(it.path);
                    }
                    setOrphanSelected(next);
                  }}
                  className="px-2.5 py-1.5 rounded-md bg-white border border-amber-300 hover:bg-amber-100 text-amber-900 font-medium cursor-pointer"
                >
                  仅选高置信度
                </button>
                <button
                  onClick={() => setOrphanSelected(new Set())}
                  className="px-2 py-1.5 text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  清空
                </button>
                <button
                  onClick={() => void runOrphanScan()}
                  disabled={orphanLoading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 hover:bg-slate-800 text-white font-medium cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${orphanLoading ? "animate-spin" : ""}`} />
                  {orphanLoading ? "排查中..." : "重新排查"}
                </button>
              </div>
            </div>

            {orphanLoading && !orphanReport ? (
              <div className="py-16 text-center text-sm text-slate-500">
                正在交叉比对系统已安装清单、快捷方式与 AppData / Program Files 目录...
              </div>
            ) : orphanReport && orphanReport.items.length === 0 ? (
              <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-xs text-slate-500 space-y-1.5">
                <ShieldCheck className="w-7 h-7 text-teal-700 mx-auto" />
                <div className="text-sm font-semibold text-slate-800">
                  未发现明显的历史已卸载应用残留目录
                </div>
                <p>AppData、ProgramData 与 Program Files 目录目前非常干净。</p>
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
                {(orphanReport?.items ?? []).map((item) => {
                  const checked = orphanSelected.has(item.path);
                  return (
                    <div
                      key={item.path}
                      className={`px-4 py-3 flex items-start gap-3 text-xs ${
                        checked ? "bg-teal-50/40" : "hover:bg-slate-50"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setOrphanSelected((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.path)) next.delete(item.path);
                            else next.add(item.path);
                            return next;
                          });
                        }}
                        className="mt-1 h-4 w-4 rounded border-slate-300 text-teal-700 cursor-pointer"
                      />
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold text-slate-900">
                            {item.name}
                          </span>
                          <span
                            className={`text-[11px] font-medium px-1.5 py-0.5 rounded border ${
                              item.confidence === "high"
                                ? "bg-teal-50 text-teal-800 border-teal-200"
                                : "bg-amber-50 text-amber-800 border-amber-200"
                            }`}
                          >
                            {item.confidence === "high" ? "高置信度残留" : "建议人工核对"}
                          </span>
                          <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                            {item.location_label}
                          </span>
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 tabular-nums">
                            <Clock className="w-3 h-3" />
                            最后活跃：{item.last_modified}（{item.inactive_days} 天未动）
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 truncate">
                          {item.path}
                        </div>
                        <div className="text-slate-600">{item.reason}</div>
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0 tabular-nums">
                        <div className="text-right">
                          <div className="text-sm font-semibold text-slate-900">
                            {formatBytes(item.size_bytes)}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {item.file_count.toLocaleString()} 个文件
                          </div>
                        </div>
                        <button
                          onClick={() => void api.revealInExplorer(item.path)}
                          className="p-1.5 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 cursor-pointer"
                          title="打开文件夹确认内容"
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
        ) : (
        <>

        {report && (
          <div className="p-4 rounded-lg bg-teal-50 border border-teal-200">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-5 h-5 text-teal-700 mt-0.5 shrink-0" />
                <div>
                  <div className="text-sm font-semibold text-teal-950">
                    清理完成，共释放 {formatBytes(report.reclaimed_bytes)}
                  </div>
                  <p className="text-xs text-teal-800 mt-0.5 tabular-nums">
                    处理 {report.deleted_files.toLocaleString()} 个文件（方式：
                    {report.used_recycle_bin ? "已移入回收站，可随时还原" : "已直接删除"}
                    ），跳过占用/受保护项 {report.failed_count} 个，耗时{" "}
                    {formatDuration(report.duration_ms)}。
                  </p>
                </div>
              </div>
              <button
                onClick={() => setReport(null)}
                className="text-xs text-teal-700 hover:underline cursor-pointer"
              >
                关闭提示
              </button>
            </div>
            {report.failures.length > 0 && (
              <details className="mt-2.5 text-xs text-teal-900">
                <summary className="cursor-pointer font-medium">
                  查看被安全跳过的占用文件 ({report.failures.length})
                </summary>
                <div className="mt-1.5 max-h-28 overflow-y-auto bg-white/80 rounded border border-teal-200 p-2 space-y-1 font-mono text-[11px]">
                  {report.failures.map((f, idx) => (
                    <div key={idx} className="truncate text-slate-600">
                      {f.path} — {f.reason}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}

        {scanning && results.length === 0 ? (
          <div className="py-20 text-center text-sm text-slate-500">
            正在并行扫描系统与常用软件缓存目录...
          </div>
        ) : (
          <div className="bg-white rounded-lg border border-slate-200 divide-y divide-slate-100">
            {visibleResults.map((item) => {
              const { rule } = item;
              const checked = selectedIds.has(rule.id);
              const expanded = expandedIds.has(rule.id);
              const risk = RISK_META[rule.risk] ?? RISK_META.recommended;
              const hasPayload =
                item.total_bytes > 0 ||
                item.file_count > 0 ||
                rule.action === "dism_component_cleanup";

              return (
                <div
                  key={rule.id}
                  className={`transition-colors ${
                    checked ? "bg-teal-50/35" : "hover:bg-slate-50/70"
                  }`}
                >
                  <div className="px-4 py-3 flex items-start gap-3">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!hasPayload && rule.action === "files"}
                      onChange={() => toggleRule(rule.id)}
                      className="mt-1 h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600 cursor-pointer disabled:opacity-30"
                    />

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-slate-900">
                          {rule.name}
                        </span>
                        <span
                          title={risk.tip}
                          className={`text-[11px] font-medium px-1.5 py-0.5 rounded border ${risk.badgeClass}`}
                        >
                          {risk.label}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {CATEGORY_LABELS[rule.category] ?? rule.category}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                        {rule.description}
                      </p>
                      {rule.warning && (
                        <p className="text-xs text-amber-700 mt-1 flex items-center gap-1">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>{rule.warning}</span>
                        </p>
                      )}
                      {item.note && (
                        <p className="text-xs text-teal-700 mt-1">{item.note}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <div className="text-right tabular-nums">
                        <div
                          className={`text-sm font-semibold ${
                            item.total_bytes > 0
                              ? "text-slate-900"
                              : "text-slate-400"
                          }`}
                        >
                          {rule.action === "dism_component_cleanup"
                            ? "原生 DISM"
                            : formatBytes(item.total_bytes)}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {item.file_count > 0
                            ? `${item.file_count.toLocaleString()} 个文件`
                            : rule.action === "dism_component_cleanup"
                            ? "按需深度回收"
                            : "无需清理"}
                        </div>
                      </div>

                      {item.hits.length > 0 && (
                        <button
                          onClick={() => toggleExpand(rule.id)}
                          className="p-1 rounded hover:bg-slate-200/70 text-slate-500 cursor-pointer"
                          title="展开命中路径"
                        >
                          {expanded ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {expanded && item.hits.length > 0 && (
                    <div className="px-11 pb-3 space-y-1">
                      {item.hits.map((hit) => (
                        <div
                          key={hit.path}
                          className="flex items-center justify-between gap-3 px-2.5 py-1.5 rounded bg-slate-50 border border-slate-200/80 text-xs"
                        >
                          <span className="font-mono text-[11px] text-slate-600 truncate">
                            {hit.path}
                          </span>
                          <div className="flex items-center gap-2.5 shrink-0 tabular-nums">
                            <span className="text-slate-700 font-medium">
                              {formatBytes(hit.size_bytes)}
                            </span>
                            <button
                              onClick={() => void api.revealInExplorer(hit.path)}
                              className="text-teal-700 hover:text-teal-900 cursor-pointer"
                              title="在资源管理器中查看"
                            >
                              <FolderOpen className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        </>
        )}
      </div>

      {/* Sticky Bottom Execution Bar */}
      <div className="px-6 py-3.5 bg-white border-t border-slate-200 flex items-center justify-between gap-4">
        <div className="flex items-center gap-5">
          {viewMode === "orphans" ? (
            <div>
              <div className="text-xs text-slate-500">已勾选历史应用残留</div>
              <div className="text-lg font-semibold text-amber-700 tabular-nums leading-tight">
                {formatBytes(orphanSelectedStats.bytes)}
                <span className="text-xs font-normal text-slate-500 ml-2">
                  ({orphanSelectedStats.count} 个历史目录)
                </span>
              </div>
            </div>
          ) : (
            <div>
              <div className="text-xs text-slate-500">已勾选预计释放</div>
              <div className="text-lg font-semibold text-teal-800 tabular-nums leading-tight">
                {formatBytes(selectedStats.bytes)}
                <span className="text-xs font-normal text-slate-500 ml-2">
                  ({selectedStats.count} 项规则 / {selectedStats.files.toLocaleString()} 个文件)
                </span>
              </div>
            </div>
          )}

          <label className="inline-flex items-center gap-2 text-xs text-slate-700 bg-slate-50 px-3 py-1.5 rounded-md border border-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={useRecycleBin}
              onChange={(e) => setUseRecycleBin(e.target.checked)}
              className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
            />
            <ShieldCheck className="w-3.5 h-3.5 text-teal-700" />
            <span>优先移入回收站（可反悔）</span>
          </label>
        </div>

        {viewMode === "orphans" ? (
          <div className="flex items-center gap-2">
            <button
              onClick={() => void handleQuarantineOrphans()}
              disabled={orphanSelectedStats.count === 0 || cleaning || orphanLoading}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-xs font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 disabled:opacity-45 transition-colors cursor-pointer"
            >
              <Archive className="w-4 h-4" />
              移入隔离区（可随时还原）
            </button>
            <button
              onClick={() => void handleCleanOrphans()}
              disabled={orphanSelectedStats.count === 0 || cleaning || orphanLoading}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-45 transition-colors cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              {cleaning ? "正在清理残留..." : "清理选中残留"}
            </button>
          </div>
        ) : (
          <button
            onClick={handleCleanClick}
            disabled={selectedStats.count === 0 || cleaning || scanning}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-45 transition-colors cursor-pointer"
          >
            {cleaning ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                正在安全清理...
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                开始清理
              </>
            )}
          </button>
        )}
      </div>

      {/* Secondary confirmation modal for advanced / permanent deletion */}
      {confirmAdvancedOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-5 shadow-xl">
            <div className="flex items-center gap-2.5 text-amber-700">
              <AlertTriangle className="w-5 h-5" />
              <h2 className="text-base font-semibold text-slate-900">
                确认执行清理
              </h2>
            </div>
            <p className="text-xs text-slate-600 mt-2.5 leading-relaxed">
              你即将清理{" "}
              <strong className="text-slate-900">
                {selectedStats.count} 项规则（约 {formatBytes(selectedStats.bytes)}）
              </strong>
              。
              {!useRecycleBin && (
                <span className="block mt-1.5 text-red-700 font-medium">
                  当前已关闭“移入回收站”，文件将被直接永久删除。
                </span>
              )}
              {selectedStats.hasAdvanced && (
                <span className="block mt-1.5 text-amber-800">
                  所选内容包含进阶项（如 WinSxS / Windows.old / 回收站 / 本地依赖仓库），执行后部分操作不可逆。
                </span>
              )}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setConfirmAdvancedOpen(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => void performClean()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                确认并清理
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
