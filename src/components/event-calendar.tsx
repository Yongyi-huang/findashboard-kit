'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { DailyEvent } from '@/lib/types';
import type { ScheduledEvent } from '@/lib/data/report-store';
import { parseDate } from '@/lib/date';

/**
 * 月度事件日历。
 *
 * 两个数据源合并到同一个月历：
 *   - 当天事件（data/events/<date>.json，不带 date 字段）
 *   - 未来日程（data/schedule/<date>.json，带 date 字段）
 *
 * 格子上按「红=重要 / 黄=关注 / 灰=一般」打点，鼠标悬停格子看摘要，
 * 点击格子弹出一个小弹窗列出该日全部事项；点外部或按 Esc 关闭。
 */

const IMPORTANCE_META: Record<DailyEvent['importance'], { label: string; dot: string; text: string }> = {
  high: { label: '重要', dot: 'bg-[#F6465D]', text: 'text-[#F6465D]' },
  medium: { label: '关注', dot: 'bg-[#F0B90B]', text: 'text-[#F0B90B]' },
  low: { label: '一般', dot: 'bg-muted-foreground/50', text: 'text-muted-foreground' },
};

const WEEK_HEAD = ['日', '一', '二', '三', '四', '五', '六'];

/** 某一天的事件集合（含当天事件与未来日程） */
interface DayEvents {
  date: string;
  day: number;
  events: DailyEvent[];
}

interface EventCalendarProps {
  /** 当前展示日期（YYYY-MM-DD），用于高亮 */
  currentDate: string;
  /** 今天（YYYY-MM-DD） */
  today: string;
  /** 未来日程（带 date） */
  schedule: ScheduledEvent[];
  /** 当天事件（不带 date，只属于 currentDate 那一天） */
  todayEvents: DailyEvent[];
  /** 选中日期变化时回调（弹窗打开时触发，用于外部同步） */
  onSelectDate: (date: string) => void;
}

function formatLong(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const weekday = WEEK_HEAD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${y}年${m}月${d}日 · 周${weekday}`;
}

export function EventCalendar({
  currentDate,
  today,
  schedule,
  todayEvents,
  onSelectDate,
}: EventCalendarProps) {
  const initial = parseDate(currentDate);
  const [year, setYear] = useState(initial.getUTCFullYear());
  const [month, setMonth] = useState(initial.getUTCMonth()); // 0-indexed

  // 弹窗状态：popDate 非空表示展开
  const [popDate, setPopDate] = useState<string | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  // 所有事件的 date -> events 映射
  const byDate = useMemo(() => {
    const map = new Map<string, DailyEvent[]>();
    for (const e of schedule) {
      const list = map.get(e.date) ?? [];
      list.push(e);
      map.set(e.date, list);
    }
    // 当天事件挂到 currentDate
    if (todayEvents.length > 0) {
      const list = map.get(currentDate) ?? [];
      list.push(...todayEvents);
      map.set(currentDate, list);
    }
    return map;
  }, [schedule, todayEvents, currentDate]);

  const cells = useMemo(() => {
    const first = new Date(Date.UTC(year, month, 1));
    const startWeekday = first.getUTCDay(); // 0=周日
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

    const result: Array<DayEvents | null> = [];
    for (let i = 0; i < startWeekday; i += 1) result.push(null);

    for (let d = 1; d <= daysInMonth; d += 1) {
      const date = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      result.push({
        date,
        day: d,
        events: byDate.get(date) ?? [],
      });
    }
    return result;
  }, [year, month, byDate]);

  const closePop = () => {
    setPopDate(null);
  };

  // 点击外部 / 按 Esc 关闭
  useEffect(() => {
    if (!popDate) return;
    const onDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) closePop();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePop();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [popDate]);

  // 翻月时关闭弹窗
  useEffect(() => {
    closePop();
  }, [year, month]);

  const goPrev = () => {
    if (month === 0) {
      setMonth(11);
      setYear((y) => y - 1);
    } else {
      setMonth((m) => m - 1);
    }
  };
  const goNext = () => {
    if (month === 11) {
      setMonth(0);
      setYear((y) => y + 1);
    } else {
      setMonth((m) => m + 1);
    }
  };
  const goToday = () => {
    const t = parseDate(today);
    setYear(t.getUTCFullYear());
    setMonth(t.getUTCMonth());
    onSelectDate(today);
  };

  const popEvents = popDate ? (byDate.get(popDate) ?? []) : [];
  const sortedPop = [...popEvents].sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  const highCount = sortedPop.filter((e) => e.importance === 'high').length;

  const todayIso = today;

  return (
    <div className="relative rounded-xl border border-border bg-surface">
      {/* 头部：翻月 + 年月 */}
      <div className="flex items-center justify-between border-b border-border px-5 py-3">
        <div className="text-[15px] font-semibold text-foreground">
          {year}年{month + 1}月
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={goPrev}
            aria-label="上个月"
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            ‹
          </button>
          <button
            type="button"
            onClick={goToday}
            className="rounded-md px-2.5 py-1 text-[11.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            今天
          </button>
          <button
            type="button"
            onClick={goNext}
            aria-label="下个月"
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            ›
          </button>
        </div>
      </div>

      {/* 星期表头 */}
      <div className="grid grid-cols-7 border-b border-border px-3 pt-2 pb-1">
        {WEEK_HEAD.map((w) => (
          <div key={w} className="text-center text-[11px] text-muted-foreground">
            {w}
          </div>
        ))}
      </div>

      {/* 日期格 */}
      <div className="grid grid-cols-7 gap-1 px-3 py-2">
        {cells.map((cell, idx) => {
          if (!cell) return <div key={`empty-${idx}`} className="aspect-square" />;

          const isSelected = cell.date === currentDate;
          const isToday = cell.date === todayIso;
          const hasEvents = cell.events.length > 0;
          const hasHigh = cell.events.some((e) => e.importance === 'high');
          const hasMedium = cell.events.some((e) => e.importance === 'medium');

          const accent = hasHigh ? 'ring-[#F6465D]' : hasMedium ? 'ring-[#F0B90B]' : 'ring-border';

          return (
            <button
              key={cell.date}
              type="button"
              onClick={() => {
                setPopDate(cell.date);
                onSelectDate(cell.date);
              }}
              title={
                hasEvents
                  ? cell.events
                      .map((ev) => `${ev.time || '全天'} ${ev.title}`)
                      .join('\n')
                  : cell.date
              }
              className={[
                'relative flex aspect-square flex-col items-center justify-center rounded-lg text-[13px] transition-colors',
                isSelected
                  ? 'bg-primary text-primary-foreground'
                  : isToday
                    ? `bg-muted ring-1 ${accent}`
                    : 'text-foreground hover:bg-muted',
              ].join(' ')}
            >
              <span className={isSelected ? 'font-bold' : isToday ? 'font-semibold' : ''}>
                {cell.day}
              </span>

              {hasEvents && (
                <div className="mt-0.5 flex items-center gap-0.5">
                  {hasHigh && <span className={`h-1.5 w-1.5 rounded-full ${IMPORTANCE_META.high.dot}`} />}
                  {hasMedium && <span className={`h-1.5 w-1.5 rounded-full ${IMPORTANCE_META.medium.dot}`} />}
                  {!hasHigh && !hasMedium && <span className={`h-1.5 w-1.5 rounded-full ${IMPORTANCE_META.low.dot}`} />}
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* 图例 */}
      <div className="flex items-center gap-4 border-t border-border px-5 py-2.5 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-[#F6465D]" /> 重要
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-[#F0B90B]" /> 关注
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50" /> 一般
        </span>
        <span className="ml-auto text-muted-foreground/70">点击方格查看事项</span>
      </div>

      {/* 事项弹窗 */}
      {popDate && (
        <div
          ref={popRef}
          className="absolute left-1/2 top-1/2 z-30 w-[min(340px,92%)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-popover p-4 shadow-lg"
          role="dialog"
          aria-label={`${formatLong(popDate)} 的事项`}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-[14px] font-semibold text-foreground">{formatLong(popDate)}</div>
              <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                {sortedPop.length > 0
                  ? `共 ${sortedPop.length} 条${highCount > 0 ? `，重要 ${highCount} 条` : ''}`
                  : '暂无事项安排'}
              </div>
            </div>
            <button
              type="button"
              onClick={closePop}
              aria-label="关闭"
              className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              ✕
            </button>
          </div>

          {sortedPop.length === 0 ? (
            <p className="mt-3 text-[12.5px] text-muted-foreground">
              这一天没有配置事件。未来日程放到 data/schedule/ 下对应日期即可。
            </p>
          ) : (
            <div className="mt-3 max-h-64 space-y-2 overflow-y-auto pr-1">
              {sortedPop.map((event, index) => {
                const meta = IMPORTANCE_META[event.importance] ?? IMPORTANCE_META.low;
                return (
                  <div
                    key={`${event.time}-${event.title}-${index}`}
                    className="rounded-lg border border-border/70 bg-surface px-3 py-2.5"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[12px] font-semibold text-foreground">
                        {event.time || '全天'}
                      </span>
                      <span className={`flex items-center gap-1 text-[10.5px] ${meta.text}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                        {meta.label}
                      </span>
                    </div>
                    <div className="mt-1 text-[12.5px] font-medium leading-snug text-foreground">
                      {event.title}
                    </div>
                    {event.description && (
                      <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
                        {event.description}
                      </p>
                    )}
                    {event.source && (
                      <div className="mt-1.5 text-[10.5px] text-muted-foreground/80">来源 · {event.source}</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
