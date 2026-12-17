'use client';

import { useEffect, useState } from 'react';
import type { ReportData, DailyEvent, MarketData } from '@/lib/types';
import type { HistoryAggregate } from '@/lib/history';
import type { HealthItem } from '@/lib/health';
import { PageOverview } from './page-overview';
import { SectionCard, SectionTitle } from '@/components/ui/section-card';
import { PageAnalysis } from './page-analysis';
import { PageStrategy } from './page-strategy';
import { InstitutionalViews } from './institutional-views';
import GlobalMarketEvents from './global-market-events';
import { MetricsCard } from './metrics-card';
import { IndexTrendSection } from './index-trend-section';
import { SectorStreakSection } from './sector-streak-section';
import { WatchlistSection } from './watchlist-section';
import { DataHealthPanel } from './data-health-panel';
import { ReviewNotes } from './review-notes';

const defaultMarketData: MarketData = {
  turnover: null,
  advance: null,
  decline: null,
  limitUp: null,
  limitDown: null,
  limitUpRate: null,
  ma60Deviation: null,
  wandeMa60Deviation: null,
  shMa60Deviation: null,
  cybMa60Deviation: null,
  kcbMa60Deviation: null,
  mainFundFlow: null,
  northFundFlow: null,
  sectorRanking: [],
  abnormalSectors: [],
  source: '',
  updateTime: '',
  isRealData: false,
  date: '',
  advanceDeclineRatio: null,
  limitUpStocks: [],
  goldenStocks: { mostWatched: [], topGainers: [] },
  followUp: [],
};

/** 北京时区（UTC+8）当前日期 YYYY-MM-DD，避免凌晨时段 UTC 切片错标成前一天 */
function todayInShanghai(): string {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** 从日报静态数据构造 MarketData（历史日报 / 实时接口不可用时的兜底数据源） */
function buildMarketDataFromReport(data: ReportData): MarketData {
  return {
    turnover: data.summary?.turnover ?? null,
    advance: data.summary?.advance ?? null,
    decline: data.summary?.decline ?? null,
    limitUp: data.summary?.limitUp ?? null,
    limitDown: data.summary?.limitDown ?? null,
    limitUpRate: data.summary?.limitUpRate ?? null,
    ma60Deviation: data.ma60Deviation ?? null,
    wandeMa60Deviation: data.wandeMa60Deviation ?? data.ma60Deviation ?? null,
    shMa60Deviation: data.shMa60Deviation ?? null,
    cybMa60Deviation: data.cybMa60Deviation ?? null,
    kcbMa60Deviation: data.kcbMa60Deviation ?? null,
    mainFundFlow: null,
    northFundFlow: null,
    sectorRanking: [],
    abnormalSectors: (data.alerts ?? []).map(alert => ({
      name: alert.name,
      reason: alert.tag,
      starRating: alert.starRating ?? (alert.isPositive ? (alert.tag === '领涨' ? 3 : alert.tag === '延续' ? 2 : 1) : 1),
      bias60: alert.bias60,
    })),
    source: '日报数据',
    updateTime: data.dateLabel,
    isRealData: true,
    date: data.date,
    advanceDeclineRatio: null,
    limitUpStocks: [],
    goldenStocks: { mostWatched: [], topGainers: [] },
    followUp: (data.followUp ?? []).map(text => {
      const parts = text.split('——');
      return { title: parts[0] || '', desc: parts[1] || '' };
    }),
  };
}

interface ReportViewerProps {
  data: ReportData;
  events?: DailyEvent[];
  /** 跨日期聚合（多日走势 / 板块连续性 / 搜索索引），服务端算好传入 */
  history?: HistoryAggregate;
  /** 当日字段完整性检查结果 */
  health?: HealthItem[];
  /** data/reports/YYYY-MM-DD.json，健康度面板里显示 */
  reportFile?: string;
}

export function ReportViewer({ data, events, history, health, reportFile }: ReportViewerProps) {
  const [marketData, setMarketData] = useState<MarketData>(defaultMarketData);

  useEffect(() => {
    // 从 API 获取统一市场数据（仅当查看今日日报时）；历史日报或接口不可用时用日报静态数据兜底
    async function fetchMarketData() {
      // 历史日报直接使用文件中的数据，不从 API 获取
      if (data.date !== todayInShanghai()) {
        setMarketData(buildMarketDataFromReport(data));
        return;
      }

      try {
        const res = await fetch('/api/market/latest');
        const json = await res.json();

        if (json.success && json.data) {
          // 转换为 MarketData 结构
          const md: MarketData = {
            turnover: json.data.turnover ?? null,
            advance: json.data.advance ?? null,
            decline: json.data.decline ?? null,
            limitUp: json.data.limit_up ?? null,
            limitDown: json.data.limit_down ?? null,
            limitUpRate: json.data.limit_up_rate ?? null,
            ma60Deviation: json.data.ma60_deviation ?? data.ma60Deviation ?? null,
            wandeMa60Deviation: json.data.wande_ma60_deviation ?? json.data.ma60_deviation ?? data.wandeMa60Deviation ?? data.ma60Deviation ?? null,
            shMa60Deviation: json.data.sh_ma60_deviation ?? data.shMa60Deviation ?? null,
            cybMa60Deviation: json.data.cyb_ma60_deviation ?? data.cybMa60Deviation ?? null,
            kcbMa60Deviation: json.data.kcb_ma60_deviation ?? data.kcbMa60Deviation ?? null,
            mainFundFlow: json.data.main_fund_flow ?? null,
            northFundFlow: json.data.north_fund_flow ?? null,
            sectorRanking: Array.isArray(json.data.sector) ? json.data.sector : [],
            abnormalSectors: (data.alerts ?? []).map(alert => ({
              name: alert.name,
              reason: alert.tag,
              starRating: alert.starRating ?? (alert.isPositive ? (alert.tag === '领涨' ? 3 : alert.tag === '延续' ? 2 : 1) : 1),
              bias60: alert.bias60,
            })),
            source: json.data.source || 'API',
            updateTime: json.data.update_time || new Date().toLocaleString('zh-CN'),
            isRealData: json.data.is_real_data ?? true,
            date: json.data.trade_date || data.date,
            advanceDeclineRatio: null,
            limitUpStocks: [],
            goldenStocks: { mostWatched: [], topGainers: [] },
            followUp: (data.followUp ?? []).map(text => {
              const parts = text.split('——');
              return { title: parts[0] || '', desc: parts[1] || '' };
            }),
          };
          setMarketData(md);
        } else {
          // 接口返回无数据（DB/文件均不可用）时，用日报静态数据兜底
          setMarketData(buildMarketDataFromReport(data));
        }
      } catch (error) {
        console.error('Failed to fetch market data:', error);
        setMarketData(buildMarketDataFromReport(data));
      }
    }
    fetchMarketData();
  }, [data]);

  return (
    <div className="space-y-6">
      {/* P1: 情绪总览 */}
      <div id="sec-temperature">
        <PageOverview data={data} marketData={marketData ?? undefined} showAll={false} events={events} />
      </div>

      {/* 核心指标：metrics 的完整指标（含炸板率、中位数涨幅），此前从未渲染 */}
      <div id="sec-metrics">
        <MetricsCard metrics={data.metrics} />
      </div>

      <div id="sec-catalysts">
        <PageOverview data={data} marketData={marketData ?? undefined} showAll={true} section="catalysts" />
      </div>
      <div id="sec-ladder">
        <PageOverview data={data} marketData={marketData ?? undefined} showAll={true} section="ladder" />
      </div>

      {/* 板块连续性：单日日报看不出「主线 vs 一日游」 */}
      {history && history.streaks.length > 0 && (
        <div id="sec-streaks">
          <SectorStreakSection streaks={history.streaks} currentDate={data.date} />
        </div>
      )}

      {/* P2: 策略建议 */}
      <div id="sec-signals">
        <PageStrategy data={data} section="signals" />
      </div>

      {/* 指数 K 线 / 分时 / 指数涨跌幅对比：图表组件此前零引用 */}
      <div id="sec-index-trend">
        <IndexTrendSection data={data} />
      </div>

      {/* P3: 数据分析 */}
      <div id="sec-intraday">
        <PageAnalysis marketData={marketData ?? defaultMarketData} data={data} section="intraday" />
      </div>

      {/* P4: 机构观点 */}
      {data.institutional && (
        <div id="sec-institutional">
          <InstitutionalViews data={data} />
        </div>
      )}

      {/* P5: 全球市场热点 */}
      <div id="sec-global-events">
        <GlobalMarketEvents events={data.globalEvents} />
      </div>

      {/* P6: 避雷提醒 */}
      {data.riskWarnings && (
        <div id="sec-risk-warnings">
          <SectionCard>
            <SectionTitle>避雷与提醒</SectionTitle>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {data.riskWarnings.map((block, i) => (
                <div
                  key={i}
                  className={`rounded-lg p-3 ${
                    block.warning
                      ? 'border border-warning/20 bg-warning/10'
                      : 'border border-primary/20 bg-primary/10'
                  }`}
                >
                  <div
                    className={`mb-2 flex items-center gap-1.5 text-[13px] font-bold ${
                      block.warning ? 'text-warning' : 'text-primary'
                    }`}
                  >
                    {block.warning && <span aria-hidden>⚠</span>}
                    {block.title}
                  </div>
                  <ul className="space-y-1.5">
                    {block.items.map((item, j) => (
                      <li key={j} className="flex gap-1.5 text-[12px] leading-relaxed text-text-secondary">
                        <span className="shrink-0 text-text-muted">•</span>
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </SectionCard>
        </div>
      )}

      {/* 自选与关注：localStorage 本地，不上传 */}
      <div id="sec-watchlist" data-export-hide>
        <WatchlistSection />
      </div>

      {/* 复盘笔记：按日期存 localStorage */}
      <div id="sec-notes">
        <ReviewNotes date={data.date} />
      </div>

      {/* 数据健康度：把静默失败变成可见 */}
      {health && health.length > 0 && (
        <div id="sec-health" data-export-hide>
          <DataHealthPanel items={health} file={reportFile ?? `data/reports/${data.date}.json`} />
        </div>
      )}

      {/* 页脚免责声明：PageStrategy 的 default 分支就是页脚，此前从未被调用 */}
      <PageStrategy data={data} />
    </div>
  );
}
