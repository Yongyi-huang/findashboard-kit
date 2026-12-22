import { spawn } from "child_process";
import path from "path";
import { resolvePython, pythonSpawnEnv } from "./python";
import type { IndexSnapshot, MarketBreadth } from "./wind";

/**
 * 当日 A 股盘面快照（akshare 免费源，无需任何密钥）。
 *
 * 与 Wind 快照同结构（MarketBreadth），source 标 "akshare"。
 * 数据口径（与 Wind 逐项核对一致）：
 *   - 三大指数：点位 / 涨跌幅 / 成交额（元 -> 亿元，保留 1 位）
 *   - 上证成分涨跌家数：沪市全部 A 股 + B 股（上证综指成分口径）
 *
 * 取不到时返回 null，由调用方决定降级（不编造）。
 */
export async function fetchTodayMarketSnapshotAkshare(): Promise<MarketBreadth | null> {
  const scriptPath = path.join(
    process.cwd(),
    "scripts",
    "fetch_market_snapshot_akshare.py",
  );

  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const py = spawn(resolvePython(), [scriptPath], {
      timeout: 90_000,
      env: pythonSpawnEnv(),
    });

    py.stdout.on("data", (d) => (stdout += d.toString()));
    py.stderr.on("data", (d) => (stderr += d.toString()));
    py.on("close", (code) => {
      if (code !== 0) {
        // 不能静默吞掉：route 的 catch 只兜 throw，这里 resolve(null) 会让降级无迹可查
        console.error(
          `[akshare-snapshot] 快照进程退出码 ${code}，降级备源。stderr 尾部：${stderr.slice(-300)}`,
        );
        resolve(null);
        return;
      }
      try {
        const m = stdout.match(/\{[\s\S]*\}/);
        if (!m) {
          console.error(
            `[akshare-snapshot] 进程退出码 0 但 stdout 无 JSON，降级备源。stdout 尾部：${stdout.slice(-200)}`,
          );
          resolve(null);
          return;
        }
        const data = JSON.parse(m[0]) as {
          ok?: boolean;
          date?: string;
          time?: string;
          marketTurnoverYi?: number | null;
          indexes?: Array<{
            code: string;
            name: string;
            price: string;
            changePct: string;
            turnoverYi?: number | null;
            advance?: number;
            decline?: number;
            flat?: number;
          }>;
        };
        if (!data.ok || !Array.isArray(data.indexes) || data.indexes.length === 0) {
          console.error(
            `[akshare-snapshot] 脚本返回 ok=${data.ok} indexes=${Array.isArray(data.indexes) ? data.indexes.length : "非数组"}，error=${String((data as { error?: string }).error ?? "无")}，detail=${String((data as { detail?: string }).detail ?? "无")}，降级备源`,
          );
          resolve(null);
          return;
        }
        const indexes: IndexSnapshot[] = data.indexes.map((ix) => {
          const out: IndexSnapshot = {
            code: ix.code,
            name: ix.name,
            price: ix.price,
            changePct: ix.changePct,
            turnoverYi:
              typeof ix.turnoverYi === "number" && Number.isFinite(ix.turnoverYi)
                ? ix.turnoverYi
                : null,
          };
          if (typeof ix.advance === "number") {
            out.advance = ix.advance;
            out.decline = ix.decline;
            out.flat = ix.flat;
          }
          return out;
        });
        resolve({
          date: data.date || new Date().toISOString().slice(0, 10),
          time: typeof data.time === "string" ? data.time : null,
          indexes,
          marketTurnoverYi:
            typeof data.marketTurnoverYi === "number" &&
            Number.isFinite(data.marketTurnoverYi)
              ? data.marketTurnoverYi
              : null,
          source: "akshare",
        });
      } catch (e) {
        console.error(`[akshare-snapshot] stdout JSON 解析失败，降级备源：${e}`);
        resolve(null);
      }
    });
    py.on("error", () => resolve(null));
  });
}
