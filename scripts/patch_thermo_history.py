#!/usr/bin/env python3
"""
一次性增量补丁：给已有历史日报补 charts.thermoHistory（情绪温度历史曲线）。

做法：用项目标准 score.py 的 temperature_v2 六因子公式，从每份日报自身已核验的
真实数字重算当日温度，串成升序序列。
  - 温度是「按真实数据用标准公式重算」，不是编造；
  - 20 日均成交额按项目口径（沪上证 + 深证综指）从腾讯日线真实历史算；
  - 某因子缺输入时由 score.py 自动剔除并重新归一（标准降级行为）。

每份日报的 thermoHistory 填「截止到该日」的累计序列，与 limits/ladderHistory 一致。
只改 charts.thermoHistory 一个字段，不碰其它已核验数据。幂等：已有数据则跳过。

跑之前请确认 data/reports 已备份。

用法：
  python scripts/patch_thermo_history.py            # 补全部
  python scripts/patch_thermo_history.py --dry-run
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import sys
from pathlib import Path

import akshare as ak

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'skills' / 'market-sentiment-methodology' / 'scripts'))
import score  # noqa: E402

REPORTS = ROOT / 'data' / 'reports'
TURNOVER_SYMBOLS = ('sh000001', 'sz399106')  # 与 backfill_history.TURNOVER_INDEXES 一致
MA_DAYS = 20


def max_board_from_ladder(ladder: list) -> int:
    """从连板梯队取最高板数。兼容 tier/板/height/level 等键名。"""
    best = 0
    for step in ladder:
        if not isinstance(step, dict):
            continue
        for key in ('tier', '板', 'height', 'level'):
            v = step.get(key)
            if isinstance(v, (int, float)) and v > best:
                best = int(v)
    return best


def build_ma20_by_day() -> dict[str, float]:
    """腾讯日线：按项目口径合成两市每日成交额，滚动求前 20 交易日均值（不含当日）。

    返回 {YYYY-MM-DD: 前20日两市均成交额（亿元）}。拉不到就缺该日 key。
    """
    per_market: dict[str, dict[str, float]] = {}
    for sym in TURNOVER_SYMBOLS:
        try:
            df = ak.index_zh_daily_tx(symbol=sym)
        except Exception as exc:  # noqa: BLE001
            print(f'  ⚠ 成交额 {sym} 抓取失败: {type(exc).__name__} {exc}')
            continue
        df = df.copy()
        df['d'] = df['date'].astype(str).str.slice(0, 10)
        for _, row in df.iterrows():
            per_market.setdefault(row['d'], {})[sym] = float(row['amount'])

    two_market: dict[str, float] = {}
    for day, parts in per_market.items():
        if all(s in parts for s in TURNOVER_SYMBOLS):
            two_market[day] = sum(parts[s] for s in TURNOVER_SYMBOLS) / 1e8

    ordered = sorted(two_market)
    ma20: dict[str, float] = {}
    for i, day in enumerate(ordered):
        window = [two_market[x] for x in ordered[max(0, i - MA_DAYS):i]]  # 不含当日
        if len(window) >= 5:
            ma20[day] = sum(window) / len(window)
    return ma20


def build_snapshot(report: dict, ma20: float | None) -> dict:
    """把一份日报的真实字段转成 score.py 要的 snapshot 结构。"""
    s = report.get('summary', {}) or {}
    ladder = report.get('ladder') or []
    return {
        'breadth': {
            'medianChange': s.get('medianChange'),
            'advance': s.get('advance'),
            'decline': s.get('decline'),
        },
        'limits': {
            'limitUp': s.get('limitUp'),
            'brokenLimit': s.get('brokenLimit'),
            'limitDown': s.get('limitDown'),
            'bigDropCount': s.get('bigDropCount'),
            'maxBoard': max_board_from_ladder(ladder),
        },
        'volume': {
            'turnover': s.get('turnover'),
            'turnoverMa20': ma20,
        },
        'promotion': {
            'p2to3': s.get('promotion2to3'),
            'p3to4': s.get('promotion3to4'),
            'p4to5': s.get('promotion4to5'),
        },
    }


def main() -> int:
    ap = argparse.ArgumentParser(description='增量补情绪温度历史曲线')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    files = sorted(glob.glob(str(REPORTS / '20*.json')))
    if not files:
        print('没有日报文件')
        return 1
    print(f'待处理 {len(files)} 份日报')
    if args.dry_run:
        print('--dry-run，退出')
        return 0

    print('\n[1] 拉两市成交额历史算 MA20')
    ma20_by_day = build_ma20_by_day()
    print(f'  拿到 {len(ma20_by_day)} 天 MA20')

    print('\n[2] 用 score.py 六因子重算每日温度')
    dates: list[str] = []
    temps: list[float] = []
    for f in files:
        iso = os.path.basename(f)[:-5]
        report = json.load(open(f, encoding='utf-8'))
        snap = build_snapshot(report, ma20_by_day.get(iso))
        t = score.temperature_v2(snap)
        if t.get('score') is None:
            print(f'  ⚠ {iso} 温度算不出，该日留空')
            dates.append(iso[5:])
            temps.append(None)  # type: ignore[arg-type]
            continue
        dates.append(iso[5:])
        temps.append(t['score'])
        print(f'  {iso}: {t["score"]:+.1f}° {t["level"]} 置信{t["confidence"]} 缺{t["missing"]}')

    print('\n[3] 回填 charts.thermoHistory（截止到该日的累计序列）')
    patched = 0
    for i, f in enumerate(files):
        report = json.load(open(f, encoding='utf-8'))
        charts = report.setdefault('charts', {})
        cur = charts.get('thermoHistory')
        if isinstance(cur, dict) and cur.get('temps'):
            print(f'  - {dates[i]}: 已有数据，跳过')
            continue
        # 截止到该日的累计序列，跳过算不出的日期
        acc_dates = [d for d, t in zip(dates[: i + 1], temps[: i + 1]) if t is not None]
        acc_temps = [t for t in temps[: i + 1] if t is not None]
        charts['thermoHistory'] = {'dates': acc_dates, 'temps': acc_temps}
        with open(f, 'w', encoding='utf-8') as fh:
            json.dump(report, fh, ensure_ascii=False, indent=2)
        patched += 1
        print(f'  ✓ {dates[i]}: {len(acc_temps)} 点，最新 {acc_temps[-1] if acc_temps else "—"}°')

    print(f'\n完成：{patched}/{len(files)} 份有改动')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
