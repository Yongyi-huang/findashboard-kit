'use client';

import type { DirectionBlock, ReportData, StrategyBlock } from '@/lib/types';
import { SectionCard, SectionTitle } from '@/components/ui/section-card';

/**
 * 策略与方向 —— 日报的落点。
 *
 * 此前 `signal` / `strategies` / `directions` 三个字段采集了却从未渲染，
 * 页面停在「今天发生了什么」，没有「接下来怎么做」。这一节补上。
 *
 * signal.verdictClass 是数据里带的语义（v-yes / v-caution / v-no），
 * 直接映射到红/黄/绿，不自己再判断一次 —— 判断逻辑在采集脚本里。
 */

const VERDICT_STYLE: Record<
  ReportData['signal']['verdictClass'],
  { badge: string; ring: string; text: string; dot: string }
> = {
  'v-yes': {
    badge: 'bg-up/10 text-up border-up/30',
    ring: 'border-up/25',
    text: 'text-up',
    dot: 'bg-up',
  },
  'v-caution': {
    badge: 'bg-warning/10 text-warning border-warning/30',
    ring: 'border-warning/25',
    text: 'text-warning',
    dot: 'bg-warning',
  },
  'v-no': {
    badge: 'bg-down/10 text-down border-down/30',
    ring: 'border-down/25',
    text: 'text-down',
    dot: 'bg-down',
  },
};

/** directions 的 type 决定语义：green=关注 / red=规避 / yellow=观察 */
const DIRECTION_STYLE: Record<
  DirectionBlock['type'],
  { chip: string; label: string; dot: string }
> = {
  green: { chip: 'bg-up/10 text-up border-up/25', label: '关注', dot: 'bg-up' },
  red: { chip: 'bg-down/10 text-down border-down/25', label: '规避', dot: 'bg-down' },
  yellow: { chip: 'bg-warning/10 text-warning border-warning/25', label: '观察', dot: 'bg-warning' },
};

/** strategies 的 type 决定是谁给的策略：ma=马老师（短线）/ qian=钱老师（产业链） */
const STRATEGY_LABEL: Record<StrategyBlock['type'], string> = {
  ma: '短线',
  qian: '产业链',
};

export function StrategySection({ data }: { data: ReportData }) {
  const { signal, strategies, directions } = data;
  const hasSignal = Boolean(signal?.verdict);
  const hasStrategies = Boolean(strategies?.length);
  const hasDirections = Boolean(directions?.length);

  if (!hasSignal && !hasStrategies && !hasDirections) return null;

  const verdict = VERDICT_STYLE[signal?.verdictClass] ?? VERDICT_STYLE['v-caution'];

  return (
    <div className="space-y-3">
      {/* 结论徽章 */}
      {hasSignal && (
        <SectionCard className={`border ${verdict.ring}`}>
          <div className="flex flex-wrap items-start gap-4">
            <div className="flex items-center gap-2.5">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] font-semibold ${verdict.badge}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${verdict.dot}`} aria-hidden />
                {signal.verdict}
              </span>
              <span className="text-[11px] text-text-caption">当日结论</span>
            </div>
            <p className="min-w-0 flex-1 text-[13px] leading-relaxed text-text-secondary">
              {signal.description}
            </p>
          </div>
        </SectionCard>
      )}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {/* 策略 */}
        {hasStrategies && (
          <SectionCard className="flex flex-col">
            <SectionTitle extra="采集自当日盘面">操作策略</SectionTitle>
            <div className="space-y-3">
              {strategies.map((block, i) => (
                <div key={`${block.title}-${i}`}>
                  <div className="mb-1.5 flex items-center gap-2">
                    <span className="text-[12px] font-semibold text-text-secondary">
                      {block.title}
                    </span>
                    <span className="rounded bg-border/50 px-1.5 py-0.5 text-[10.5px] text-text-caption">
                      {STRATEGY_LABEL[block.type] ?? block.type}
                    </span>
                  </div>
                  <ul className="space-y-1.5">
                    {block.items.map((item, j) => (
                      <li
                        key={j}
                        className="flex gap-2 text-[12.5px] leading-relaxed text-text-secondary"
                      >
                        <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-bold text-primary">
                          {j + 1}
                        </span>
                        <span className="min-w-0 flex-1">{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </SectionCard>
        )}

        {/* 方向 */}
        {hasDirections && (
          <SectionCard className="flex flex-col">
            <SectionTitle extra="板块层面">关注与规避</SectionTitle>
            <div className="space-y-3">
              {directions.map((block, i) => {
                const style = DIRECTION_STYLE[block.type] ?? DIRECTION_STYLE.yellow;
                return (
                  <div key={`${block.title}-${i}`}>
                    <div className="mb-1.5 flex items-center gap-2">
                      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden />
                      <span className="text-[12px] font-semibold text-text-secondary">
                        {block.title}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {block.items.map((item, j) => (
                        <span
                          key={j}
                          className={`rounded-md border px-2 py-1 text-[12px] font-medium ${style.chip}`}
                        >
                          {item}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </SectionCard>
        )}
      </div>

      {/* 影响因素：factors 带 impact 权重，是结论的依据 */}
      {data.factors?.length > 0 && (
        <SectionCard>
          <SectionTitle extra="按影响权重">判断依据</SectionTitle>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {data.factors.map((factor, i) => {
              const weight =
                factor.impact === 'high' ? '高' : factor.impact === 'med' ? '中' : '低';
              const weightClass =
                factor.impact === 'high'
                  ? 'bg-up/10 text-up'
                  : factor.impact === 'med'
                    ? 'bg-warning/10 text-warning'
                    : 'bg-border/50 text-text-caption';
              return (
                <div
                  key={i}
                  className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/40 px-3 py-2"
                >
                  <span
                    className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${weightClass}`}
                  >
                    {weight}
                  </span>
                  <span className="min-w-0 flex-1 text-[12.5px] leading-relaxed text-text-secondary">
                    {factor.name}
                  </span>
                </div>
              );
            })}
          </div>
        </SectionCard>
      )}
    </div>
  );
}
