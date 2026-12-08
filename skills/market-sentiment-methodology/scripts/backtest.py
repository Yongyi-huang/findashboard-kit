#!/usr/bin/env python3
"""
阈值回测
==================================================================
验证两件事：
1. 温度六档的划分是否合理（各档出现频率、档位与次日收益的关系）
2. 按建议仓位操作，相对满仓是否更稳

用法：
    python3 scripts/backtest.py collect              # 采集涨跌停历史（可断点续传）
    python3 scripts/backtest.py run                  # 用缓存 + 指数数据回测
    python3 scripts/backtest.py run --text           # 可读摘要
    python3 scripts/backtest.py import history.csv   # 导入外部历史数据（突破 30 日上限）

数据来源：
    data/index-daily.csv   指数日线（date,close,turnover）—— 来自 Wind
    data/limit-cache.json  每日涨跌停结构 —— collect 子命令用 akshare 采集
    外部 CSV               同花顺 / Choice / 聚源导出 —— import 子命令导入

广度因子的三条补齐路径（按推荐顺序）：
    1. **import 外部 CSV** —— 唯一能一次性拿到 60+ 交易日完整口径的办法
    2. **每天跑一次 collect** —— 涨跌家数只有当日数据，但逐日累积能补出历史
    3. 都不做 → 广度因子缺失，温度按剩余五因子归一，置信度上限 75%，
       **回测结论对广度因子不成立**
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import sys
import time
from datetime import datetime
from typing import Any

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

import score  # noqa: E402

DATA_DIR = os.path.join(ROOT, "data")
CACHE_PATH = os.path.join(DATA_DIR, "limit-cache.json")
INDEX_PATH = os.path.join(DATA_DIR, "index-daily.csv")
RESULT_PATH = os.path.join(DATA_DIR, "backtest-result.json")

THROTTLE_SECONDS = 2.5
MAX_DAYS = 200


def _as_int(value: Any) -> int | None:
    try:
        if value is None or value == "":
            return None
        return int(float(value))
    except (TypeError, ValueError):
        return None


def _as_float(value: Any) -> float | None:
    try:
        if value is None or value == "":
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


# ------------------------------------------------------------------
# 采集
# ------------------------------------------------------------------

def load_cache() -> dict[str, dict]:
    if not os.path.exists(CACHE_PATH):
        return {}
    try:
        with open(CACHE_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError):
        return {}


def save_cache(cache: dict[str, dict]) -> None:
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(CACHE_PATH, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False, indent=1, sort_keys=True)


def is_rate_limited(exc: Exception) -> bool:
    text = f"{type(exc).__name__}: {exc}"
    return "RateLimit" in text or "限流" in text or "断开了连接" in text


def is_too_old(exc: Exception) -> bool:
    """akshare 的涨跌停池只保留最近 30 个交易日，超期会在本地抛 ValueError。"""
    return "最近 30 个交易日" in str(exc) or "只能获取最近" in str(exc)


def collect_breadth(ak: Any) -> dict:
    """当日广度：涨跌家数 + 中位数涨幅 + 大面股 + 成交额。

    ⚠️ `stock_market_activity_legu` 与 `stock_zh_a_spot_em` 都**只有当日数据**，
    历史日期取不到。所以这段只在「今天」跑 —— 目的是逐日累积出广度历史，
    而不是回补历史。
    """
    out: dict[str, Any] = {
        "advance": None,
        "decline": None,
        "medianChange": None,
        "bigDropCount": None,
        "turnover": None,
    }

    try:
        rows_df = ak.stock_market_activity_legu()
        rows = rows_df.to_dict("records") if rows_df is not None else []
        if rows and "item" in rows[0]:
            mapping = {str(r.get("item")): r.get("value") for r in rows}
            out["advance"] = _as_int(mapping.get("上涨"))
            out["decline"] = _as_int(mapping.get("下跌"))
    except Exception:  # noqa: BLE001
        pass

    time.sleep(THROTTLE_SECONDS)

    try:
        rows_df = ak.stock_zh_a_spot_em()
        rows = rows_df.to_dict("records") if rows_df is not None else []
        changes: list[float] = []
        big_drop = 0
        turnover = 0.0
        for row in rows:
            chg = _as_float(row.get("涨跌幅"))
            if chg is None:
                continue
            changes.append(chg)
            if chg <= -7:
                big_drop += 1
            amount = _as_float(row.get("成交额"))
            if amount is not None:
                turnover += amount

        if changes:
            changes.sort()
            mid = len(changes) // 2
            out["medianChange"] = round(
                changes[mid] if len(changes) % 2 else (changes[mid - 1] + changes[mid]) / 2, 3
            )
            out["bigDropCount"] = big_drop
            if turnover:
                out["turnover"] = round(turnover / 1e8, 1)
            if out["advance"] is None:
                out["advance"] = sum(1 for c in changes if c > 0)
                out["decline"] = sum(1 for c in changes if c < 0)
    except Exception:  # noqa: BLE001
        pass

    return out


def collect_one(ak: Any, date: str, with_breadth: bool = False) -> dict:
    """取单日涨跌停结构。三个池子各自独立，失败则该字段为 None。

    `with_breadth=True` 时额外取当日广度（仅今天有意义，历史日期取不到）。
    """
    result: dict[str, Any] = {
        "limitUp": None,
        "limitDown": None,
        "brokenLimit": None,
        "maxBoard": None,
        "boardDistribution": None,
        "sectorLimitUp": None,
        "advance": None,
        "decline": None,
        "medianChange": None,
        "bigDropCount": None,
        "turnover": None,
    }

    rows_df = ak.stock_zt_pool_em(date=date)
    rows = rows_df.to_dict("records") if rows_df is not None else []
    if rows:
        dist: dict[str, int] = {}
        by_sector: dict[str, int] = {}
        max_board = 0
        for row in rows:
            board = int(row.get("连板数") or 1)
            max_board = max(max_board, board)
            key = str(board) if board < 6 else "6+"
            dist[key] = dist.get(key, 0) + 1
            sector = row.get("所属行业")
            if sector:
                by_sector[str(sector)] = by_sector.get(str(sector), 0) + 1
        result["limitUp"] = len(rows)
        result["maxBoard"] = max_board
        result["boardDistribution"] = dist
        result["sectorLimitUp"] = by_sector

    time.sleep(THROTTLE_SECONDS)
    dt_df = ak.stock_zt_pool_dtgc_em(date=date)
    dt_rows = dt_df.to_dict("records") if dt_df is not None else []
    # 空结果一律记 None（缺失），不能记 0 —— 0 会被当成"当日无跌停"参与打分
    result["limitDown"] = len(dt_rows) if dt_rows else None

    time.sleep(THROTTLE_SECONDS)
    zb_df = ak.stock_zt_pool_zbgc_em(date=date)
    zb_rows = zb_df.to_dict("records") if zb_df is not None else []
    result["brokenLimit"] = len(zb_rows) if zb_rows else None

    if with_breadth:
        time.sleep(THROTTLE_SECONDS)
        result.update(collect_breadth(ak))

    return result


def cmd_collect(args: argparse.Namespace) -> int:
    try:
        import akshare as ak
    except ImportError:
        print("错误：未安装 akshare（pip install akshare）", file=sys.stderr)
        return 3

    with open(INDEX_PATH, "r", encoding="utf-8-sig") as f:
        dates = [row["date"] for row in csv.DictReader(f)]

    if args.limit:
        dates = dates[-args.limit:]

    cache = load_cache()
    todo = [d for d in dates if d.replace("-", "") not in cache]
    print(f"指数日线 {len(dates)} 天，已缓存 {len(cache)} 天，待采集 {len(todo)} 天")
    if not todo:
        print("无需采集。")
        return 0

    print(f"限流保护：每次调用间隔 {THROTTLE_SECONDS}s，遇到限流立即停止并保存进度。")
    print("注意：akshare 涨跌停池只保留最近 30 个交易日，超期日期会被跳过。\n")

    done = 0
    skipped = 0
    today_key = datetime.now().strftime("%Y%m%d")
    breadth_days = 0
    for date in todo:
        key = date.replace("-", "")
        # 广度只有当日数据，所以只有「今天」才取；逐日跑 collect 才能累积出广度历史
        with_breadth = key == today_key
        try:
            cache[key] = collect_one(ak, key, with_breadth=with_breadth)
        except Exception as exc:  # noqa: BLE001
            if is_too_old(exc):
                skipped += 1
                continue
            save_cache(cache)
            if is_rate_limited(exc):
                print(f"\n{date} 触发限流，已保存进度（{len(cache)} 天）。", file=sys.stderr)
                print("等待 5-40 分钟后重新运行 collect 续传。", file=sys.stderr)
                print("期间不要重复调用东方财富接口，否则会延长限流。", file=sys.stderr)
                return 4
            print(f"\n{date} 采集失败：{type(exc).__name__}: {exc}", file=sys.stderr)
            print("已保存进度，可稍后续传。", file=sys.stderr)
            return 5
        if with_breadth and cache[key].get("advance") is not None:
            breadth_days += 1
        done += 1
        if done % 5 == 0 or done == len(todo) - skipped:
            save_cache(cache)
            print(f"  进度 {done} 天（最新 {date}）")
        time.sleep(THROTTLE_SECONDS)

    save_cache(cache)
    print(f"\n采集完成：新增 {done} 天，缓存共 {len(cache)} 天，跳过超期 {skipped} 天。")
    if breadth_days:
        print(f"已取得当日广度（涨跌家数/中位数涨幅/大面股）。每天跑一次 collect 即可累积广度历史。")
    else:
        print("本次未取得广度数据（只有今天能取）。广度因子缺失时置信度上限 75%。")
    if skipped:
        print("超期日期需要其他数据源（同花顺 / Choice / 聚源导出），或每天跑一次 collect 逐日累积。")
    return 0


# ------------------------------------------------------------------
# 外部历史数据导入
# ------------------------------------------------------------------

# 表头别名：同花顺 / Choice / 聚源导出的列名各不相同，全部归一到内部字段名
COLUMN_ALIASES: dict[str, list[str]] = {
    "date": ["date", "日期", "trade_date", "交易日期", "时间"],
    "advance": ["advance", "上涨家数", "上涨", "up", "upcount"],
    "decline": ["decline", "下跌家数", "下跌", "down", "downcount"],
    "medianChange": ["medianchange", "median_change", "median", "中位数涨跌幅", "中位数涨幅", "个股中位数涨跌幅"],
    "limitUp": ["limitup", "limit_up", "涨停家数", "涨停", "涨停数"],
    "limitDown": ["limitdown", "limit_down", "跌停家数", "跌停", "跌停数"],
    "brokenLimit": ["brokenlimit", "broken_limit", "broken", "炸板家数", "炸板", "炸板数"],
    "bigDropCount": ["bigdropcount", "big_drop", "bigdrop", "大面股", "大跌家数", "跌幅7%以上家数"],
    "maxBoard": ["maxboard", "max_board", "最高连板", "连板高度", "最高板"],
    "turnover": ["turnover", "成交额", "amount", "成交金额"],
    "close": ["close", "收盘", "收盘价", "指数收盘", "上证收盘"],
    "boardDistribution": ["boarddistribution", "board_distribution", "连板分布"],
}

# 需要写进 limit-cache.json 的字段
CACHE_FIELDS = [
    "advance", "decline", "medianChange", "limitUp", "limitDown",
    "brokenLimit", "bigDropCount", "maxBoard", "turnover",
]


def normalize_header(name: str) -> str:
    """表头归一：去 BOM、去空白、去单位括号、小写。"""
    text = name.replace("\ufeff", "").strip().lower()
    for sep in ("(", "（", "[", "【"):
        if sep in text:
            text = text.split(sep)[0]
    return text.replace(" ", "").replace("_", "").replace("-", "")


def map_headers(fieldnames: list[str]) -> dict[str, str]:
    """CSV 表头 → 内部字段名。返回 {内部字段: 原始列名}。"""
    normalized = {normalize_header(f): f for f in fieldnames if f}
    mapping: dict[str, str] = {}
    for internal, aliases in COLUMN_ALIASES.items():
        for alias in aliases:
            key = normalize_header(alias)
            if key in normalized:
                mapping[internal] = normalized[key]
                break
    return mapping


def parse_board_distribution(raw: str) -> dict[str, int] | None:
    """连板分布支持 JSON（{"1":31,"2":12}）或 `1:31;2:12` 两种写法。"""
    text = raw.strip()
    if not text:
        return None
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return {str(k): int(v) for k, v in parsed.items() if _as_int(v) is not None}
    except (ValueError, TypeError):
        pass
    out: dict[str, int] = {}
    for part in text.replace(",", ";").split(";"):
        if ":" not in part:
            continue
        k, _, v = part.partition(":")
        count = _as_int(v)
        if count is not None:
            out[k.strip()] = count
    return out or None


def cmd_import(args: argparse.Namespace) -> int:
    """把外部历史 CSV 合并进 limit-cache.json（与 index-daily.csv）。

    这是突破 akshare 30 个交易日上限、补齐广度因子的唯一现实路径。
    """
    path = args.path
    if not os.path.exists(path):
        print(f"错误：文件不存在 {path}", file=sys.stderr)
        return 2

    with open(path, "r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        if not reader.fieldnames:
            print("错误：CSV 没有表头", file=sys.stderr)
            return 2
        mapping = map_headers(list(reader.fieldnames))
        rows = list(reader)

    if "date" not in mapping:
        print(
            f"错误：找不到日期列。已识别的列：{sorted(mapping)}\n"
            f"原始表头：{reader.fieldnames}",
            file=sys.stderr,
        )
        return 2

    missing_cols = [c for c in CACHE_FIELDS if c not in mapping]
    if len(missing_cols) == len(CACHE_FIELDS):
        print("错误：除日期外没有识别到任何可用字段。", file=sys.stderr)
        print(f"原始表头：{reader.fieldnames}", file=sys.stderr)
        print("支持字段：" + "、".join(COLUMN_ALIASES), file=sys.stderr)
        return 2

    cache = load_cache()
    index_rows = load_index()
    index_by_date = {row["date"]: row for row in index_rows}

    added = 0
    updated = 0
    index_added = 0
    skipped = 0

    for row in rows:
        raw_date = (row.get(mapping["date"]) or "").strip()
        if not raw_date:
            skipped += 1
            continue
        digits = "".join(ch for ch in raw_date if ch.isdigit())
        if len(digits) < 8:
            skipped += 1
            continue
        compact = digits[:8]
        iso = f"{compact[:4]}-{compact[4:6]}-{compact[6:8]}"

        entry = cache.get(compact, {})
        before = dict(entry)
        for field in CACHE_FIELDS:
            col = mapping.get(field)
            if not col:
                continue
            value = row.get(col)
            if field == "turnover":
                number = _as_float(value)
                # 元 → 亿元
                if number is not None and number > 1e6:
                    number = round(number / 1e8, 1)
                entry[field] = number
            elif field == "medianChange":
                entry[field] = _as_float(value)
            else:
                entry[field] = _as_int(value)

        if "boardDistribution" in mapping:
            dist = parse_board_distribution(row.get(mapping["boardDistribution"]) or "")
            if dist:
                entry["boardDistribution"] = dist

        entry["source"] = "external"
        cache[compact] = entry
        if before:
            updated += 1
        else:
            added += 1

        # 指数收盘价：回测算次日收益要用
        if "close" in mapping:
            close = _as_float(row.get(mapping["close"]))
            if close is not None:
                turnover_value = entry.get("turnover")
                if turnover_value is None:
                    turnover_value = index_by_date.get(iso, {}).get("turnover", 0.0)
                if iso in index_by_date:
                    index_by_date[iso]["close"] = close
                else:
                    index_by_date[iso] = {"date": iso, "close": close, "turnover": turnover_value or 0.0}
                    index_added += 1

    save_cache(cache)

    if index_added or "close" in mapping:
        merged = sorted(index_by_date.values(), key=lambda r: r["date"])
        with open(INDEX_PATH, "w", encoding="utf-8", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=["date", "close", "turnover"])
            writer.writeheader()
            for row in merged:
                writer.writerow(row)

    breadth_days = sum(
        1 for v in cache.values()
        if v.get("advance") is not None or v.get("medianChange") is not None
    )
    print(f"导入完成：新增 {added} 天，更新 {updated} 天，跳过 {skipped} 行（日期无法解析）")
    print(f"缓存共 {len(cache)} 天，其中 {breadth_days} 天有广度数据")
    if index_added:
        print(f"指数日线新增 {index_added} 天")
    if missing_cols:
        print(f"CSV 未提供这些字段（保持缺失，不影响运行）：{'、'.join(missing_cols)}")
    print("\n下一步：python3 scripts/backtest.py run --text")
    return 0


# ------------------------------------------------------------------
# 回测
# ------------------------------------------------------------------

def load_index() -> list[dict]:
    with open(INDEX_PATH, "r", encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    out = []
    for row in rows:
        out.append({
            "date": row["date"],
            "close": float(row["close"]),
            # 元 → 亿元
            "turnover": round(float(row["turnover"]) / 1e8, 1),
        })
    return out


def _promotion(prev: dict, now: dict, from_key: str, to_key: str) -> float | None:
    """N 进 N+1 晋级率 = 今日 (N+1) 板家数 / 昨日 N 板家数。

    连板分布的 key 是 "1"~"5" 与 "6+"，所以只能算到 4进5；
    5进6 被 "6+" 桶合并，无法还原，不算。
    """
    base = sum(v for k, v in prev.items() if k == from_key)
    if base <= 0:
        return None
    nxt = sum(v for k, v in now.items() if k == to_key)
    return round(nxt / base, 3)


def build_snapshots(cache: dict[str, dict], index: list[dict]) -> list[tuple[str, dict, float | None]]:
    """按日期构造 snapshot。返回 (日期, snapshot, 次日收益率%)。"""
    by_date = {row["date"]: row for row in index}
    dates = sorted(by_date)

    limit_up_series: list[float] = []
    turnover_series: list[float] = []
    temps: list[float] = []
    prev_dist: dict[str, int] | None = None
    out: list[tuple[str, dict, float | None]] = []

    for i, date in enumerate(dates):
        key = date.replace("-", "")
        day = cache.get(key)
        idx = by_date[date]

        next_ret = None
        if i + 1 < len(dates):
            nxt = by_date[dates[i + 1]]
            next_ret = (nxt["close"] - idx["close"]) / idx["close"] * 100

        # 成交额优先用外部导入/当日采集的数值，其次用指数 CSV
        turnover = (day or {}).get("turnover") or idx["turnover"]
        turnover_series.append(turnover)
        if day and day.get("limitUp") is not None:
            limit_up_series.append(day["limitUp"])

        turnover_ma20 = (
            round(sum(turnover_series[-20:]) / len(turnover_series[-20:]), 1)
            if len(turnover_series) >= 5 else None
        )
        limit_up_ma20 = (
            round(sum(limit_up_series[-20:]) / len(limit_up_series[-20:]), 1)
            if len(limit_up_series) >= 5 else None
        )

        promotion = None
        promo34 = None
        promo45 = None
        if day and prev_dist and day.get("boardDistribution"):
            now_dist = day["boardDistribution"]
            promotion = _promotion(prev_dist, now_dist, "2", "3")
            promo34 = _promotion(prev_dist, now_dist, "3", "4")
            promo45 = _promotion(prev_dist, now_dist, "4", "5")

        # 广度：外部导入或当日采集才有；历史日期一律缺失
        day_breadth: dict[str, Any] = {}
        if day:
            for field in ("advance", "decline", "medianChange"):
                value = day.get(field)
                if value is not None:
                    day_breadth[field] = value

        missing_notes: list[str] = []
        if not day_breadth.get("medianChange") and not (
            day_breadth.get("advance") is not None and day_breadth.get("decline") is not None
        ):
            missing_notes.append("breadth（该日无涨跌家数与中位数涨幅）")

        snap = {
            "meta": {
                "date": date,
                "source": "backtest",
                "prevTemp": temps[-1] if temps else None,
                "missing": missing_notes,
            },
            "breadth": day_breadth,
            "limits": {
                "limitUp": (day or {}).get("limitUp"),
                "limitDown": (day or {}).get("limitDown"),
                "brokenLimit": (day or {}).get("brokenLimit"),
                "bigDropCount": (day or {}).get("bigDropCount"),
                "maxBoard": (day or {}).get("maxBoard"),
                "boardDistribution": (day or {}).get("boardDistribution"),
                "promotion2to3": promotion,
                "promotion3to4": promo34,
                "promotion4to5": promo45,
            },
            "volume": {"turnover": turnover, "turnoverMa20": turnover_ma20},
            "funds": {},
            "indices": [{"name": "上证指数", "close": idx["close"]}],
            "sectors": [],
            "ladder": [],
            "history": {
                "temps": list(temps),
                "limitUpMa20": limit_up_ma20,
                "turnoverMa20": turnover_ma20,
            },
        }
        out.append((date, snap, next_ret))

        report = score.build_report(snap)
        if report["temperature"]["score"] is not None:
            temps.append(report["temperature"]["score"])
        if day and day.get("boardDistribution"):
            prev_dist = day["boardDistribution"]

    return out


def pearson(xs: list[float], ys: list[float]) -> float | None:
    n = len(xs)
    if n < 3:
        return None
    mx = sum(xs) / n
    my = sum(ys) / n
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = sum((x - mx) ** 2 for x in xs)
    dy = sum((y - my) ** 2 for y in ys)
    if dx <= 0 or dy <= 0:
        return None
    return num / (dx ** 0.5 * dy ** 0.5)


def mean(values: list[float]) -> float | None:
    return sum(values) / len(values) if values else None


def run_backtest() -> dict:
    cache = load_cache()
    index = load_index()
    if not cache:
        raise SystemExit("错误：没有涨跌停缓存，先运行 collect")

    rows = build_snapshots(cache, index)

    records: list[dict] = []
    for date, snap, next_ret in rows:
        report = score.build_report(snap)
        temp = report["temperature"]
        records.append({
            "date": date,
            "temp": temp["score"],
            "level": temp["level"],
            "confidence": temp["confidence"],
            "v1": report["temperatureV1"]["score"],
            "phase": report["phase"]["value"] if report["phase"]["available"] else None,
            "position": report["verdict"]["position"],
            "nextReturn": next_ret,
        })

    usable = [r for r in records if r["temp"] is not None and r["nextReturn"] is not None]

    level_stats: dict[str, dict] = {}
    for r in usable:
        entry = level_stats.setdefault(r["level"], {"count": 0, "returns": []})
        entry["count"] += 1
        entry["returns"].append(r["nextReturn"])
    for level, entry in level_stats.items():
        rets = entry.pop("returns")
        entry["meanNextReturn"] = round(mean(rets), 3) if rets else None
        entry["winRate"] = round(sum(1 for x in rets if x > 0) / len(rets), 3) if rets else None

    phase_stats: dict[str, dict] = {}
    for r in usable:
        if not r["phase"]:
            continue
        entry = phase_stats.setdefault(r["phase"], {"count": 0, "returns": []})
        entry["count"] += 1
        entry["returns"].append(r["nextReturn"])
    for phase, entry in phase_stats.items():
        rets = entry.pop("returns")
        entry["meanNextReturn"] = round(mean(rets), 3) if rets else None
        entry["winRate"] = round(sum(1 for x in rets if x > 0) / len(rets), 3) if rets else None

    temps = [r["temp"] for r in usable]
    rets = [r["nextReturn"] for r in usable]
    v1s = [r["v1"] for r in usable if r["v1"] is not None]

    # 策略净值：按建议仓位（成/10）参与次日涨跌
    strategy = sum((r["position"] / 10) * r["nextReturn"] for r in usable if r["position"] is not None)
    buy_hold = sum(rets)

    breadth_days = sum(
        1 for _, snap, _ in rows
        if snap["breadth"].get("advance") is not None or snap["breadth"].get("medianChange") is not None
    )
    constraints: list[str] = []
    if breadth_days == 0:
        constraints.append("广度因子全程缺失（无涨跌家数与中位数涨幅），置信度上限 75%")
        constraints.append("回测结论对广度因子不成立")
    elif breadth_days < len(rows):
        constraints.append(
            f"广度因子只有 {breadth_days}/{len(rows)} 天可用，其余日期按五因子归一"
        )
    else:
        constraints.append("广度因子全程可用，本次回测口径完整")
    constraints.append("指数用上证指数，量能因子用沪市成交额（比值口径，量纲一致）")
    constraints.append("未计入交易成本与滑点")
    if len(usable) < 60:
        constraints.append(
            f"可用样本 {len(usable)} 天，少于校准所需的 60 个交易日 —— 只能做方向性检查，不能校准阈值"
        )

    return {
        "meta": {
            "days": len(records),
            "usableDays": len(usable),
            "dateRange": [records[0]["date"], records[-1]["date"]] if records else None,
            "cachedDays": len(cache),
            "breadthDays": breadth_days,
            "constraints": constraints,
        },
        "levelStats": level_stats,
        "phaseStats": phase_stats,
        "correlation": {
            "tempVsNextReturn": round(pearson(temps, rets), 3) if pearson(temps, rets) is not None else None,
            "v1VsNextReturn": round(pearson(v1s, rets), 3) if len(v1s) == len(rets) and pearson(v1s, rets) is not None else None,
        },
        "strategy": {
            "positionWeightedReturn": round(strategy, 2),
            "buyAndHoldReturn": round(buy_hold, 2),
            "excess": round(strategy - buy_hold, 2),
        },
        "tempRange": {
            "min": min(temps) if temps else None,
            "max": max(temps) if temps else None,
            "mean": round(mean(temps), 2) if temps else None,
        },
        "records": records,
    }


def to_text(result: dict) -> str:
    meta = result["meta"]
    lines = ["=== 阈值回测结果 ==="]
    lines.append(f"区间 {meta['dateRange'][0]} ~ {meta['dateRange'][1]}，"
                 f"共 {meta['days']} 天，可用 {meta['usableDays']} 天")
    lines.append("")
    lines.append("--- 温度档位分布与次日收益 ---")
    order = ["过热", "活跃", "正常", "偏冷", "次冰", "深冰"]
    for level in order:
        s = result["levelStats"].get(level)
        if not s:
            lines.append(f"  {level:<4} 未出现")
            continue
        lines.append(f"  {level:<4} {s['count']:>3} 天  次日均值 {s['meanNextReturn']:+.3f}%  "
                     f"胜率 {s['winRate']:.0%}")
    lines.append("")
    lines.append("--- 相位与次日收益 ---")
    for phase, s in result["phaseStats"].items():
        lines.append(f"  {phase:<4} {s['count']:>3} 天  次日均值 {s['meanNextReturn']:+.3f}%  "
                     f"胜率 {s['winRate']:.0%}")
    lines.append("")
    lines.append("--- 相关性 ---")
    corr = result["correlation"]
    lines.append(f"  温度 v2 vs 次日收益: {corr['tempVsNextReturn']}")
    lines.append(f"  温度 v1 vs 次日收益: {corr['v1VsNextReturn']}")
    lines.append("")
    lines.append("--- 仓位策略 ---")
    st = result["strategy"]
    lines.append(f"  按建议仓位累计: {st['positionWeightedReturn']:+.2f}%")
    lines.append(f"  满仓持有累计:   {st['buyAndHoldReturn']:+.2f}%")
    lines.append(f"  差额:           {st['excess']:+.2f}%")
    lines.append("")
    lines.append("--- 温度分布 ---")
    tr = result["tempRange"]
    lines.append(f"  最低 {tr['min']}° / 最高 {tr['max']}° / 均值 {tr['mean']}°")
    lines.append("")
    lines.append("--- 约束（必读）---")
    for c in meta["constraints"]:
        lines.append(f"  ! {c}")
    return "\n".join(lines)


def cmd_run(args: argparse.Namespace) -> int:
    result = run_backtest()
    with open(RESULT_PATH, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    if args.text:
        print(to_text(result))
    else:
        print(json.dumps({k: v for k, v in result.items() if k != "records"},
                         ensure_ascii=False, indent=2))
    print(f"\n完整结果（含逐日记录）已写入 {RESULT_PATH}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="阈值回测")
    sub = parser.add_subparsers(dest="command", required=True)

    p_collect = sub.add_parser("collect", help="采集涨跌停历史（可续传）")
    p_collect.add_argument("--limit", type=int, help="只采最近 N 个交易日")

    p_run = sub.add_parser("run", help="执行回测")
    p_run.add_argument("--text", action="store_true", help="可读摘要")

    p_import = sub.add_parser("import", help="导入外部历史 CSV（突破 30 日上限、补齐广度）")
    p_import.add_argument("path", help="CSV 路径（同花顺 / Choice / 聚源导出）")

    args = parser.parse_args()
    if args.command == "collect":
        return cmd_collect(args)
    if args.command == "import":
        return cmd_import(args)
    return cmd_run(args)


if __name__ == "__main__":
    sys.exit(main())
