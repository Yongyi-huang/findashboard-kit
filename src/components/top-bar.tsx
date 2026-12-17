'use client';

import { useRouter } from 'next/navigation';
import { cn } from '@/lib/utils';
import { dashboardConfig } from '@/config/dashboard.config';
import type { DateLabel } from '@/lib/date';
import type { ReportDateEntry } from '@/lib/data/report-store';
import type { ExportFormat, ExportSize } from '@/hooks/use-export-report';
import { ChevronLeft, ChevronRight, ExternalLink, Star } from 'lucide-react';
import { ThemeToggle } from './theme-toggle';
import { Toolbox } from './toolbox';
import { SettingsDialog } from './settings-dialog';

export type DashboardView = 'report' | 'events';

interface TopBarProps {
  dateLabel: DateLabel;
  /** 北京时间的今天，YYYY-MM-DD */
  today: string;
  /** 当前展示的是否就是今天 */
  isToday: boolean;
  /** 可选的日报日期（降序），来自 data/reports/ 实际存在的文件 */
  availableDates: ReportDateEntry[];
  /** 当前日期的日报是否已就绪 */
  hasReport: boolean;
  view: DashboardView;
  onViewChange: (view: DashboardView) => void;
  onExport?: (format: ExportFormat, size: ExportSize) => void;
  isExporting?: boolean;
  /**
   * 左侧固定目录面板是否处于展开态。
   * 目录是 `fixed` 全高面板且层级高于顶栏，展开时顶栏内容必须整体右移让位，
   * 否则视图切换器会被目录盖住。窄屏（< md）目录不渲染，此值不生效。
   */
  tocExpanded?: boolean;
  /** 搜索入口（按 / 聚焦），由 dashboard-shell 注入 */
  searchSlot?: React.ReactNode;
  /** 清单 2.4(1) 入口优化：顶栏「我的自选与复盘笔记」快捷入口，由 dashboard-shell 注入 */
  onJumpToMine?: () => void;
}

const VIEW_LABELS: Record<DashboardView, { today: string; history: string }> = {
  report: { today: '今日日报', history: '当日日报' },
  events: { today: '今日事件', history: '当日事件' },
};

/**
 * 顶部栏 —— 日期标识 + 日期切换 + 视图切换。
 *
 * 日期切换只列出「已有日报文件的日期」（由服务端扫描 data/reports/ 得到），
 * 因此不需要判断交易日历，也不会出现选了空日期的情况。
 * 切换走 URL 查询参数 `?date=`，刷新与分享都能保留所选日期。
 */
export function TopBar({
  dateLabel,
  today,
  isToday,
  availableDates,
  hasReport,
  view,
  onViewChange,
  onExport,
  isExporting = false,
  tocExpanded = false,
  searchSlot,
  onJumpToMine,
}: TopBarProps) {
  const router = useRouter();

  const items = (Object.keys(VIEW_LABELS) as DashboardView[]).filter((key) => {
    if (key === 'events') return dashboardConfig.features.eventsCalendar;
    return true;
  });

  // availableDates 已按降序排列：index 0 是最新，index 越大越早
  const currentIndex = availableDates.findIndex((entry) => entry.date === dateLabel.iso);
  const newer = currentIndex > 0 ? availableDates[currentIndex - 1] : null;
  const older =
    currentIndex >= 0 && currentIndex < availableDates.length - 1
      ? availableDates[currentIndex + 1]
      : null;

  const goTo = (date: string) => {
    router.push(date === today ? '/' : `/?date=${date}`);
  };

  return (
    <div
      className={cn(
        'sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur-md transition-[padding] duration-300 ease-out',
        tocExpanded && 'md:pl-[180px]',
      )}
    >
      <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-3 px-6 py-3">
        {/* 左：视图切换（仅页面视图，不含外链） */}
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex items-center overflow-hidden rounded-full border border-border bg-card">
            {items.map((key, index) => {
              const active = view === key;
              return (
                <button
                  key={key}
                  onClick={() => onViewChange(key)}
                  title={key === 'report' && !hasReport ? '该日期的数据尚未配置' : undefined}
                  className={`px-3 py-1.5 text-[11px] transition-colors ${index > 0 ? 'border-l border-border' : ''} ${
                    active
                      ? 'bg-primary font-medium text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {isToday ? VIEW_LABELS[key].today : VIEW_LABELS[key].history}
                </button>
              );
            })}
          </div>
        </div>

        {/* 中：日期（可切换，仅列出已有日报的日期） */}
        <div className="flex flex-col items-center leading-tight">
          <div className="flex items-center gap-1 text-[13px] font-semibold tracking-wide text-foreground">
            <button
              type="button"
              onClick={() => older && goTo(older.date)}
              disabled={!older}
              title={older ? `上一份：${older.date}` : '没有更早的日报'}
              aria-label="上一份日报"
              className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-25 disabled:hover:text-muted-foreground"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>

            <label className="flex items-center gap-1.5">
              <span
                className={`h-1.5 w-1.5 rounded-full ${hasReport ? 'bg-success' : 'bg-muted-foreground/40'}`}
                aria-hidden
              />
              <select
                value={dateLabel.iso}
                onChange={(event) => goTo(event.target.value)}
                aria-label="选择日报日期"
                className="cursor-pointer appearance-none bg-transparent pr-1 font-semibold tracking-wide text-foreground outline-none transition-colors hover:text-primary focus-visible:underline"
              >
                {availableDates.map((entry) => (
                  <option key={entry.date} value={entry.date} className="bg-card text-foreground">
                    {entry.date}
                    {entry.date === today ? '（今日）' : ''}
                    {entry.isSample ? ' · 示例数据' : ''}
                  </option>
                ))}
                {currentIndex === -1 && (
                  <option value={dateLabel.iso} className="bg-card text-foreground">
                    {dateLabel.iso}
                  </option>
                )}
              </select>
            </label>

            <button
              type="button"
              onClick={() => newer && goTo(newer.date)}
              disabled={!newer}
              title={newer ? `下一份：${newer.date}` : '已经是最新一份'}
              aria-label="下一份日报"
              className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-25 disabled:hover:text-muted-foreground"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="text-[11px] text-muted-foreground">
            {dateLabel.weekday} ·{' '}
            {!hasReport
              ? '该日期无日报'
              : isToday
                ? '今日数据已就绪'
                : currentIndex !== -1 && availableDates[currentIndex].isSample
                  ? '历史日报 · 示例数据，非真实行情'
                  : '历史日报'}
          </div>
        </div>

        {/* 右：外部链接 + 主题 + 导出 */}
        <div className="flex items-center gap-2">
          <div className="hidden items-center gap-3 lg:flex">
            {dashboardConfig.nav.externalLinks.map((link) => (
              <a
                key={link.href}
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                title="外部链接，新窗口打开"
                className="group inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-primary"
              >
                {link.label}
                <ExternalLink className="h-2.5 w-2.5 opacity-60 transition-opacity group-hover:opacity-100" />
              </a>
            ))}
            <span className="h-3 w-px bg-border" aria-hidden />
          </div>
          {searchSlot}
          {onJumpToMine && (
            <button
              type="button"
              data-export-hide
              onClick={onJumpToMine}
              title="我的自选与复盘笔记"
              aria-label="我的自选与复盘笔记"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-transparent text-text-primary transition-colors hover:bg-accent/50"
            >
              <Star className="h-4 w-4" />
            </button>
          )}
          <ThemeToggle />
          <SettingsDialog />
          {onExport && <Toolbox onExport={onExport} isExporting={isExporting} />}
        </div>
      </div>
    </div>
  );
}
