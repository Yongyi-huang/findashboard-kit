import fs from "fs";
import path from "path";

/**
 * 解析项目该用哪个 Python 解释器。
 *
 * 背景：4 个调 Python 子进程的接口（stock-quote / index-detail /
 * sector-cons / cls-search）原先硬编码 `python3`。在 Windows 上
 * `python3` 往往指向另一个没装 akshare 的解释器（甚至不存在），
 * 而 `scripts/setup` 把 akshare 装进了 `.venv`，于是接口必然 500。
 *
 * 顺序：.venv（setup 建的）→ 平台默认命令。
 * 不缓存结果：setup 可能在服务运行期间才建出 .venv。
 */
export function resolvePython(): string {
  const candidates = [
    path.join(process.cwd(), ".venv", "bin", "python"),
    path.join(process.cwd(), ".venv", "Scripts", "python.exe"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return process.platform === "win32" ? "python" : "python3";
}

/**
 * 给 `execSync` 这类走 shell 的调用用：路径可能含空格，必须加引号。
 * `spawn` 直接传参数数组，不要用这个。
 */
export function resolvePythonForShell(): string {
  return `"${resolvePython()}"`;
}
