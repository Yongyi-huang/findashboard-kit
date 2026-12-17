/**
 * 数据读取层 —— 看板唯一的"数据入口"
 *
 * 设计原则：
 *   1. 页面只认「今天」，因此只需要按日期读单个文件，不做全量扫描；
 *   2. 文件缺失或结构非法时不抛错，返回 issues 供页面渲染引导式空态；
 *   3. 只用 Node 内置 fs，不依赖数据库，投资者把 JSON 放对位置即生效。
 *
 * 目录约定：
 *   data/reports/YYYY-MM-DD.json   当日日报（结构见 docs/data-contract.md）
 *   data/events/YYYY-MM-DD.json    当日财经事件
 */

import { promises as fs } from 'fs';
import path from 'path';
import type { DailyEvent, ReportData } from '@/lib/types';
import type { HistorySource } from '@/lib/history';
import { shiftDate } from '@/lib/date';

export const DATA_ROOT = path.join(process.cwd(), 'data');
export const REPORT_DIR = path.join(DATA_ROOT, 'reports');
export const EVENT_DIR = path.join(DATA_ROOT, 'events');
export const SCHEDULE_DIR = path.join(DATA_ROOT, 'schedule');

export const REPORT_PATH_HINT = 'data/reports/YYYY-MM-DD.json';
export const EVENT_PATH_HINT = 'data/events/YYYY-MM-DD.json';
export const SCHEDULE_PATH_HINT = 'data/schedule/YYYY-MM-DD.json';

/** 带日期的日程事件 —— 未来事件提醒用。当天事件（data/events）不带日期，日程（data/schedule）带。 */
export interface ScheduledEvent extends DailyEvent {
  date: string;
}

export interface LoadOutcome<T> {
  data: T | null;
  /** 为空表示读取成功；否则是要展示给使用者的问题清单 */
  issues: string[];
  /** 相对于项目根目录的文件路径，便于空态里直接显示 */
  file: string;
  exists: boolean;
}

/** 日报必填字段：缺失任意一项都会导致页面渲染出空白或错位，因此直接判定为不可用 */
const REQUIRED_FIELDS: Array<{ key: keyof ReportData; type: 'string' | 'array' | 'object' }> = [
  { key: 'date', type: 'string' },
  { key: 'dateLabel', type: 'string' },
  { key: 'weekday', type: 'string' },
  { key: 'mainTitle', type: 'string' },
  { key: 'subtitle', type: 'string' },
  { key: 'ladder', type: 'array' },
  { key: 'catalysts', type: 'array' },
  { key: 'overseas', type: 'array' },
  { key: 'metrics', type: 'array' },
  { key: 'movingAverages', type: 'array' },
  { key: 'factors', type: 'array' },
  { key: 'alerts', type: 'array' },
  { key: 'followUp', type: 'array' },
  { key: 'strategies', type: 'array' },
  { key: 'directions', type: 'array' },
  { key: 'scores', type: 'object' },
  { key: 'signal', type: 'object' },
  { key: 'charts', type: 'object' },
  { key: 'maView', type: 'object' },
  { key: 'qianView', type: 'object' },
];

const TYPE_LABEL: Record<'string' | 'array' | 'object', string> = {
  string: '字符串',
  array: '数组',
  object: '对象',
};

function typeMatches(value: unknown, type: 'string' | 'array' | 'object'): boolean {
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value);
  return typeof value === 'string' && value.length > 0;
}

export function validateReport(value: unknown): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return ['文件内容必须是一个 JSON 对象'];
  }
  const record = value as Record<string, unknown>;
  const issues: string[] = [];

  for (const field of REQUIRED_FIELDS) {
    if (record[field.key] === undefined || record[field.key] === null) {
      issues.push(`缺少必填字段 \`${field.key}\`（${TYPE_LABEL[field.type]}）`);
      continue;
    }
    if (!typeMatches(record[field.key], field.type)) {
      issues.push(`字段 \`${field.key}\` 类型应为${TYPE_LABEL[field.type]}`);
    }
  }

  // summary 可选，但一旦提供必须能支撑情绪温度计算
  if (record.summary !== undefined && record.summary !== null) {
    const summary = record.summary as Record<string, unknown>;
    const numeric = ['advance', 'decline', 'limitUp', 'limitDown'] as const;
    const missing = numeric.filter((k) => typeof summary[k] !== 'number');
    if (missing.length > 0) {
      issues.push(`\`summary\` 中 ${missing.join('、')} 应为数字，否则情绪温度无法自动计算`);
    }
  }

  return issues;
}

/**
 * 归一化单条事件到 DailyEvent 契约。
 *
 * 采集脚本 `scripts/fetch_daily_events.py` 输出的是
 * `event_title / event_time / event_level / event_summary / source_media / source_url`，
 * 而手写格式是 `title / time / importance / description / source`。
 * 两种格式都要能读，这里统一映射成契约字段，避免事件页空白标题 / 时间 `--:--`。
 */
function normalizeEvent(raw: unknown): DailyEvent | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;

  const title = str(r.title) ?? str(r.event_title);
  if (!title) return null;

  const time = str(r.time) ?? str(r.event_time) ?? '';
  const source = str(r.source) ?? str(r.source_media) ?? '';
  const description = str(r.description) ?? str(r.event_summary) ?? '';
  const importance = normalizeImportance(str(r.importance) ?? str(r.event_level));

  return { title, time, source, importance, description };
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function normalizeImportance(v: string | null): DailyEvent['importance'] {
  if (!v) return 'low';
  // 采集脚本的 event_level 可能是中文「重要/一般」或数值/星级
  if (/重要|高|high|^[4-9]$|^\d*[4-9]$/.test(v)) return 'high';
  if (/关注|中|medium|^[2-3]$/.test(v)) return 'medium';
  return 'low';
}

function validateEvents(value: unknown): { events: DailyEvent[]; issues: string[] } {
  let raw: unknown;
  if (Array.isArray(value)) {
    raw = value;
  } else if (typeof value === 'object' && value !== null) {
    const events = (value as Record<string, unknown>).events;
    if (Array.isArray(events)) {
      raw = events;
    } else {
      return { events: [], issues: ['文件应为数组，或包含 `events` 数组的对象'] };
    }
  } else {
    return { events: [], issues: ['文件内容必须是一个 JSON 数组'] };
  }

  const events: DailyEvent[] = [];
  for (const item of raw as unknown[]) {
    const normalized = normalizeEvent(item);
    if (normalized) events.push(normalized);
  }
  return { events, issues: [] };
}

async function readJson(file: string): Promise<unknown | undefined> {
  try {
    const raw = await fs.readFile(file, 'utf-8');
    return JSON.parse(raw) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** 读取某一天的日报 */
export async function loadReport(date: string): Promise<LoadOutcome<ReportData>> {
  const file = path.join(REPORT_DIR, `${date}.json`);
  const relative = `data/reports/${date}.json`;

  let value: unknown;
  try {
    value = await readJson(file);
  } catch {
    return { data: null, issues: [`${relative} 不是合法的 JSON，请检查括号与引号`], file: relative, exists: true };
  }

  if (value === undefined) {
    return { data: null, issues: [`未找到 ${relative}`], file: relative, exists: false };
  }

  const issues = validateReport(value);
  if (issues.length > 0) {
    return { data: null, issues, file: relative, exists: true };
  }

  const report = value as ReportData;
  if (report.date !== date) {
    return {
      data: null,
      issues: [`文件内 \`date\` 为 ${report.date}，与文件名 ${date} 不一致`],
      file: relative,
      exists: true,
    };
  }

  return { data: report, issues: [], file: relative, exists: true };
}

/** 读取某一天的事件；缺失视为"今天没有事件"，不算错误 */
export async function loadEvents(date: string): Promise<LoadOutcome<DailyEvent[]>> {
  const file = path.join(EVENT_DIR, `${date}.json`);
  const relative = `data/events/${date}.json`;

  let value: unknown;
  try {
    value = await readJson(file);
  } catch {
    return { data: null, issues: [`${relative} 不是合法的 JSON`], file: relative, exists: true };
  }

  if (value === undefined) {
    return { data: null, issues: [], file: relative, exists: false };
  }

  const { events, issues } = validateEvents(value);
  return { data: events, issues, file: relative, exists: true };
}

/**
 * 读取全部未来日程（data/schedule/*.json）。
 *
 * 每个日程文件的格式与 data/events 一致（数组，或 `{ events: [...] }`），
 * 唯一区别是文件名即日期，因此返回时给每条事件补上 `date` 字段。
 * 日历据此把「当天事件」和「未来日程」合并到同一个月历里渲染。
 *
 * 与 loadEvents 不同：这里要读全部文件（翻月日历需要跨月看到未来标记），
 * 而非只读某一天。日程文件通常很少，全量扫描开销可忽略。
 */
export async function loadSchedule(): Promise<{ events: ScheduledEvent[]; issues: string[] }> {
  let files: string[] = [];
  try {
    files = await fs.readdir(SCHEDULE_DIR);
  } catch {
    return { events: [], issues: [] };
  }

  const events: ScheduledEvent[] = [];
  const issues: string[] = [];

  const dateFiles = files
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .sort();

  for (const name of dateFiles) {
    const date = name.replace(/\.json$/, '');
    const relative = `data/schedule/${name}`;
    let value: unknown;
    try {
      value = await readJson(path.join(SCHEDULE_DIR, name));
    } catch {
      issues.push(`${relative} 不是合法的 JSON`);
      continue;
    }
    if (value === undefined) continue;

    const { events: dayEvents, issues: dayIssues } = validateEvents(value);
    issues.push(...dayIssues.map((i) => `${relative}: ${i}`));
    for (const e of dayEvents) {
      events.push({ ...e, date });
    }
  }

  events.sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''));
  return { events, issues };
}

/** 列出已有日报日期（升序），供采集脚本与排查用 */
export async function listReportDates(): Promise<string[]> {
  try {
    const files = await fs.readdir(REPORT_DIR);
    return files
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
      .map((name) => name.replace(/\.json$/, ''))
      .sort();
  } catch {
    return [];
  }
}

/**
 * 判断一份日报是否为「示例数据」。
 *
 * 模板自带的示例日报把股票名写成「示例科技」这类占位名，真实采集的日报不会。
 * 这里同时兼容显式的 `sample: true` 标记，供日后生成的演示数据使用。
 *
 * 只看 ladder 与显式标记，不做全文匹配 —— 解读文案里出现「示例」二字
 * 属于正常表述，误判成假数据反而更糟。
 */
export function isSampleReport(report: unknown): boolean {
  if (typeof report !== 'object' || report === null) return false;
  const record = report as Record<string, unknown>;
  if (record.sample === true || record.isSample === true) return true;

  const ladder = record.ladder;
  if (!Array.isArray(ladder) || ladder.length === 0) return false;
  return ladder.some((step) => {
    if (typeof step !== 'object' || step === null) return false;
    const stock = (step as Record<string, unknown>).stock;
    return typeof stock === 'string' && /示例/.test(stock);
  });
}

export interface ReportDateEntry {
  /** YYYY-MM-DD */
  date: string;
  /** 该日报是否为示例数据 */
  isSample: boolean;
}

/**
 * 列出可选的日报日期（降序，最新在前），供日期选择器使用。
 *
 * 只返回真实存在日报文件的日期 —— 选不到不存在的日期，
 * 避免用户看到「日报尚未就绪」这种误导文案（那天可能只是没采集）。
 */
export async function listSelectableReportDates(): Promise<ReportDateEntry[]> {
  const dates = await listReportDates();
  const entries = await Promise.all(
    dates.map(async (date) => {
      try {
        const value = await readJson(path.join(REPORT_DIR, `${date}.json`));
        return { date, isSample: isSampleReport(value) };
      } catch {
        // 读不出来的文件仍然列出，但不标示例；选中后会由 loadReport 给出明确 issues
        return { date, isSample: false };
      }
    }),
  );
  return entries.sort((a, b) => b.date.localeCompare(a.date));
}

/** 上一交易日（跳过周末，不含节假日）——供"上一份数据"提示使用 */
export function previousWeekday(date: string): string {
  let cursor = shiftDate(date, -1);
  while (new Date(`${cursor}T00:00:00Z`).getUTCDay() === 0 || new Date(`${cursor}T00:00:00Z`).getUTCDay() === 6) {
    cursor = shiftDate(cursor, -1);
  }
  return cursor;
}

/**
 * 读取全部日报的聚合所需字段（升序），供多日走势 / 板块连续性 / 全文搜索使用。
 *
 * 与 loadReport 的区别：
 *   - 不做必填字段校验。某一份日报缺字段不该让整条历史曲线消失，
 *     聚合层对每个字段都做了缺省处理。
 *   - 只挑聚合用得到的字段返回，不把整份 ReportData 传给客户端。
 *   - 读不出来的文件直接跳过（不抛错），并在 skipped 里记一笔。
 *
 * @param limit 最多取最近多少份；不传则全取
 */
export async function loadAllReports(
  limit?: number,
): Promise<{ reports: HistorySource[]; skipped: string[] }> {
  const dates = await listReportDates();
  const picked = typeof limit === 'number' && limit > 0 ? dates.slice(-limit) : dates;

  const reports: HistorySource[] = [];
  const skipped: string[] = [];

  for (const date of picked) {
    try {
      const value = await readJson(path.join(REPORT_DIR, `${date}.json`));
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        skipped.push(`${date}：不是 JSON 对象`);
        continue;
      }
      const record = value as Record<string, unknown>;
      // date 必须与文件名一致，否则这条数据会错位到别的日期上
      if (typeof record.date !== 'string' || record.date !== date) {
        skipped.push(`${date}：内部 date 字段与文件名不一致`);
        continue;
      }
      reports.push({
        date,
        mainTitle: typeof record.mainTitle === 'string' ? record.mainTitle : '',
        summary: (record.summary as ReportData['summary']) ?? undefined,
        ladder: Array.isArray(record.ladder) ? (record.ladder as ReportData['ladder']) : [],
        alerts: Array.isArray(record.alerts) ? (record.alerts as ReportData['alerts']) : [],
        maView: (record.maView as ReportData['maView']) ?? undefined,
        qianView: (record.qianView as ReportData['qianView']) ?? undefined,
        sectorDistribution: (record.sectorDistribution as ReportData['sectorDistribution']) ?? undefined,
      });
    } catch {
      skipped.push(`${date}：JSON 解析失败`);
    }
  }

  return { reports, skipped };
}
