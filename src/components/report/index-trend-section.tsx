'use client';

import type { ReportData } from '@/lib/types';
import { SectionCard, SectionTitle } from '@/components/ui/section-card';
import { IntradayChart, KlineVolumeChart, MatchChart } from './charts';

/**
 * 指数走势区 —— K 线 + 分时 + 指数涨跌幅。
 *
 * 三个图表组件此前都写好了但零引用，而 `charts.kline`（20 日）、
 * `charts.match`（三大指数涨跌幅）都有真实数据，只有 `charts.intraday` 是空序列
 * （要跑 scripts/fetch_market_data_akshare.py 才有）。
 *
 * MA60：KlineVolumeChart 的 ma60 参数原本默认写死 3623，
 * 这里从 movingAverages 的上证指数 deviation 反推，避免画一条假的压力位。
 */
export function IndexTrendSection({ data }: { data: ReportData }) {
  const { charts, movingAverages } = data;
  const hasKline = (charts?.kline?.data?.length ?? 0) > 0;
  const hasIntraday = (charts?.intraday?.times?.length ?? 0) > 0;
  const hasMatch = (charts?.match?.names?.length ?? 0) > 0;

  if (!hasKline && !hasIntraday && !hasMatch) return null;

  const ma60 = deriveMa60(movingAverages);

  return (
    <div className="space-y-3">
      {hasKline && (
        <SectionCard>
          <SectionTitle extra={ma60 ? `MA60 ≈ ${ma60}` : '近 10 个交易日'}>
            上证指数 · K 线与均线偏离
          </SectionTitle>
          <KlineVolumeChart data={charts} ma60={ma60} />
          <p className="mt-2 text-[11px] leading-relaxed text-text-caption">
            上图为日 K 与 MA5/10/20，下图为各均线偏离率。偏离率转正是趋势转强的必要条件，
            但单看偏离率无法判断是趋势启动还是超跌反弹。
          </p>
        </SectionCard>
      )}

      {(hasIntraday || hasMatch) && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {hasIntraday ? (
            <SectionCard>
              <SectionTitle extra="当日">分时走势</SectionTitle>
              <IntradayChart data={charts} />
            </SectionCard>
          ) : (
            <SectionCard>
              <SectionTitle extra="未采集">分时走势</SectionTitle>
              <div className="py-8 text-center text-[12px] text-text-muted">
                当日分时序列为空
                <div className="mt-1 text-[11px] text-text-caption">
                  跑 <code className="font-mono">scripts/fetch_market_data_akshare.py</code> 补采
                </div>
              </div>
            </SectionCard>
          )}

          {hasMatch && (
            <SectionCard>
              <SectionTitle extra="当日收盘">指数涨跌幅对比</SectionTitle>
              <MatchChart data={charts} />
            </SectionCard>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 从 movingAverages 反推上证指数的 MA60。
 *
 * movingAverages 里的 deviation 是「(现价 - MA60) / MA60」，
 * 所以 MA60 = 现价 / (1 + deviation)。deviation 缺失或非数字时返回 undefined，
 * 让 KlineVolumeChart 不画这条线 —— 画一条凭空的「压力位」比不画更糟。
 */
function deriveMa60(
  movingAverages: ReportData['movingAverages'],
): number | undefined {
  const sh = movingAverages?.find((m) => m.name === '上证指数');
  if (!sh || typeof sh.value !== 'number' || !sh.deviation) return undefined;

  const pct = Number.parseFloat(sh.deviation.replace('%', ''));
  if (!Number.isFinite(pct) || pct <= -100) return undefined;

  const ma60 = sh.value / (1 + pct / 100);
  return Number.isFinite(ma60) ? +ma60.toFixed(2) : undefined;
}
