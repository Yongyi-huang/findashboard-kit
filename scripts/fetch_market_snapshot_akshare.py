#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
当日 A 股盘面快照（akshare 免费源，无需任何密钥）

- 三大指数（上证 / 深证成指 / 创业板指）点位、涨跌幅、成交额
  -> ak.index_zh_spot_sina()（新浪指数实时，字段：代码/名称/最新价/涨跌幅/成交额）
- 上证成分涨跌家数
  -> 上证综指成分 = 沪市全部上市股票（A 股 + B 股）
     用 ak.stock_zh_a_spot_sina() 沪市(sh) + ak.stock_zh_b_spot_sina() 沪市(sh)
     按涨跌幅 >0 / <0 / ==0 统计；任一路缺失则不输出家数（不猜不补）
- 两市成交额（全市场合计）
  -> 对同一份个股快照（沪市 + 深市，A 股 + B 股）的「成交额」求和，不依赖指数口径

用法：python fetch_market_snapshot_akshare.py
输出：单行 JSON（stdout），结构对齐 Wind 的 MarketBreadth：
  { "ok": true, "date": "YYYY-MM-DD", "time": "HH:MM", "source": "akshare",
    "marketTurnoverYi": 9028.5,
    "indexes": [ {code,name,price,changePct,turnoverYi,advance?,decline?,flat?} ] }
失败时：{ "ok": false, "error": "..." }

注意：time 是数据获取时刻（北京时间 HH:MM）。盘中取到的成交额是当日部分累计
（非全天口径），盘前/周末取到的实际是上一交易日收盘数据——下游据此区分时段。
"""
import json
import sys
import datetime
from concurrent.futures import ThreadPoolExecutor

# 三大指数：新浪代码 -> Wind 风格代码 / 展示名
INDEXES = [
    ("sh000001", "000001.SH", "上证指数"),
    ("sz399001", "399001.SZ", "深证成指"),
    ("sz399006", "399006.SZ", "创业板指"),
]


def today_bj() -> str:
    tz = datetime.timezone(datetime.timedelta(hours=8))
    return datetime.datetime.now(tz).strftime("%Y-%m-%d")


def now_bj_hm() -> str:
    """数据获取时刻（北京时间 HH:MM），供下游判断盘中/盘前/收盘口径。"""
    tz = datetime.timezone(datetime.timedelta(hours=8))
    return datetime.datetime.now(tz).strftime("%H:%M")


def _try(fn):
    """执行单个取数步骤，失败返回 None（由调用方决定降级，不编造）。

    顶层异常对象存入 _last_exc_info，供 main 在 ok:false 时带出真实原因。
    """
    global _last_exc_info
    try:
        return fn()
    except Exception as exc:  # noqa: BLE001
        _last_exc_info = "%s: %s" % (type(exc).__name__, exc)
        sys.stderr.write("[akshare-snapshot] step failed: %s %s\n" % (type(exc).__name__, exc))
        return None


_last_exc_info = None


def fetch_index_spot():
    import akshare as ak

    df = ak.index_zh_spot_sina()
    return df


def fetch_a_spot():
    import akshare as ak

    return ak.stock_zh_a_spot_sina()


def fetch_b_spot():
    import akshare as ak

    return ak.stock_zh_b_spot_sina()


def build_indexes(df) -> list:
    if df is None or len(df) == 0:
        return []
    by_code = {str(r["代码"]): r for _, r in df.iterrows()}
    out = []
    for sina_code, wind_code, display in INDEXES:
        r = by_code.get(sina_code)
        if r is None:
            continue
        try:
            price = float(r["最新价"])
            change_pct = float(r["涨跌幅"])
            amount = float(r["成交额"])  # 元
        except (TypeError, ValueError):
            continue
        out.append(
            {
                "code": wind_code,
                "name": display,
                "price": "%.2f" % price,
                "changePct": "%.2f" % change_pct,
                "turnoverYi": round(amount / 1e8, 1),
            }
        )
    return out


def count_sh_breadth(df_a, df_b):
    """统计沪市（A+B）涨跌家数；任一路缺失返回 None。"""
    if df_a is None or df_b is None:
        return None
    try:
        sh_a = df_a[df_a["代码"].astype(str).str.startswith("sh")]
        sh_b = df_b[df_b["代码"].astype(str).str.startswith("sh")]
        ch_a = sh_a["涨跌幅"].astype(float).dropna()
        ch_b = sh_b["涨跌幅"].astype(float).dropna()
        ch = list(ch_a) + list(ch_b)
        if not ch:
            return None
        return {
            "advance": sum(1 for x in ch if x > 0),
            "decline": sum(1 for x in ch if x < 0),
            "flat": sum(1 for x in ch if x == 0),
        }
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write("[akshare-snapshot] breadth failed: %s %s\n" % (type(exc).__name__, exc))
        return None


def sum_market_turnover(df_a, df_b):
    """全市场（沪市 + 深市，A 股 + B 股）成交额合计，单位亿元；取不到返回 None。

    直接对个股快照的「成交额」（元）求和，不依赖任何指数口径。
    沪市个股快照（df_a）是必需项；B 股快照缺失时仅按 A 股合计，不影响量级。
    """
    if df_a is None:
        return None
    try:
        total = 0.0
        frames = [df_a] + ([df_b] if df_b is not None else [])
        for df in frames:
            code = df["代码"].astype(str)
            mask = code.str.startswith("sh") | code.str.startswith("sz")
            vals = df.loc[mask, "成交额"].astype(float).dropna()
            total += float(vals.sum())
        if total <= 0:
            return None
        return round(total / 1e8, 1)
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write("[akshare-snapshot] turnover failed: %s %s\n" % (type(exc).__name__, exc))
        return None


def main() -> None:
    try:
        import akshare  # noqa: F401
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": "akshare 未安装: %s" % exc}, ensure_ascii=False))
        return

    # 三个取数步骤并行，尽量缩短等待（指数约 1s，个股快照约 8s）
    with ThreadPoolExecutor(max_workers=3) as pool:
        f_idx = pool.submit(_try, fetch_index_spot)
        f_a = pool.submit(_try, fetch_a_spot)
        f_b = pool.submit(_try, fetch_b_spot)
        df_idx = f_idx.result()
        df_a = f_a.result()
        df_b = f_b.result()

    indexes = build_indexes(df_idx)
    if not indexes:
        print(json.dumps({"ok": False, "error": "指数实时快照获取失败", "detail": _last_exc_info}, ensure_ascii=False))
        return

    breadth = count_sh_breadth(df_a, df_b)
    if breadth:
        # 仅上证指数带成分涨跌家数（口径：沪市全部 A+B，与 Wind 上证成分一致）
        for ix in indexes:
            if ix["code"] == "000001.SH":
                ix.update(breadth)

    market_turnover = sum_market_turnover(df_a, df_b)
    if market_turnover is not None:
        # 全市场合计：沪市 + 深市（A + B），与个股快照同源同刻
        payload = {
            "ok": True,
            "date": today_bj(),
            "time": now_bj_hm(),
            "source": "akshare",
            "marketTurnoverYi": market_turnover,
            "indexes": indexes,
        }
    else:
        payload = {"ok": True, "date": today_bj(), "time": now_bj_hm(), "source": "akshare", "indexes": indexes}

    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
