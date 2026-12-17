/**
 * 数据健康度检查 —— 把「哪些字段缺、哪些接口挂了」从静默变成可见。
 *
 * 现状问题：日报里 `fundNote` 写着「主力资金数据未采集（东财 push2 限流）」，
 * 但页面不显示 fundNote，用户看到的是一张完整的日报，不知道哪些数字是缺的。
 * 这里给出一份可核对的清单，缺什么就直说。
 *
 * 分两类：
 *   - field：日报 JSON 里声明了但为空的字段（图表空序列、缺可选区块）
 *   - api  ：前端实时请求的接口，失败时由 DataHealthPanel 运行时上报
 */

import type { ReportData } from './types';

export type HealthLevel = 'ok' | 'warn' | 'fail';

export interface HealthItem {
  /** 稳定 id，折叠区做 key 用 */
  id: string;
  /** 展示名 */
  label: string;
  level: HealthLevel;
  /** 具体说明，缺什么 / 为什么失败 */
  detail: string;
  /** 采集脚本或文档线索，告诉用户怎么补 */
  hint?: string;
}

/** charts 里哪些字段为空会直接导致图表区空白 */
const CHART_FIELDS: Array<{ key: keyof ReportData['charts']; label: string; script: string }> = [
  { key: 'intraday', label: '分时走势', script: 'scripts/fetch_market_data_akshare.py' },
  { key: 'thermoHistory', label: '情绪温度历史', script: 'scripts/backfill_history.py' },
  { key: 'funds', label: '主力资金多日序列', script: 'scripts/fetch_market_fund_flow.py' },
  { key: 'ladderHistory', label: '连板高度历史', script: 'scripts/backfill_history.py' },
  { key: 'intradaySectors', label: '盘中异动板块', script: 'scripts/fetch_intraday_sectors.py' },
  { key: 'sectorFunds', label: '行业主力资金', script: 'scripts/fetch_market_fund_flow.py' },
  { key: 'indexChanges', label: '七指数涨跌幅', script: 'scripts/generate_index_details.py' },
];

/** 可选但缺失会让目录少一节的区块 */
const OPTIONAL_BLOCKS: Array<{ key: keyof ReportData; label: string }> = [
  { key: 'institutional', label: '机构观点' },
  { key: 'riskWarnings', label: '避雷提醒' },
  { key: 'globalEvents', label: '全球市场热点' },
  { key: 'sectorDistribution', label: '涨停热点分布表' },
  { key: 'upcomingEvents', label: '后续事件日历' },
];

/**
 * 检查一份日报自身的字段完整性。
 *
 * 不检查必填字段 —— 那些缺失时 report-store 已经拒绝加载并列出 issues 了。
 * 这里只管「能加载但内容空」的情况。
 */
export function checkReportHealth(report: ReportData): HealthItem[] {
  const items: HealthItem[] = [];

  for (const field of CHART_FIELDS) {
    const value = report.charts?.[field.key];
    const empty = isChartEmpty(value);
    items.push({
      id: `chart-${String(field.key)}`,
      label: field.label,
      level: empty ? 'warn' : 'ok',
      detail: empty ? '数据为空，对应图表区不显示或显示占位' : '有数据',
      hint: empty ? `跑 ${field.script} 补采` : undefined,
    });
  }

  for (const block of OPTIONAL_BLOCKS) {
    const value = report[block.key];
    const missing = value === undefined || value === null;
    items.push({
      id: `block-${String(block.key)}`,
      label: block.label,
      level: missing ? 'warn' : 'ok',
      detail: missing ? '字段缺失，页面不渲染该区块' : '已提供',
      hint: missing ? '该区块为可选，采集脚本未产出此字段' : undefined,
    });
  }

  // v2 温度的增量因子：缺得越多置信度越低，会直接影响温度读数
  const summary = report.summary;
  const v2Fields: Array<{ key: string; label: string }> = [
    { key: 'brokenLimit', label: '炸板家数' },
    { key: 'medianChange', label: '中位数涨幅' },
    { key: 'promotion2to3', label: '2进3 晋级率' },
    { key: 'limitUpMa20', label: '涨停 20 日均值' },
    { key: 'turnoverMa20', label: '成交额 20 日均值' },
  ];
  const missingV2 = v2Fields.filter(({ key }) => {
    const v = (summary as unknown as Record<string, unknown> | undefined)?.[key];
    return typeof v !== 'number';
  });
  items.push({
    id: 'summary-v2',
    label: '情绪温度 v2 因子',
    level: missingV2.length === 0 ? 'ok' : missingV2.length >= 3 ? 'fail' : 'warn',
    detail:
      missingV2.length === 0
        ? '六因子齐备'
        : `缺 ${missingV2.length} 项：${missingV2.map((f) => f.label).join('、')}（温度置信度已相应下调）`,
    hint: missingV2.length > 0 ? '见 skills/market-sentiment-methodology/boundaries.md' : undefined,
  });

  // fundNote 是采集脚本留的失败说明，非空且含「未采集/失败/限流」即视为有数据源问题
  const note = report.fundNote ?? '';
  const noteLooksLikeFailure = /未采集|失败|限流|异常|无数据/.test(note);
  if (noteLooksLikeFailure) {
    items.push({
      id: 'fundNote',
      label: '采集脚本备注',
      level: 'warn',
      detail: note,
      hint: '采集脚本自己记下的失败原因，通常是外部接口限流',
    });
  }

  return items;
}

/** 图表字段是否为空：数组长度为 0，或对象的 dates/times 序列为空 */
function isChartEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  // 形如 { dates: [], temps: [] } 的序列型
  for (const key of ['dates', 'times', 'names', 'data', 'inflow', 'rows', 'sectors']) {
    if (Array.isArray(record[key])) return (record[key] as unknown[]).length === 0;
  }
  return false;
}

/** 汇总等级：只要有 fail 就是 fail，其次 warn */
export function worstLevel(items: HealthItem[]): HealthLevel {
  if (items.some((i) => i.level === 'fail')) return 'fail';
  if (items.some((i) => i.level === 'warn')) return 'warn';
  return 'ok';
}
