/**
 * 统一图表主题配置。
 *
 * 之前这里独立硬编码一套红绿蓝黄（#dc2626 / #16a34a / #f59e0b / #2563eb），
 * 与 globals.css 的涨跌色（浅色 #ff3b30 / #34c759）不是同一套 ——
 * 同一个「涨」在图表和文字里是两个红。
 *
 * 现在改为从 CSS 变量读取，图表与页面永远同步：
 * 改 globals.css 的 --up / --down / --primary，图表自动跟着变。
 * 读取不到（SSR / 变量未定义）时回落到下面的 fallback 常量。
 */

export interface ChartThemeConfig {
  background: string;
  text: string;
  axis: string;
  grid: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  purple: string;
  tooltipBg: string;
  tooltipBorder: string;
}

/** 变量读取失败时的兜底值（与 globals.css 的 :root 保持一致） */
const FALLBACK_LIGHT: ChartThemeConfig = {
  background: '#ffffff',
  text: '#111827',
  axis: '#6b7280',
  grid: '#e5e7eb',
  red: '#ff3b30',
  green: '#34c759',
  yellow: '#ff9500',
  blue: '#06c',
  purple: '#af52de',
  tooltipBg: '#ffffff',
  tooltipBorder: '#e5e7eb',
};

const FALLBACK_DARK: ChartThemeConfig = {
  background: '#1c1c1e',
  text: '#f5f5f7',
  axis: '#8e8e93',
  grid: '#38383a',
  red: '#ff453a',
  green: '#30d158',
  yellow: '#f59e0b',
  blue: '#3b82f6',
  purple: '#bf5af2',
  tooltipBg: '#2c2c2e',
  tooltipBorder: '#38383a',
};

/**
 * 从 :root / .dark 读取语义变量。
 * 只在浏览器端调用；SSR 阶段由调用方走 fallback。
 */
function readCssVar(name: string): string | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return raw || null;
}

/**
 * @param isDark 当前是否深色
 * @param readFromDom 是否从 DOM 读 CSS 变量。
 *   首帧（SSR + 客户端首次渲染）必须传 false —— 两者输出必须完全一致，
 *   否则 hydration mismatch。真实色值由 useEffect 同步后再传 true。
 */
export function getChartTheme(isDark: boolean, readFromDom = false): ChartThemeConfig {
  const fallback = isDark ? FALLBACK_DARK : FALLBACK_LIGHT;
  const pick = (cssVar: string, fallbackValue: string) =>
    readFromDom ? (readCssVar(cssVar) ?? fallbackValue) : fallbackValue;

  return {
    background: pick('--surface-secondary', fallback.background),
    text: pick('--text-primary', fallback.text),
    axis: pick('--text-caption', fallback.axis),
    grid: pick('--border', fallback.grid),
    red: pick('--up', fallback.red),
    green: pick('--down', fallback.green),
    yellow: pick('--warning', fallback.yellow),
    blue: pick('--primary', fallback.blue),
    purple: fallback.purple,
    tooltipBg: pick('--surface-secondary', fallback.tooltipBg),
    tooltipBorder: pick('--border', fallback.tooltipBorder),
  };
}

/**
 * 创建 ECharts tooltip 配置
 */
export function createTooltipConfig(theme: ChartThemeConfig) {
  return {
    backgroundColor: theme.tooltipBg,
    borderColor: theme.tooltipBorder,
    textStyle: { color: theme.text },
  };
}

/**
 * 创建 ECharts 坐标轴配置
 */
export function createAxisConfig(theme: ChartThemeConfig) {
  return {
    axisLine: { lineStyle: { color: theme.grid } },
    axisLabel: { color: theme.axis },
    splitLine: { lineStyle: { color: theme.grid, type: 'dashed' as const } },
  };
}
