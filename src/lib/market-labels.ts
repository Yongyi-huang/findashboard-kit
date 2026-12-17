/**
 * 盘面数据的确定性结论（量能档位 / 涨跌方向）——由代码计算，不让模型自己比大小。
 *
 * 为什么要放这里：小模型做数字比较不可靠（实测把 1.19 万亿说成「处于 2.5–3 万亿区间」、
 * 把 914 < 1374 说成「上涨略多于下跌」）。所以门槛比对、方向判断一律在 Node 侧算好，
 * 以结论形式注入提示词，模型只负责用各自口吻表述。
 *
 * 阶梯表来源（改动门槛必须同步改提示词，反之亦然）：
 *   马老师  skills/trend-leader-perspective/prompts/distilled-v3.md 「量能阶梯条件分支体系」表
 *   钱多多  skills/qian-duoduo-perspective/prompts/distilled-v3.md 「模型1：量能分档体系」
 *           （原「框架C：量能分档决策」已收敛为指向模型1，以模型1 为准）
 */

export type TeacherId = "ma" | "qianduo";

export interface LadderRow {
  /** 该档位上限（万亿，不含）；Infinity 表示最高档 */
  lt: number;
  /** 档位名；null = 原表未设档（区间空档），不得命名 */
  label: string | null;
}

/** 马老师：<1.5 极致缩量 / 1.5-1.8 基础共振可行 / 1.8-2.5 震荡上行 / 2.5-3 扩圈前夜 / 3-3.5 多向并行 / ≥3.5 全面共振 */
const LADDER_MA: LadderRow[] = [
  { lt: 1.5, label: "极致缩量" },
  { lt: 1.8, label: "基础共振可行" },
  { lt: 2.5, label: "震荡上行" },
  { lt: 3.0, label: "扩圈前夜" },
  { lt: 3.5, label: "多向并行" },
  { lt: Infinity, label: "全面共振" },
];

/**
 * 钱多多：<1.5 极度低迷（口语别名「鸡肋市」）/ 1.5-2.0 量能不足 / 2.0-2.5 量能适中 /
 * 2.5-3.0 量能充沛 / 3.0-3.5 全面开花 / 3.5-4.0 火爆 / 4.0-5.0 原表未设档 / ≥5.0 加速见顶
 * 注：模型1 原文「≥3.0万亿 全面开花」与下一行「3.5-4.0 火爆」衔接，按 3.0–3.5 理解。
 */
const LADDER_QIAN: LadderRow[] = [
  { lt: 1.5, label: "极度低迷" },
  { lt: 2.0, label: "量能不足" },
  { lt: 2.5, label: "量能适中" },
  { lt: 3.0, label: "量能充沛" },
  { lt: 3.5, label: "全面开花" },
  { lt: 4.0, label: "火爆" },
  { lt: 5.0, label: null },
  { lt: Infinity, label: "加速见顶" },
];

export function normalizeTeacher(id: string | undefined): TeacherId | null {
  const raw = (id || "").trim().toLowerCase();
  if (raw === "ma") return "ma";
  if (raw === "qianduo" || raw === "qian") return "qianduo";
  return null;
}

export interface TurnoverVerdict {
  /** 两市成交额（亿元） */
  yi: number;
  /** 折合万亿，保留 2 位小数 */
  wanYi: number;
  /** 档位名；null 表示落在原表空档，不得命名 */
  label: string | null;
  /** 该档位下界（万亿，含）；空档时为 null */
  lowerWanYi: number | null;
  /** 该档位上界（万亿，不含）；最高档为 null */
  upperWanYi: number | null;
  /** 空档时的相邻档说明 */
  gapHint?: string;
}

export function classifyTurnover(yi: number, teacher: TeacherId): TurnoverVerdict {
  const ladder = teacher === "ma" ? LADDER_MA : LADDER_QIAN;
  const wanYi = Math.round((yi / 10000) * 100) / 100;
  const idx = ladder.findIndex((r) => wanYi < r.lt);
  const row = ladder[idx === -1 ? ladder.length - 1 : idx];
  const prev = idx > 0 ? ladder[idx - 1].lt : 0;

  if (row.label === null) {
    // 原表未设档的区间：只报边界，不命名（宁可不命名也不外推）
    const lower = ladder[idx - 1];
    const upper = ladder[idx + 1];
    return {
      yi,
      wanYi,
      label: null,
      lowerWanYi: prev,
      upperWanYi: row.lt,
      gapHint: `相邻档：${prev}–${row.lt} 之外为「${lower?.label ?? "-"}」与「${upper?.label ?? "-"}」`,
    };
  }

  return {
    yi,
    wanYi,
    label: row.label,
    lowerWanYi: idx > 0 ? prev : null,
    upperWanYi: row.lt === Infinity ? null : row.lt,
  };
}

export interface BreadthVerdict {
  direction: "涨多跌少" | "跌多涨少" | "涨跌持平";
  /** 多/少一方的家数差（持平为 0） */
  diff: number;
}

export function describeBreadth(advance: number, decline: number): BreadthVerdict {
  if (advance === decline) return { direction: "涨跌持平", diff: 0 };
  return advance > decline
    ? { direction: "涨多跌少", diff: advance - decline }
    : { direction: "跌多涨少", diff: decline - advance };
}
