import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  HardDrive,
  Link2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { api, formatBytes, formatDuration } from "../lib/api";
import type {
  DriveInfo,
  ScatterAppGroup,
  ScatterOrganizeRecord,
  ScatterScanReport,
} from "../types";

interface ScatterPageProps {
  drives: DriveInfo[];
  onRefreshOverview: () => void;
}

export const ScatterPage: React.FC<ScatterPageProps> = ({
  drives,
  onRefreshOverview,
}) => {
  const defaultDrive =
    drives.find((d) => !d.is_system_drive)?.letter ?? drives[0]?.letter ?? "D:\\";

  const [rootPath, setRootPath] = useState<string>(defaultDrive);
  const [report, setReport] = useState<ScatterScanReport | null>(null);
  const [records, setRecords] = useState<ScatterOrganizeRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null);
  const [busyRecordId, setBusyRecordId] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [groupChecked, setGroupChecked] = useState<Record<string, Set<string>>>({});
  const [groupTargetDirs, setGroupTargetDirs] = useState<Record<string, string>>({});
  const [updateShortcuts, setUpdateShortcuts] = useState(true);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const loadRecords = async () => {
    try {
      const list = await api.listScatterRecords();
      setRecords(list);
    } catch {
      // ignore
    }
  };

  const runScan = async (overridePath?: string) => {
    const p = (overridePath ?? rootPath).trim();
    if (!p) return;
    setRootPath(p);
    setLoading(true);
    setFeedback(null);
    try {
      const data = await api.scanScatteredSoftware(p);
      setReport(data);
      const nextChecked: Record<string, Set<string>> = {};
      const nextTargets: Record<string, string> = {};
      const nextExp = new Set<string>();
      for (const g of data.groups) {
        nextTargets[g.group_id] = g.suggested_folder;
        // Auto-check all items in high/medium confidence groups, leave unclassified unchecked by default
        nextChecked[g.group_id] = new Set(
          g.confidence === "unclassified" ? [] : g.entries.map((e) => e.path)
        );
        if (g.confidence === "high" && nextExp.size < 2) {
          nextExp.add(g.group_id);
        }
      }
      setGroupChecked(nextChecked);
      setGroupTargetDirs(nextTargets);
      setExpandedGroups(nextExp);
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRecords();
    void runScan(defaultDrive);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleExpand = (gid: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(gid)) next.delete(gid);
      else next.add(gid);
      return next;
    });
  };

  const toggleEntry = (gid: string, path: string) => {
    setGroupChecked((prev) => {
      const cur = new Set(prev[gid] ?? []);
      if (cur.has(path)) cur.delete(path);
      else cur.add(path);
      return { ...prev, [gid]: cur };
    });
  };

  const toggleAllInGroup = (group: ScatterAppGroup) => {
    const cur = groupChecked[group.group_id] ?? new Set();
    const allSel = cur.size === group.entries.length;
    setGroupChecked((prev) => ({
      ...prev,
      [group.group_id]: allSel
        ? new Set()
        : new Set(group.entries.map((e) => e.path)),
    }));
  };

  const pruneScatterEntriesLocally = (removedPaths: string[]) => {
    const rmSet = new Set(removedPaths.map((p) => p.toLowerCase()));
    setReport((prev) => {
      if (!prev) return prev;
      const groups = prev.groups
        .map((g) => {
          const entries = g.entries.filter(
            (e) => !rmSet.has(e.path.toLowerCase())
          );
          return {
            ...g,
            entries,
            total_bytes: entries.reduce((s, e) => s + e.size_bytes, 0),
          };
        })
        .filter((g) => g.entries.length > 0);
      return {
        ...prev,
        groups,
        total_scattered_items: groups.reduce((s, g) => s + g.entries.length, 0),
        total_scattered_bytes: groups.reduce((s, g) => s + g.total_bytes, 0),
      };
    });
  };

  const handleOrganize = async (group: ScatterAppGroup) => {
    const chosen = Array.from(groupChecked[group.group_id] ?? []);
    const targetDir = (
      groupTargetDirs[group.group_id] ?? group.suggested_folder
    ).trim();
    if (chosen.length === 0 || !targetDir) return;

    setBusyGroupId(group.group_id);
    setFeedback(null);
    try {
      const rec = await api.organizeScatterEntries(
        group.app_name,
        rootPath,
        targetDir,
        chosen,
        updateShortcuts
      );
      setFeedback({
        ok: true,
        text: `已将「${rec.app_name}」的 ${rec.moved_entries.length} 个散落文件/目录安全收纳至 ${rec.target_dir}，并同步修复了 ${rec.updated_shortcuts.length} 个快捷方式。若软件运行异常，可在下方管理台随时「一键还原」。`,
      });
      pruneScatterEntriesLocally(chosen);
      await loadRecords();
      onRefreshOverview();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setBusyGroupId(null);
    }
  };

  const handleDeleteSelected = async (group: ScatterAppGroup) => {
    const chosen = Array.from(groupChecked[group.group_id] ?? []);
    if (chosen.length === 0) return;
    setBusyGroupId(group.group_id);
    setFeedback(null);
    try {
      const msg = await api.deleteScatterEntries(chosen, true);
      setFeedback({ ok: true, text: msg });
      pruneScatterEntriesLocally(chosen);
      onRefreshOverview();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setBusyGroupId(null);
    }
  };

  const handleLaunchUninstall = async (group: ScatterAppGroup) => {
    if (!group.uninstall_string) return;
    setFeedback(null);
    try {
      const msg = await api.launchAppUninstaller(
        group.uninstall_string,
        group.app_name
      );
      setFeedback({ ok: true, text: msg });
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    }
  };

  const handleRestore = async (recordId: string) => {
    setBusyRecordId(recordId);
    setFeedback(null);
    try {
      const msg = await api.restoreScatterRecord(recordId);
      setFeedback({ ok: true, text: msg });
      await loadRecords();
      await runScan();
      onRefreshOverview();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setBusyRecordId(null);
    }
  };

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
            <Boxes className="w-5 h-5 text-teal-700" />
            散落软件归整治理
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            通过 PE 版本签名、安装时间聚簇、注册表与快捷方式反查，把散落在盘符根目录的软件文件按软件自动聚类，支持独立收纳、自动修快捷方式与随时一键还原
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-1">
            {drives.map((d) => (
              <button
                key={d.letter}
                onClick={() => void runScan(d.letter)}
                className={`px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors cursor-pointer inline-flex items-center gap-1 ${
                  rootPath.toUpperCase() === d.letter.toUpperCase()
                    ? "bg-teal-700 text-white border-teal-700"
                    : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                }`}
              >
                <HardDrive className="w-3.5 h-3.5" />
                {d.letter.replace("\\", "")}
              </button>
            ))}
          </div>

          <button
            onClick={async () => {
              const picked = await api.pickDirectory("选择要排查散落软件的目录");
              if (picked) void runScan(picked);
            }}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer"
          >
            自定义目录
          </button>
          <button
            onClick={() => void runScan()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            {loading ? "指纹聚类中..." : "重新扫描"}
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {feedback && (
          <div
            className={`p-3.5 rounded-lg border text-xs flex items-start gap-2.5 ${
              feedback.ok
                ? "bg-teal-50 border-teal-200 text-teal-900"
                : "bg-red-50 border-red-200 text-red-700"
            }`}
          >
            {feedback.ok ? (
              <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            )}
            <span className="leading-relaxed">{feedback.text}</span>
          </div>
        )}

        {/* Option & Summary strip */}
        {report && (
          <div className="bg-white rounded-xl border border-slate-200 p-4 flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-6 text-xs tabular-nums">
              <div>
                <div className="text-slate-500">当前分析目录</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">
                  {report.root_path}
                </div>
              </div>
              <div>
                <div className="text-slate-500">识别散落项</div>
                <div className="font-semibold text-slate-900 mt-0.5">
                  {report.total_scattered_items} 项 ({formatBytes(report.total_scattered_bytes)})
                </div>
              </div>
              <div>
                <div className="text-slate-500">自动聚类软件组</div>
                <div className="font-semibold text-teal-700 mt-0.5">
                  {report.groups.length} 组 · 耗时 {formatDuration(report.duration_ms)}
                </div>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-700 bg-slate-50 px-3 py-1.5 rounded-md border border-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={updateShortcuts}
                onChange={(e) => setUpdateShortcuts(e.target.checked)}
                className="rounded border-slate-300 text-teal-700"
              />
              <Link2 className="w-3.5 h-3.5 text-teal-700" />
              <span>收纳时自动修复桌面 / 开始菜单快捷方式</span>
            </label>
          </div>
        )}

        {/* Groups list */}
        {loading && !report ? (
          <div className="py-16 text-center text-sm text-slate-500">
            正在读取 {rootPath} 下所有可执行文件 PE 签名、注册表与快捷方式...
          </div>
        ) : report && report.groups.length === 0 ? (
          <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-xs text-slate-500 space-y-1.5">
            <ShieldCheck className="w-8 h-8 text-teal-700 mx-auto" />
            <div className="text-sm font-semibold text-slate-800">
              {report.root_path} 非常整洁！
            </div>
            <p>未检测到散落在根目录的软件程序文件或运行库碎片，无需归整。</p>
          </div>
        ) : (
          <div className="space-y-3">
            {(report?.groups ?? []).map((group) => {
              const expanded = expandedGroups.has(group.group_id);
              const checkedSet = groupChecked[group.group_id] ?? new Set();
              const targetDir =
                groupTargetDirs[group.group_id] ?? group.suggested_folder;
              const isBusy = busyGroupId === group.group_id;

              return (
                <div
                  key={group.group_id}
                  className="bg-white rounded-xl border border-slate-200 overflow-hidden"
                >
                  <div className="px-4 py-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold text-slate-900">
                            {group.app_name}
                          </span>
                          {group.publisher && (
                            <span className="text-[11px] text-slate-500">
                              {group.publisher}
                            </span>
                          )}
                          <span
                            className={`text-[11px] px-1.5 py-0.5 rounded border font-medium ${
                              group.confidence === "high"
                                ? "bg-teal-50 text-teal-800 border-teal-200"
                                : group.confidence === "medium"
                                ? "bg-amber-50 text-amber-800 border-amber-200"
                                : "bg-slate-100 text-slate-600 border-slate-200"
                            }`}
                          >
                            {group.confidence === "high"
                              ? "高置信度归属"
                              : group.confidence === "medium"
                              ? "独立程序"
                              : "待人工核对"}
                          </span>
                          {group.registry_matched && (
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                              已登记系统卸载
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 tabular-nums">
                            <Clock className="w-3 h-3" />
                            {group.created_at}
                          </span>
                        </div>

                        <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                          {group.risk_note}
                        </p>

                        {group.shortcuts.length > 0 && (
                          <div className="mt-1.5 flex items-center gap-1.5 flex-wrap text-[11px] text-teal-800">
                            <Link2 className="w-3.5 h-3.5 shrink-0" />
                            <span>关联快捷方式：</span>
                            {group.shortcuts.map((sc) => (
                              <span
                                key={sc.lnk_path}
                                className="px-1.5 py-0.5 rounded bg-teal-50 border border-teal-200"
                              >
                                {sc.shortcut_name}.lnk
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right tabular-nums">
                          <div className="text-sm font-semibold text-slate-900">
                            {formatBytes(group.total_bytes)}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            共 {group.entries.length} 项（已选 {checkedSet.size}）
                          </div>
                        </div>
                        <button
                          onClick={() => toggleExpand(group.group_id)}
                          className="p-1.5 rounded hover:bg-slate-200/70 text-slate-500 cursor-pointer"
                          title="展开查看全部散落文件与碎片目录"
                        >
                          {expanded ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Action bar inside card */}
                    <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-3 flex-wrap">
                      <div className="flex items-center gap-2 flex-1 min-w-[260px]">
                        <span className="text-[11px] text-slate-500 shrink-0">
                          收纳到独立目录：
                        </span>
                        <input
                          value={targetDir}
                          onChange={(e) =>
                            setGroupTargetDirs((prev) => ({
                              ...prev,
                              [group.group_id]: e.target.value,
                            }))
                          }
                          className="flex-1 px-2.5 py-1 text-xs font-mono bg-slate-50 border border-slate-200 rounded focus:outline-none focus:border-teal-600 focus:bg-white"
                        />
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {group.uninstall_string && (
                          <button
                            onClick={() => void handleLaunchUninstall(group)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            官方卸载
                          </button>
                        )}
                        <button
                          onClick={() => void handleOrganize(group)}
                          disabled={checkedSet.size === 0 || isBusy}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-45 rounded-md cursor-pointer"
                        >
                          <FolderInput className="w-3.5 h-3.5" />
                          {isBusy ? "收纳中..." : `一键收纳 (${checkedSet.size})`}
                        </button>
                        <button
                          onClick={() => void handleDeleteSelected(group)}
                          disabled={checkedSet.size === 0 || isBusy}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-45 rounded-md cursor-pointer"
                          title="将选中散落项移入回收站"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          移入回收站
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Expanded entries */}
                  {expanded && (
                    <div className="border-t border-slate-200 bg-slate-50/70">
                      <div className="px-4 py-2 border-b border-slate-200/80 flex items-center justify-between text-[11px] text-slate-500">
                        <button
                          onClick={() => toggleAllInGroup(group)}
                          className="text-teal-700 hover:underline font-medium cursor-pointer"
                        >
                          {checkedSet.size === group.entries.length
                            ? "取消全选此组"
                            : "全选此组"}
                        </button>
                        <span>已按体积排序，勾选即可收纳或移入回收站</span>
                      </div>
                      <div className="max-h-72 overflow-y-auto divide-y divide-slate-200/60">
                        {group.entries.map((ent) => {
                          const checked = checkedSet.has(ent.path);
                          return (
                            <label
                              key={ent.path}
                              className="px-4 py-2 flex items-center gap-3 hover:bg-white/80 text-xs cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleEntry(group.group_id, ent.path)}
                                className="rounded border-slate-300 text-teal-700"
                              />
                              {ent.is_dir ? (
                                <Folder className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                              ) : (
                                <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="font-mono text-[11px] text-slate-800 truncate">
                                  {ent.name}
                                </div>
                                <div className="text-[11px] text-slate-400 truncate">
                                  {ent.match_reason} · 创建 {ent.created_at}
                                </div>
                              </div>
                              <span className="font-medium text-slate-700 tabular-nums shrink-0">
                                {formatBytes(ent.size_bytes)}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Organize History & One-click Restore */}
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                已收纳归整记录与一键还原台 ({records.length})
              </h2>
              <p className="text-xs text-slate-500">
                每次收纳均完整记录原路径与快捷方式，若收纳后软件打不开，点“一键还原原位”瞬间无损恢复
              </p>
            </div>
            <button
              onClick={() => void loadRecords()}
              className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              刷新
            </button>
          </div>

          {records.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              暂无收纳记录。
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {records.map((r) => (
                <div
                  key={r.id}
                  className="px-5 py-3 flex items-center justify-between gap-4 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-slate-900">
                        {r.app_name}
                      </span>
                      <span
                        className={`text-[11px] px-1.5 py-0.2 rounded border ${
                          r.status === "organized"
                            ? "bg-teal-50 text-teal-800 border-teal-200"
                            : "bg-slate-100 text-slate-600 border-slate-200"
                        }`}
                      >
                        {r.status === "organized" ? "已收纳生效" : "已还原原位"}
                      </span>
                      <span className="text-slate-500 tabular-nums">
                        {r.moved_entries.length} 项 · {formatBytes(r.moved_bytes)} · 修快捷方式{" "}
                        {r.updated_shortcuts.length} 个
                      </span>
                      <span className="text-slate-400 tabular-nums">
                        {r.created_at}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 truncate">
                      {r.root_path} → {r.target_dir}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => void api.revealInExplorer(r.target_dir)}
                      className="p-1.5 rounded border border-slate-200 hover:bg-slate-50 text-slate-600 cursor-pointer"
                      title="打开收纳目录"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                    {r.status === "organized" && (
                      <button
                        onClick={() => void handleRestore(r.id)}
                        disabled={busyRecordId === r.id}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium cursor-pointer disabled:opacity-50"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        一键还原原位
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
