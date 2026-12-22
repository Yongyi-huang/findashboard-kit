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

/**
 * Python 数据脚本的子进程环境。
 *
 * 这些脚本只抓国内行情数据（新浪/腾讯/东财/同花顺），直连即可访问；
 * 继承父进程的 HTTP(S)_PROXY 反而会出两类事故（清单 2.1「稳定、不依赖特定网络位置」）：
 *   1. 开发机常驻服务：启动时继承的代理端口之后失效（如本机代理软件端口轮换），
 *      长跑服务里的所有快照请求都会拿到空响应/连接错误；
 *   2. 用户设备：各类代理客户端（Clash/v2ray 等）对国内金融接口的转发不可靠。
 * 所以统一剥离代理变量，让国内数据源永远直连。
 * 若未来脚本需要访问境外源，再单独为该脚本开代理，不要改这里。
 */
export function pythonSpawnEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "http_proxy",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
  ]) {
    delete env[key];
  }
  env.NO_PROXY = "*";
  env.no_proxy = "*";
  return env;
}
