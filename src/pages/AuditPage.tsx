import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  ScrollText,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import { api, formatBytes } from "../lib/api";
import type { AuditEntry, QuarantineItem } from "../types";

const MODULE_LABELS: Record<string, string> = {
  cleaner: "垃圾清理",
  ai_projects: "AI 项目清理",
  scatter: "散落软件归整",
  games: "游戏与精彩时刻",
  toolbox: "瘦身工具箱",
  quarantine: "安全隔离区",
  mover: "无损搬家",
  unlocker: "占用解除",
  uninstaller: "软件卸载",
};

interface AuditPageProps {
  logPath: string;
  onRefreshOverview?: () => void;
}

export const AuditPage: React.FC<AuditPageProps> = ({
  logPath,
  onRefreshOverview,
}) => {
  const [subTab, setSubTab] = useState<"quarantine" | "audit">("quarantine");
  const [logs, setLogs] = useState<AuditEntry[]>([]);
  const [quarantine, setQuarantine] = useState<QuarantineItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );

  const load = async () => {
    setLoading(true);
    try {
      const [logData, qData] = await Promise.all([
        api.getAuditLogs(150),
        api.listQuarantineItems(),
      ]);
      setLogs(logData);
      setQuarantine(qData);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const totalQuarantineBytes = quarantine.reduce((s, i) => s + i.size_bytes, 0);

  const handleRestore = async (id: string) => {
    setBusyId(id);
    setFeedback(null);
    try {
      const msg = await api.restoreQuarantineItem(id);
      setFeedback({ ok: true, text: msg });
      await load();
      onRefreshOverview?.();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setBusyId(null);
    }
  };

  const handlePurgeOne = async (id: string) => {
    setBusyId(id);
    setFeedback(null);
    try {
      const msg = await api.purgeQuarantineItem(id);
      setFeedback({ ok: true, text: msg });
      await load();
      onRefreshOverview?.();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setBusyId(null);
    }
  };

  const handlePurgeAll = async () => {
    setBusyId("ALL");
    setFeedback(null);
    try {
      const msg = await api.purgeAllQuarantine();
      setFeedback({ ok: true, text: msg });
      await load();
      onRefreshOverview?.();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">
            安全隔离区与审计日志
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            隔离区暂存项支持随时一键还原原位或彻底释放空间；全部清理、压缩、去重与卸载记录 100% 透明留痕
          </p>
        </div>
        <div className="flex items-center gap-2">
          {logPath && (
            <button
              onClick={() => void api.revealInExplorer(logPath)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              打开日志文件
            </button>
          )}
          <button
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            刷新
          </button>
        </div>
      </div>

      <div className="px-6 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-4">
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setSubTab("quarantine")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer inline-flex items-center gap-1.5 ${
              subTab === "quarantine"
                ? "bg-teal-700 text-white"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <Archive className="w-3.5 h-3.5" />
            安全隔离区 ({quarantine.length})
            {totalQuarantineBytes > 0 && (
              <span
                className={`text-[11px] px-1.5 rounded tabular-nums ${
                  subTab === "quarantine"
                    ? "bg-white/20 text-white"
                    : "bg-amber-100 text-amber-800"
                }`}
              >
                {formatBytes(totalQuarantineBytes)}
              </span>
            )}
          </button>
          <button
            onClick={() => setSubTab("audit")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer inline-flex items-center gap-1.5 ${
              subTab === "audit"
                ? "bg-teal-700 text-white"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <ScrollText className="w-3.5 h-3.5" />
            操作审计日志 ({logs.length})
          </button>
        </div>

        {subTab === "quarantine" && quarantine.length > 0 && (
          <button
            onClick={() => void handlePurgeAll()}
            disabled={busyId !== null}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-45 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            彻底清空隔离区（释放 {formatBytes(totalQuarantineBytes)}）
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {feedback && (
          <div
            className={`p-3.5 rounded-lg border text-xs flex items-center gap-2 ${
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

        <div className="bg-teal-50/70 border border-teal-200 rounded-xl p-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-teal-950">零内核驱动架构</div>
              <p className="text-teal-800/90 mt-0.5">
                不释放任何未签名 .sys 驱动，全部使用 Windows 官方 Restart Manager、DISM、NTFS WOF 压缩与 Junction 接口。
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-teal-950">硬编码系统红线</div>
              <p className="text-teal-800/90 mt-0.5">
                自动拦截 System32、WinSxS、OneDrive 同步盘、WSL rootfs、页面文件与系统关键进程；删除注册表前自动导出 .reg 备份。
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-teal-950">可逆隔离区保护</div>
              <p className="text-teal-800/90 mt-0.5">
                移入隔离区的文件可观察数天确认软件正常后再彻底销毁，期间点一下「还原」即可精准回到原路径。
              </p>
            </div>
          </div>
        </div>

        {subTab === "quarantine" ? (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              隔离区暂存清单 ({quarantine.length})
            </div>
            {quarantine.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-500">
                隔离区为空。你在「历史应用残留检查」或「精确重复大文件去重」中选择“移入隔离区”的项目会集中展示在这里。
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {quarantine.map((item) => (
                  <div
                    key={item.id}
                    className="px-4 py-3 flex items-center justify-between gap-4 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-slate-900">
                          {item.reason}
                        </span>
                        <span className="text-[11px] px-1.5 py-0.2 rounded bg-slate-100 text-slate-600">
                          {MODULE_LABELS[item.module] ?? item.module}
                        </span>
                        <span className="text-[11px] text-slate-400 tabular-nums">
                          隔离于 {item.created_at}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 truncate">
                        原路径：{item.original_path}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 tabular-nums">
                      <span className="font-semibold text-slate-800 mr-1">
                        {formatBytes(item.size_bytes)}
                      </span>
                      <button
                        onClick={() => void handleRestore(item.id)}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-teal-200 bg-teal-50 hover:bg-teal-100 text-teal-800 font-medium cursor-pointer disabled:opacity-45"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        还原原位
                      </button>
                      <button
                        onClick={() => void handlePurgeOne(item.id)}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 font-medium cursor-pointer disabled:opacity-45"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        彻底销毁
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              操作审计记录 ({logs.length})
            </div>
            {logs.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-500">
                尚未执行任何清理或变更操作。执行后记录会自动出现在这里。
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {logs.map((entry, i) => (
                  <div
                    key={i}
                    className="px-4 py-3 flex items-center justify-between gap-4 text-xs"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      {entry.success ? (
                        <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-slate-900">
                            {MODULE_LABELS[entry.module] ?? entry.module}
                          </span>
                          <span className="text-[11px] text-slate-400 tabular-nums">
                            {entry.timestamp}
                          </span>
                        </div>
                        <div className="text-slate-600 mt-0.5 break-all">
                          {entry.summary}
                        </div>
                      </div>
                    </div>
                    {entry.bytes_affected > 0 && (
                      <span className="font-semibold text-teal-800 tabular-nums shrink-0">
                        {formatBytes(entry.bytes_affected)}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
