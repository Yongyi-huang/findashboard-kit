#!/usr/bin/env python3
"""
盘中异动板块 · 分时采样 + 行业资金流横截面
==================================================================
每次运行采样「当前时刻」的板块行情快照，追加写入：

    data/intraday/YYYY-MM-DD.json
    {
      "date": "...",
      "samples": [
        {
          "time": "10:30",
          "source": "...",
          "sectors": [ {name, change, upCount, downCount, netInflow?} ],  # 涨跌幅 TOP N，散点用
          "funds":   [ {name, amount, change} ]                              # 全量行业净流入，横截面用
        }
      ]
    }

盘中多次运行（定时任务 / 手工）自然累积成分时序列。
fetch_snapshot.load_intraday_samples() 读取后转成 charts.intradaySectors
与 charts.sectorFunds，由 build_report.py 写进日报。

数据源优先级（都必须是真实数据，取不到就失败、绝不编造）：
  1. 同花顺 stock_board_industry_summary_ths —— 板块/涨跌幅/净流入/上涨家数/下跌家数
  2. 东方财富 stock_board_industry_name_em —— 限流时降级（可能没有净流入列）
  3. --from-snapshot：把一次已落盘的真实 snapshot 转成首个采样点

用法：
    python scripts/fetch_intraday_sectors.py --date 20261208
    python scripts/fetch_intraday_sectors.py --date 20261208 --force   # 忽略交易时段，验证用
    python scripts/fetch_intraday_sectors.py --from-snapshot .verify/snap.json

退出码：0 成功 / 0 非交易时段静默跳过 / 1 采样失败（不写文件）
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timedelta, timezone

try:
    import akshare as ak
except ImportError:  # pragma: no cover - 未装 akshare 时仍可用 --from-snapshot
    ak = None

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def beijing_now() -> datetime:
    return datetime.now(timezone.utc).astimezone(timezone(timedelta(hours=8)))


def is_trading_window(now: datetime) -> bool:
    """A 股连续竞价时段；周末、午休、收盘后一律跳过（不写文件、不报错）。"""
    if now.weekday() >= 5:
        return False
    minute = now.hour * 60 + now.minute
    return (9 * 60 + 30 <= minute <= 11 * 60 + 30) or (13 * 60 <= minute <= 15 * 60)


def norm_date(raw: str) -> str:
    """YYYYMMDD → YYYY-MM-DD；已是 YYYY-MM-DD 则原样返回。"""
    if len(raw) == 8 and raw.isdigit():
        return f"{raw[:4]}-{raw[4:6]}-{raw[6:8]}"
    return raw


def pick(row: dict, *keys: str):
    for key in keys:
        if key in row and row[key] not in (None, ""):
            return row[key]
    return None


def as_float(value) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def as_count(value) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def parse_rows(rows: list[dict]) -> tuple[list[dict], list[dict]]:
    """把接口行拆成 (散点 TOP 候选, 全量行业净流入)。"""
    scattered: list[dict] = []
    funds: list[dict] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        name = pick(row, "板块", "板块名称", "名称", "name")
        change = as_float(pick(row, "涨跌幅", "change"))
        if not name or change is None:
            continue
        net = as_float(pick(row, "净流入", "netInflow"))
        item = {
            "name": str(name),
            "change": round(change, 2),
            "upCount": as_count(pick(row, "上涨家数", "upCount")),
            "downCount": as_count(pick(row, "下跌家数", "downCount")),
        }
        if net is not None:
            item["netInflow"] = round(net, 2)
            funds.append({"name": str(name), "amount": round(net, 2), "change": round(change, 2)})
        scattered.append(item)
    return scattered, funds


def top_sectors(scattered: list[dict], top: int) -> list[dict]:
    """按涨跌幅绝对值取前 N 个板块。"""
    ordered = sorted(scattered, key=lambda item: abs(item["change"]), reverse=True)
    return ordered[:top]


def to_records(df) -> list[dict]:
    if hasattr(df, "to_dict"):
        return [r for r in df.to_dict("records") if isinstance(r, dict)]
    return [r for r in list(df) if isinstance(r, dict)]


def from_live(top: int) -> tuple[list[dict], list[dict], str, str]:
    """同花顺主源，东财兜底。全部失败才抛错。"""
    if ak is None:
        raise RuntimeError("未安装 akshare，无法实时采样")
    errors: list[str] = []
    for fn, label in (
        ("stock_board_industry_summary_ths", "同花顺行业一览"),
        ("stock_board_industry_name_em", "东财行业板块"),
    ):
        try:
            scattered, funds = parse_rows(to_records(getattr(ak, fn)()))
            sectors = top_sectors(scattered, top)
            if sectors:
                print(f"[intraday] 使用数据源：{label}（{len(scattered)} 个板块，净流入字段 {len(funds)} 条）")
                return sectors, funds, fn, ""
            errors.append(f"{label} 返回空或列名不匹配")
        except Exception as exc:  # noqa: BLE001 - 限流/字段变化都要给可读提示
            errors.append(f"{label} {type(exc).__name__}: {str(exc)[:120]}")
    raise RuntimeError("；".join(errors))


def from_snapshot(path: str, top: int) -> tuple[list[dict], list[dict], str, str]:
    with open(path, "r", encoding="utf-8") as f:
        snap = json.load(f)
    scattered, funds = parse_rows(snap.get("sectors") or [])
    sectors = top_sectors(scattered, top)
    if not sectors:
        raise RuntimeError("snapshot 中没有可用的 sectors 数据")
    generated = str((snap.get("meta") or {}).get("generatedAt") or "")
    return sectors, funds, f"snapshot:{os.path.basename(path)}", generated


def time_label_from(generated: str, fallback: datetime) -> str:
    if generated:
        try:
            return datetime.fromisoformat(generated).strftime("%H:%M")
        except ValueError:
            pass
    return fallback.strftime("%H:%M")


def main() -> int:
    parser = argparse.ArgumentParser(description="盘中异动板块分时采样")
    parser.add_argument("--date", default=beijing_now().strftime("%Y%m%d"),
                        help="日期 YYYYMMDD 或 YYYY-MM-DD，默认今天（北京时间）")
    parser.add_argument("--top", type=int, default=12, help="每次保留的板块数（按涨跌幅绝对值）")
    parser.add_argument("--out", help="输出路径，默认 data/intraday/<date>.json")
    parser.add_argument("--from-snapshot", dest="from_snapshot",
                        help="从已落盘的真实 snapshot JSON 生成一次采样（限流时用）")
    parser.add_argument("--force", action="store_true",
                        help="忽略交易时段判断，强制采样一次（本地验证用）")
    args = parser.parse_args()

    now = beijing_now()
    if not args.from_snapshot and not args.force and not is_trading_window(now):
        print(f"[intraday] 非交易时段（{now:%H:%M}），跳过采样，不写文件")
        return 0

    date = norm_date(args.date)
    out_path = args.out or os.path.join(PROJECT_ROOT, "data", "intraday", f"{date}.json")

    try:
        if args.from_snapshot:
            sectors, funds, source, generated = from_snapshot(args.from_snapshot, args.top)
        else:
            sectors, funds, source, generated = from_live(args.top)
    except Exception as exc:  # noqa: BLE001
        print(f"[intraday] 采样失败：{type(exc).__name__}: {exc}", file=sys.stderr)
        print("  所有真实数据源都不可用；未写入任何文件，日报保持空态，不会用假数据填充。", file=sys.stderr)
        return 1

    label = time_label_from(generated, now)

    payload: dict = {"date": date, "samples": []}
    if os.path.exists(out_path):
        try:
            with open(out_path, "r", encoding="utf-8") as f:
                existing = json.load(f)
            if isinstance(existing, dict) and isinstance(existing.get("samples"), list):
                payload = existing
            else:
                raise ValueError("采样文件结构非法")
        except (OSError, ValueError) as exc:
            print(f"[intraday] 已有采样文件无法解析，拒绝覆盖：{exc}", file=sys.stderr)
            return 1

    # 同一分钟重复运行视为同一次采样，覆盖而不是堆两条
    payload["samples"] = [
        sample for sample in payload["samples"]
        if not (isinstance(sample, dict) and sample.get("time") == label)
    ]
    sample: dict = {"time": label, "source": source, "sectors": sectors}
    if funds:
        sample["funds"] = funds
    payload["samples"].append(sample)
    payload["samples"].sort(key=lambda item: str(item.get("time") or ""))

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    print(f"[intraday] {date} {label} 采样 {len(sectors)} 个板块 / {len(funds)} 条净流入（{source}）→ {out_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
