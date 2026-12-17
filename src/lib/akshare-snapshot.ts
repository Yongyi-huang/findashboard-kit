import { spawn } from "child_process";
import path from "path";
import { resolvePython } from "./python";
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
    const py = spawn(resolvePython(), [scriptPath], { timeout: 90_000 });

    py.stdout.on("data", (d) => (stdout += d.toString()));
    py.on("close", (code) => {
      if (code !== 0) {
        resolve(null);
        return;
      }
      try {
        const m = stdout.match(/\{[\s\S]*\}/);
        if (!m) {
          resolve(null);
          return;
        }
        const data = JSON.parse(m[0]) as {
          ok?: boolean;
          date?: string;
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
          indexes,
          marketTurnoverYi:
            typeof data.marketTurnoverYi === "number" &&
            Number.isFinite(data.marketTurnoverYi)
              ? data.marketTurnoverYi
              : null,
          source: "akshare",
        });
      } catch {
        resolve(null);
      }
    });
    py.on("error", () => resolve(null));
  });
}
