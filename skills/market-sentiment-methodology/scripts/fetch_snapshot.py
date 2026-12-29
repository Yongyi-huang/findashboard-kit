#!/usr/bin/env python3
"""
市场情绪方法论 · 取数层
==================================================================
把当天客观盘面数据抓成 score.py 需要的 snapshot JSON。

设计原则：
1. **每个字段独立取数、独立失败**。任何一个接口挂掉都不影响其他字段，
   失败原因记入 meta.missing，由 score.py 决定缺失后怎么算。
2. **取数是加速器，不是前置条件**。全部失败时照样输出 snapshot（meta.missing 列全），
   学员可以照着 templates/manual-input.json 手工补数。
3. **只取客观盘面数据，不含任何判断**。判断由 score.py 的规则做。

依赖：pip install akshare

用法：
    python3 scripts/fetch_snapshot.py                      # 取今天
    python3 scripts/fetch_snapshot.py --date 20261207      # 取指定日
    python3 scripts/fetch_snapshot.py --out snap.json      # 写文件
    python3 scripts/fetch_snapshot.py --probe              # 只检查接口可用性，不取数
    python3 scripts/fetch_snapshot.py --merge manual.json  # 用手工数据覆盖/补齐

⚠️ 补历史日期（--date 非今天）时的行为：
    - 仅当日接口（全市场个股快照、行业板块实时行情）直接跳过并记入 meta.missing，
      绝不拿今天的数据冒充历史日期（免费实时接口没有历史）。
    - 指数日线 / 大盘资金流序列会截断到 <= 请求日期；请求日期本身没有数据的
      （非交易日、数据未出）同样记 missing。
    - 涨停/跌停/炸板三池接口带日期参数，可正确回溯。
    - 缺的字段用 templates/manual-input.json + --merge 手工补。

⚠️ 接口映射需要按你本地的 akshare 版本实测校准。akshare 的字段名和接口名会变，
   所有映射集中在下方 SOURCES 与各 fetch_* 函数里，改这一处即可。
   校准方法：先跑 --probe 看接口是否存在，再跑一次取数，对照行情软件核对数字。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

# 仓库根目录（本文件在 skills/market-sentiment-methodology/scripts/ 下，往上三层）
# 用于定位 data/intraday/ 这类与页面共享的数据目录。
PROJECT_ROOT = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", "..")
)

# ------------------------------------------------------------------
# 接口清单：字段 → akshare 接口。--probe 会逐个检查可用性。
# ------------------------------------------------------------------

SOURCES = {
    "breadth": ("stock_market_activity_legu", "涨跌家数（**仅当日**，且盘中不完整）"),
    "spot": ("stock_zh_a_spot_em", "全市场个股快照（用于中位数涨幅、大面股、成交额兜底）"),
    "limitUpPool": ("stock_zt_pool_em", "涨停池（连板数、行业、封板时间）"),
    "limitDownPool": ("stock_zt_pool_dtgc_em", "跌停池"),
    "brokenPool": ("stock_zt_pool_zbgc_em", "炸板池"),
    "indexDaily": ("index_zh_daily_em", "指数日线（收盘、成交额、MA60 偏离）"),
    "sectorNames": ("stock_board_industry_name_em", "行业板块涨跌幅"),
    "sectorFlow": ("stock_fund_flow_sector_rank_em", "行业板块资金流"),
    "marketFundFlow": ("stock_fund_flow_market_em", "大盘资金流"),
}

# 常用指数
INDICES = [
    ("上证指数", "sh000001"),
    ("深证成指", "sz399001"),
    ("创业板指", "sz399006"),
    ("科创50", "sh000688"),
]

MA60_WINDOW = 60

# 东方财富接口限流后的重试等待（秒）。首次限流约 5 分钟恢复，反复触发可能 40 分钟以上。
RETRY_BACKOFF_SECONDS = 10


# ------------------------------------------------------------------
# 归一化工具：兼容 DataFrame / list[dict] / dict，避免强依赖 pandas
# ------------------------------------------------------------------

def to_records(obj: Any) -> list[dict]:
    """把 akshare 返回对象统一成 list[dict]。"""
    if obj is None:
        return []
    if isinstance(obj, list):
        return [r for r in obj if isinstance(r, dict)]
    if isinstance(obj, dict):
        return [obj]
    to_dict = getattr(obj, "to_dict", None)
    if callable(to_dict):
        try:
            return to_dict("records")
        except TypeError:
            try:
                return to_dict()
            except Exception:
                return []
    return []


def pick(row: dict, *names: str) -> Any:
    """按候选列名取值，取第一个存在的。"""
    for name in names:
        if name in row and row[name] is not None:
            return row[name]
    return None


def as_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return float(str(value).replace(",", "").replace("%", ""))
    except (TypeError, ValueError):
        return None


def as_int(value: Any) -> int | None:
    f = as_float(value)
    return int(f) if f is not None else None


def date_str(date: str) -> str:
    """YYYYMMDD → YYYY-MM-DD"""
    return f"{date[:4]}-{date[4:6]}-{date[6:8]}"


def bj_today() -> str:
    """北京时间今天（YYYYMMDD）。是否「仅当日」接口可用的判断基准。"""
    return datetime.now(timezone(timedelta(hours=8))).strftime("%Y%m%d")


def norm_date_str(value: Any) -> str | None:
    """把 20261228 / 2026-12-28 / 2026/12/28 统一成 YYYY-MM-DD；无法解析返回 None。"""
    if value is None:
        return None
    s = str(value).strip().replace("/", "-").replace(".", "-").split(" ")[0]
    digits = s.replace("-", "")
    if len(digits) == 8 and digits.isdigit():
        return f"{digits[:4]}-{digits[4:6]}-{digits[6:8]}"
    return None


def prev_trading_date(date: str) -> str:
    """粗略取前一自然日（跳过周末）。真实交易日历应由 history 提供。"""
    d = datetime.strptime(date, "%Y%m%d") - timedelta(days=1)
    while d.weekday() >= 5:
        d -= timedelta(days=1)
    return d.strftime("%Y%m%d")


# ------------------------------------------------------------------
# 各字段取数：每个函数独立 try，失败返回 None 并由调用方记录
# ------------------------------------------------------------------

def fetch_breadth(ak: Any, date: str) -> dict | None:
    """涨跌家数。

    实测（akshare 1.20.70）：返回 item/value 纵向表，item 名为
    上涨 / 涨停 / 真实涨停 / st st*涨停 / 下跌 / 跌停 / 真实跌停 / st st*跌停 /
    平盘 / 停牌 / 活跃度 / 统计日期。

    ⚠️ 统计日期是**盘中时间戳**（如 11:30），说明该接口只有当日数据且盘中不完整。
    收盘前取到的涨跌家数不能用于正式日报。
    """
    rows = to_records(ak.stock_market_activity_legu())
    if not rows:
        return None

    result: dict[str, Any] = {}
    if len(rows) <= 15 and "item" in rows[0]:
        mapping = {str(r.get("item")): r.get("value") for r in rows}
        result["advance"] = as_int(pick(mapping, "上涨", "上涨家数"))
        result["decline"] = as_int(pick(mapping, "下跌", "下跌家数"))
        result["flat"] = as_int(pick(mapping, "平盘", "平盘家数"))
        result["limitUp"] = as_int(pick(mapping, "涨停", "涨停家数"))
        result["limitDown"] = as_int(pick(mapping, "跌停", "跌停家数"))
        result["realLimitUp"] = as_int(pick(mapping, "真实涨停"))
        result["realLimitDown"] = as_int(pick(mapping, "真实跌停"))
        stat_time = pick(mapping, "统计日期")
        result["statTime"] = str(stat_time) if stat_time else None
    else:
        target = date_str(date)
        row = next(
            (r for r in rows if norm_date_str(pick(r, "日期", "date", "day")) == target),
            None,
        )
        if row is None:
            # 没有请求日期的行就返回 None，绝不拿最后一行冒充
            return None
        result["advance"] = as_int(pick(row, "上涨家数", "上涨"))
        result["decline"] = as_int(pick(row, "下跌家数", "下跌"))
        result["flat"] = as_int(pick(row, "平盘家数", "平盘"))
        result["statTime"] = str(pick(row, "日期", "date", "day"))

    if result.get("advance") is None or result.get("decline") is None:
        return None

    # 数据实际日期必须等于请求日期：该接口只有「当天」数据，
    # 补历史日期时取到的是今天的数据，直接弃用（不冒充）。
    stat_date = norm_date_str(result.get("statTime"))
    if stat_date is not None and stat_date != date_str(date):
        sys.stderr.write(
            f"[fetch_snapshot] breadth 数据日期 {stat_date} != 请求日期 {date_str(date)}，弃用\n"
        )
        return None
    return result


def fetch_spot(ak: Any) -> dict | None:
    """全市场快照：算中位数涨幅、大面股家数，涨跌家数与成交额兜底。"""
    rows = to_records(ak.stock_zh_a_spot_em())
    if not rows:
        return None

    changes: list[float] = []
    big_drop = 0
    advance = decline = flat = 0
    turnover = 0.0

    for row in rows:
        chg = as_float(pick(row, "涨跌幅", "change"))
        if chg is None:
            continue
        changes.append(chg)
        if chg > 0:
            advance += 1
        elif chg < 0:
            decline += 1
        else:
            flat += 1
        if chg <= -7:
            big_drop += 1
        amount = as_float(pick(row, "成交额", "amount"))
        if amount is not None:
            turnover += amount

    if not changes:
        return None

    changes.sort()
    mid = len(changes) // 2
    median = changes[mid] if len(changes) % 2 else (changes[mid - 1] + changes[mid]) / 2

    return {
        "medianChange": round(median, 3),
        "bigDropCount": big_drop,
        "advance": advance,
        "decline": decline,
        "flat": flat,
        # 东方财富成交额单位为元，统一转亿元
        "turnover": round(turnover / 1e8, 1) if turnover else None,
        "total": len(changes),
    }


def fetch_limit_up_pool(ak: Any, date: str) -> dict | None:
    rows = to_records(ak.stock_zt_pool_em(date=date))
    if not rows:
        return None

    dist: dict[str, int] = {}
    by_sector: dict[str, int] = {}
    ladder: list[dict] = []
    max_board = 0

    for row in rows:
        board = as_int(pick(row, "连板数", "连续涨停", "board")) or 1
        max_board = max(max_board, board)
        key = str(board) if board < 6 else "6+"
        dist[key] = dist.get(key, 0) + 1

        sector = pick(row, "所属行业", "行业", "sector")
        if sector:
            by_sector[str(sector)] = by_sector.get(str(sector), 0) + 1

        ladder.append({
            "height": f"{board}板",
            "stock": pick(row, "名称", "name"),
            "code": pick(row, "代码", "code"),
            "tier": board,
            "sector": str(sector) if sector else None,
            "sealTime": pick(row, "首次封板时间", "封板时间"),
        })

    ladder.sort(key=lambda x: x["tier"], reverse=True)

    return {
        "limitUp": len(rows),
        "maxBoard": max_board,
        "boardDistribution": dist,
        "sectorLimitUp": by_sector,
        "ladder": ladder[:12],
    }


def fetch_pool_count(ak: Any, date: str, endpoint: str) -> int | None:
    fn = getattr(ak, endpoint, None)
    if fn is None:
        return None
    rows = to_records(fn(date=date))
    return len(rows) if rows else 0


def fetch_index(ak: Any, symbol: str, date: str) -> dict | None:
    """指数日线（按请求日期截断）。

    实测（akshare 1.20.70）：接口为 index_zh_daily_em(symbol, start_date, end_date)，
    symbol 形如 'sh000001'。旧版 stock_zh_index_daily 在该版本已移除。
    列名待实机确认，pick() 已覆盖东财常见中文列名与英文列名。

    ⚠️ 接口按 start/end 返回区间序列，最新一根永远是「今天」的。
    补历史日期时必须截断到 <= 请求日期，否则会用今天的数据
    冒充请求日期的收盘价 / MA60 / 成交额。
    """
    end = datetime.now().strftime("%Y%m%d")
    start = (datetime.now() - timedelta(days=240)).strftime("%Y%m%d")

    rows = to_records(ak.index_zh_daily_em(symbol=symbol, start_date=start, end_date=end))
    if len(rows) < 2:
        return None

    # 只保留 <= 请求日期的 K 线；日期解析失败的行保留（交给下方末根校验）
    target = date_str(date)
    kept: list[dict] = []
    for r in rows:
        d = norm_date_str(pick(r, "日期", "date", "day"))
        if d is not None and d > target:
            continue
        kept.append(r)
    if len(kept) < 2:
        return None

    last = kept[-1]
    last_date = norm_date_str(pick(last, "日期", "date", "day"))
    if last_date is not None and last_date != target:
        # 请求日期无 K 线（非交易日 / 数据未出），不用相邻日期冒充
        sys.stderr.write(
            f"[fetch_snapshot] {symbol} 请求日期 {target} 无 K 线（最近一根 {last_date}），弃用\n"
        )
        return None

    closes = [as_float(pick(r, "收盘", "close")) for r in kept]
    closes = [c for c in closes if c is not None]
    if len(closes) < 2:
        return None

    last = kept[-1]
    prev_close = closes[-2]
    close = closes[-1]
    change = as_float(pick(last, "涨跌幅", "change"))
    if change is None and prev_close:
        change = (close - prev_close) / prev_close * 100

    ma60 = None
    deviation = None
    if len(closes) >= MA60_WINDOW:
        ma60 = sum(closes[-MA60_WINDOW:]) / MA60_WINDOW
        deviation = round((close - ma60) / ma60 * 100, 2)

    return {
        "close": round(close, 2),
        "change": round(change, 2) if change is not None else None,
        "ma60": round(ma60, 2) if ma60 else None,
        "ma60Deviation": deviation,
        "amount": as_float(pick(last, "成交额", "amount")),
        "volume": as_float(pick(last, "成交量", "volume")),
        "date": str(pick(last, "日期", "date", "day")),
    }


def fetch_market_fund_flow(ak: Any, date: str) -> dict | None:
    """大盘主力资金净流入（按请求日期截断序列）。

    接口一次返回多日序列，这里同时给出「当日值」与「最近 N 日历史」：
    - mainNetInflow / date 供 score.py 沿用原有口径；
    - history 供 build_report.py 生成 charts.funds 柱状图（dates/values）。
    只取当日值会丢掉序列，图表永远是空的。

    ⚠️ 序列最新一根是「今天」的。补历史日期时截断到 <= 请求日期，
    且末根日期不等于请求日期时 mainNetInflow 置 None（不冒充）。
    """
    rows = to_records(ak.stock_fund_flow_market_em())
    if not rows:
        return None

    target = date_str(date)
    history: list[dict] = []
    for row in rows[-10:]:
        row_date = norm_date_str(pick(row, "日期", "date", "day"))
        if row_date is not None and row_date > target:
            continue  # 请求日期之后的行不要（补历史日期时含「今天」）
        value = as_float(pick(row, "主力净流入-净额", "主力净流入", "净额"))
        if value is None:
            continue
        history.append({
            "date": str(pick(row, "日期", "date")),
            "value": round(value / 1e8, 2),
        })
    if not history:
        return None

    latest = history[-1]
    latest_on_target = norm_date_str(latest.get("date")) == target
    return {
        "mainNetInflow": latest["value"] if latest_on_target else None,
        "date": target if latest_on_target else str(latest.get("date")),
        "history": history,
    }


def fetch_sectors(ak: Any, sector_limit_up: dict[str, int]) -> list[dict] | None:
    rows = to_records(ak.stock_board_industry_name_em())
    if not rows:
        return None

    flow_map: dict[str, float] = {}
    try:
        # 实测接口：stock_fund_flow_sector_rank_em(indicator, sector_type)
        flow_rows = to_records(ak.stock_fund_flow_sector_rank_em(indicator="今日", sector_type="行业资金流"))
        for r in flow_rows:
            name = pick(r, "名称", "行业", "name")
            value = as_float(pick(r, "今日主力净流入-净额", "主力净流入-净额", "主力净流入", "净额"))
            if name and value is not None:
                # 接口单位通常为元，转亿元
                flow_map[str(name)] = round(value / 1e8, 2)
    except Exception:
        pass

    sectors: list[dict] = []
    for row in rows:
        name = pick(row, "板块名称", "名称", "name")
        if not name:
            continue
        change = as_float(pick(row, "最新涨跌幅", "涨跌幅", "change"))
        sectors.append({
            "name": str(name),
            "change": change,
            "netInflow": flow_map.get(str(name)),
            "limitUpCount": sector_limit_up.get(str(name), 0),
            # 持续天数与 60 日乖离需要历史序列，本脚本不抓，交给 history 或手工补
            "streakDays": None,
            "bias60": None,
        })

    sectors.sort(key=lambda s: (s["change"] is not None, s["change"] or 0), reverse=True)
    return sectors


# ------------------------------------------------------------------
# 组装
# ------------------------------------------------------------------

def is_rate_limited(exc: Exception) -> bool:
    text = f"{type(exc).__name__}: {exc}"
    return "RateLimit" in text or "限流" in text or "断开了连接" in text


# ------------------------------------------------------------------
# 逐日累积缓存：晋级率与板块持续天数都靠它
# ------------------------------------------------------------------

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIMIT_CACHE_PATH = os.path.join(ROOT, "data", "limit-cache.json")


def load_intraday_samples(date: str) -> dict | None:
    """读取盘中板块分时采样，转成 charts.intradaySectors + charts.sectorFunds。

    采样文件由 scripts/fetch_intraday_sectors.py 每次运行追加一个时刻：
        data/intraday/YYYY-MM-DD.json
        {"date": "...", "samples": [{"time": "10:30", "sectors": [...], "funds": [...]}]}

    返回 {"times", "sectors", "sectorFunds"}。sectorFunds 取最新一个带 funds
    的时刻的全量行业净流入，按金额拆出流入/流出 TOP8；没有净流入字段时为
    None，页面回退到 funds 多日图。文件缺失或格式非法一律返回 None ——
    页面展示空态，绝不用编造数字把图填满。
    """
    path = os.path.join(PROJECT_ROOT, "data", "intraday", f"{date}.json")
    if not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            payload = json.load(f)
    except (OSError, ValueError):
        return None

    samples = payload.get("samples") if isinstance(payload, dict) else None
    if not isinstance(samples, list) or not samples:
        return None

    def count(value: Any) -> int:
        try:
            return int(value or 0)
        except (TypeError, ValueError):
            return 0

    times: list[str] = []
    sectors: list[dict] = []
    for sample in samples:
        if not isinstance(sample, dict):
            continue
        time_label = str(sample.get("time") or "")
        if not time_label or time_label in times:
            continue
        times.append(time_label)
        for item in sample.get("sectors") or []:
            if not isinstance(item, dict):
                continue
            name = item.get("name")
            change = as_float(item.get("change"))
            if not name or change is None:
                continue
            sectors.append({
                "name": str(name),
                "time": time_label,
                "change": round(change, 2),
                "upCount": count(item.get("upCount")),
                "downCount": count(item.get("downCount")),
            })

    # 行业资金流横截面：取最新一个带 funds 的采样时刻，全量行业净流入。
    latest_sample: dict | None = None
    latest_time = ""
    for sample in samples:
        if not isinstance(sample, dict):
            continue
        raw_funds = sample.get("funds")
        if not isinstance(raw_funds, list) or not raw_funds:
            continue
        time_label = str(sample.get("time") or "")
        if time_label >= latest_time:
            latest_time, latest_sample = time_label, sample

    sector_funds: dict | None = None
    if latest_sample is not None:
        rows: list[dict] = []
        for item in latest_sample.get("funds") or []:
            if not isinstance(item, dict):
                continue
            name = item.get("name")
            amount = as_float(item.get("amount"))
            if not name or amount is None:
                continue
            rows.append({
                "name": str(name),
                "amount": round(amount, 2),
                "change": round(as_float(item.get("change")) or 0.0, 2),
            })
        if rows:
            inflow = sorted((r for r in rows if r["amount"] > 0),
                            key=lambda r: r["amount"], reverse=True)[:8]
            outflow = sorted((r for r in rows if r["amount"] < 0),
                             key=lambda r: r["amount"])[:8]
            if inflow or outflow:
                sector_funds = {
                    "inflow": inflow,
                    "outflow": outflow,
                    "total": round(sum(r["amount"] for r in rows), 2),
                    "source": f"{latest_sample.get('source') or '板块行情快照'} · {latest_time} 行业净流入",
                }

    if not times or not sectors:
        return None
    return {"times": times, "sectors": sectors, "sectorFunds": sector_funds}


def load_limit_cache() -> dict[str, dict]:
    """读逐日缓存。文件不存在或损坏都视为空缓存，不阻断取数。"""
    if not os.path.exists(LIMIT_CACHE_PATH):
        return {}
    try:
        with open(LIMIT_CACHE_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def save_limit_cache(cache: dict[str, dict]) -> None:
    try:
        os.makedirs(os.path.dirname(LIMIT_CACHE_PATH), exist_ok=True)
        with open(LIMIT_CACHE_PATH, "w", encoding="utf-8") as f:
            json.dump(cache, f, ensure_ascii=False, indent=2, sort_keys=True)
    except OSError:
        pass  # 缓存写失败不影响本次取数


def update_limit_cache(
    cache: dict[str, dict],
    today_key: str,
    limit_up: dict | None,
    breadth_final: dict,
    limit_down: int | None,
    broken: int | None,
    turnover: float | None,
) -> None:
    """把今天的结构写进缓存。**每天跑一次 fetch_snapshot 就会自动累积历史。**"""
    entry = cache.get(today_key)
    if not isinstance(entry, dict):
        entry = {}

    if limit_up:
        for field in ("limitUp", "maxBoard", "boardDistribution", "sectorLimitUp"):
            value = limit_up.get(field)
            if value is not None:
                entry[field] = value
    if limit_down is not None:
        entry["limitDown"] = limit_down
    if broken is not None:
        entry["brokenLimit"] = broken
    for field in ("advance", "decline", "medianChange"):
        value = (breadth_final or {}).get(field)
        if value is not None:
            entry[field] = value
    if turnover is not None:
        entry["turnover"] = turnover

    entry["source"] = "fetch_snapshot"
    cache[today_key] = entry


def prev_board_distribution(cache: dict[str, dict], today_key: str) -> tuple[dict | None, str | None]:
    """取最近一个早于今天的连板分布。返回 (分布, 间隔天数说明)。"""
    keys = sorted((k for k in cache if k < today_key), reverse=True)
    for key in keys:
        dist = (cache.get(key) or {}).get("boardDistribution")
        if isinstance(dist, dict) and dist:
            gap = None
            try:
                d_now = datetime.strptime(today_key, "%Y%m%d")
                d_prev = datetime.strptime(key, "%Y%m%d")
                days = (d_now - d_prev).days
                if days > 4:
                    gap = f"前一交易日缓存距今 {days} 天（中间有未采集的日期），晋级率可能失真"
            except ValueError:
                pass
            return dist, gap
    return None, None


def compute_sector_streaks(
    cache: dict[str, dict],
    today_key: str,
    sector_names: list[str],
) -> dict[str, int | None]:
    """板块持续天数：含今天在内，该板块连续多少个交易日涨停家数 > 0。

    今天在缓存里没有 sectorLimitUp 时一律返回 None（表示「无数据」），
    不返回 0 —— 0 会被当成「今天没涨停」参与主线打分，语义完全不同。
    """
    today = cache.get(today_key) or {}
    if not isinstance(today.get("sectorLimitUp"), dict):
        return {name: None for name in sector_names}

    keys = sorted((k for k in cache if k <= today_key), reverse=True)
    result: dict[str, int | None] = {}
    for name in sector_names:
        streak = 0
        for key in keys:
            dist = (cache.get(key) or {}).get("sectorLimitUp") or {}
            if dist.get(name, 0) > 0:
                streak += 1
            else:
                break
        result[name] = streak
    return result


def promo_from_distributions(prev_dist: dict, now_dist: dict) -> dict[str, float | None]:
    """N进N+1 晋级率 = 今日 (N+1) 板家数 / 昨日 N 板家数。

    连板分布的 key 是 "1"~"5" 与 "6+"，所以只能算到 4进5；
    5进6 被 "6+" 桶合并，无法还原。
    """

    def rate(from_key: str, to_key: str) -> float | None:
        base = sum(v for k, v in prev_dist.items() if k in (from_key, f"{from_key}板"))
        if base <= 0:
            return None
        nxt = sum(v for k, v in now_dist.items() if k in (to_key, f"{to_key}板"))
        return round(nxt / base, 3)

    return {
        "promotion2to3": rate("2", "3"),
        "promotion3to4": rate("3", "4"),
        "promotion4to5": rate("4", "5"),
    }


def build_snapshot(ak: Any, date: str, history: dict | None) -> tuple[dict, list[str]]:
    missing: list[str] = []
    limit_cache = load_limit_cache()
    # 东方财富限流计数：连续限流达到阈值才彻底放弃，避免一次失败就丢掉后面所有接口。
    # 实测 spot（stock_zh_a_spot_em）最易限流——它一次拉全市场 5000+ 股。
    em_state = {"consecutive": 0, "blocked": False}
    EM_GIVE_UP_AFTER = 2

    def attempt(field: str, fn: Callable[[], Any], em: bool = True) -> Any:
        """取一个字段。

        东方财富接口限流后的策略：
        1. 首次限流 → 冷却 RETRY_BACKOFF_SECONDS 后重试一次
        2. 仍限流 → 记一次连续失败，**继续尝试后续接口**（限流常按接口计，不是一次全封）
        3. 连续失败达 EM_GIVE_UP_AFTER 次 → 彻底跳过剩余 EM 接口，避免延长封禁
        """
        if em and em_state["blocked"]:
            missing.append(f"{field}（东方财富连续限流，已跳过）")
            return None

        for retry in range(2):
            try:
                value = fn()
            except Exception as exc:  # noqa: BLE001 - 取数失败必须容错
                if is_rate_limited(exc):
                    if retry == 0:
                        time.sleep(RETRY_BACKOFF_SECONDS)
                        continue
                    em_state["consecutive"] += 1
                    if em_state["consecutive"] >= EM_GIVE_UP_AFTER:
                        em_state["blocked"] = True
                        missing.append(
                            f"{field}（东方财富连续限流 {em_state['consecutive']} 次，已停止后续 EM 调用）"
                        )
                    else:
                        missing.append(
                            f"{field}（触发东方财富限流，冷却后继续尝试其他接口）"
                        )
                else:
                    missing.append(f"{field}（{type(exc).__name__}: {exc}）")
                return None
            if value is None:
                missing.append(f"{field}（接口返回空）")
                return None
            # 成功一次即清零连续计数
            if em:
                em_state["consecutive"] = 0
            return value
        return None

    # 取数顺序按「重要性 × 抗限流能力」排：
    #   1. breadth 非 EM 接口，最稳，且是广度因子的主来源
    #   2. 涨跌停三池 —— 温度的涨停/炸板/连板因子都靠它，不可替代
    #   3. 指数 —— 均线偏离与成交额
    #   4. 板块 —— 主线识别
    #   5. spot 最后 —— 一次拉全市场 5000+ 股，最易限流，且只用于补中位数涨幅与大面股
    #
    # 「仅当日」接口（spot / sectors 实时快照）没有历史：请求日期不是今天时
    # 直接跳过，防止拿今天的数据冒充历史日期（2026-12-25 误产物教训）。
    # 补历史日期只能 --merge 手工数据。
    is_today = date == bj_today()
    if not is_today:
        missing.append(
            f"spot（仅当日接口，请求日期 {date} 非今天，跳过防错配；中位数/大面股可用 --merge 手工补）"
        )
        missing.append(
            f"sectors（仅当日接口，请求日期 {date} 非今天，跳过防错配；板块数据可用 --merge 手工补）"
        )

    breadth = attempt("breadth", lambda: fetch_breadth(ak, date), em=False)
    limit_up = attempt("limits.limitUp", lambda: fetch_limit_up_pool(ak, date))
    limit_down = attempt("limits.limitDown", lambda: fetch_pool_count(ak, date, "stock_zt_pool_dtgc_em"))
    broken = attempt("limits.brokenLimit", lambda: fetch_pool_count(ak, date, "stock_zt_pool_zbgc_em"))

    indices: list[dict] = []
    for name, symbol in INDICES:
        data = attempt(f"indices.{name}", lambda s=symbol: fetch_index(ak, s, date))
        if data:
            indices.append({"name": name, "code": symbol.replace("sh", "").replace("sz", ""), **data})

    sector_limit_up = (limit_up or {}).get("sectorLimitUp", {})
    sectors = (
        attempt("sectors", lambda: fetch_sectors(ak, sector_limit_up)) if is_today else None
    )
    market_flow = attempt("funds.mainNetInflow", lambda: fetch_market_fund_flow(ak, date))

    # spot 放最后：它最易限流，前面已被限流时这里会直接跳过，不影响核心因子
    spot = attempt("spot", lambda: fetch_spot(ak)) if is_today else None

    warnings: list[str] = []

    # 广度：优先用市场概况，缺失时用全市场快照兜底
    breadth_final = breadth or {}
    if not breadth_final and spot:
        breadth_final = {
            "advance": spot.get("advance"),
            "decline": spot.get("decline"),
            "flat": spot.get("flat"),
        }
    if spot and spot.get("medianChange") is not None:
        breadth_final["medianChange"] = spot["medianChange"]

    # 盘中数据警告：统计时间早于 15:00 说明市场未收盘
    stat_time = (breadth or {}).get("statTime")
    if stat_time and " " in stat_time:
        clock = stat_time.split(" ")[-1][:5]
        if clock < "15:00":
            warnings.append(f"涨跌家数为盘中数据（统计时间 {stat_time}），收盘前不可用于正式日报")

    # 成交额：优先指数成交额合计，兜底用全市场快照
    turnover = None
    amounts = [i.get("amount") for i in indices if i.get("amount")]
    if amounts:
        turnover = round(sum(amounts) / 1e8, 1)
    elif spot and spot.get("turnover"):
        turnover = spot["turnover"]
    if turnover is None:
        missing.append("volume.turnover（指数与快照均无成交额）")

    # 晋级率：优先用 history.prevBoardDistribution，回退到逐日缓存里的前一交易日
    promos: dict[str, float | None] = {
        "promotion2to3": None,
        "promotion3to4": None,
        "promotion4to5": None,
    }
    prev_dist = None
    if history and history.get("prevBoardDistribution"):
        prev_dist = history["prevBoardDistribution"]
    else:
        cache_prev, gap_note = prev_board_distribution(limit_cache, date)
        if cache_prev:
            prev_dist = cache_prev
            if gap_note:
                warnings.append(gap_note)
        else:
            missing.append(
                "limits.promotion*（缺少前一交易日连板分布：history.prevBoardDistribution "
                "与 data/limit-cache.json 都没有。首次运行必然缺失，次日再跑即可自动补齐）"
            )

    if prev_dist and limit_up and limit_up.get("boardDistribution"):
        promos = promo_from_distributions(prev_dist, limit_up["boardDistribution"])
        if promos["promotion2to3"] is None:
            missing.append("limits.promotion2to3（前一交易日无 2 板股）")

    # 板块持续天数：从逐日缓存算，含今天
    if sectors:
        streaks = compute_sector_streaks(limit_cache, date, [s.get("name") for s in sectors if s.get("name")])
        for item in sectors:
            name = item.get("name")
            if name and name in streaks:
                item["streakDays"] = streaks[name]
        if all(item.get("streakDays") is None for item in sectors):
            missing.append(
                "sectors[].streakDays（今天还没有缓存条目；本次运行结束后会自动写入，次日可用）"
            )

    snapshot = {
        "meta": {
            "date": date_str(date),
            "generatedAt": datetime.now().isoformat(timespec="seconds"),
            "source": "akshare",
            "missing": missing,
            "warnings": warnings,
        },
        "breadth": breadth_final,
        "limits": {
            "limitUp": (limit_up or {}).get("limitUp") or (breadth or {}).get("limitUp"),
            "limitDown": limit_down if limit_down is not None else (breadth or {}).get("limitDown"),
            "brokenLimit": broken,
            "bigDropCount": spot.get("bigDropCount") if spot else None,
            "maxBoard": (limit_up or {}).get("maxBoard"),
            "boardDistribution": (limit_up or {}).get("boardDistribution"),
            **promos,
        },
        "volume": {"turnover": turnover},
        "funds": {
            "mainNetInflow": (market_flow or {}).get("mainNetInflow"),
            "date": (market_flow or {}).get("date"),
            "history": (market_flow or {}).get("history") or [],
            "northNetInflow": None,
        },
        "indices": indices,
        "sectors": sectors or [],
        "ladder": (limit_up or {}).get("ladder", []),
        "history": history or {},
        "intradaySectors": load_intraday_samples(date_str(date)),
    }

    # 今天的结构写进缓存，次日就能算晋级率与持续天数
    update_limit_cache(
        limit_cache, date, limit_up, breadth_final, limit_down, broken, turnover
    )
    save_limit_cache(limit_cache)

    return snapshot, missing


def load_history(path: str | None) -> dict | None:
    if not path or not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError) as exc:
        print(f"警告：history 读取失败（{exc}），动量/分位/相位将不可用", file=sys.stderr)
        return None


def deep_merge(base: dict, override: dict) -> dict:
    """手工数据覆盖/补齐取数结果。"""
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(base.get(key), dict):
            deep_merge(base[key], value)
        else:
            base[key] = value
    return base


def probe(ak: Any) -> int:
    print("接口可用性检查（仅检查函数是否存在，不代表字段名正确）\n")
    width = max(len(name) for name, _ in SOURCES.values()) + 4
    unavailable = 0
    for field, (endpoint, desc) in SOURCES.items():
        ok = hasattr(ak, endpoint)
        unavailable += 0 if ok else 1
        print(f"  [{'OK ' if ok else '缺失'}] {endpoint:<{width}} {desc}  ← {field}")
    print(f"\n{len(SOURCES) - unavailable}/{len(SOURCES)} 个接口可用。")
    if unavailable:
        print("缺失的接口需要升级 akshare（pip install -U akshare）或换用其他数据源。")
    print("\n注意：接口存在 ≠ 字段名正确。首次使用请对照行情软件核对数字。")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="市场情绪方法论 · 取数层")
    parser.add_argument("--date", help="日期 YYYYMMDD，默认今天")
    parser.add_argument("--out", help="输出文件路径")
    parser.add_argument("--history", help="历史序列 JSON（提供动量/分位/相位所需的 temps 等）")
    parser.add_argument("--merge", help="手工数据 JSON，覆盖或补齐取数结果")
    parser.add_argument("--probe", action="store_true", help="只检查接口可用性")
    args = parser.parse_args()

    try:
        import akshare as ak
    except ImportError:
        print("错误：未安装 akshare。请先执行：pip install akshare", file=sys.stderr)
        print("不想装环境？直接填 templates/manual-input.json，跳过本脚本。", file=sys.stderr)
        return 3

    if args.probe:
        return probe(ak)

    date = args.date or datetime.now().strftime("%Y%m%d")
    history = load_history(args.history)
    snapshot, missing = build_snapshot(ak, date, history)

    if args.merge:
        try:
            with open(args.merge, "r", encoding="utf-8") as f:
                manual = json.load(f)
            deep_merge(snapshot, manual)
            snapshot["meta"]["source"] = "akshare+manual"
        except (OSError, json.JSONDecodeError) as exc:
            print(f"错误：--merge 文件读取失败 —— {exc}", file=sys.stderr)
            return 2

    output = json.dumps(snapshot, ensure_ascii=False, indent=2)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(output + "\n")
        print(f"已写入 {args.out}")
    else:
        print(output)

    if missing:
        print(f"\n{len(missing)} 个字段缺失，已记入 meta.missing：", file=sys.stderr)
        for item in missing:
            print(f"  - {item}", file=sys.stderr)
        print("缺失字段不影响运行，score.py 会剔除对应因子并降低置信度。", file=sys.stderr)
        print("需要完整结果请手工补数后用 --merge 重新合并。", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
