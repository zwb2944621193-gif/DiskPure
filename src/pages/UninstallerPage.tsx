import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  Package,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api, formatBytes } from "../lib/api";
import type { InstalledApp, LeftoverItem } from "../types";

interface UninstallerPageProps {
  onRefreshOverview: () => void;
}

export const UninstallerPage: React.FC<UninstallerPageProps> = ({
  onRefreshOverview,
}) => {
  const [apps, setApps] = useState<InstalledApp[]>([]);
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<"all" | "desktop" | "store" | "broken">("all");
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set());
  const [batchRunning, setBatchRunning] = useState(false);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );

  // Leftover drawer state
  const [activeApp, setActiveApp] = useState<InstalledApp | null>(null);
  const [leftovers, setLeftovers] = useState<LeftoverItem[]>([]);
  const [selectedLeftoverPaths, setSelectedLeftoverPaths] = useState<
    Set<string>
  >(new Set());
  const [scanningLeftovers, setScanningLeftovers] = useState(false);
  const [cleaningLeftovers, setCleaningLeftovers] = useState(false);

  const loadApps = async () => {
    setLoading(true);
    try {
      const list = await api.listInstalledApps();
      setApps(list);
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadApps();
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return apps.filter((a) => {
      if (sourceFilter === "store" && a.source !== "Store (UWP)") return false;
      if (sourceFilter === "desktop" && a.source === "Store (UWP)") return false;
      if (sourceFilter === "broken" && !a.is_broken) return false;
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        a.publisher.toLowerCase().includes(q)
      );
    });
  }, [apps, query, sourceFilter]);

  const handleUninstall = async (app: InstalledApp) => {
    setFeedback(null);
    try {
      let msg = "";
      if (app.source === "Store (UWP)" && app.package_full_name) {
        msg = await api.uninstallStoreApp(app.package_full_name, app.name);
        await loadApps();
        onRefreshOverview();
      } else {
        msg = await api.launchAppUninstaller(
          app.uninstall_string || app.quiet_uninstall_string,
          app.name
        );
      }
      setFeedback({ ok: true, text: msg });
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    }
  };

  const handleRemoveBroken = async (app: InstalledApp) => {
    setFeedback(null);
    try {
      const msg = await api.removeBrokenUninstallEntry(app.registry_key, app.name);
      setFeedback({ ok: true, text: msg });
      await loadApps();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    }
  };

  const handleBatchUninstall = async () => {
    const targets = apps.filter((a) => batchSelected.has(a.id));
    if (targets.length === 0) return;
    setBatchRunning(true);
    setFeedback(null);
    let launched = 0;
    const errs: string[] = [];
    for (const app of targets) {
      try {
        if (app.source === "Store (UWP)" && app.package_full_name) {
          await api.uninstallStoreApp(app.package_full_name, app.name);
        } else {
          await api.launchAppUninstaller(
            app.uninstall_string || app.quiet_uninstall_string,
            app.name
          );
        }
        launched += 1;
      } catch (e) {
        errs.push(`${app.name}: ${String(e)}`);
      }
    }
    setBatchSelected(new Set());
    setBatchRunning(false);
    setFeedback({
      ok: errs.length === 0,
      text:
        errs.length === 0
          ? `已依次为 ${launched} 款软件调用官方卸载程序，全部完成后可点击刷新并使用“历史应用残留检查”。`
          : `已处理 ${launched} 款，${errs.length} 款失败：${errs.slice(0, 2).join("；")}`,
    });
    await loadApps();
  };

  const handleScanLeftovers = async (app: InstalledApp) => {
    setActiveApp(app);
    setScanningLeftovers(true);
    setLeftovers([]);
    setSelectedLeftoverPaths(new Set());
    try {
      const items = await api.scanAppLeftovers(
        app.name,
        app.publisher,
        app.install_location
      );
      setLeftovers(items);
      // Pre-select only high-confidence directory leftovers
      const initSel = new Set<string>();
      for (const it of items) {
        if (it.confidence === "high" && it.kind !== "registry") {
          initSel.add(it.path);
        }
      }
      setSelectedLeftoverPaths(initSel);
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setScanningLeftovers(false);
    }
  };

  const handleCleanLeftovers = async () => {
    const chosen = leftovers.filter((l) => selectedLeftoverPaths.has(l.path));
    if (chosen.length === 0) return;
    setCleaningLeftovers(true);
    try {
      const msg = await api.cleanAppLeftovers(chosen, true);
      setFeedback({ ok: true, text: msg });
      setActiveApp(null);
      onRefreshOverview();
      await loadApps();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setCleaningLeftovers(false);
    }
  };

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">软件卸载与残留清理</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            优先调用软件官方卸载程序，卸载后再逐条展示高置信度残留目录与注册表，由你勾选确认后移入回收站
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索软件名或发布者..."
              className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md w-56 focus:outline-none focus:border-teal-600 focus:bg-white"
            />
          </div>
          <button
            onClick={() => void loadApps()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            刷新列表 ({apps.length})
          </button>
        </div>
      </div>

      <div className="px-6 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          {(
            [
              ["all", `全部 (${apps.length})`],
              ["desktop", "桌面软件 (Win32)"],
              ["store", `Store / UWP (${apps.filter((a) => a.source === "Store (UWP)").length})`],
              ["broken", `僵尸损坏项 (${apps.filter((a) => a.is_broken).length})`],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setSourceFilter(k)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                sourceFilter === k
                  ? "bg-teal-700 text-white"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {batchSelected.size > 0 && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-600">
              已勾选 {batchSelected.size} 款软件
            </span>
            <button
              onClick={() => setBatchSelected(new Set())}
              className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              取消
            </button>
            <button
              onClick={() => void handleBatchUninstall()}
              disabled={batchRunning}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-45 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {batchRunning ? "批量调用中..." : `批量依次卸载 (${batchSelected.size})`}
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
        {feedback && (
          <div
            className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
              feedback.ok
                ? "bg-teal-50 border-teal-200 text-teal-900"
                : "bg-red-50 border-red-200 text-red-700"
            }`}
          >
            {feedback.ok ? (
              <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
          <div className="grid grid-cols-12 px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
            <div className="col-span-5">软件名称与发布者</div>
            <div className="col-span-2">版本 / 来源</div>
            <div className="col-span-2 text-right">估算体积</div>
            <div className="col-span-3 text-right">操作</div>
          </div>

          {loading && apps.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              正在读取已安装软件清单...
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filtered.map((app) => (
                <div
                  key={app.id}
                  className="grid grid-cols-12 items-center px-4 py-2.5 hover:bg-slate-50 text-xs gap-2"
                >
                  <div className="col-span-5 min-w-0 flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={batchSelected.has(app.id)}
                      onChange={() => {
                        setBatchSelected((prev) => {
                          const next = new Set(prev);
                          if (next.has(app.id)) next.delete(app.id);
                          else next.add(app.id);
                          return next;
                        });
                      }}
                      className="rounded border-slate-300 text-teal-700 cursor-pointer shrink-0"
                    />
                    <Package className="w-4 h-4 text-slate-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-slate-900 truncate">
                          {app.name}
                        </span>
                        {app.is_broken && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-red-50 text-red-700 border border-red-200 shrink-0">
                            僵尸卸载项
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {app.publisher || "未知发布者"}
                        {app.install_date ? ` · ${app.install_date}` : ""}
                      </div>
                    </div>
                  </div>

                  <div className="col-span-2 min-w-0">
                    <div className="text-slate-700 truncate tabular-nums">
                      {app.version || "-"}
                    </div>
                    <div className="text-[11px] text-slate-400">{app.source}</div>
                  </div>

                  <div className="col-span-2 text-right font-medium text-slate-800 tabular-nums">
                    {app.estimated_size_bytes > 0
                      ? formatBytes(app.estimated_size_bytes)
                      : "-"}
                  </div>

                  <div className="col-span-3 flex items-center justify-end gap-1.5">
                    {app.install_location && (
                      <button
                        onClick={() => void api.revealInExplorer(app.install_location)}
                        className="p-1.5 rounded hover:bg-slate-200 text-slate-500 cursor-pointer"
                        title="打开安装目录"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      onClick={() => void handleScanLeftovers(app)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-teal-200 bg-teal-50 hover:bg-teal-100 text-teal-800 font-medium cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3" />
                      扫残留
                    </button>
                    {app.is_broken && app.registry_key ? (
                      <button
                        onClick={() => void handleRemoveBroken(app)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 font-medium cursor-pointer"
                        title="自动导出 .reg 备份后清理无效注册表登记项"
                      >
                        <Trash2 className="w-3 h-3" />
                        清死项
                      </button>
                    ) : (
                      <button
                        onClick={() => void handleUninstall(app)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 bg-white hover:bg-red-50 hover:text-red-700 hover:border-red-200 text-slate-700 font-medium cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        卸载
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Leftover confirmation modal */}
      {activeApp && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-2xl w-full shadow-xl overflow-hidden flex flex-col max-h-[82vh]">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-900">
                「{activeApp.name}」关联残留扫描
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                请确认软件已完成官方卸载后再勾选以下残留项。文件/目录将默认移入回收站以防误删。
              </p>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {scanningLeftovers ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  正在扫描 AppData、ProgramData 与用户注册表...
                </div>
              ) : leftovers.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  未检测到可安全清理的明确残留项。
                </div>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {leftovers.map((item) => {
                    const checked = selectedLeftoverPaths.has(item.path);
                    return (
                      <label
                        key={item.path}
                        className="px-3.5 py-2.5 flex items-start gap-3 hover:bg-slate-50 cursor-pointer text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            setSelectedLeftoverPaths((prev) => {
                              const next = new Set(prev);
                              if (next.has(item.path)) next.delete(item.path);
                              else next.add(item.path);
                              return next;
                            });
                          }}
                          className="mt-0.5 rounded border-slate-300 text-teal-700"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-slate-800">
                              {item.kind === "registry" ? "注册表键" : "目录残留"}
                            </span>
                            <span
                              className={`text-[11px] px-1.5 py-0.2 rounded border ${
                                item.confidence === "high"
                                  ? "bg-teal-50 text-teal-800 border-teal-200"
                                  : "bg-amber-50 text-amber-800 border-amber-200"
                              }`}
                            >
                              {item.confidence === "high" ? "高置信度" : "建议人工确认"}
                            </span>
                            <span className="text-slate-400">{item.reason}</span>
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 break-all mt-0.5">
                            {item.path}
                          </div>
                        </div>
                        {item.size_bytes > 0 && (
                          <span className="font-semibold text-slate-800 tabular-nums shrink-0">
                            {formatBytes(item.size_bytes)}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
              <span className="text-xs text-slate-500">
                已选 {selectedLeftoverPaths.size} 项
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => setActiveApp(null)}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-md cursor-pointer"
                >
                  关闭
                </button>
                <button
                  onClick={() => void handleCleanLeftovers()}
                  disabled={selectedLeftoverPaths.size === 0 || cleaningLeftovers}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-45 rounded-md cursor-pointer"
                >
                  {cleaningLeftovers ? "清理中..." : "清理选中残留"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
