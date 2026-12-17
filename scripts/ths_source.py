#!/usr/bin/env python3
"""
同花顺直连数据源（纯 requests，不走 akshare 的东方财富路径）
==================================================================
为什么单独封装：
  akshare 的东财接口会抛 Push2RateLimitError，东财五个域名（push2 /
  push2his / push2delay / 82 / 48）本身连通性也不稳，clone 项目的人
  很可能直接连不上。同花顺这条线实测稳定，且三项数据全部有历史：

  板块 5 分钟线（全年）  https://d.10jqka.com.cn/v6/line/bk_{code}/31/{year}.js
  板块日线（全年）       https://d.10jqka.com.cn/v6/line/bk_{code}/01/{year}.js
  板块实时分时（当天）   https://d.10jqka.com.cn/v6/time/bk_{code}/last.js

两个坑（都实测踩过）：
  1. `time/bk_{code}/{date}.js` 看着支持日期参数，实际**忽略日期**，
     任何日期都返回当天数据 —— 别用它取历史。
  2. `line/31/last.js` 只给最近 3 天（140 条），必须用 `31/{year}.js`
     拿全年。

返回格式：
  line 接口的 data 是分号分隔的行，列序固定为
      时间戳, open, high, low, close, volume, amount, , , , flag
  时间戳日线为 YYYYMMDD，分钟线为 YYYYMMDDHHMM。

全部结果落盘到 data/.cache/ths-*.json，重跑不重复请求。
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import requests

PROJECT_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = PROJECT_DIR / 'data' / '.cache'

THS_LINE_URL = 'https://d.10jqka.com.cn/v6/line/bk_{code}/{period}/{year}.js'
THS_TIME_URL = 'https://d.10jqka.com.cn/v6/time/bk_{code}/last.js'

# line 接口的周期编号
PERIOD_DAILY = '01'
PERIOD_MIN5 = '31'

_HEADERS = {
    'User-Agent': (
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
        '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    ),
    'Referer': 'https://q.10jqka.com.cn/',
}

_session = requests.Session()
_session.headers.update(_HEADERS)


def _parse_jsonp(text: str) -> dict:
    """同花顺返回 `callback({...})` 形式的 JSONP，剥掉外层后解析。"""
    start = text.index('(') + 1
    end = text.rindex(')')
    return json.loads(text[start:end])


def _get_jsonp(url: str, retries: int = 4, timeout: float = 20.0) -> dict | None:
    """带退避重试的 JSONP 拉取。失败返回 None，绝不抛给调用方。"""
    last_err: Exception | None = None
    for attempt in range(retries):
        try:
            resp = _session.get(url, timeout=timeout)
            if resp.status_code != 200:
                raise RuntimeError(f'HTTP {resp.status_code}')
            return _parse_jsonp(resp.text)
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            if attempt < retries - 1:
                time.sleep(1.5 * (attempt + 1))
    print(f'  ⚠ 同花顺请求失败 {url}: {type(last_err).__name__} {last_err}')
    return None


def board_list() -> list[tuple[str, str]]:
    """
    同花顺 90 个行业板块的 (名称, 代码)。
    代码是 881121 这类板块指数代码，不是股票代码。
    """
    import akshare as ak  # 延迟导入：只有这里需要 akshare

    df = ak.stock_board_industry_name_ths()
    return [(str(r['name']).strip(), str(r['code']).strip()) for _, r in df.iterrows()]


def _rows_from_payload(payload: dict) -> list[str]:
    data = payload.get('data') or ''
    return [row for row in data.split(';') if row]


def fetch_board_daily(code: str, year: str) -> dict[str, dict]:
    """
    板块全年日线。返回 { 'YYYY-MM-DD': {open, high, low, close} }。
    用作分钟线涨跌幅的 prev close 基准。
    """
    payload = _get_jsonp(THS_LINE_URL.format(code=code, period=PERIOD_DAILY, year=year))
    if not payload:
        return {}
    out: dict[str, dict] = {}
    for row in _rows_from_payload(payload):
        cols = row.split(',')
        if len(cols) < 5:
            continue
        day = cols[0]
        if len(day) != 8:
            continue
        try:
            out[f'{day[:4]}-{day[4:6]}-{day[6:8]}'] = {
                'open': float(cols[1]),
                'high': float(cols[2]),
                'low': float(cols[3]),
                'close': float(cols[4]),
            }
        except ValueError:
            continue
    return out


def fetch_board_min5(code: str, year: str) -> dict[str, list[tuple[str, float]]]:
    """
    板块全年 5 分钟线。返回 { 'YYYY-MM-DD': [('HH:MM', close), ...] }。
    每个交易日 48 根：09:35~11:30 与 13:05~15:00。
    """
    payload = _get_jsonp(THS_LINE_URL.format(code=code, period=PERIOD_MIN5, year=year))
    if not payload:
        return {}
    out: dict[str, list[tuple[str, float]]] = {}
    for row in _rows_from_payload(payload):
        cols = row.split(',')
        if len(cols) < 5:
            continue
        stamp = cols[0]
        if len(stamp) != 12:
            continue
        iso = f'{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]}'
        hm = f'{stamp[8:10]}:{stamp[10:12]}'
        try:
            close = float(cols[4])
        except ValueError:
            continue
        out.setdefault(iso, []).append((hm, close))
    return out


def prev_close(daily: dict[str, dict], iso: str) -> float | None:
    """取 iso 之前最近一个交易日的收盘价。"""
    earlier = [d for d in daily if d < iso]
    if not earlier:
        return None
    return daily[max(earlier)]['close']


def industry_funds(retries: int = 4) -> list[dict] | None:
    """
    同花顺行业主力资金截面（当日）。返回
    [{name, amount(亿元), change(%), inflow, outflow, count}]，按净额降序。

    只有「即时」档，**无历史** —— 历史日期的资金流留空是接口限制，不是漏抓。

    akshare 这条线会偶发返回 None（内部 requests 拿到空响应），所以自己兜重试。
    """
    import akshare as ak

    df = None
    last_err: Exception | None = None
    for attempt in range(retries):
        try:
            df = ak.stock_fund_flow_industry_ths(symbol='即时')
            if df is not None and not df.empty:
                break
        except Exception as exc:  # noqa: BLE001
            last_err = exc
        if attempt < retries - 1:
            time.sleep(3.0 * (attempt + 1))
    if df is None or df.empty:
        print(f'  ⚠ 同花顺行业资金流失败（重试 {retries} 次）: {last_err}')
        return None

    def num(row, key, default=None):
        try:
            v = float(row[key])
            return v if v == v else default  # NaN 判断
        except (KeyError, TypeError, ValueError):
            return default

    out = []
    for _, r in df.iterrows():
        net = num(r, '净额')
        if net is None:
            continue
        out.append({
            'name': str(r['行业']).strip(),
            'amount': round(net, 2),
            'change': round(num(r, '行业-涨跌幅', 0.0) or 0.0, 2),
            'inflow': num(r, '流入资金'),
            'outflow': num(r, '流出资金'),
            'count': num(r, '公司家数'),
        })
    out.sort(key=lambda x: -x['amount'])
    return out


def cache_path(tag: str) -> Path:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return CACHE_DIR / f'ths-{tag}.json'


def load_cache(tag: str) -> dict | None:
    path = cache_path(tag)
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except Exception:  # noqa: BLE001
        return None


def save_cache(tag: str, payload: dict) -> None:
    cache_path(tag).write_text(
        json.dumps(payload, ensure_ascii=False), encoding='utf-8'
    )
