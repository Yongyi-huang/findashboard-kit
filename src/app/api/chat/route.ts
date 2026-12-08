import { NextRequest } from "next/server";
import { LLMClient, Config, HeaderUtils } from "@/lib/llm";
import { loadPersonaSystemPrompt } from "@/lib/teacher-skills";
import { resolvePersonaId, findPersona } from "@/config/personas.config";
import { parseMarketDataFromText } from "@/lib/parseMarketData";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 通用对话接口。
 * teacher 取 personas.config.ts 里的 id：'ma' / 'qianduo'（兼容旧别名 'qian'）/ 'combined'。
 * 人设提示词全部从 skills/ 读取，本路由不硬编码任何人设内容。
 */
export async function POST(request: NextRequest) {
  const body = (await request.json()) as {
    messages?: Array<{ role?: string; content?: unknown }>;
    teacher?: string;
    promptSet?: string;
  };
  const userMessages = Array.isArray(body.messages) ? body.messages : [];
  const teacherRaw = typeof body.teacher === "string" ? body.teacher : "combined";
  const personaId = resolvePersonaId(teacherRaw);
  const customHeaders = HeaderUtils.extractForwardHeaders(request.headers);

  if (!findPersona(personaId)) {
    return new Response(JSON.stringify({ error: `未注册的人设：${teacherRaw}` }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  // 解析用户最后一条消息中的市场数据
  const lastUserMessage = userMessages[userMessages.length - 1];
  const parsedMarketData =
    lastUserMessage?.role === "user" && typeof lastUserMessage.content === "string"
      ? parseMarketDataFromText(lastUserMessage.content)
      : {};

  const config = new Config();
  const client = new LLMClient(config, customHeaders);

  const fullSystemPrompt = await loadPersonaSystemPrompt(
    personaId,
    typeof body.promptSet === "string" ? body.promptSet : undefined,
  );

  const messages = [
    { role: "system" as const, content: fullSystemPrompt },
    ...userMessages
      .filter(
        (m): m is { role: "user" | "assistant"; content: string } =>
          (m.role === "user" || m.role === "assistant") && typeof m.content === "string",
      )
      .map((m) => ({ role: m.role, content: m.content })),
  ];

  const stream = client.stream(messages, {
    temperature: 0.8,
  });

  const encoder = new TextEncoder();
  const readable = new ReadableStream({
    async start(controller) {
      try {
        // 首先发送解析后的市场数据
        if (Object.keys(parsedMarketData).length > 0) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                type: "marketData",
                data: parsedMarketData,
              })}\n\n`,
            ),
          );
        }

        for await (const chunk of stream) {
          if (chunk.content) {
            const text = chunk.content.toString();
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: "content", content: text })}\n\n`),
            );
          }
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : "Unknown error";
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ type: "error", error: errMsg })}\n\n`),
        );
        controller.close();
      }
    },
  });

  return new Response(readable, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
