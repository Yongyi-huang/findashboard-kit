'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DailyEvent, ReportData } from '@/lib/types';
import type { DateLabel } from '@/lib/date';
import type { ReportDateEntry, ScheduledEvent } from '@/lib/data/report-store';
import type { HistoryAggregate } from '@/lib/history';
import type { HealthItem } from '@/lib/health';
import { dashboardConfig } from '@/config/dashboard.config';
import { useExportReport, type ExportSize } from '@/hooks/use-export-report';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { TopBar, type DashboardView } from './top-bar';
import { TocSidebar } from './toc-sidebar';
import { EmptyState } from './empty-state';
import { TodayEventsPage } from './today-events-page';
import { ReportViewer } from './report/report-viewer';
import AIAvatars from './report/ai-avatars';
import { Toolbox } from './toolbox';
import { GlobalSearch } from './global-search';
import { DateKeyboardNav } from './date-keyboard-nav';

interface DashboardShellProps {
  dateLabel: DateLabel;
  /** 北京时间的今天，YYYY-MM-DD */
  today: string;
  /** 当前展示的是否就是今天 */
  isToday: boolean;
  /** 可选的日报日期（降序） */
  availableDates: ReportDateEntry[];
  report: ReportData | null;
  reportIssues: string[];
  /** data/reports/YYYY-MM-DD.json */
  reportFile: string;
  events: DailyEvent[];
  isWeekend: boolean;
  /** 跨日期聚合：多日走势 / 板块连续性 / 搜索索引 */
  history: HistoryAggregate;
  /** 当日字段完整性检查结果 */
  health: HealthItem[];
  /** 未来日程（data/schedule/*.json，带 date） */
  schedule: ScheduledEvent[];
}

const REPORT_SNIPPET = `{
  "date": "2026-11-09",
  "dateLabel": "11月9日",
  "weekday": "周一",
  "mainTitle": "缩量整理，情绪回落",
  "subtitle": "成交 1.76 万亿 · 涨停 51 家",
  "summary": {
    "turnover": 17600, "advance": 1891, "decline": 3564,
    "limitUp": 51, "limitDown": 15, "limitUpRate": 1.2
  },
  "ladder": [
    { "height": "5板", "label": "高度", "stock": "示例股份", "tier": 5, "sector": "机器人" }
  ],
  "catalysts": [{ "text": "央行公开市场净投放 2000 亿" }],
  "overseas": [{ "text": "纳指收涨 0.8%" }],
  "scores": {
    "emotion": { "value": "20", "color": "#0ECB81", "desc": "偏冷" },
    "signal": { "value": "谨慎", "color": "#F0B90B", "desc": "控制仓位" }
  },
  "metrics": [{ "label": "成交额", "value": "1.76 万亿", "note": "缩量 3706 亿" }],
  "movingAverages": [
    { "name": "沪指", "value": 3858, "deviation": "+0.9%", "devColor": "text-[#F6465D]", "status": "MA60 上方" }
  ],
  "factors": [{ "name": "量能", "impact": "high" }],
  "signal": { "verdict": "谨慎", "verdictClass": "v-caution", "description": "缩量反弹持续性存疑" },
  "fundNote": "主力净流出 120 亿。",
  "alerts": [
    { "name": "算力", "change": "-3.1%", "isPositive": false, "tag": "领跌", "desc": "高位补跌" }
  ],
  "followUp": ["关注次日量能能否回到 2 万亿"],
  "maView": { "title": "短线视角", "body": "<p>缩量反弹，先看承接。</p>" },
  "qianView": { "title": "产业链视角", "body": "<p>机器人方向仍在扩散。</p>" },
  "strategies": [{ "title": "短线策略", "type": "ma", "items": ["降低仓位至三成"] }],
  "directions": [{ "title": "关注方向", "type": "green", "items": ["机器人"] }],
  "charts": {
    "thermoHistory": { "dates": ["11-06", "11-09"], "temps": [30, 20] },
    "kline": { "dates": ["11-06", "11-09"], "data": [[3830, 3860, 3820, 3858], [3858, 3865, 3840, 3850]] },
    "volumePrice": { "dates": ["11-06", "11-09"], "prices": [3858, 3850], "volumes": [21000, 17600] },
    "intraday": { "times": ["09:30", "15:00"], "prices": [3858, 3850], "prevClose": 3858 },
    "sectors": { "names": ["机器人", "算力"], "changes": [2.1, -3.1] },
    "funds": { "dates": ["11-06", "11-09"], "values": [-40, -120] },
    "limits": { "dates": ["11-06", "11-09"], "up": [60, 51], "down": [8, 15], "temps": [30, 20] },
    "match": { "names": ["涨", "跌"], "values": [1891, 3564] }
  }
}`;

export function DashboardShell({
  dateLabel,
  today,
  isToday,
  availableDates,
  report,
  reportIssues,
  reportFile,
  events,
  isWeekend,
  history,
  health,
  schedule,
}: DashboardShellProps) {
  // 首屏固定落在「今日日报」：没有数据时它就是引导页，比空的事件列表更有用
  const [view, setView] = useState<DashboardView>('report');
  // 服务端拿不到视口宽度，首帧一律按展开渲染；真实宽度交给 effect 同步。
  // 不能在 useState 初始化函数里读 window，否则服务端输出 false、客户端首帧输出 true，
  // 触发 hydration mismatch（AGENTS.md「Hydration 防范」第 1 条）。
  const [tocCollapsed, setTocCollapsed] = useState(false);
  const [pendingJumpToMine, setPendingJumpToMine] = useState(false);
  const jumpTimersRef = useRef<Array<ReturnType<typeof setTimeout>> | null>(null);

  useEffect(() => {
    const syncFromViewport = () => {
      const shouldCollapse = window.innerWidth < 1280;
      setTocCollapsed((prev) => (prev !== shouldCollapse ? shouldCollapse : prev));
    };
    syncFromViewport();
    window.addEventListener('resize', syncFromViewport);
    return () => window.removeEventListener('resize', syncFromViewport);
  }, []);

  /**
   * 滚到自选区。
   * 从事件视图切回日报时，日报区块刚挂载，上方图表等布局要过一会儿才稳定，
   * 只滚一次会停在半路；随后一段时间内补查几次，不在视口里就再定位一次。
   */
  const jumpToMineElement = useCallback((el: HTMLElement) => {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (jumpTimersRef.current) jumpTimersRef.current.forEach(clearTimeout);
    jumpTimersRef.current = [400, 900, 1400, 1800, 2300].map((ms) =>
      setTimeout(() => {
        const rect = el.getBoundingClientRect();
        if (rect.top < 0 || rect.top > window.innerHeight) {
          el.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
      }, ms),
    );
  }, []);

  // 顶栏「我的」快捷入口：当前若在事件视图，先切回日报，等区块渲染出来再滚动
  useEffect(() => {
    if (!pendingJumpToMine || view !== 'report' || !report) return;
    const el = document.getElementById('sec-watchlist');
    if (!el) return;
    setPendingJumpToMine(false);
    jumpToMineElement(el);
  }, [pendingJumpToMine, view, report, jumpToMineElement]);

  // 卸载时清掉补查定时器
  useEffect(
    () => () => {
      jumpTimersRef.current?.forEach(clearTimeout);
    },
    [],
  );

  const handleJumpToMine = useCallback(() => {
    const el = document.getElementById('sec-watchlist');
    if (el) {
      jumpToMineElement(el);
      return;
    }
    if (report) {
      setView('report');
      setPendingJumpToMine(true);
    }
  }, [report, jumpToMineElement]);

  const { ref: exportRef, isExporting, exportReport } = useExportReport({
    filename: `${dashboardConfig.site.exportPrefix}_${dateLabel.iso}`,
  });

  const handleExport = useCallback(
    async (format: 'png' | 'jpg' | 'pdf', size: ExportSize = 'desktop') => {
      if (view === 'events' || !report) {
        toast.error('当前页面没有可导出的内容');
        return;
      }
      try {
        await exportReport(format, size);
        toast.success(format === 'pdf' ? 'PDF 已开始下载' : '图片已开始下载');
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '导出失败，请重试');
      }
    },
    [exportReport, view, report],
  );

  const isExportable = view === 'report' && report !== null;
  const showToc = view === 'report' && report !== null;
  // 示例数据必须显式警示：只标在顶栏不够，用户可能直接滚到正文看数字
  const isSample =
    report !== null &&
    availableDates.find((entry) => entry.date === report.date)?.isSample === true;

  return (
    <div className="min-h-screen bg-page">
      <DateKeyboardNav
        dates={availableDates}
        currentDate={dateLabel.iso}
        today={today}
      />

      <TopBar
        dateLabel={dateLabel}
        today={today}
        isToday={isToday}
        availableDates={availableDates}
        hasReport={report !== null}
        view={view}
        onViewChange={setView}
        onExport={handleExport}
        isExporting={isExporting}
        tocExpanded={showToc && !tocCollapsed}
        searchSlot={<GlobalSearch index={history.searchIndex} today={today} />}
        onJumpToMine={report ? handleJumpToMine : undefined}
      />

      <div className="mx-auto flex max-w-[1400px] gap-8 px-6 py-8">
        {showToc && <TocSidebar collapsed={tocCollapsed} onCollapsedChange={setTocCollapsed} />}

        <div className="min-w-0 flex-1">
          {view === 'events' ? (
            <TodayEventsPage
              dateLabel={dateLabel}
              events={events}
              today={today}
              schedule={schedule}
            />
          ) : view === 'report' && !report ? (
            <EmptyState
              title={
                isToday
                  ? isWeekend
                    ? '今日休市，没有日报'
                    : '今日日报尚未就绪'
                  : `${dateLabel.long} 没有日报`
              }
              description={
                isToday
                  ? isWeekend
                    ? '看板只呈现当天数据，周末与节假日没有日报属正常现象。下一个交易日放入当日 JSON 即可自动展示。'
                    : '这个看板不内置任何行情内容。把当天抓取到的数据按下方结构写入约定文件，刷新本页即可看到完整日报。'
                  : '这个日期没有可用的日报文件。可能是当天休市，也可能是数据尚未采集 —— 可以在顶部日期下拉里换一天看看。'
              }
              file={reportFile}
              issues={reportIssues}
              snippet={REPORT_SNIPPET}
              hint={
                <>
                  字段含义见 <code className="font-mono text-foreground">docs/data-contract.md</code>
                  ，情绪温度、连板梯队、图表都从这一份 JSON 派生，无需改代码。
                </>
              }
            />
          ) : (
            <div ref={isExportable ? exportRef : undefined} id="report-export-root" className="relative">
              <div
                data-export-header
                className="hidden pb-4 exporting:mb-6 exporting:block exporting:border-b exporting:border-[--border]"
              >
                <div className="flex items-baseline gap-3">
                  <span className="text-xl font-bold tracking-tight text-[--foreground]">
                    {dashboardConfig.site.name}
                  </span>
                  <span className="text-sm text-[--muted]">{dateLabel.iso}</span>
                </div>
              </div>

              {isSample && (
                <div
                  role="alert"
                  className="mb-6 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-[12px] leading-relaxed text-foreground"
                >
                  <span className="font-semibold">示例数据，非真实行情。</span>{' '}
                  这份日报里的股票名、涨跌与资金数字都是模板自带的占位内容，仅用于演示页面结构，
                  不能作为任何交易依据。
                </div>
              )}

              {report && (
                <ReportViewer
                  key={report.date}
                  data={report}
                  events={events}
                  history={history}
                  health={health}
                  reportFile={reportFile}
                />
              )}
            </div>
          )}
        </div>
      </div>

      {showToc && dashboardConfig.features.aiAdvisor && (
        <section
          id="sec-ai-avatars"
          data-export-hide
          className="border-t border-border/40 bg-[#F5F7FB] dark:bg-[#09090B]"
        >
          <div
            className={cn(
              'px-6 py-8 transition-[padding] duration-300',
              !tocCollapsed ? 'md:pl-[236px]' : 'md:pl-6',
            )}
          >
            <div className="mx-auto max-w-[1400px]">
              <AIAvatars />
            </div>
          </div>
        </section>
      )}

      {isExportable && <Toolbox onExport={handleExport} isExporting={isExporting} />}

      {/* 无日报时（空态页 / 事件页）不渲染 ReportViewer，需在此补页脚免责，满足清单第 4 节 */}
      {!report && (
        <footer className="border-t border-border/40 py-4 text-center text-[11px] text-text-muted">
          {dashboardConfig.site.name} · {dashboardConfig.site.disclaimer}
        </footer>
      )}
    </div>
  );
}
