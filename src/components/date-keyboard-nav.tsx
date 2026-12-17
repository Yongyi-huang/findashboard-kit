'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

interface DateEntry {
  date: string;
  isSample: boolean;
}

/**
 * 键盘快捷键 —— ←/→ 在已有日报之间切换。
 *
 * 只在焦点不在输入框时生效，否则在复盘笔记里按方向键会被劫持成翻页。
 * 日期列表由服务端传入（已降序），因此不需要判断交易日历，
 * 也按不出不存在的日期。
 */
export function DateKeyboardNav({
  dates,
  currentDate,
  today,
}: {
  dates: DateEntry[];
  currentDate: string;
  today: string;
}) {
  const router = useRouter();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;

      const target = event.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;
      if (isTyping) return;

      // dates 降序：index 0 最新，index 越大越早
      const index = dates.findIndex((entry) => entry.date === currentDate);
      if (index === -1) return;

      // ← 更早（index+1），→ 更新（index-1）
      const nextIndex = event.key === 'ArrowLeft' ? index + 1 : index - 1;
      const next = dates[nextIndex];
      if (!next) return;

      event.preventDefault();
      router.push(next.date === today ? '/' : `/?date=${next.date}`);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dates, currentDate, today, router]);

  return null;
}
