import { NextRequest } from "next/server";
import { LLMClient, Config, Message } from "@/lib/llm";
import { loadPersonaFile } from "@/lib/teacher-skills";

export const runtime = "nodejs";

/** 两位辩手的立场提示词在各自人设目录的 prompts/ 下 */
const DEBATERS = [
  {
    personaId: "ma",
    event: "ma",
    file: "prompts/debate-bull.md",
    ask: "请以「马老师」的身份，从多头角度给出你的分析和论证。",
    fallback:
      "你是「马老师」，A股短线交易大师，立场偏多，从情绪面、资金面、板块面、技术面论证，300-400字，纯文本段落式叙述。",
  },
  {
    personaId: "qianduo",
    event: "qian",
    file: "prompts/debate-bear.md",
    ask: "请以「钱多多」的身份，从空头/谨慎角度给出你的分析和论证。",
    fallback:
      "你是「钱多多」，稳健型趋势投资者，立场偏谨慎，从情绪面、资金面、板块面、技术面揭示风险，300-400字，纯文本段落式叙述。",
  },
] as const;

function buildMarketContext(marketData: string): string {
  if (!marketData) return "";
  return `\n【今日市场数据背景】\n${marketData}\n`;
}

export async function POST(req: NextRequest) {
  try {
    // 每次请求重新实例化：页面「设置」里改了连接后立即生效，不会沿用启动时的旧配置
    const config = new Config();
    const client = new LLMClient(config);
    const { question, marketData } = await req.json();

    if (!question || typeof question !== "string") {
      return new Response(JSON.stringify({ error: "问题不能为空" }), { status: 400 });
    }

    const ctx = buildMarketContext(typeof marketData === "string" ? marketData : "");

    // 立场提示词从 skills/ 读；文件缺失时用内置简版，不阻断辩论
    const messageSets = await Promise.all(
      DEBATERS.map(async (d): Promise<Message[]> => {
        const stance = (await loadPersonaFile(d.personaId, d.file)) ?? d.fallback;
        return [
          { role: "system", content: stance + ctx },
          { role: "user", content: `用户提问：${question}\n\n${d.ask}` },
        ];
      }),
    );

    const [maMessages, qianMessages] = messageSets;

    const encoder = new TextEncoder();
    let maDone = false;
    let qianDone = false;
    let maContent = "";
    let qianContent = "";

    const stream = new ReadableStream({
      async start(controller) {
        // 同时启动两个流
        const maStream = client.stream(maMessages, {
          temperature: 0.8,
        });
        const qianStream = client.stream(qianMessages, {
          temperature: 0.7,
        });

        const maIter = maStream[Symbol.asyncIterator]();
        const qianIter = qianStream[Symbol.asyncIterator]();

        // 交替读取两个流，实现双师同时"发言"
        while (!maDone || !qianDone) {
          let progressed = false;

          if (!maDone) {
            const result = await maIter.next();
            if (result.done) {
              maDone = true;
              controller.enqueue(encoder.encode(`event: ma_done\ndata: {"done": true}\n\n`));
            } else if (result.value?.content) {
              const text = result.value.content.toString();
              maContent += text;
              controller.enqueue(
                encoder.encode(
                  `event: ma\ndata: ${JSON.stringify({ content: text, full: maContent })}\n\n`,
                ),
              );
              progressed = true;
            }
          }

          if (!qianDone) {
            const result = await qianIter.next();
            if (result.done) {
              qianDone = true;
              controller.enqueue(encoder.encode(`event: qian_done\ndata: {"done": true}\n\n`));
            } else if (result.value?.content) {
              const text = result.value.content.toString();
              qianContent += text;
              controller.enqueue(
                encoder.encode(
                  `event: qian\ndata: ${JSON.stringify({ content: text, full: qianContent })}\n\n`,
                ),
              );
              progressed = true;
            }
          }

          if (!progressed && !maDone && !qianDone) {
            // 都没产出就等一下
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        }

        controller.enqueue(
          encoder.encode(
            `event: done\ndata: {"ma": ${JSON.stringify(maContent)}, "qian": ${JSON.stringify(qianContent)}}\n\n`,
          ),
        );
        controller.close();
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (error) {
    console.error("debate error:", error);
    return new Response(JSON.stringify({ error: "辩论服务暂时不可用，请稍后再试" }), {
      status: 500,
    });
  }
}
