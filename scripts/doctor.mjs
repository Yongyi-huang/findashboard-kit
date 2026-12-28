#!/usr/bin/env node
/**
 * scripts/doctor.mjs —— 环境体检
 *
 * 用法：
 *   node scripts/doctor.mjs            # 人读输出
 *   node scripts/doctor.mjs --json     # 机器读（给智能体）
 *   node scripts/doctor.mjs --net      # 额外检查外部数据源连通性（会发真实请求）
 *
 * 退出码：
 *   0  全部 ok / skip
 *   2  有 warn，无 fail（可用，但有事项要处理）
 *   3  有 fail（核心项坏了，不要继续往下走）
 *
 * 设计原则：只报告不修复。修复动作交给 setup 或人。
 */

import { existsSync, accessSync, constants, readFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { fileURLToPath } from "node:url";

// Windows 中文路径下 new URL(...).pathname 是 percent-encoded 的，
// 必须用 fileURLToPath 解码，否则 ROOT 会指向不存在的 %E6%8A%95... 目录。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const JSON_OUT = args.has("--json");
const CHECK_NET = args.has("--net");

const results = [];

/**
 * @param {string} id
 * @param {"ok"|"warn"|"fail"|"skip"} status
 * @param {string} label
 * @param {string} detail
 * @param {string} [fix]
 */
function report(id, status, label, detail, fix) {
  results.push({ id, status, label, detail, fix: fix ?? null });
  if (JSON_OUT) return;
  const icon = { ok: "✓", warn: "!", fail: "✗", skip: "-" }[status];
  const pad = status === "ok" ? "  " : "  ";
  console.log(`${pad}${icon} ${label}：${detail}`);
  if (fix && status !== "ok" && status !== "skip") console.log(`      修复：${fix}`);
}

/**
 * 哪些命令在 Windows 上是 .cmd 批处理（必须开 shell 才能解析到）。
 * 其余命令（python、node）是真 exe，开 shell 反而会让 cmd.exe 吃掉参数里的空格和引号。
 */
const NEEDS_SHELL = new Set(["pnpm", "npm", "npx", "yarn"]);
// 注意：不要用 use* 开头命名，eslint 的 react-hooks/rules-of-hooks 会把它当成 Hook 误报
const needsShell = (cmd) => process.platform === "win32" && NEEDS_SHELL.has(cmd.toLowerCase());

/**
 * 跑命令拿 stdout，失败返回 null。
 *
 * Windows 上 pnpm / npx / npm 都是 .cmd 批处理，execFileSync 不走 shell 时
 * 只按 PATHEXT 解析不到（报 ENOENT）。但 python / node 是真 exe，
 * 开 shell 会被 cmd.exe 拆掉 `-c "import sys; ..."` 里的空格，必须关掉。
 * 命令名与参数都是我们自己的固定字面量，没有注入面。
 */
function tryRun(cmd, cmdArgs, opts = {}) {
  try {
    return execFileSync(cmd, cmdArgs, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: opts.timeout ?? 20000,
      cwd: opts.cwd ?? ROOT,
      shell: needsShell(cmd),
      env: { ...process.env, ...(opts.env ?? {}) },
    }).trim();
  } catch {
    return null;
  }
}

/** 同 tryRun，但走 spawnSync（要拿退出码与输出时用） */
function runSync(cmd, cmdArgs, opts = {}) {
  return spawnSync(cmd, cmdArgs, {
    encoding: "utf8",
    cwd: opts.cwd ?? ROOT,
    timeout: opts.timeout ?? 180000,
    shell: needsShell(cmd),
    env: { ...process.env, ...(opts.env ?? {}) },
  });
}

/** 版本号比较：a >= b */
function gte(a, b) {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) > (pb[i] ?? 0)) return true;
    if ((pa[i] ?? 0) < (pb[i] ?? 0)) return false;
  }
  return true;
}

// ---------------------------------------------------------------- 1. Node
{
  const v = process.versions.node;
  if (gte(v, "20.0.0")) {
    report("node", "ok", "Node.js", `v${v}`);
  } else {
    report("node", "fail", "Node.js", `v${v}，需要 ≥ 20`, "到 https://nodejs.org 装 20 LTS 或更高版本");
  }
  // Vibe-Research 的教训：部分 Linux 发行版的 Node 关掉了 TypeScript 支持
  const ts = process.features?.typescript;
  if (ts === false) {
    report(
      "node-ts",
      "warn",
      "Node TypeScript 支持",
      "当前 Node 构建关闭了 TypeScript 支持",
      "换成 nodejs.org 官方安装包或 nvm/fnm/Volta 装的版本",
    );
  } else {
    report("node-ts", "ok", "Node TypeScript 支持", ts ? `已启用（${ts}）` : "未检测到该特性，跳过");
  }
}

// ---------------------------------------------------------------- 2. pnpm
{
  const v = tryRun("pnpm", ["--version"]);
  if (!v) {
    report("pnpm", "fail", "pnpm", "未安装", "npm install -g pnpm（不要用 npm 装本项目依赖，preinstall 钩子会拒绝）");
  } else if (gte(v, "9.0.0")) {
    report("pnpm", "ok", "pnpm", `v${v}`);
  } else {
    report("pnpm", "fail", "pnpm", `v${v}，需要 ≥ 9`, "npm install -g pnpm@latest");
  }
}

// ---------------------------------------------------------------- 3. Python
let pythonBin = null;
{
  const probe = "import sys; print(sys.version_info[0]*100+sys.version_info[1])";
  /** 跑一次探测，拿到版本号整数（313 = 3.13）；失败返回 null */
  const probePython = (cand, extraArgs = []) => {
    const out = tryRun(cand, [...extraArgs, "-c", probe]);
    return out && /^\d+$/.test(out) ? Number(out) : null;
  };

  const candidates = ["python3", "python"];
  for (const c of candidates) {
    // Windows 坑：PATH 里的 python/python3 常解析到
    // AppData\Local\Microsoft\WindowsApps\python.exe —— 微软商店的占位转发器，
    // Get-Command / which 都能看到它，但执行任何命令都返回 9009。必须跳过。
    const resolved = tryRun(process.platform === "win32" ? "where" : "which", [c]);
    if (resolved && /WindowsApps/i.test(resolved)) {
      continue;
    }
    const code = probePython(c);
    if (code === null) continue;
    const major = Math.floor(code / 100);
    const minor = code % 100;
    const ver = `${major}.${minor}`;
    if (major > 3 || (major === 3 && minor >= 10)) {
      pythonBin = c;
      report("python", "ok", "Python", `${c} ${ver}`);
    } else {
      report("python", "fail", "Python", `${c} ${ver}，需要 ≥ 3.10`, "装 Python 3.10 或更高版本");
    }
    break;
  }

  // 兜底：WorkBuddy 自带的 Python（WindowsApps 占位符挡路时的常见场景）
  if (!pythonBin && process.platform === "win32") {
    const wbRoot = path.join(os.homedir(), ".workbuddy", "binaries", "python", "versions");
    if (existsSync(wbRoot)) {
      const versions = execFileSync("cmd", ["/c", "dir", "/b", wbRoot], { encoding: "utf8", shell: false })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => /^\d+\.\d+\.\d+$/.test(s))
        .sort()
        .reverse();
      for (const v of versions) {
        const full = path.join(wbRoot, v, "python.exe");
        if (!existsSync(full)) continue;
        const code = probePython(full);
        if (code !== null && code >= 310) {
          pythonBin = full;
          report("python", "ok", "Python", `${full}（WorkBuddy 自带）`);
          break;
        }
      }
    }
  }

  if (!pythonBin) {
    report(
      "python",
      "fail",
      "Python",
      "未找到可用的 Python 3.10+（Windows 上 WindowsApps 占位转发器不算）",
      "到 https://python.org 装 Python 3.10+，装完重开终端",
    );
  }
}

// ---------------------------------------------------------------- 4. venv 里的 Python（setup 建的）
let venvPython = null;
{
  const candidates = [
    path.join(ROOT, ".venv", "bin", "python"),
    path.join(ROOT, ".venv", "Scripts", "python.exe"),
  ];
  venvPython = candidates.find((p) => existsSync(p)) ?? null;
  if (venvPython) {
    report("venv", "ok", "Python 虚拟环境", path.relative(ROOT, venvPython));
  } else {
    report("venv", "warn", "Python 虚拟环境", ".venv 不存在", "运行 scripts/setup 建虚拟环境");
  }
}

// ---------------------------------------------------------------- 5. akshare（可选但推荐）
{
  const py = venvPython ?? pythonBin;
  if (!py) {
    report("akshare", "skip", "akshare", "没有可用的 Python，跳过");
  } else {
    const out = tryRun(py, ["-c", "import akshare; print(akshare.__version__)"]);
    if (out) {
      report("akshare", "ok", "akshare", `v${out}`);
    } else {
      report(
        "akshare",
        "warn",
        "akshare",
        "未安装 —— 4 个调 Python 的接口（stock-quote / index-detail / sector-cons / cls-search）会返回 success:false",
        "运行 scripts/setup，或手动：python3 -m pip install akshare pandas requests（必须用 -m pip）",
      );
    }
  }
}

// ---------------------------------------------------------------- 6. node_modules
{
  const nm = path.join(ROOT, "node_modules");
  if (existsSync(nm)) {
    report("node-modules", "ok", "Node 依赖", "node_modules 存在");
  } else {
    report("node-modules", "fail", "Node 依赖", "node_modules 不存在", "运行 pnpm install");
  }
}

// ---------------------------------------------------------------- 7. 数据目录写权限
{
  const dirs = ["data/reports", "data/events"];
  let bad = [];
  for (const d of dirs) {
    const p = path.join(ROOT, d);
    try {
      if (!existsSync(p)) {
        bad.push(`${d}（不存在）`);
        continue;
      }
      accessSync(p, constants.W_OK);
    } catch {
      bad.push(`${d}（不可写）`);
    }
  }
  if (bad.length === 0) {
    report("data-dirs", "ok", "数据目录", "data/reports 与 data/events 可写");
  } else {
    report("data-dirs", "fail", "数据目录", bad.join("、"), "mkdir -p data/reports data/events，并确认当前用户有写权限");
  }
}

// ---------------------------------------------------------------- 8. public/ 运行时缓存目录
{
  const need = ["cls-data", "limit-up-data", "market-data", "golden-stocks", "industry-ratings"];
  const missing = need.filter((d) => !existsSync(path.join(ROOT, "public", d)));
  if (missing.length === 0) {
    report("public-dirs", "ok", "public/ 缓存目录", "5 个目录齐全");
  } else {
    report(
      "public-dirs",
      "warn",
      "public/ 缓存目录",
      `缺 ${missing.length} 个：${missing.join("、")}`,
      "这 5 个接口会返回 404。跑对应采集脚本生成，或 mkdir -p 后手造最小 JSON（见 docs/local-api.md 第四节）",
    );
  }
}

// ---------------------------------------------------------------- 9. .env.local
{
  const envPath = path.join(ROOT, ".env.local");
  const examplePath = path.join(ROOT, ".env.example");
  if (existsSync(envPath)) {
    const keys = readFileSync(envPath, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#") && l.includes("="))
      .map((l) => l.split("=")[0].trim());
    const hasLlm = ["LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL"].every((k) => keys.includes(k));
    if (hasLlm) {
      report("env", "ok", ".env.local", `已配置 ${keys.length} 项，含完整 LLM 配置`);
    } else {
      report(
        "env",
        "warn",
        ".env.local",
        `有 ${keys.length} 项但 LLM 三件套不全（缺 ${["LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL"].filter((k) => !keys.includes(k)).join("、")}）`,
        "补齐后 AI 对话与三重审查才可用；看板其余功能不受影响",
      );
    }
  } else {
    report(
      "env",
      "warn",
      ".env.local",
      existsSync(examplePath) ? "不存在 —— AI 对话与三重审查不可用" : "不存在（也没找到 .env.example）",
      "cp .env.example .env.local 后填 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL",
    );
  }
}

// ---------------------------------------------------------------- 10. 日报流水线三段脚本
{
  const methodScripts = [
    "fetch_snapshot.py",
    "score.py",
    "build_report.py",
  ].map((n) => path.join(ROOT, "skills", "market-sentiment-methodology", "scripts", n));
  const missing = methodScripts.filter((p) => !existsSync(p));
  if (missing.length === 0) {
    report("pipeline-scripts", "ok", "方法论流水线脚本", "取数 / 打分 / 生成 三段齐备");
  } else {
    report(
      "pipeline-scripts",
      "fail",
      "方法论流水线脚本",
      `缺失 ${missing.length} 个：${missing.map((p) => path.basename(p)).join(", ")}`,
      "仓库不完整，重新 clone：git clone https://github.com/Yongyi-huang/findashboard-kit",
    );
  }

  const pipeline = path.join(ROOT, "scripts", "daily_report.sh");
  if (existsSync(pipeline)) {
    report("daily-report-sh", "ok", "scripts/daily_report.sh", "存在");
  } else {
    report(
      "daily-report-sh",
      "fail",
      "scripts/daily_report.sh",
      "不存在 —— 无法生产日报，POST /api/update-report 会返回 500",
      "仓库不完整，重新 clone",
    );
  }
}

// ---------------------------------------------------------------- 11. 端口
{
  const port = Number(process.env.PORT ?? 3000);

  // 端口占用探测分两步（Windows 上尤其必要）：
  // 1) 主动连接：有服务在监听就能连上，最直接；
  // 2) 绑定试探：分别绑 0.0.0.0 与 ::，EADDRINUSE 即被占。
  // 旧实现只绑 127.0.0.1 —— Windows 允许它与已有的 0.0.0.0 监听并存，
  // 会把「next dev 已在 3000 运行」误报成「端口空闲」。
  const connectProbe = (host) =>
    new Promise((resolve) => {
      const s = net.connect({ port, host });
      s.once("connect", () => {
        s.destroy();
        resolve(true);
      });
      s.once("error", () => {
        s.destroy();
        resolve(false);
      });
      s.setTimeout(1000, () => {
        s.destroy();
        resolve(false); // 超时不定论，交给下面的 bind 兜底
      });
    });

  const bindProbe = (host) =>
    new Promise((resolve) => {
      const s = net.createServer();
      s.once("error", (e) => resolve(e.code === "EADDRINUSE"));
      s.once("listening", () => {
        s.close(() => resolve(false));
      });
      s.listen(port, host);
    });

  const inUse =
    (await connectProbe("127.0.0.1")) ||
    (await connectProbe("::1")) ||
    (await bindProbe("0.0.0.0")) ||
    (await bindProbe("::"));

  if (!inUse) {
    report("port", "ok", `端口 ${port}`, "空闲");
  } else {
    report(
      "port",
      "warn",
      `端口 ${port}`,
      "已被占用",
      "scripts/start 会自动换端口；或 PORT=3001 pnpm dev",
    );
  }
}

// ---------------------------------------------------------------- 12-14. 三个 Python 自检
if (pythonBin) {
  const py = venvPython ?? pythonBin;
  const pyTests = [
    ["py-pipeline", "打分内核", "skills/market-sentiment-methodology/tests/test_pipeline.py"],
    ["py-build", "日报生成器", "skills/market-sentiment-methodology/tests/test_build_report.py"],
    ["py-backtest", "CSV 导入", "skills/market-sentiment-methodology/tests/test_backtest_import.py"],
  ];
  for (const [id, label, rel] of pyTests) {
    const full = path.join(ROOT, rel);
    if (!existsSync(full)) {
      report(id, "fail", label, `测试文件不存在：${rel}`, "git pull 拉全仓库");
      continue;
    }
    const r = runSync(py, [full], { timeout: 120000 });
    if (r.status === 0) {
      report(id, "ok", label, "通过");
    } else {
      const tail = (r.stdout + r.stderr).trim().split("\n").slice(-3).join(" | ");
      report(id, "fail", label, `退出码 ${r.status}：${tail}`, "先修这个再继续，不要绕过");
    }
  }
} else {
  for (const [id, label] of [
    ["py-pipeline", "打分内核"],
    ["py-build", "日报生成器"],
    ["py-backtest", "CSV 导入"],
  ]) {
    report(id, "skip", label, "没有可用的 Python，跳过");
  }
}

// ---------------------------------------------------------------- 15. 四个 TS 自检
{
  const tsTests = [
    ["ts-crosscheck", "TS/Python 温度一致", "tests/crosscheck.ts"],
    ["ts-personas", "人设注册表", "tests/personas-smoke.ts"],
    ["ts-review", "三重审查加载器", "tests/review-smoke.ts"],
    ["ts-e2e", "AI 对话链路（mock）", "tests/ai-chat-e2e-mock.ts"],
  ];
  const hasTsx = tryRun("npx", ["tsx", "--version"], { timeout: 90000 }) !== null;
  if (!hasTsx) {
    for (const [id, label] of tsTests) report(id, "skip", label, "tsx 不可用（先 pnpm install），跳过");
  } else {
    for (const [id, label, rel] of tsTests) {
      const full = path.join(ROOT, rel);
      if (!existsSync(full)) {
        report(id, "fail", label, `测试文件不存在：${rel}`, "git pull 拉全仓库");
        continue;
      }
      const r = runSync("npx", ["tsx", rel], { timeout: 240000 });
      if (r.status === 0) {
        report(id, "ok", label, "通过");
      } else {
        const tail = (r.stdout + r.stderr).trim().split("\n").slice(-3).join(" | ");
        report(id, "fail", label, `退出码 ${r.status}：${tail}`, "先修这个再继续，不要绕过");
      }
    }
  }
}

// ---------------------------------------------------------------- 16. 外部数据源（--net）
if (CHECK_NET) {
  const targets = [
    ["net-em", "东方财富", "https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=1&fs=m:1+t:2&fields=f12"],
    ["net-sina", "新浪行情", "https://hq.sinajs.cn/list=sh000001"],
    ["net-cls", "财联社", "https://www.cls.cn"],
  ];
  for (const [id, label, url] of targets) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      const res = await fetch(url, { signal: ctrl.signal, headers: { "User-Agent": "Mozilla/5.0" } });
      clearTimeout(t);
      report(id, res.ok ? "ok" : "warn", label, `HTTP ${res.status}`);
    } catch (e) {
      report(id, "warn", label, `不可达：${e instanceof Error ? e.message : String(e)}`, "检查网络或代理；外部站不可用时相关接口返回空态");
    }
  }
} else {
  report("net", "skip", "外部数据源", "加 --net 才检查（会发真实请求）");
}

// ---------------------------------------------------------------- 汇总
const counts = { ok: 0, warn: 0, fail: 0, skip: 0 };
for (const r of results) counts[r.status]++;

const exitCode = counts.fail > 0 ? 3 : counts.warn > 0 ? 2 : 0;

if (JSON_OUT) {
  console.log(
    JSON.stringify(
      {
        ok: exitCode === 0,
        exitCode,
        counts,
        platform: `${os.platform()} ${os.release()}`,
        node: process.versions.node,
        results,
      },
      null,
      2,
    ),
  );
} else {
  console.log("");
  console.log(`体检结果：${counts.ok} ok / ${counts.warn} warn / ${counts.fail} fail / ${counts.skip} skip`);
  if (counts.fail > 0) {
    console.log("\n有核心项失败，不要继续往下走。逐条按上面的「修复」处理后重跑。");
  } else if (counts.warn > 0) {
    console.log("\n核心项正常，可以继续。warn 项不影响日报主链路，按需处理。");
  } else {
    console.log("\n全部正常。");
  }
}

process.exit(exitCode);
