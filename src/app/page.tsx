import { DashboardShell } from '@/components/dashboard-shell';
import { formatDateCn, isWeekend, todayInShanghai } from '@/lib/date';
import {
  listSelectableReportDates,
  loadAllReports,
  loadEvents,
  loadReport,
  loadSchedule,
} from '@/lib/data/report-store';
import { aggregateHistory } from '@/lib/history';
import { checkReportHealth } from '@/lib/health';

/**
 * 首页 —— 默认呈现「今天」，支持通过 `?date=YYYY-MM-DD` 回看已生成的日报。
 *
 * 服务端在每次请求时读取 data/reports/<date>.json，
 * 因此投资者把文件放进去、刷新页面即可，无需重新构建。
 * 也正因为如此必须关闭静态化，否则构建时的那一天会被固化。
 *
 * 关于日期选择：AGENTS.md 原本约定「页面只呈现今天」，此处按明确需求放开，
 * 但严格限制在「已存在日报文件的日期」之内 —— 选不到不存在的日期，
 * 也就不会看到「日报尚未就绪」这种把「没采集」说成「没开盘」的误导文案。
 */
export const dynamic = 'force-dynamic';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

interface HomeProps {
  searchParams: Promise<{ date?: string }>;
}

export default async function Home({ searchParams }: HomeProps) {
  const today = todayInShanghai();
  const params = await searchParams;

  // 非法日期一律回落到今天，不报错 —— 分享链接被截断不该导致白屏
  const requested = params.date && DATE_PATTERN.test(params.date) ? params.date : today;
  const isToday = requested === today;

  const [reportOutcome, eventOutcome, availableDates, allReports, schedule] = await Promise.all([
    loadReport(requested),
    loadEvents(requested),
    listSelectableReportDates(),
    // 跨日期聚合只用于多日走势 / 板块连续性 / 搜索索引，不影响单日日报渲染。
    // 取 60 份：既够 calculatePercentile 的 20 样本门槛，也留足搜索覆盖范围。
    loadAllReports(60),
    loadSchedule(),
  ]);

  const history = aggregateHistory(allReports.reports);
  const health = reportOutcome.data ? checkReportHealth(reportOutcome.data) : [];

  return (
    <DashboardShell
      dateLabel={formatDateCn(requested)}
      today={today}
      isToday={isToday}
      availableDates={availableDates}
      report={reportOutcome.data}
      reportIssues={reportOutcome.issues}
      reportFile={reportOutcome.file}
      events={eventOutcome.data ?? []}
      isWeekend={isWeekend(requested)}
      history={history}
      health={health}
      schedule={schedule.events}
    />
  );
}
