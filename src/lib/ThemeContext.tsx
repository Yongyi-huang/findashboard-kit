'use client';

import { createContext, useContext, useEffect, useState, useMemo, type ReactNode } from 'react';
import { getChartTheme, createTooltipConfig, createAxisConfig, type ChartThemeConfig } from '@/lib/chartTheme';

interface ThemeContextValue {
  isDark: boolean;
  theme: ChartThemeConfig;
  tooltip: ReturnType<typeof createTooltipConfig>;
  axis: ReturnType<typeof createAxisConfig>;
  split: { lineStyle: { color: string } };
  textColor: string;
  axisColor: string;
  labelColor: string;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [isDark, setIsDark] = useState(true);
  // 图表主题要从 CSS 变量读色（getComputedStyle 只能在浏览器跑），
  // 所以首帧必须用纯 fallback，真实值由 effect 同步 —— 否则服务端与客户端
  // 首帧输出不同，违反 AGENTS.md「Hydration 防范」第 1 条。
  const [theme, setTheme] = useState<ChartThemeConfig>(() => getChartTheme(true, false));

  useEffect(() => {
    const syncTheme = () => {
      const root = document.documentElement;
      const dark = root.classList.contains('dark');
      setIsDark(dark);
      setTheme(getChartTheme(dark, true));
    };

    syncTheme();

    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    return () => observer.disconnect();
  }, []);

  const value = useMemo<ThemeContextValue>(() => ({
    isDark,
    theme,
    tooltip: createTooltipConfig(theme),
    axis: createAxisConfig(theme),
    split: { lineStyle: { color: theme.grid } },
    textColor: theme.text,
    axisColor: theme.axis,
    labelColor: theme.axis,
  }), [isDark, theme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useChartTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useChartTheme must be used within a ThemeProvider');
  }
  return context;
}
