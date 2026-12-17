'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, SectionTitle } from '@/components/ui/section-card';

/**
 * 复盘笔记 —— 每份日报一份，按日期存 localStorage。
 *
 * 为什么按日期存：复盘的价值在「当时的判断后来对不对」。
 * 把笔记跟日报绑在一起，回看历史日报时能直接看到自己那天怎么想的。
 *
 * 首帧返回空字符串（hydration 约束），真实内容由 effect 读取。
 * 纯本地存储，不上传，换浏览器就没了 —— 这是刻意选择，不做云同步。
 */

const KEY_PREFIX = 'dashboard.review-note.';
const MAX_LENGTH = 5000;
/** 全部笔记面板一次最多显示多少条，避免一次性铺很多 DOM */
const MAX_VISIBLE = 30;

interface NoteEntry {
  date: string;
  text: string;
}

/** 读取所有日期的复盘笔记（按日期倒序）；localStorage 不可用时返回空数组 */
function readAllNotes(): NoteEntry[] {
  try {
    const out: NoteEntry[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(KEY_PREFIX)) continue;
      const text = window.localStorage.getItem(key) ?? '';
      if (!text.trim()) continue;
      out.push({ date: key.slice(KEY_PREFIX.length), text });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date));
  } catch {
    return [];
  }
}

/** 有搜索词时截取关键词前后的上下文；无搜索词或未命中时取开头 80 字 */
function noteSnippet(text: string, keyword: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const tail = (s: string) => `${s}${flat.length > s.length ? '…' : ''}`;
  if (!keyword) return tail(flat.slice(0, 80));
  const idx = flat.toLowerCase().indexOf(keyword.toLowerCase());
  if (idx < 0) return tail(flat.slice(0, 80));
  const start = Math.max(0, idx - 24);
  const end = Math.min(flat.length, idx + keyword.length + 48);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

export function ReviewNotes({ date }: { date: string }) {
  const [value, setValue] = useState('');
  const [hydrated, setHydrated] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState('');
  const [allNotes, setAllNotes] = useState<NoteEntry[]>([]);

  const storageKey = `${KEY_PREFIX}${date}`;

  // 切换日期时重新读 —— date 变化会重跑 effect
  useEffect(() => {
    let initial = '';
    try {
      initial = window.localStorage.getItem(storageKey) ?? '';
    } catch {
      // 隐私模式下 localStorage 不可用：降级为不持久化，仍可输入
    }
    setValue(initial);
    setSavedAt(null);
    setHydrated(true);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [storageKey]);

  // 全部笔记面板：展开时、当前笔记保存后、或切换日期后，重新读取所有日期的笔记
  useEffect(() => {
    if (!showAll) return;
    const sync = () => setAllNotes(readAllNotes());
    sync();
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [showAll, savedAt, storageKey]);

  const persist = (next: string) => {
    try {
      if (next.trim()) {
        window.localStorage.setItem(storageKey, next);
      } else {
        window.localStorage.removeItem(storageKey);
      }
      setSavedAt(new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }));
    } catch {
      toast.error('保存失败：浏览器本地存储不可用');
    }
  };

  const handleChange = (next: string) => {
    setValue(next);
    // 输入停顿 600ms 才写盘，避免每敲一个字都序列化一次
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => persist(next), 600);
  };

  const handleExport = () => {
    if (!value.trim()) {
      toast.info('还没有笔记可以导出');
      return;
    }
    const blob = new Blob([`# ${date} 复盘笔记\n\n${value}\n`], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `复盘笔记_${date}.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const keyword = query.trim();
  const matchedNotes = keyword
    ? allNotes.filter(
        (n) => n.text.toLowerCase().includes(keyword.toLowerCase()) || n.date.includes(keyword),
      )
    : allNotes;
  const visibleNotes = matchedNotes.slice(0, MAX_VISIBLE);

  /** 展开「全部笔记」前先把所有日期的数据读进来，避免打开后闪一下空态 */
  const toggleAll = () => {
    if (!showAll) setAllNotes(readAllNotes());
    setShowAll((v) => !v);
  };

  return (
    // 外层 div 挂 data-export-hide：SectionCard 不转发任意属性，
    // 直接写在 SectionCard 上不会生效，导出图片里会带上笔记内容。
    <div data-export-hide>
      <SectionCard>
        <SectionTitle
          extra={
            <div className="flex items-center gap-2">
              {savedAt && <span className="text-[10.5px] text-text-muted">已保存 {savedAt}</span>}
              <button
                type="button"
                onClick={toggleAll}
                className="rounded px-1.5 py-0.5 text-[10.5px] text-text-caption transition-colors hover:text-primary"
              >
                {showAll ? '收起全部笔记' : '全部笔记 / 搜索'}
              </button>
              <button
                type="button"
                onClick={handleExport}
                className="rounded px-1.5 py-0.5 text-[10.5px] text-text-caption transition-colors hover:text-primary"
              >
                导出 .md
              </button>
            </div>
          }
        >
          我的复盘笔记 · {date}
        </SectionTitle>

        {hydrated ? (
          <textarea
            value={value}
            onChange={(e) => handleChange(e.target.value.slice(0, MAX_LENGTH))}
            rows={5}
            placeholder="写下今天的判断和理由。例：贵金属连续 3 日上榜，但炸板率 18.8% 说明承接扎实，明天看能否放量突破。"
            className="w-full resize-y rounded-lg border border-border bg-muted/40 p-3 text-[12.5px] leading-relaxed text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-primary"
          />
        ) : (
          // 服务端与客户端首帧一致的占位，避免 hydration mismatch
          <div className="h-[118px] rounded-lg border border-border bg-muted/40" />
        )}

        <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-text-caption">
          <span>仅保存在本机浏览器，不上传。清除浏览器数据会一并删除。</span>
          <span className="font-data">
            {value.length}/{MAX_LENGTH}
          </span>
        </div>

        {showAll && (
          <div className="mt-3 rounded-lg border border-border bg-muted/30 p-2.5">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索所有日期的复盘笔记"
                aria-label="搜索所有日期的复盘笔记"
                className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-card px-2.5 text-[12px] text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-primary"
              />
              <span className="shrink-0 font-data text-[10.5px] text-text-caption">
                {matchedNotes.length}/{allNotes.length}
              </span>
            </div>
            <div className="mt-2 space-y-1.5">
              {allNotes.length === 0 ? (
                <div className="py-2 text-center text-[11.5px] text-text-muted">
                  还没有任何日期的复盘笔记
                </div>
              ) : visibleNotes.length === 0 ? (
                <div className="py-2 text-center text-[11.5px] text-text-muted">
                  没有包含「{keyword}」的笔记
                </div>
              ) : (
                visibleNotes.map((note) => (
                  <div
                    key={note.date}
                    className="rounded-md border border-border/60 bg-card px-2.5 py-2"
                  >
                    <div className="flex items-center justify-between text-[10.5px] text-text-caption">
                      <span className="font-medium text-text-secondary">{note.date}</span>
                      {note.date === date && <span>当前日期</span>}
                    </div>
                    <div className="mt-0.5 break-words text-[11.5px] leading-relaxed text-text-secondary">
                      {noteSnippet(note.text, keyword)}
                    </div>
                  </div>
                ))
              )}
            </div>
            {matchedNotes.length > MAX_VISIBLE && (
              <div className="mt-1.5 text-[10.5px] text-text-caption">
                仅显示前 {MAX_VISIBLE} 条，输入关键词可缩小范围
              </div>
            )}
          </div>
        )}
      </SectionCard>
    </div>
  );
}
