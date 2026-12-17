#!/usr/bin/env python3
"""
一次性增量补丁：给已有历史日报补 charts.intraday 与 charts.indexChanges。

只改这两个空字段，不碰 summary / ladder / 判断字段等已核验数据。
数据源复用 backfill_history 里的函数：
  - intraday     新浪 5 分钟线（避开东财 push2 限流）
  - indexChanges 腾讯指数日线

跑之前请确认 data/reports 已备份。可重复执行（幂等：字段有数据就跳过）。

用法：
  python scripts/patch_reports_intraday.py            # 补全部日报
  python scripts/patch_reports_intraday.py --date 2026-12-08
  python scripts/patch_reports_intraday.py --dry-run
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import backfill_history as b  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
REPORTS = ROOT / 'data' / 'reports'


def is_empty_pair(value: object, keys: tuple[str, ...]) -> bool:
    """字段不存在，或所有 key 都是空序列/0，视为可补。"""
    if not isinstance(value, dict):
        return True
    for k in keys:
        v = value.get(k)
        if v is None:
            continue
        if isinstance(v, (list, dict)) and len(v) == 0:
            continue
        if v == 0:
            continue
        return False
    return True


def main() -> int:
    ap = argparse.ArgumentParser(description='增量补分时与指数涨跌幅')
    ap.add_argument('--date', help='只处理某一天 YYYY-MM-DD')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    files = sorted(glob.glob(str(REPORTS / '20*.json')))
    if args.date:
        files = [f for f in files if os.path.basename(f) == f'{args.date}.json']
    if not files:
        print('没有匹配的日报文件')
        return 1

    dates_iso = [os.path.basename(f)[:-5] for f in files]
    print(f'待处理 {len(files)} 份日报：{dates_iso}')

    if args.dry_run:
        print('--dry-run，退出')
        return 0

    # 一次抓分时（新浪，覆盖近 2 个月），循环内只做切片
    print('\n[1] 抓取新浪 5 分钟分时')
    intraday_by_day = b.fetch_index_intraday_sina(dates_iso)
    print(f'  拿到 {len(intraday_by_day)} 天的分时')

    print('\n[2] 抓取六指数涨跌幅（腾讯日线）')
    changes_by_day = {iso: b.build_index_changes(iso) for iso in dates_iso}

    print('\n[3] 写入日报')
    patched = 0
    for f, iso in zip(files, dates_iso):
        with open(f, encoding='utf-8') as fh:
            report = json.load(fh)
        charts = report.setdefault('charts', {})
        changed = []

        cur_intraday = charts.get('intraday')
        if is_empty_pair(cur_intraday, ('times', 'prices')):
            new = intraday_by_day.get(iso)
            if new and new.get('times'):
                charts['intraday'] = new
                changed.append(f'intraday({len(new["times"])}点)')

        cur_ic = charts.get('indexChanges')
        if is_empty_pair(cur_ic, ('names', 'changes')):
            new = changes_by_day.get(iso)
            if new and new.get('names'):
                charts['indexChanges'] = new
                changed.append(f'indexChanges({len(new["names"])}指数)')

        if changed:
            with open(f, 'w', encoding='utf-8') as fh:
                json.dump(report, fh, ensure_ascii=False, indent=2)
            patched += 1
            print(f'  ✓ {iso}: ' + ' / '.join(changed))
        else:
            print(f'  - {iso}: 跳过（已有数据或源无数据）')

    print(f'\n完成：{patched}/{len(files)} 份有改动')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
