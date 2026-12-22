import { NextRequest, NextResponse } from "next/server";
import { spawn } from "child_process";
import path from "path";
import fs from "fs";
import os from "os";
import { resolvePython, pythonSpawnEnv } from "@/lib/python";

/**
 * 手动触发每日日报生产流水线
 * POST /api/update-report
 *
 * 历史说明：本接口原先恒返回 400，并把调度器指向 `python/task.py`
 * —— 该文件在仓库里从不存在，`scripts/start_scheduler.sh` 也因此必然失败。
 * 现已改为真实执行方法论包的三段流水线：取数 → 打分 → 生成骨架。
 *
 * 安全：这是无鉴权接口，且会拉起子进程。默认只适合本地开发；
 * 公网部署前必须加鉴权（见 docs/local-api.md 第十一节）。
 */

const METHOD_DIR = path.join(
  process.cwd(),
  "skills",
  "market-sentiment-methodology",
  "scripts"
);
const FETCH_SCRIPT = path.join(METHOD_DIR, "fetch_snapshot.py");
const SCORE_SCRIPT = path.join(METHOD_DIR, "score.py");
const BUILD_SCRIPT = path.join(METHOD_DIR, "build_report.py");

/** 校验日期：只接受 YYYYMMDD / YYYY-MM-DD，避免把任意字符串拼进子进程参数 */
function normalizeDate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (/^\d{8}$/.test(trimmed)) return trimmed;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed.replace(/-/g, "");
  return null;
}

interface StepResult {
  step: string;
  code: number | null;
  stdout: string;
  stderr: string;
}

interface RunResult {
  steps: StepResult[];
  timedOut: boolean;
  failedStep: string | null;
}

/** 跑单个 Python 脚本，带超时保护（B 类子进程原先无 timeout，会永久挂起请求） */
function runPython(
  python: string,
  script: string,
  args: string[],
  step: string,
  deadline: number
): Promise<StepResult & { timedOut: boolean }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const child = spawn(python, [script, ...args], {
      cwd: process.cwd(),
      env: pythonSpawnEnv(),
      // python 是真 exe，开 shell 会被 cmd.exe 拆掉参数里的空格与引号
      shell: false,
    });

    const remaining = Math.max(deadline - Date.now(), 1000);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, remaining);

    child.stdout?.on("data", (d: Buffer) => {
      stdout += d.toString();
      if (stdout.length > 200_000) stdout = stdout.slice(-200_000);
    });
    child.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-200_000);
    });

    child.on("error", (err: Error) => {
      clearTimeout(timer);
      resolve({ step, code: null, stdout, stderr: `${stderr}\n${err.message}`, timedOut });
    });

    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      resolve({ step, code, stdout, stderr, timedOut });
    });
  });
}

async function runPipeline(date: string, timeoutMs: number): Promise<RunResult> {
  const python = resolvePython();
  const deadline = Date.now() + timeoutMs;
  const steps: StepResult[] = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "daily-report-"));
  const snapPath = path.join(tmpDir, "snapshot.json");
  const scorePath = path.join(tmpDir, "score.json");

  try {
    // 1. 取数
    const fetchRes = await runPython(
      python,
      FETCH_SCRIPT,
      ["--date", date, "--out", snapPath],
      "fetch_snapshot",
      deadline
    );
    steps.push(fetchRes);
    if (fetchRes.timedOut || fetchRes.code !== 0) {
      return { steps, timedOut: fetchRes.timedOut, failedStep: "fetch_snapshot" };
    }

    // 2. 打分
    const scoreRes = await runPython(
      python,
      SCORE_SCRIPT,
      [snapPath, "--out", scorePath],
      "score",
      deadline
    );
    steps.push(scoreRes);
    if (scoreRes.timedOut || scoreRes.code !== 0) {
      return { steps, timedOut: scoreRes.timedOut, failedStep: "score" };
    }

    // 3. 生成骨架（默认写入 data/reports/<YYYY-MM-DD>.json）
    const buildRes = await runPython(
      python,
      BUILD_SCRIPT,
      ["build", snapPath, "--score", scorePath],
      "build_report",
      deadline
    );
    steps.push(buildRes);
    if (buildRes.timedOut || buildRes.code !== 0) {
      return { steps, timedOut: buildRes.timedOut, failedStep: "build_report" };
    }

    return { steps, timedOut: false, failedStep: null };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // 临时目录清理失败不影响结果
    }
  }
}

export async function POST(request: NextRequest) {
  for (const [label, file] of [
    ["fetch_snapshot.py", FETCH_SCRIPT],
    ["score.py", SCORE_SCRIPT],
    ["build_report.py", BUILD_SCRIPT],
  ] as const) {
    if (!fs.existsSync(file)) {
      return NextResponse.json(
        {
          success: false,
          error: "pipeline-missing",
          message: `找不到方法论脚本 ${label}：${file}`,
          hint: "请确认仓库完整 clone，且 skills/market-sentiment-methodology/ 存在",
        },
        { status: 500 }
      );
    }
  }

  let body: { date?: unknown; timeoutMs?: unknown } = {};
  try {
    body = (await request.json()) as { date?: unknown; timeoutMs?: unknown };
  } catch {
    // 允许空 body：默认跑当天
  }

  const hasDate = body.date !== undefined && body.date !== null && body.date !== "";
  const dateArg = hasDate ? normalizeDate(body.date) : null;
  if (hasDate && dateArg === null) {
    return NextResponse.json(
      {
        success: false,
        error: "bad-date",
        message: "date 需为 YYYYMMDD 或 YYYY-MM-DD",
        received: String(body.date),
      },
      { status: 400 }
    );
  }

  // 默认 5 分钟：取数涉及多次 akshare 调用，15 秒不够
  const rawTimeout = typeof body.timeoutMs === "number" ? body.timeoutMs : 300_000;
  const timeoutMs = Math.min(Math.max(rawTimeout, 10_000), 600_000);

  const date = dateArg ?? new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const result = await runPipeline(date, timeoutMs);

  if (result.timedOut) {
    return NextResponse.json(
      {
        success: false,
        error: "timeout",
        failedStep: result.failedStep,
        message: `流水线在 ${result.failedStep} 超过 ${Math.round(timeoutMs / 1000)} 秒未完成，已终止`,
        steps: result.steps,
        hint: "常见原因：东方财富限流（等 5 分钟以上再试，不要连续重试）、网络不通",
      },
      { status: 504 }
    );
  }

  if (result.failedStep) {
    const failed = result.steps.find((s) => s.step === result.failedStep);
    return NextResponse.json(
      {
        success: false,
        error: "pipeline-failed",
        failedStep: result.failedStep,
        exitCode: failed?.code ?? null,
        message: `日报流水线在 ${result.failedStep} 失败`,
        steps: result.steps,
        hint:
          failed?.code === 3
            ? "未安装 akshare：运行 scripts/setup，或 python -m pip install -r requirements.txt"
            : "查看 steps[].stderr 定位原因；也可在终端跑 bash scripts/daily_report.sh 看完整输出",
      },
      { status: 500 }
    );
  }

  return NextResponse.json({
    success: true,
    message: "日报骨架已生成，判断字段（__TODO__）仍需人工填写",
    date,
    output: `data/reports/${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}.json`,
    steps: result.steps,
    next: {
      check: "bash scripts/daily_report.sh --check",
      note: "未填完时页面显示 EmptyState，不会白屏",
    },
  });
}

export async function GET() {
  return NextResponse.json({
    message: "日报生产流水线：取数 → 打分 → 生成骨架 → 验收",
    usage: {
      trigger:
        "POST /api/update-report  body: { date?: 'YYYYMMDD' | 'YYYY-MM-DD', timeoutMs?: number }",
      cli: "bash scripts/daily_report.sh [YYYYMMDD] [--merge manual.json] [--check]",
      cron: "bash scripts/setup_cron.sh   # 交易日 17:15 自动跑",
      foreground: "bash scripts/start_scheduler.sh [--once] [--time HH:MM]",
    },
    pipeline: [
      "skills/market-sentiment-methodology/scripts/fetch_snapshot.py",
      "skills/market-sentiment-methodology/scripts/score.py",
      "skills/market-sentiment-methodology/scripts/build_report.py",
    ],
    output: "data/reports/<YYYY-MM-DD>.json",
    security: "本接口无鉴权且会拉起子进程，公网部署前必须加鉴权",
  });
}
