#!/usr/bin/env python3
"""backtest.py 的 import / build_snapshots 自检（离线，不联网）。

    python3 skills/market-sentiment-methodology/tests/test_backtest_import.py

覆盖：
  1. 表头别名归一（中英文、带单位括号、带 BOM）
  2. 成交额单位自动判断（元 → 亿元）
  3. 连板分布两种写法（JSON / `1:31;2:12`）
  4. import 合并进缓存且不破坏已有日期
  5. build_snapshots 用上广度字段与多级晋级率
  6. 缺失字段保持 None，不编造 0
"""
from __future__ import annotations

import csv
import json
import os
import shutil
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

import backtest  # noqa: E402

PASSED = 0
FAILED = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global PASSED, FAILED
    if cond:
        PASSED += 1
        print(f"  ✅ {name}")
    else:
        FAILED += 1
        print(f"  ❌ {name} {detail}")


def write_csv(path: str, header: list[str], rows: list[list[str]]) -> None:
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(header)
        writer.writerows(rows)


def main() -> int:
    print("[1] 表头别名归一")
    mapping = backtest.map_headers([
        "日期", "上涨家数", "下跌家数", "中位数涨跌幅(%)", "涨停家数",
        "跌停家数", "炸板家数", "大面股", "最高连板", "成交额(元)", "收盘", "连板分布",
    ])
    check("中文表头全部识别", all(
        k in mapping for k in
        ["date", "advance", "decline", "medianChange", "limitUp", "limitDown",
         "brokenLimit", "bigDropCount", "maxBoard", "turnover", "close", "boardDistribution"]
    ), str(sorted(mapping)))
    check("单位括号被剥离", mapping.get("medianChange") == "中位数涨跌幅(%)")
    en = backtest.map_headers(["trade_date", "advance", "decline", "limit_up", "max_board", "close"])
    check("英文表头可识别", en.get("date") == "trade_date" and en.get("limitUp") == "limit_up")
    check("未知列被忽略", "foo" not in backtest.map_headers(["date", "foo"]))

    print("\n[2] 连板分布解析")
    check("JSON 写法", backtest.parse_board_distribution('{"1":31,"2":12}') == {"1": 31, "2": 12})
    check("分号写法", backtest.parse_board_distribution("1:31;2:12") == {"1": 31, "2": 12})
    check("空值返回 None", backtest.parse_board_distribution("  ") is None)

    print("\n[3] import 合并与单位换算")
    backup_cache = backtest.CACHE_PATH + ".bak"
    backup_index = backtest.INDEX_PATH + ".bak"
    shutil.copyfile(backtest.CACHE_PATH, backup_cache)
    shutil.copyfile(backtest.INDEX_PATH, backup_index)

    try:
        tmp = tempfile.mkdtemp()
        csv_path = os.path.join(tmp, "history.csv")
        write_csv(
            csv_path,
            ["日期", "上涨家数", "下跌家数", "中位数涨跌幅", "涨停家数", "跌停家数",
             "炸板家数", "大面股", "最高连板", "成交额", "收盘", "连板分布"],
            [
                ["2026-11-02", "2410", "2680", "-0.35", "43", "12", "18", "86", "5",
                 "1720050000000", "3960.12", '{"1":31,"2":8,"3":3,"4":1}'],
                ["2026-11-03", "3120", "1890", "0.62", "68", "4", "11", "31", "6",
                 "19300.8", "3998.44", "1:42;2:15;3:7;4:3;5:1"],
                ["2026-11-04", "1650", "3420", "-1.12", "21", "31", "26", "214", "4",
                 "", "3941.07", ""],
            ],
        )

        class Args:
            path = csv_path

        rc = backtest.cmd_import(Args())
        check("import 返回 0", rc == 0, f"rc={rc}")

        cache = backtest.load_cache()
        check("三天都写进缓存", all(k in cache for k in ["20261102", "20261103", "20261104"]))
        check("广度字段写入", cache["20261102"]["advance"] == 2410 and cache["20261102"]["decline"] == 2680)
        check("中位数涨幅写入", cache["20261102"]["medianChange"] == -0.35)
        check("成交额元 → 亿元", cache["20261102"]["turnover"] == 17200.5,
              f"got {cache['20261102']['turnover']}")
        check("已是亿元的保持不变", cache["20261103"]["turnover"] == 19300.8,
              f"got {cache['20261103']['turnover']}")
        check("连板分布 JSON 写入", cache["20261102"]["boardDistribution"] == {"1": 31, "2": 8, "3": 3, "4": 1})
        check("连板分布分号写入", cache["20261103"]["boardDistribution"] == {"1": 42, "2": 15, "3": 7, "4": 3, "5": 1})
        check("缺失字段保持 None，不编造 0", cache["20261104"]["turnover"] is None)
        check("source 标记为 external", cache["20261102"].get("source") == "external")

        print("\n[4] build_snapshots 用上广度与多级晋级率")
        index = backtest.load_index()
        rows = backtest.build_snapshots(cache, index)
        by_date = {d: snap for d, snap, _ in rows}

        snap02 = by_date.get("2026-11-02")
        check("广度进入 snapshot", snap02 is not None and snap02["breadth"].get("advance") == 2410)
        check("缺失广度的日期不再硬编码说明",
              snap02 is not None and snap02["meta"]["missing"] == [],
              str(snap02["meta"]["missing"]) if snap02 else "no snap")

        snap03 = by_date.get("2026-11-03")
        check("2进3 晋级率算出", snap03 is not None and snap03["limits"]["promotion2to3"] == round(7 / 8, 3),
              str(snap03["limits"]["promotion2to3"]) if snap03 else "no snap")
        check("3进4 晋级率算出", snap03 is not None and snap03["limits"]["promotion3to4"] == 1.0,
              str(snap03["limits"]["promotion3to4"]) if snap03 else "no snap")
        check("4进5 晋级率算出（前日 4 板 1 家 → 今日 5 板 1 家）",
              snap03 is not None and snap03["limits"]["promotion4to5"] == 1.0,
              str(snap03["limits"]["promotion4to5"]) if snap03 else "no snap")
        check("首日无前日分布 → 晋级率全 None",
              snap02 is not None and snap02["limits"]["promotion2to3"] is None)

        print("\n[5] 温度能算出且广度生效")
        if snap02 is not None:
            import score
            report = score.build_report(snap02)
            temp = report["temperature"]
            check("温度可计算", temp["score"] is not None)
            check("广度因子未缺失", "breadth" not in (temp.get("missing") or []),
                  str(temp.get("missing")))
            check("置信度高于无广度时的 0.75", temp["confidence"] > 0.75,
                  f"confidence={temp['confidence']}")
            print(f"     样例：温度 {temp['score']}° {temp['level']}，置信度 {temp['confidence']:.0%}")

        shutil.rmtree(tmp, ignore_errors=True)
    finally:
        shutil.copyfile(backup_cache, backtest.CACHE_PATH)
        shutil.copyfile(backup_index, backtest.INDEX_PATH)
        os.remove(backup_cache)
        os.remove(backup_index)
        print("\n（已还原 data/limit-cache.json 与 data/index-daily.csv）")

    print(f"\n{PASSED} 通过 / {FAILED} 失败")
    return 0 if FAILED == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
