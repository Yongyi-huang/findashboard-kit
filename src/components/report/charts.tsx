'use client';

import ReactECharts from 'echarts-for-react';
import type { ChartData } from '@/lib/types';
import { useMemo, memo, useEffect, useState } from "react";
import { useChartTheme } from "@/lib/ThemeContext";
import { filterLadderHistoryTradingDays, filterThermoTradingDays, filterLimitsTradingDays, filterFundsTradingDays } from '@/lib/utils';

/** Convert a hex color string to rgba with the given alpha */
function hexToRgba(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * ECharts 回调参数（tooltip formatter / 点击事件）。
 * ECharts 官方类型过宽，这里只收窄到本文件实际用到的字段。
 * 注意：trigger:'axis' 时 tooltip formatter 收到的是数组，其余场景是单个对象，
 * 所以分成两个类型使用，不要混用。
 */
interface EChartsParams {
  componentType?: string;
  seriesName?: string;
  name?: string;
  dataIndex?: number;
  value?: unknown;
  data?: unknown;
}

/** trigger:'axis' 的 tooltip formatter 参数 */
type EChartsAxisParams = EChartsParams[];

/**
 * 板块散点图的 value 元组：[x 索引, 涨跌幅, 板块名, 上涨家数, 下跌家数]
 */
type SectorScatterValue = [number, number, string, number, number, number];

/** /api/sector-cons 响应里的单只成分股 */
interface SectorConsStock {
  name: string;
  code: string;
  change: number;
  price?: number | null;
}

/** /api/sector-cons 的 data 体；失败时只有 error */
interface SectorConsData {
  stocks?: SectorConsStock[];
  upCount?: number;
  downCount?: number;
  totalCount?: number;
  matchedName?: string;
  dataSource?: string;
  error?: string;
}

/** /api/lhb-data?type=lhb 的主列表条目（中文 key 是接口契约，数值字段接口保证有） */
interface LhbRow {
  代码: string;
  名称: string;
  收盘价: number;
  涨跌幅: number;
  龙虎榜净买额: number;
  龙虎榜买入额: number;
  龙虎榜卖出额: number;
  龙虎榜成交额: number;
  市场总成交额: number;
  换手率: number;
  上榜原因: string;
  上榜日: string;
  三日上榜: boolean;
  三日上榜原因: string;
  净额类型: string;
}

/** /api/lhb-data?type=lhb 的席位明细（中文 key 是接口契约） */
interface LhbSeatRow {
  代码: string;
  名称: string;
  交易营业部名称: string;
  方向?: string;
  买入金额: number;
  卖出金额: number;
  净额: number;
  净额类型?: string;
  上榜原因?: string;
}

/** /api/lhb-data?type=block 的大宗交易条目（中文 key 是接口契约） */
interface BlockTradeRow {
  证券代码: string;
  证券简称: string;
  成交价?: number;
  收盘价?: number;
  涨跌幅?: number;
  溢折率?: number;
  成交量?: number;
  成交额?: number;
  成交量万股?: number;
  成交额万元?: number;
  买方营业部?: string;
  卖方营业部?: string;
  交易日期?: string;
}

/** 成交量格式化（单位：亿股 */
function formatVolume(vol: number | undefined | null): string {
  if (!vol) return '—';
  return (vol / 100000000).toFixed(2) + '亿股';
}

/** 成交额格式化（单位：亿元） */
function formatAmount(amt: number | undefined | null): string {
  if (!amt) return '—';
  return (amt / 100000000).toFixed(2) + '亿元';
}

/** 成交额简称（亿/万亿） */
function formatShortAmount(amt: number | undefined | null): string {
  if (!amt) return '—';
  if (amt >= 1000000000000) {
    return (amt / 1000000000000).toFixed(2) + '万亿';
  }
  return (amt / 100000000).toFixed(0) + '亿';
}

/** 计算近5日累计涨跌幅（复利） */
function calc5dChange(history: { close: number }[]): number {
  if (!history || history.length < 2) return 0;
  const first = history[0].close;
  const last = history[history.length - 1].close;
  if (first === 0) return 0;
  return ((last - first) / first) * 100;
}


export const ThermoChart = memo(function ThermoChart({ data }: { data: ChartData }) {
  const { thermoHistory } = data;
  const theme = useChartTheme();

  // Pure data computation — only recalculates when data changes
  const { dates, temps } = useMemo(() => {
    // 先过滤非交易日
    const filtered = filterThermoTradingDays(thermoHistory);
    return {
      dates: filtered.dates.slice(-5),
      temps: filtered.temps.slice(-5),
    };
  }, [thermoHistory]);

  // Option assembly — recalculates when theme or data changes
  const option = useMemo(() => ({
    animation: false,
    tooltip: {
      trigger: 'axis',
      ...theme.tooltip,
      formatter: (params: EChartsAxisParams) => {
        const val = Number(params[0]?.value ?? 0);
        const sign = val > 0 ? '+' : '';
        return `${params[0].name}<br/>温度：${sign}${val}°`;
      },
    },
    grid: { left: 40, right: 20, top: 16, bottom: 28 },
    xAxis: { type: 'category', data: dates, ...theme.axis },
    yAxis: {
      type: 'value',
      name: '温度°',
      nameTextStyle: { color: theme.labelColor, fontSize: 10 },
      min: -60,
      max: 60,
      splitLine: theme.split,
      axisLabel: { color: theme.axisColor, fontSize: 10 },
    },
    series: [
      {
        type: 'line',
        data: temps,
        smooth: true,
        symbol: 'circle',
        symbolSize: (val: number) => (val >= 30 || val <= -50 ? 12 : 8),
        lineStyle: {
          width: 3,
          shadowBlur: 10,
          shadowColor: hexToRgba(theme.theme.red, 0.5),
          color: {
            type: 'linear',
            x: 0, y: 0, x2: 1, y2: 0,
            colorStops: [
              { offset: 0, color: theme.theme.blue },
              { offset: 0.5, color: theme.theme.yellow },
              { offset: 0.85, color: theme.theme.blue },
              { offset: 1, color: theme.theme.red },
            ],
          },
        },
        itemStyle: {
          color: (p: { value: number }) =>
            p.value >= 25 ? theme.theme.red : p.value >= 0 ? theme.theme.yellow : p.value >= -25 ? theme.theme.blue : theme.theme.blue,
          shadowBlur: 8,
          shadowColor: (p: { value: number }) =>
            p.value >= 25 ? hexToRgba(theme.theme.red, 0.6) : p.value >= 0 ? hexToRgba(theme.theme.yellow, 0.6) : hexToRgba(theme.theme.blue, 0.6),
        },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [
              { offset: 0, color: hexToRgba(theme.theme.red, 0.2) },
              { offset: 0.5, color: hexToRgba(theme.theme.yellow, 0.1) },
              { offset: 1, color: hexToRgba(theme.theme.blue, 0.05) },
            ],
          },
        },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { type: 'dashed', width: 1 },
          data: [
            { yAxis: -50, lineStyle: { color: theme.theme.blue }, label: { formatter: '冰点 -50°', color: theme.theme.blue, fontSize: 11, position: 'insideEndTop' } },
            { yAxis: 0, lineStyle: { color: theme.axisColor }, label: { formatter: '中性 0°', color: theme.textColor, fontSize: 11, position: 'insideEndTop' } },
          ],
        },
      },
    ],
  }), [theme, dates, temps]);

  return (
    <ReactECharts
      opts={{ renderer: "canvas" }}
      notMerge={true}
      lazyUpdate={false}
      style={{ height: 140 }}
      option={option}
    />
  );
});

/**
 * 上证指数近 10 日 K 线 + MA5/10/20 + 均线偏离率（上下双图）。
 *
 * 2026-12-09 重做，修了 4 个问题：
 *   1. **MA 用错字段**：`kline.data` 是 ECharts candlestick 的 `[open, close, low, high]`，
 *      原实现 `closes = data.map(d => d[2])` 取的是**最低价**，MA5/10/20 与全部偏离率都是错的。
 *   2. **y 轴不贴合数据**：原实现不设 min/max，ECharts 把范围拉到 1000~4000，
 *      而实际 OHLC 只有 3455~3685，蜡烛被压成顶部一条线。改为按 OHLC∪MA60 贴合 + 1% padding。
 *   3. **MA60 压力位是超长 series**：原实现用 `Array.from({length: closesLen})` 造了 20 个点
 *      挂在只有 10 个类目的 x 轴上，长度不匹配；标签还用 `graphic` 硬定位 top:48% 压在图中间。
 *      改成挂在 K 线 series 上的 markLine。
 *   4. **偏离率刻度过密**：-3%~4% 八档挤在 25% 高度的 grid 里标签互相压。改为按范围算 interval。
 */
export const KlineVolumeChart = memo(function KlineVolumeChart({ data, ma60 }: { data: ChartData; ma60?: number }) {
  const theme = useChartTheme();
  const { kline } = data;

  const computed = useMemo(() => {
    if (!kline?.data?.length) return null;

    // ECharts candlestick 数据顺序是 [open, close, lowest, highest] —— close 是 d[1]
    const closes = kline.data.map((d) => d[1]);

    const rolling = (window: number): (number | null)[] =>
      closes.map((_, i) => {
        if (i < window - 1) return null;
        const sum = closes.slice(i - window + 1, i + 1).reduce((a, b) => a + b, 0);
        return +(sum / window).toFixed(2);
      });

    const ma5 = rolling(5);
    const ma10 = rolling(10);
    const ma20 = rolling(20);

    const deviation = (ma: (number | null)[]) =>
      closes.map((c, i) => (ma[i] ? +(((c - ma[i]!) / ma[i]!) * 100).toFixed(2) : null));

    const dev5 = deviation(ma5);
    const dev10 = deviation(ma10);
    const dev20 = deviation(ma20);

    const displayCount = 10;
    const slice = <T,>(arr: T[]) => arr.slice(-displayCount);

    const displayKline = slice(kline.data);
    const displayMA5 = slice(ma5);
    const displayMA10 = slice(ma10);
    const displayMA20 = slice(ma20);
    const displayDev5 = slice(dev5);
    const displayDev10 = slice(dev10);
    const displayDev20 = slice(dev20);

    // y 轴贴合：OHLC 与 MA60 的并集，上下各留 1% padding，蜡烛才有高度
    const prices: number[] = [];
    for (const row of displayKline) for (const v of row) if (Number.isFinite(v)) prices.push(v);
    for (const ma of [displayMA5, displayMA10, displayMA20]) {
      for (const v of ma) if (v !== null) prices.push(v);
    }
    if (typeof ma60 === 'number' && Number.isFinite(ma60)) prices.push(ma60);
    if (prices.length === 0) return null;

    const rawMin = Math.min(...prices);
    const rawMax = Math.max(...prices);
    const pad = (rawMax - rawMin) * 0.01 || 1;
    const yMin = +(rawMin - pad).toFixed(2);
    const yMax = +(rawMax + pad).toFixed(2);

    // 偏离率轴：按数据范围算 interval，保证最多 5 档，避免标签互相压
    const devValues = [...displayDev5, ...displayDev10, ...displayDev20].filter(
      (v): v is number => v !== null,
    );
    const devAbsMax = devValues.length > 0 ? Math.max(...devValues.map(Math.abs)) : 1;
    const devStep = niceStep(devAbsMax * 2, 5);
    const devMax = +(Math.ceil(devAbsMax / devStep) * devStep).toFixed(2);

    return {
      displayDates: slice(kline.dates),
      displayKline,
      displayMA5,
      displayMA10,
      displayMA20,
      displayDev5,
      displayDev10,
      displayDev20,
      yMin,
      yMax,
      devMin: -devMax,
      devMax,
      devStep,
      ma60Value: typeof ma60 === 'number' && Number.isFinite(ma60) ? ma60 : null,
    };
  }, [kline, ma60]);

  const option = useMemo(() => {
    if (!computed) return null;
    const c = computed;

    return {
      animation: false,
      tooltip: { trigger: 'axis', ...theme.tooltip },
      legend: {
        data: ['K线', 'MA5', 'MA10', 'MA20', 'MA5偏离', 'MA10偏离', 'MA20偏离'],
        textStyle: { color: theme.textColor, fontSize: 11 },
        top: 0,
        itemGap: 10,
      },
      grid: [
        { left: 52, right: 20, top: 34, height: '47%' },
        { left: 52, right: 20, top: '68%', height: '21%' },
      ],
      xAxis: [
        { type: 'category', data: c.displayDates, ...theme.axis, gridIndex: 0, axisLabel: { show: false } },
        { type: 'category', data: c.displayDates, ...theme.axis, gridIndex: 1, axisLabel: { color: theme.axisColor, fontSize: 10 } },
      ],
      yAxis: [
        {
          type: 'value',
          name: '指数',
          nameTextStyle: { color: theme.labelColor, fontSize: 10 },
          splitLine: theme.split,
          axisLabel: { color: theme.axisColor, fontSize: 10 },
          gridIndex: 0,
          min: c.yMin,
          max: c.yMax,
          scale: true,
        },
        {
          type: 'value',
          name: '偏离率',
          nameTextStyle: { color: theme.labelColor, fontSize: 10 },
          splitLine: theme.split,
          axisLabel: { color: theme.axisColor, fontSize: 10, formatter: '{value}%' },
          gridIndex: 1,
          min: c.devMin,
          max: c.devMax,
          interval: c.devStep,
        },
      ],
      series: [
        {
          name: 'K线',
          type: 'candlestick',
          data: c.displayKline,
          xAxisIndex: 0,
          yAxisIndex: 0,
          itemStyle: {
            color: theme.theme.red,
            color0: theme.theme.green,
            borderColor: theme.theme.red,
            borderColor0: theme.theme.green,
          },
          // MA60 压力位：markLine 跟着 K 线坐标系走，不再用超长 series + graphic 硬定位
          markLine: c.ma60Value
            ? {
                silent: true,
                symbol: 'none',
                data: [
                  {
                    yAxis: c.ma60Value,
                    lineStyle: { color: theme.axisColor, width: 1, type: 'dashed' },
                    label: {
                      formatter: `MA60 ${c.ma60Value}`,
                      color: theme.labelColor,
                      fontSize: 10,
                      position: 'insideEndTop',
                    },
                  },
                ],
              }
            : undefined,
        },
        {
          name: 'MA5',
          type: 'line',
          data: c.displayMA5,
          xAxisIndex: 0,
          yAxisIndex: 0,
          smooth: true,
          symbol: 'none',
          lineStyle: { color: theme.theme.yellow, width: 1.5 },
          connectNulls: false,
        },
        {
          name: 'MA10',
          type: 'line',
          data: c.displayMA10,
          xAxisIndex: 0,
          yAxisIndex: 0,
          smooth: true,
          symbol: 'none',
          lineStyle: { color: theme.theme.blue, width: 1.5 },
          connectNulls: false,
        },
        {
          name: 'MA20',
          type: 'line',
          data: c.displayMA20,
          xAxisIndex: 0,
          yAxisIndex: 0,
          smooth: true,
          symbol: 'none',
          lineStyle: { color: theme.theme.purple, width: 1.5 },
          connectNulls: false,
        },
        {
          name: 'MA5偏离',
          type: 'line',
          data: c.displayDev5,
          xAxisIndex: 1,
          yAxisIndex: 1,
          smooth: true,
          symbol: 'circle',
          symbolSize: 4,
          lineStyle: { color: theme.theme.yellow, width: 1.5, type: 'dashed' },
          itemStyle: { color: theme.theme.yellow },
          connectNulls: false,
          // 0 轴基准线：偏离率转正/转负的分界
          markLine: {
            silent: true,
            symbol: 'none',
            data: [{ yAxis: 0, lineStyle: { color: theme.axisColor, width: 1, type: 'solid' }, label: { show: false } }],
          },
        },
        {
          name: 'MA10偏离',
          type: 'line',
          data: c.displayDev10,
          xAxisIndex: 1,
          yAxisIndex: 1,
          smooth: true,
          symbol: 'circle',
          symbolSize: 4,
          lineStyle: { color: theme.theme.blue, width: 1.5, type: 'dashed' },
          itemStyle: { color: theme.theme.blue },
          connectNulls: false,
        },
        {
          name: 'MA20偏离',
          type: 'line',
          data: c.displayDev20,
          xAxisIndex: 1,
          yAxisIndex: 1,
          smooth: true,
          symbol: 'circle',
          symbolSize: 4,
          lineStyle: { color: theme.theme.purple, width: 1.5, type: 'dashed' },
          itemStyle: { color: theme.theme.purple },
          connectNulls: false,
        },
      ],
    };
  }, [theme, computed]);

  if (!option) return null;

  return (
    <ReactECharts
      opts={{ renderer: "canvas" }}
      notMerge={true}
      lazyUpdate={false}
      style={{ height: 340 }}
      option={option}
    />
  );
});

/**
 * 把一个数值范围切成不超过 maxTicks 档的「整齐」步长（1 / 2 / 2.5 / 5 × 10^n）。
 * 用于偏离率轴 —— ECharts 自动刻度在窄 grid 里会塞进 8 档，标签互相压。
 */
function niceStep(range: number, maxTicks: number): number {
  if (!Number.isFinite(range) || range <= 0) return 1;
  const rough = range / maxTicks;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const residual = rough / magnitude;
  const nice = residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 2.5 ? 2.5 : residual <= 5 ? 5 : 10;
  return +(nice * magnitude).toFixed(4);
}

// 上证/深证成交量折线图
export const IndexVolumesChart = memo(function IndexVolumesChart({ data }: { data: ChartData }) {
  const { indexVolumes } = data;
  const theme = useChartTheme();

  const computed = useMemo(() => {
    if (!indexVolumes) return null;
    return {
      dates: indexVolumes.dates,
      shanghai: indexVolumes.shanghai,
      shenzhen: indexVolumes.shenzhen,
    };
  }, [indexVolumes]);

  const option = useMemo(() => {
    if (!computed) return null;
    const { dates, shanghai, shenzhen } = computed;
    return {
      animation: false,
      tooltip: { trigger: 'axis', ...theme.tooltip },
      legend: { data: ['上证指数', '深证成指'], textStyle: { color: theme.textColor, fontSize: 11 }, top: 0 },
      grid: { left: 50, right: 20, top: 30, bottom: 28 },
      xAxis: { type: 'category', data: dates, ...theme.axis },
      yAxis: {
        type: 'value',
        name: '成交量(亿)',
        nameTextStyle: { color: theme.labelColor, fontSize: 10 },
        splitLine: theme.split,
        axisLabel: { color: theme.axisColor, fontSize: 10 },
      },
      series: [
        {
          name: '上证指数',
          type: 'line',
          data: shanghai,
          smooth: true,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { color: theme.theme.red, width: 2 },
          itemStyle: { color: theme.theme.red },
        },
        {
          name: '深证成指',
          type: 'line',
          data: shenzhen,
          smooth: true,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { color: theme.theme.blue, width: 2 },
          itemStyle: { color: theme.theme.blue },
        },
      ],
    };
  }, [theme, computed]);

  if (!computed) return null;

  return (
    <ReactECharts
      opts={{ renderer: "canvas" }}
      notMerge={true}
      lazyUpdate={false}
      style={{ height: 180 }}
      option={option!}
    />
  );
});

export const KlineChart = memo(function KlineChart({ data }: { data: ChartData }) {
  const { kline } = data;

  const theme = useChartTheme();

  const computed = useMemo(() => ({
    dates: kline.dates,
    klineData: kline.data,
  }), [kline]);

  const option = useMemo(() => ({
    animation: false,
    tooltip: {
      trigger: 'axis',
      ...theme.tooltip,
      formatter: (params: Array<{ seriesName: string; value: number; marker: string }>) => {
        if (!Array.isArray(params)) return '';
        return params
          .map((p) => {
            const val = p.seriesName === '情绪温度' && p.value > 0 ? `+${p.value}` : `${p.value}`;
            return `${p.marker} ${p.seriesName}：${val}`;
          })
          .join('<br/>');
      },
    },
    grid: { left: 50, right: 10, top: 10, bottom: 24 },
    xAxis: { type: 'category', data: computed.dates, ...theme.axis },
    yAxis: { type: 'value', min: 3600, max: 3950, splitLine: theme.split, axisLabel: { color: theme.axisColor, fontSize: 10 } },
    series: [
      {
        type: 'candlestick',
        data: computed.klineData,
        itemStyle: { color: theme.theme.red, color0: theme.theme.green, borderColor: theme.theme.red, borderColor0: theme.theme.green },
      },
    ],
  }), [theme, computed]);

  return (
    <ReactECharts
      opts={{ renderer: "canvas" }}
      notMerge={true}
      lazyUpdate={false}
      style={{ height: 130 }}
      option={option}
    />
  );
});

export const IntradayChart = memo(function IntradayChart({ data }: { data: ChartData }) {
  const { intraday } = data;
  const theme = useChartTheme();

  const computed = useMemo(() => {
    const times = intraday?.times ?? [];
    const prices = intraday?.prices ?? [];
    const prevClose = intraday?.prevClose ?? 0;
    // 空序列时 Math.min(...[]) === Infinity，会让 ECharts 拿到非法坐标轴直接报错。
    // 采集脚本没跑 fetch_market_data_akshare.py 时 intraday 就是空的（times: []）。
    if (times.length === 0 || prices.length === 0) return null;
    const lo = Math.min(...prices);
    const hi = Math.max(...prices);
    // 振幅极小时（例如全天横盘）给一个最小窗口，否则 y 轴退化成一条线
    const pad = Math.max((hi - lo) * 0.15, hi * 0.002, 1);
    return {
      times,
      prices,
      yMin: +(lo - pad).toFixed(2),
      yMax: +(hi + pad).toFixed(2),
      prevClose,
    };
  }, [intraday]);

  const option = useMemo(() => {
    if (!computed) return null;
    return {
      animation: false,
      tooltip: { trigger: 'axis', ...theme.tooltip },
      grid: { left: 48, right: 10, top: 10, bottom: 24 },
      xAxis: { type: 'category', data: computed.times, ...theme.axis },
      yAxis: { type: 'value', min: computed.yMin, max: computed.yMax, splitLine: theme.split, axisLabel: { color: theme.axisColor, fontSize: 11 } },
      series: [
        {
          type: 'line',
          data: computed.prices,
          smooth: true,
          lineStyle: { color: theme.theme.red, width: 2 },
          itemStyle: { color: theme.theme.red },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0, y: 0, x2: 0, y2: 1,
              colorStops: [
                { offset: 0, color: hexToRgba(theme.theme.red, 0.15) },
                { offset: 1, color: hexToRgba(theme.theme.red, 0) },
              ],
            },
          },
          markLine: computed.prevClose > 0 ? {
            silent: true,
            symbol: 'none',
            data: [
              {
                yAxis: computed.prevClose,
                lineStyle: { color: theme.axisColor, type: 'dashed' },
                label: { formatter: `昨收 ${computed.prevClose}`, color: theme.labelColor, fontSize: 11 },
              },
            ],
          } : undefined,
        },
      ],
    };
  }, [theme, computed]);

  if (!option) return null;

  return (
    <ReactECharts
      opts={{ renderer: "canvas" }}
      notMerge={true}
      lazyUpdate={false}
      style={{ height: 160 }}
      option={option}
    />
  );
});

// 盘中异动板块图表
/**
 * 圆点直径范围（px）。按 |涨跌幅| 线性映射。
 *
 * 上限从 30 降到 24：10:00 时段有 8 个点挤在 1.8%~3.5% 之间，
 * 30px 的大圆会把同位置的小圆整个盖住。24px 仍保留 2.4 倍的大小差，
 * 「谁最猛」一眼可辨，重叠也轻了。
 */
const MIN_SYMBOL = 10;
const MAX_SYMBOL = 24;

export const IntradaySectorsChart = memo(function IntradaySectorsChart({ data }: { data: ChartData }) {
  const { intradaySectors } = data;
  const theme = useChartTheme();
  const [selectedSector, setSelectedSector] = useState<{
    name: string;
    time: string;
    change: number;
    upCount: number;
    downCount: number;
    hasCount: boolean;
  } | null>(null);

  // Pure data computation — structural scatter data without theme colors
  const computed = useMemo(() => {
    if (!intradaySectors || !intradaySectors.sectors || intradaySectors.sectors.length === 0) return null;

    const { times, sectors } = intradaySectors;

    // Build raw scatter data (theme-independent)
    const rawScatter = sectors.map((s) => {
      const totalCount = (s.upCount ?? 0) + (s.downCount ?? 0);
      return {
        x: times.indexOf(s.time),
        y: s.change,
        name: s.name,
        isPositive: s.change >= 0,
        upCount: s.upCount ?? 0,
        downCount: s.downCount ?? 0,
        totalCount,
        // 历史分时接口只给 OHLCV，没有涨跌家数 —— 弹窗据此降级，不显示 0:0
        hasCount: totalCount > 0,
      };
    });

    // 标签策略：每个时刻只给绝对涨跌幅最大的 1 个板块显示标签。
    // 若按全局前 N 个取，这些点会集中在波动最大的同一时刻（如 15:00 收盘），
    // 标签在同一 x 坐标垂直堆叠、互相压住。每时刻 1 个标签 = 最多 5 个，绝不重叠。
    const labeled = new Set<string>();
    const leaderCounts = new Map<string, number>();
    let activeTimes = 0;
    for (let xi = 0; xi < times.length; xi++) {
      const atTime = rawScatter.filter((s) => s.x === xi);
      if (atTime.length === 0) continue;
      activeTimes++;
      const top = atTime.reduce((a, b) => (Math.abs(b.y) > Math.abs(a.y) ? b : a));
      labeled.add(`${top.name}@${xi}`);
      leaderCounts.set(top.name, (leaderCounts.get(top.name) ?? 0) + 1);
    }

    // 动态领涨说明：解释「为什么多个时刻标的是同一个板块」，避免被误读成重复渲染。
    // 口径与 labeled 完全一致（每时刻 |涨跌幅| 第一），由当份数据算出，不写死板块名。
    let leaderNote = '';
    if (activeTimes > 0 && leaderCounts.size > 0) {
      const [topName, topCount] = [...leaderCounts.entries()].sort(
        (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
      )[0];
      const topChanges = rawScatter
        .filter((s) => s.name === topName && labeled.has(`${s.name}@${s.x}`))
        .map((s) => s.y);
      const trendWord =
        topChanges.length > 0 && topChanges.every((v) => v >= 0)
          ? '领涨'
          : topChanges.length > 0 && topChanges.every((v) => v < 0)
            ? '领跌'
            : '登顶最多';
      leaderNote = `每时刻标注 |涨跌幅| 最大的板块 · 全天${trendWord}：${topName}（${topCount}/${activeTimes} 个时刻登顶）`;
    }

    return { times, rawScatter, labeled, leaderNote };
  }, [intradaySectors]);

  // Option assembly — applies theme colors to pre-computed structural data
  const option = useMemo(() => {
    if (!computed) return null;
    const { times, rawScatter, labeled } = computed;

    // 圆点大小按 |涨跌幅| 归一化。
    // 原实现用 totalCount（涨跌家数之和），但 intradaySectors 来自历史分时接口，
    // upCount/downCount 全是 null → totalCount 恒为 0，`val[5] || 1` 兜底成 1、
    // maxTotal 也兜底成 1，导致 ratio 恒等于 1、所有圆点一样大（最大号）。
    // 改用 |change|：幅度越大圆点越大。
    const maxAbsChange = Math.max(...rawScatter.map((s) => Math.abs(s.y)), 0.01);

    const scatterData = rawScatter.map((s) => ({
      value: [s.x, s.y, s.name, s.upCount, s.downCount, s.totalCount] as [number, number, string, number, number, number],
      itemStyle: {
        color: s.isPositive ? theme.theme.red : theme.theme.green,
        // 半透明 + 底色描边：同时刻 8 个板块常挤在 1.5 个百分点的带子里
        // （15:00 全在 4.76%~6.23%），y 方向分不开，圆点必然叠。
        // 描边让叠在一起的点能看出层数，半透明让被盖住的点仍可见。
        opacity: 0.72,
        borderColor: theme.theme.background,
        borderWidth: 1.5,
      },
    }));

    return {
      animation: false,
      tooltip: {
        ...theme.tooltip,
        formatter: (params: EChartsParams) => {
          const [x, y, name, upCount, downCount, totalCount] = params.value as SectorScatterValue;
          const head = `${name}<br/>${times[x]}<br/>涨跌幅: ${y > 0 ? '+' : ''}${y.toFixed(2)}%`;
          // 分时接口没有涨跌家数时不编造，只显示涨跌幅
          return totalCount > 0 ? `${head}<br/>上涨: ${upCount}家 / 下跌: ${downCount}家` : head;
        },
      },
      grid: { left: 50, right: 10, top: 20, bottom: 30 },
      xAxis: {
        type: 'category',
        data: times,
        ...theme.axis,
        axisLabel: { color: theme.axisColor, fontSize: 11, rotate: 0 },
      },
      yAxis: {
        type: 'value',
        name: '涨跌幅%',
        nameTextStyle: { color: theme.labelColor, fontSize: 11 },
        splitLine: theme.split,
        axisLabel: { color: theme.axisColor, fontSize: 11, formatter: '{value}%' },
      },
      series: [
        {
          type: 'scatter',
          data: scatterData,
          symbolSize: (val: number[]) => {
            const ratio = Math.abs(val[1]) / maxAbsChange;
            return MIN_SYMBOL + ratio * (MAX_SYMBOL - MIN_SYMBOL);
          },
          label: {
            show: true,
            position: 'top',
            formatter: (params: EChartsParams) => {
              const [x, , name] = params.value as SectorScatterValue;
              return labeled.has(`${name}@${x}`) ? name : '';
            },
            color: theme.textColor,
            fontSize: 11,
            fontWeight: 600,
          },
          emphasis: {
            // hover 时放大 + 变实心：叠在一起的点靠这个逐个辨认
            scale: 1.6,
            itemStyle: {
              opacity: 1,
              borderColor: theme.theme.background,
              borderWidth: 2,
              shadowBlur: 12,
              shadowColor: hexToRgba(theme.textColor, 0.35),
            },
          },
        },
      ],
    };
  }, [theme, computed]);

  const handleChartClick = (params: EChartsParams) => {
    if (params.componentType === 'series' && computed) {
      const [, , name, upCount, downCount] = params.value as SectorScatterValue;
      const sector = computed.rawScatter.find((s) => s.name === name);
      if (sector) {
        setSelectedSector({
          name: sector.name,
          time: computed.times[sector.x],
          change: sector.y,
          upCount: sector.upCount,
          downCount: sector.downCount,
          hasCount: sector.hasCount,
        });
      }
    }
  };

  if (!computed) {
    return (
      <div className="flex h-[160px] items-center justify-center text-xs" style={{ color: theme.labelColor }}>
        暂无盘中异动数据
      </div>
    );
  }

  return (
    <div className="relative">
      {computed.leaderNote && (
        <div className="mb-1.5 text-[11px]" style={{ color: theme.labelColor }}>
          {computed.leaderNote}
        </div>
      )}
      <ReactECharts
        opts={{ renderer: "canvas" }}
        notMerge={true}
        lazyUpdate={false}
        style={{ height: 160 }}
        option={option!}
        onEvents={{ click: handleChartClick }}
      />
      {selectedSector && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.7)' }}
          onClick={() => setSelectedSector(null)}
        >
          <div
            className="rounded-lg p-5 text-center max-w-sm w-full"
            style={{ backgroundColor: theme.isDark ? '#1d1d1f' : '#ffffff', border: `1px solid ${theme.isDark ? '#424245' : '#d2d2d7'}` }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-sm font-bold" style={{ color: theme.textColor }}>
              {selectedSector.name}
            </div>
            <div className="mt-1 text-xs" style={{ color: theme.labelColor }}>
              {selectedSector.time} · 涨跌幅 {selectedSector.change > 0 ? '+' : ''}{selectedSector.change.toFixed(2)}%
            </div>
            
            {/* 上涨/下跌 比例条 —— 分时接口无家数时不渲染，避免出现 0:0 */}
            {selectedSector.hasCount && (
            <div className="mt-4">
              <div className="text-xs mb-2" style={{ color: theme.labelColor }}>
                上涨/下跌 比例
              </div>
              <div className="flex h-6 rounded-full overflow-hidden" style={{ backgroundColor: theme.isDark ? '#2a2a2c' : '#f0f0f0' }}>
                <div
                  className="flex items-center justify-center text-xs font-bold text-white transition-all"
                  style={{
                    width: `${(selectedSector.upCount / (selectedSector.upCount + selectedSector.downCount)) * 100}%`,
                    backgroundColor: theme.theme.red,
                  }}
                >
                  {selectedSector.upCount}
                </div>
                <div
                  className="flex items-center justify-center text-xs font-bold text-white transition-all"
                  style={{
                    width: `${(selectedSector.downCount / (selectedSector.upCount + selectedSector.downCount)) * 100}%`,
                    backgroundColor: theme.theme.green,
                  }}
                >
                  {selectedSector.downCount}
                </div>
              </div>
            </div>
            )}

            {selectedSector.hasCount ? (
            <>
            <div className="mt-4 flex gap-6">
              <div className="text-center">
                <div className="text-2xl font-bold" style={{ color: theme.theme.red }}>
                  {selectedSector.upCount}
                </div>
                <div className="text-xs" style={{ color: theme.labelColor }}>
                  上涨家数
                </div>
              </div>
              <div className="text-center">
                <div className="text-2xl font-bold" style={{ color: theme.theme.green }}>
                  {selectedSector.downCount}
                </div>
                <div className="text-xs" style={{ color: theme.labelColor }}>
                  下跌家数
                </div>
              </div>
            </div>

            <div className="mt-3 text-xs" style={{ color: theme.labelColor }}>
              涨跌比 {selectedSector.upCount}:{selectedSector.downCount} · 共 {selectedSector.upCount + selectedSector.downCount} 家
            </div>
            </>
            ) : (
            <div className="mt-4 text-xs" style={{ color: theme.labelColor }}>
              分时接口仅提供价格，涨跌家数需盘中实时采样
            </div>
            )}
            <div className="mt-2 text-xs" style={{ color: theme.labelColor }}>
              点击空白处关闭
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

export const SectorChart = memo(function SectorChart({ data }: { data: ChartData }) {
  const theme = useChartTheme();
  const { sectors } = data;
  const [selectedSector, setSelectedSector] = useState<string | null>(null);
  const [sectorCons, setSectorCons] = useState<SectorConsData | null>(null);
  const [sectorChange, setSectorChange] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  // 清单表1第2项：涨幅榜、跌幅榜分别展示，各取最多 6 个（要求 5–8 个）。
  // 全部来自 charts.sectors 原始数组，只做方向过滤与排序，零补数、零写死。
  const RANK_LIMIT = 6;
  const ranks = useMemo(() => {
    const all = sectors.names
      .map((name, i) => ({ name, change: sectors.changes[i] }))
      .filter((s) => typeof s.change === "number" && Number.isFinite(s.change));
    return {
      rising: all.filter((s) => s.change > 0).sort((a, b) => b.change - a.change).slice(0, RANK_LIMIT),
      falling: all.filter((s) => s.change < 0).sort((a, b) => a.change - b.change).slice(0, RANK_LIMIT),
      hasAny: all.length > 0,
    };
  }, [sectors]);

  const handleBarClick = async (params: { name: string; change?: number }) => {
    const sectorName = params.name;
    const change = params.change;
    setSelectedSector(sectorName);
    setSectorChange(change ?? null);
    setLoading(true);
    // 重置旧数据，避免展示上一次的缓存内容
    setSectorCons(null);
    try {
      // 强制刷新：添加时间戳跳过浏览器缓存，后端也会禁用本地历史缓存，直连实时接口
      const sectorChangeParam = change !== undefined && change !== null ? `&sectorChange=${change}` : '';
      const res = await fetch(`/api/sector-cons?sector=${encodeURIComponent(sectorName)}&force=1&_t=${Date.now()}${sectorChangeParam}`);
      const result = await res.json();
      if (result.success && result.data && Array.isArray(result.data.stocks) && result.data.stocks.length > 0) {
        setSectorCons(result.data);
      } else {
        setSectorCons({ error: result.error || '板块个股行情加载失败，请刷新页面' });
      }
    } catch (err) {
      console.error('获取板块成份股失败:', err);
      setSectorCons({ error: '板块个股行情加载失败，请刷新页面' });
    } finally {
      setLoading(false);
    }
  };

  // 成分股：领涨/领跌各取前 10。必须按涨跌方向过滤，否则普跌板块里
  // 领涨列会把下跌股也塞进去，与领跌列重复（例如贵金属 14 只只有 1 只涨）。
  const consStocks: SectorConsStock[] = Array.isArray(sectorCons?.stocks) ? sectorCons.stocks : [];
  const topGainers = [...consStocks].filter((s) => s.change > 0).sort((a, b) => b.change - a.change).slice(0, 10);
  const topLosers = [...consStocks].filter((s) => s.change < 0).sort((a, b) => a.change - b.change).slice(0, 10);
  const consUpCount: number =
    typeof sectorCons?.upCount === "number"
      ? sectorCons.upCount
      : consStocks.filter((s) => s.change > 0).length;
  const consDownCount: number =
    typeof sectorCons?.downCount === "number"
      ? sectorCons.downCount
      : consStocks.filter((s) => s.change < 0).length;
  const consTotalCount: number =
    typeof sectorCons?.totalCount === "number" ? sectorCons.totalCount : consStocks.length;

  const renderConsStock = (stock: SectorConsStock, idx: number) => (
    <div
      key={`${stock.code}-${idx}`}
      className="flex items-center justify-between py-1.5 px-2 rounded"
      style={{ backgroundColor: theme.isDark ? "#2a2a2c" : "#f5f5f7" }}
    >
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-medium" style={{ color: theme.textColor }}>
          {stock.name}
        </span>
        <span className="text-[11px]" style={{ color: theme.axisColor }}>
          {stock.code}
        </span>
      </div>
      <div className="flex items-center gap-3">
        {stock.change !== null && stock.change !== undefined && (
          <span
            className="text-[11px] font-bold"
            style={{ color: stock.change >= 0 ? theme.theme.red : theme.theme.green }}
          >
            {stock.change >= 0 ? "+" : ""}{Number(stock.change).toFixed(2)}%
          </span>
        )}
        {stock.price !== null && stock.price !== undefined && (
          <span className="text-[11px]" style={{ color: theme.axisColor }}>
            ¥{Number(stock.price).toFixed(2)}
          </span>
        )}
      </div>
    </div>
  );

  const renderRankBoard = (
    title: string,
    list: { name: string; change: number }[],
    color: string,
    direction: string
  ) => {
    const max = Math.max(...list.map((s) => Math.abs(s.change)), 0) || 1;
    return (
      <div>
        <div className="mb-1.5 flex items-center justify-between text-[11.5px] font-semibold" style={{ color }}>
          <span>{title}</span>
          <span className="text-[10.5px] font-normal" style={{ color: theme.axisColor }}>
            {list.length ? `${list.length} 个板块` : `当日无${direction}板块`}
          </span>
        </div>
        {list.length > 0 && (
          <div className="space-y-1">
            {list.map((s, idx) => (
              <button
                key={`${s.name}-${idx}`}
                type="button"
                onClick={() => handleBarClick({ name: s.name, change: s.change })}
                className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left transition-opacity hover:opacity-80"
                title={`点击查看 ${s.name} 成分股`}
              >
                <span className="w-[84px] shrink-0 truncate text-[10.5px]" style={{ color: theme.textColor }}>
                  {s.name}
                </span>
                <span
                  className="h-3 flex-1 overflow-hidden rounded-sm"
                  style={{ backgroundColor: theme.isDark ? "#2a2a2c" : "#f5f5f7" }}
                >
                  <span
                    className="block h-full rounded-sm"
                    style={{
                      width: `${Math.max(2, (Math.abs(s.change) / max) * 100)}%`,
                      backgroundColor: color,
                      opacity: 0.92,
                    }}
                  />
                </span>
                <span className="w-[52px] shrink-0 text-right text-[10.5px] font-semibold" style={{ color }}>
                  {s.change > 0 ? "+" : ""}{s.change.toFixed(2)}%
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      {ranks.hasAny ? (
        <div className="space-y-3">
          {renderRankBoard("涨幅榜", ranks.rising, theme.theme.red, "上涨")}
          {renderRankBoard("跌幅榜", ranks.falling, theme.theme.green, "下跌")}
        </div>
      ) : (
        <div className="py-6 text-center text-[12px]" style={{ color: theme.axisColor }}>
          无板块数据
        </div>
      )}
      {selectedSector && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.7)' }}
          onClick={() => setSelectedSector(null)}
        >
          <div
            className="rounded-lg p-6 max-w-md w-full"
            style={{ backgroundColor: theme.isDark ? '#1d1d1f' : '#ffffff', border: `1px solid ${theme.isDark ? '#424245' : '#d2d2d7'}` }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* 顶部：板块名称 + 当日涨幅（弹窗打开立刻展示） */}
            <div className="text-center mb-4">
              <div className="text-[28px] font-bold tracking-tight" style={{ color: theme.textColor }}>
                {selectedSector}
              </div>
              {sectorChange !== null && sectorChange !== undefined && (
                <div className="text-[20px] mt-2 font-bold" style={{ color: sectorChange >= 0 ? theme.theme.red : theme.theme.green }}>
                  板块当日涨幅：{sectorChange >= 0 ? '+' : ''}{sectorChange.toFixed(2)}%
                </div>
              )}
            </div>

            {/* 内容区：加载中 / 失败 / 个股列表 */}
            <div className="min-h-[120px]">
              {loading ? (
                <div className="text-center py-10">
                  <div className="text-[12px]" style={{ color: theme.axisColor }}>
                    成分股加载中...
                  </div>
                </div>
              ) : sectorCons && sectorCons.error ? (
                <div className="text-center py-8">
                  <div className="text-[22px] font-medium" style={{ color: theme.theme.red }}>
                    {sectorCons.error}
                  </div>
                  <div className="text-[15px] mt-4" style={{ color: theme.axisColor }}>
                    数据源：多源免费行情接口，已禁用历史缓存
                  </div>
                </div>
              ) : consStocks.length > 0 ? (
                <div className="max-h-[46vh] overflow-y-auto">
                  {/* 涨跌家数摘要：真实反映板块内部结构 */}
                  <div
                    className="flex items-center justify-center gap-3 mb-3 py-2 rounded-lg"
                    style={{ backgroundColor: theme.isDark ? "#2a2a2c" : "#f5f5f7" }}
                  >
                    <span className="text-[13px] font-bold" style={{ color: theme.theme.red }}>
                      上涨 {consUpCount} 家
                    </span>
                    <span className="text-[11px]" style={{ color: theme.axisColor }}>
                      /
                    </span>
                    <span className="text-[13px] font-bold" style={{ color: theme.theme.green }}>
                      下跌 {consDownCount} 家
                    </span>
                    <span className="text-[11px]" style={{ color: theme.axisColor }}>
                      （共 {consTotalCount} 只成分股）
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    {/* 领涨 */}
                    <div>
                      <div className="text-[11px] font-bold mb-1.5" style={{ color: theme.theme.red }}>
                        领涨
                      </div>
                      <div className="space-y-1">{topGainers.map(renderConsStock)}</div>
                    </div>
                    {/* 领跌 */}
                    <div>
                      <div className="text-[11px] font-bold mb-1.5" style={{ color: theme.theme.green }}>
                        领跌
                      </div>
                      <div className="space-y-1">{topLosers.map(renderConsStock)}</div>
                    </div>
                  </div>

                  <div className="text-center mt-3 text-[11px] pt-2 border-t" style={{ color: theme.axisColor, borderColor: theme.isDark ? '#424245' : '#d2d2d7' }}>
                    {sectorCons?.matchedName ? `${sectorCons.matchedName} · ` : ""}
                    数据源：
                    {sectorCons?.dataSource === "东方财富一级行业"
                      ? "东方财富行业板块实时行情"
                      : sectorCons?.dataSource === "申万一级-腾讯行情"
                        ? "申万行业成分 + 实时行情"
                        : "多源免费行情接口"}
                    ，已禁用历史缓存
                  </div>
                </div>
              ) : null}
            </div>

            {/* 底部关闭提示 */}
            <div className="text-center mt-5 text-[15px]" style={{ color: theme.axisColor }}>
              点击空白处关闭弹窗
            </div>
          </div>
        </div>
      )}
    </>
  );
});

export const FundsChart = memo(function FundsChart({ data }: { data: ChartData }) {
  const theme = useChartTheme();
  const { funds, sectorFunds } = data;

  // 行业资金流横截面：有真实 sectorFunds 时用「今日行业净流入」替代只有单点的
  // 多日 funds 柱状图；缺数据时完整回退原逻辑。绝不用编造值填图。
  const sectorView = useMemo(() => {
    if (!sectorFunds) return null;
    const inflow = (sectorFunds.inflow || []).filter((x) => Number.isFinite(x.amount)).slice(0, 8);
    const outflow = (sectorFunds.outflow || []).filter((x) => Number.isFinite(x.amount)).slice(0, 8);
    const rows = [...inflow, ...outflow];
    if (!rows.length) return null;
    return {
      names: rows.map((r) => r.name),
      values: rows.map((r) => r.amount),
    };
  }, [sectorFunds]);

  const fundsScaleIn = Math.max(...(sectorFunds?.inflow || []).map((i) => Math.abs(i.amount)), 1);
  const fundsScaleOut = Math.max(...(sectorFunds?.outflow || []).map((i) => Math.abs(i.amount)), 1);
  const [showModal, setShowModal] = useState(false);
  const [modalDate, setModalDate] = useState('');
  const [lhbData, setLhbData] = useState<LhbRow[]>([]);
  const [seatDetails, setSeatDetails] = useState<LhbSeatRow[]>([]);
  const [blockData, setBlockData] = useState<BlockTradeRow[]>([]);
  const [totalSeatDeals, setTotalSeatDeals] = useState(0);
  const [loading, setLoading] = useState(false);
  const [sectorFundsExpanded, setSectorFundsExpanded] = useState(false);

  const computed = useMemo(() => {
    const filtered = filterFundsTradingDays(funds);
    // 只展示最近 N 个交易日（避免横轴被历史数据拉长）
    const LAST_N = 7;
    const start = Math.max(0, filtered.dates.length - LAST_N);
    return {
      dates: filtered.dates.slice(start),
      values: filtered.values.slice(start),
    };
  }, [funds]);

  const handleChartClick = async (params: EChartsParams) => {
    // 横截面模式下 x 轴是行业名，按「M/DD」解析去拉龙虎榜必然拿错日期的数据。
    if (sectorView) return;
    setShowModal(true);
    setLoading(true);
    try {
      // 根据点击的柱形索引获取对应日期
      const dateIndex = params?.dataIndex;
      const dateStr = dateIndex !== undefined ? computed.dates[dateIndex] : null;
      // 将日期格式从 "7/28" 转换为 "20260728"
      let apiDate = '';
      if (dateStr) {
        const parts = dateStr.split('/');
        const month = parts[0].padStart(2, '0');
        const day = parts[1].padStart(2, '0');
        apiDate = `2026${month}${day}`;
        setModalDate(`${parts[0]}月${parseInt(parts[1])}日`);
      } else {
        setModalDate('');
      }
      
      const dateParam = apiDate ? `&date=${apiDate}` : '';
      
      // 获取龙虎榜数据
      const lhbRes = await fetch(`/api/lhb-data?type=lhb${dateParam}`);
      const lhbJson = await lhbRes.json();
      if (lhbJson.success) {
        setLhbData(lhbJson.data.items || []);
        setSeatDetails(lhbJson.data.seat_details || []);
        setTotalSeatDeals(lhbJson.data.total_seat_deals || 0);
      }
      
      // 获取大宗交易数据
      const blockRes = await fetch(`/api/lhb-data?type=block${dateParam}`);
      const blockJson = await blockRes.json();
      if (blockJson.success) {
        // 大宗交易行去重：按"代码+成交价+成交量+买方营业部+卖方营业部"为唯一键
        const rawBlocks = blockJson.data.items || [];
        const seenBlocks = new Set<string>();
        const dedupedBlocks = (rawBlocks as BlockTradeRow[]).filter((b) => {
          // 注意：接口返回的是「证券代码」，不是「代码」。
          // 原先写成 b.代码 导致去重键恒为空字符串，去重完全失效。
          const key = `${b.证券代码 || ''}_${b.成交价 || ''}_${b.成交量 || ''}_${b.买方营业部 || ''}_${b.卖方营业部 || ''}`;
          if (seenBlocks.has(key)) return false;
          seenBlocks.add(key);
          return true;
        });
        setBlockData(dedupedBlocks);
      }
    } catch (error) {
      console.error('Failed to fetch lhb data:', error);
    } finally {
      setLoading(false);
    }
  };

  const option = useMemo(() => {
    if (sectorView) {
      return {
        animation: false,
        tooltip: { trigger: 'axis', ...theme.tooltip },
        grid: { left: 50, right: 10, top: 12, bottom: 62 },
        xAxis: {
          type: 'category',
          data: sectorView.names,
          ...theme.axis,
          axisLabel: { color: theme.axisColor, fontSize: 11, rotate: 45, interval: 0 },
        },
        yAxis: {
          type: 'value',
          name: '净流入',
          nameTextStyle: { color: theme.labelColor, fontSize: 11 },
          splitLine: theme.split,
          axisLabel: { color: theme.axisColor, fontSize: 11 },
        },
        series: [
          {
            name: '行业净流入',
            type: 'bar',
            data: sectorView.values.map((v) => ({
              value: v,
              itemStyle: {
                color: v >= 0 ? theme.theme.red : theme.theme.green,
                borderRadius: v >= 0 ? [3, 3, 0, 0] : [0, 0, 3, 3],
              },
            })),
            barWidth: '55%',
          },
        ],
      };
    }
    return {
      animation: false,
      tooltip: { trigger: 'axis', ...theme.tooltip },
      legend: { data: ['主力净流入'], textStyle: { color: theme.textColor, fontSize: 10 }, top: 0 },
      grid: { left: 50, right: 10, top: 28, bottom: 24 },
      xAxis: { type: 'category', data: computed.dates, ...theme.axis },
      yAxis: { type: 'value', name: '亿', nameTextStyle: { color: theme.labelColor, fontSize: 11 }, splitLine: theme.split, axisLabel: { color: theme.axisColor, fontSize: 11 } },
      series: [
        {
          name: '主力净流入',
          type: 'bar',
          data: computed.values.map((v) => ({
            value: v,
            itemStyle: { color: v >= 0 ? theme.theme.red : theme.theme.green, borderRadius: v >= 0 ? [3, 3, 0, 0] : [0, 0, 3, 3] },
          })),
          barWidth: '35%',
        },
      ],
    };
  }, [theme, computed, sectorView]);

  return (
    <>
      <div className="relative">
        <ReactECharts
          opts={{ renderer: "canvas" }}
          notMerge={true}
          lazyUpdate={false}
          style={{ height: 200, cursor: sectorView ? 'default' : 'pointer' }}
          option={option}
          onEvents={sectorView ? {} : { click: handleChartClick }}
        />
      </div>
      
      {/* 行业资金净流入排行（默认折叠）；数值为数据源接口原值，不臆断单位 */}
      {data.sectorFunds && (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setSectorFundsExpanded(!sectorFundsExpanded)}
            className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted"
          >
            <h4 className="text-xs font-semibold text-[var(--color-text-primary)] flex items-center gap-1.5">
              <span
                className="inline-block transition-transform duration-200"
                style={{ transform: sectorFundsExpanded ? 'rotate(90deg)' : 'rotate(0deg)' }}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                  <path d="M3 1.5L7 5L3 8.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </span>
              行业资金净流入排行
            </h4>
            <span className="text-[11px] text-[var(--color-text-tertiary)]">
              {sectorFundsExpanded
                ? `全行业合计: ${data.sectorFunds.total >= 0 ? '+' : ''}${data.sectorFunds.total.toFixed(2)} · 点击收起`
                : '点击展开'}
            </span>
          </button>
          {sectorFundsExpanded && (
            <div className="mt-2 space-y-2">
              <div>
                <div className="text-xs text-[var(--color-text-tertiary)] mb-1">净流入 TOP5</div>
                {data.sectorFunds.inflow.slice(0, 5).map((item: { name: string; amount: number; change: number }) => (
                  <div key={item.name} className="flex items-center justify-between py-1">
                    <span className="text-xs text-[var(--color-text-secondary)] w-20 truncate">{item.name}</span>
                    <div className="flex-1 mx-2 h-2 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#dc2626]"
                        style={{ width: `${Math.min(Math.abs(item.amount) / fundsScaleIn * 100, 100)}%` }}
                      />
                    </div>
                    <span className="text-xs font-medium w-14 text-right tabular-nums text-[#dc2626]">
                      +{item.amount.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
              <div>
                <div className="text-xs text-[var(--color-text-tertiary)] mb-1">净流出 TOP5</div>
                {data.sectorFunds.outflow.slice(0, 5).map((item: { name: string; amount: number; change: number }) => (
                  <div key={item.name} className="flex items-center justify-between py-1">
                    <span className="text-xs text-[var(--color-text-secondary)] w-20 truncate">{item.name}</span>
                    <div className="flex-1 mx-2 h-2 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#16a34a] ml-auto"
                        style={{ width: `${Math.min(Math.abs(item.amount) / fundsScaleOut * 100, 100)}%` }}
                      />
                    </div>
                    <span className="text-xs font-medium w-14 text-right tabular-nums text-[#16a34a]">
                      -{Math.abs(item.amount).toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
              <div className="mt-1 text-[11px] text-[var(--color-text-tertiary)] text-right">
                数据来源: {data.sectorFunds.source} · 数值为接口原值
              </div>
            </div>
          )}
        </div>
      )}

      {showModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0, 0, 0, 0.7)' }}
          onClick={() => setShowModal(false)}
        >
          <div
            className="w-full max-w-4xl max-h-[80vh] overflow-y-auto rounded-xl p-6"
            style={{ backgroundColor: theme.isDark ? '#1d1d1f' : '#ffffff', border: `1px solid ${theme.isDark ? '#424245' : '#d2d2d7'}` }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-bold" style={{ color: theme.textColor }}>
                龙虎榜 & 大宗交易明细{modalDate ? `（${modalDate}）` : ''}
              </h3>
              <button
                onClick={() => setShowModal(false)}
                className="text-2xl leading-none hover:opacity-70"
                style={{ color: theme.labelColor }}
              >
                ×
              </button>
            </div>
            
            {loading ? (
              <div className="text-center py-8" style={{ color: theme.labelColor }}>
                加载中...
              </div>
            ) : (
              <>
                {/* 龙虎榜数据 */}
                <div className="mb-6">
                  <h4 className="text-sm font-semibold mb-3 flex items-center gap-2" style={{ color: theme.textColor }}>
                    <span className="inline-block w-1 h-3 bg-primary rounded-sm" />
                    龙虎榜明细 ({lhbData.length} 只)
                  </h4>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr style={{ borderBottom: `1px solid ${theme.isDark ? '#424245' : '#d2d2d7'}` }}>
                          <th className="py-2 px-2 text-left" style={{ color: theme.labelColor }}>代码</th>
                          <th className="py-2 px-2 text-left" style={{ color: theme.labelColor }}>名称</th>
                          <th className="py-2 px-2 text-right" style={{ color: theme.labelColor }}>涨跌幅</th>
                          <th className="py-2 px-2 text-right" style={{ color: theme.labelColor }}>净买额 (亿)</th>
                          <th className="py-2 px-2 text-left" style={{ color: theme.labelColor }}>上榜原因</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(() => {
                          // 按股票代码去重，一只股票只展示一条记录
                          const seenCodes = new Set<string>();
                          const uniqueItems = lhbData.filter((item) => {
                            if (seenCodes.has(item.代码)) return false;
                            seenCodes.add(item.代码);
                            return true;
                          });
                          return uniqueItems.slice(0, 20).map((item, idx: number) => (
                          <tr key={idx} style={{ borderBottom: `1px solid ${theme.isDark ? '#2a2a2c' : '#f0f0f0'}` }}>
                            <td className="py-2 px-2" style={{ color: theme.textColor }}>{item.代码}</td>
                            <td className="py-2 px-2 font-medium" style={{ color: theme.textColor }}>
                              <div className="flex items-center gap-1.5">
                                <span>{item.名称}</span>
                                {item.三日上榜 && (
                                  <span className="px-1.5 py-0.5 rounded text-[11px] bg-primary/20 text-primary whitespace-nowrap">
                                    三日累计
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2 px-2 text-right" style={{ color: item.涨跌幅 >= 0 ? theme.theme.red : theme.theme.green }}>
                              {item.涨跌幅 >= 0 ? '+' : ''}{item.涨跌幅.toFixed(2)}%
                            </td>
                            <td className="py-2 px-2 text-right" style={{ color: item.龙虎榜净买额 >= 0 ? theme.theme.red : theme.theme.green }}>
                              {(item.龙虎榜净买额 / 100000000).toFixed(2)}
                            </td>
                            <td className="py-2 px-2 text-left" style={{ color: theme.labelColor }}>
                              <div className="flex flex-wrap gap-1">
                                {(item.上榜原因 || '').split(/、|，/).filter(Boolean).map((r: string, i: number) => (
                                  <span key={i} className="text-[11px] px-1.5 py-0.5 rounded whitespace-nowrap"
                                    style={{ background: theme.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)', color: theme.labelColor }}>
                                    {r}
                                  </span>
                                ))}
                              </div>
                            </td>
                          </tr>
                          ));
                        })()}
                      </tbody>
                    </table>
                  </div>
                </div>
                
                {/* 席位明细数据 */}
                {seatDetails.length > 0 && (
                  <div>
                    <h4 className="text-sm font-semibold mb-3 flex items-center gap-2" style={{ color: theme.textColor }}>
                      <span className="inline-block w-1 h-3 bg-primary rounded-sm" />
                      席位明细（{totalSeatDeals} 笔）
                    </h4>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr style={{ borderBottom: `1px solid ${theme.isDark ? '#424245' : '#d2d2d7'}` }}>
                            <th className="py-2 px-2 text-left" style={{ color: theme.labelColor }}>代码</th>
                            <th className="py-2 px-2 text-left" style={{ color: theme.labelColor }}>名称</th>
                            <th className="py-2 px-2 text-left" style={{ color: theme.labelColor }}>营业部名称</th>
                            <th className="py-2 px-2 text-right" style={{ color: theme.labelColor }}>买入 (万)</th>
                            <th className="py-2 px-2 text-right" style={{ color: theme.labelColor }}>卖出 (万)</th>
                            <th className="py-2 px-2 text-right" style={{ color: theme.labelColor }}>净额 (万)</th>
                            <th className="py-2 px-2 text-center" style={{ color: theme.labelColor }}>方向</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(() => {
                            // 按"股票代码+营业部名称"去重，确保同一股票下相同营业部只展示一条合并记录
                            const seenSeats = new Set<string>();
                            const uniqueSeats = seatDetails.filter((seat) => {
                              const key = `${seat.代码}_${seat.交易营业部名称}`;
                              if (seenSeats.has(key)) return false;
                              seenSeats.add(key);
                              return true;
                            });
                            return uniqueSeats.slice(0, 30).map((seat, idx: number) => (
                            <tr key={idx} style={{ borderBottom: `1px solid ${theme.isDark ? '#2a2a2c' : '#f0f0f0'}` }}>
                              <td className="py-2 px-2" style={{ color: theme.textColor }}>{seat.代码}</td>
                              <td className="py-2 px-2 font-medium" style={{ color: theme.textColor }}>{seat.名称}</td>
                              <td className="py-2 px-2 text-xs" style={{ color: theme.textColor }} title={seat.交易营业部名称}>
                                {seat.交易营业部名称}
                              </td>
                              <td className="py-2 px-2 text-right" style={{ color: theme.textColor }}>
                                {(seat.买入金额 / 10000).toFixed(0)}
                              </td>
                              <td className="py-2 px-2 text-right" style={{ color: theme.textColor }}>
                                {(seat.卖出金额 / 10000).toFixed(0)}
                              </td>
                              <td className="py-2 px-2 text-right" style={{ color: (seat.净额 || 0) >= 0 ? theme.theme.red : theme.theme.green }}>
                                {seat.净额 >= 0 ? '+' : ''}{(seat.净额 / 10000).toFixed(0)}
                              </td>
                              <td className="py-2 px-2 text-center" style={{ color: theme.labelColor }}>
                                <span className={`px-1.5 py-0.5 rounded text-[11px] ${
                                  seat.方向 === '买入'
                                    ? 'bg-red-500/15 text-red-500'
                                    : 'bg-green-500/15 text-green-500'
                                }`}>
                                  {seat.方向}
                                </span>
                              </td>
                            </tr>
                            ));
                          })()}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
                
                {/* 大宗交易数据 */}
                <div>
                  <h4 className="text-sm font-semibold mb-3 flex items-center gap-2" style={{ color: theme.textColor }}>
                    <span className="inline-block w-1 h-3 bg-primary rounded-sm" />
                    大宗交易明细 ({blockData.length} 条)
                  </h4>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr style={{ borderBottom: `1px solid ${theme.isDark ? '#424245' : '#d2d2d7'}` }}>
                          <th className="py-2 px-2 text-left" style={{ color: theme.labelColor }}>代码</th>
                          <th className="py-2 px-2 text-left" style={{ color: theme.labelColor }}>名称</th>
                          <th className="py-2 px-2 text-right" style={{ color: theme.labelColor }}>成交价</th>
                          <th className="py-2 px-2 text-right" style={{ color: theme.labelColor }}>收盘价</th>
                          <th className="py-2 px-2 text-right" style={{ color: theme.labelColor }}>涨跌幅</th>
                          <th className="py-2 px-2 text-right" style={{ color: theme.labelColor }}>溢折率</th>
                          <th className="py-2 px-2 text-right" style={{ color: theme.labelColor }}>成交量 (万)</th>
                          <th className="py-2 px-2 text-right" style={{ color: theme.labelColor }}>成交额 (万)</th>
                          <th className="py-2 px-2 text-left" style={{ color: theme.labelColor }}>买方营业部</th>
                          <th className="py-2 px-2 text-left" style={{ color: theme.labelColor }}>卖方营业部</th>
                        </tr>
                      </thead>
                      <tbody>
                        {blockData.slice(0, 30).map((item, idx: number) => (
                          <tr key={idx} style={{ borderBottom: `1px solid ${theme.isDark ? '#2a2a2c' : '#f0f0f0'}` }}>
                            <td className="py-2 px-2" style={{ color: theme.textColor }}>{item.证券代码}</td>
                            <td className="py-2 px-2 font-medium" style={{ color: theme.textColor }}>{item.证券简称}</td>
                            <td className="py-2 px-2 text-right font-mono" style={{ color: theme.textColor }}>{item.成交价?.toFixed(2)}</td>
                            <td className="py-2 px-2 text-right font-mono" style={{ color: theme.textColor }}>{item.收盘价?.toFixed(2)}</td>
                            <td className="py-2 px-2 text-right font-mono" style={{ color: (item.涨跌幅 ?? 0) >= 0 ? theme.theme.red : theme.theme.green }}>
                              {(item.涨跌幅 ?? 0) >= 0 ? '+' : ''}{item.涨跌幅?.toFixed(2)}%
                            </td>
                            <td className="py-2 px-2 text-right font-mono" style={{ color: (item.溢折率 ?? 0) >= 0 ? theme.theme.red : theme.theme.green }}>
                              {(item.溢折率 ?? 0) >= 0 ? '+' : ''}{item.溢折率?.toFixed(2)}%
                            </td>
                            <td className="py-2 px-2 text-right font-mono" style={{ color: theme.textColor }}>{item.成交量万股?.toFixed(2)}</td>
                            <td className="py-2 px-2 text-right font-mono font-semibold" style={{ color: theme.textColor }}>{item.成交额万元?.toFixed(2)}</td>
                            <td className="py-2 px-2 text-xs max-w-[160px]" style={{ color: theme.labelColor }} title={item.买方营业部}>{item.买方营业部}</td>
                            <td className="py-2 px-2 text-xs max-w-[160px]" style={{ color: theme.labelColor }} title={item.卖方营业部}>{item.卖方营业部}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {blockData.length > 30 && (
                    <p className="text-[11px] mt-2 text-center" style={{ color: theme.labelColor }}>
                      共 {blockData.length} 条，仅展示前 30 条
                    </p>
                  )}
                </div>
                
                {/* 风险提示 */}
                <div className="mt-4 pt-3" style={{ borderTop: `1px solid ${theme.isDark ? '#424245' : '#d2d2d7'}` }}>
                  <p className="text-[11px] leading-relaxed" style={{ color: theme.labelColor }}>
                    <strong>风险提示：</strong>龙虎榜复盘仅用作工作素材，不构成任何交易建议。数据来源于东方财富官方，净买额严格区分「当日单日净额」与「三日周期累计净额」，上榜原因与交易所公示保持一致。
                  </p>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
});

export const LimitsChart = memo(function LimitsChart({ data }: { data: ChartData }) {
  const theme = useChartTheme();
  const { limits } = data;

  const computed = useMemo(() => {
    // 先过滤非交易日
    const filtered = filterLimitsTradingDays(limits);
    // 只取最近 7 个交易日
    const len = filtered.dates.length;
    const start = Math.max(0, len - 7);
    const dates = filtered.dates.slice(start);
    const up = filtered.up.slice(start);
    const down = filtered.down.slice(start);
    const temps = filtered.temps.slice(start);

    const maxTemp = Math.max(...temps);
    const minTemp = Math.min(...temps);
    const padding = 10;
    const yMax = 100;
    const yMin = Math.floor((minTemp - padding) / 20) * 20;
    return {
      dates,
      up,
      down,
      temps,
      yMax,
      yMin,
    };
  }, [limits]);

  const option = useMemo(() => ({
    animation: false,
    tooltip: { trigger: 'axis', ...theme.tooltip },
    legend: [
      { data: ['涨停'], textStyle: { color: theme.textColor, fontSize: 11 }, top: 0, left: 50 },
      { data: ['跌停'], textStyle: { color: theme.textColor, fontSize: 11 }, top: 0, left: 110 },
      { data: ['情绪温度'], textStyle: { color: theme.textColor, fontSize: 11 }, top: 0, right: 50 },
    ],
    grid: { left: 40, right: 40, top: 28, bottom: 24 },
    xAxis: { type: 'category', data: computed.dates, ...theme.axis },
    yAxis: [
      { type: 'value', name: '只', nameLocation: 'end', nameGap: 8, nameTextStyle: { color: theme.labelColor, fontSize: 11 }, splitLine: theme.split, axisLabel: { color: theme.axisColor, fontSize: 11 } },
      {
        type: 'value',
        name: '温度',
        nameLocation: 'end',
        nameGap: 8,
        nameTextStyle: { color: theme.labelColor, fontSize: 11 },
        min: computed.yMin,
        max: computed.yMax,
        interval: 20,
        splitLine: { show: false },
        axisLabel: {
          color: theme.axisColor,
          fontSize: 11,
          formatter: (value: number) => (value > 0 ? `+${value}` : `${value}`),
        },
      },
    ],
    series: [
      { name: '涨停', type: 'bar', data: computed.up, itemStyle: { color: theme.theme.red, borderRadius: [3, 3, 0, 0] }, barWidth: '25%' },
      { name: '跌停', type: 'bar', data: computed.down, itemStyle: { color: theme.theme.green, borderRadius: [0, 0, 3, 3] }, barWidth: '25%' },
      {
        name: '情绪温度',
        type: 'line',
        yAxisIndex: 1,
        data: computed.temps,
        smooth: true,
        lineStyle: { color: theme.theme.yellow, width: 2, type: 'dashed' },
        itemStyle: { color: theme.theme.yellow },
        symbol: 'circle',
        symbolSize: 6,
      },
    ],
  }), [theme, computed]);

  return (
    <ReactECharts
      opts={{ renderer: "canvas" }}
      notMerge={true}
      lazyUpdate={false}
      style={{ height: 160 }}
      option={option}
    />
  );
});

/**
 * 横向条形图 —— `charts.match` 的语义在真实数据里是「指数涨跌幅」
 * （如 深证成指 1.59 / 创业板指 1.51 / 科创50 2.84），不是模板示例里的「涨跌家数」。
 *
 * 原实现把 x 轴写死 max:100 且 formatter 固定 '{value}%'，
 * 挂到真实数据上条形几乎看不见（1.59% 在 0~100 的轴上不足 2px）。
 * 这里按数据形态自适应：
 *   - 出现负值或小数 → 涨跌幅模式：红涨绿跌、带正负号、坐标轴按数据范围
 *   - 全为非负整数 → 占比/家数模式：沿用原配色与百分比轴
 */
export const MatchChart = memo(function MatchChart({ data }: { data: ChartData }) {
  const theme = useChartTheme();
  const { match } = data;

  const computed = useMemo(() => {
    const names = match?.names ?? [];
    const values = match?.values ?? [];
    if (names.length === 0 || values.length === 0) return null;

    const isChangeMode =
      values.some((v) => v < 0) || values.some((v) => !Number.isInteger(v));

    const absMax = Math.max(...values.map((v) => Math.abs(v)), 1);
    // 涨跌幅模式：坐标轴对称，0 轴居中，涨跌对比才直观
    const axisMax = isChangeMode ? +(absMax * 1.25).toFixed(2) : Math.max(100, absMax);

    return {
      names: [...names].reverse(),
      values: [...values].reverse(),
      isChangeMode,
      axisMax,
      axisMin: isChangeMode ? -axisMax : 0,
    };
  }, [match]);

  const option = useMemo(() => {
    if (!computed) return null;
    const { names, values, isChangeMode, axisMax, axisMin } = computed;

    return {
      animation: false,
      tooltip: {
        trigger: 'axis',
        ...theme.tooltip,
        formatter: (params: EChartsAxisParams) => {
          const item = params[0];
          const raw = Number(item?.value ?? 0);
          if (isChangeMode) {
            return `${item?.name}<br/>涨跌幅：${raw > 0 ? '+' : ''}${raw.toFixed(2)}%`;
          }
          return `${item?.name}<br/>${raw}`;
        },
      },
      grid: { left: 80, right: 48, top: 10, bottom: 24 },
      xAxis: {
        type: 'value',
        min: axisMin,
        max: axisMax,
        splitLine: theme.split,
        axisLabel: {
          color: theme.axisColor,
          fontSize: 10,
          formatter: isChangeMode ? '{value}%' : '{value}',
        },
      },
      yAxis: { type: 'category', data: names, ...theme.axis, axisLabel: { color: theme.textColor, fontSize: 10 } },
      series: [
        {
          type: 'bar',
          data: values.map((v) => ({
            value: v,
            itemStyle: {
              // 涨跌幅模式按方向着色；占比模式沿用原来的分档配色
              color: isChangeMode
                ? v >= 0
                  ? theme.theme.red
                  : theme.theme.green
                : v >= 80
                  ? theme.theme.red
                  : v >= 50
                    ? theme.theme.yellow
                    : theme.theme.green,
            },
          })),
          barWidth: '60%',
          label: {
            show: true,
            position: isChangeMode ? (v: unknown) => (Number(v) >= 0 ? 'right' : 'left') : 'right',
            color: theme.textColor,
            fontSize: 10,
            formatter: (p: { value: unknown }) => {
              const v = Number(p.value);
              return isChangeMode ? `${v > 0 ? '+' : ''}${v.toFixed(2)}%` : `${v}`;
            },
          },
        },
      ],
    };
  }, [theme, computed]);

  if (!option) return null;

  return (
    <ReactECharts
      opts={{ renderer: "canvas" }}
      notMerge={true}
      lazyUpdate={false}
      style={{ height: Math.max(120, (computed?.names.length ?? 0) * 34 + 40) }}
      option={option}
    />
  );
});

// 高标连板折线图
export const LadderChart = memo(function LadderChart({ data }: { data: ChartData }) {
  const theme = useChartTheme();
  const { ladderHistory } = data;

  const computed = useMemo(() => {
    if (!ladderHistory) return null;
    // 先过滤非交易日（周六/周日），再取最近 7 个交易日
    const filtered = filterLadderHistoryTradingDays(ladderHistory);
    const len = filtered.dates.length;
    const start = Math.max(0, len - 7);
    const dates = filtered.dates.slice(start);
    const heights = filtered.heights.slice(start);
    const stocks = filtered.stocks?.slice(start);
    const maxH = Math.max(...heights, 0);
    // 动态计算 yAxis max，向上取整到最近的 2 的倍数，并留 1-2 格余量
    const yMax = Math.ceil((maxH + 2) / 2) * 2;
    return {
      dates,
      heights,
      stocks,
      yMax,
    };
  }, [ladderHistory]);

  const option = useMemo(() => {
    if (!computed) return null;
    const stocks = computed.stocks;
    return {
      animation: false,
      tooltip: { trigger: 'axis', ...theme.tooltip, formatter: (params: EChartsAxisParams) => { const stockName = stocks?.[params[0].dataIndex ?? -1]; return `${params[0].name}<br/>最高连板：${params[0].value}板${stockName ? `<br/>${stockName}` : ''}`; } },
      grid: { left: 40, right: 20, top: 10, bottom: 24 },
      xAxis: { type: 'category', data: computed.dates, ...theme.axis },
      yAxis: { type: 'value', name: '板', nameTextStyle: { color: theme.labelColor, fontSize: 11 }, min: 0, max: computed.yMax, splitLine: theme.split, axisLabel: { color: theme.axisColor, fontSize: 11 } },
      series: [
        {
          type: 'line',
          data: computed.heights,
          lineStyle: { color: theme.theme.yellow, width: 2 },
          itemStyle: { color: theme.theme.yellow },
          symbol: 'circle',
          symbolSize: 6,
          label: {
            show: true,
            position: 'top',
            formatter: '{c}板',
            color: theme.theme.yellow,
            fontSize: 11,
            fontWeight: 'bold',
          },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0, y: 0, x2: 0, y2: 1,
              colorStops: [
                { offset: 0, color: hexToRgba(theme.theme.yellow, 0.3) },
                { offset: 1, color: hexToRgba(theme.theme.yellow, 0) },
              ],
            },
          },
        },
      ],
    };
  }, [theme, computed, data.ladderHistory?.stocks]);

  if (!computed) return null;

  return (
    <ReactECharts
      opts={{ renderer: "canvas" }}
      notMerge={true}
      lazyUpdate={false}
      style={{ height: 160 }}
      option={option!}
    />
  );
});

// 七指数涨跌幅对比图
interface IndexHistoryItem {
  date: string;
  open: number;
  close: number;
  high: number;
  low: number;
  volume?: number;
  amount?: number;
  change_pct?: number;
}

/**
 * /api/index-detail 返回的当日详情。
 * 上游字段名不统一，所以 change / amount / turnover 都留着兼容。
 */
interface IndexDetailData {
  open: number;
  close: number;
  high: number;
  low: number;
  volume?: number;
  amount?: number;
  turnover?: number;
  change?: number;
  change_pct?: number;
  date?: string;
}

export const IndexChangesChart = memo(function IndexChangesChart({ data, date, indexDetails }: { data: ChartData; date: string; indexDetails?: { name: string; open: number; close: number; high: number; low: number; volume: number; turnover: number; change: number; date?: string }[] }) {
  const theme = useChartTheme();
  const { indexChanges } = data;
  const [selectedIndex, setSelectedIndex] = useState<string | null>(null);
  const [selectedChange, setSelectedChange] = useState<number | null>(null);
  const [indexDetail, setIndexDetail] = useState<IndexDetailData | null>(null);
  const [indexHistory, setIndexHistory] = useState<IndexHistoryItem[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailSource, setDetailSource] = useState<'live' | null>(null);
  // 批量拉取的真实七指数行情
  const [liveIndices, setLiveIndices] = useState<{
    names: string[];
    changes: number[];
    details: { name: string; open: number; close: number; high: number; low: number; volume: number; turnover: number; change: number; date?: string }[];
  } | null>(null);
  const [liveLoading, setLiveLoading] = useState(true);
  const [liveFailed, setLiveFailed] = useState(false);

  // 组件加载时自动拉取当日七个指数真实行情
  useEffect(() => {
    let cancelled = false;
    const fetchBatch = async () => {
      try {
        const res = await fetch(
          `/api/index-detail/batch?date=${date}&_t=${Date.now()}`
        );
        const json = await res.json();
        if (!cancelled && json.success && json.names?.length > 0) {
          setLiveIndices({
            names: json.names,
            changes: json.changes,
            details: json.details || [],
          });
          setLiveFailed(false);
        } else if (!cancelled) {
          setLiveFailed(true);
        }
      } catch {
        if (!cancelled) setLiveFailed(true);
      } finally {
        if (!cancelled) setLiveLoading(false);
      }
    };
    fetchBatch();
    return () => { cancelled = true; };
  }, [date]);

  // 优先用真实行情，fallback 到日报硬编码数据
  const effectiveChanges = liveIndices || indexChanges;

  const computed = useMemo(() => {
    if (!effectiveChanges) return null;
    return {
      names: [...effectiveChanges.names].reverse(),
      changes: [...effectiveChanges.changes].reverse(),
    };
  }, [effectiveChanges]);

  const fetchIndexDetail = async (indexName: string, indexChange: number) => {
    setDetailLoading(true);
    setDetailError(null);
    setIndexDetail(null);
    setIndexHistory([]);
    setDetailSource(null);
    try {
      const res = await fetch(
        `/api/index-detail?index=${encodeURIComponent(indexName)}&date=${date}&indexChange=${indexChange.toFixed(2)}&force=1&_t=${Date.now()}`
      );
      const json = await res.json();
      if (json.success) {
        setIndexDetail(json.data);
        if (json.history && Array.isArray(json.history)) {
          setIndexHistory(json.history);
        }
        setDetailSource('live');
      } else {
        setDetailError('接口暂未返回真实行情');
      }
    } catch (e) {
      setDetailError('接口暂未返回真实行情');
    } finally {
      setDetailLoading(false);
    }
  };

  const onEvents = useMemo(() => ({
    click: (params: EChartsParams) => {
      if (params.componentType !== 'series') return;
      const indexName = params.name ?? "";
      if (!indexName) return;
      const idx = computed?.names.indexOf(indexName) ?? -1;
      const change = idx >= 0 && computed ? computed.changes[idx] : 0;
      setSelectedIndex(indexName);
      setSelectedChange(change ?? 0);
      fetchIndexDetail(indexName, change ?? 0);
    },
  }), [computed, date]);

  const option = useMemo(() => {
    if (!computed) return null;
    return {
      animation: false,
      tooltip: {
        trigger: 'axis',
        ...theme.tooltip,
        formatter: (params: EChartsAxisParams) => {
          const item = params[0];
          const value = Number(item.value ?? 0);
          return `${item.name}<br/>涨跌幅: ${value >= 0 ? '+' : ''}${value.toFixed(2)}%<br/><span style="opacity:.6;font-size:11px">点击查看详情</span>`;
        },
      },
      grid: { left: 70, right: 50, top: 10, bottom: 24 },
      xAxis: {
        type: 'value',
        splitLine: theme.split,
        axisLabel: {
          color: theme.axisColor,
          fontSize: 10,
          formatter: (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(1)}%`,
        },
      },
      yAxis: {
        type: 'category',
        data: computed.names,
        ...theme.axis,
        axisLabel: { color: theme.textColor, fontSize: 11, cursor: 'pointer' },
      },
      series: [
        {
          type: 'bar',
          data: computed.changes.map((v) => ({
            value: v,
            itemStyle: {
              color: v >= 0 ? theme.theme.red : theme.theme.green,
              borderRadius: v >= 0 ? [0, 3, 3, 0] : [3, 0, 0, 3],
              cursor: 'pointer',
            },
            label: {
              show: true,
              position: 'right',
              color: v >= 0 ? theme.theme.red : theme.theme.green,
              fontSize: 11,
              fontWeight: 'bold',
              formatter: () => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`,
            },
          })),
          barWidth: '55%',
          label: { show: false },
        },
      ],
    };
  }, [theme, computed]);

  if (!computed || !option) return null;

  return (
    <>
      <div className="relative">
        {liveLoading && (
          <div className="absolute top-1 right-1 z-10 flex items-center gap-1 text-[11px] text-text-muted">
            <span className="inline-block w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
            实时行情加载中
          </div>
        )}
        {!liveLoading && liveIndices && !liveFailed && (
          <div className="absolute top-1 right-1 z-10 flex items-center gap-1 text-[11px] text-emerald-500">
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-500" />
            实时行情 · AKShare
          </div>
        )}
        {!liveLoading && liveFailed && indexChanges && (
          <div className="absolute top-1 right-1 z-10 flex items-center gap-1 text-[11px] text-text-muted">
            <span className="inline-block w-2 h-2 rounded-full bg-gray-400" />
            日报数据
          </div>
        )}
      <ReactECharts
        opts={{ renderer: "canvas" }}
        notMerge={true}
        lazyUpdate={false}
        style={{ height: 160, cursor: 'pointer' }}
        option={option}
        onEvents={onEvents}
      />
      </div>

      {/* 指数详情弹窗 */}
      {selectedIndex && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
          onClick={() => setSelectedIndex(null)}
        >
          <div
            className="w-[480px] max-w-[90vw] rounded-xl border border-white/10 bg-[#16181d] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div
                  className={`text-base font-bold ${
                    (selectedChange ?? 0) >= 0 ? 'text-[#dc2626]' : 'text-[#16a34a]'
                  }`}
                >
                  {selectedIndex}
                </div>
                <div
                  className={`text-sm font-semibold ${
                    (selectedChange ?? 0) >= 0 ? 'text-[#dc2626]' : 'text-[#16a34a]'
                  }`}
                >
                  {(selectedChange ?? 0) >= 0 ? '+' : ''}
                  {(selectedChange ?? 0).toFixed(2)}%
                </div>
              </div>
              <button
                className="text-gray-500 hover:text-gray-300 text-sm"
                onClick={() => setSelectedIndex(null)}
              >
                ✕
              </button>
            </div>

            {detailLoading && (
              <div className="py-8 text-center text-sm text-gray-400">加载中...</div>
            )}

            {detailError && !detailLoading && (
              <div className="py-10 text-center space-y-3">
                <div className="text-2xl">📡</div>
                <div className="text-base text-gray-200 font-medium">接口暂未返回真实行情</div>
                <div className="text-[11px] text-gray-500">
                  请稍后再试，或检查网络连接
                </div>
              </div>
            )}

            {indexDetail && !detailLoading && !detailError && (
              <div className="space-y-4">
                {/* 当日详情 - 双列4行布局 */}
                <div className="grid grid-cols-2 gap-1.5">
                  {(() => {
                    const changeVal = indexDetail.change ?? indexDetail.change_pct ?? 0;
                    const volVal = indexDetail.volume;
                    const amtVal = indexDetail.amount ?? indexDetail.turnover;
                    const dateVal = indexDetail.date || date || '—';
                    const fields: [string, string | number, string][] = [
                      ['开盘点位', indexDetail.open, 'num'],
                      ['收盘点位', indexDetail.close, 'num'],
                      ['最高价', indexDetail.high, 'num'],
                      ['最低价', indexDetail.low, 'num'],
                      ['涨跌幅', `${changeVal >= 0 ? '+' : ''}${changeVal.toFixed(2)}%`, 'change'],
                      ['交易日期', dateVal, 'text'],
                    ];
                    return fields.map(([label, value, type]) => (
                      <div
                        key={label as string}
                        className="flex items-center justify-between rounded-md bg-white/[0.06] px-3 py-2"
                      >
                        <span className="text-gray-400 text-[11px]">{label}</span>
                        <span
                          className={`font-mono font-semibold text-[11px] ${
                            type === 'change'
                              ? (changeVal >= 0 ? 'text-[#dc2626]' : 'text-[#16a34a]')
                              : 'text-gray-200'
                          }`}
                        >
                          {type === 'num' && typeof value === 'number' ? value.toFixed(2) : value}
                        </span>
                      </div>
                    ));
                  })()}
                </div>

                {/* 近5日历史数据 */}
                {indexHistory && indexHistory.length > 0 && (
                  <div className="border-t border-white/5 pt-3">
                    <div className="text-[11px] text-gray-400 mb-2 font-medium">最近5个交易日</div>
                    <div className="space-y-1">
                      {/* 表头 */}
                      <div className="grid grid-cols-7 gap-1 text-[11px] text-gray-500 px-1 pb-1 border-b border-white/5">
                        <span className="text-left">日期</span>
                        <span className="text-right">开盘</span>
                        <span className="text-right">收盘</span>
                        <span className="text-right">最高</span>
                        <span className="text-right">最低</span>
                        <span className="text-right">涨跌</span>
                      </div>
                      {/* 数据行 */}
                      {indexHistory.map((h, i) => {
                        const chg = h.change_pct ?? 0;
                        return (
                          <div key={i} className="grid grid-cols-6 gap-1 text-[11px] px-1 py-1 font-mono">
                            <span className="text-left text-gray-300">{h.date.slice(5)}</span>
                            <span className="text-right text-gray-300">{h.open.toFixed(0)}</span>
                            <span className={`text-right font-medium ${chg >= 0 ? 'text-[#dc2626]' : 'text-[#16a34a]'}`}>{h.close.toFixed(0)}</span>
                            <span className="text-right text-gray-300">{h.high.toFixed(0)}</span>
                            <span className="text-right text-gray-300">{h.low.toFixed(0)}</span>
                            <span className={`text-right ${chg >= 0 ? 'text-[#dc2626]' : 'text-[#16a34a]'}`}>
                              {chg >= 0 ? '+' : ''}{chg.toFixed(2)}%
                            </span>
                          </div>
                        );
                      })}
                      {/* 近5日累计涨跌幅 */}
                      <div className="flex items-center justify-between mt-2 pt-2 border-t border-white/5 px-1">
                        <span className="text-[11px] text-gray-400">近5日累计涨跌幅</span>
                        <span className={`text-[11px] font-mono font-bold ${calc5dChange(indexHistory) >= 0 ? 'text-[#dc2626]' : 'text-[#16a34a]'}`}>
                          {calc5dChange(indexHistory) >= 0 ? '+' : ''}{calc5dChange(indexHistory).toFixed(2)}%
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="mt-4 pt-3 border-t border-white/5 text-center text-[11px] text-gray-500">
              数据源：东方财富-AKShare
            </div>
          </div>
        </div>
      )}
    </>
  );
});
