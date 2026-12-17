#!/usr/bin/env python3
"""
历史日报回填脚本
==================================================================
为「今天」之外的过去交易日生成 data/reports/YYYY-MM-DD.json。

为什么需要它：
  看板平时只跑 fetch_snapshot.py 出当天日报。历史日期没有数据，
  顶栏日期下拉里选过去的日子只会看到空态。本脚本把过去 N 个交易日
  补齐，让日期下拉、charts.limits、charts.ladderHistory 有连续序列。

数据源（全部避开东方财富 push2，避免触发限流）：
  连板梯队 / 涨跌停 / 炸板  -> ak.stock_zt_pool_em / _dtgc_em / _zbgc_em
  成交额 / K线 / MA60       -> ak.index_zh_daily_tx（腾讯源，带 amount）
  涨跌家数 / 中位数涨幅      -> ak.stock_zh_a_hist_tx 全市场逐只并发（腾讯源）
  板块涨跌幅                 -> ak.stock_board_industry_index_ths（同花顺源）
  指数分时 / 七指数涨跌幅    -> ak.stock_zh_a_hist_min_sina（新浪源，5 分钟线）/ 腾讯日线
  交易日历                   -> ak.calendar_trade_date_hist_sina

已知缺口（接口无历史或被限流，字段留空，页面按「缺失因子」降级显示）：
  charts.funds      主力资金历史需东财 push2（限流），同花顺只有「即时」截面、无历史
  charts.sectorFunds 板块资金历史需东财 push2（限流）
  注：charts.intraday 已改用新浪 5 分钟线回填（原注释「历史分时拿不到」已过时）

判断字段（mainTitle / maView / qianView / strategies / directions /
catalysts / overseas / factors / followUp / signal / scores）由本脚本按
当日客观数据**推断生成**，不是当天真实的盘后复盘。JSON 里写
`"source": "backfill"` 以便区分。

用法：
  python scripts/backfill_history.py                # 近 10 个交易日，到今天
  python scripts/backfill_history.py --days 5
  python scripts/backfill_history.py --end 20261208 --days 10
  python scripts/backfill_history.py --dry-run      # 只打印计划，不写文件
  python scripts/backfill_history.py --skip-breadth # 跳过全市场逐只抓取（快，但缺涨跌家数）
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path

import akshare as ak
import pandas as pd

import ths_source

PROJECT_DIR = Path(__file__).resolve().parent.parent
REPORTS_DIR = PROJECT_DIR / 'data' / 'reports'

# 盘中异动采样时刻（5 分钟线上的整点）与每时刻保留的板块数
INTRADAY_SAMPLE_TIMES = ('10:00', '11:00', '13:30', '14:30', '15:00')
INTRADAY_TOP = 8

# 指数代码：腾讯源 symbol 需带交易所前缀
INDEXES = {
    '上证指数': 'sh000001',
    '深证成指': 'sz399001',
    '创业板指': 'sz399006',
    '科创50': 'sh000688',
}
# 成交额口径：沪市用上证指数的 amount，深市用**深证综指**的 amount。
# 注意不能用深证成指（sz399001）—— 它只覆盖 500 只成分股，
# 而深证综指（sz399106）覆盖深市全部标的，才是「深市成交额」。
# 且实测腾讯源的 sz399001 缺最新交易日，sz399106 是完整的。
TURNOVER_INDEXES = ('sh000001', 'sz399106')
# 深市成交额专用代码（不在 movingAverages 里展示）
EXTRA_FETCH_INDEXES = {'深证综指': 'sz399106'}

# MA60 需要目标日前 60 个交易日，故指数日线要多往前取一段缓冲
MA60_LOOKBACK_DAYS = 120
# 涨跌幅需要前一交易日收盘，全市场个股抓取起点要往前推
BREADTH_LOOKBACK_DAYS = 15
# 同花顺板块日线同样需要前一交易日收盘
SECTOR_LOOKBACK_DAYS = 15

WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

# 温度配色，与 src/app/globals.css 的 tip-* 保持一致
COLOR_UP = '#F6465D'    # 涨 / 偏热
COLOR_DOWN = '#0ECB81'  # 跌 / 偏冷
COLOR_WARN = '#F0B90B'  # 中性偏警
COLOR_MUTED = '#848E9C'  # 中性


# ------------------------------------------------------------------
# 工具
# ------------------------------------------------------------------

def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def to_iso(d: str) -> str:
    """YYYYMMDD -> YYYY-MM-DD"""
    return f'{d[:4]}-{d[4:6]}-{d[6:8]}'


def to_compact(iso: str) -> str:
    """YYYY-MM-DD -> YYYYMMDD"""
    return iso.replace('-', '')


def pct(v: float) -> str:
    """带符号百分比，保留 1 位"""
    return f'{v:+.1f}%'


def safe_round(v, n=2):
    try:
        f = float(v)
        if math.isnan(f) or math.isinf(f):
            return None
        return round(f, n)
    except (TypeError, ValueError):
        return None


# ------------------------------------------------------------------
# 交易日历
# ------------------------------------------------------------------

def resolve_trade_dates(end: str, days: int) -> list[str]:
    """返回截止 end（含）的最近 days 个交易日，格式 YYYYMMDD，升序。"""
    cal = ak.calendar_trade_date_hist_sina()
    all_days = sorted(str(x)[:10].replace('-', '') for x in cal['trade_date'])
    picked = [d for d in all_days if d <= end]
    if not picked:
        raise SystemExit(f'交易日历里没有 <= {end} 的交易日')
    return picked[-days:]


# ------------------------------------------------------------------
# 指数日线（腾讯源）
# ------------------------------------------------------------------

def fetch_index_daily(symbol: str, start: str, end: str) -> pd.DataFrame:
    """腾讯源指数日线，列为 date/open/close/high/low/volume/turnover/amount。"""
    df = ak.index_zh_daily_tx(symbol=symbol)
    df = df.copy()
    df['date'] = df['date'].astype(str).str.slice(0, 10)
    df = df[(df['date'] >= start) & (df['date'] <= end)]
    return df.sort_values('date').reset_index(drop=True)


def build_index_frames(dates_iso: list[str], start_compact: str, end_compact: str) -> dict[str, pd.DataFrame]:
    """
    一次抓全区间，供全部日期复用。key 为指数中文名。

    注意：MA60 需要目标日前 60 个交易日，所以实际抓取区间要比目标区间
    往前多推 MA60_LOOKBACK_DAYS 天，不能只抓目标区间。
    """
    start_dt = datetime.strptime(to_iso(start_compact), '%Y-%m-%d').date()
    fetch_start = start_dt - timedelta(days=MA60_LOOKBACK_DAYS)
    start_iso = fetch_start.strftime('%Y-%m-%d')
    end_iso = to_iso(end_compact)

    all_indexes = {**INDEXES, **EXTRA_FETCH_INDEXES}
    frames: dict[str, pd.DataFrame] = {}
    for name, symbol in all_indexes.items():
        try:
            frames[name] = fetch_index_daily(symbol, start_iso, end_iso)
            log(f'  指数 {name}({symbol}) {len(frames[name])} 行')
        except Exception as exc:  # noqa: BLE001
            log(f'  ⚠ 指数 {name} 抓取失败: {type(exc).__name__} {exc}')
            frames[name] = pd.DataFrame()
        time.sleep(0.4)
    return frames


def fetch_index_intraday_sina(dates_iso: list[str]) -> dict[str, dict]:
    """
    指数分时：新浪 5 分钟线（stock_zh_a_hist_min_sina），避开东财 push2 限流。

    返回 { 'YYYY-MM-DD': {times: ['09:35', ...], prices: [...], prevClose: float} }。
    times 用 HH:MM，与当日日报 intraday 格式一致；prices 为上证指数点位。
    prevClose 取前一交易日的最后一根 5 分钟线收盘（新浪源覆盖约近 2 个月）。
    抓不到某日就跳过该日（返回里没有该 key），调用方保留空序列，绝不编造。
    """
    out: dict[str, dict] = {}
    try:
        df = ak.stock_zh_a_hist_min_sina(symbol='sh000001', period='5', adjust='')
    except Exception as exc:  # noqa: BLE001
        log(f'  ⚠ 新浪指数分时抓取失败: {type(exc).__name__} {exc}')
        return out

    if df is None or df.empty or 'day' not in df.columns:
        return out
    df = df.copy()
    df['day'] = df['day'].astype(str)
    df['_date'] = df['day'].str.slice(0, 10)
    df['_time'] = df['day'].str.slice(11, 16)

    for iso in dates_iso:
        day_df = df[df['_date'] == iso].sort_values('day')
        if day_df.empty:
            log(f'  ⚠ 分时 {iso} 新浪源无数据，留空')
            continue
        # 昨收：新浪序列里该日之前最近一个交易日的最后收盘
        earlier = df[df['_date'] < iso]
        prev_close = None
        if not earlier.empty:
            prev_day = earlier['_date'].iloc[-1]
            prev_close = safe_round(
                earlier[earlier['_date'] == prev_day]['close'].iloc[-1]
            )
        out[iso] = {
            'times': day_df['_time'].tolist(),
            'prices': [safe_round(v) for v in day_df['close'].tolist()],
            'prevClose': prev_close or 0,
        }
        log(f'  分时 {iso}: {len(out[iso]["times"])} 点 / 昨收 {out[iso]["prevClose"]}')
    return out


def fetch_index_spot() -> dict[str, dict]:
    """
    新浪实时指数快照。腾讯日线偶尔缺最新交易日（如深证成指 12-08），
    用快照兜底补当日 OHLC + 成交额。只对「今天」有效。
    返回 { 'sh000001': {open, close, high, low, volume, amount, prevClose} }
    """
    out: dict[str, dict] = {}
    try:
        df = ak.index_zh_spot_sina()
        for _, r in df.iterrows():
            code = str(r['代码'])
            out[code] = {
                'open': safe_round(r.get('今开')),
                'close': safe_round(r.get('最新价')),
                'high': safe_round(r.get('最高')),
                'low': safe_round(r.get('最低')),
                'volume': safe_round(r.get('成交量'), 0),
                'amount': safe_round(r.get('成交额'), 0),
                'prevClose': safe_round(r.get('昨收')),
            }
    except Exception as exc:  # noqa: BLE001
        log(f'  ⚠ 指数实时快照失败: {type(exc).__name__} {exc}')
    return out


def patch_frames_with_spot(frames: dict[str, pd.DataFrame], spot: dict[str, dict],
                           target_iso: str) -> None:
    """把快照数据补进缺失 target_iso 的指数日线。原地修改 frames。"""
    all_indexes = {**INDEXES, **EXTRA_FETCH_INDEXES}
    for name, symbol in all_indexes.items():
        frame = frames.get(name)
        if frame is None or frame.empty:
            continue
        if (frame['date'] == target_iso).any():
            continue
        s = spot.get(symbol)
        if not s or s.get('close') is None:
            continue
        new_row = {
            'date': target_iso,
            'open': s['open'], 'close': s['close'], 'high': s['high'], 'low': s['low'],
            'volume': s['volume'], 'turnover': None, 'amount': s['amount'],
        }
        frames[name] = pd.concat([frame, pd.DataFrame([new_row])], ignore_index=True)
        log(f'  + 指数 {name} 用实时快照补 {target_iso}')


# 页面 indexChanges fallback 用的指数集合（与 generate_index_details.py 一致）
CHANGE_INDEXES = {
    '上证指数': 'sh000001',
    '深证成指': 'sz399001',
    '创业板指': 'sz399006',
    '沪深300': 'sh000300',
    '中证500': 'sh000905',
    '科创50': 'sh000688',
}
_change_frames_cache: dict[str, pd.DataFrame] = {}


def build_index_changes(iso: str) -> dict | None:
    """
    六/七指数当日涨跌幅：腾讯日线源（ak.index_zh_daily_tx），自带缓存。

    返回 {names: [...], changes: [...]}（涨跌幅 %），数据不足返回 None。
    独立抓取，不依赖 build_index_frames 的 INDEXES 配置。
    """
    global _change_frames_cache
    names: list[str] = []
    changes: list[float] = []
    for name, symbol in CHANGE_INDEXES.items():
        frame = _change_frames_cache.get(name)
        if frame is None:
            try:
                frame = fetch_index_daily(symbol, '2026-01-01', '2030-01-01')
            except Exception as exc:  # noqa: BLE001
                log(f'  ⚠ 指数 {name} 涨跌抓取失败: {type(exc).__name__}')
                frame = pd.DataFrame()
            _change_frames_cache[name] = frame
            time.sleep(0.3)
        if frame.empty:
            continue
        idx = frame.index[frame['date'] == iso]
        if len(idx) == 0 or idx[0] == 0:
            continue
        prev_close = float(frame.iloc[idx[0] - 1]['close'])
        cur_close = float(frame.iloc[idx[0]]['close'])
        if prev_close > 0:
            names.append(name)
            changes.append(round((cur_close - prev_close) / prev_close * 100, 2))
    return {'names': names, 'changes': changes} if names else None


def ma60_deviation(closes: list[float], value: float) -> float | None:
    """value 相对最近 60 个收盘均值的乖离率（%）。样本不足返回 None。"""
    if len(closes) < 60:
        return None
    window = closes[-60:]
    ma = sum(window) / 60
    if ma == 0:
        return None
    return round((value - ma) / ma * 100, 2)


# ------------------------------------------------------------------
# 全市场涨跌家数（腾讯源逐只并发）
# ------------------------------------------------------------------

def fetch_breadth(dates_iso: list[str], workers: int = 6,
                  batch_size: int = 200, per_call_timeout: float = 45.0) -> dict[str, dict]:
    """
    逐只抓全市场个股日线，统计每日涨跌家数 / 中位数涨幅 / 大面股。

    返回 { 'YYYY-MM-DD': {advance, decline, flat, medianChange, bigDropCount} }

    实现要点（都是踩过的坑）：
    - 分批 + 断点续跑：每批结果写 data/.cache/breadth-<区间>.json，中断后重跑
      只补未完成的批次。
    - 单只超时 45s：实测 15s 太短，会把正常请求误判为失败（6 线程 200/200 成功，
      但当时用 15s 超时 + 16 线程只成功 26%）。akshare 内部无超时，必须自己兜住。
    - 并发 6：16 线程会耗尽本机套接字（WinError 10048），连带拖死后续同花顺请求。
    - 缓存只记「已完成」的代码，但失败也会被标记为已完成。重跑前若样本量明显
      偏少，应删掉 breadth-*.json 重新抓。
    """
    cache_dir = PROJECT_DIR / 'data' / '.cache'
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_file = cache_dir / f'breadth-{dates_iso[0]}_{dates_iso[-1]}.json'

    # 断点续跑：读已有缓存
    per_day: dict[str, list[float]] = {d: [] for d in dates_iso}
    done_codes: set[str] = set()
    if cache_file.exists():
        try:
            cached = json.loads(cache_file.read_text(encoding='utf-8'))
            done_codes = set(cached.get('doneCodes', []))
            for d, vals in cached.get('perDay', {}).items():
                if d in per_day:
                    per_day[d] = [float(v) for v in vals]
            sample = len(next(iter(per_day.values()), []))
            log(f'  命中缓存：已完成 {len(done_codes)} 只，单日样本 {sample} 只')
            # 样本量明显偏少说明上一轮大量请求失败（被误标为已完成），
            # 直接复用会得到失真的涨跌家数。宁可重抓。
            if sample < len(done_codes) * 0.8:
                log(f'  ⚠ 缓存样本量异常（{sample}/{len(done_codes)}），判定上轮大量失败，清空重抓')
                done_codes = set()
                per_day = {d: [] for d in dates_iso}
        except Exception as exc:  # noqa: BLE001
            log(f'  ⚠ 缓存读取失败，重新开始: {type(exc).__name__}')
            done_codes = set()

    spot = ak.stock_zh_a_spot_sina()
    all_codes = [str(c) for c in spot['代码'].tolist()]
    codes = [c for c in all_codes if c not in done_codes]
    log(f'  全市场 {len(all_codes)} 只，待抓 {len(codes)} 只'
        f'（{workers} 线程 / 批 {batch_size} / 单只超时 {per_call_timeout}s）')

    if not codes:
        log('  全部命中缓存，跳过抓取')

    # 涨跌幅需要「前一交易日收盘」，所以起点要往前多取一段，
    # 否则区间第一个交易日没有 prev close，会被整只跳过。
    start_dt = datetime.strptime(dates_iso[0], '%Y-%m-%d').date()
    fetch_start = (start_dt - timedelta(days=BREADTH_LOOKBACK_DAYS)).strftime('%Y-%m-%d')
    end_iso = dates_iso[-1]
    log(f'  抓取区间 {fetch_start} ~ {end_iso}（含前 {BREADTH_LOOKBACK_DAYS} 天缓冲算涨跌幅）')

    def one(code: str):
        """单只抓取，失败重试。腾讯源会按市场分段限流（实测北交所+沪市先通，
        深市被限流后连续失败），重试 + 退避能救回大部分。"""
        for attempt in range(3):
            try:
                df = ak.stock_zh_a_hist_tx(
                    symbol=code, start_date=fetch_start, end_date=end_iso, adjust=''
                )
                if df is None or df.empty:
                    return {}
                df = df.sort_values('date')
                closes = df['close'].astype(float).tolist()
                dates = [str(x)[:10] for x in df['date'].tolist()]
                out = {}
                for i in range(1, len(closes)):
                    d = dates[i]
                    if d not in per_day:
                        continue
                    prev = closes[i - 1]
                    if prev <= 0:
                        continue
                    out[d] = round((closes[i] - prev) / prev * 100, 4)
                return out
            except Exception:  # noqa: BLE001
                if attempt < 2:
                    time.sleep(1.5 * (attempt + 1))
        return {}

    t0 = time.time()
    processed = 0
    succeeded = 0
    for batch_start in range(0, len(codes), batch_size):
        batch = codes[batch_start:batch_start + batch_size]
        futures = {}
        with ThreadPoolExecutor(max_workers=workers) as pool:
            for c in batch:
                futures[pool.submit(one, c)] = c
            for fut, c in futures.items():
                try:
                    res = fut.result(timeout=per_call_timeout)
                except Exception:  # noqa: BLE001 超时或异常都放弃该只
                    res = {}
                processed += 1
                if res:
                    succeeded += 1
                    done_codes.add(c)
                    for d, chg in res.items():
                        per_day[d].append(chg)

        # 每批落盘，支持断点续跑。注意只记成功的代码，
        # 失败的留待重跑时补抓，否则缓存会掩盖失败。
        cache_file.write_text(json.dumps({
            'doneCodes': sorted(done_codes),
            'perDay': {d: v for d, v in per_day.items()},
        }, ensure_ascii=False), encoding='utf-8')
        log(f'    批次 {batch_start // batch_size + 1}/'
            f'{math.ceil(len(codes) / batch_size)} 完成，'
            f'成功 {succeeded}/{processed}，'
            f'累计 {len(done_codes)}/{len(all_codes)} '
            f'({round(time.time() - t0, 1)}s)')
        # 让套接字回收，避免 WinError 10048
        time.sleep(1.0)
        # 整批几乎全失败 = 触发限流，退避更久再继续
        if processed >= batch_size and succeeded < processed * 0.3:
            log(f'    ⚠ 触发限流（成功 {succeeded}/{processed}），退避 20s')
            time.sleep(20)

    log(f'  全市场抓取完成：成功 {succeeded}/{processed}，用时 {round(time.time() - t0, 1)}s')

    result: dict[str, dict] = {}
    for d, changes in per_day.items():
        if not changes:
            continue
        changes.sort()
        n = len(changes)
        median = changes[n // 2] if n % 2 else (changes[n // 2 - 1] + changes[n // 2]) / 2
        result[d] = {
            'advance': sum(1 for c in changes if c > 0),
            'decline': sum(1 for c in changes if c < 0),
            'flat': sum(1 for c in changes if c == 0),
            'medianChange': round(median, 2),
            'bigDropCount': sum(1 for c in changes if c <= -7),
            'sampleSize': n,
        }
    return result


# ------------------------------------------------------------------
# 涨停 / 跌停 / 炸板池
# ------------------------------------------------------------------

def fetch_pools(day_compact: str) -> dict:
    """单日涨停池 / 跌停池 / 炸板池。任一失败不影响其他。带缓存。"""
    cache_dir = PROJECT_DIR / 'data' / '.cache'
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_file = cache_dir / f'pools-{day_compact}.json'
    if cache_file.exists():
        try:
            cached = json.loads(cache_file.read_text(encoding='utf-8'))
            if cached.get('limitUp') is not None:
                return cached
        except Exception:  # noqa: BLE001
            pass

    out: dict = {'limitUp': [], 'limitDown': [], 'broken': []}
    try:
        df = ak.stock_zt_pool_em(date=day_compact)
        out['limitUp'] = df.to_dict('records') if df is not None else []
    except Exception as exc:  # noqa: BLE001
        log(f'    ⚠ 涨停池 {day_compact} 失败: {type(exc).__name__}')
    try:
        df = ak.stock_zt_pool_dtgc_em(date=day_compact)
        out['limitDown'] = df.to_dict('records') if df is not None else []
    except Exception as exc:  # noqa: BLE001
        log(f'    ⚠ 跌停池 {day_compact} 失败: {type(exc).__name__}')
    try:
        df = ak.stock_zt_pool_zbgc_em(date=day_compact)
        out['broken'] = df.to_dict('records') if df is not None else []
    except Exception as exc:  # noqa: BLE001
        log(f'    ⚠ 炸板池 {day_compact} 失败: {type(exc).__name__}')

    if out['limitUp']:
        cache_file.write_text(json.dumps(out, ensure_ascii=False, default=str),
                              encoding='utf-8')
    return out


def build_ladder(limit_up_rows: list[dict]) -> list[dict]:
    """
    涨停池 -> ladder。连板数降序，同板数按封板资金降序。

    必须按代码去重：东财涨停池接口在部分历史日期会返回重复行
    （实测 11-27 返回 417 行但只有 309 只唯一股票，11-30 是 226/170）。
    不去重会让涨停家数、连板梯队、晋级率全部虚高。
    """
    seen: set[str] = set()
    steps = []
    for row in limit_up_rows:
        tier = int(row.get('连板数') or 0)
        if tier <= 0:
            continue
        code = str(row.get('代码') or '').strip()
        if code:
            if code in seen:
                continue
            seen.add(code)
        steps.append({
            'height': f'{tier}板',
            'label': '连板',
            'stock': str(row.get('名称') or '').strip(),
            'tier': tier,
            'sector': str(row.get('所属行业') or '').strip(),
            '_seal': safe_round(row.get('封板资金'), 2) or 0,
        })
    steps.sort(key=lambda s: (-s['tier'], -s['_seal']))
    for s in steps:
        s.pop('_seal', None)
    return steps


def dedup_pool(rows: list[dict]) -> list[dict]:
    """按代码去重，供涨跌停 / 炸板家数统计用。"""
    seen: set[str] = set()
    out = []
    for row in rows:
        code = str(row.get('代码') or '').strip()
        if code:
            if code in seen:
                continue
            seen.add(code)
        out.append(row)
    return out


def max_tier(ladder: list[dict]) -> int:
    return max((s['tier'] for s in ladder), default=0)


def count_by_tier(ladder: list[dict]) -> dict[int, int]:
    counts: dict[int, int] = {}
    for s in ladder:
        counts[s['tier']] = counts.get(s['tier'], 0) + 1
    return counts


def promotion_rates(today_counts: dict[int, int], prev_counts: dict[int, int]) -> dict[str, float | None]:
    """
    晋级率：昨日 N 板里，今日升到 N+1 板的比例。
    用「今日 N+1 板家数 / 昨日 N 板家数」近似。
    """
    out: dict[str, float | None] = {}
    for key, level in (('promotion2to3', 2), ('promotion3to4', 3), ('promotion4to5', 4)):
        base = prev_counts.get(level, 0)
        if base <= 0:
            out[key] = None
            continue
        promoted = today_counts.get(level + 1, 0)
        out[key] = round(min(promoted / base, 1.0), 3)
    return out


# ------------------------------------------------------------------
# 板块涨跌（同花顺源）
# ------------------------------------------------------------------

def fetch_sector_changes(dates_iso: list[str]) -> dict[str, list[tuple[str, float]]]:
    """
    同花顺 90 个板块的日线涨跌幅。
    返回 { 'YYYY-MM-DD': [(板块名, 涨跌幅%), ...] }，按涨跌幅降序。

    带缓存：90 个板块串行请求容易触发限流，结果落盘到
    data/.cache/sectors-<区间>.json，重跑直接复用。
    """
    cache_dir = PROJECT_DIR / 'data' / '.cache'
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_file = cache_dir / f'sectors-{dates_iso[0]}_{dates_iso[-1]}.json'
    if cache_file.exists():
        try:
            cached = json.loads(cache_file.read_text(encoding='utf-8'))
            log(f'  命中板块缓存（{len(cached)} 天）')
            return {d: [tuple(x) for x in v] for d, v in cached.items()}
        except Exception as exc:  # noqa: BLE001
            log(f'  ⚠ 板块缓存读取失败，重新抓取: {type(exc).__name__}')

    names_df = ak.stock_board_industry_name_ths()
    names = [str(x) for x in names_df['name'].tolist()]
    log(f'  同花顺板块 {len(names)} 个')

    start_iso, end_iso = dates_iso[0], dates_iso[-1]
    # 涨跌幅需要前一交易日收盘，起点往前推一段，否则区间首日没有 prev close
    start_dt = datetime.strptime(start_iso, '%Y-%m-%d').date()
    fetch_start = (start_dt - timedelta(days=SECTOR_LOOKBACK_DAYS)).strftime('%Y%m%d')
    start_compact, end_compact = fetch_start, to_compact(end_iso)
    per_day: dict[str, list[tuple[str, float]]] = {d: [] for d in dates_iso}

    for i, name in enumerate(names):
        try:
            df = ak.stock_board_industry_index_ths(
                symbol=name, start_date=start_compact, end_date=end_compact
            )
            if df is None or df.empty:
                continue
            df = df.sort_values('日期')
            closes = df['收盘价'].astype(float).tolist()
            dates = [str(x)[:10] for x in df['日期'].tolist()]
            for j in range(1, len(closes)):
                d = dates[j]
                if d not in per_day:
                    continue
                prev = closes[j - 1]
                if prev <= 0:
                    continue
                per_day[d].append((name, round((closes[j] - prev) / prev * 100, 2)))
        except Exception:  # noqa: BLE001
            continue
        if (i + 1) % 20 == 0:
            log(f'    ...板块 {i + 1}/{len(names)}')
        time.sleep(0.15)

    for d in per_day:
        per_day[d].sort(key=lambda x: -x[1])

    # 同花顺日线会滞后最新交易日，用实时快照补最后一天
    if dates_iso[-1] not in [d for d, v in per_day.items() if v]:
        try:
            summary = ak.stock_board_industry_summary_ths()
            target = dates_iso[-1]
            for _, r in summary.iterrows():
                chg = safe_round(r.get('涨跌幅'))
                if chg is not None:
                    per_day[target].append((str(r['板块']), round(chg, 2)))
            per_day[target].sort(key=lambda x: -x[1])
            log(f'  + 用同花顺实时快照补 {target} 板块 {len(per_day[target])} 个')
        except Exception as exc:  # noqa: BLE001
            log(f'  ⚠ 板块实时快照失败: {type(exc).__name__} {exc}')

    cache_file.write_text(json.dumps(
        {d: [list(x) for x in v] for d, v in per_day.items()}, ensure_ascii=False
    ), encoding='utf-8')
    return per_day


# ------------------------------------------------------------------
# 判断字段（基于客观数据推断，非当日真实复盘）
# ------------------------------------------------------------------

def emotion_desc(median: float | None, advance: int | None, decline: int | None) -> tuple[str, str]:
    """返回 (描述, 颜色)。以中位数涨幅为主，涨跌比兜底。"""
    if median is not None:
        if median >= 2:
            return '普涨', COLOR_UP
        if median >= 0.5:
            return '偏暖', COLOR_UP
        if median >= -0.5:
            return '中性', COLOR_WARN
        if median >= -2:
            return '偏冷', COLOR_DOWN
        return '普跌', COLOR_DOWN
    if advance is not None and decline is not None and (advance + decline) > 0:
        ratio = advance / (advance + decline)
        if ratio >= 0.65:
            return '普涨', COLOR_UP
        if ratio >= 0.45:
            return '偏暖', COLOR_UP
        if ratio >= 0.35:
            return '中性', COLOR_WARN
        return '偏冷', COLOR_DOWN
    return '中性', COLOR_MUTED


def build_signal(median: float | None, broken_rate: float | None, top_tier: int,
                 advance: int | None, decline: int | None) -> dict:
    """按客观数据推断信号档位。"""
    score = 0
    if median is not None:
        score += 2 if median >= 1 else (1 if median >= 0 else (-1 if median >= -1 else -2))
    if broken_rate is not None:
        score += 1 if broken_rate < 20 else (-1 if broken_rate > 35 else 0)
    if top_tier >= 5:
        score += 1
    elif top_tier <= 2:
        score -= 1
    if advance is not None and decline is not None and (advance + decline) > 0:
        r = advance / (advance + decline)
        score += 1 if r >= 0.6 else (-1 if r <= 0.4 else 0)

    if score >= 3:
        return {
            'verdict': '积极',
            'verdictClass': 'v-yes',
            'description': '广度与接力都站得住，围绕主线做，容忍波动',
        }
    if score >= 1:
        return {
            'verdict': '偏积极',
            'verdictClass': 'v-yes',
            'description': '结构有赚钱效应，但不算强，仓位别满',
        }
    if score >= -1:
        return {
            'verdict': '谨慎',
            'verdictClass': 'v-caution',
            'description': '多空拉锯，先看承接再决定加不加',
        }
    return {
        'verdict': '防守',
        'verdictClass': 'v-no',
        'description': '广度与接力同时走弱，控制仓位等信号',
    }


def pick_rising_falling(
    sector_changes: list[tuple[str, float]], n: int = 12
) -> list[tuple[str, float]]:
    """
    取涨幅前 n + 跌幅前 n。sector_changes 已按涨跌幅降序。

    只取 `[:n]` 会全是涨幅榜、跌幅榜一个都进不来 —— 页面需要两端都能看到。
    """
    if not sector_changes:
        return []
    rising = [x for x in sector_changes if x[1] > 0][:n]
    falling = [x for x in sector_changes if x[1] < 0][-n:]
    falling.reverse()  # 跌幅最大的排最前
    return rising + falling


def fetch_intraday_sectors(dates_iso: list[str]) -> dict[str, dict]:
    """
    盘中异动板块：用同花顺板块 5 分钟线还原每个交易日的分时截面。

    返回 { 'YYYY-MM-DD': {times: [...], sectors: [{name, time, change}]} }

    口径：固定取 5 个时刻，每个时刻取涨跌幅绝对值最大的前 8 个板块。
    涨跌幅基准是**该板块前一交易日收盘**（日线接口取），不是开盘价。

    upCount / downCount 字段不写：同花顺分钟线只给 OHLCV，没有涨跌家数。
    前端按「无家数」降级显示，不编造。
    """
    year = dates_iso[-1][:4]
    tag = f'intraday2-{year}-{dates_iso[0]}_{dates_iso[-1]}'
    cached = ths_source.load_cache(tag) or {}
    # 缓存只记成功抓到的板块：同花顺偶发 502，中断/失败后重跑只补缺失的那几个
    result: dict[str, dict] = cached.get('result') or {}
    done: set[str] = set(cached.get('done') or [])
    if done:
        log(f'  命中盘中异动缓存（已抓 {len(done)} 个板块）')

    boards = ths_source.board_list()
    pending = [(n, c) for n, c in boards if c not in done]
    log(f'  同花顺板块 {len(boards)} 个，本次需抓 {len(pending)} 个（5 分钟线 + 日线）')

    # { iso: { time: [(name, change)] } } —— 只在本次新增板块上累积
    per_day: dict[str, dict[str, list[tuple[str, float]]]] = {
        d: {t: [] for t in INTRADAY_SAMPLE_TIMES} for d in dates_iso
    }
    failed = 0
    for i, (name, code) in enumerate(pending):
        daily = ths_source.fetch_board_daily(code, year)
        min5 = ths_source.fetch_board_min5(code, year)
        if not daily or not min5:
            failed += 1
            continue
        for iso in dates_iso:
            base = ths_source.prev_close(daily, iso)
            if not base or base <= 0:
                continue
            quotes = dict(min5.get(iso) or [])
            for t in INTRADAY_SAMPLE_TIMES:
                close = quotes.get(t)
                if close is None or close <= 0:
                    continue
                per_day[iso][t].append((name, round((close - base) / base * 100, 2)))
        done.add(code)
        if (i + 1) % 20 == 0:
            log(f'    ...板块 {i + 1}/{len(pending)}')
        time.sleep(0.12)
    if failed:
        log(f'  ⚠ {failed} 个板块分钟线抓取失败（下次重跑会补）')

    # 本次抓到的板块并入已有缓存
    for iso, by_time in per_day.items():
        merged = result.get(iso) or {'times': [], 'sectors': []}
        merged['sectors'] = list(merged['sectors'])
        for t in INTRADAY_SAMPLE_TIMES:
            ranked = sorted(by_time[t], key=lambda x: -abs(x[1]))[:INTRADAY_TOP]
            if not ranked:
                continue
            if t not in merged['times']:
                merged['times'].append(t)
            merged['sectors'].extend(
                {'name': n, 'time': t, 'change': c} for n, c in ranked
            )
        if merged['sectors']:
            result[iso] = merged

    # 全部板块到齐后，每个时刻重新取 top N（否则增量补抓的板块进不了榜）
    complete = len(done) >= len(boards)
    if complete:
        for iso, payload in result.items():
            by_time: dict[str, list[dict]] = {}
            for s in payload['sectors']:
                by_time.setdefault(s['time'], []).append(s)
            times, sectors = [], []
            for t in INTRADAY_SAMPLE_TIMES:
                ranked = sorted(by_time.get(t, []), key=lambda s: -abs(s['change']))[:INTRADAY_TOP]
                if not ranked:
                    continue
                times.append(t)
                sectors.extend(ranked)
            payload['times'] = times
            payload['sectors'] = sectors

    ths_source.save_cache(tag, {'result': result, 'done': sorted(done)})
    log(f'  盘中异动：{len(result)} 天 × {len(INTRADAY_SAMPLE_TIMES)} 时刻'
        f'{"（板块已齐）" if complete else f"（缺 {len(boards) - len(done)} 个板块）"}')
    return result


def fetch_sector_funds() -> dict | None:
    """
    行业主力资金截面（同花顺「即时」档）。

    注意：同花顺资金流只有「即时」、**没有历史**。这个「即时」永远是
    脚本运行时刻的当前值 —— 回填历史日报时，脚本可能在任何一天跑，
    抓到的不是目标日期的数据。所以回填场景下这里**不应该**依赖它。

    正确口径：历史日期的资金流留空（接口限制），只有「当天盘后实时出
    日报」时（fetch_snapshot.py 走盘中采样）才有真实截面。这里保留此
    函数仅为兼容，调用方已改为不注入资金流。
    """
    funds = ths_source.industry_funds()
    if not funds:
        return None
    return {
        'inflow': [f for f in funds if f['amount'] > 0],
        'outflow': [f for f in funds if f['amount'] < 0],
        'total': round(sum(f['amount'] for f in funds), 2),
        'source': '同花顺行业资金流（净额·亿元）',
    }


def build_alerts(sector_changes: list[tuple[str, float]]) -> list[dict]:
    """取涨幅前 4 + 跌幅前 2 作为异动板块。"""
    alerts: list[dict] = []
    for name, chg in sector_changes[:4]:
        if chg <= 0:
            continue
        tag = '主线' if chg >= 3 else '强势'
        desc = '高潮 · 不追高，只减不加' if chg >= 4 else '走强 · 可低吸不追高'
        alerts.append({
            'name': name,
            'change': pct(chg),
            'isPositive': True,
            'tag': tag,
            'desc': desc,
            'starRating': 5 if chg >= 4 else (4 if chg >= 3 else 3),
        })
    losers = [x for x in sector_changes[-2:] if x[1] < 0]
    for name, chg in reversed(losers):
        alerts.append({
            'name': name,
            'change': pct(chg),
            'isPositive': False,
            'tag': '领跌',
            'desc': '走弱 · 规避为主',
            'starRating': 2,
        })
    return alerts


def build_factors(median: float | None, broken_rate: float | None, top_tier: int,
                  turnover: float | None, turnover_prev: float | None) -> list[dict]:
    factors: list[dict] = []
    if median is not None:
        factors.append({
            'name': f'中位数涨幅 {median:+.2f}%，{"赚钱效应扩散" if median > 0 else "亏钱效应蔓延"}',
            'impact': 'high' if abs(median) >= 1.5 else 'med',
        })
    if broken_rate is not None:
        factors.append({
            'name': f'炸板率 {broken_rate:.1f}%，{"封板意愿强" if broken_rate < 20 else "接力资金犹豫"}',
            'impact': 'high' if broken_rate >= 30 else 'med',
        })
    if top_tier > 0:
        factors.append({
            'name': f'最高连板 {top_tier} 板，{"空间打开" if top_tier >= 5 else "高度受限"}',
            'impact': 'high' if top_tier >= 5 else 'low',
        })
    if turnover is not None and turnover_prev:
        delta = turnover - turnover_prev
        factors.append({
            'name': f'成交额 {turnover:.0f} 亿，{"放量" if delta > 0 else "缩量"} {abs(delta):.0f} 亿',
            'impact': 'med',
        })
    return factors or [{'name': '客观数据不足，暂无因子', 'impact': 'low'}]


def build_main_title(median: float | None, top_tier: int, broken_rate: float | None,
                     turnover: float | None, turnover_prev: float | None) -> str:
    """主标题：一句概括当日结构。"""
    if median is None:
        return '历史回填 · 客观数据'
    breadth = '普涨' if median >= 1.5 else ('结构分化' if median >= -0.5 else '普跌')
    vol = ''
    if turnover is not None and turnover_prev:
        vol = '放量' if turnover - turnover_prev > 0 else '缩量'
    board = f'最高 {top_tier} 板' if top_tier else '无连板'
    parts = [breadth]
    if vol:
        parts.append(vol)
    parts.append(board)
    if broken_rate is not None and broken_rate >= 35:
        parts.append('炸板偏高')
    return '，'.join(parts)


def build_views(median: float | None, top_tier: int, broken_rate: float | None,
                sector_changes: list[tuple[str, float]], ma_devs: dict) -> tuple[dict, dict]:
    """生成 maView（短线视角）与 qianView（产业链视角）。"""
    top_sectors = [n for n, _ in sector_changes[:3]]
    bottom_sectors = [n for n, _ in sector_changes[-2:]]

    ma_parts = []
    if median is not None:
        ma_parts.append(
            f'当日个股涨跌幅中位数 {median:+.2f}%，'
            + ('赚钱效应在扩散，可以顺着主线找承接。' if median > 0.5
               else '亏钱效应在蔓延，先控制回撤。' if median < -0.5
               else '多空拉锯，指数不代表个股体感。')
        )
    if broken_rate is not None:
        ma_parts.append(
            f'炸板率 {broken_rate:.1f}%，'
            + ('封板意愿扎实，接力资金没撤。' if broken_rate < 20
               else '炸板偏多，追高容易吃面。' if broken_rate > 30
               else '炸板率中性，接力有分歧。')
        )
    if top_tier:
        ma_parts.append(f'最高连板 {top_tier} 板，'
                        + ('空间已打开，情绪有向上弹性。' if top_tier >= 5
                           else '高度受限，空间没打开。'))
    dev = ma_devs.get('上证指数')
    if dev is not None:
        ma_parts.append(f'上证指数 MA60 乖离 {dev:+.1f}%，'
                        + ('站上均线，趋势偏多。' if dev > 0 else '均线下方，趋势偏弱。'))

    qian_parts = []
    if top_sectors:
        qian_parts.append(f'当日领涨方向：{"、".join(top_sectors)}。')
    if bottom_sectors:
        qian_parts.append(f'领跌方向：{"、".join(bottom_sectors)}。')
    if sector_changes:
        spread = sector_changes[0][1] - sector_changes[-1][1]
        qian_parts.append(
            f'首尾板块差 {spread:.1f} 个百分点，'
            + ('结构高度分化，资金在做方向切换。' if spread >= 4
               else '板块轮动温和，没有明确主线。')
        )

    maView = {
        'title': '短线视角',
        'body': '<p>' + '</p><p>'.join(ma_parts) + '</p>' if ma_parts else '<p>客观数据不足。</p>',
    }
    qianView = {
        'title': '产业链视角',
        'body': '<p>' + '</p><p>'.join(qian_parts) + '</p>' if qian_parts else '<p>板块数据缺失。</p>',
    }
    return maView, qianView


def build_strategies(median: float | None, broken_rate: float | None, top_tier: int) -> list[dict]:
    items = []
    if median is not None and median < -0.5:
        items.append('控制仓位，优先减掉弱势方向')
    elif median is not None and median > 0.5:
        items.append('围绕主线做，仓位可以适度抬')
    else:
        items.append('仓位维持中性，不加不减')
    if broken_rate is not None and broken_rate >= 30:
        items.append('炸板率高，禁止追高打板')
    elif broken_rate is not None:
        items.append('炸板率可控，接力可以试错')
    if top_tier >= 5:
        items.append(f'最高板 {top_tier} 板，关注高标能否继续打开空间')
    else:
        items.append(f'最高板仅 {top_tier} 板，别指望空间突破')
    return [{'title': '短线策略', 'type': 'ma', 'items': items}]


def build_directions(sector_changes: list[tuple[str, float]]) -> list[dict]:
    ups = [n for n, c in sector_changes[:3] if c > 0]
    downs = [n for n, c in sector_changes[-3:] if c < 0]
    blocks = []
    if ups:
        blocks.append({'title': '关注方向', 'type': 'green', 'items': ups})
    if downs:
        blocks.append({'title': '规避方向', 'type': 'red', 'items': downs})
    return blocks or [{'title': '关注方向', 'type': 'green', 'items': ['暂无明确方向']}]


def build_followup(top_tier: int, broken_rate: float | None, median: float | None) -> list[str]:
    out = []
    if broken_rate is not None:
        out.append(f'次日看炸板率能否回落到 25% 以下（当日 {broken_rate:.1f}%）')
    if top_tier:
        out.append(f'盯 {top_tier} 板高标能否晋级，打开空间')
    if median is not None:
        out.append(f'中位数涨幅能否转正（当日 {median:+.2f}%）')
    out.append('量能能否维持，不缩量是前提')
    return out


# ------------------------------------------------------------------
# 组装单日日报
# ------------------------------------------------------------------

def build_report(
    day_compact: str,
    pools: dict,
    breadth: dict | None,
    index_frames: dict[str, pd.DataFrame],
    sector_changes: list[tuple[str, float]],
    prev_pools_tiers: dict[int, int],
    prev_turnover: float | None,
    history_limits: dict,
    history_ladder: dict,
    intraday_sectors: dict | None = None,
    sector_funds: dict | None = None,
    intraday: dict | None = None,
    index_changes: dict | None = None,
) -> dict:
    iso = to_iso(day_compact)
    dt = datetime.strptime(iso, '%Y-%m-%d').date()

    ladder = build_ladder(pools['limitUp'])
    tier_counts = count_by_tier(ladder)
    top_tier = max_tier(ladder)

    # 家数统计必须用去重后的池子，否则数据源重复行会让数字虚高
    limit_up = len(dedup_pool(pools['limitUp']))
    limit_down = len(dedup_pool(pools['limitDown']))
    broken = len(dedup_pool(pools['broken']))
    touched = limit_up + broken
    broken_rate = round(broken / touched * 100, 1) if touched else None
    limit_up_rate = round(limit_up / touched * 100, 2) if touched else None

    # 成交额：沪 + 深（亿元）
    turnover = None
    symbol_to_name = {v: k for k, v in {**INDEXES, **EXTRA_FETCH_INDEXES}.items()}
    for sym in TURNOVER_INDEXES:
        frame = index_frames.get(symbol_to_name.get(sym, ''))
        if frame is None or frame.empty:
            continue
        row = frame[frame['date'] == iso]
        if row.empty:
            log(f'    ⚠ {iso} 指数 {sym} 无当日数据，成交额可能偏低')
            continue
        amt = safe_round(row.iloc[0]['amount'])
        if amt:
            turnover = (turnover or 0) + amt / 1e8
    turnover = round(turnover, 1) if turnover else None

    promo = promotion_rates(tier_counts, prev_pools_tiers)

    summary: dict = {
        'turnover': turnover,
        'advance': breadth['advance'] if breadth else None,
        'decline': breadth['decline'] if breadth else None,
        'limitUp': limit_up,
        'limitDown': limit_down,
        'limitUpRate': limit_up_rate,
        'brokenLimit': broken,
    }
    if breadth:
        summary['medianChange'] = breadth['medianChange']
        summary['bigDropCount'] = breadth['bigDropCount']
    for k, v in promo.items():
        if v is not None:
            summary[k] = v

    # 指数与 MA60（只展示 INDEXES，深证综指仅用于成交额）
    moving_averages = []
    ma_devs: dict[str, float | None] = {}
    for name in INDEXES:
        frame = index_frames.get(name)
        if frame is None or frame.empty:
            continue
        row = frame[frame['date'] == iso]
        if row.empty:
            continue
        close = safe_round(row.iloc[0]['close'])
        if close is None:
            continue
        # 用该日之前（含）的全部收盘算 MA60
        upto = frame[frame['date'] <= iso]['close'].astype(float).tolist()
        dev = ma60_deviation(upto, close)
        ma_devs[name] = dev
        moving_averages.append({
            'name': name,
            'value': close,
            'deviation': pct(dev) if dev is not None else '--',
            'devColor': f'text-[{COLOR_UP}]' if (dev or 0) > 0 else f'text-[{COLOR_DOWN}]',
            'status': 'MA60 上方' if (dev or 0) > 0 else 'MA60 下方',
        })

    # metrics
    metrics: list[dict] = []
    if turnover:
        note = None
        if prev_turnover:
            note = f'{"放量" if turnover > prev_turnover else "缩量"} {abs(turnover - prev_turnover):.0f} 亿'
        metrics.append({'label': '成交额', 'value': f'{turnover:.0f} 亿', **({'note': note} if note else {})})
    if breadth:
        total = breadth['advance'] + breadth['decline'] + breadth['flat']
        up_ratio = round(breadth['advance'] / total * 100, 1) if total else 0
        metrics.append({
            'label': '涨跌家数',
            'value': f"{breadth['advance']} / {breadth['decline']}",
            'note': f'上涨占比 {up_ratio}%',
            'bar': {
                'percent': round(up_ratio),
                'color': COLOR_UP if up_ratio >= 50 else COLOR_DOWN,
            },
        })
    metrics.append({'label': '涨停 / 跌停', 'value': f'{limit_up} / {limit_down}', 'note': '家数'})
    if broken_rate is not None:
        metrics.append({
            'label': '炸板率',
            'value': f'{broken_rate:.1f}%',
            'note': f'{broken} 炸 / {touched} 触及涨停',
            'bar': {'percent': round(broken_rate), 'color': COLOR_DOWN if broken_rate >= 30 else COLOR_UP},
        })
    if top_tier:
        metrics.append({'label': '最高连板', 'value': f'{top_tier} 板'})
    if breadth and breadth.get('medianChange') is not None:
        metrics.append({
            'label': '中位数涨幅',
            'value': f"{breadth['medianChange']:+.2f}%",
            'note': f"样本 {breadth['sampleSize']} 只",
            'valueColor': COLOR_UP if breadth['medianChange'] > 0 else COLOR_DOWN,
        })

    # scores
    desc, color = emotion_desc(
        breadth['medianChange'] if breadth else None,
        breadth['advance'] if breadth else None,
        breadth['decline'] if breadth else None,
    )
    signal = build_signal(
        breadth['medianChange'] if breadth else None,
        broken_rate, top_tier,
        breadth['advance'] if breadth else None,
        breadth['decline'] if breadth else None,
    )
    scores = {
        'emotion': {'value': desc, 'color': color, 'desc': desc},
        'signal': {'value': signal['verdict'], 'color': color, 'desc': signal['description']},
    }

    maView, qianView = build_views(
        breadth['medianChange'] if breadth else None,
        top_tier, broken_rate, sector_changes, ma_devs,
    )

    report = {
        'date': iso,
        'dateLabel': f'{dt.month}月{dt.day}日',
        'weekday': WEEKDAYS[dt.weekday()],
        'mainTitle': build_main_title(
            breadth['medianChange'] if breadth else None,
            top_tier, broken_rate, turnover, prev_turnover,
        ),
        'subtitle': ' · '.join(filter(None, [
            f'成交 {turnover:.0f} 亿' if turnover else None,
            f'涨停 {limit_up} 家',
            f'跌停 {limit_down} 家',
            f"上涨 {breadth['advance']} 家" if breadth else None,
        ])),
        'summary': summary,
        'ladder': ladder,
        'scores': scores,
        'catalysts': [{'text': '历史回填：当日催化事件未采集'}],
        'overseas': [{'text': '历史回填：隔夜外盘未采集'}],
        'metrics': metrics,
        'movingAverages': moving_averages,
        'factors': build_factors(
            breadth['medianChange'] if breadth else None,
            broken_rate, top_tier, turnover, prev_turnover,
        ),
        'signal': signal,
        'fundNote': '历史回填：主力资金数据未采集（东财 push2 限流）',
        'alerts': build_alerts(sector_changes),
        'followUp': build_followup(top_tier, broken_rate, breadth['medianChange'] if breadth else None),
        'maView': maView,
        'qianView': qianView,
        'strategies': build_strategies(
            breadth['medianChange'] if breadth else None, broken_rate, top_tier,
        ),
        'directions': build_directions(sector_changes),
        'charts': {
            'thermoHistory': {'dates': [], 'temps': []},
            'kline': {'dates': [], 'data': []},
            'volumePrice': {'dates': [], 'prices': [], 'volumes': []},
            'intraday': intraday if intraday else {'times': [], 'prices': [], 'prevClose': 0},
            'sectors': {
                # 涨幅前 12 + 跌幅前 12，只取涨幅榜会让跌幅榜一个都进不来
                'names': [n for n, _ in pick_rising_falling(sector_changes)],
                'changes': [c for _, c in pick_rising_falling(sector_changes)],
            },
            'funds': {'dates': [], 'values': []},
            'limits': {
                'dates': history_limits['dates'],
                'up': history_limits['up'],
                'down': history_limits['down'],
                'temps': history_limits['temps'],
            },
            'match': {'names': [], 'values': []},
            'ladderHistory': {
                'dates': history_ladder['dates'],
                'heights': history_ladder['heights'],
                'stocks': history_ladder['stocks'],
            },
        },
        'source': 'backfill',
    }

    if intraday_sectors:
        report['charts']['intradaySectors'] = intraday_sectors
    if sector_funds:
        # 前端读的是 charts.sectorFunds（ChartData 内），不是顶层字段
        report['charts']['sectorFunds'] = sector_funds

    # K线 / 量价：从上证指数取近 20 日
    sh = index_frames.get('上证指数')
    if sh is not None and not sh.empty:
        upto = sh[sh['date'] <= iso].tail(20)
        if not upto.empty:
            report['charts']['kline'] = {
                'dates': [str(d)[5:] for d in upto['date'].tolist()],
                'data': [
                    [safe_round(r['open']), safe_round(r['close']),
                     safe_round(r['low']), safe_round(r['high'])]
                    for _, r in upto.iterrows()
                ],
            }
            report['charts']['volumePrice'] = {
                'dates': [str(d)[5:] for d in upto['date'].tolist()],
                'prices': [safe_round(c) for c in upto['close'].tolist()],
                'volumes': [round(float(v) / 1e8, 1) for v in upto['volume'].tolist()],
            }

    # match：三大指数当日涨跌幅
    names, changes = [], []
    for name in ('深证成指', '创业板指', '科创50'):
        frame = index_frames.get(name)
        if frame is None or frame.empty:
            continue
        idx = frame.index[frame['date'] == iso]
        if len(idx) == 0 or idx[0] == 0:
            continue
        i = idx[0]
        prev_close = float(frame.iloc[i - 1]['close'])
        cur_close = float(frame.iloc[i]['close'])
        if prev_close > 0:
            names.append(name)
            changes.append(round((cur_close - prev_close) / prev_close * 100, 2))
    if names:
        report['charts']['match'] = {'names': names, 'values': changes}

    # indexChanges：六指数当日涨跌幅（页面实时 API 的 fallback，用腾讯日线真实值）
    if index_changes:
        report['charts']['indexChanges'] = index_changes

    # 温度序列：用涨跌比近似（前端会用 summary 重算，这里只给趋势线）
    return report


# ------------------------------------------------------------------
# 主流程
# ------------------------------------------------------------------

def main() -> None:
    parser = argparse.ArgumentParser(description='历史日报回填')
    parser.add_argument('--days', type=int, default=10, help='回填交易日数量（默认 10）')
    parser.add_argument('--end', type=str, default=None, help='截止日期 YYYYMMDD（默认今天）')
    parser.add_argument('--dry-run', action='store_true', help='只打印计划，不写文件')
    parser.add_argument('--skip-breadth', action='store_true', help='跳过全市场逐只抓取（快，缺涨跌家数）')
    parser.add_argument('--skip-sectors', action='store_true', help='跳过同花顺板块抓取（快，缺板块涨跌）')
    parser.add_argument('--workers', type=int, default=16, help='全市场并发线程数')
    args = parser.parse_args()

    end = args.end or datetime.now().strftime('%Y%m%d')
    log(f'=== 历史回填：截止 {end}，近 {args.days} 个交易日 ===')

    dates_compact = resolve_trade_dates(end, args.days)
    dates_iso = [to_iso(d) for d in dates_compact]
    log(f'目标日期: {dates_iso}')

    if args.dry_run:
        log('--dry-run，退出')
        return

    REPORTS_DIR.mkdir(parents=True, exist_ok=True)

    # 1. 指数日线（一次抓全区间）
    log('\n[1/5] 指数日线（腾讯源）')
    start_compact = to_compact(dates_iso[0])
    index_frames = build_index_frames(dates_iso, start_compact, end)
    # 腾讯日线偶尔缺最新交易日，用新浪实时快照兜底
    if end in dates_compact:
        patch_frames_with_spot(index_frames, fetch_index_spot(), to_iso(end))

    # 1b. 指数分时（新浪 5 分钟线，避开东财 push2）+ 六指数涨跌幅（腾讯日线）
    log('\n[1b/5] 指数分时（新浪源）')
    intraday_by_report = fetch_index_intraday_sina(dates_iso)
    index_changes_by_day = {iso: build_index_changes(iso) for iso in dates_iso}

    # 2. 涨停 / 跌停 / 炸板池
    log('\n[2/5] 涨跌停池（逐日）')
    pools_by_day: dict[str, dict] = {}
    for d in dates_compact:
        pools_by_day[d] = fetch_pools(d)
        log(f"  {to_iso(d)}: 涨停 {len(pools_by_day[d]['limitUp'])} "
            f"跌停 {len(pools_by_day[d]['limitDown'])} 炸板 {len(pools_by_day[d]['broken'])}")
        time.sleep(0.5)

    # 3. 全市场涨跌家数
    breadth_by_day: dict[str, dict] = {}
    if not args.skip_breadth:
        log('\n[3/5] 全市场涨跌家数（腾讯源逐只并发）')
        breadth_by_day = fetch_breadth(dates_iso, workers=args.workers)
    else:
        log('\n[3/5] 跳过全市场抓取（--skip-breadth）')

    # 4. 板块涨跌 + 盘中异动（资金流不留：同花顺无历史，抓「即时」会拿到错误日期的值）
    sectors_by_day: dict[str, list[tuple[str, float]]] = {}
    intraday_by_day: dict[str, dict] = {}
    if not args.skip_sectors:
        log('\n[4/5] 板块涨跌（同花顺源）')
        sectors_by_day = fetch_sector_changes(dates_iso)
        log('\n[4b/5] 盘中异动（同花顺 5 分钟线）')
        intraday_by_day = fetch_intraday_sectors(dates_iso)
    else:
        log('\n[4/5] 跳过板块 / 异动（--skip-sectors）')

    log('  行业资金流：历史无接口，留空（当天盘后实时出日报时才有真实截面）')

    # 5. 组装并写出
    log('\n[5/5] 组装日报')
    # 先构造每日的连板层级，用于晋级率与 ladderHistory
    tiers_by_day = {d: count_by_tier(build_ladder(pools_by_day[d]['limitUp'])) for d in dates_compact}

    # limits / ladderHistory 序列（升序）
    limits_dates = [to_iso(d)[5:] for d in dates_compact]
    limits_up = [len(dedup_pool(pools_by_day[d]['limitUp'])) for d in dates_compact]
    limits_down = [len(dedup_pool(pools_by_day[d]['limitDown'])) for d in dates_compact]
    limits_temps = []
    for d in dates_compact:
        b = breadth_by_day.get(to_iso(d))
        if b and (b['advance'] + b['decline']) > 0:
            limits_temps.append(round(b['advance'] / (b['advance'] + b['decline']) * 100))
        else:
            limits_temps.append(0)

    ladder_heights = [max(tiers_by_day[d].keys(), default=0) for d in dates_compact]
    ladder_stocks = []
    for d in dates_compact:
        lad = build_ladder(pools_by_day[d]['limitUp'])
        ladder_stocks.append(lad[0]['stock'] if lad else '')

    prev_turnover = None
    for i, d in enumerate(dates_compact):
        iso = to_iso(d)
        prev_tiers = tiers_by_day[dates_compact[i - 1]] if i > 0 else {}
        report = build_report(
            day_compact=d,
            pools=pools_by_day[d],
            breadth=breadth_by_day.get(iso),
            index_frames=index_frames,
            sector_changes=sectors_by_day.get(iso, []),
            prev_pools_tiers=prev_tiers,
            prev_turnover=prev_turnover,
            history_limits={
                'dates': limits_dates[: i + 1],
                'up': limits_up[: i + 1],
                'down': limits_down[: i + 1],
                'temps': limits_temps[: i + 1],
            },
            history_ladder={
                'dates': limits_dates[: i + 1],
                'heights': ladder_heights[: i + 1],
                'stocks': ladder_stocks[: i + 1],
            },
            intraday_sectors=intraday_by_day.get(iso),
            sector_funds=None,
            intraday=intraday_by_report.get(iso),
            index_changes=index_changes_by_day.get(iso),
        )
        prev_turnover = report['summary'].get('turnover')

        out = REPORTS_DIR / f'{iso}.json'
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        log(f"  ✓ {iso}  ladder {len(report['ladder'])} 只 / 最高 {max_tier(report['ladder'])} 板 / "
            f"涨停 {report['summary']['limitUp']} / 成交 {report['summary']['turnover']}")

    log('\n=== 完成 ===')


if __name__ == '__main__':
    main()
