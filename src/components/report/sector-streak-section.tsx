'use client';

import { useMemo, useState } from 'react';
import type { SectorStreak } from '@/lib/history';
import { useWatchlist } from '@/hooks/use-watchlist';
import { SectionCard, SectionTitle } from '@/components/ui/section-card';

/**
 * 板块连续性追踪 —— 纯前端聚合，零新数据。
 *
 * 单日日报只看得到「今天贵金属领涨」，看不出「贵金属已经连续 3 天在榜」。
 * 主线和一日游的区别就在这里，所以按连续天数排序而不是按当日涨幅。
 *
 * 口径：只统计 `alerts`（当日异动板块），不看 charts.sectors 全量排行 ——
 * 后者每天都有一百多个板块，「连续上榜」没有信息量。
 */
export function SectorStreakSection({
  streaks,
  currentDate,
}: {
  streaks: SectorStreak[];
  currentDate: string;
}) {
  const [onlyOngoing, setOnlyOngoing] = useState(false);
  const { hasSector, toggleSector } = useWatchlist();

  const { shown, ongoingCount } = useMemo(() => {
    const ongoing = streaks.filter((s) => s.currentStreak >= 2);
    return {
      shown: onlyOngoing ? ongoing : streaks,
      ongoingCount: ongoing.length,
    };
  }, [streaks, onlyOngoing]);

  if (streaks.length === 0) return null;

  return (
    <SectionCard>
      <SectionTitle
        extra={
          <button
            type="button"
            onClick={() => setOnlyOngoing((v) => !v)}
            className="rounded px-1.5 py-0.5 text-[10.5px] text-text-caption transition-colors hover:text-text-secondary"
          >
            {onlyOngoing ? `显示全部 ${streaks.length} 个` : `只看当前主线（${ongoingCount}）`}
          </button>
        }
      >
        板块连续性 · 主线追踪
      </SectionTitle>

      {shown.length === 0 ? (
        <div className="py-6 text-center text-[12px] text-text-muted">
          没有连续 2 日以上在榜的板块
          <div className="mt-1 text-[11px] text-text-caption">
            说明当前是轮动行情，没有形成持续主线
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          {shown.slice(0, 12).map((sector) => (
            <div
              key={sector.name}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border/60 bg-muted/40 px-3 py-2"
            >
              {/* 板块名 + 方向 */}
              <div className="flex min-w-[120px] items-center gap-2">
                <button
                  type="button"
                  onClick={() => toggleSector(sector.name)}
                  title={hasSector(sector.name) ? '取消关注' : '关注该板块'}
                  aria-label={
                    hasSector(sector.name)
                      ? `取消关注 ${sector.name}`
                      : `关注 ${sector.name}`
                  }
                  className={`shrink-0 text-[11px] leading-none transition-colors ${
                    hasSector(sector.name)
                      ? 'text-warning'
                      : 'text-text-weak hover:text-warning'
                  }`}
                >
                  {hasSector(sector.name) ? '★' : '☆'}
                </button>
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    sector.isPositive ? 'bg-up' : 'bg-down'
                  }`}
                  aria-hidden
                />
                <span className="truncate text-[12.5px] font-medium text-text-primary">
                  {sector.name}
                </span>
              </div>

              {/* 连续天数条：一天一格。已断档的板块不填色 */}
              <div className="flex items-center gap-1" title={`出现日期：${sector.dates.join('、')}`}>
                {Array.from({ length: Math.min(sector.longestStreak, 10) }).map((_, i) => {
                  const filled = i < sector.currentStreak;
                  return (
                    <span
                      key={i}
                      className={`h-2 w-2 rounded-sm ${
                        filled
                          ? sector.isPositive
                            ? 'bg-up'
                            : 'bg-down'
                          : 'bg-border/60'
                      }`}
                    />
                  );
                })}
                <span className="ml-1 font-data text-[11px] font-semibold text-text-secondary">
                  {sector.currentStreak > 0 ? `连续 ${sector.currentStreak} 日` : '已断档'}
                </span>
              </div>

              {/* 统计 */}
              <div className="ml-auto flex items-center gap-2 text-[11px] text-text-caption">
                <span>累计 {sector.totalDays} 日</span>
                {sector.longestStreak > sector.currentStreak && (
                  <span className="text-text-muted">最长 {sector.longestStreak} 日</span>
                )}
                {sector.latestChange && (
                  <span
                    className={`font-data font-medium ${
                      sector.isPositive ? 'text-up' : 'text-down'
                    }`}
                  >
                    {sector.latestChange}
                  </span>
                )}
                {sector.latestTag && (
                  <span className="rounded bg-border/50 px-1.5 py-0.5 text-[10.5px]">
                    {sector.latestTag}
                  </span>
                )}
                {sector.avgStar !== null && (
                  <span className="text-warning" title="历史平均星级">
                    {'★'.repeat(Math.round(sector.avgStar))}
                  </span>
                )}
              </div>

              {/* 最新一次上榜不是当前日期时，标明已经断档 */}
              {sector.lastDate !== currentDate && (
                <div className="w-full text-[10.5px] text-text-muted">
                  最后上榜 {sector.lastDate}，当前日期已不在榜
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <p className="mt-2.5 text-[11px] leading-relaxed text-text-caption">
        连续天数按日报文件序列计算：板块出现的日期在全部日报里相邻才算连续，
        最新一日不在榜即标为「已断档」。连续上榜只说明资金反复在做同一方向，
        不构成加仓依据 —— 高位连续上榜往往伴随获利盘累积。
      </p>
    </SectionCard>
  );
}
