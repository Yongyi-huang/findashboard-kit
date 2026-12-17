'use client';

import { useState } from 'react';
import type { DailyEvent } from '@/lib/types';
import type { DateLabel } from '@/lib/date';
import type { ScheduledEvent } from '@/lib/data/report-store';
import { EventCalendar } from './event-calendar';

interface TodayEventsPageProps {
  dateLabel: DateLabel;
  events: DailyEvent[];
  /** 今天（YYYY-MM-DD） */
  today: string;
  /** 未来日程（带 date） */
  schedule: ScheduledEvent[];
}

/**
 * 当日事件视图 —— 月度事件日历。
 *
 * 点击方格弹出小弹窗显示该日各类事项；悬停格子可看摘要。
 */
export function TodayEventsPage({
  dateLabel,
  events,
  today,
  schedule,
}: TodayEventsPageProps) {
  const [selectedDate, setSelectedDate] = useState(dateLabel.iso);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground">事件日历</h1>
          <p className="mt-1 text-[12px] text-muted-foreground">
            点击方格查看当天各类事项 · 红=重要 / 黄=关注 / 灰=一般 · 未来日程来自 data/schedule/
          </p>
        </div>
      </div>

      <EventCalendar
        currentDate={selectedDate}
        today={today}
        schedule={schedule}
        todayEvents={events}
        onSelectDate={setSelectedDate}
      />
    </div>
  );
}
