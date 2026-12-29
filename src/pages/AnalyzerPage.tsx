import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowRightLeft,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Gamepad2,
  HardDrive,
  Lock,
  RefreshCw,
  Search,
} from "lucide-react";
import { api, formatBytes, formatDuration } from "../lib/api";
import { scanCache } from "../lib/scanCache";
import { Treemap } from "../components/Treemap";
import type { DirNode, DriveInfo, GameEntry, SpaceAnalysisResult } from "../types";

interface AnalyzerPageProps {
  drives: DriveInfo[];
  onSendToMover: (path: string) => void;
  onSendToUnlocker: (path: string) => void;
  onOpenGames?: () => void;
}

const KNOWN_GAME_ID_LABELS: Record<string, string> = {
  "2001715": "无畏契约 (VALORANT)",
  "2001918": "三角洲行动 (Delta Force)",
  "2000317": "英雄联盟 (LOL)",
  "2000018": "穿越火线 (CF)",
  "2000001": "地下城与勇士 (DNF)",
  "2001509": "永劫无间",
  "2001978": "黑神话：悟空",
  "999998": "WeGame 公共运行依赖",
  deltaforcerecord: "三角洲行动 · 游戏录制视频",
  razercortexgameclips: "雷蛇精彩时刻录制",
  gamevideos: "游戏精彩时刻视频目录",
};

export const AnalyzerPage: React.FC<AnalyzerPageProps> = ({
  drives,
  onSendToMover,
  onSendToUnlocker,
  onOpenGames,
}) => {
  const [targetPath, setTargetPath] = useState<string>("C:\\");
  const [result, setResult] = useState<SpaceAnalysisResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [trail, setTrail] = useState<DirNode[]>([]);
  const [subTab, setSubTab] = useState<"folders" | "files" | "extensions">(
    "folders"
  );
  const [gameHints, setGameHints] = useState<GameEntry[]>(
    () => scanCache.getGames() ?? []
  );

  useEffect(() => {
    // Reuse shared cache instead of redundantly scanning game libraries on mount
    const unsubscribe = scanCache.subscribeGames((games) => {
      setGameHints(games);
    });
    return unsubscribe;
  }, []);

  const gamePathLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of gameHints) {
      const label = `${g.platform} · ${g.chinese_name || g.name}`;
      map.set(g.install_path.toLowerCase(), label);
      if (g.workshop_path) map.set(g.workshop_path.toLowerCase(), `${label}（创意工坊）`);
      if (g.shadercache_path) map.set(g.shadercache_path.toLowerCase(), `${label}（着色器缓存）`);
      if (g.app_id && g.app_id !== "-") {
        map.set(`id:${g.app_id}`, label);
      }
    }
    return map;
  }, [gameHints]);

  const resolveGameBadge = (child: DirNode): string | null => {
    const lowerPath = child.path.toLowerCase();
    const direct = gamePathLabelMap.get(lowerPath);
    if (direct) return direct;
    const lowerName = child.name.toLowerCase();
    if (KNOWN_GAME_ID_LABELS[lowerName]) return KNOWN_GAME_ID_LABELS[lowerName];
    if (
      (lowerPath.includes("steamapps") || lowerPath.includes("wegameapps")) &&
      /^\d+$/.test(child.name)
    ) {
      return gamePathLabelMap.get(`id:${child.name}`) ?? null;
    }
    const idMatch = child.name.match(/\((\d{5,9})\)/);
    if (idMatch && KNOWN_GAME_ID_LABELS[idMatch[1]]) {
      return `WeGame · ${KNOWN_GAME_ID_LABELS[idMatch[1]]}`;
    }
    return null;
  };

  const activeNode = trail.length > 0 ? trail[trail.length - 1] : result?.tree ?? null;

  const runAnalyze = async (pathOverride?: string) => {
    const p = (pathOverride ?? targetPath).trim();
    if (!p) return;
    setTargetPath(p);
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await api.analyzeDiskSpace(p);
      setResult(data);
      setTrail([data.tree]);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setLoading(false);
    }
  };

  const handlePickFolder = async () => {
    const picked = await api.pickDirectory("选择要分析空间占用的目录");
    if (picked) {
      void runAnalyze(picked);
    }
  };

  const drillInto = (child: DirNode) => {
    if (!child.is_dir) {
      void api.revealInExplorer(child.path);
      return;
    }
    if (child.children.length > 0) {
      setTrail((prev) => [...prev, child]);
    } else {
      // Deep directory beyond initial 4-level snapshot: re-analyze this exact folder
      void runAnalyze(child.path);
    }
  };

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">极速空间分析</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            多核并行扫描，自动跳过符号联接防止重复计数，定位大文件后可一键搬家或解占
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1">
            {drives.map((d) => (
              <button
                key={d.letter}
                onClick={() => void runAnalyze(d.letter)}
                className={`px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors cursor-pointer inline-flex items-center gap-1 ${
                  targetPath.toUpperCase() === d.letter.toUpperCase()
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
            onClick={() => void handlePickFolder()}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 rounded-md border border-slate-200 cursor-pointer"
          >
            选择目录
          </button>

          <button
            onClick={() => void runAnalyze()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-md cursor-pointer"
          >
            {loading ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Search className="w-3.5 h-3.5" />
            )}
            {loading ? "扫描中..." : "开始分析"}
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {errorMsg}
          </div>
        )}

        {!result && !loading && (
          <div className="bg-white rounded-xl border border-slate-200 p-10 text-center">
            <HardDrive className="w-10 h-10 text-teal-700 mx-auto mb-3 opacity-85" />
            <div className="text-sm font-semibold text-slate-900">
              选择上方任意磁盘或指定文件夹，立即透视空间占用
            </div>
            <p className="text-xs text-slate-500 mt-1.5 max-w-md mx-auto">
              扫描完成后将生成可交互的矩形树图（Treemap）、Top 100 大文件排行以及文件类型占比，全程只读不改写任何文件。
            </p>
            <button
              onClick={() => void runAnalyze("C:\\")}
              className="mt-4 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md cursor-pointer"
            >
              立即分析 C 盘
            </button>
          </div>
        )}

        {loading && (
          <div className="bg-white rounded-xl border border-slate-200 p-12 text-center">
            <RefreshCw className="w-7 h-7 text-teal-700 animate-spin mx-auto mb-3" />
            <div className="text-sm font-medium text-slate-800">
              正在高速扫描 {targetPath} ...
            </div>
            <p className="text-xs text-slate-500 mt-1">
              系统盘文件较多时通常需要 3–12 秒，请稍候
            </p>
          </div>
        )}

        {result && activeNode && !loading && (
          <>
            {/* Summary strip */}
            <div className="grid grid-cols-4 gap-3">
              <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
                <div className="text-xs text-slate-500">已统计占用</div>
                <div className="text-lg font-semibold text-slate-900 tabular-nums mt-0.5">
                  {formatBytes(result.total_bytes)}
                </div>
              </div>
              <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
                <div className="text-xs text-slate-500">扫描文件数</div>
                <div className="text-lg font-semibold text-slate-900 tabular-nums mt-0.5">
                  {result.total_files.toLocaleString()}
                </div>
              </div>
              <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
                <div className="text-xs text-slate-500">目录数量</div>
                <div className="text-lg font-semibold text-slate-900 tabular-nums mt-0.5">
                  {result.total_dirs.toLocaleString()}
                </div>
              </div>
              <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
                <div className="text-xs text-slate-500">扫描耗时</div>
                <div className="text-lg font-semibold text-teal-800 tabular-nums mt-0.5">
                  {formatDuration(result.duration_ms)}
                </div>
              </div>
            </div>

            {/* Breadcrumb */}
            <div className="flex items-center gap-1 text-xs text-slate-600 flex-wrap">
              {trail.map((node, idx) => (
                <React.Fragment key={node.path}>
                  {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
                  <button
                    onClick={() => setTrail(trail.slice(0, idx + 1))}
                    className={`px-2 py-1 rounded hover:bg-slate-200/70 cursor-pointer ${
                      idx === trail.length - 1
                        ? "font-semibold text-teal-800 bg-teal-50"
                        : ""
                    }`}
                  >
                    {node.name}
                  </button>
                </React.Fragment>
              ))}
              <span className="ml-auto text-[11px] text-slate-400">
                {result.engine_used}
              </span>
            </div>

            {/* Treemap */}
            <Treemap node={activeNode} onSelect={drillInto} />

            {/* Detail tabs */}
            <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
              <div className="px-4 py-2.5 border-b border-slate-200 flex items-center gap-2">
                {(
                  [
                    ["folders", `当前目录子项 (${activeNode.children.length})`],
                    ["files", `Top 100 大文件 (${result.top_files.length})`],
                    ["extensions", `按文件类型 (${result.extensions.length})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setSubTab(key)}
                    className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                      subTab === key
                        ? "bg-slate-900 text-white"
                        : "text-slate-600 hover:bg-slate-100"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {subTab === "folders" && (
                <div className="divide-y divide-slate-100">
                  {activeNode.children.map((child) => {
                    const pct =
                      activeNode.size_bytes > 0
                        ? (child.size_bytes / activeNode.size_bytes) * 100
                        : 0;
                    return (
                      <div
                        key={child.path}
                        className="px-4 py-2.5 flex items-center gap-3 hover:bg-slate-50 text-xs"
                      >
                        <button
                          onClick={() => drillInto(child)}
                          className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                        >
                          {child.is_dir ? (
                            <Folder className="w-4 h-4 text-teal-700 shrink-0" />
                          ) : (
                            <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                          )}
                          <span className="font-medium text-slate-800 truncate">
                            {child.name}
                          </span>
                          {resolveGameBadge(child) && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-medium shrink-0">
                              <Gamepad2 className="w-3 h-3" />
                              {resolveGameBadge(child)}
                            </span>
                          )}
                        </button>

                        <div className="w-36 hidden sm:block">
                          <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className="h-full bg-teal-600 rounded-full"
                              style={{ width: `${Math.min(100, Math.max(1, pct))}%` }}
                            />
                          </div>
                        </div>

                        <span className="w-12 text-right text-slate-500 tabular-nums">
                          {pct.toFixed(1)}%
                        </span>
                        <span className="w-20 text-right font-semibold text-slate-900 tabular-nums">
                          {formatBytes(child.size_bytes)}
                        </span>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            onClick={() => void api.revealInExplorer(child.path)}
                            className="p-1.5 rounded hover:bg-slate-200 text-slate-600 cursor-pointer"
                            title="在资源管理器中定位"
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                          </button>
                          {child.is_dir && resolveGameBadge(child) && onOpenGames && (
                            <button
                              onClick={onOpenGames}
                              className="p-1.5 rounded hover:bg-amber-100 text-amber-700 cursor-pointer"
                              title="在游戏与精彩时刻专页中管理"
                            >
                              <Gamepad2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {child.is_dir && (
                            <button
                              onClick={() => onSendToMover(child.path)}
                              className="p-1.5 rounded hover:bg-teal-100 text-teal-700 cursor-pointer"
                              title="无损搬家到其他分区"
                            >
                              <ArrowRightLeft className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            onClick={() => onSendToUnlocker(child.path)}
                            className="p-1.5 rounded hover:bg-amber-100 text-amber-700 cursor-pointer"
                            title="检查占用 / 安全删除"
                          >
                            <Lock className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {subTab === "files" && (
                <div className="divide-y divide-slate-100">
                  {result.top_files.map((f) => (
                    <div
                      key={f.path}
                      className="px-4 py-2.5 flex items-center gap-3 hover:bg-slate-50 text-xs"
                    >
                      <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-slate-800 truncate">
                          {f.name}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 truncate">
                          {f.path}
                        </div>
                      </div>
                      <span className="text-slate-400 tabular-nums shrink-0">
                        {f.modified}
                      </span>
                      <span className="w-20 text-right font-semibold text-slate-900 tabular-nums shrink-0">
                        {formatBytes(f.size_bytes)}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => void api.revealInExplorer(f.path)}
                          className="p-1.5 rounded hover:bg-slate-200 text-slate-600 cursor-pointer"
                          title="打开所在文件夹"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => onSendToUnlocker(f.path)}
                          className="p-1.5 rounded hover:bg-amber-100 text-amber-700 cursor-pointer"
                          title="检查占用或安全删除"
                        >
                          <Lock className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {subTab === "extensions" && (
                <div className="divide-y divide-slate-100">
                  {result.extensions.map((ext) => {
                    const pct =
                      result.total_bytes > 0
                        ? (ext.total_bytes / result.total_bytes) * 100
                        : 0;
                    return (
                      <div
                        key={ext.extension}
                        className="px-4 py-2.5 flex items-center gap-4 text-xs"
                      >
                        <span className="w-28 font-mono font-semibold text-slate-800">
                          {ext.extension}
                        </span>
                        <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-teal-600 rounded-full"
                            style={{ width: `${Math.min(100, Math.max(1, pct))}%` }}
                          />
                        </div>
                        <span className="w-24 text-right text-slate-500 tabular-nums">
                          {ext.file_count.toLocaleString()} 个
                        </span>
                        <span className="w-24 text-right font-semibold text-slate-900 tabular-nums">
                          {formatBytes(ext.total_bytes)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
