/**
 * 农历日期 —— 修正原 `page-overview.tsx` 里写死的假农历。
 *
 * 原实现把「丙午（马年）六月」硬编码，再拿**公历 day** 拼「初/十/廿」，
 * 于是 12 月 8 日会渲染成「六月廿八」——月份是假的，日也不是农历日。
 *
 * 这里不引第三方库，直接用 `Intl.DateTimeFormat` 的中国历（`u-ca-chinese`）。
 * ICU 完整实现（Node 20+ / 所有现代浏览器）都内置，零依赖、零体积成本。
 *
 * 已验证（Node 22）：
 *   2026-12-08 → 丙午年十月三十（不是原实现的「六月廿八」）
 *   2026-02-17 → 丙午年正月初一（春节）
 *   2025-07-25 → 乙巳年闰六月初一（闰月正确识别）
 *
 * ⚠️ 依赖运行时的 ICU 数据。若 ICU 被裁剪（`node --icu-data-dir` 指向精简包），
 * `formatToParts` 会退化成公历。此处做了探测：拿不到 `yearName` 就返回 null，
 * 调用方渲染公历即可，不会显示一个错得更隐蔽的假农历。
 */

/** 地支 → 生肖。地支是干支年的第二个字。 */
const ZODIAC: Record<string, string> = {
  子: '鼠', 丑: '牛', 寅: '虎', 卯: '兔', 辰: '龙', 巳: '蛇',
  午: '马', 未: '羊', 申: '猴', 酉: '鸡', 戌: '狗', 亥: '猪',
};

const DIGITS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** 农历日的中文写法：初一 … 初十、十一 … 十九、二十、廿一 … 廿九、三十 */
function toChineseDay(day: number): string {
  if (day >= 1 && day <= 10) return `初${DIGITS[day]}`;
  if (day < 20) return `十${DIGITS[day - 10]}`;
  if (day === 20) return '二十';
  if (day < 30) return `廿${DIGITS[day - 20]}`;
  return '三十';
}

export interface LunarDate {
  /** 干支年，如「丙午」 */
  yearName: string;
  /** 生肖，如「马」 */
  zodiac: string;
  /** 农历月，含闰字，如「十月」「闰六月」 */
  month: string;
  /** 农历日的中文，如「三十」 */
  day: string;
  /** 一行式完整文案，如「丙午（马年）十月三十」 */
  text: string;
}

/**
 * 取某一天的农历信息。
 *
 * @param dateStr `YYYY-MM-DD`，按日历日处理（固定 UTC 正午，避开时区偏移把日期推走）
 * @returns ICU 不可用时返回 `null`，调用方应回退到只显示公历
 */
export function getLunarDate(dateStr: string): LunarDate | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).formatToParts(new Date(`${dateStr}T12:00:00Z`));
  } catch {
    return null;
  }

  // `yearName`（干支年）是 ICU 扩展字段，TS 的 lib.es2020.intl 尚未收录，
  // 因此这里按字符串取值而不是用 DateTimeFormatPartTypes 收窄。
  const pick = (type: string) => parts.find((p) => p.type === type)?.value;

  const yearName = pick('yearName');
  const month = pick('month');
  const dayRaw = pick('day');

  // ICU 被裁剪时会退化成公历：没有 yearName 就说明中国历数据缺失
  if (!yearName || !month || !dayRaw) return null;

  const dayNum = Number(dayRaw);
  if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 30) return null;

  const zodiac = ZODIAC[yearName.slice(-1)] ?? '';
  const day = toChineseDay(dayNum);

  return {
    yearName,
    zodiac,
    month,
    day,
    text: zodiac ? `${yearName}（${zodiac}年）${month}${day}` : `${yearName}年${month}${day}`,
  };
}
