'use client';

import type { MetricBlock } from '@/lib/types';
import { SectionCard, SectionTitle } from '@/components/ui/section-card';

/**
 * 核心指标卡 —— 渲染 `report.metrics` 的完整指标。
 *
 * 此前页面只在温度计下方硬编码了 5 个数（涨停/跌停/上涨/下跌/成交额），
 * 而 metrics 里采集了 6~8 项（含炸板率、中位数涨幅、最高连板），
 * 最能说明「今天赚钱效应如何」的两项恰好没显示。
 *
 * metrics 的可选字段：
 *   - note      副标题（"缩量 166 亿"、"样本 5577 只"）
 *   - bar       进度条（涨跌占比、炸板率）
 *   - valueColor 采集脚本给的语义色（红涨绿跌），不给就用默认文字色
 */
export function MetricsCard({ metrics }: { metrics: MetricBlock[] }) {
  if (!metrics || metrics.length === 0) return null;

  return (
    <SectionCard>
      <SectionTitle extra={`${metrics.length} 项`}>核心指标</SectionTitle>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {metrics.map((metric, i) => (
          <div
            key={`${metric.label}-${i}`}
            className="flex flex-col justify-between rounded-lg border border-border/60 bg-muted/40 px-3 py-2.5"
          >
            <div className="text-[11px] text-text-caption">{metric.label}</div>
            <div
              className="mt-1 font-data text-[18px] font-bold leading-tight"
              style={metric.valueColor ? { color: metric.valueColor } : undefined}
            >
              <span className={metric.valueColor ? '' : 'text-text-primary'}>{metric.value}</span>
            </div>
            {metric.bar ? (
              <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-border/60">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${Math.max(0, Math.min(100, metric.bar.percent))}%`,
                    backgroundColor: metric.bar.color,
                  }}
                />
              </div>
            ) : null}
            {metric.note ? (
              <div className="mt-1.5 text-[10.5px] leading-snug text-text-muted">{metric.note}</div>
            ) : null}
          </div>
        ))}
      </div>
    </SectionCard>
  );
}
