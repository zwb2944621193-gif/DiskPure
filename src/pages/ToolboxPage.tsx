import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Copy,
  Database,
  FolderOpen,
  HardDrive,
  Minimize2,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { api, formatBytes, formatDuration } from "../lib/api";
import type {
  CompressionStats,
  DriveInfo,
  DuplicateScanReport,
  VirtualDiskItem,
} from "../types";

interface ToolboxPageProps {
  drives: DriveInfo[];
  initialCompressPath: string;
  onRefreshOverview: () => void;
}

const ALGO_OPTIONS = [
  {
    id: "XPRESS4K",
    name: "XPRESS4K（极速）",
    desc: "解压几乎零 CPU 开销，适合频繁读取的大型游戏目录",
  },
  {
    id: "XPRESS8K",
    name: "XPRESS8K（推荐均衡）",
    desc: "兼顾高压缩率与读写性能，适合绝大多数游戏与 AI 项目",
  },
  {
    id: "XPRESS16K",
    name: "XPRESS16K（高压缩）",
    desc: "比 8K 进一步缩小体积，适合模型缓存与代码项目",
  },
  {
    id: "LZX",
    name: "LZX（极限压缩）",
    desc: "最高无损压缩率，适合较少修改的冷门归档项目与素材库",
  },
];

export const ToolboxPage: React.FC<ToolboxPageProps> = ({
  drives,
  initialCompressPath,
  onRefreshOverview,
}) => {
  const [subTab, setSubTab] = useState<"compress" | "duplicates" | "vhdx">(
    "compress"
  );
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );

  // ---- Tab 1: NTFS Compression ----
  const [compPath, setCompPath] = useState(initialCompressPath);
  const [algo, setAlgo] = useState("XPRESS8K");
  const [compStats, setCompStats] = useState<CompressionStats | null>(null);
  const [compBusy, setCompBusy] = useState(false);

  // ---- Tab 2: Exact Duplicate Large Files ----
  const [dupRoots, setDupRoots] = useState<string[]>([]);
  const [minSizeMb, setMinSizeMb] = useState(10);
  const [skipSysAndApps, setSkipSysAndApps] = useState(true);
  const [dupReport, setDupReport] = useState<DuplicateScanReport | null>(null);
  const [dupScanning, setDupScanning] = useState(false);
  const [dupCleaning, setDupCleaning] = useState(false);
  const [selectedDups, setSelectedDups] = useState<Set<string>>(new Set());
  const [dupCleanMode, setDupCleanMode] = useState<
    "quarantine" | "recycle_bin" | "permanent"
  >("quarantine");

  // ---- Tab 3: WSL2 / Docker VHDX ----
  const [vhdxList, setVhdxList] = useState<VirtualDiskItem[]>([]);
  const [vhdxLoading, setVhdxLoading] = useState(false);
  const [vhdxBusyPath, setVhdxBusyPath] = useState<string | null>(null);

  useEffect(() => {
    if (initialCompressPath) {
      setCompPath(initialCompressPath);
      setSubTab("compress");
      void handleInspectCompress(initialCompressPath);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCompressPath]);

  useEffect(() => {
    if (dupRoots.length === 0 && drives.length > 0) {
      // Default to C:\ (user files) or first non-system drive
      setDupRoots([drives[0].letter]);
    }
  }, [drives, dupRoots.length]);

  const loadVhdx = async () => {
    setVhdxLoading(true);
    try {
      const list = await api.scanVirtualDisks();
      setVhdxList(list);
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setVhdxLoading(false);
    }
  };

  useEffect(() => {
    if (subTab === "vhdx" && vhdxList.length === 0 && !vhdxLoading) {
      void loadVhdx();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab]);

  // Compression handlers
  const handleInspectCompress = async (override?: string) => {
    const p = (override ?? compPath).trim();
    if (!p) return;
    setCompBusy(true);
    setFeedback(null);
    try {
      const st = await api.inspectFolderCompression(p);
      setCompStats(st);
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setCompBusy(false);
    }
  };

  const handleRunCompress = async () => {
    if (!compPath.trim()) return;
    setCompBusy(true);
    setFeedback(null);
    try {
      const st = await api.compressFolderLossless(compPath.trim(), algo);
      setCompStats(st);
      setFeedback({ ok: true, text: st.message });
      onRefreshOverview();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setCompBusy(false);
    }
  };

  const handleRunDecompress = async () => {
    if (!compPath.trim()) return;
    setCompBusy(true);
    setFeedback(null);
    try {
      const st = await api.decompressFolderLossless(compPath.trim());
      setCompStats(st);
      setFeedback({ ok: true, text: st.message });
      onRefreshOverview();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setCompBusy(false);
    }
  };

  // Exact Duplicates handlers
  const toggleDupDrive = (letter: string) => {
    setDupRoots((prev) =>
      prev.includes(letter) ? prev.filter((x) => x !== letter) : [...prev, letter]
    );
  };

  const handleScanDuplicates = async () => {
    if (dupRoots.length === 0) return;
    setDupScanning(true);
    setFeedback(null);
    try {
      const rep = await api.scanExactDuplicates(
        dupRoots,
        minSizeMb,
        skipSysAndApps
      );
      setDupReport(rep);
      setSelectedDups(new Set());
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setDupScanning(false);
    }
  };

  const selectAllExtraCopies = () => {
    const next = new Set<string>();
    for (const grp of dupReport?.groups ?? []) {
      for (const f of grp.files) {
        if (!f.recommended_keep) {
          next.add(f.path);
        }
      }
    }
    setSelectedDups(next);
  };

  const toggleDupFile = (groupFiles: { path: string }[], targetPath: string) => {
    setSelectedDups((prev) => {
      const next = new Set(prev);
      if (next.has(targetPath)) {
        next.delete(targetPath);
      } else {
        // Safety rule: never allow selecting ALL copies of the same file (always keep >= 1 copy!)
        const alreadySelectedInGroup = groupFiles.filter((f) =>
          next.has(f.path)
        ).length;
        if (alreadySelectedInGroup >= groupFiles.length - 1) {
          setFeedback({
            ok: false,
            text: "安全保护：每组重复文件必须至少保留 1 份原始副本，禁止一次性全选删除。",
          });
          return prev;
        }
        next.add(targetPath);
      }
      return next;
    });
  };

  const selectedDupBytes = useMemo(() => {
    let sum = 0;
    for (const grp of dupReport?.groups ?? []) {
      for (const f of grp.files) {
        if (selectedDups.has(f.path)) sum += f.size_bytes;
      }
    }
    return sum;
  }, [dupReport, selectedDups]);

  const handleCleanDups = async () => {
    if (selectedDups.size === 0) return;
    const chosen = Array.from(selectedDups);
    setDupCleaning(true);
    setFeedback(null);
    try {
      const msg = await api.cleanDuplicateFiles(chosen, dupCleanMode);
      setFeedback({ ok: true, text: msg });
      const rmSet = new Set(chosen.map((p) => p.toLowerCase()));
      setDupReport((prev) => {
        if (!prev) return prev;
        const groups = prev.groups
          .map((grp) => {
            const files = grp.files.filter(
              (f) => !rmSet.has(f.path.toLowerCase())
            );
            return {
              ...grp,
              files,
              reclaimable_bytes:
                files.length > 1 ? grp.size_bytes * (files.length - 1) : 0,
            };
          })
          .filter((grp) => grp.files.length >= 2);
        return {
          ...prev,
          groups,
          total_duplicate_files: groups.reduce(
            (s, g) => s + (g.files.length - 1),
            0
          ),
          total_reclaimable_bytes: groups.reduce(
            (s, g) => s + g.reclaimable_bytes,
            0
          ),
        };
      });
      setSelectedDups(new Set());
      onRefreshOverview();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setDupCleaning(false);
    }
  };

  // VHDX handler
  const handleCompactVhdx = async (path: string) => {
    setVhdxBusyPath(path);
    setFeedback(null);
    try {
      const msg = await api.compactVirtualDisk(path);
      setFeedback({ ok: true, text: msg });
      onRefreshOverview();
      await loadVhdx();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setVhdxBusyPath(null);
    }
  };

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
            <Minimize2 className="w-5 h-5 text-teal-700" />
            高级瘦身工具箱
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            融合 CompactGUI 无损透明压缩、Czkawka 精确字节级重复大文件去重、以及 WSL2 / Docker 虚拟磁盘压实，全程不影响现有软件与系统运行
          </p>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="px-6 py-2.5 bg-white border-b border-slate-200 flex items-center gap-2">
        <button
          onClick={() => setSubTab("compress")}
          className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer inline-flex items-center gap-1.5 ${
            subTab === "compress"
              ? "bg-teal-700 text-white"
              : "text-slate-600 hover:bg-slate-100"
          }`}
        >
          <Archive className="w-3.5 h-3.5" />
          NTFS 无损透明压缩
        </button>
        <button
          onClick={() => setSubTab("duplicates")}
          className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer inline-flex items-center gap-1.5 ${
            subTab === "duplicates"
              ? "bg-teal-700 text-white"
              : "text-slate-600 hover:bg-slate-100"
          }`}
        >
          <Copy className="w-3.5 h-3.5" />
          精确重复大文件去重
        </button>
        <button
          onClick={() => setSubTab("vhdx")}
          className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer inline-flex items-center gap-1.5 ${
            subTab === "vhdx"
              ? "bg-teal-700 text-white"
              : "text-slate-600 hover:bg-slate-100"
          }`}
        >
          <Database className="w-3.5 h-3.5" />
          WSL2 / Docker 虚拟磁盘瘦身
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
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

        {/* TAB 1: NTFS LOSSLESS COMPRESSION */}
        {subTab === "compress" && (
          <div className="space-y-4">
            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
              <div className="text-xs text-slate-600 bg-teal-50/70 border border-teal-200 rounded-lg p-3 leading-relaxed">
                <strong className="text-teal-950">原理说明（源自 Windows 原生 WOF / CompactGUI）：</strong>
                无需删除或移动任何文件，利用 NTFS 系统底层透明压缩算法将游戏目录、冷门 AI 项目或素材库直接瘦身 20%–55%。软件与游戏运行方式完全不变，并可随时一键还原解压。自动拦截系统核心目录。
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  选择要无损压缩的文件夹（如大型 Steam/WeGame 游戏目录或 AI 项目目录）
                </label>
                <div className="flex gap-2">
                  <input
                    value={compPath}
                    onChange={(e) => setCompPath(e.target.value)}
                    placeholder="例如 E:\SteamLibrary\steamapps\common\..."
                    className="flex-1 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:border-teal-600 focus:bg-white"
                  />
                  <button
                    onClick={async () => {
                      const p = await api.pickDirectory("选择要无损压缩的目录");
                      if (p) {
                        setCompPath(p);
                        void handleInspectCompress(p);
                      }
                    }}
                    className="px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer"
                  >
                    浏览目录
                  </button>
                  <button
                    onClick={() => void handleInspectCompress()}
                    disabled={compBusy || !compPath.trim()}
                    className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-45 rounded-md cursor-pointer"
                  >
                    检测压缩率
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
                {ALGO_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => setAlgo(opt.id)}
                    className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                      algo === opt.id
                        ? "bg-teal-50 border-teal-600 ring-1 ring-teal-600"
                        : "bg-slate-50/70 border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    <div className="text-xs font-semibold text-slate-900">
                      {opt.name}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1 leading-snug">
                      {opt.desc}
                    </div>
                  </button>
                ))}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  onClick={() => void handleRunDecompress()}
                  disabled={compBusy || !compPath.trim()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 disabled:opacity-45 rounded-md cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  还原解压
                </button>
                <button
                  onClick={() => void handleRunCompress()}
                  disabled={compBusy || !compPath.trim()}
                  className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-45 rounded-md cursor-pointer"
                >
                  {compBusy ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Minimize2 className="w-3.5 h-3.5" />
                  )}
                  {compBusy ? "正在执行压缩（大目录约需数十秒）..." : "开始无损透明压缩"}
                </button>
              </div>
            </div>

            {compStats && (
              <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-semibold text-slate-900">
                    压缩统计（{compStats.algorithm}）
                  </div>
                  <span className="text-xs text-slate-500 tabular-nums">
                    共 {compStats.file_count.toLocaleString()} 个文件 · 耗时{" "}
                    {formatDuration(compStats.duration_ms)}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-3 text-xs tabular-nums">
                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="text-slate-500">原始逻辑体积</div>
                    <div className="text-base font-semibold text-slate-900 mt-0.5">
                      {formatBytes(compStats.logical_bytes)}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="text-slate-500">实际物理占用</div>
                    <div className="text-base font-semibold text-teal-800 mt-0.5">
                      {formatBytes(compStats.on_disk_bytes)}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-teal-50 border border-teal-200">
                    <div className="text-teal-800">已无损节省</div>
                    <div className="text-base font-semibold text-teal-900 mt-0.5">
                      {formatBytes(compStats.saved_bytes)}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-teal-50 border border-teal-200">
                    <div className="text-teal-800">空间压缩率</div>
                    <div className="text-base font-semibold text-teal-900 mt-0.5">
                      {compStats.ratio_percent.toFixed(1)}%
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: EXACT DUPLICATE LARGE FILES */}
        {subTab === "duplicates" && (
          <div className="space-y-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
              <div className="flex items-center justify-between gap-4 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-medium text-slate-700">
                    扫描范围：
                  </span>
                  {drives.map((d) => {
                    const active = dupRoots.includes(d.letter);
                    return (
                      <button
                        key={d.letter}
                        onClick={() => toggleDupDrive(d.letter)}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium border cursor-pointer inline-flex items-center gap-1 ${
                          active
                            ? "bg-teal-700 text-white border-teal-700"
                            : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                        }`}
                      >
                        <HardDrive className="w-3.5 h-3.5" />
                        {d.letter.replace("\\", "")}
                      </button>
                    );
                  })}
                  <button
                    onClick={async () => {
                      const p = await api.pickDirectory("添加自定义去重扫描目录");
                      if (p && !dupRoots.includes(p)) {
                        setDupRoots((prev) => [...prev, p]);
                      }
                    }}
                    className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md cursor-pointer"
                  >
                    + 自定义目录
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <select
                    value={minSizeMb}
                    onChange={(e) => setMinSizeMb(Number(e.target.value))}
                    className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-700"
                  >
                    <option value={1}>最小体积 ≥ 1 MB</option>
                    <option value={10}>最小体积 ≥ 10 MB（推荐）</option>
                    <option value={50}>最小体积 ≥ 50 MB</option>
                    <option value={100}>最小体积 ≥ 100 MB</option>
                  </select>
                  <button
                    onClick={() => void handleScanDuplicates()}
                    disabled={dupScanning || dupRoots.length === 0}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-45 rounded-md cursor-pointer"
                  >
                    {dupScanning ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Search className="w-3.5 h-3.5" />
                    )}
                    {dupScanning ? "三阶段哈希校验中..." : "开始精确扫描"}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 flex-wrap text-xs text-slate-600 pt-1 border-t border-slate-100">
                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={skipSysAndApps}
                    onChange={(e) => setSkipSysAndApps(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  <ShieldCheck className="w-3.5 h-3.5 text-teal-700" />
                  <span>
                    安全跳过系统、Program Files、AppData、Steam/WeGame 与 node_modules/git 目录（防破坏运行中软件）
                  </span>
                </label>
                <span className="text-[11px] text-slate-400">
                  仅做 SHA-256 100% 字节完全一致去重，不执行相似照片/视频模糊识别
                </span>
              </div>
            </div>

            {dupReport && (
              <>
                <div className="bg-white rounded-xl border border-slate-200 px-4 py-3 flex items-center justify-between gap-4 flex-wrap text-xs">
                  <div className="flex items-center gap-5 tabular-nums">
                    <span>
                      发现 <strong>{dupReport.groups.length}</strong> 组完全相同文件
                    </span>
                    <span>
                      多余副本 <strong>{dupReport.total_duplicate_files}</strong> 个
                    </span>
                    <span className="text-teal-800 font-semibold">
                      最多可释放 {formatBytes(dupReport.total_reclaimable_bytes)}
                    </span>
                    <span className="text-slate-400">
                      扫描 {dupReport.scanned_files.toLocaleString()} 文件 · 耗时{" "}
                      {formatDuration(dupReport.duration_ms)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={selectAllExtraCopies}
                      className="px-2.5 py-1 rounded bg-teal-50 border border-teal-200 hover:bg-teal-100 text-teal-800 font-medium cursor-pointer"
                    >
                      一键勾选所有多余副本（每组保留最旧 1 份）
                    </button>
                    <button
                      onClick={() => setSelectedDups(new Set())}
                      className="px-2 py-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      清空
                    </button>
                  </div>
                </div>

                {dupReport.groups.length === 0 ? (
                  <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-xs text-slate-500">
                    在当前范围及阈值下未发现字节完全相同的重复大文件。
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {dupReport.groups.map((grp) => (
                      <div
                        key={grp.hash}
                        className="bg-white rounded-xl border border-slate-200 overflow-hidden"
                      >
                        <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs tabular-nums">
                          <span className="font-mono text-[11px] text-slate-500">
                            SHA-256: {grp.hash}… · 单文件 {formatBytes(grp.size_bytes)} ×{" "}
                            {grp.files.length} 份
                          </span>
                          <span className="font-semibold text-teal-800">
                            可释放 {formatBytes(grp.reclaimable_bytes)}
                          </span>
                        </div>
                        <div className="divide-y divide-slate-100">
                          {grp.files.map((f) => {
                            const checked = selectedDups.has(f.path);
                            return (
                              <div
                                key={f.path}
                                className={`px-4 py-2 flex items-center gap-3 text-xs ${
                                  checked ? "bg-teal-50/40" : "hover:bg-slate-50"
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleDupFile(grp.files, f.path)}
                                  className="rounded border-slate-300 text-teal-700 cursor-pointer"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2">
                                    <span className="font-medium text-slate-800 truncate">
                                      {f.name}
                                    </span>
                                    {f.recommended_keep && (
                                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-teal-50 text-teal-800 border border-teal-200 shrink-0">
                                        建议保留原件
                                      </span>
                                    )}
                                  </div>
                                  <div className="font-mono text-[11px] text-slate-400 truncate">
                                    {f.path}
                                  </div>
                                </div>
                                <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                                  {f.modified_at}
                                </span>
                                <button
                                  onClick={() => void api.revealInExplorer(f.path)}
                                  className="p-1.5 rounded hover:bg-slate-200 text-slate-500 cursor-pointer"
                                  title="打开所在文件夹"
                                >
                                  <FolderOpen className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* TAB 3: WSL2 / DOCKER VHDX COMPACT */}
        {subTab === "vhdx" && (
          <div className="space-y-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4 flex items-center justify-between gap-4">
              <div className="text-xs text-slate-600 leading-relaxed">
                <strong className="text-slate-900">WSL2 / Docker 虚拟磁盘瘦身：</strong>
                Linux 子系统与 Docker 容器在删除镜像或文件后，宿主机 C 盘上的 <code className="font-mono">ext4.vhdx</code> 不会自动缩小。点击「安全压实」将调用官方 <code className="font-mono">wsl --shutdown</code> + <code className="font-mono">diskpart readonly compact vdisk</code> 无损回收空洞（需以管理员身份运行，绝不删 Linux 内任何文件）。
              </div>
              <button
                onClick={() => void loadVhdx()}
                disabled={vhdxLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${vhdxLoading ? "animate-spin" : ""}`} />
                重新检测
              </button>
            </div>

            {vhdxList.length === 0 ? (
              <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-xs text-slate-500">
                当前电脑未检测到 WSL2 或 Docker Desktop 的 <code className="font-mono">ext4.vhdx</code> 虚拟磁盘文件。
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
                {vhdxList.map((v) => (
                  <div
                    key={v.path}
                    className="px-4 py-3.5 flex items-center justify-between gap-4 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200">
                          {v.kind}
                        </span>
                        <span className="font-semibold text-slate-900">
                          {v.label}
                        </span>
                        <span className="text-slate-400 tabular-nums">
                          更新于 {v.modified_at}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 truncate">
                        {v.path}
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="text-sm font-semibold text-slate-900 tabular-nums">
                        {formatBytes(v.size_bytes)}
                      </span>
                      <button
                        onClick={() => void api.revealInExplorer(v.path)}
                        className="p-1.5 rounded border border-slate-200 hover:bg-slate-50 text-slate-600 cursor-pointer"
                        title="定位文件"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => void handleCompactVhdx(v.path)}
                        disabled={vhdxBusyPath === v.path}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-45 cursor-pointer"
                      >
                        <Minimize2 className="w-3.5 h-3.5" />
                        {vhdxBusyPath === v.path ? "压实中..." : "安全压实瘦身"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Sticky Footer for Duplicates Cleanup */}
      {subTab === "duplicates" && dupReport && dupReport.groups.length > 0 && (
        <div className="px-6 py-3.5 bg-white border-t border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="tabular-nums">
              <div className="text-xs text-slate-500">已勾选多余重复副本</div>
              <div className="text-base font-semibold text-teal-800">
                {formatBytes(selectedDupBytes)}
                <span className="text-xs font-normal text-slate-500 ml-2">
                  ({selectedDups.size} 个文件)
                </span>
              </div>
            </div>

            <select
              value={dupCleanMode}
              onChange={(e) =>
                setDupCleanMode(
                  e.target.value as "quarantine" | "recycle_bin" | "permanent"
                )
              }
              className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-700"
            >
              <option value="quarantine">安全移入 DiskPure 隔离区（推荐，可一键还原）</option>
              <option value="recycle_bin">移入 Windows 回收站</option>
              <option value="permanent">直接永久删除</option>
            </select>
          </div>

          <button
            onClick={() => void handleCleanDups()}
            disabled={selectedDups.size === 0 || dupCleaning}
            className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-45 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            {dupCleaning ? "正在安全处理..." : "清理勾选副本"}
          </button>
        </div>
      )}
    </div>
  );
};
