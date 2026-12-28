'use client';

import { useState, useEffect } from 'react';
import type { MarketData, ReportData } from '@/lib/types';
import { calcBiasStar, calcSectorStarWithCorr } from '@/lib/bias-star';
import { SectionCard, SectionTitle } from '@/components/ui/section-card';
import { isTradingDay } from '@/lib/utils';

interface Props {
  marketData: MarketData;
  data?: ReportData;
  section?: 'sectors' | 'index' | 'intraday';
}

export function PageAnalysis({ marketData, data, section }: Props) {
  const [showAllSectors, setShowAllSectors] = useState(false);
  const [sectorBiasList, setSectorBiasList] = useState<{ name: string; bias: number; correlation?: number }[] | null>(null);
  const [sectorBiasLoading, setSectorBiasLoading] = useState(true);
  const [sectorBiasError, setSectorBiasError] = useState(false);
  const [isShenwanEquivalent, setIsShenwanEquivalent] = useState(false);
  const [benchmarkName, setBenchmarkName] = useState('万得全A');

  // 判断是否为交易日（非交易日不渲染异常信号板块）
  // 仅使用日报静态日期判断，避免在渲染期间读取当前时间（purity 规则）
  const reportDate = typeof data?.date === 'string' ? data.date : '';
  const isTrading = reportDate ? isTradingDay(reportDate) : true;

  // 从API获取真实板块60日BIAS数据
  useEffect(() => {
    // 北京时间（UTC+8）日期，避免凌晨 UTC 切片错标前一天
    const dateStr = data?.date || new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
    let cancelled = false;

    setSectorBiasLoading(true);
    setSectorBiasError(false);

    fetch(`/api/sector-bias?date=${dateStr}`)
      .then(res => res.json())
      .then(res => {
        if (cancelled) return;
        if (res.success && res.data && Array.isArray(res.data)) {
          // 按BIAS绝对值从大到小排序（偏离程度优先）
          const sorted = [...res.data].sort((a: { bias: number }, b: { bias: number }) => Math.abs(b.bias) - Math.abs(a.bias));
          setSectorBiasList(sorted);
          setIsShenwanEquivalent(!!res.isShenwanEquivalent);
          if (res.benchmark) setBenchmarkName(res.benchmark);
        } else {
          setSectorBiasError(true);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setSectorBiasError(true);
      })
      .finally(() => {
        if (!cancelled) setSectorBiasLoading(false);
      });

    return () => { cancelled = true; };
  }, [data?.date]);

  // 异常信号板块渲染内容（三态：加载/错误/正常）
  let sectorBiasContent: React.ReactNode;
  if (!isTrading) {
    // 非交易日不执行本模块渲染
    sectorBiasContent = (
      <div className="py-3 text-center text-[12px] text-text-muted">非交易日，不展示异常信号板块</div>
    );
  } else if (sectorBiasLoading) {
    sectorBiasContent = (
      <div className="py-3 text-center text-[12px] text-text-muted">数据加载中...</div>
    );
  } else if (sectorBiasError || !sectorBiasList || sectorBiasList.length === 0) {
    sectorBiasContent = (
      <div className="py-3 text-center text-[12px] text-warning">⚠️ 数据源异常，暂不展示异常信号板块</div>
    );
  } else {
    const sortedList = [...sectorBiasList].sort((a, b) => Math.abs(b.bias) - Math.abs(a.bias));
    sectorBiasContent = (
      <div>
        {/* 表格表头 */}
        <div className="grid grid-cols-3 border-b border-border/40 pb-1 text-[11px] text-text-caption">
          <div>板块名称</div>
          <div className="text-center">BIAS(%)</div>
          <div className="text-right">星级</div>
        </div>
        <div className="mt-1 space-y-1">
          {sortedList.slice(0, showAllSectors ? undefined : 3).map((sector, i) => {
            const bias = sector.bias;
            const { stars: starRating } = calcSectorStarWithCorr(bias, sector.correlation);
            const stars = '★'.repeat(starRating);
            const isUp = bias > 0;
            return (
              <div key={i} className="grid grid-cols-3 items-center py-0.5 text-[12px]">
                <span className="truncate pr-1 text-text-secondary">{sector.name}</span>
                <span
                  className={`text-center font-data font-medium ${
                    isUp ? 'text-up' : bias < 0 ? 'text-down' : 'text-text-secondary'
                  }`}
                >
                  {isUp ? '+' : ''}
                  {bias.toFixed(2)}%
                </span>
                <span className="text-right tracking-wide text-warning">
                  {stars || <span className="text-text-weak">—</span>}
                </span>
              </div>
            );
          })}
        </div>
        {sortedList.length > 3 && (
          <button
            className="mt-2 w-full text-[11px] text-text-caption transition-colors hover:text-accent"
            onClick={(e) => { e.stopPropagation(); setShowAllSectors(!showAllSectors); }}
          >
            {showAllSectors ? '收起 ▲' : `展开全部 ${sortedList.length} 个 ▼`}
          </button>
        )}
        <div className="mt-2 text-[11px] leading-relaxed text-text-caption">
          {isShenwanEquivalent ? (
            <>
              {benchmarkName}基准（申万等效替代）：+30%/+50%/+100% 卖出预警 · -20% 买入预警<br />
              行业实际阈值 = 基准阈值 × 行业-{benchmarkName} 60日皮尔逊相关系数<br />
              <span className="text-text-weak">基准为申万等效替代，非原生万得全A · 仅实心金色五角星</span>
            </>
          ) : (
            <>
              {benchmarkName}基准：+30%/+50%/+100% 卖出预警 · -20% 买入预警<br />
              行业实际阈值 = 基准阈值 × 行业-{benchmarkName} 60日皮尔逊相关系数 · 仅实心金色五角星
            </>
          )}
        </div>
      </div>
    );
  }

  if (section === 'sectors') {
    return (
      <SectionCard>
        <SectionTitle>板块异动 · 潜在风险与机会</SectionTitle>
        {marketData.abnormalSectors && marketData.abnormalSectors.length > 0 ? (
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr>
                <th className="text-left text-text-caption text-[11px] uppercase tracking-wider py-1.5 px-2 border-b border-border">板块</th>
                <th className="text-left text-text-caption text-[11px] uppercase tracking-wider py-1.5 px-2 border-b border-border">异动</th>
              </tr>
            </thead>
            <tbody>
              {marketData.abnormalSectors.map((a, i) => (
                <tr key={i}>
                  <td className="py-1.5 px-2 border-b border-border/40 text-text-secondary">{a.name}</td>
                  <td className="py-1.5 px-2 border-b border-border/40 text-text-secondary">{a.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="text-[13px] text-text-muted py-4 text-center">暂无板块异动数据</div>
        )}
      </SectionCard>
    );
  }



  if (section === 'intraday') {
    /** 指数 BIAS 行：统一 12px 标签 + 12px 等宽数值，涨跌走 text-up / text-down token */
    const biasRow = (
      name: string,
      biasValue: number,
      stars: string,
      opts?: { highlight?: boolean; badge?: string; strong?: boolean },
    ) => (
      <div
        className={`flex items-center justify-between ${
          opts?.highlight ? '-mx-1.5 rounded bg-accent/5 px-1.5 py-0.5' : ''
        }`}
      >
        <div className="flex items-center gap-1.5">
          {stars ? <span className="text-[11px] text-warning">{stars}</span> : null}
          <span
            className={`text-[12px] ${
              opts?.highlight || opts?.strong ? 'font-semibold' : ''
            } text-text-secondary`}
          >
            {name}
          </span>
          {opts?.badge ? (
            <span className="rounded bg-border/50 px-1 text-[11px] text-text-caption">{opts.badge}</span>
          ) : null}
        </div>
        <span
          className={`font-data text-[12px] ${opts?.strong ? 'font-semibold' : 'font-medium'} ${
            biasValue >= 0 ? 'text-up' : 'text-down'
          }`}
        >
          {biasValue > 0 ? '+' : ''}
          {biasValue}%
        </span>
      </div>
    );

    return (
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {/* 左：60日线乖离率 */}
        <SectionCard className="flex flex-col">
          <SectionTitle>60日线乖离率</SectionTitle>

          {/* 指标用途说明：清单表1第3项，讲清衡量价格偏离均值的程度 */}
          <div className="mb-2 text-[11px] leading-relaxed text-text-caption">
            衡量当前价格偏离 60 日均线的程度，用于观察指数相对中期均线的过热或超跌状态：正值表示高于均线，负值表示低于均线，绝对值越大偏离越远；仅描述状态，不构成买卖信号。
          </div>

          {/* 星标注释 */}
          <div className="mb-2 text-[11px] leading-relaxed text-text-caption">
            万得全A 60日BIAS经验值：★25%-35% ★★45%-60% ★★★90%+ ｜ 宽基直接用原始阈值
          </div>

          {/* 四大指数乖离率（万得全A为基准） */}
          <div className="space-y-1.5">
            {marketData.wandeMa60Deviation !== null && marketData.wandeMa60Deviation !== undefined &&
              biasRow('万得全A', marketData.wandeMa60Deviation, '★'.repeat(calcBiasStar('万得全A', marketData.wandeMa60Deviation).stars), {
                highlight: true,
                badge: '基准',
                strong: true,
              })}
            {marketData.shMa60Deviation !== null &&
              biasRow('上证指数', marketData.shMa60Deviation, '★'.repeat(calcBiasStar('上证指数', marketData.shMa60Deviation).stars))}
            {marketData.cybMa60Deviation !== null &&
              biasRow('创业板指', marketData.cybMa60Deviation, '★'.repeat(calcBiasStar('创业板指', marketData.cybMa60Deviation).stars))}

            {/* 宽基指数BIAS */}
            <div className="mb-3 border-b border-border/40 pb-3">
              <div className="mb-2 flex items-center justify-between">
                <div className="text-[12px] font-medium text-text-secondary">宽基60日BIAS</div>
                <div className="text-[11px] text-text-caption">超卖→↑ 超买→↓</div>
              </div>
              {marketData.ma60Deviation !== null && biasRow(benchmarkName, marketData.ma60Deviation, '')}
              {marketData.shMa60Deviation !== null && biasRow('上证指数', marketData.shMa60Deviation, '')}
              {marketData.cybMa60Deviation !== null && biasRow('创业板指', marketData.cybMa60Deviation, '')}
              {marketData.kcbMa60Deviation !== null &&
                biasRow('科创50', marketData.kcbMa60Deviation, '★'.repeat(calcBiasStar('科创50', marketData.kcbMa60Deviation).stars), {
                  strong: true,
                })}
            </div>
          </div>

          {/* 异常信号板块 */}
          <div className="mt-3 border-t border-border/40 pt-3">
            <div className="mb-1.5 flex items-center justify-between">
              <div className="text-[11px] text-text-caption">异常信号板块</div>
              <div className="text-[11px] text-text-caption">BIAS=(现价-60MA)/60MA</div>
            </div>
            {sectorBiasContent}
          </div>
        </SectionCard>

        {/* 右：后续关注催化 */}
        <SectionCard className="flex flex-col">
          <SectionTitle>后续关注催化</SectionTitle>
          {/* 内容性质与免责：清单表1第4项 / 2.4(2)，固定位置标注 */}
          <div className="mb-2 text-[11px] leading-relaxed text-text-caption">
            内容性质：对公开事件与后续关注方向的归纳梳理，仅呈现事件本身与可能的影响方向，不构成买卖判断或投资建议。
          </div>
          <div className="flex-1 space-y-2.5">
            {data?.followUp && data.followUp.length > 0 ? (
              data.followUp.slice(0, 6).map((item, i) => {
                const cleanItem = item.replace(/——| -/g, " ").trim();
                return (
                  <div key={i} className="flex items-start gap-2">
                    <div className="mt-0.5 flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-bold text-primary">
                      {i + 1}
                    </div>
                    <div className="flex-1 text-[13px] leading-relaxed text-text-secondary">
                      {cleanItem}
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="py-2 text-center text-[12px] text-text-muted">暂无后续关注催化数据</div>
            )}
          </div>
        </SectionCard>
      </div>
    );
  }

  // Default: full page (fallback)
  return null;
}
