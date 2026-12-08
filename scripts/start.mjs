#!/usr/bin/env node
/**
 * scripts/start.mjs —— 一键启动
 *
 * 做三件 pnpm dev 不做的事：
 *   1. 端口预检：默认端口被占就自动往后找，终端说明换到了哪个
 *   2. 健康检查：页面真的能响应了才提示打开（pnpm dev 的 "Ready" 只代表编译完）
 *   3. 安装状态预检：node_modules 没了直接报错，不让 Next 抛一堆看不懂的错
 *
 * 用法：
 *   node scripts/start.mjs                    # 端口 3000，被占自动换
 *   node scripts/start.mjs --port 3001        # 固定端口，被占直接报错
 *   node scripts/start.mjs --no-open          # 不自动开浏览器
 *   node scripts/start.mjs --skip-doctor      # 跳过启动前体检
 *
 * 环境变量 PORT 等价于 --port。
 */

import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);

function flag(name) {
  return argv.includes(`--${name}`);
}
function opt(name) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

const NO_OPEN = flag("no-open");
const SKIP_DOCTOR = flag("skip-doctor");
const FIXED_PORT = opt("port") ?? process.env.PORT;
const API_HOST = "127.0.0.1";

/** 端口是否空闲 */
function isFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.once("listening", () => s.close(() => resolve(true)));
    s.listen(port, API_HOST);
  });
}

/** 从 start 起往后找第一个空闲端口 */
async function findPort(start, limit = 20) {
  for (let p = start; p < start + limit; p++) {
    if (await isFree(p)) return p;
  }
  return null;
}

// ---------------------------------------------------------------- 预检
if (!existsSync(path.join(ROOT, "node_modules"))) {
  console.error("[start] node_modules 不存在。先运行：scripts/setup（Windows：scripts\\setup.cmd）");
  process.exit(1);
}

// Next.js 的 dev lock：上一个实例没退干净时，留着这个文件会让 next dev 直接失败，
// 报「Unable to acquire lock」——但真正的原因（残留进程）它不会说。
const devLock = path.join(ROOT, ".next", "dev", "lock");
if (existsSync(devLock)) {
  console.error("[start] 检测到 .next/dev/lock —— 上一个 next dev 实例没退干净。");
  console.error("[start] 处理办法（按顺序试）：");
  console.error("[start]   1. 浏览器里还开着别的实例就直接用它，别再起一个");
  console.error("[start]   2. Windows: taskkill /F /IM node.exe（会杀掉所有 node 进程，先存好别的活）");
  console.error("[start]      macOS/Linux: pkill -f 'next dev'");
  console.error("[start]   3. 确认没有残留进程后删锁：rm -f .next/dev/lock");
  console.error("[start] 端口预检只能发现端口占用，发现不了「端口空着但锁还在」。");
  process.exit(1);
}

if (!SKIP_DOCTOR) {
  console.log("[start] 启动前体检（--skip-doctor 可跳过）…");
  const doctor = spawn(process.execPath, [path.join(ROOT, "scripts", "doctor.mjs")], {
    cwd: ROOT,
    stdio: "inherit",
  });
  const code = await new Promise((resolve) => doctor.on("close", resolve));
  if (code === 3) {
    console.error("\n[start] 体检有核心项失败，不启动。按上方提示修复，或加 --skip-doctor 强行启动。");
    process.exit(3);
  }
  // 退出码 2（warn）不阻断：外部站、public/ 缓存、.env.local 缺失都不影响看板主链路
  console.log("");
}

// ---------------------------------------------------------------- 端口
let port;
if (FIXED_PORT) {
  port = Number(FIXED_PORT);
  if (!(await isFree(port))) {
    console.error(`[start] 端口 ${port} 已被占用。你指定了固定端口，不擅自换。`);
    console.error(`[start] 换端口：--port <其他>，或先停掉占用它的程序。`);
    process.exit(1);
  }
  console.log(`[start] 端口 ${port}（固定）`);
} else {
  const found = await findPort(3000);
  if (found === null) {
    console.error("[start] 3000-3019 全部被占用。用 --port 指定其他端口。");
    process.exit(1);
  }
  port = found;
  if (port !== 3000) {
    console.log(`[start] 3000 被占用，换到 ${port}。`);
  } else {
    console.log(`[start] 端口 ${port}`);
  }
}

// ---------------------------------------------------------------- 启动
console.log("[start] 启动 Next.js 开发服务器…");
const child = spawn("pnpm", ["dev", "--port", String(port)], {
  cwd: ROOT,
  stdio: ["inherit", "pipe", "pipe"],
  shell: process.platform === "win32",
  env: { ...process.env, PORT: String(port) },
});

let started = false;
let url = `http://localhost:${port}`;

/** 探活：真的能拿到页面才算启动成功 */
async function waitHealthy(deadlineMs = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < deadlineMs) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      const res = await fetch(url, { signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) return true;
    } catch {
      // 还没起来，继续等
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

function onOutput(buf) {
  const text = buf.toString();
  process.stdout.write(text);
  if (!started && /Ready in|Local:/i.test(text)) {
    started = true;
    waitHealthy().then((ok) => {
      if (ok) {
        console.log(`\n[start] 页面已就绪：${url}`);
        console.log("[start] 按 Ctrl+C 关闭。\n");
        if (!NO_OPEN) {
          const opener =
            process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
          const openArgs = process.platform === "win32" ? ["/c", "start", "", url] : [url];
          spawn(opener, openArgs, { stdio: "ignore", detached: true }).unref();
        }
      } else {
        console.warn(`\n[start] 90 秒内没探到 ${url} 的响应。进程可能还在编译，或启动失败——看上面的日志。`);
      }
    });
  }
}

child.stdout.on("data", onOutput);
child.stderr.on("data", onOutput);

child.on("close", (code) => {
  console.log(`[start] Next.js 退出（代码 ${code}）`);
  process.exit(code ?? 0);
});

// Ctrl+C 时把子进程一起带走
function shutdown() {
  child.kill("SIGTERM");
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", shell: true });
  }
}
process.on("SIGINT", () => {
  shutdown();
  process.exit(0);
});
process.on("SIGTERM", () => {
  shutdown();
  process.exit(0);
});
