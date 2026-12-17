'use client';

import { useCallback, useEffect, useState } from 'react';

/**
 * 自选股 / 关注板块 —— 纯 localStorage，无后端。
 *
 * 为什么需要：连板表和板块榜每天都不一样，用户想盯的那几只票散落在各处。
 * 存一次代码，之后在连板表里高亮、在自选面板里集中看行情。
 *
 * 实现约束（AGENTS.md「Hydration 防范」第 1 条）：
 *   首帧必须返回空集合。localStorage 只在浏览器存在，
 *   在 useState 初始化函数里读会让服务端输出 []、客户端首帧输出有内容，
 *   触发 hydration mismatch。真实值由 effect 同步。
 */

const STOCKS_KEY = 'dashboard.watchlist.stocks';
const SECTORS_KEY = 'dashboard.watchlist.sectors';

/** 跨标签页同步：另一个标签页改了自选，这边也要跟上 */
const SYNC_EVENT = 'dashboard-watchlist-change';

/** 只接受字符串、去掉首尾空白、丢空值、按出现顺序去重 */
function cleanNames(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const name = item.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

function readList(key: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    return cleanNames(JSON.parse(raw));
  } catch {
    // JSON 损坏或隐私模式下 localStorage 不可用，一律当空
    return [];
  }
}

function writeList(key: string, list: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(list));
    window.dispatchEvent(new CustomEvent(SYNC_EVENT));
  } catch {
    // 配额满或隐私模式：静默失败，本次会话内状态仍然正确
  }
}

/** 备份导入的入参类型：来自 JSON 文件，可能是任意值，这里只做形状校验 */
export interface WatchlistBackup {
  stocks?: unknown;
  sectors?: unknown;
}

export interface WatchlistState {
  stocks: string[];
  sectors: string[];
  /** 首帧为 false，effect 跑完后才 true —— 调用方需要区分「还没读」与「读了是空」 */
  hydrated: boolean;
  toggleStock: (name: string) => void;
  toggleSector: (name: string) => void;
  hasStock: (name: string) => boolean;
  hasSector: (name: string) => boolean;
  /**
   * 合并导入自选备份（只增不删，去重/去空/只收字符串）。
   * 返回实际新增的条数，供调用方给出提示。
   */
  importLists: (backup: WatchlistBackup) => { addedStocks: number; addedSectors: number };
  clear: () => void;
}

export function useWatchlist(): WatchlistState {
  const [stocks, setStocks] = useState<string[]>([]);
  const [sectors, setSectors] = useState<string[]>([]);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    const sync = () => {
      setStocks(readList(STOCKS_KEY));
      setSectors(readList(SECTORS_KEY));
    };
    sync();
    setHydrated(true);

    window.addEventListener(SYNC_EVENT, sync);
    // storage 事件只在「其他标签页」触发，正好补上跨标签同步
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(SYNC_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const toggleStock = useCallback((name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setStocks((prev) => {
      const next = prev.includes(trimmed)
        ? prev.filter((v) => v !== trimmed)
        : [...prev, trimmed];
      writeList(STOCKS_KEY, next);
      return next;
    });
  }, []);

  const toggleSector = useCallback((name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSectors((prev) => {
      const next = prev.includes(trimmed)
        ? prev.filter((v) => v !== trimmed)
        : [...prev, trimmed];
      writeList(SECTORS_KEY, next);
      return next;
    });
  }, []);

  const hasStock = useCallback((name: string) => stocks.includes(name.trim()), [stocks]);
  const hasSector = useCallback((name: string) => sectors.includes(name.trim()), [sectors]);

  /**
   * 合并导入自选备份：只增不删，已有内容一个不丢。
   * 以 localStorage 当前值为准做合并，避免 React 状态尚未刷新时拿到旧值。
   */
  const importLists = useCallback((backup: WatchlistBackup) => {
    const prevStocks = readList(STOCKS_KEY);
    const prevSectors = readList(SECTORS_KEY);
    const nextStocks = cleanNames([...prevStocks, ...cleanNames(backup.stocks)]);
    const nextSectors = cleanNames([...prevSectors, ...cleanNames(backup.sectors)]);
    const addedStocks = nextStocks.length - prevStocks.length;
    const addedSectors = nextSectors.length - prevSectors.length;
    if (addedStocks > 0) {
      writeList(STOCKS_KEY, nextStocks);
      setStocks(nextStocks);
    }
    if (addedSectors > 0) {
      writeList(SECTORS_KEY, nextSectors);
      setSectors(nextSectors);
    }
    return { addedStocks, addedSectors };
  }, []);

  const clear = useCallback(() => {
    setStocks([]);
    setSectors([]);
    writeList(STOCKS_KEY, []);
    writeList(SECTORS_KEY, []);
  }, []);

  return {
    stocks,
    sectors,
    hydrated,
    toggleStock,
    toggleSector,
    hasStock,
    hasSector,
    importLists,
    clear,
  };
}
