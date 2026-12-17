'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { searchHistory, type SearchEntry } from '@/lib/history';

const KIND_LABEL: Record<SearchEntry['kind'], { text: string; className: string }> = {
  stock: { text: '个股', className: 'bg-primary/10 text-primary' },
  sector: { text: '板块', className: 'bg-warning/10 text-warning' },
  title: { text: '标题', className: 'bg-up/10 text-up' },
  view: { text: '观点', className: 'bg-border/50 text-text-caption' },
};

/**
 * 跨日期搜索 —— 找「这只票 / 这个板块在哪几天出现过」。
 *
 * 索引由服务端扫全部日报生成（alerts 的板块名、ladder 与 sectorDistribution 的个股名、
 * 主标题、两位分析师观点正文），客户端只做过滤。
 * 输入框 id 固定为 `dashboard-search-input`，键盘快捷键 `/` 靠它聚焦。
 */
export function GlobalSearch({
  index,
  today,
}: {
  index: SearchEntry[];
  /** YYYY-MM-DD，命中今天时直接回首页不带参数 */
  today: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const results = useMemo(() => searchHistory(index, query), [index, query]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
    else setQuery('');
  }, [open]);

  // `/` 聚焦搜索、Esc 关闭。输入框里正在打字时不拦截按键。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      if (event.key === '/' && !isTyping && !open) {
        event.preventDefault();
        setOpen(true);
        return;
      }
      if (event.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const go = (entry: SearchEntry) => {
    setOpen(false);
    router.push(entry.date === today ? '/' : `/?date=${entry.date}`);
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setCursor((c) => Math.min(c + 1, Math.max(results.length - 1, 0)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (event.key === 'Enter' && results[cursor]) {
      event.preventDefault();
      go(results[cursor]);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="搜索个股 / 板块 / 标题（按 / 聚焦）"
        aria-label="搜索"
        className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-transparent text-text-primary transition-colors hover:bg-accent/50"
      >
        <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 5.197 5.197Z"
          />
        </svg>
      </button>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[12vh] backdrop-blur-[2px]"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="跨日期搜索"
      >
        <div className="border-b border-border px-4 py-3">
          <input
            id="dashboard-search-input"
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="搜个股、板块、日报标题、分析师观点…"
            className="w-full bg-transparent text-[14px] text-text-primary outline-none placeholder:text-text-muted"
          />
        </div>

        <div className="max-h-[52vh] overflow-y-auto">
          {query.trim() === '' ? (
            <div className="px-4 py-8 text-center text-[12px] text-text-muted">
              输入关键词开始搜索
              <div className="mt-1 text-[11px] text-text-caption">
                索引覆盖 {index.length} 条记录 · ↑↓ 选择 · Enter 跳转 · Esc 关闭
              </div>
            </div>
          ) : results.length === 0 ? (
            <div className="px-4 py-8 text-center text-[12px] text-text-muted">
              没有匹配「{query}」的记录
            </div>
          ) : (
            results.map((entry, i) => {
              const kind = KIND_LABEL[entry.kind];
              return (
                <button
                  key={`${entry.date}-${entry.kind}-${entry.text}-${i}`}
                  type="button"
                  onClick={() => go(entry)}
                  onMouseEnter={() => setCursor(i)}
                  className={`flex w-full items-start gap-2.5 border-b border-border/40 px-4 py-2.5 text-left transition-colors ${
                    i === cursor ? 'bg-accent/60' : 'hover:bg-accent/30'
                  }`}
                >
                  <span
                    className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium ${kind.className}`}
                  >
                    {kind.text}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] text-text-primary">
                      {entry.text}
                    </span>
                    {entry.meta && (
                      <span className="block truncate text-[11px] text-text-muted">
                        {entry.meta}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 font-data text-[11px] text-text-caption">
                    {entry.date}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
