import { NextResponse } from "next/server";
import { exec } from "child_process";
import path from "path";
import { promisify } from "util";
import fs from "fs";
import { resolvePythonForShell } from "@/lib/python";

const execAsync = promisify(exec);

export const dynamic = "force-dynamic";
export const revalidate = 0;

const SCRIPT_PATH = path.resolve(process.cwd(), "scripts/fetch_index_detail.py");

// 指数名称映射
const INDEX_NAMES = [
  "上证指数", "深证成指", "创业板指", "沪深300", "科创50", "中证500", "北证50",
];

/** 成功结果缓存 5 分钟 */
const CACHE_TTL = 5 * 60 * 1000;
/**
 * 失败结果缓存 30 秒。
 * 上游三个数据源同时抽风时，若失败不入缓存，前端每点一次都会新起一个 Python 进程，
 * 每个最长挂 30 秒 —— 连点几下就能把 CPU 打满。短 TTL 既挡住抖动，又不至于把偶发故障锁死。
 */
const FAILURE_TTL = 30 * 1000;

/** 指数详情响应体；data 来自静态文件或上游接口，字段随来源变动 */
interface IndexDetailResult {
  success: boolean;
  error?: string;
  sourceNote?: string;
  data?: unknown;
  history?: unknown[];
  source?: string;
  index?: string;
  date?: string;
  details?: unknown[];
}

interface CacheItem {
  data: IndexDetailResult;
  /** 到期时间戳：成功与失败用不同 TTL 计算 */
  expiresAt: number;
}

const cache = new Map<string, CacheItem>();
/** 同一 key 的并发请求只穿透一次上游，其余等同一个 Promise */
const inFlight = new Map<string, Promise<IndexDetailResult>>();

function normalizeDate(dateStr: string): string {
  if (!dateStr) return "";
  // 支持 YYYY-MM-DD 和 YYYYMMDD 两种格式
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  if (/^\d{8}$/.test(dateStr)) {
    return `${dateStr.slice(0, 4)}-${dateStr.slice(4, 6)}-${dateStr.slice(6, 8)}`;
  }
  return dateStr;
}

function matchIndexName(index: string): string {
  for (const name of INDEX_NAMES) {
    if (index === name || name.includes(index) || index.includes(name.replace("指", ""))) {
      return name;
    }
  }
  return index;
}

async function getFromStaticFile(indexName: string, dateStr: string): Promise<IndexDetailResult | null> {
  try {
    const staticPath = path.resolve(
      process.cwd(),
      "public/index-details",
      dateStr,
      `${indexName}.json`
    );
    if (fs.existsSync(staticPath)) {
      const content = fs.readFileSync(staticPath, "utf-8");
      const data = JSON.parse(content) as IndexDetailResult;
      if (data.success) {
        return data;
      }
    }
  } catch {
    // 静态文件读取失败，继续 fallback
  }
  return null;
}

/**
 * 真正的取数流程：静态文件 → Python 多源脚本。
 * 不做缓存决策，缓存与并发合并由调用方统一处理。
 */
async function resolveIndexDetail(
  matchedName: string,
  expectedChange: number,
  dateStr: string,
  force: boolean
): Promise<IndexDetailResult> {
  // 1. 优先读静态文件（force 模式下跳过，直接拉最新）
  if (dateStr && !force) {
    const staticData = await getFromStaticFile(matchedName, dateStr);
    if (staticData?.success) {
      console.info(`[index-detail] 静态文件命中: ${matchedName} @ ${dateStr}`);
      return {
        success: true,
        data: staticData.data,
        history: staticData.history || [],
        source: staticData.source || "precomputed",
        sourceNote: "东方财富-AKShare",
      };
    }
  }

  // 2. Fallback：实时调用 Python 多源脚本
  try {
    console.info(`[index-detail] 调取指数: '${matchedName}', 预期涨幅: ${expectedChange}%`);
    console.info(`[index-detail] 调用多源行情脚本...`);

    const scriptArg = `"${matchedName}" "${expectedChange}" "${dateStr}" --no-verify`;
    const cmd = `${resolvePythonForShell()} "${SCRIPT_PATH}" ${scriptArg}`;

    const { stdout, stderr } = await execAsync(cmd, {
      timeout: 30000,
      maxBuffer: 10 * 1024 * 1024,
    });

    const output = stdout.trim();
    if (!output) {
      console.error(`[index-detail] 脚本无输出, stderr: ${stderr}`);
      return { success: false, error: "暂无历史行情数据", sourceNote: "东方财富-AKShare" };
    }

    const result = JSON.parse(output) as IndexDetailResult;

    if (result.success && result.data) {
      console.info(`[index-detail] 成功，数据源: ${result.source ?? "未知"}`);
      return {
        success: true,
        data: result.data,
        history: result.data && typeof result.data === "object" && "history" in result.data
          ? ((result.data as { history?: unknown[] }).history ?? [])
          : [],
        source: result.source,
        sourceNote: "东方财富-AKShare",
      };
    }

    console.error(`[index-detail] 全部 3 个数据源失败。最后错误: ${result.error || "未知"}`);
    return {
      success: false,
      error: "暂无历史行情数据",
      sourceNote: "东方财富-AKShare",
      details: result.details ?? [],
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[index-detail] 脚本异常: ${message}`);
    return { success: false, error: "暂无历史行情数据", sourceNote: "东方财富-AKShare" };
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const index = searchParams.get("index") || "";
  const changeStr = searchParams.get("indexChange") || searchParams.get("change") || "0";
  const dateStr = normalizeDate(searchParams.get("date") || "");
  const force = searchParams.get("force") === "1";

  if (!index) {
    return NextResponse.json(
      { success: false, error: "指数名称不能为空" },
      { status: 400 }
    );
  }

  const matchedName = matchIndexName(index);
  const expectedChange = parseFloat(changeStr) || 0;
  const cacheKey = `${matchedName}_${dateStr}`;

  // 1. 查内存缓存（成功 5 分钟 / 失败 30 秒）
  if (!force) {
    const cached = cache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return NextResponse.json(cached.data, { status: cached.data.success ? 200 : 500 });
    }
  }

  // 2. 并发合并：同一 key 已有请求在跑就复用，不重复起 Python 进程
  let task = inFlight.get(cacheKey);
  if (!task) {
    task = (async () => {
      try {
        return await resolveIndexDetail(matchedName, expectedChange, dateStr, force);
      } finally {
        inFlight.delete(cacheKey);
      }
    })();
    inFlight.set(cacheKey, task);
  }

  const result = await task;

  // 3. 写入缓存，失败也写，只是 TTL 更短
  cache.set(cacheKey, {
    data: result,
    expiresAt: Date.now() + (result.success ? CACHE_TTL : FAILURE_TTL),
  });

  return NextResponse.json(result, { status: result.success ? 200 : 500 });
}
