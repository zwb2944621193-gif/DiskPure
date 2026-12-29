import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Clapperboard,
  Clock,
  Film,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  Image as ImageIcon,
  Minimize2,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api, formatBytes, formatDuration } from "../lib/api";
import { formatScanClock, scanCache } from "../lib/scanCache";
import type { GameClipItem, GameSpaceReport } from "../types";

interface GamesPageProps {
  onRefreshOverview: () => void;
  onSendToMover: (path: string) => void;
  onSendToCompress: (path: string) => void;
}

export const GamesPage: React.FC<GamesPageProps> = ({
  onRefreshOverview,
  onSendToMover,
  onSendToCompress,
}) => {
  const [report, setReport] = useState<GameSpaceReport | null>(null);
  const [lastScannedAt, setLastScannedAt] = useState<Date | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<"games" | "clips" | "caches">("games");
  const [platformFilter, setPlatformFilter] = useState<"all" | "Steam" | "WeGame" | "warn">("all");
  const [query, setQuery] = useState("");
  const [selectedClips, setSelectedClips] = useState<Set<string>>(new Set());
  const [useRecycleBin, setUseRecycleBin] = useState(true);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{
    kind: "clips" | "target";
    title: string;
    detail: string;
    paths?: string[];
    targetPath?: string;
    label?: string;
  } | null>(null);

  const runScan = async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const data = await api.scanGameSpace();
      setReport(data);
      setLastScannedAt(new Date());
      scanCache.setGames(data.games);
      setSelectedClips(new Set());
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void runScan();
  }, []);

  const filteredGames = useMemo(() => {
    if (!report) return [];
    const q = query.trim().toLowerCase();
    return report.games.filter((g) => {
      if (platformFilter === "Steam" && g.platform !== "Steam") return false;
      if (platformFilter === "WeGame" && g.platform !== "WeGame") return false;
      if (platformFilter === "warn" && !g.is_duplicate && !g.is_orphan) return false;
      if (!q) return true;
      return (
        g.name.toLowerCase().includes(q) ||
        (g.chinese_name ?? "").toLowerCase().includes(q) ||
        g.app_id.toLowerCase().includes(q) ||
        g.install_path.toLowerCase().includes(q)
      );
    });
  }, [report, platformFilter, query]);

  const allClipsMap = useMemo(() => {
    const map = new Map<string, GameClipItem>();
    for (const grp of report?.clip_groups ?? []) {
      for (const c of grp.clips) {
        map.set(c.path, c);
      }
    }
    return map;
  }, [report]);

  const selectedClipStats = useMemo(() => {
    let bytes = 0;
    for (const p of selectedClips) {
      bytes += allClipsMap.get(p)?.size_bytes ?? 0;
    }
    return { count: selectedClips.size, bytes };
  }, [selectedClips, allClipsMap]);

  const selectClipsPreset = (mode: "valorant" | "older30" | "all" | "none") => {
    if (mode === "none") {
      setSelectedClips(new Set());
      return;
    }
    const next = new Set<string>();
    for (const grp of report?.clip_groups ?? []) {
      for (const c of grp.clips) {
        if (mode === "all") next.add(c.path);
        else if (mode === "valorant" && grp.is_valorant_moment) next.add(c.path);
        else if (mode === "older30" && c.age_days >= 30) next.add(c.path);
      }
    }
    setSelectedClips(next);
  };

  const toggleClip = (path: string) => {
    setSelectedClips((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const toggleClipGroup = (clips: GameClipItem[]) => {
    const allSel = clips.every((c) => selectedClips.has(c.path));
    setSelectedClips((prev) => {
      const next = new Set(prev);
      for (const c of clips) {
        if (allSel) next.delete(c.path);
        else next.add(c.path);
      }
      return next;
    });
  };

  const handleAddClipDir = async () => {
    const picked = await api.pickDirectory("选择你的无畏时刻或游戏精彩时刻存放目录");
    if (!picked) return;
    try {
      await api.addCustomClipDir(picked);
      await runScan();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    }
  };

  const handleRemoveClipDir = async (dir: string) => {
    await api.removeCustomClipDir(dir);
    await runScan();
  };

  const executeConfirm = async () => {
    if (!confirmDelete) return;
    const req = confirmDelete;
    setConfirmDelete(null);
    setBusy(true);
    setFeedback(null);
    try {
      let msg = "";
      if (req.kind === "clips" && req.paths) {
        msg = await api.deleteGameClips(req.paths, useRecycleBin);
        const rmSet = new Set(req.paths.map((p) => p.toLowerCase()));
        setReport((prev) => {
          if (!prev) return prev;
          const clip_groups = prev.clip_groups
            .map((grp) => {
              const clips = grp.clips.filter(
                (c) => !rmSet.has(c.path.toLowerCase())
              );
              return {
                ...grp,
                clips,
                clip_count: clips.length,
                total_bytes: clips.reduce((s, c) => s + c.size_bytes, 0),
              };
            })
            .filter((grp) => grp.clips.length > 0);
          return {
            ...prev,
            clip_groups,
            total_clip_bytes: clip_groups.reduce(
              (s, g) => s + g.total_bytes,
              0
            ),
          };
        });
        setSelectedClips(new Set());
      } else if (req.kind === "target" && req.targetPath && req.label) {
        msg = await api.deleteGameTarget(req.targetPath, req.label, useRecycleBin);
        const rmLower = req.targetPath.toLowerCase();
        setReport((prev) => {
          if (!prev) return prev;
          const platform_caches = prev.platform_caches.filter(
            (c) => c.path.toLowerCase() !== rmLower
          );
          const games = prev.games
            .filter((g) => g.install_path.toLowerCase() !== rmLower)
            .map((g) => ({
              ...g,
              workshop_bytes:
                g.workshop_path?.toLowerCase() === rmLower ? 0 : g.workshop_bytes,
              workshop_path:
                g.workshop_path?.toLowerCase() === rmLower ? null : g.workshop_path,
              shadercache_bytes:
                g.shadercache_path?.toLowerCase() === rmLower
                  ? 0
                  : g.shadercache_bytes,
              shadercache_path:
                g.shadercache_path?.toLowerCase() === rmLower
                  ? null
                  : g.shadercache_path,
            }));
          scanCache.setGames(games);
          return {
            ...prev,
            games,
            platform_caches,
            total_game_bytes: games.reduce(
              (s, g) => s + g.size_bytes + g.workshop_bytes + g.shadercache_bytes,
              0
            ),
            total_cache_bytes: platform_caches.reduce(
              (s, c) => s + c.size_bytes,
              0
            ),
          };
        });
      }
      setFeedback({ ok: true, text: msg });
      onRefreshOverview();
    } catch (e) {
      setFeedback({ ok: false, text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const totalClipsCount = useMemo(
    () => (report?.clip_groups ?? []).reduce((s, g) => s + g.clip_count, 0),
    [report]
  );

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
            <Gamepad2 className="w-5 h-5 text-teal-700" />
            游戏空间标注与精彩时刻清理
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            精准实名标注 Steam 与 WeGame 每款游戏的磁盘占用、多盘重复安装、创意工坊与着色器缓存，并专清无畏时刻等游戏录制视频
            {lastScannedAt && (
              <span className="ml-2 text-teal-700 tabular-nums">
                · 缓存于 {formatScanClock(lastScannedAt)}（切换板块不重扫）
              </span>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => void handleAddClipDir()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-md cursor-pointer"
          >
            <FolderPlus className="w-3.5 h-3.5 text-teal-700" />
            添加录制/无畏时刻目录
          </button>
          <button
            onClick={() => void runScan()}
            disabled={loading || busy}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            {loading ? "扫描游戏库中..." : "重新扫描"}
          </button>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="px-6 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setActiveTab("games")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
              activeTab === "games"
                ? "bg-teal-700 text-white"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <Gamepad2 className="w-3.5 h-3.5" />
            Steam & WeGame 游戏 ({report?.games.length ?? 0})
          </button>
          <button
            onClick={() => setActiveTab("clips")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
              activeTab === "clips"
                ? "bg-teal-700 text-white"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <Clapperboard className="w-3.5 h-3.5" />
            精彩时刻与无畏时刻 ({totalClipsCount})
            {report && report.total_clip_bytes > 0 && (
              <span
                className={`text-[11px] px-1.5 rounded tabular-nums ${
                  activeTab === "clips"
                    ? "bg-white/20 text-white"
                    : "bg-amber-100 text-amber-800"
                }`}
              >
                {formatBytes(report.total_clip_bytes)}
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveTab("caches")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
              activeTab === "caches"
                ? "bg-teal-700 text-white"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            平台下载与日志缓存 ({report?.platform_caches.length ?? 0})
          </button>
        </div>

        {activeTab === "games" && (
          <div className="flex items-center gap-2">
            {(
              [
                ["all", "全部"],
                ["Steam", "Steam"],
                ["WeGame", "WeGame"],
                ["warn", "重复/残留"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setPlatformFilter(k)}
                className={`px-2 py-1 rounded text-xs cursor-pointer ${
                  platformFilter === k
                    ? "bg-slate-900 text-white"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {label}
              </button>
            ))}
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索游戏名或 ID..."
                className="pl-8 pr-3 py-1 text-xs bg-slate-50 border border-slate-200 rounded-md w-44 focus:outline-none focus:border-teal-600 focus:bg-white"
              />
            </div>
          </div>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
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

        {/* KPI summary */}
        {report && (
          <div className="grid grid-cols-4 gap-3">
            <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
              <div className="text-xs text-slate-500">Steam + WeGame 总占用</div>
              <div className="text-lg font-semibold text-slate-900 tabular-nums mt-0.5">
                {formatBytes(report.total_game_bytes)}
              </div>
            </div>
            <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
              <div className="text-xs text-slate-500">精彩时刻 / 录屏总占用</div>
              <div className="text-lg font-semibold text-amber-700 tabular-nums mt-0.5">
                {formatBytes(report.total_clip_bytes)}
              </div>
            </div>
            <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
              <div className="text-xs text-slate-500">平台下载与日志缓存</div>
              <div className="text-lg font-semibold text-teal-700 tabular-nums mt-0.5">
                {formatBytes(report.total_cache_bytes)}
              </div>
            </div>
            <div className="bg-white rounded-lg border border-slate-200 px-4 py-3">
              <div className="text-xs text-slate-500">扫描耗时</div>
              <div className="text-lg font-semibold text-slate-700 tabular-nums mt-0.5">
                {formatDuration(report.duration_ms)}
              </div>
            </div>
          </div>
        )}

        {loading && !report ? (
          <div className="py-20 text-center text-sm text-slate-500">
            正在解析 Steam libraryfolders.vdf / WeGame rail_apps 与全盘游戏精彩时刻录制...
          </div>
        ) : null}

        {/* TAB 1: GAMES LIST */}
        {report && activeTab === "games" && (
          <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
            {filteredGames.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-500">
                未找到匹配的游戏目录。
              </div>
            ) : (
              filteredGames.map((g) => {
                const total = g.size_bytes + g.workshop_bytes + g.shadercache_bytes;
                const displayTitle = g.chinese_name
                  ? `${g.chinese_name}`
                  : g.name;
                return (
                  <div
                    key={g.id}
                    className={`px-4 py-3.5 flex items-start justify-between gap-4 hover:bg-slate-50/70 ${
                      g.is_duplicate ? "bg-amber-50/40" : ""
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`text-[11px] font-semibold px-1.5 py-0.5 rounded border ${
                            g.platform === "Steam"
                              ? "bg-blue-50 text-blue-800 border-blue-200"
                              : "bg-amber-50 text-amber-800 border-amber-200"
                          }`}
                        >
                          {g.platform}
                        </span>
                        <span className="text-sm font-semibold text-slate-900">
                          {displayTitle}
                        </span>
                        {g.chinese_name && g.chinese_name !== g.name && (
                          <span className="text-xs text-slate-400">({g.name})</span>
                        )}
                        <span className="font-mono text-[11px] px-1.5 py-0.2 rounded bg-slate-100 text-slate-500">
                          ID {g.app_id}
                        </span>
                        {g.is_duplicate && (
                          <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200">
                            多盘重复安装！
                          </span>
                        )}
                        {g.is_orphan && (
                          <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                            疑似卸载残留
                          </span>
                        )}
                      </div>

                      <div className="font-mono text-[11px] text-slate-500 truncate">
                        {g.install_path}
                      </div>

                      <div className="flex items-center gap-3 flex-wrap text-[11px] text-slate-500 tabular-nums">
                        <span>本体：{formatBytes(g.size_bytes)}</span>
                        {g.workshop_bytes > 0 && (
                          <span className="text-indigo-700 font-medium">
                            创意工坊：{formatBytes(g.workshop_bytes)}
                          </span>
                        )}
                        {g.shadercache_bytes > 0 && (
                          <span className="text-teal-700 font-medium">
                            着色器/更新缓存：{formatBytes(g.shadercache_bytes)}
                          </span>
                        )}
                        {g.last_updated !== "-" && (
                          <span>最近更新：{g.last_updated}</span>
                        )}
                      </div>

                      {g.note && (
                        <div className="text-xs text-amber-800 flex items-center gap-1 pt-0.5">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>{g.note}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <div className="text-right tabular-nums mr-2">
                        <div className="text-sm font-bold text-slate-900">
                          {formatBytes(total)}
                        </div>
                      </div>
                      <button
                        onClick={() => void api.revealInExplorer(g.install_path)}
                        className="p-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer"
                        title="在资源管理器中查看"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => onSendToCompress(g.install_path)}
                        className="p-1.5 rounded border border-slate-200 bg-white hover:bg-indigo-50 text-indigo-700 cursor-pointer"
                        title="NTFS 无损透明压缩（不删文件直接省空间，游戏照常运行）"
                      >
                        <Minimize2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => onSendToMover(g.install_path)}
                        className="p-1.5 rounded border border-slate-200 bg-white hover:bg-teal-50 text-teal-700 cursor-pointer"
                        title="无损搬家到其他盘"
                      >
                        <ArrowRightLeft className="w-3.5 h-3.5" />
                      </button>
                      {g.shadercache_path && g.shadercache_bytes > 0 && (
                        <button
                          onClick={() =>
                            setConfirmDelete({
                              kind: "target",
                              title: `清理「${displayTitle}」的着色器/更新缓存`,
                              detail: `路径：${g.shadercache_path}（约 ${formatBytes(g.shadercache_bytes)}），不影响游戏本体和存档。`,
                              targetPath: g.shadercache_path!,
                              label: `${displayTitle} 缓存`,
                            })
                          }
                          className="px-2 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md cursor-pointer"
                        >
                          清缓存
                        </button>
                      )}
                      {g.workshop_path && g.workshop_bytes > 0 && (
                        <button
                          onClick={() =>
                            setConfirmDelete({
                              kind: "target",
                              title: `清理「${displayTitle}」的创意工坊模组`,
                              detail: `路径：${g.workshop_path}（约 ${formatBytes(g.workshop_bytes)}）。注意：如 Steam 仍订阅该模组，启动 Steam 时可能会重新下载。`,
                              targetPath: g.workshop_path!,
                              label: `${displayTitle} 创意工坊`,
                            })
                          }
                          className="px-2 py-1.5 text-xs font-medium text-indigo-800 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-md cursor-pointer"
                        >
                          清工坊
                        </button>
                      )}
                      <button
                        onClick={() =>
                          setConfirmDelete({
                            kind: "target",
                            title: `删除游戏目录「${displayTitle}」`,
                            detail: `将删除 ${g.install_path}（约 ${formatBytes(g.size_bytes)}）。${
                              g.is_duplicate
                                ? "此项为多盘重复安装目录，建议核对后删除旧副本。"
                                : "请确认你不再需要此游戏，或优先通过 Steam/WeGame 官方卸载。"
                            }`,
                            targetPath: g.install_path,
                            label: displayTitle,
                          })
                        }
                        className="p-1.5 rounded border border-slate-200 bg-white hover:bg-red-50 hover:text-red-700 hover:border-red-200 text-slate-500 cursor-pointer"
                        title="删除此游戏目录"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* TAB 2: HIGHLIGHTS & VALORANT MOMENTS */}
        {report && activeTab === "clips" && (
          <div className="space-y-3">
            {/* Quick selection strip */}
            <div className="bg-white rounded-xl border border-slate-200 px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-medium text-slate-700">快捷选择：</span>
                <button
                  onClick={() => selectClipsPreset("valorant")}
                  className="px-2.5 py-1 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-md cursor-pointer"
                >
                  选中全部无畏时刻
                </button>
                <button
                  onClick={() => selectClipsPreset("older30")}
                  className="px-2.5 py-1 text-xs font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-md cursor-pointer"
                >
                  选中 30 天前录制
                </button>
                <button
                  onClick={() => selectClipsPreset("all")}
                  className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                >
                  全选所有录制
                </button>
                <button
                  onClick={() => selectClipsPreset("none")}
                  className="px-2 py-1 text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  清空
                </button>
              </div>

              {report.custom_clip_dirs.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                  <span className="text-slate-400">自定义录制目录：</span>
                  {report.custom_clip_dirs.map((d) => (
                    <span
                      key={d}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-50 border border-slate-200 font-mono text-slate-600"
                    >
                      {d}
                      <button
                        onClick={() => void handleRemoveClipDir(d)}
                        className="hover:text-red-600 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {report.clip_groups.length === 0 ? (
              <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-xs text-slate-500 space-y-2">
                <Clapperboard className="w-8 h-8 text-teal-700 mx-auto opacity-75" />
                <div className="text-sm font-semibold text-slate-800">
                  未在默认路径发现游戏精彩时刻录制视频
                </div>
                <p>
                  如果你的“无畏时刻”或录屏保存在自定义位置，可点击右上角「添加录制/无畏时刻目录」一键纳入管理与删除。
                </p>
              </div>
            ) : (
              report.clip_groups.map((grp) => {
                const allSel = grp.clips.every((c) => selectedClips.has(c.path));
                const selInGrp = grp.clips.filter((c) => selectedClips.has(c.path)).length;
                return (
                  <div
                    key={grp.root_dir}
                    className={`bg-white rounded-xl border overflow-hidden ${
                      grp.is_valorant_moment
                        ? "border-rose-200 ring-1 ring-rose-100"
                        : "border-slate-200"
                    }`}
                  >
                    <div
                      className={`px-4 py-3 border-b flex items-center justify-between gap-4 ${
                        grp.is_valorant_moment
                          ? "bg-rose-50/60 border-rose-200/80"
                          : "bg-slate-50 border-slate-200"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold text-slate-900">
                            {grp.game_label}
                          </span>
                          <span className="text-[11px] px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600">
                            {grp.source}
                          </span>
                          {grp.is_valorant_moment && (
                            <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-rose-600 text-white">
                              重点关注 · 无畏时刻
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 truncate mt-0.5">
                          {grp.root_dir}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0 text-xs">
                        <span className="font-semibold text-slate-900 tabular-nums">
                          {formatBytes(grp.total_bytes)} · {grp.clip_count} 个文件
                        </span>
                        <button
                          onClick={() => void api.revealInExplorer(grp.root_dir)}
                          className="p-1.5 rounded bg-white border border-slate-200 hover:bg-slate-100 text-slate-600 cursor-pointer"
                          title="打开录制文件夹"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => toggleClipGroup(grp.clips)}
                          className="px-2.5 py-1 rounded bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 font-medium cursor-pointer"
                        >
                          {allSel ? "取消全选" : `全选此组 (${selInGrp}/${grp.clip_count})`}
                        </button>
                      </div>
                    </div>

                    <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                      {grp.clips.map((clip) => {
                        const checked = selectedClips.has(clip.path);
                        return (
                          <div
                            key={clip.path}
                            className={`px-4 py-2 flex items-center gap-3 text-xs ${
                              checked ? "bg-teal-50/40" : "hover:bg-slate-50"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleClip(clip.path)}
                              className="rounded border-slate-300 text-teal-700 cursor-pointer"
                            />
                            {clip.media_kind === "video" ? (
                              <Film className="w-4 h-4 text-rose-600 shrink-0" />
                            ) : clip.media_kind === "screenshot" ? (
                              <ImageIcon className="w-4 h-4 text-teal-600 shrink-0" />
                            ) : (
                              <Clapperboard className="w-4 h-4 text-amber-600 shrink-0" />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="font-medium text-slate-800 truncate">
                                {clip.file_name}
                              </div>
                              <div className="text-[11px] text-slate-400 flex items-center gap-2 tabular-nums">
                                <span className="inline-flex items-center gap-0.5">
                                  <Clock className="w-3 h-3" />
                                  {clip.created_at}
                                </span>
                                {clip.age_days > 0 && <span>({clip.age_days} 天前)</span>}
                              </div>
                            </div>
                            <span className="font-semibold text-slate-800 tabular-nums shrink-0">
                              {formatBytes(clip.size_bytes)}
                            </span>
                            <button
                              onClick={() => void api.openFileDefault(clip.path)}
                              className="p-1.5 rounded hover:bg-teal-100 text-teal-700 cursor-pointer"
                              title="调用系统播放器预览"
                            >
                              <Play className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => void api.revealInExplorer(clip.path)}
                              className="p-1.5 rounded hover:bg-slate-200 text-slate-500 cursor-pointer"
                              title="在文件夹中定位"
                            >
                              <FolderOpen className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* TAB 3: PLATFORM CACHES */}
        {report && activeTab === "caches" && (
          <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
            {report.platform_caches.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-500">
                Steam 与 WeGame 暂无需要清理的下载/日志缓存。
              </div>
            ) : (
              report.platform_caches.map((c) => (
                <div
                  key={c.path}
                  className="px-4 py-3 flex items-center justify-between gap-4 text-xs hover:bg-slate-50"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-[11px] font-semibold px-1.5 py-0.5 rounded border ${
                          c.platform === "Steam"
                            ? "bg-blue-50 text-blue-800 border-blue-200"
                            : "bg-amber-50 text-amber-800 border-amber-200"
                        }`}
                      >
                        {c.platform}
                      </span>
                      <span className="font-semibold text-slate-900">{c.label}</span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 truncate mt-0.5">
                      {c.path}
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0 tabular-nums">
                    <div className="text-right">
                      <div className="font-semibold text-slate-900">
                        {formatBytes(c.size_bytes)}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {c.file_count.toLocaleString()} 个文件
                      </div>
                    </div>
                    <button
                      onClick={() => void api.revealInExplorer(c.path)}
                      className="p-1.5 rounded border border-slate-200 hover:bg-slate-100 text-slate-600 cursor-pointer"
                      title="打开目录"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() =>
                        setConfirmDelete({
                          kind: "target",
                          title: `清理 ${c.label}`,
                          detail: `路径：${c.path}（约 ${formatBytes(c.size_bytes)}）。`,
                          targetPath: c.path,
                          label: c.label,
                        })
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      清理
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Sticky Footer for Clips Deletion */}
      {activeTab === "clips" && (
        <div className="px-6 py-3.5 bg-white border-t border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="tabular-nums">
              <div className="text-xs text-slate-500">已勾选精彩时刻 / 录制文件</div>
              <div className="text-base font-semibold text-rose-700">
                {formatBytes(selectedClipStats.bytes)}
                <span className="text-xs font-normal text-slate-500 ml-2">
                  ({selectedClipStats.count} 个文件)
                </span>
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
              <span>优先移入回收站（取消则直接彻底删除大视频）</span>
            </label>
          </div>

          <button
            onClick={() =>
              setConfirmDelete({
                kind: "clips",
                title: `删除选中的 ${selectedClipStats.count} 个游戏精彩时刻文件`,
                detail: `预计释放 ${formatBytes(selectedClipStats.bytes)}。${
                  useRecycleBin
                    ? "文件将先移入 Windows 回收站，可随时还原。"
                    : "已关闭回收站，视频将被直接永久删除以立即释放空间！"
                }`,
                paths: Array.from(selectedClips),
              })
            }
            disabled={selectedClipStats.count === 0 || busy}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-45 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            {busy ? "正在删除..." : "删除选中精彩时刻"}
          </button>
        </div>
      )}

      {/* Confirmation Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-5 shadow-xl space-y-3">
            <div className="flex items-center gap-2 text-amber-700">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h2 className="text-sm font-semibold text-slate-900">
                {confirmDelete.title}
              </h2>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              {confirmDelete.detail}
            </p>
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={useRecycleBin}
                onChange={(e) => setUseRecycleBin(e.target.checked)}
                className="rounded border-slate-300 text-teal-700"
              />
              <span>移入回收站（安全可反悔）</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setConfirmDelete(null)}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => void executeConfirm()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-md cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
