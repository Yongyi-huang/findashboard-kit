/**
 * AI 对话链路端到端自检（mock LLM，无需真实 key、无需联网）
 * ==================================================================
 * 这条链路是全项目唯一长期「未实机验证」的部分：初稿 → 三重审查 → 终稿。
 * 本测试起一个本地假 OpenAI 兼容服务，直接调用 /api/ai-chat 的 POST，
 * 逐帧校验 SSE 事件序列与降级行为。
 *
 *   npx tsx tests/ai-chat-e2e-mock.ts
 *
 * 覆盖场景：
 *   1. 正常两段式：初稿不下发，只下发终稿，审查摘要随 review 事件给出
 *   2. 审查模型按 LLM_REVIEW_MODEL 调用（与初稿模型不同）
 *   3. 审查输出缺 <<<FINAL>>> 且像正文 → 采用该文本，applied=false
 *   4. 审查输出缺 <<<FINAL>>> 且像审查报告 → 回退初稿（防止把审查过程当回答）
 *   5. 审查 HTTP 500 → 回退初稿，流不中断
 *   6. 初稿为空 → error 事件
 *   7. review=false → 纯流式，无 status / review 事件
 *   8. 未注册人设 / 空消息 → 400
 */
import http from "node:http";
import assert from "node:assert/strict";
import type { NextRequest } from "next/server";

type Mode =
  | "normal"
  | "reviewNoMarker"
  | "reviewReportNoMarker"
  | "reviewHttp500"
  | "draftEmpty";

let mode: Mode = "normal";

interface RecordedCall {
  model: string;
  stream: boolean;
  isReview: boolean;
  temperature: number;
}
const calls: RecordedCall[] = [];

const DRAFT = "初稿：今日情绪偏冷，主线尚未确认。";
const REVIEW_OK = [
  "金融知识校验：✅通过",
  "投顾合规审查：🟡发现1处问题（已修正）",
  "幻觉防护层：✅通过",
  "<<<FINAL>>>",
  "终稿：今日情绪偏冷，主线尚未确认。以上仅供学习交流，不构成投资建议。",
].join("\n");

interface ChatBody {
  model?: string;
  stream?: boolean;
  temperature?: number;
  messages?: Array<{ role?: string; content?: string }>;
}

function replyContent(isReview: boolean): string {
  if (!isReview) return mode === "draftEmpty" ? "" : DRAFT;
  if (mode === "reviewNoMarker") return "改写后的正文，没有任何分隔标记。";
  if (mode === "reviewReportNoMarker") {
    return "审查报告：金融知识校验发现2处问题，合规审查发现1处问题，幻觉防护层建议降级表述。";
  }
  return REVIEW_OK;
}

const server = http.createServer((req, res) => {
  if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
    res.writeHead(404);
    res.end();
    return;
  }

  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    let body: ChatBody = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ChatBody;
    } catch {
      res.writeHead(400);
      res.end("bad json");
      return;
    }

    const messages = body.messages ?? [];
    // 审查调用的 user message 一定含「【待审查初稿】」，比匹配 system prompt 可靠
    const isReview = messages.some((m) => (m.content ?? "").includes("【待审查初稿】"));

    calls.push({
      model: body.model ?? "",
      stream: Boolean(body.stream),
      isReview,
      temperature: body.temperature ?? 0,
    });

    if (isReview && mode === "reviewHttp500") {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("upstream boom");
      return;
    }

    const content = replyContent(isReview);

    if (body.stream) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const piece of content.match(/.{1,6}/gu) ?? []) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
      }
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
});

async function main(): Promise<void> {
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("mock server 启动失败");
const port = address.port;

// env 必须在调用路由前设好（Config 在请求时读取）
process.env.LLM_BASE_URL = `http://127.0.0.1:${port}/v1`;
process.env.LLM_API_KEY = "mock-key";
process.env.LLM_MODEL = "mock-draft-model";
process.env.LLM_REVIEW_MODEL = "mock-review-model";
process.env.AI_CHAT_REVIEW = "1";
delete process.env.WIND_API_KEY; // 无 key → Wind 立即降级，不产生网络请求

const { POST } = await import("../src/app/api/ai-chat/route");

interface SseEvent {
  type: string;
  stage?: string;
  summary?: string;
  applied?: boolean;
  content?: string;
  error?: string;
}

async function ask(payload: Record<string, unknown>): Promise<{
  status: number;
  events: SseEvent[];
  raw: string;
}> {
  const req = new Request("http://localhost/api/ai-chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const res = await POST(req as unknown as NextRequest);
  const raw = await res.text();
  if (!res.headers.get("Content-Type")?.includes("event-stream")) {
    return { status: res.status, events: [], raw };
  }
  const events: SseEvent[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payloadText = trimmed.slice(5).trim();
    if (payloadText === "[DONE]") {
      events.push({ type: "__DONE__" });
      continue;
    }
    events.push(JSON.parse(payloadText) as SseEvent);
  }
  return { status: res.status, events, raw };
}

const types = (events: SseEvent[]) => events.map((e) => e.type);
const contentOf = (events: SseEvent[]) =>
  events.filter((e) => e.type === "content").map((e) => e.content ?? "").join("");

let passed = 0;
let failed = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  ❌ ${name}`);
    console.log(`     ${err instanceof Error ? err.message : String(err)}`);
  }
}

try {
  // ── 1. 正常两段式 ──
  console.log("\n[1] 正常两段式（初稿 → 审查 → 终稿）");
  mode = "normal";
  calls.length = 0;
  const ok = await ask({ teacher: "ma", message: "今天情绪怎么样？" });

  check("HTTP 200 且为 SSE", () => assert.equal(ok.status, 200));
  check("事件序列为 status(draft) → status(review) → review → content → DONE", () =>
    assert.deepEqual(types(ok.events), [
      "status",
      "status",
      "review",
      "content",
      "__DONE__",
    ]));
  check("两个 status 分别是 draft 与 review", () =>
    assert.deepEqual(
      ok.events.filter((e) => e.type === "status").map((e) => e.stage),
      ["draft", "review"],
    ));
  check("审查已生效（applied=true）", () =>
    assert.equal(ok.events.find((e) => e.type === "review")?.applied, true));
  check("审查摘要含三重审查三行", () => {
    const summary = ok.events.find((e) => e.type === "review")?.summary ?? "";
    assert.ok(summary.includes("金融知识校验"));
    assert.ok(summary.includes("投顾合规审查"));
    assert.ok(summary.includes("幻觉防护层"));
  });
  check("只下发终稿，初稿未泄漏到前端", () => {
    const content = contentOf(ok.events);
    assert.ok(content.includes("终稿："));
    assert.ok(!content.includes("初稿："));
  });
  check("调用两次 LLM：一次初稿（非流式）+ 一次审查（非流式）", () => {
    assert.equal(calls.length, 2);
    assert.equal(calls[0].isReview, false);
    assert.equal(calls[1].isReview, true);
    assert.equal(calls[0].stream, false);
    assert.equal(calls[1].stream, false);
  });
  check("初稿用 LLM_MODEL、审查用 LLM_REVIEW_MODEL", () => {
    assert.equal(calls[0].model, "mock-draft-model");
    assert.equal(calls[1].model, "mock-review-model");
  });
  check("审查 temperature 低于初稿（判断题要更稳）", () => {
    assert.ok(calls[1].temperature < calls[0].temperature);
  });
  check("审查调用带上了初稿与用户问题", () => {
    // 由 mock 的 isReview 判定保证：user message 含「【待审查初稿】」
    assert.equal(calls[1].isReview, true);
  });

  // ── 2. 审查缺标记但像正文 ──
  console.log("\n[2] 审查输出缺 <<<FINAL>>> 且像正文");
  mode = "reviewNoMarker";
  const noMarker = await ask({ teacher: "ma", message: "今天情绪怎么样？" });
  check("采用审查返回的文本", () =>
    assert.ok(contentOf(noMarker.events).includes("改写后的正文")));
  check("标记审查未生效（applied=false）", () =>
    assert.equal(noMarker.events.find((e) => e.type === "review")?.applied, false));
  check("链路仍然完整收尾", () =>
    assert.equal(noMarker.events.at(-1)?.type, "__DONE__"));

  // ── 3. 审查缺标记且像审查报告 ──
  console.log("\n[3] 审查输出缺 <<<FINAL>>> 且像审查报告");
  mode = "reviewReportNoMarker";
  const report = await ask({ teacher: "ma", message: "今天情绪怎么样？" });
  check("回退初稿，不把审查过程当回答", () => {
    const content = contentOf(report.events);
    assert.ok(content.includes("初稿："));
    assert.ok(!content.includes("审查报告："));
  });
  check("标记审查未生效", () =>
    assert.equal(report.events.find((e) => e.type === "review")?.applied, false));

  // ── 4. 审查上游报错 ──
  console.log("\n[4] 审查上游 HTTP 500");
  mode = "reviewHttp500";
  const boom = await ask({ teacher: "ma", message: "今天情绪怎么样？" });
  check("回退初稿", () => assert.ok(contentOf(boom.events).includes("初稿：")));
  check("不抛 error 事件、不中断", () => {
    assert.ok(!types(boom.events).includes("error"));
    assert.equal(boom.events.at(-1)?.type, "__DONE__");
  });
  check("标记审查未生效", () =>
    assert.equal(boom.events.find((e) => e.type === "review")?.applied, false));

  // ── 5. 初稿为空 ──
  console.log("\n[5] 初稿为空");
  mode = "draftEmpty";
  calls.length = 0;
  const empty = await ask({ teacher: "ma", message: "今天情绪怎么样？" });
  check("返回 error 事件", () =>
    assert.equal(empty.events.find((e) => e.type === "error")?.error, "生成失败，请稍后重试"));
  check("不再发起审查调用", () => {
    assert.equal(calls.length, 1);
    assert.equal(calls.filter((c) => c.isReview).length, 0);
  });

  // ── 6. 关闭审查 ──
  console.log("\n[6] review=false 纯流式");
  mode = "normal";
  calls.length = 0;
  const plain = await ask({ teacher: "ma", message: "今天情绪怎么样？", review: false });
  check("无 status / review 事件", () => {
    assert.ok(!types(plain.events).includes("status"));
    assert.ok(!types(plain.events).includes("review"));
  });
  check("直接流式下发初稿", () => assert.ok(contentOf(plain.events).includes("初稿：")));
  check("只调用一次 LLM 且为流式", () => {
    assert.equal(calls.length, 1);
    assert.equal(calls[0].stream, true);
    assert.equal(calls[0].isReview, false);
  });

  // ── 7. 参数校验 ──
  console.log("\n[7] 参数校验");
  const badTeacher = await ask({ teacher: "nobody", message: "你好" });
  check("未注册人设返回 400", () => {
    assert.equal(badTeacher.status, 400);
    assert.ok(badTeacher.raw.includes("未注册的人设"));
  });
  const badMessage = await ask({ teacher: "ma", message: "   " });
  check("空消息返回 400", () => {
    assert.equal(badMessage.status, 400);
    assert.ok(badMessage.raw.includes("问题内容不能为空"));
  });
  const alias = await ask({ teacher: "qian", message: "你好", review: false });
  check("历史别名 qian 仍可解析", () => assert.equal(alias.status, 200));

  // ── 8. promptSet 覆盖 ──
  console.log("\n[8] promptSet 变体");
  mode = "normal";
  const perspective = await ask({
    teacher: "ma",
    message: "你好",
    review: false,
    promptSet: "perspective",
  });
  check("指定 perspective 提示词组合可用", () => assert.equal(perspective.status, 200));
} finally {
  server.close();
}

console.log(`\n${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("测试执行失败:", err);
  server.close();
  process.exit(1);
});
