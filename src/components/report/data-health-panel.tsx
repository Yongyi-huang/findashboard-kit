'use client';

import { useEffect, useState } from 'react';
import type { HealthItem, HealthLevel } from '@/lib/health';
import { worstLevel } from '@/lib/health';
import { SectionCard } from '@/components/ui/section-card';

/**
 * 数据健康度面板 —— 把静默失败变成可见。
 *
 * 现状问题：`fundNote` 里写着「主力资金数据未采集（东财 push2 限流）」，
 * 但页面不渲染 fundNote，用户看到一张完整的日报，不知道哪些数字是缺的。
 *
 * 两类检查：
 *   - 字段级：服务端 checkReportHealth() 算好传进来（图表空序列、缺可选区块、v2 因子缺失）
 *   - 接口级：这里运行时探测页面实际依赖的接口，
 *     注意 HTTP 200 不代表成功 —— stock-quote / ai-chat 失败时也返回 200，
 *     必须看 body 里的 success 字段。
 */

interface Probe {
  id: string;
  label: string;
  url: string;
  /** 从响应体里判断是否真的成功 */
  ok: (body: unknown) => boolean;
  hint: string;
}

const PROBES: Probe[] = [
  {
    id: 'sector-bias',
    label: '板块 60 日 BIAS',
    url: '/api/sector-bias',
    ok: (body) => isRecord(body) && body.success === true && Array.isArray(body.data) && body.data.length > 0,
    hint: '异常信号板块依赖此接口',
  },
  {
    id: 'cls-telegraph',
    label: '财联社电报',
    url: '/api/cls-telegraph?limit=1',
    ok: (body) => isRecord(body) && body.success === true,
    hint: '当日讯息区依赖此接口',
  },
  {
    id: 'cls-hotspots',
    label: '财联社热点',
    url: '/api/cls-hotspots?limit=1',
    ok: (body) => isRecord(body) && body.success === true,
    hint: '全球热点区依赖此接口',
  },
  {
    id: 'golden-stocks',
    label: '月度金股',
    url: '/api/golden-stocks',
    ok: (body) => isRecord(body) && Array.isArray(body.data) && body.data.length > 0,
    hint: '机构观点区依赖此接口',
  },
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

const LEVEL_META: Record<HealthLevel, { dot: string; text: string; label: string }> = {
  ok: { dot: 'bg-success', text: 'text-text-caption', label: '正常' },
  warn: { dot: 'bg-warning', text: 'text-warning', label: '有缺失' },
  fail: { dot: 'bg-danger', text: 'text-danger', label: '异常' },
};

export function DataHealthPanel({
  items,
  file,
}: {
  items: HealthItem[];
  /** data/reports/YYYY-MM-DD.json */
  file: string;
}) {
  const [open, setOpen] = useState(false);
  const [apiItems, setApiItems] = useState<HealthItem[] | null>(null);
  const [probing, setProbing] = useState(false);

  // 接口探测只在用户展开时跑 —— 折叠区默认不打扰，也不给页面加四个请求
  useEffect(() => {
    if (!open || apiItems !== null) return;

    let cancelled = false;
    setProbing(true);

    Promise.all(
      PROBES.map(async (probe): Promise<HealthItem> => {
        try {
          const res = await fetch(probe.url);
          const body: unknown = await res.json();
          const ok = probe.ok(body);
          return {
            id: `api-${probe.id}`,
            label: probe.label,
            level: ok ? 'ok' : 'warn',
            detail: ok ? '接口正常' : `接口返回失败（HTTP ${res.status}）`,
            hint: probe.hint,
          };
        } catch (error) {
          return {
            id: `api-${probe.id}`,
            label: probe.label,
            level: 'fail',
            detail: error instanceof Error ? error.message : '请求失败',
            hint: probe.hint,
          };
        }
      }),
    ).then((results) => {
      if (!cancelled) {
        setApiItems(results);
        setProbing(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [open, apiItems]);

  const all = [...items, ...(apiItems ?? [])];
  const level = worstLevel(all);
  const meta = LEVEL_META[level];
  const problemCount = all.filter((i) => i.level !== 'ok').length;

  return (
    <SectionCard>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <div className="flex items-center gap-2">
          <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} aria-hidden />
          <span className="text-[15px] font-semibold text-text-secondary">数据健康度</span>
          <span className={`text-[11px] ${meta.text}`}>
            {level === 'ok'
              ? '全部就绪'
              : `${problemCount} 项缺失${apiItems === null ? '（点开检测接口）' : ''}`}
          </span>
        </div>
        <span className="shrink-0 text-[11px] text-text-caption">{open ? '收起 ▲' : '展开 ▼'}</span>
      </button>

      {open && (
        <div className="mt-3 space-y-1.5">
          <div className="text-[11px] text-text-caption">
            数据文件：<code className="font-mono">{file}</code>
          </div>

          <div className="text-[11px] font-medium text-text-secondary">字段完整性</div>
          {items.map((item) => (
            <HealthRow key={item.id} item={item} />
          ))}

          <div className="pt-2 text-[11px] font-medium text-text-secondary">
            实时接口{probing ? '（检测中…）' : ''}
          </div>
          {apiItems === null && !probing ? (
            <div className="py-2 text-[11px] text-text-muted">展开后自动检测</div>
          ) : (
            apiItems?.map((item) => <HealthRow key={item.id} item={item} />)
          )}

          <p className="pt-2 text-[11px] leading-relaxed text-text-caption">
            缺失项不影响页面渲染，但相关图表会留空。情绪温度在 v2 因子缺失时会自动降低置信度，
            低于 100% 时不应作为仓位依据。
          </p>
        </div>
      )}
    </SectionCard>
  );
}

function HealthRow({ item }: { item: HealthItem }) {
  const meta = LEVEL_META[item.level];
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border/50 bg-muted/30 px-2.5 py-1.5">
      <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${meta.dot}`} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="text-[12px] font-medium text-text-secondary">{item.label}</span>
          <span className={`text-[10.5px] ${meta.text}`}>{meta.label}</span>
        </div>
        <div className="text-[11px] leading-snug text-text-muted">{item.detail}</div>
        {item.hint && item.level !== 'ok' ? (
          <div className="mt-0.5 text-[10.5px] text-text-caption">{item.hint}</div>
        ) : null}
      </div>
    </div>
  );
}
