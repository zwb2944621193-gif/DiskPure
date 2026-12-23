import React, { useMemo, useState } from "react";
import type { DirNode } from "../types";
import { formatBytes } from "../lib/api";

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  node: DirNode;
  color: string;
}

const PALETTE = [
  "#0F766E",
  "#0369A1",
  "#1D4ED8",
  "#0D9488",
  "#4338CA",
  "#0284C7",
  "#15803D",
  "#B45309",
  "#6D28D9",
  "#475569",
];

function layoutSliceDice(
  nodes: DirNode[],
  x: number,
  y: number,
  w: number,
  h: number
): Rect[] {
  const valid = nodes.filter((n) => n.size_bytes > 0).slice(0, 28);
  const total = valid.reduce((s, n) => s + n.size_bytes, 0);
  if (total <= 0 || valid.length === 0) return [];

  const rects: Rect[] = [];
  let cx = x;
  let cy = y;
  let remW = w;
  let remH = h;
  let remTotal = total;

  // Binary strip squarify approximation for crisp legible rectangles
  let i = 0;
  while (i < valid.length && remW > 1 && remH > 1) {
    const horizontal = remW >= remH;
    // Take 1..3 items per strip until aspect ratio degrades
    let stripSum = 0;
    const strip: DirNode[] = [];
    const targetShare = Math.max(remTotal * 0.28, valid[i].size_bytes);
    while (i < valid.length && (strip.length === 0 || stripSum < targetShare)) {
      strip.push(valid[i]);
      stripSum += valid[i].size_bytes;
      i++;
      if (strip.length >= 4) break;
    }

    const ratio = stripSum / remTotal;
    if (horizontal) {
      const stripW = remW * ratio;
      let sy = cy;
      for (const item of strip) {
        const ih = (item.size_bytes / stripSum) * remH;
        rects.push({
          x: cx,
          y: sy,
          w: stripW,
          h: ih,
          node: item,
          color: PALETTE[rects.length % PALETTE.length],
        });
        sy += ih;
      }
      cx += stripW;
      remW -= stripW;
    } else {
      const stripH = remH * ratio;
      let sx = cx;
      for (const item of strip) {
        const iw = (item.size_bytes / stripSum) * remW;
        rects.push({
          x: sx,
          y: cy,
          w: iw,
          h: stripH,
          node: item,
          color: PALETTE[rects.length % PALETTE.length],
        });
        sx += iw;
      }
      cy += stripH;
      remH -= stripH;
    }
    remTotal -= stripSum;
  }

  return rects;
}

interface TreemapProps {
  node: DirNode;
  onSelect: (child: DirNode) => void;
}

export const Treemap: React.FC<TreemapProps> = ({ node, onSelect }) => {
  const [hovered, setHovered] = useState<DirNode | null>(null);
  const width = 920;
  const height = 260;

  const rects = useMemo(
    () => layoutSliceDice(node.children, 0, 0, width, height),
    [node]
  );

  if (rects.length === 0) {
    return (
      <div className="h-[260px] flex items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-sm text-slate-500">
        当前目录无可展示的子项体积分布
      </div>
    );
  }

  return (
    <div className="relative rounded-lg border border-slate-200 bg-white overflow-hidden">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-[260px] block select-none"
        preserveAspectRatio="none"
      >
        {rects.map((r) => {
          const isHov = hovered?.path === r.node.path;
          const showLabel = r.w > 78 && r.h > 34;
          const showSize = r.w > 78 && r.h > 50;
          return (
            <g
              key={r.node.path}
              className="cursor-pointer"
              onMouseEnter={() => setHovered(r.node)}
              onMouseLeave={() => setHovered(null)}
              onClick={() => onSelect(r.node)}
            >
              <rect
                x={r.x + 1.5}
                y={r.y + 1.5}
                width={Math.max(0, r.w - 3)}
                height={Math.max(0, r.h - 3)}
                rx={4}
                fill={r.color}
                fillOpacity={isHov ? 0.96 : 0.84}
                stroke={isHov ? "#0F172A" : "#FFFFFF"}
                strokeWidth={isHov ? 1.5 : 1}
              />
              {showLabel && (
                <text
                  x={r.x + 9}
                  y={r.y + 21}
                  fill="#FFFFFF"
                  fontSize="12"
                  fontWeight="600"
                  style={{ pointerEvents: "none" }}
                >
                  {r.node.name.length > Math.floor(r.w / 8.5)
                    ? `${r.node.name.slice(0, Math.max(4, Math.floor(r.w / 8.5) - 1))}…`
                    : r.node.name}
                </text>
              )}
              {showSize && (
                <text
                  x={r.x + 9}
                  y={r.y + 38}
                  fill="rgba(255,255,255,0.88)"
                  fontSize="11"
                  style={{ pointerEvents: "none" }}
                >
                  {formatBytes(r.node.size_bytes)}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      <div className="px-3.5 py-2 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600 min-h-[34px]">
        {hovered ? (
          <>
            <span className="truncate font-medium text-slate-800 max-w-[72%]">
              {hovered.is_dir ? "文件夹：" : "文件："}
              {hovered.path}
            </span>
            <span className="tabular-nums font-semibold text-teal-800 shrink-0">
              {formatBytes(hovered.size_bytes)} ·{" "}
              {node.size_bytes > 0
                ? `${((hovered.size_bytes / node.size_bytes) * 100).toFixed(1)}%`
                : "0%"}
            </span>
          </>
        ) : (
          <span>悬停查看路径与占比，点击文件夹色块可下钻查看下一层级</span>
        )}
      </div>
    </div>
  );
};
