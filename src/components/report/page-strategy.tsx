'use client';

import type { ReportData } from '@/lib/types';
import { dashboardConfig } from '@/config/dashboard.config';
import { SectionCard, SectionTitle } from '@/components/ui/section-card';
import { IntradaySectorsChart, SectorChart, FundsChart, IndexChangesChart } from './charts';

interface Props {
  data: ReportData;
  section?: 'signals';
}

export function PageStrategy({ data, section }: Props) {
  if (section === 'signals') {
    return (
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <SectionCard>
          <SectionTitle>盘中异动板块</SectionTitle>
          <IntradaySectorsChart data={data.charts} />
        </SectionCard>
        <SectionCard>
          <SectionTitle>板块涨跌排行</SectionTitle>
          <SectorChart data={data.charts} />
        </SectionCard>
        <SectionCard>
          <SectionTitle>行业主力资金流向</SectionTitle>
          <div className="mb-2 text-[11px] text-text-caption">
            今日行业净流入横截面 · 同花顺行业资金流口径 · 收盘后截面
          </div>
          <FundsChart data={data.charts} />
        </SectionCard>
        <SectionCard>
          <SectionTitle>七指数当日涨跌幅对比</SectionTitle>
          <IndexChangesChart data={data.charts} date={data.date} indexDetails={data.charts.indexChanges?.details} />
        </SectionCard>
      </div>
    );
  }

  // Default: footer
  return (
    <div className="text-center py-4 text-[11px] text-text-muted">
      {dashboardConfig.site.name} · {data.dateLabel} · {dashboardConfig.site.disclaimer}
    </div>
  );
}
