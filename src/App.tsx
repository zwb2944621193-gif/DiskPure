import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowRightLeft,
  Boxes,
  Brain,
  Gamepad2,
  HardDrive,
  Lock,
  Minimize2,
  Package,
  PieChart,
  ScrollText,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { api, formatBytes } from "./lib/api";
import { CleanerPage } from "./pages/CleanerPage";
import { AiProjectsPage } from "./pages/AiProjectsPage";
import { ScatterPage } from "./pages/ScatterPage";
import { GamesPage } from "./pages/GamesPage";
import { ToolboxPage } from "./pages/ToolboxPage";
import { AnalyzerPage } from "./pages/AnalyzerPage";
import { MoverPage } from "./pages/MoverPage";
import { UnlockerPage } from "./pages/UnlockerPage";
import { UninstallerPage } from "./pages/UninstallerPage";
import { AuditPage } from "./pages/AuditPage";
import type { PageTab, SystemOverview } from "./types";

const NAV_ITEMS: { id: PageTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "cleaner", label: "垃圾清理", icon: Sparkles },
  { id: "ai_projects", label: "AI 项目清理", icon: Brain },
  { id: "scatter", label: "散落软件归整", icon: Boxes },
  { id: "games", label: "游戏与精彩时刻", icon: Gamepad2 },
  { id: "toolbox", label: "瘦身工具箱", icon: Minimize2 },
  { id: "analyzer", label: "空间分析", icon: PieChart },
  { id: "mover", label: "无损搬家", icon: ArrowRightLeft },
  { id: "unlocker", label: "占用解除", icon: Lock },
  { id: "uninstaller", label: "软件卸载", icon: Package },
  { id: "audit", label: "隔离区与日志", icon: ScrollText },
];

export default function App() {
  const [tab, setTab] = useState<PageTab>("cleaner");
  const [visitedTabs, setVisitedTabs] = useState<Set<PageTab>>(
    () => new Set<PageTab>(["cleaner"])
  );
  const [overview, setOverview] = useState<SystemOverview | null>(null);
  const [moverSeedPath, setMoverSeedPath] = useState("");
  const [unlockerSeedPath, setUnlockerSeedPath] = useState("");
  const [compressSeedPath, setCompressSeedPath] = useState("");

  const switchTab = useCallback((next: PageTab) => {
    setTab(next);
    setVisitedTabs((prev) => {
      if (prev.has(next)) return prev;
      const copy = new Set(prev);
      copy.add(next);
      return copy;
    });
  }, []);

  const refreshOverview = useCallback(async () => {
    try {
      const data = await api.getSystemOverview();
      setOverview(data);
    } catch {
      // ignore during browser preview
    }
  }, []);

  useEffect(() => {
    void refreshOverview();
  }, [refreshOverview]);

  const handleSendToMover = (path: string) => {
    setMoverSeedPath(path);
    switchTab("mover");
  };

  const handleSendToUnlocker = (path: string) => {
    setUnlockerSeedPath(path);
    switchTab("unlocker");
  };

  const handleSendToCompress = (path: string) => {
    setCompressSeedPath(path);
    switchTab("toolbox");
  };

  const sysDrive =
    overview?.drives.find((d) => d.is_system_drive) ?? overview?.drives[0];
  const usedPct =
    sysDrive && sysDrive.total_bytes > 0
      ? (sysDrive.used_bytes / sysDrive.total_bytes) * 100
      : 0;

  return (
    <div className="h-screen w-screen flex bg-[#F6F8FA] text-slate-900 overflow-hidden">
      {/* Left Navigation Rail */}
      <aside className="w-56 shrink-0 bg-[#F0F4F8] border-r border-slate-200 flex flex-col">
        {/* Brand */}
        <div className="px-4 py-4 border-b border-slate-200/80 flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-teal-700 text-white flex items-center justify-center shrink-0">
            <ShieldCheck className="w-4.5 h-4.5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold tracking-tight text-slate-900">
              DiskPure
            </div>
            <div className="text-[11px] text-slate-500">
              {overview?.is_admin ? "管理员模式 · 全功能" : "标准权限模式"}
            </div>
          </div>
        </div>

        {/* Navigation */}
        <nav className="flex-1 p-2.5 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => switchTab(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-white text-teal-800 shadow-xs border border-slate-200/90 font-semibold"
                    : "text-slate-600 hover:bg-slate-200/50 hover:text-slate-900 border border-transparent"
                }`}
              >
                <Icon
                  className={`w-4 h-4 ${
                    active ? "text-teal-700" : "text-slate-400"
                  }`}
                />
                <span>{item.label}</span>
                {item.id === "mover" && (overview?.active_migrations ?? 0) > 0 && (
                  <span className="ml-auto text-[10px] px-1.5 py-0.2 rounded-full bg-teal-100 text-teal-800 tabular-nums">
                    {overview?.active_migrations}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Telemetry */}
        <div className="p-3 border-t border-slate-200/80 space-y-2.5">
          {sysDrive && (
            <div className="bg-white rounded-lg border border-slate-200 p-3 space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800 inline-flex items-center gap-1">
                  <HardDrive className="w-3.5 h-3.5 text-teal-700" />
                  系统盘 {sysDrive.letter.replace("\\", "")}
                </span>
                <span className="text-[11px] text-slate-500 tabular-nums">
                  {usedPct.toFixed(0)}%
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                <div
                  className={`h-full rounded-full ${
                    usedPct > 88
                      ? "bg-red-600"
                      : usedPct > 75
                      ? "bg-amber-500"
                      : "bg-teal-600"
                  }`}
                  style={{ width: `${Math.min(100, usedPct)}%` }}
                />
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums">
                可用 <strong className="text-slate-800">{formatBytes(sysDrive.free_bytes)}</strong>{" "}
                / {formatBytes(sysDrive.total_bytes)}
              </div>
            </div>
          )}

          {overview && overview.total_reclaimed_bytes > 0 && (
            <div className="px-2.5 py-1.5 rounded-md bg-teal-50 border border-teal-200/80 text-[11px] text-teal-900 flex items-center justify-between tabular-nums">
              <span>累计已释放</span>
              <strong>{formatBytes(overview.total_reclaimed_bytes)}</strong>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content — Keep-Alive mounted tabs prevent redundant disk rescans on navigation */}
      <main className="flex-1 min-w-0 h-full overflow-hidden relative">
        {visitedTabs.has("cleaner") && (
          <div className={tab === "cleaner" ? "h-full w-full" : "hidden"}>
            <CleanerPage onRefreshOverview={() => void refreshOverview()} />
          </div>
        )}
        {visitedTabs.has("ai_projects") && (
          <div className={tab === "ai_projects" ? "h-full w-full" : "hidden"}>
            <AiProjectsPage
              onRefreshOverview={() => void refreshOverview()}
              onSendToMover={handleSendToMover}
              onSendToCompress={handleSendToCompress}
            />
          </div>
        )}
        {visitedTabs.has("scatter") && (
          <div className={tab === "scatter" ? "h-full w-full" : "hidden"}>
            <ScatterPage
              drives={overview?.drives ?? []}
              onRefreshOverview={() => void refreshOverview()}
            />
          </div>
        )}
        {visitedTabs.has("games") && (
          <div className={tab === "games" ? "h-full w-full" : "hidden"}>
            <GamesPage
              onRefreshOverview={() => void refreshOverview()}
              onSendToMover={handleSendToMover}
              onSendToCompress={handleSendToCompress}
            />
          </div>
        )}
        {visitedTabs.has("toolbox") && (
          <div className={tab === "toolbox" ? "h-full w-full" : "hidden"}>
            <ToolboxPage
              drives={overview?.drives ?? []}
              initialCompressPath={compressSeedPath}
              onRefreshOverview={() => void refreshOverview()}
            />
          </div>
        )}
        {visitedTabs.has("analyzer") && (
          <div className={tab === "analyzer" ? "h-full w-full" : "hidden"}>
            <AnalyzerPage
              drives={overview?.drives ?? []}
              onSendToMover={handleSendToMover}
              onSendToUnlocker={handleSendToUnlocker}
              onOpenGames={() => switchTab("games")}
            />
          </div>
        )}
        {visitedTabs.has("mover") && (
          <div className={tab === "mover" ? "h-full w-full" : "hidden"}>
            <MoverPage
              initialSourcePath={moverSeedPath}
              onRefreshOverview={() => void refreshOverview()}
            />
          </div>
        )}
        {visitedTabs.has("unlocker") && (
          <div className={tab === "unlocker" ? "h-full w-full" : "hidden"}>
            <UnlockerPage initialTargetPath={unlockerSeedPath} />
          </div>
        )}
        {visitedTabs.has("uninstaller") && (
          <div className={tab === "uninstaller" ? "h-full w-full" : "hidden"}>
            <UninstallerPage onRefreshOverview={() => void refreshOverview()} />
          </div>
        )}
        {visitedTabs.has("audit") && (
          <div className={tab === "audit" ? "h-full w-full" : "hidden"}>
            <AuditPage
              logPath={overview?.log_path ?? ""}
              onRefreshOverview={() => void refreshOverview()}
            />
          </div>
        )}
      </main>
    </div>
  );
}
