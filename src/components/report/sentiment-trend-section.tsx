'use client';

import { useMemo, useState } from 'react';
import ReactECharts from 'echarts-for-react';
import { useChartTheme } from '@/lib/ThemeContext';
import type { HistoryPoint } from '@/lib/history';
import { calculatePercentile, PERCENTILE_MIN_SAMPLES } from '@/lib/temperature';
import { SectionCard, SectionTitle } from '@/components/ui/section-card';

/**
 * 多日情绪走势 —— 把「只能看今天」变成「能看趋势」。
 *
 * 温度口径：与页面温度计完全一致（v2 六因子，-100~+100），由服务端
 * aggregateHistory() 用 resolveTemperature() 逐日重算。
 * 不用 charts.limits.temps —— 那是 v1 四因子口径（0~100），
 * 和温度计放同一条曲线上会让人以为读数错了。
 *
 * 分位标注：calculatePercentile 要求至少 20 个样本，目前只有 10 份日报，
 * 样本不足时如实显示「样本不足」而不是给一个假的百分位。
 */
export function SentimentTrendSection({
  points,
  currentDate,
}: {
  points: HistoryPoint[];
  /** 当前查看的日期，用来高亮定位 */
  currentDate: string;
}) {
  const theme = useChartTheme();
  const [range, setRange] = useState<10 | 20 | 0>(20);

  const visible = useMemo(() => {
    if (range === 0) return points;
    return points.slice(-range);
  }, [points, range]);

  const current = useMemo(
    () => points.find((p) => p.date === currentDate) ?? points[points.length - 1],
    [points, currentDate],
  );

  // 分位用全部样本算，不用当前显示窗口 —— 窗口是给人看的，样本是给统计用的
  const percentile = useMemo(() => {
    if (!current) return null;
    const history = points.filter((p) => p.date !== current.date).map((p) => p.temp);
    return calculatePercentile(current.temp, history);
  }, [points, current]);

  const option = useMemo(() => {
    if (visible.length === 0) return null;
    const temps = visible.map((p) => p.temp);
    const absMax = Math.max(...temps.map(Math.abs), 40);

    return {
      animation: false,
      tooltip: {
        trigger: 'axis',
        ...theme.tooltip,
        formatter: (params: Array<{ dataIndex: number }>) => {
          const p = visible[params[0]?.dataIndex ?? 0];
          if (!p) return '';
          return [
            `${p.date}（${p.level}）`,
            `情绪温度：${p.temp > 0 ? '+' : ''}${p.temp}°`,
            `涨停 ${p.limitUp} / 跌停 ${p.limitDown}`,
            `最高连板 ${p.maxBoard} 板`,
            p.mainTitle ? `「${p.mainTitle}」` : '',
          ]
            .filter(Boolean)
            .join('<br/>');
        },
      },
      legend: [
        { data: ['涨停'], textStyle: { color: theme.textColor, fontSize: 11 }, top: 0, left: 44 },
        { data: ['跌停'], textStyle: { color: theme.textColor, fontSize: 11 }, top: 0, left: 104 },
        { data: ['情绪温度'], textStyle: { color: theme.textColor, fontSize: 11 }, top: 0, right: 44 },
      ],
      grid: { left: 44, right: 44, top: 30, bottom: 26 },
      xAxis: {
        type: 'category',
        data: visible.map((p) => p.short),
        ...theme.axis,
        axisLabel: { color: theme.axisColor, fontSize: 10 },
      },
      yAxis: [
        {
          type: 'value',
          name: '只',
          nameTextStyle: { color: theme.labelColor, fontSize: 10 },
          splitLine: theme.split,
          axisLabel: { color: theme.axisColor, fontSize: 10 },
        },
        {
          type: 'value',
          name: '温度°',
          nameTextStyle: { color: theme.labelColor, fontSize: 10 },
          min: -Math.ceil(absMax / 20) * 20,
          max: Math.ceil(absMax / 20) * 20,
          interval: 20,
          splitLine: { show: false },
          axisLabel: {
            color: theme.axisColor,
            fontSize: 10,
            formatter: (v: number) => (v > 0 ? `+${v}` : `${v}`),
          },
        },
      ],
      series: [
        {
          name: '涨停',
          type: 'bar',
          data: visible.map((p) => p.limitUp),
          itemStyle: { color: theme.theme.red, borderRadius: [3, 3, 0, 0] },
          barWidth: '28%',
        },
        {
          name: '跌停',
          type: 'bar',
          data: visible.map((p) => -p.limitDown),
          itemStyle: { color: theme.theme.green, borderRadius: [0, 0, 3, 3] },
          barWidth: '28%',
        },
        {
          name: '情绪温度',
          type: 'line',
          yAxisIndex: 1,
          data: temps,
          smooth: true,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { color: theme.theme.yellow, width: 2.5 },
          itemStyle: {
            // 当前查看的那天用实心大点标出来
            color: (p: { dataIndex: number }) =>
              visible[p.dataIndex]?.date === currentDate
                ? theme.theme.yellow
                : theme.theme.blue,
            borderColor: theme.theme.yellow,
            borderWidth: (p: { dataIndex: number }) =>
              visible[p.dataIndex]?.date === currentDate ? 2 : 0,
          },
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { type: 'dashed', width: 1 },
            data: [
              { yAxis: 0, lineStyle: { color: theme.axisColor }, label: { show: false } },
              {
                yAxis: 60,
                lineStyle: { color: theme.theme.red },
                label: { formatter: '过热 +60°', color: theme.theme.red, fontSize: 10, position: 'insideEndTop' },
              },
              {
                yAxis: -40,
                lineStyle: { color: theme.theme.blue },
                label: { formatter: '次冰 -40°', color: theme.theme.blue, fontSize: 10, position: 'insideEndBottom' },
              },
            ],
          },
        },
      ],
    };
  }, [theme, visible, currentDate]);

  if (!option || visible.length < 2) return null;

  return (
    <SectionCard>
      <SectionTitle
        extra={
          <div className="flex items-center gap-1">
            {([10, 20, 0] as const).map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setRange(n)}
                className={`rounded px-1.5 py-0.5 text-[10.5px] transition-colors ${
                  range === n
                    ? 'bg-primary/12 text-primary'
                    : 'text-text-caption hover:text-text-secondary'
                }`}
              >
                {n === 0 ? '全部' : `近${n}日`}
              </button>
            ))}
          </div>
        }
      >
        情绪温度与涨跌停 · 多日走势
      </SectionTitle>

      <ReactECharts
        opts={{ renderer: 'canvas' }}
        notMerge={true}
        lazyUpdate={false}
        style={{ height: 220 }}
        option={option}
      />

      {/* 分位标注：样本不足时直说，不给假数字 */}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-text-caption">
        <span>
          共 <span className="font-data font-semibold text-text-secondary">{points.length}</span> 个交易日样本
        </span>
        {percentile?.available && percentile.value !== null ? (
          <span>
            当前温度处于历史{' '}
            <span className="font-data font-semibold text-warning">
              {(percentile.value * 100).toFixed(0)}%
            </span>{' '}
            分位（近 {percentile.window} 日）
          </span>
        ) : (
          <span className="text-text-muted">
            历史分位不可用：{percentile?.reason ?? `样本少于 ${PERCENTILE_MIN_SAMPLES} 个交易日`}
          </span>
        )}
        <span className="text-text-muted">温度口径与上方温度计一致（v2 六因子）</span>
      </div>
    </SectionCard>
  );
}
