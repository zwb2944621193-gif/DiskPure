import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  CheckCircle2,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { api, formatBytes } from "../lib/api";
import type { MigrationPreflight, MigrationRecord } from "../types";

interface MoverPageProps {
  initialSourcePath: string;
  onRefreshOverview: () => void;
}

export const MoverPage: React.FC<MoverPageProps> = ({
  initialSourcePath,
  onRefreshOverview,
}) => {
  const [sourcePath, setSourcePath] = useState(initialSourcePath);
  const [destParent, setDestParent] = useState("D:\\DiskPureMoved");
  const [keepBackup, setKeepBackup] = useState(true);
  const [preflight, setPreflight] = useState<MigrationPreflight | null>(null);
  const [checking, setChecking] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [records, setRecords] = useState<MigrationRecord[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  const loadRecords = async () => {
    try {
      const list = await api.listMigrations();
      setRecords(list);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadRecords();
  }, []);

  useEffect(() => {
    if (initialSourcePath) {
      setSourcePath(initialSourcePath);
      setPreflight(null);
    }
  }, [initialSourcePath]);

  const handlePreflight = async () => {
    if (!sourcePath.trim() || !destParent.trim()) return;
    setChecking(true);
    setFeedback(null);
    try {
      const pf = await api.preflightFolderMigration(
        sourcePath.trim(),
        destParent.trim()
      );
      setPreflight(pf);
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setChecking(false);
    }
  };

  const handleExecute = async () => {
    setMigrating(true);
    setFeedback(null);
    try {
      const rec = await api.executeFolderMigration(
        sourcePath.trim(),
        destParent.trim(),
        keepBackup
      );
      setFeedback({
        ok: true,
        text: `已成功将 ${rec.source_path} 无损迁移至 ${rec.target_path}（共 ${rec.file_count.toLocaleString()} 个文件，${formatBytes(rec.moved_bytes)}）。原软件可无缝继续访问。`,
      });
      setPreflight(null);
      await loadRecords();
      onRefreshOverview();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setMigrating(false);
    }
  };

  const handleRemoveBackup = async (id: string) => {
    setBusyId(id);
    setFeedback(null);
    try {
      const msg = await api.deleteMigrationBackup(id);
      setFeedback({ ok: true, text: msg });
      await loadRecords();
      onRefreshOverview();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setBusyId(null);
    }
  };

  const handleRestore = async (id: string) => {
    setBusyId(id);
    setFeedback(null);
    try {
      const msg = await api.restoreFolderMigration(id);
      setFeedback({ ok: true, text: msg });
      await loadRecords();
      onRefreshOverview();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-4 bg-white border-b border-slate-200">
        <h1 className="text-lg font-semibold text-slate-900">无损目录搬家</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          将 C 盘大文件夹完整迁移到 D/E 盘并建立 NTFS 目录联接（Junction），采用 6 步事务校验，失败自动回滚且支持随时一键迁回
        </p>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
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

        {/* Migration Form */}
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                要迁移的源文件夹（如 C 盘大型软件或缓存目录）
              </label>
              <div className="flex gap-2">
                <input
                  value={sourcePath}
                  onChange={(e) => {
                    setSourcePath(e.target.value);
                    setPreflight(null);
                  }}
                  placeholder="例如 C:\Games\MyLargeApp"
                  className="flex-1 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:border-teal-600 focus:bg-white"
                />
                <button
                  onClick={async () => {
                    const p = await api.pickDirectory("选择要迁移的源文件夹");
                    if (p) {
                      setSourcePath(p);
                      setPreflight(null);
                    }
                  }}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer shrink-0"
                >
                  浏览
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                目标盘父目录（建议选择空间充裕的 D / E / F 盘目录）
              </label>
              <div className="flex gap-2">
                <input
                  value={destParent}
                  onChange={(e) => {
                    setDestParent(e.target.value);
                    setPreflight(null);
                  }}
                  placeholder="例如 D:\MovedFolders"
                  className="flex-1 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:border-teal-600 focus:bg-white"
                />
                <button
                  onClick={async () => {
                    const p = await api.pickDirectory("选择目标分区父目录");
                    if (p) {
                      setDestParent(p);
                      setPreflight(null);
                    }
                  }}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer shrink-0"
                >
                  浏览
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={keepBackup}
                onChange={(e) => setKeepBackup(e.target.checked)}
                className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
              />
              <ShieldCheck className="w-4 h-4 text-teal-700" />
              <span>
                迁移后暂时保留原目录备份（.diskpure_bak），验证软件正常后再手动一键清理备份
              </span>
            </label>

            <button
              onClick={() => void handlePreflight()}
              disabled={checking || migrating || !sourcePath.trim() || !destParent.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-45 rounded-md cursor-pointer shrink-0"
            >
              {checking ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              {checking ? "正在执行安全预检..." : "第一步：安全预检"}
            </button>
          </div>

          {/* Preflight result */}
          {preflight && (
            <div
              className={`rounded-lg border p-4 space-y-3 ${
                preflight.can_migrate
                  ? "bg-teal-50/50 border-teal-200"
                  : "bg-red-50/60 border-red-200"
              }`}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  {preflight.can_migrate ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-teal-700" />
                      <span className="text-teal-900">安全预检通过，可以执行无损搬家</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-4 h-4 text-red-600" />
                      <span className="text-red-800">预检拦截：存在安全风险，已禁止迁移</span>
                    </>
                  )}
                </div>
                {preflight.can_migrate && (
                  <button
                    onClick={() => void handleExecute()}
                    disabled={migrating}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-md cursor-pointer"
                  >
                    {migrating ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                    )}
                    {migrating ? "正在校验并搬家..." : "第二步：开始事务搬家"}
                  </button>
                )}
              </div>

              {preflight.blockers.length > 0 && (
                <ul className="space-y-1 text-xs text-red-700 list-disc pl-5">
                  {preflight.blockers.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              )}

              {preflight.warnings.length > 0 && (
                <ul className="space-y-1 text-xs text-amber-800 list-disc pl-5">
                  {preflight.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}

              {preflight.can_migrate && (
                <div className="grid grid-cols-3 gap-3 text-xs bg-white/80 rounded-md border border-teal-200/80 p-3 tabular-nums">
                  <div>
                    <div className="text-slate-500">源目录体积</div>
                    <div className="font-semibold text-slate-900 mt-0.5">
                      {formatBytes(preflight.source_bytes)} ({preflight.source_files.toLocaleString()} 文件)
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">目标分区剩余空间</div>
                    <div className="font-semibold text-teal-800 mt-0.5">
                      {formatBytes(preflight.target_free_bytes)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">迁移后真实落点</div>
                    <div className="font-mono text-[11px] text-slate-700 mt-0.5 truncate">
                      {preflight.suggested_dest_path}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Active Migrations Manager */}
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                已迁移目录管理台 ({records.length})
              </h2>
              <p className="text-xs text-slate-500">
                随时查看联接状态、清理临时备份释放 C 盘，或一键反向迁回原路径
              </p>
            </div>
            <button
              onClick={() => void loadRecords()}
              className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              刷新状态
            </button>
          </div>

          {records.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              暂无迁移记录。你可以在“空间分析”中选中占用较大的非系统文件夹，点击搬家按钮直接带入此处。
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {records.map((r) => (
                <div
                  key={r.id}
                  className="px-5 py-3.5 flex items-center justify-between gap-4 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[11px] font-medium border ${
                          r.status === "active"
                            ? "bg-teal-50 text-teal-800 border-teal-200"
                            : r.status === "restored"
                            ? "bg-slate-100 text-slate-600 border-slate-200"
                            : "bg-red-50 text-red-700 border-red-200"
                        }`}
                      >
                        {r.status === "active"
                          ? "联接生效中"
                          : r.status === "restored"
                          ? "已迁回还原"
                          : "联接异常"}
                      </span>
                      <span className="font-semibold text-slate-900 tabular-nums">
                        {formatBytes(r.moved_bytes)}
                      </span>
                      <span className="text-slate-400 tabular-nums">
                        {r.created_at}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 font-mono text-[11px] text-slate-600 flex-wrap">
                      <span className="truncate">{r.source_path}</span>
                      <ArrowRight className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                      <span className="truncate text-teal-800">{r.target_path}</span>
                    </div>

                    {r.backup_path && (
                      <div className="text-[11px] text-amber-700">
                        保留了原目录备份：{r.backup_path}（确认软件正常后可删除备份彻底释放空间）
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => void api.revealInExplorer(r.target_path)}
                      className="p-1.5 rounded border border-slate-200 hover:bg-slate-50 text-slate-600 cursor-pointer"
                      title="打开目标目录"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                    {r.backup_path && (
                      <button
                        onClick={() => void handleRemoveBackup(r.id)}
                        disabled={busyId === r.id}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-800 font-medium cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        清理备份
                      </button>
                    )}
                    {r.status === "active" && (
                      <button
                        onClick={() => void handleRestore(r.id)}
                        disabled={busyId === r.id}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium cursor-pointer disabled:opacity-50"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        一键迁回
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
