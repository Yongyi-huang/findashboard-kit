'use client';

import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { toast } from 'sonner';
import { useWatchlist } from '@/hooks/use-watchlist';
import { SectionCard, SectionTitle } from '@/components/ui/section-card';

/**
 * 自选面板 —— 集中看自选股当日行情。
 *
 * 行情走 /api/stock-quote/realtime（连板表已经在用同一个接口），
 * 失败时如实显示「加载失败」，不给假价格。
 *
 * 清单 2.4(1) 保留后的优化项（只改这个面板，不触碰其他模块）：
 *   - 备份：导出 / 导入（JSON 合并导入，只增不删）
 *   - 行情：失败或想重试时，点「刷新」重新拉取
 */

interface Quote {
  price?: number;
  change_pct?: number;
}

export function WatchlistSection() {
  const { stocks, sectors, hydrated, toggleStock, toggleSector, importLists, clear } =
    useWatchlist();
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState('');
  /** 自增触发行情重新拉取（手动刷新） */
  const [refreshKey, setRefreshKey] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!hydrated || stocks.length === 0) {
      setQuotes({});
      setFailed(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setFailed(false);

    fetch(`/api/stock-quote/realtime?names=${encodeURIComponent(stocks.join(','))}`)
      .then((r) => r.json())
      .then((res: { byName?: Record<string, Quote> }) => {
        if (cancelled) return;
        setQuotes(res?.byName ?? {});
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [stocks, hydrated, refreshKey]);

  const addDraft = () => {
    const name = draft.trim();
    if (!name) return;
    if (stocks.includes(name)) {
      toast.info(`${name} 已在自选里`);
      return;
    }
    toggleStock(name);
    setDraft('');
  };

  /** 手动刷新行情：自增 key 触发上面的 effect 重新拉取 */
  const handleRefresh = () => {
    setRefreshKey((k) => k + 1);
  };

  /** 导出备份：只导出自选名单（不含行情），存到浏览器下载目录 */
  const handleExport = () => {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      stocks,
      sectors,
    };
    const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `自选与关注_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success('已导出自选备份');
  };

  /** 导入备份：校验后合并进当前自选（只增不删） */
  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // 清空 value，允许再次选择同一个文件
    event.target.value = '';
    if (!file) return;
    if (file.size > 1024 * 1024) {
      toast.error('文件太大，不是自选备份');
      return;
    }
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        toast.error('备份文件格式不对：应为 JSON 对象');
        return;
      }
      const backup = parsed as { stocks?: unknown; sectors?: unknown };
      if (!Array.isArray(backup.stocks) && !Array.isArray(backup.sectors)) {
        toast.error('备份文件里没有 stocks / sectors 名单');
        return;
      }
      const { addedStocks, addedSectors } = importLists(backup);
      if (addedStocks + addedSectors === 0) {
        toast.info('备份里的名单已全部在自选中，没有新增');
      } else {
        toast.success(`已导入：新增 ${addedStocks} 只股票、${addedSectors} 个板块`);
      }
    } catch {
      toast.error('读取失败：不是有效的 JSON 备份文件');
    }
  };

  /** 导入用的隐藏文件选择框：空态与非空态都要能用 */
  const importInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept=".json,application/json"
      className="hidden"
      onChange={handleImportFile}
    />
  );

  // hydrated 之前不渲染任何内容：服务端与客户端首帧必须一致
  if (!hydrated) return null;
  if (stocks.length === 0 && sectors.length === 0) {
    return (
      <SectionCard>
        <SectionTitle
          extra={
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="从之前导出的 JSON 备份恢复自选"
              className="rounded px-1.5 py-0.5 text-[10.5px] text-text-caption transition-colors hover:text-primary"
            >
              导入备份
            </button>
          }
        >
          自选与关注
        </SectionTitle>
        {importInput}
        <div className="py-4 text-center text-[12px] text-text-muted">
          还没有自选股或关注板块
          <div className="mt-1 text-[11px] text-text-caption">
            在下方输入股票名添加，或在连板表 / 板块榜里点星标
          </div>
        </div>
        <div className="mt-2 flex gap-2">
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addDraft()}
            placeholder="输入股票名称，如 贵州茅台"
            className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-muted/40 px-3 text-[12px] text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-primary"
          />
          <button
            type="button"
            onClick={addDraft}
            className="shrink-0 rounded-lg bg-primary px-3 text-[12px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            添加
          </button>
        </div>
      </SectionCard>
    );
  }

  return (
    <SectionCard>
      <SectionTitle
        extra={
          <div className="flex items-center gap-1.5">
            {stocks.length > 0 && (
              <button
                type="button"
                onClick={handleRefresh}
                disabled={loading}
                title="重新拉取自选行情"
                className="rounded px-1.5 py-0.5 text-[10.5px] text-text-caption transition-colors hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
              >
                {loading ? '刷新中' : '刷新'}
              </button>
            )}
            <button
              type="button"
              onClick={handleExport}
              title="把自选名单导出为 JSON 文件（不含行情）"
              className="rounded px-1.5 py-0.5 text-[10.5px] text-text-caption transition-colors hover:text-primary"
            >
              导出
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="从 JSON 备份导入（只增不删，不覆盖现有自选）"
              className="rounded px-1.5 py-0.5 text-[10.5px] text-text-caption transition-colors hover:text-primary"
            >
              导入
            </button>
            <button
              type="button"
              onClick={clear}
              className="rounded px-1.5 py-0.5 text-[10.5px] text-text-caption transition-colors hover:text-danger"
            >
              清空
            </button>
          </div>
        }
      >
        自选与关注
      </SectionTitle>
      {importInput}

      {stocks.length > 0 && (
        <div className="mb-3">
          <div className="mb-1.5 text-[11px] text-text-caption">自选股 · {stocks.length} 只</div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-4">
            {stocks.map((name) => {
              const quote = quotes[name];
              const change = quote?.change_pct;
              const hasQuote = typeof change === 'number';
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => toggleStock(name)}
                  title="点击移出自选"
                  className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/40 px-2.5 py-1.5 text-left transition-colors hover:border-primary/40"
                >
                  <span className="truncate text-[12px] font-medium text-text-primary">{name}</span>
                  {loading && !hasQuote ? (
                    <span className="shrink-0 text-[10px] text-text-muted">…</span>
                  ) : hasQuote ? (
                    <span
                      className={`shrink-0 font-data text-[11px] font-semibold ${
                        change >= 0 ? 'text-up' : 'text-down'
                      }`}
                    >
                      {change > 0 ? '+' : ''}
                      {change.toFixed(2)}%
                    </span>
                  ) : (
                    <span className="shrink-0 text-[10px] text-text-muted" title="行情未取到">
                      —
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {failed && (
            <div className="mt-1.5 text-[11px] text-warning">
              行情加载失败，自选名单本身仍然保留（点上方「刷新」重试）
            </div>
          )}
        </div>
      )}

      {sectors.length > 0 && (
        <div className="mb-3">
          <div className="mb-1.5 text-[11px] text-text-caption">关注板块 · {sectors.length} 个</div>
          <div className="flex flex-wrap gap-1.5">
            {sectors.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => toggleSector(name)}
                title="点击取消关注"
                className="rounded-md border border-warning/30 bg-warning/10 px-2 py-1 text-[12px] font-medium text-warning transition-opacity hover:opacity-80"
              >
                {name}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex gap-2">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && addDraft()}
          placeholder="再加一只股票"
          className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-muted/40 px-3 text-[12px] text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-primary"
        />
        <button
          type="button"
          onClick={addDraft}
          className="shrink-0 rounded-lg border border-border px-3 text-[12px] text-text-secondary transition-colors hover:border-primary hover:text-primary"
        >
          添加
        </button>
      </div>
    </SectionCard>
  );
}
