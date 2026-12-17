import { NextRequest } from "next/server";
import { LLMClient, Config, HeaderUtils, LLMNotConfiguredError } from "@/lib/llm";
import {
  fetchTodayMarketSnapshot,
  formatMarketSnapshotForPrompt,
  todayInShanghai,
  WindError,
  type MarketBreadth,
} from "@/lib/wind";
import { fetchTodayMarketSnapshotAkshare } from "@/lib/akshare-snapshot";
import { loadPersonaSystemPrompt } from "@/lib/teacher-skills";
import { resolvePersonaId, findPersona } from "@/config/personas.config";
import {
  loadReviewSystemPrompt,
  buildReviewMessages,
  parseReviewOutput,
  reviewEnabledByDefault,
} from "@/lib/review-skills";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 当日盘面数据缓存（进程内）：成功 10 分钟 TTL；Wind 不可用时负缓存 2 分钟，
// 避免降级期间每条消息都等待 Wind 超时。
// 注入文本含「该人设的量能档位名」（马老师 / 钱多多各一套阶梯表），所以按人设分开缓存。
const snapshotCacheByTeacher = new Map<string, { date: string; text: string | null; ts: number }>();
const SNAPSHOT_TTL_MS = 10 * 60 * 1000;
const SNAPSHOT_NEG_TTL_MS = 2 * 60 * 1000;

// 模型一律由 env 决定（LLM_MODEL / LLM_REVIEW_MODEL），不在代码里写死任何厂商模型名。
// 之前这里硬编码了 doubao-seed-2-0-lite-260215，但它永远被 env 覆盖 —— 既是死代码，
// 又让人误以为必须用豆包。审查环节可用 LLM_REVIEW_MODEL 单独配更强的模型。

/** 未配置 AI 连接时给出可操作的引导，其余错误仍用通用文案，避免把内部细节暴露给页面。 */
function describeLlmError(err: unknown): string {
  if (err instanceof LLMNotConfiguredError) {
    return "AI 连接未配置：请点击页面右上角齿轮「设置」填写 Base URL、API Key 和模型名后再试";
  }
  return "生成失败，请稍后重试";
}

async function getMarketSnapshotText(teacher: string): Promise<string | null> {
  const today = todayInShanghai();
  const now = Date.now();
  const cacheKey = teacher || "ma";
  const cached = snapshotCacheByTeacher.get(cacheKey);
  if (cached && cached.date === today) {
    const ttl = cached.text ? SNAPSHOT_TTL_MS : SNAPSHOT_NEG_TTL_MS;
    if (now - cached.ts < ttl) return cached.text;
  }

  // 主源：akshare（免费、无需密钥）——清单 2.1(1) 不依赖临时凭据
  let snap: MarketBreadth | null = null;
  try {
    snap = await fetchTodayMarketSnapshotAkshare();
  } catch (err) {
    console.error("[ai-chat] akshare 盘面数据获取失败:", err);
  }

  // 备源：Wind——清单 2.1(3) 可替换，一个失效时切换到另一个
  if (!snap) {
    try {
      snap = await fetchTodayMarketSnapshot();
    } catch (err) {
      console.error(
        "[ai-chat] Wind 盘面数据获取失败:",
        err instanceof WindError ? `${err.code} ${err.message}` : err,
      );
    }
  }

  if (!snap) {
    console.error("[ai-chat] 当日盘面数据两路源均不可用，降级为无数据对话");
    snapshotCacheByTeacher.set(cacheKey, { date: today, text: null, ts: now });
    return null;
  }

  const text = formatMarketSnapshotForPrompt(snap, teacher);
  snapshotCacheByTeacher.set(cacheKey, { date: today, text, ts: now });
  return text;
}

type SseEvent =
  | { type: "status"; stage: "draft" | "review" }
  | { type: "review"; summary: string; applied: boolean }
  | { type: "content"; content: string }
  | { type: "error"; error: string };

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      teacher?: string;
      message?: string;
      messages?: Array<{ role?: string; content?: unknown }>;
      review?: boolean;
      /** 可选：指定用哪一套提示词组合（缺省用注册表里的 defaultPromptSet） */
      promptSet?: string;
    };
    const teacher = typeof body.teacher === "string" ? body.teacher : "ma";
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) {
      return new Response(
        JSON.stringify({ error: "问题内容不能为空" }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    if (!findPersona(resolvePersonaId(teacher))) {
      return new Response(
        JSON.stringify({ error: `未注册的人设：${teacher}` }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    const promptSet = typeof body.promptSet === "string" ? body.promptSet : undefined;
    const useReview = typeof body.review === "boolean" ? body.review : reviewEnabledByDefault();
    const customHeaders = HeaderUtils.extractForwardHeaders(request.headers);

    const config = new Config();
    // 未配置时不必再抓盘面行情（akshare 可能耗时十几秒），立即返回引导，避免用户干等
    if (!config.configured) {
      const errMsg = describeLlmError(new LLMNotConfiguredError());
      return new Response(
        `data: ${JSON.stringify({ type: "error", error: errMsg })}\n\ndata: [DONE]\n\n`,
        {
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
          },
        },
      );
    }
    const client = new LLMClient(config, customHeaders);
    // 审查是判断题，用 LLM_REVIEW_MODEL（缺省回退 LLM_MODEL）
    const reviewClient =
      config.reviewModel && config.reviewModel !== config.model
        ? client.withModel(config.reviewModel)
        : client;

    // 从 skills/ 目录按注册表加载人设（失败回退注册表里的内置兜底人设）
    const systemPrompt = await loadPersonaSystemPrompt(teacher, promptSet);

    // 构建消息：系统人设 + 今日客观盘面(Wind) + 历史对话 + 当前问题
    // 说明：不注入日报观点/分析，仅注入万得(Wind)提供的今日客观行情数字，
    // 用户问非今日问题时可自由作答，盘面数据仅供参考引用。
    const msgArray: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      { role: "system", content: systemPrompt },
    ];

    // 注入今日客观盘面数据（来自 Wind；取不到则跳过，不影响对话）
    const marketText = await getMarketSnapshotText(teacher);
    if (marketText) {
      msgArray.push({
        role: "system",
        content: `${marketText}

以上为今日 A 股客观盘面数据（数据来源见上方标注）。当用户问及今日/当日行情、情绪、量能、指数时，你应优先基于这些客观数字作答，并注明数据来源；回答里凡引用到具体数字必须与上面一致，不得编造。用户若问的是通用方法、历史经验或与今日盘面无关的问题，则按你的人设正常作答，不必强行引用这些数据。`,
      });
    }

    // 历史对话（只接收字符串内容，防止异常类型进入 LLM 调用）
    if (Array.isArray(body.messages)) {
      for (const m of body.messages) {
        if (
          (m.role === "user" || m.role === "assistant") &&
          typeof m.content === "string" &&
          m.content.trim()
        ) {
          msgArray.push({ role: m.role, content: m.content });
        }
      }
    }

    // 加上当前问题
    msgArray.push({ role: "user", content: message });

    const encoder = new TextEncoder();
    const readableStream = new ReadableStream({
      async start(controller) {
        // 客户端断开（关闭弹窗/中断请求/连接丢失）后，底层流已失效，
        // 后续 enqueue/close 会抛 ERR_INVALID_STATE，这里做静默保护。
        let closed = false;
        const safeEnqueue = (data: Uint8Array) => {
          if (closed) return;
          try {
            controller.enqueue(data);
          } catch {
            closed = true;
          }
        };
        const safeClose = () => {
          if (closed) return;
          try {
            controller.close();
          } catch {
            // already closed / errored
          }
          closed = true;
        };
        const send = (event: SseEvent) => {
          safeEnqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        };

        // 监听客户端断开，提前终止上游 LLM 调用，避免继续消耗 token
        request.signal.addEventListener("abort", () => {
          closed = true;
        });

        try {
          if (!useReview) {
            // 未开启审查：保持原有直出流式体验
            const stream = client.stream(msgArray, {
              temperature: 0.7,
              signal: request.signal,
            });
            for await (const chunk of stream) {
              if (closed) break;
              if (chunk.content) {
                send({ type: "content", content: chunk.content.toString() });
              }
            }
            safeEnqueue(encoder.encode("data: [DONE]\n\n"));
            safeClose();
            return;
          }

          // ── 第一段：生成初稿（缓冲，不下发） ──
          send({ type: "status", stage: "draft" });
          const draft = await client.complete(msgArray, {
            temperature: 0.7,
            signal: request.signal,
          });

          if (closed) {
            safeClose();
            return;
          }

          if (!draft.trim()) {
            send({ type: "error", error: "生成失败，请稍后重试" });
            safeEnqueue(encoder.encode("data: [DONE]\n\n"));
            safeClose();
            return;
          }

          // ── 第二段：三重审查（知识校验 → 合规 → 幻觉防护） ──
          let final = draft;
          let summary = "";
          let applied = false;

          if (!closed) {
            send({ type: "status", stage: "review" });
            try {
              const reviewSystem = await loadReviewSystemPrompt();
              const reviewMessages = buildReviewMessages(
                { draft, question: message, context: marketText ?? undefined },
                reviewSystem,
              );
              const raw = await reviewClient.complete(reviewMessages, {
                temperature: 0.2,
                signal: request.signal,
              });
              const parsed = parseReviewOutput(raw, draft);
              final = parsed.final;
              summary = parsed.summary;
              applied = parsed.parsed;
            } catch (err) {
              // 审查失败不阻断回答：退回初稿，并告知前端审查未生效
              console.error("[ai-chat] 三重审查失败，退回初稿:", err);
              applied = false;
            }
          }

          if (closed) {
            safeClose();
            return;
          }

          send({ type: "review", summary, applied });
          send({ type: "content", content: final });
          safeEnqueue(encoder.encode("data: [DONE]\n\n"));
          safeClose();
        } catch (err) {
          console.error("AI chat stream error:", err);
          send({ type: "error", error: describeLlmError(err) });
          safeEnqueue(encoder.encode("data: [DONE]\n\n"));
          safeClose();
        }
      },
    });

    return new Response(readableStream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (error) {
    console.error("AI chat error:", error);
    return new Response(
      JSON.stringify({ error: describeLlmError(error) }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
}
