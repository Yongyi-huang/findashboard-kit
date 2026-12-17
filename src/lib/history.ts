/**
 * 跨日期聚合层 —— 纯函数，不碰 fs。
 *
 * 三个新功能都依赖「扫全部日报」：多日情绪走势、板块连续性、跨日期搜索。
 * 采集与读取在这里分开：本文件只做「已经读进来的 ReportData 数组 → 聚合结果」，
 * 读文件由 report-store.ts 的 loadAllReports() 负责。
 *
 * 为什么不直接用 charts.limits.temps：
 *   那个序列是 v1 四因子口径（0~100），与页面温度计的 v2 六因子（-100~+100）
 *   不是同一个东西。放同一条曲线上会让人以为温度计读数错了。
 *   这里统一用 resolveTemperature() 重算，保证与温度计完全一致。
 */

import type { ReportData } from './types';
import { resolveTemperature } from './temperature';

/** 一个交易日的情绪快照 */
export interface HistoryPoint {
  /** YYYY-MM-DD */
  date: string;
  /** MM-DD，图表横轴用 */
  short: string;
  /** v2 温度（-100 ~ +100），与页面温度计同口径 */
  temp: number;
  /** 温度档位 */
  level: string;
  /** 涨停家数 */
  limitUp: number;
  /** 跌停家数 */
  limitDown: number;
  /** 最高连板 */
  maxBoard: number;
  /** 当日主标题，搜索结果与 tooltip 用 */
  mainTitle: string;
}

/** 板块连续上榜统计 */
export interface SectorStreak {
  name: string;
  /** 出现总天数 */
  totalDays: number;
  /**
   * 截至最新一日的连续天数。
   * 最新一日已经不在榜时为 0 —— 「连续 3 日」但已经断了两天，
   * 说成连续 3 日会让人以为它现在还是主线。
   */
  currentStreak: number;
  /** 历史最长连续 */
  longestStreak: number;
  /** 最近一次出现的日期 */
  lastDate: string;
  /** 出现过的日期（升序） */
  dates: string[];
  /** 最新一日的方向：true=领涨/主线，false=领跌 */
  isPositive: boolean;
  /** 最新一日的标签（主线 / 领涨 / 领跌 / 延续…） */
  latestTag: string;
  /** 最新一日的涨跌幅文案，如 "+6.2%" */
  latestChange: string;
  /** 历史平均星级（alerts.starRating），无数据时为 null */
  avgStar: number | null;
}

/** 全文搜索索引条目 */
export interface SearchEntry {
  date: string;
  /** stock=个股 / sector=板块 / title=日报标题 / view=分析师观点 */
  kind: 'stock' | 'sector' | 'title' | 'view';
  /** 展示文本 */
  text: string;
  /** 附加说明（板块标签、连板高度等） */
  meta?: string;
}

export interface HistoryAggregate {
  /** 按日期升序 */
  points: HistoryPoint[];
  /** 按 currentStreak 降序，其次 totalDays */
  streaks: SectorStreak[];
  /** 搜索索引 */
  searchIndex: SearchEntry[];
  /** 实际参与聚合的日报份数 */
  reportCount: number;
}

/**
 * 只取聚合需要的字段，避免把整份 ReportData 带进客户端包。
 *
 * 与 ReportData 的差别：除 date 外全部可选 —— 聚合层要能吃下
 * 字段残缺的旧日报，缺什么都跳过那一条，不整体失败。
 */
export interface HistorySource {
  date: string;
  mainTitle?: string;
  summary?: ReportData['summary'];
  ladder?: ReportData['ladder'];
  alerts?: ReportData['alerts'];
  maView?: ReportData['maView'];
  qianView?: ReportData['qianView'];
  sectorDistribution?: ReportData['sectorDistribution'];
}

function toShort(date: string): string {
  return date.length === 10 ? date.slice(5) : date;
}

/** 把 HTML 标签剥掉，搜索索引与展示都不该带标签 */
function stripHtml(html: string | undefined): string {
  if (!html) return '';
  return html.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
}

/**
 * 聚合全部日报。
 *
 * @param reports 任意顺序，内部会按 date 升序排
 */
export function aggregateHistory(reports: HistorySource[]): HistoryAggregate {
  const sorted = [...reports].sort((a, b) => a.date.localeCompare(b.date));

  const points: HistoryPoint[] = [];
  for (const report of sorted) {
    const ladder = report.ladder ?? [];
    const temp = resolveTemperature({ summary: report.summary, ladder });
    const maxBoard = ladder.reduce((max, step) => Math.max(max, step?.tier ?? 0), 0);
    points.push({
      date: report.date,
      short: toShort(report.date),
      temp: temp.score,
      level: temp.level,
      limitUp: report.summary?.limitUp ?? 0,
      limitDown: report.summary?.limitDown ?? 0,
      maxBoard,
      mainTitle: report.mainTitle ?? '',
    });
  }

  return {
    points,
    streaks: buildSectorStreaks(sorted),
    searchIndex: buildSearchIndex(sorted),
    reportCount: sorted.length,
  };
}

/**
 * 板块连续性。
 *
 * 口径：只统计 `alerts`（当日异动板块），不看 charts.sectors 全量排行 ——
 * 后者每天都有一百多个板块，统计「连续上榜」没有信息量。
 *
 * 「连续」的定义：板块出现的日期在**全部日报日期序列**里相邻。
 * 只看板块自己的日期序列判断不出间断（它的日期天然就是紧挨着的），
 * 必须拿全局日期序列做参照 —— 12-04 出现、12-07 出现、12-08 出现，
 * 中间隔了 12-07 不在榜，那 12-08 这一天连续天数应该是 1 而不是 3。
 */
function buildSectorStreaks(reports: HistorySource[]): SectorStreak[] {
  interface Acc {
    dates: string[];
    isPositive: boolean;
    latestTag: string;
    latestChange: string;
    stars: number[];
  }
  const map = new Map<string, Acc>();

  for (const report of reports) {
    for (const alert of report.alerts ?? []) {
      if (!alert?.name) continue;
      const acc = map.get(alert.name) ?? {
        dates: [],
        isPositive: alert.isPositive,
        latestTag: alert.tag ?? '',
        latestChange: alert.change ?? '',
        stars: [],
      };
      acc.dates.push(report.date);
      // 每出现一次就覆盖成最新一日的状态（reports 已升序）
      acc.isPositive = alert.isPositive;
      acc.latestTag = alert.tag ?? '';
      acc.latestChange = alert.change ?? '';
      if (typeof alert.starRating === 'number') acc.stars.push(alert.starRating);
      map.set(alert.name, acc);
    }
  }

  // 全局日期序列的序号表：某天在序列里排第几
  const order = new Map<string, number>();
  reports.forEach((report, i) => order.set(report.date, i));

  const latestDate = reports.length > 0 ? reports[reports.length - 1].date : '';

  const streaks: SectorStreak[] = [];
  for (const [name, acc] of map) {
    const { current, longest } = measureStreak(acc.dates, order);
    const lastDate = acc.dates[acc.dates.length - 1];
    streaks.push({
      name,
      totalDays: acc.dates.length,
      // 最后一次上榜不是最新交易日 → 已经断档，当前连续归零
      currentStreak: lastDate === latestDate ? current : 0,
      longestStreak: longest,
      lastDate,
      dates: acc.dates,
      isPositive: acc.isPositive,
      latestTag: acc.latestTag,
      latestChange: acc.latestChange,
      avgStar: acc.stars.length > 0 ? acc.stars.reduce((a, b) => a + b, 0) / acc.stars.length : null,
    });
  }

  return streaks.sort((a, b) => {
    if (b.currentStreak !== a.currentStreak) return b.currentStreak - a.currentStreak;
    if (b.totalDays !== a.totalDays) return b.totalDays - a.totalDays;
    // 同样天数时让最新一日还在榜上的排前面
    const aOn = a.lastDate === latestDate ? 1 : 0;
    const bOn = b.lastDate === latestDate ? 1 : 0;
    if (bOn !== aOn) return bOn - aOn;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
}

/**
 * 计算「截至最后一次上榜」的连续天数与历史最长连续。
 *
 * @param dates 该板块出现过的日期，必须升序
 * @param order 全局日报日期 → 序号。相邻两个日期的序号差为 1 才算连续，
 *              差值 > 1 说明中间有交易日没上榜，连续中断。
 *
 * 不推断交易日历：缺日报可能是休市也可能是没采集，
 * 用「全局序列里相邻」而不是「自然日相邻」正好绕开这个歧义。
 */
function measureStreak(
  dates: string[],
  order: Map<string, number>,
): { current: number; longest: number } {
  if (dates.length === 0) return { current: 0, longest: 0 };

  let longest = 1;
  let run = 1;
  for (let i = 1; i < dates.length; i += 1) {
    const prev = order.get(dates[i - 1]);
    const curr = order.get(dates[i]);
    // 序号相邻（或同一日期重复出现）才延续，否则中断重算
    const adjacent = prev !== undefined && curr !== undefined && curr - prev <= 1;
    run = adjacent ? run + 1 : 1;
    if (run > longest) longest = run;
  }
  return { current: run, longest };
}

/** 建搜索索引：个股名 / 板块名 / 日报标题 / 分析师观点 */
function buildSearchIndex(reports: HistorySource[]): SearchEntry[] {
  const entries: SearchEntry[] = [];
  const seen = new Set<string>();

  const push = (entry: SearchEntry) => {
    const key = `${entry.date}|${entry.kind}|${entry.text}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(entry);
  };

  for (const report of reports) {
    if (report.mainTitle) {
      push({ date: report.date, kind: 'title', text: report.mainTitle });
    }

    for (const alert of report.alerts ?? []) {
      if (!alert?.name) continue;
      push({
        date: report.date,
        kind: 'sector',
        text: alert.name,
        meta: [alert.tag, alert.change].filter(Boolean).join(' · '),
      });
    }

    for (const step of report.ladder ?? []) {
      if (!step?.stock) continue;
      // 一个 ladder 项可能塞了多只股票（顿号分隔）
      for (const raw of step.stock.split(/[、,，]/)) {
        const name = raw.trim();
        if (!name || name.includes('示例')) continue;
        push({
          date: report.date,
          kind: 'stock',
          text: name,
          meta: step.height ? `${step.height}${step.sector ? ` · ${step.sector}` : ''}` : step.sector,
        });
      }
    }

    // 涨停热点分布表里的个股（比 ladder 全得多）
    for (const row of report.sectorDistribution?.rows ?? []) {
      for (const raw of row.stocks ?? []) {
        if (!raw) continue;
        for (const piece of raw.split(/[、,，]/)) {
          const name = piece.trim();
          if (!name || name.includes('示例')) continue;
          push({ date: report.date, kind: 'stock', text: name, meta: row.height });
        }
      }
    }

    const maBody = stripHtml(report.maView?.body);
    if (maBody) push({ date: report.date, kind: 'view', text: maBody.slice(0, 120), meta: '马老师视角' });
    const qianBody = stripHtml(report.qianView?.body);
    if (qianBody) {
      push({ date: report.date, kind: 'view', text: qianBody.slice(0, 120), meta: '钱老师视角' });
    }
  }

  return entries;
}

/** 搜索：大小写不敏感的子串匹配，个股优先，其次板块，再标题/观点 */
export function searchHistory(index: SearchEntry[], query: string, limit = 30): SearchEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const rank: Record<SearchEntry['kind'], number> = { stock: 0, sector: 1, title: 2, view: 3 };
  return index
    .filter((entry) => entry.text.toLowerCase().includes(q))
    .sort((a, b) => {
      if (rank[a.kind] !== rank[b.kind]) return rank[a.kind] - rank[b.kind];
      // 同类里新的在前
      return b.date.localeCompare(a.date);
    })
    .slice(0, limit);
}
