import type { GameEntry } from "../types";

// Lightweight cross-page in-memory cache so switching tabs or opening Analyzer never triggers redundant disk scans.
let cachedGames: GameEntry[] | null = null;
const gameListeners = new Set<(games: GameEntry[]) => void>();

export const scanCache = {
  getGames: () => cachedGames,
  setGames: (games: GameEntry[]) => {
    cachedGames = games;
    for (const fn of gameListeners) {
      fn(games);
    }
  },
  subscribeGames: (fn: (games: GameEntry[]) => void) => {
    gameListeners.add(fn);
    return () => {
      gameListeners.delete(fn);
    };
  },
};

export function formatScanClock(date: Date | null): string {
  if (!date) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
