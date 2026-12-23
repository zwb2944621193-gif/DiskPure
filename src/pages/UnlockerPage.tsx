import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import { api } from "../lib/api";
import type { LockInspectResult } from "../types";

interface UnlockerPageProps {
  initialTargetPath: string;
}

export const UnlockerPage: React.FC<UnlockerPageProps> = ({
  initialTargetPath,
}) => {
  const [targetPath, setTargetPath] = useState(initialTargetPath);
  const [result, setResult] = useState<LockInspectResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [useRecycleBin, setUseRecycleBin] = useState(true);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );

  const inspect = async (override?: string) => {
    const p = (override ?? targetPath).trim();
    if (!p) return;
    setTargetPath(p);
    setLoading(true);
    setFeedback(null);
    try {
      const res = await api.inspectFileLocks(p);
      setResult(res);
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialTargetPath) {
      void inspect(initialTargetPath);
    }
  }, [initialTargetPath]);

  const handleTerminate = async (pid: number) => {
    setFeedback(null);
    try {
      const msg = await api.terminateLockingProcess(pid);
      setFeedback({ ok: true, text: msg });
      await inspect();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    }
  };

  const handleDelete = async () => {
    if (!targetPath.trim()) return;
    setFeedback(null);
    try {
      const msg = await api.deleteFileTarget(targetPath.trim(), useRecycleBin);
      setFeedback({ ok: true, text: msg });
      await inspect();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    }
  };

  const handleRebootDelete = async () => {
    if (!targetPath.trim()) return;
    setFeedback(null);
    try {
      const msg = await api.scheduleDeleteOnReboot(targetPath.trim());
      setFeedback({ ok: true, text: msg });
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    }
  };

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-4 bg-white border-b border-slate-200">
        <h1 className="text-lg font-semibold text-slate-900">安全占用解除</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          零内核驱动！调用 Windows 官方 Restart Manager API 识别锁定文件的进程，并支持登记“下次重启安全删除”
        </p>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
        {feedback && (
          <div
            className={`p-3.5 rounded-lg border text-xs flex items-start gap-2 ${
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
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
          <label className="block text-xs font-medium text-slate-700">
            选择无法删除的文件或文件夹路径
          </label>
          <div className="flex gap-2">
            <input
              value={targetPath}
              onChange={(e) => setTargetPath(e.target.value)}
              placeholder="输入或选择需要排查占用的文件/文件夹完整路径"
              className="flex-1 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:border-teal-600 focus:bg-white"
            />
            <button
              onClick={async () => {
                const p = await api.pickFile("选择被占用的文件");
                if (p) void inspect(p);
              }}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer"
            >
              选文件
            </button>
            <button
              onClick={async () => {
                const p = await api.pickDirectory("选择被占用的文件夹");
                if (p) void inspect(p);
              }}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer"
            >
              选文件夹
            </button>
            <button
              onClick={() => void inspect()}
              disabled={loading || !targetPath.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-md cursor-pointer"
            >
              {loading ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              检测占用
            </button>
          </div>
        </div>

        {result && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900">
                  检测结果：{result.exists ? (result.is_dir ? "文件夹" : "文件") : "目标已不存在"}
                </div>
                <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                  {result.target_path}
                </div>
              </div>

              {result.exists && !result.is_protected && (
                <div className="flex items-center gap-2 shrink-0">
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 mr-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={useRecycleBin}
                      onChange={(e) => setUseRecycleBin(e.target.checked)}
                      className="rounded border-slate-300 text-teal-700"
                    />
                    移入回收站
                  </label>
                  <button
                    onClick={() => void handleDelete()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    尝试删除
                  </button>
                  <button
                    onClick={() => void handleRebootDelete()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-md cursor-pointer"
                  >
                    <Clock className="w-3.5 h-3.5" />
                    下次重启删除
                  </button>
                </div>
              )}
            </div>

            {result.is_protected && (
              <div className="p-4 bg-red-50 border-b border-red-200 text-xs text-red-700 flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>
                  安全红线拦截：{result.protect_reason}。DiskPure 禁止对该路径执行删除或重启删除操作。
                </span>
              </div>
            )}

            {result.exists && result.processes.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 space-y-1">
                <ShieldCheck className="w-6 h-6 text-teal-700 mx-auto" />
                <div className="font-medium text-slate-800">
                  未发现活跃进程锁定此路径
                </div>
                <p>
                  可以直接点击上方“尝试删除”。若仍报权限不足，可使用“下次重启删除”交由 Windows 系统在启动阶段安全移除。
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {result.processes.map((proc) => (
                  <div
                    key={proc.pid}
                    className="px-5 py-3 flex items-center justify-between gap-4 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900">
                          {proc.app_name || proc.name}
                        </span>
                        <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 tabular-nums">
                          PID {proc.pid}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {proc.app_type}
                        </span>
                        {proc.is_critical_system && (
                          <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200">
                            系统关键进程（禁止强杀）
                          </span>
                        )}
                      </div>
                      {proc.exe_path && (
                        <div className="font-mono text-[11px] text-slate-400 truncate mt-0.5">
                          {proc.exe_path}
                        </div>
                      )}
                    </div>

                    <button
                      onClick={() => void handleTerminate(proc.pid)}
                      disabled={!proc.can_terminate_safely}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      结束进程
                    </button>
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
