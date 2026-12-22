/**
 * Wind Alice Market (万得 AIFin Market) 数据接入
 *
 * 通过 Wind 官方 MCP 服务（JSON-RPC over HTTP）取数：
 *   1. initialize  —— 建立 MCP 会话
 *   2. tools/call  —— 调用具体取数工具
 *
 * 鉴权：Authorization: Bearer <WIND_API_KEY>
 * 响应：SSE 或直接 JSON-RPC，兼容两种解析。
 *
 * API Key 仅从环境变量 / 服务端配置读取，严禁硬编码或下发到前端。
 * 官方文档：https://aifinmarket.wind.com.cn
 */

import { classifyTurnover, describeBreadth, normalizeTeacher } from "./market-labels";

export class WindError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "WindError";
    this.code = code;
  }
}

const WIND_MCP_ENDPOINTS: Record<string, string> = {
  stock_data: "https://mcp.wind.com.cn/vserver_stock_data/mcp/",
  fund_data: "https://mcp.wind.com.cn/vserver_fund_data/mcp/",
  index_data: "https://mcp.wind.com.cn/vserver_index_data/mcp/",
  bond_data: "https://mcp.wind.com.cn/vserver_bond_data/mcp/",
  financial_docs: "https://mcp.wind.com.cn/vserver_financial_docs/mcp/",
  economic_data: "https://mcp.wind.com.cn/vserver_economic_data/mcp/",
  analytics_data: "https://mcp.wind.com.cn/vserver_analytics_data/mcp/",
};

const MCP_PROTOCOL_VERSION = "2025-03-26";
const CLIENT_INFO = { name: "ai-advisor-wind", version: "1.0.0" };

function getApiKey(): string {
  return (process.env.WIND_API_KEY ?? "").trim();
}

/**
 * 解析 MCP 响应：可能是纯 JSON-RPC，也可能是 SSE（data: {...} 多帧）。
 */
function parseMcpResponse(text: string): {
  result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean };
  error?: { message?: string } | string;
} {
  const trimmed = text.trim();

  // 1) 直接是 JSON
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // fall through to SSE parsing
    }
  }

  // 2) SSE：逐帧找最后一个带 result/error 的 JSON
  let lastPayload: Record<string, unknown> | null = null;
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === "[DONE]") continue;
    try {
      const obj = JSON.parse(dataStr) as Record<string, unknown>;
      if (obj.result !== undefined || obj.error !== undefined) {
        lastPayload = obj;
      }
    } catch {
      // ignore partial frame
    }
  }
  return (lastPayload ?? {}) as never;
}

async function mcpRequest(
  serverType: keyof typeof WIND_MCP_ENDPOINTS,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 30_000,
): Promise<unknown> {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new WindError("AUTH_ERROR", "WIND_API_KEY 未配置");
  }
  const endpoint = WIND_MCP_ENDPOINTS[serverType];
  if (!endpoint) {
    throw new WindError("ROUTE_ERROR", `未知的 Wind 服务类型: ${String(serverType)}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Date.now(),
        method,
        params,
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      throw new WindError(
        "NETWORK_ERROR",
        `Wind MCP HTTP ${resp.status}`,
      );
    }

    const text = await resp.text();
    const payload = parseMcpResponse(text);

    if (payload.error) {
      const msg =
        typeof payload.error === "string"
          ? payload.error
          : payload.error.message ?? "Wind 接口返回错误";
      throw new WindError("BACKEND_ERROR", msg);
    }
    if (payload.result?.isError) {
      const msg = payload.result.content?.[0]?.text ?? "Wind 工具返回错误";
      throw new WindError("BACKEND_ERROR", msg);
    }
    return payload.result;
  } catch (err) {
    if (err instanceof WindError) throw err;
    if (err instanceof Error && err.name === "AbortError") {
      throw new WindError("NETWORK_ERROR", "Wind 请求超时");
    }
    throw new WindError(
      "NETWORK_ERROR",
      err instanceof Error ? err.message : "Wind 网络请求失败",
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 调用 Wind 取数工具：先 initialize 建立会话，再 tools/call。
 */
export async function windCall(
  serverType: keyof typeof WIND_MCP_ENDPOINTS,
  toolName: string,
  toolParams: Record<string, unknown>,
): Promise<unknown> {
  await mcpRequest(serverType, "initialize", {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: CLIENT_INFO,
  });
  const result = await mcpRequest(
    serverType,
    "tools/call",
    { name: toolName, arguments: toolParams },
    60_000,
  );
  return result;
}

/**
 * 从 tools/call 结果中解析出表格数据（columns + rows）。
 * Wind 工具把业务数据包在 result.content[0].text 的 JSON 字符串里。
 */
export function parseWindTable(
  result: unknown,
): { columns: string[]; rows: string[][]; unit: Record<string, string> } | null {
  const content = (
    result as { content?: Array<{ type?: string; text?: string }> }
  )?.content;
  const text = content?.find((c) => c.type === "text" || typeof c.text === "string")
    ?.text;
  if (!text) return null;

  let parsed: {
    data?: {
      columns?: Array<{ name: string }>;
      rows?: unknown[][];
      unit?: Record<string, string>;
    };
    error?: unknown;
  };
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed.error) return null;
  const data = parsed.data;
  if (!data?.columns || !data?.rows) return null;

  const columns = data.columns.map((c) => c.name);
  const rows = data.rows.map((r) => r.map((cell) => String(cell ?? "")));
  return { columns, rows, unit: data.unit ?? {} };
}

/** 按列名取某一行的字段值 */
function cell(row: string[], columns: string[], name: string): string {
  const idx = columns.indexOf(name);
  return idx >= 0 ? row[idx] : "";
}

export interface IndexSnapshot {
  code: string;
  name: string;
  price: string;
  changePct: string;
  turnoverYi: number | null; // 成交额（亿元）
  advance?: number;
  decline?: number;
  flat?: number;
}

/**
 * 获取单个指数的行情快照。
 */
async function fetchIndexSnapshot(
  windcode: string,
  indexes: string[],
  withBreadth = false,
): Promise<IndexSnapshot | null> {
  const fields = withBreadth
    ? ["中文简称", "最新成交价", "涨跌幅", "成交额", "上涨家数", "下跌家数", "平盘家数"]
    : ["中文简称", "最新成交价", "涨跌幅", "成交额"];
  const result = await windCall("index_data", "get_index_price_indicators", {
    windcode,
    indexes: indexes.length ? indexes.join(",") : fields.join(","),
  });
  const table = parseWindTable(result);
  if (!table || table.rows.length === 0) return null;

  const row = table.rows[0];
  const turnoverYuan = Number(cell(row, table.columns, "成交额"));
  const num = (v: string): number | undefined => {
    const n = Number(v);
    return Number.isFinite(n) && v !== "" ? n : undefined;
  };

  return {
    code: windcode,
    name: cell(row, table.columns, "中文简称") || windcode,
    price: cell(row, table.columns, "最新成交价"),
    changePct: cell(row, table.columns, "涨跌幅"),
    turnoverYi: Number.isFinite(turnoverYuan)
      ? Math.round((turnoverYuan / 1e8) * 10) / 10
      : null,
    advance: num(cell(row, table.columns, "上涨家数")),
    decline: num(cell(row, table.columns, "下跌家数")),
    flat: num(cell(row, table.columns, "平盘家数")),
  };
}

export interface MarketBreadth {
  date: string;
  /** 数据获取时刻（北京时间 HH:MM）；akshare 快照提供，缺失时下游按当前时间近似 */
  time?: string | null;
  indexes: IndexSnapshot[];
  /** 两市成交额（沪市 + 深市，A+B 合计），亿元；仅 akshare 快照提供，取不到则缺省 */
  marketTurnoverYi?: number | null;
  source: "wind" | "akshare";
}

/**
 * 获取今日 A 股客观盘面快照（三大指数 + 上证成分涨跌家数）。
 * 任何一个指数失败不影响其它；全部失败时抛错由调用方降级。
 */
/**
 * 北京时区（UTC+8）下的当前日期，格式 YYYY-MM-DD。
 * A 股交易日历按北京时间走，避免凌晨时段 UTC 切片错标成前一天。
 */
export function todayInShanghai(): string {
  const now = new Date();
  const bj = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return bj.toISOString().slice(0, 10);
}

let snapshotPromise: Promise<MarketBreadth | null> | null = null;

/**
 * 获取今日 A 股客观盘面快照（三大指数 + 上证成分涨跌家数）。
 * 三个指数并行请求（单个失败不影响其余），同一时刻并发只打一轮 Wind；
 * 全部失败时返回 null，由调用方降级。
 */
export async function fetchTodayMarketSnapshot(): Promise<MarketBreadth | null> {
  if (snapshotPromise) return snapshotPromise;

  snapshotPromise = (async () => {
    const targets: Array<{ code: string; breadth: boolean }> = [
      { code: "000001.SH", breadth: true }, // 上证指数（成分涨跌家数）
      { code: "399001.SZ", breadth: false }, // 深证成指
      { code: "399006.SZ", breadth: false }, // 创业板指
    ];

    const results = await Promise.allSettled(
      targets.map((t) => fetchIndexSnapshot(t.code, [], t.breadth)),
    );

    const indexes: IndexSnapshot[] = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled" && r.value) {
        indexes.push(r.value);
      } else if (r.status === "rejected") {
        const err = r.reason;
        console.error(
          `[wind] 指数 ${targets[i].code} 取数失败:`,
          err instanceof WindError ? `${err.code} ${err.message}` : err,
        );
      }
    });

    if (indexes.length === 0) return null;

    return { date: todayInShanghai(), indexes, source: "wind" };
  })();

  try {
    return await snapshotPromise;
  } finally {
    // 完成后释放，让下次调用重新取数（成功/失败都释放，TTL 由调用方缓存控制）
    snapshotPromise = null;
  }
}

/**
 * 盘面数据所处时段。量能档位表是「全天成交额」口径，必须区分：
 * - intraday 盘中：成交额是当日部分累计，不能下档位结论
 * - preOpen 盘前（交易日 09:30 前）：实时源返回的其实是上一交易日收盘数据
 * - closed 收盘后（交易日 15:00 后）与周末：数据为（最近交易日的）全天口径
 */
export type SessionPhase = "intraday" | "preOpen" | "closed";

export interface SessionInfo {
  phase: SessionPhase;
  /** 数据时刻（北京时间 HH:MM）；缺失时为空串 */
  asOf: string;
}

/**
 * 按快照自带的获取时刻判断时段；快照未提供时刻时（Wind 备源）按当前北京时间近似。
 * 交易时段判断只看星期与钟点，不含法定节假日——节假日表现与周末相同（closed），
 * 不会造成误判：此时实时源返回的也是上一交易日收盘数据，标注口径即可。
 */
export function sessionOfSnapshot(snap: MarketBreadth): SessionInfo {
  const hhmm = typeof snap.time === "string" && /^\d{2}:\d{2}$/.test(snap.time) ? snap.time : "";
  const now = new Date();
  const bj = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const [h, m] = (hhmm || bj.toISOString().slice(11, 16)).split(":").map(Number);
  const minutes = h * 60 + m;
  const weekday = bj.getUTCDay(); // 0=周日 6=周六（已平移到北京时间）
  if (weekday === 0 || weekday === 6) return { phase: "closed", asOf: hhmm };
  if (minutes < 9 * 60 + 30) return { phase: "preOpen", asOf: hhmm };
  if (minutes < 15 * 60) return { phase: "intraday", asOf: hhmm };
  return { phase: "closed", asOf: hhmm };
}

/**
 * 把盘面快照格式化成注入 LLM 的文本（客观数据 + 代码算好的确定性结论）。
 *
 * teacher 用于取该人设自己的量能阶梯表，算好档位名后写进文本；
 * 不传或未知人设时只给原始数字，不给档位（不猜）。
 */
export function formatMarketSnapshotForPrompt(
  snap: MarketBreadth,
  teacher?: string | null,
): string {
  const sourceLabel =
    snap.source === "wind" ? "万得 Wind" : "akshare 免费公开数据源";
  const tid = normalizeTeacher(teacher ?? undefined);
  const session = sessionOfSnapshot(snap);
  const lines: string[] = [];

  // 时段口径标注：盘面数据是「哪个时刻、哪种口径」必须说清，防止把部分累计当全天、把昨日的当今日
  if (session.phase === "intraday") {
    lines.push(
      `【盘面数据 · 交易日 ${snap.date} 盘中 ${session.asOf || "当前时刻"}】（数据来源：${sourceLabel}；成交额为当日盘中累计，非全天口径）`,
    );
  } else if (session.phase === "preOpen") {
    lines.push(
      `【盘面数据 · ${snap.date} 开盘前获取】（数据来源：${sourceLabel}；今日尚未开盘，以下实为上一交易日的收盘数据）`,
    );
  } else {
    lines.push(`【今日 A 股客观盘面数据 · 交易日 ${snap.date}】（数据来源：${sourceLabel}）`);
  }

  if (typeof snap.marketTurnoverYi === "number" && Number.isFinite(snap.marketTurnoverYi)) {
    let line = `- 两市成交额（沪市 + 深市，A+B 股合计）：约 ${snap.marketTurnoverYi} 亿元`;
    if (session.phase === "intraday") {
      // 盘中部分累计：量能档位是全天口径，盘中下结论必然系统性低估——不下档，明确留给收盘
      line += `（截至 ${session.asOf || "当前"} 盘中累计，全天尚未走完）`;
      if (tid) {
        line += `；量能档位：盘中不下档位结论（档位表按全天成交额划分，须以收盘后全天数据判断），回答中也不得提前给出档位名`;
      }
      lines.push(line);
    } else if (tid) {
      const v = classifyTurnover(snap.marketTurnoverYi, tid);
      line += `（折合 ${v.wanYi.toFixed(2)} 万亿）`;
      if (v.label) {
        const range =
          v.lowerWanYi === null
            ? `低于 ${v.upperWanYi} 万亿`
            : v.upperWanYi === null
              ? `不低于 ${v.lowerWanYi} 万亿`
              : `${v.lowerWanYi}–${v.upperWanYi} 万亿`;
        line += `；量能档位：${range}，属「${v.label}」档`;
      } else {
        line += `；量能档位：位于 ${v.lowerWanYi}–${v.upperWanYi} 万亿之间，分档表未设档（不得自行命名）`;
      }
      lines.push(line);
    } else {
      lines.push(line);
    }
  }
  for (const ix of snap.indexes) {
    const parts: string[] = [];
    parts.push(`${ix.name} ${ix.price} 点（${Number(ix.changePct) >= 0 ? "+" : ""}${ix.changePct}%）`);
    if (ix.turnoverYi !== null) parts.push(`成交额约 ${ix.turnoverYi} 亿元`);
    if (ix.advance !== undefined) {
      parts.push(`成分股：上涨 ${ix.advance} / 下跌 ${ix.decline ?? "-"} / 平盘 ${ix.flat ?? "-"}`);
      if (typeof ix.decline === "number") {
        const b = describeBreadth(ix.advance, ix.decline);
        parts.push(
          b.diff === 0 ? b.direction : `${b.direction}（多/少一方多 ${b.diff} 家）`,
        );
      }
    }
    lines.push(`- ${parts.join("，")}`);
  }
  lines.push(
    "（注：以上为客观行情数据；单个指数后的成交额为指数成分口径，两市成交额为全市场合计口径。量能档位、涨跌方向已由数据层按固定规则算好，回答时逐字引用，不要自行换算或改判。）",
  );
  if (session.phase === "intraday") {
    // 预置句直接写入真实数字——实测让模型「替换 X」会顶替成单个指数的成交额，所以不留任何替换动作
    const yi =
      typeof snap.marketTurnoverYi === "number" && Number.isFinite(snap.marketTurnoverYi)
        ? Math.round(snap.marketTurnoverYi)
        : null;
    const quoted =
      yi !== null
        ? `两市成交额目前累计约 ${yi} 亿元，全天尚未走完，档位表按全天成交额划分，须以收盘后数据判断，盘中不下档位结论`
        : `两市成交额目前为盘中累计口径、全天尚未走完，档位表按全天成交额划分，须以收盘后数据判断，盘中不下档位结论`;
    lines.push(
      `（盘中口径补充：成交额是当日截至上述时刻的累计值，不是全天数据。若被问到量能档位/量级，一律照抄下面这句：『${quoted}』。两市成交额以第一条数据行里的数字为准，不得改用、混用单个指数的成交额，不得自行换算万亿口径，除此之外不得引用任何档位名。）`,
    );
  } else if (session.phase === "preOpen") {
    lines.push(
      "（盘前口径补充：今日尚未开盘，上面是上一交易日的收盘数据。若被问到今日盘面，如实说明今日未开盘、目前只有上一交易日收盘口径的数据；不得把该数据说成今日盘中行情。）",
    );
  }
  return lines.join("\n");
}
