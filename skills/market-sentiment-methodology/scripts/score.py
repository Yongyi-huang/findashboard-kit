#!/usr/bin/env python3
"""
市场情绪方法论 · 规则内核
==================================================================
纯标准库实现，无第三方依赖（不需要 pandas / numpy）。

设计原则：**AI 不做算术**。所有温度、相位、主线、仓位判定都由本脚本计算，
AI 只负责取数、调用本脚本、解读结果。同一份输入永远得到同一个输出。

用法：
    python3 scripts/score.py <snapshot.json>                # 输出 JSON
    python3 scripts/score.py <snapshot.json> --text         # 输出可读摘要
    python3 scripts/score.py <snapshot.json> --out out.json # 写文件

输入格式见 references/input-contract.md。
缺失字段不会报错：缺失的因子被剔除，权重重新归一，并如实降低 confidence。
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from typing import Any

# ------------------------------------------------------------------
# 参数区：所有手感参数集中在这里，调参只改这一处
# ------------------------------------------------------------------

WEIGHTS_V2 = {
    "breadth": 25,       # 市场广度（中位数涨幅优先，退化到涨跌比）
    "limitUp": 20,       # 涨停强度（相对 20 日均值优先，退化到绝对家数）
    "broken": 15,        # 炸板率（情绪见顶最灵敏的指标）
    "board": 20,         # 连板高度 + 晋级率
    "limitDown": 10,     # 跌停 / 大面股
    "volume": 10,        # 量能（方向加权：放量上涨加分，放量下跌扣分）
}

# 温度 v2 六档阈值（-100 ~ +100）。**初始值，需用历史数据回测校准。**
LEVELS_V2 = [
    (60, "过热"),
    (35, "活跃"),
    (10, "正常"),
    (-15, "偏冷"),
    (-40, "次冰"),
]

# 相位判定阈值
PHASE_DELTA = 8          # 动量绝对值达到多少才算升温/降温
PHASE_HOT = 60           # 什么温度算"高位"
PHASE_COLD = -40         # 什么温度算"低位"

# 历史分位所需最小样本
PERCENTILE_MIN_SAMPLES = 20

# 连板因子里的晋级率：每级 (零轴, 满分)。**经验初始值，未回测。**
# 级别越高，基数越小、晋级率中枢越低，所以零轴逐级下移。
PROMO_LEVELS = {
    "2to3": (0.35, 0.70),
    "3to4": (0.30, 0.60),
    "4to5": (0.25, 0.50),
}

# 哪些级别参与**温度计算**。默认只用 2to3。
#
# 为什么默认不把 3进4 / 4进5 算进温度：
#   六档阈值本身已是未回测的经验值，再叠两个同样未回测的晋级率零轴，
#   偏差会叠加而不是抵消。正确顺序是先用 backtest 积累数据校准 2to3，
#   再打开更多级别。
#
# 打开方式：改成 ("2to3", "3to4", "4to5")，并**同步改**
#   src/lib/temperature.ts 的 BOARD_PROMO_ENABLED，然后重跑
#   python3 tests/gen_crosscheck.py 与 npx tsx tests/crosscheck.ts。
#
# 不打开也不等于盲区：各级晋级率仍会算出来放进 `relay` 字段，
# 断层时 build_warnings 会给警告。
BOARD_PROMO_ENABLED = ("2to3",)

# 接力断层判定：高级别晋级率低于低级别的这个比例即视为断层
RELAY_BREAK_RATIO = 0.5

# 板块四维权重
SECTOR_WEIGHTS = {
    "change": 0.30,      # 当日涨幅
    "share": 0.30,       # 连板聚集度（该板块占全市场连板股比例）
    "flow": 0.25,        # 主力净流入
    "streak": 0.15,      # 持续天数
}

# 板块分类阈值（满分 100）
SECTOR_MAIN = 50         # ≥ 50 主线
SECTOR_BRANCH = 20       # ≥ 20 支线，其余为噪音

# 仓位规则表：温度档位 → (信号, 基准仓位, 操作方式)
POSITION_RULES = {
    "过热": ("减仓", 1.5, "只减不加，兑现为主"),
    "活跃": ("积极", 6.5, "围绕主线做，容忍波动"),
    "正常": ("中性", 5.0, "结构性机会，择优参与"),
    "偏冷": ("谨慎", 3.0, "只做低吸，不追高"),
    "次冰": ("防守", 2.0, "等企稳信号，不抄底"),
    "深冰": ("观望", 1.0, "风险偏好极低，以观望为主"),
}

# 相位对仓位的修正（单位：成）
PHASE_ADJUST = {
    "升温": 1.0,
    "见顶": -2.0,
    "降温": -1.0,
    "见底": 1.0,
    "震荡": 0.0,
}


# ------------------------------------------------------------------
# 工具函数
# ------------------------------------------------------------------

def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def round1(value: float) -> float:
    """保留 1 位小数，显式四舍五入（half-up）。

    不能用内置 round()——它是银行家舍入（.5 取偶），会与 TypeScript 的
    Math.round(v * 10) / 10 在 .5 处分叉，导致两套实现算出不同温度。
    """
    r = math.floor(value * 10 + 0.5) / 10
    return 0.0 if r == 0 else r


def num(value: Any) -> float | None:
    """转数字；非数字、NaN、None 一律返回 None（表示"缺失"）。"""
    if value is None or isinstance(value, bool):
        return None
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(n):
        return None
    return n


def dig(data: dict, *path: str) -> Any:
    """安全取嵌套字段：dig(snap, 'limits', 'limitUp')。"""
    cur: Any = data
    for key in path:
        if not isinstance(cur, dict):
            return None
        cur = cur.get(key)
    return cur


# ------------------------------------------------------------------
# 单因子打分：每个因子返回 (得分 -1~+1, 是否可用, 说明)
# ------------------------------------------------------------------

def factor_breadth(snap: dict) -> tuple[float | None, str]:
    """广度：中位数涨幅优先（更抗权重股扭曲），缺失时退化为涨跌比。"""
    median = num(dig(snap, "breadth", "medianChange"))
    if median is not None:
        # ±2% 的中位数涨跌幅即视为满分/零分
        return clamp(median / 2.0, -1, 1), f"中位数涨幅 {median:+.2f}%"

    adv = num(dig(snap, "breadth", "advance"))
    dec = num(dig(snap, "breadth", "decline"))
    if adv is None or dec is None or (adv + dec) <= 0:
        return None, "缺少涨跌家数"
    ratio = (adv - dec) / (adv + dec)
    return clamp(ratio, -1, 1), f"涨跌比 {ratio:+.2f}（上涨 {adv:.0f} / 下跌 {dec:.0f}）"


def factor_limit_up(snap: dict) -> tuple[float | None, str]:
    """涨停强度：相对 20 日均值的倍数优先，缺失时退化为绝对家数。"""
    limit_up = num(dig(snap, "limits", "limitUp"))
    if limit_up is None:
        return None, "缺少涨停家数"

    ma20 = num(dig(snap, "history", "limitUpMa20"))
    if ma20 is not None and ma20 > 0:
        rel = limit_up / ma20
        # 2 倍均值满分，0.5 倍零分
        return clamp((rel - 1.0) / 1.0, -1, 1), f"涨停 {limit_up:.0f} 家 = 20 日均值 {ma20:.0f} 的 {rel:.2f} 倍"

    # 退化口径：30 家为零轴，60 家满分
    return clamp((limit_up - 30) / 30, -1, 1), f"涨停 {limit_up:.0f} 家（绝对口径，30 家为零轴）"


def factor_broken(snap: dict) -> tuple[float | None, str]:
    """炸板率：炸板 / (涨停 + 炸板)。25% 为零轴，越低越热。"""
    limit_up = num(dig(snap, "limits", "limitUp"))
    broken = num(dig(snap, "limits", "brokenLimit"))
    if limit_up is None or broken is None or (limit_up + broken) <= 0:
        return None, "缺少炸板数据"

    rate = broken / (limit_up + broken)
    score = clamp((0.25 - rate) / 0.25, -1, 1)
    return score, f"炸板率 {rate * 100:.1f}%（{broken:.0f} 炸 / {limit_up + broken:.0f} 触及涨停）"


def promo_rates(snap: dict) -> dict[str, float | None]:
    """各级晋级率原始值（0~1）。缺失记 None，不记 0。"""
    limits = snap.get("limits") if isinstance(snap.get("limits"), dict) else {}
    return {
        "2to3": num(limits.get("promotion2to3")),
        "3to4": num(limits.get("promotion3to4")),
        "4to5": num(limits.get("promotion4to5")),
    }


def factor_board(snap: dict) -> tuple[float | None, str]:
    """连板：最高板高度分 与 启用级别的晋级率分 的平均。

    只有 BOARD_PROMO_ENABLED 里的级别参与打分；其余级别照样算出来，
    放进 `relay` 诊断字段（见 promo_rates / relay_diagnosis）。
    """
    parts: list[float] = []
    notes: list[str] = []

    max_board = num(dig(snap, "limits", "maxBoard"))
    if max_board is not None:
        # 3 板为零轴，6 板满分
        parts.append(clamp((max_board - 3) / 3, -1, 1))
        notes.append(f"最高 {max_board:.0f} 板")

    rates = promo_rates(snap)
    for key in BOARD_PROMO_ENABLED:
        rate = rates.get(key)
        zero, full = PROMO_LEVELS[key]
        if rate is None:
            continue
        parts.append(clamp((rate - zero) / (full - zero), -1, 1))
        label = key.replace("to", "进")
        notes.append(f"{label} 晋级率 {rate * 100:.0f}%")

    if not parts:
        return None, "缺少连板数据"
    return sum(parts) / len(parts), "、".join(notes)


def relay_diagnosis(snap: dict) -> dict:
    """接力诊断：各级晋级率 + 是否存在高位断层。

    高度行情里 2进3 高而 3进4/4进5 塌陷，说明接力资金只敢做低位、
    不敢接高位 —— 这是「高度有天花板」的早期信号，温度本身看不到。
    """
    rates = promo_rates(snap)
    available = {k: v for k, v in rates.items() if v is not None}

    breaks: list[str] = []
    order = ["2to3", "3to4", "4to5"]
    for i in range(len(order) - 1):
        low, high = order[i], order[i + 1]
        low_v, high_v = rates.get(low), rates.get(high)
        if low_v is None or high_v is None:
            continue
        if high_v < low_v * RELAY_BREAK_RATIO:
            breaks.append(
                f"{low.replace('to', '进')} {low_v * 100:.0f}% → "
                f"{high.replace('to', '进')} {high_v * 100:.0f}%"
            )

    return {
        "rates": rates,
        "available": sorted(available),
        "breaks": breaks,
        "enabled": list(BOARD_PROMO_ENABLED),
        "note": (
            "3进4 / 4进5 默认不参与温度计算（BOARD_PROMO_ENABLED），仅作诊断"
            if len(BOARD_PROMO_ENABLED) < 3
            else "全部级别均参与温度计算"
        ),
    }


def factor_limit_down(snap: dict) -> tuple[float | None, str]:
    """跌停 / 大面股：取两者中更差的一项，40 家跌停记满分负分。"""
    limit_down = num(dig(snap, "limits", "limitDown"))
    big_drop = num(dig(snap, "limits", "bigDropCount"))

    candidates: list[float] = []
    notes: list[str] = []
    if limit_down is not None:
        candidates.append(-clamp(limit_down / 40, 0, 1))
        notes.append(f"跌停 {limit_down:.0f} 家")
    if big_drop is not None:
        candidates.append(-clamp(big_drop / 150, 0, 1))
        notes.append(f"跌幅 >7% 共 {big_drop:.0f} 家")

    if not candidates:
        return None, "缺少跌停数据"
    return min(candidates), "、".join(notes)


def factor_volume(snap: dict) -> tuple[float | None, str]:
    """量能：方向加权。

    放量放大方向（放量上涨加分、放量下跌扣分）；
    缩量反向小幅修正（缩量上涨=反弹无量，扣分；缩量下跌=抛压衰竭，小幅加分）。
    """
    turnover = num(dig(snap, "volume", "turnover"))
    if turnover is None:
        return None, "缺少成交额"

    ma20 = num(dig(snap, "volume", "turnoverMa20"))
    if ma20 is None:
        ma20 = num(dig(snap, "history", "turnoverMa20"))
    if ma20 is None or ma20 <= 0:
        return None, "缺少 20 日均成交额"

    adv = num(dig(snap, "breadth", "advance")) or 0
    dec = num(dig(snap, "breadth", "decline")) or 0
    direction = 1.0 if adv > dec else (-1.0 if dec > adv else 0.0)

    rel = turnover / ma20
    if rel >= 1:
        magnitude = clamp((rel - 1) / 0.3, 0, 1)
    else:
        magnitude = -0.5 * clamp((1 - rel) / 0.3, 0, 1)

    return clamp(magnitude * direction, -1, 1), f"成交 {turnover:.0f} 亿 = 20 日均值 {ma20:.0f} 的 {rel:.2f} 倍（{'放量' if rel >= 1 else '缩量'}）"


FACTORS = {
    "breadth": factor_breadth,
    "limitUp": factor_limit_up,
    "broken": factor_broken,
    "board": factor_board,
    "limitDown": factor_limit_down,
    "volume": factor_volume,
}


# ------------------------------------------------------------------
# 温度计算
# ------------------------------------------------------------------

def level_of(score: float) -> str:
    for threshold, name in LEVELS_V2:
        if score >= threshold:
            return name
    return "深冰"


def temperature_v2(snap: dict) -> dict:
    """六因子加权，输出 -100 ~ +100。缺失因子剔除后权重重新归一。"""
    breakdown: dict[str, Any] = {}
    available_weight = 0.0
    total_weight = float(sum(WEIGHTS_V2.values()))
    weighted_sum = 0.0
    missing: list[str] = []

    for key, fn in FACTORS.items():
        weight = WEIGHTS_V2[key]
        score, note = fn(snap)
        if score is None:
            breakdown[key] = {"score": None, "weight": weight, "contribution": None, "note": note}
            missing.append(key)
            continue
        contribution = score * weight
        weighted_sum += contribution
        available_weight += weight
        breakdown[key] = {
            "score": round1(score * 100),
            "weight": weight,
            "contribution": round1(contribution),
            "note": note,
        }

    if available_weight <= 0:
        return {
            "score": None,
            "level": None,
            "confidence": 0.0,
            "breakdown": breakdown,
            "missing": missing,
            "note": "所有因子均缺失，无法计算温度",
        }

    # 归一：把可用因子的得分放大到满量程。
    # 注意必须乘回 100 —— weighted_sum 的量纲是「权重分」，除以 available_weight
    # 后落到 [-1, +1]，与 LEVELS_V2 / PHASE_HOT 等阈值（-100 ~ +100）不一致。
    score = weighted_sum / available_weight * 100
    return {
        "score": round1(score),
        "level": level_of(score),
        "confidence": round(available_weight / total_weight, 2),
        "breakdown": breakdown,
        "missing": missing,
        "note": None,
    }


def temperature_v1(snap: dict) -> dict:
    """四因子基线（-75 ~ +95），用于和 v2 对照，看清差异来自哪个因子。"""
    adv = num(dig(snap, "breadth", "advance")) or 0
    dec = num(dig(snap, "breadth", "decline")) or 0
    limit_up = num(dig(snap, "limits", "limitUp")) or 0
    limit_down = num(dig(snap, "limits", "limitDown")) or 0
    max_board = num(dig(snap, "limits", "maxBoard")) or 0

    total = adv + dec
    ratio = ((adv - dec) / total * 45) if total > 0 else 0.0
    up_score = min(limit_up / 2, 30)
    down_score = -min(limit_down / 2, 30)
    board_score = min(max_board * 4, 20)

    # 先逐项 round1 再求和 —— 必须与 TypeScript 的 calculateTemperature 顺序一致。
    # 顺序不同会分叉：TS 是 round1(ratio)+round1(up)+round1(down)+round1(board)，
    # 若这里用未舍入值求和，遇到 .5 边界会算出不同整数
    # （实测：未舍入 36.45 → 36，TS 逐项舍入后 36.5 → 37）。
    ratio_r = round1(clamp(ratio, -45, 45))
    up_r = round1(up_score)
    down_r = round1(down_score)
    board_r = round1(board_score)

    # 最终取整用显式 half-up，与 TS 的 Math.round 对齐。
    # Python 内置 round() 是银行家舍入，遇到 .5 会与 TS 分叉。
    raw = clamp(ratio_r + up_r + down_r + board_r, -80, 100)
    score = int(math.floor(raw + 0.5))

    return {
        "score": score,
        "breakdown": {
            "ratio": ratio_r,
            "limitUp": up_r,
            "limitDown": down_r,
            "board": board_r,
        },
    }


# ------------------------------------------------------------------
# 动量 / 分位 / 相位
# ------------------------------------------------------------------

def history_temps(snap: dict) -> list[float]:
    raw = dig(snap, "history", "temps")
    if not isinstance(raw, list):
        return []
    return [n for n in (num(v) for v in raw) if n is not None]


def momentum(snap: dict, current: float | None) -> dict:
    if current is None:
        return {"value": None, "prev": None, "available": False, "reason": "当日温度不可用"}

    prev = num(dig(snap, "meta", "prevTemp"))
    if prev is None:
        temps = history_temps(snap)
        if temps:
            prev = temps[-1]
    if prev is None:
        return {"value": None, "prev": None, "available": False, "reason": "缺少前一交易日温度"}

    return {"value": round1(current - prev), "prev": round1(prev), "available": True, "reason": None}


def percentile(snap: dict, current: float | None) -> dict:
    if current is None:
        return {"value": None, "window": 0, "available": False, "reason": "当日温度不可用"}

    temps = history_temps(snap)
    window = len(temps)
    if window < PERCENTILE_MIN_SAMPLES:
        return {
            "value": None,
            "window": window,
            "available": False,
            "reason": f"历史样本 {window} 个，少于所需的 {PERCENTILE_MIN_SAMPLES} 个交易日",
        }

    below = sum(1 for t in temps if t < current)
    return {
        "value": round(below / window, 3),
        "window": window,
        "available": True,
        "reason": None,
    }


def phase(temp: dict, mom: dict) -> dict:
    """相位：同样的温度，方向不同，操作完全相反。"""
    score = temp.get("score")
    if score is None:
        return {"value": None, "available": False, "reason": "当日温度不可用"}
    if not mom.get("available"):
        return {"value": None, "available": False, "reason": mom.get("reason")}

    delta = mom["value"]
    if score >= PHASE_HOT and delta <= 0:
        value = "见顶"
    elif score <= PHASE_COLD and delta >= 0:
        value = "见底"
    elif delta >= PHASE_DELTA:
        value = "升温"
    elif delta <= -PHASE_DELTA:
        value = "降温"
    else:
        value = "震荡"

    return {"value": value, "available": True, "reason": None}


# ------------------------------------------------------------------
# 主线识别
# ------------------------------------------------------------------

def score_sectors(snap: dict) -> list[dict]:
    sectors = snap.get("sectors")
    if not isinstance(sectors, list) or not sectors:
        return []

    total_limit_up = num(dig(snap, "limits", "limitUp")) or 0
    results: list[dict] = []

    for item in sectors:
        if not isinstance(item, dict):
            continue
        name = item.get("name")
        if not name:
            continue

        parts: dict[str, float | None] = {}
        change = num(item.get("change"))
        parts["change"] = clamp(change / 3.0, -1, 1) if change is not None else None

        sector_limit_up = num(item.get("limitUpCount"))
        if sector_limit_up is not None and total_limit_up > 0:
            share = sector_limit_up / total_limit_up
            parts["share"] = clamp(share / 0.25, 0, 1)
        else:
            parts["share"] = None

        flow = num(item.get("netInflow"))
        parts["flow"] = clamp(flow / 50.0, -1, 1) if flow is not None else None

        streak = num(item.get("streakDays"))
        parts["streak"] = clamp(streak / 3.0, 0, 1) if streak is not None else None

        available = {k: v for k, v in parts.items() if v is not None}
        if not available:
            continue

        weight_sum = sum(SECTOR_WEIGHTS[k] for k in available)
        raw = sum(SECTOR_WEIGHTS[k] * v for k, v in available.items())
        score = (raw / weight_sum) * 100 if weight_sum > 0 else 0.0

        if score >= SECTOR_MAIN:
            klass = "主线"
        elif score >= SECTOR_BRANCH:
            klass = "支线"
        else:
            klass = "噪音"

        results.append({
            "name": name,
            "score": round1(score),
            "class": klass,
            "stage": stage_of(item, parts, total_limit_up),
            "action": None,
            "factors": {k: (round1(v * 100) if v is not None else None) for k, v in parts.items()},
            "confidence": round(weight_sum / sum(SECTOR_WEIGHTS.values()), 2),
            "detail": {
                "change": change,
                "limitUpCount": sector_limit_up,
                "netInflow": flow,
                "streakDays": streak,
                "bias60": num(item.get("bias60")),
            },
        })
        results[-1]["action"] = action_for(klass, results[-1]["stage"])

    results.sort(key=lambda s: s["score"], reverse=True)
    return results


def stage_of(item: dict, parts: dict[str, float | None], total_limit_up: float) -> str:
    """阶段判定（仅用当日截面，是启发式规则，不是周期模型）。"""
    change = num(item.get("change"))
    streak = num(item.get("streakDays"))
    flow = num(item.get("netInflow"))
    bias60 = num(item.get("bias60"))
    share = parts.get("share")

    if change is not None and change <= 0 and (streak or 0) >= 2 and (flow or 0) < 0:
        return "退潮"
    if (change is not None and change >= 3) or (bias60 is not None and bias60 >= 8):
        return "高潮"
    if (streak or 0) <= 1 and (share or 0) >= 0.4:
        return "启动"
    if (streak or 0) >= 2 and (share or 0) >= 0.25:
        return "发酵"
    return "观察"


STAGE_ACTION = {
    "启动": "可小仓位试错，验证承接",
    "发酵": "主线确认，围绕核心股参与",
    "高潮": "不追高，只减不加",
    "退潮": "离场，不抄底",
    "观察": "暂不参与，等信号",
}

CLASS_OVERRIDE = {
    "噪音": "不参与，等信号",
    "支线": "小仓位跟随，不做核心仓",
}


def action_for(klass: str, stage: str) -> str:
    """操作建议：先看分类，再看阶段。噪音板块无论处于什么阶段都不参与。"""
    if klass in CLASS_OVERRIDE:
        return CLASS_OVERRIDE[klass]
    return STAGE_ACTION.get(stage, "暂不参与")


# ------------------------------------------------------------------
# 结论合成
# ------------------------------------------------------------------

def verdict(temp: dict, ph: dict, sectors: list[dict]) -> dict:
    level = temp.get("level")
    if level is None:
        return {
            "signal": "无法判定",
            "position": None,
            "action": "数据不足，先补齐缺失字段",
            "triggers": [],
            "invalidation": [],
        }

    signal, base_position, action = POSITION_RULES[level]
    adjust = 0.0
    if ph.get("available"):
        adjust = PHASE_ADJUST.get(ph["value"], 0.0)

    position = clamp(base_position + adjust, 0.0, 10.0)

    mains = [s["name"] for s in sectors if s["class"] == "主线"]
    triggers = [f"主线方向：{'、'.join(mains)}"] if mains else ["当前无明确主线，以结构性机会为主"]
    if ph.get("available") and ph["value"] == "升温":
        triggers.append("情绪升温，可逐步加仓至上限")
    if ph.get("available") and ph["value"] == "降温":
        triggers.append("情绪降温，任何反弹都先减仓")

    invalidation = []
    if temp.get("score") is not None:
        invalidation.append(f"温度跌破 {LEVELS_V2[2][0]}°（正常档下沿）即视为判断失效")
    if ph.get("available") and ph["value"] in ("升温", "见底"):
        invalidation.append("量能无法持续放大，则升温判断失效")
    if not invalidation:
        invalidation.append("关键因子缺失时，任何仓位建议都不成立")

    return {
        "signal": signal,
        "position": round1(position),
        "action": action,
        "triggers": triggers,
        "invalidation": invalidation,
    }


def build_report(snap: dict) -> dict:
    temp = temperature_v2(snap)
    mom = momentum(snap, temp.get("score"))
    pct = percentile(snap, temp.get("score"))
    ph = phase(temp, mom)
    sectors = score_sectors(snap)
    v1 = temperature_v1(snap)
    relay = relay_diagnosis(snap)

    missing_fields = snap.get("meta", {}).get("missing")
    if not isinstance(missing_fields, list):
        missing_fields = []

    return {
        "meta": {
            "date": dig(snap, "meta", "date"),
            "generatedBy": "score.py",
            "version": "1.1.0",
            "inputMissing": missing_fields,
        },
        "temperature": temp,
        "temperatureV1": v1,
        "momentum": mom,
        "percentile": pct,
        "phase": ph,
        "relay": relay,
        "sectors": sectors,
        "verdict": verdict(temp, ph, sectors),
        "warnings": build_warnings(temp, pct, ph, sectors, relay, snap),
    }


def detect_regime_risks(snap: dict, temp: dict) -> list[str]:
    """失效场景的启发式检测。

    boundaries.md 第三节列了五类会让方法失效的场景。这里把其中能自动识别的
    四类做成运行时警告（第五类「新股/次新主导」需要板块口径，snapshot 里没有，
    只能靠人工判断）。
    """
    risks: list[str] = []
    breakdown = temp.get("breakdown") or {}

    # ① 流动性枯竭 / 熔断级：所有可用因子同时打满或打零 → 区分度归零
    scores = [
        abs(item["score"]) / 100
        for item in breakdown.values()
        if isinstance(item, dict) and item.get("score") is not None
    ]
    if len(scores) >= 4 and all(s >= 0.95 for s in scores):
        risks.append(
            "疑似流动性枯竭/熔断级行情：可用因子同时打满或打零，区分度归零。"
            "此时应停止使用情绪指标。"
        )

    median = num(dig(snap, "breadth", "medianChange"))
    limit_up = num(dig(snap, "limits", "limitUp"))
    limit_down = num(dig(snap, "limits", "limitDown"))
    broken = num(dig(snap, "limits", "brokenLimit"))

    # ② 政策驱动的单日暴涨暴跌：广度极端 + 涨跌停极端 + 炸板率极低
    if median is not None and abs(median) >= 3.0:
        extreme_limits = (limit_up is not None and limit_up >= 100) or (
            limit_down is not None and limit_down >= 60
        )
        low_broken = False
        if broken is not None and limit_up is not None and (limit_up + broken) > 0:
            low_broken = broken / (limit_up + broken) <= 0.10
        if extreme_limits and low_broken:
            risks.append(
                "疑似政策驱动的单日极端行情：涨跌停结构被行政力量扭曲，"
                "炸板率与晋级率失去意义。应降低情绪权重，看政策持续性而非情绪。"
            )

    # ③ 极端缩量阴跌：量能萎缩 + 涨停低位 + 温度偏冷
    turnover = num(dig(snap, "volume", "turnover"))
    turnover_ma20 = num(dig(snap, "volume", "turnoverMa20"))
    score = temp.get("score")
    if (
        turnover is not None
        and turnover_ma20 is not None
        and turnover_ma20 > 0
        and turnover / turnover_ma20 <= 0.6
        and limit_up is not None
        and limit_up <= 20
        and score is not None
        and score <= 10
    ):
        risks.append(
            "疑似极端缩量阴跌：涨停家数低位且量能萎缩，情绪指标会长期偏冷但市场未必见底。"
            "应结合估值与宏观，不靠情绪抄底。"
        )

    # ④ 指数与个股背离：中位数涨幅与指数涨跌幅方向相反且差距够大
    indices = snap.get("indices")
    if isinstance(indices, list) and median is not None:
        for item in indices:
            if not isinstance(item, dict):
                continue
            index_change = num(item.get("change"))
            if index_change is None:
                continue
            if index_change * median < 0 and abs(index_change - median) >= 1.5:
                risks.append(
                    f"指数与个股背离：{item.get('name') or '指数'} {index_change:+.2f}% "
                    f"而个股中位数 {median:+.2f}%。权重股扭曲了指数，"
                    "应以中位数涨幅而非指数涨跌判断赚钱效应。"
                )
            break

    return risks


def build_warnings(
    temp: dict,
    pct: dict,
    ph: dict,
    sectors: list[dict],
    relay: dict | None = None,
    snap: dict | None = None,
) -> list[str]:
    warnings: list[str] = []
    conf = temp.get("confidence") or 0
    if conf < 1:
        missing = "、".join(temp.get("missing") or [])
        warnings.append(f"温度置信度 {conf:.0%}，缺失因子：{missing}。补齐前不应作为仓位依据。")
    if not pct.get("available"):
        warnings.append(f"历史分位不可用：{pct.get('reason')}。没有分位就无法判断当前温度是罕见还是常态。")
    if not ph.get("available"):
        warnings.append(f"相位不可用：{ph.get('reason')}。同样的温度，方向不同操作完全相反。")
    if not sectors:
        warnings.append("缺少板块数据，无法识别主线。")
    if temp.get("score") is not None and temp["score"] >= 60:
        warnings.append("温度处于过热区间，追高风险显著。")
    if relay and relay.get("breaks"):
        warnings.append(
            "接力断层：" + "；".join(relay["breaks"])
            + "。高位接力意愿不足，连板高度可能有天花板。"
        )
    if snap is not None:
        warnings.extend(detect_regime_risks(snap, temp))
    return warnings


# ------------------------------------------------------------------
# 输出
# ------------------------------------------------------------------

def to_text(report: dict) -> str:
    temp = report["temperature"]
    lines: list[str] = []
    date = report["meta"].get("date") or "未知日期"
    lines.append(f"=== 市场情绪判定 · {date} ===")

    if temp.get("score") is None:
        lines.append(f"温度：无法计算（{temp.get('note')}）")
    else:
        lines.append(f"温度 v2：{temp['score']}° {temp['level']}（置信度 {temp['confidence']:.0%}）")
        lines.append(f"温度 v1 基线：{report['temperatureV1']['score']}°（四因子旧口径，仅供对照）")
        for key, item in temp["breakdown"].items():
            if item["score"] is None:
                lines.append(f"  - {key:<10} 缺失：{item['note']}")
            else:
                lines.append(f"  - {key:<10} {item['score']:+6.1f} / 权重 {item['weight']:<3} 贡献 {item['contribution']:+6.1f}  {item['note']}")

    mom = report["momentum"]
    lines.append(
        f"动量：{mom['value']:+.1f}°（前值 {mom['prev']}°）" if mom["available"] else f"动量：不可用（{mom['reason']}）"
    )
    pct = report["percentile"]
    lines.append(
        f"分位：{pct['value']:.0%}（近 {pct['window']} 个交易日）" if pct["available"] else f"分位：不可用（{pct['reason']}）"
    )
    ph = report["phase"]
    lines.append(f"相位：{ph['value']}" if ph["available"] else f"相位：不可用（{ph['reason']}）")

    if report["sectors"]:
        lines.append("--- 板块 ---")
        for s in report["sectors"][:8]:
            lines.append(
                f"  {s['name']:<8} {s['score']:>6.1f}  {s['class']} / {s['stage']}  → {s['action']}"
            )
    else:
        lines.append("--- 板块 --- 无数据")

    v = report["verdict"]
    lines.append("--- 结论 ---")
    lines.append(f"信号：{v['signal']}    建议仓位：{v['position']} 成    操作：{v['action']}")
    for t in v["triggers"]:
        lines.append(f"  触发：{t}")
    for i in v["invalidation"]:
        lines.append(f"  失效：{i}")

    if report["warnings"]:
        lines.append("--- 警告 ---")
        for w in report["warnings"]:
            lines.append(f"  ! {w}")

    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="市场情绪方法论 · 规则内核")
    parser.add_argument("snapshot", help="snapshot JSON 文件路径")
    parser.add_argument("--text", action="store_true", help="输出可读摘要而非 JSON")
    parser.add_argument("--out", help="把结果写入指定文件")
    args = parser.parse_args()

    try:
        with open(args.snapshot, "r", encoding="utf-8") as f:
            snap = json.load(f)
    except FileNotFoundError:
        print(f"错误：找不到文件 {args.snapshot}", file=sys.stderr)
        return 2
    except json.JSONDecodeError as exc:
        print(f"错误：JSON 解析失败 —— {exc}", file=sys.stderr)
        return 2

    if not isinstance(snap, dict):
        print("错误：snapshot 顶层必须是对象", file=sys.stderr)
        return 2

    report = build_report(snap)
    output = to_text(report) if args.text else json.dumps(report, ensure_ascii=False, indent=2)

    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(output + "\n")
        print(f"已写入 {args.out}")
    else:
        print(output)
    return 0


if __name__ == "__main__":
    sys.exit(main())
