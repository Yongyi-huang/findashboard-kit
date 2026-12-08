/**
 * 投资内容「三重审查」加载器与执行器
 *
 * Skill 来源（skills/ 目录，来自 https://github.com/Kafka-Oreo/qian-advisor-workflow）：
 *  - finance-fact-checker/    金融错误纠正器（8 类错误）
 *  - compliance-review/       投顾合规审查（四维度 / 四层规则）
 *  - hallucination-guard/     幻觉防护层（四类幻觉 / 5 级断言强度）
 *
 * 注意：本仓库不包含 finance-knowledge-base（金融概念标准答库）。
 * 涉及概念定义、公式的表述没有标准答案可对照，只能按 8 类错误扫描并标注待核实。
 *
 * 用法：
 *  1. GUARD_PROMPT 随人设系统提示词一起注入，让初稿就尽量不违规；
 *  2. loadReviewSystemPrompt() 组装审查 system prompt；
 *  3. buildReviewMessages() 把「用户问题 + 初稿」交给审查模型；
 *  4. parseReviewOutput() 拆出审查摘要与终稿。
 *
 * 加载策略：按 teacher-skills.ts 的同款方式读文件、进程内缓存、缺失回退内置精简版，
 * 保证审查层缺失时对话不中断（只是审查退化为内置规则）。
 * 仅服务端读取，不下发前端。
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Message } from "./llm";

export type ReviewStage = "fact" | "compliance" | "hallucination";

interface ReviewSkillConfig {
  dir: string;
  files: string[];
}

/** 默认注入：三个审查 Skill 的 SKILL.md + 断言强度体系（约 46KB） */
const REVIEW_SKILL_CONFIG: Record<ReviewStage, ReviewSkillConfig> = {
  fact: {
    dir: "finance-fact-checker",
    files: ["SKILL.md"],
  },
  compliance: {
    dir: "compliance-review",
    files: ["SKILL.md"],
  },
  hallucination: {
    dir: "hallucination-guard",
    files: ["SKILL.md", "references/assertion-levels.md"],
  },
};

/** REVIEW_SKILL_DEEP=1 时追加完整规则库（更准，但每次审查多约 60KB 上下文） */
const DEEP_EXTRA_FILES: Record<ReviewStage, string[]> = {
  fact: ["references/error-taxonomy.md"],
  compliance: ["references/compliance-rules.md", "references/alternative-phrasing.md"],
  hallucination: ["references/verification-checklist.md"],
};

/**
 * 前置守卫：随人设提示词注入的硬约束。
 * 目的是让初稿一次就尽量干净，减少审查阶段的返工。
 */
export const GUARD_PROMPT = `【三重审查前置约束（生成时即须遵守）】
1. 事实层：概念、公式、交易机制（T+1、涨跌停幅度、除权除息、ST 规则）不得说错；不把相关性当因果。
2. 合规层：不推荐个股、不给买卖/加减仓/仓位/择时指令、不承诺或暗示收益、不制造紧迫感；风险与机会并陈。
3. 幻觉层：只使用上下文里给出的数字；没有来源就降低断言强度（"可能/据公开信息/待核实"），禁止编造机构观点、政策文号与研报名。
4. 断言强度就低不就高：预测性内容最高到"很可能/预计"，不给"必然/一定/肯定"。`;

/** Skill 文件全部缺失时的内置精简审查规则 */
const FALLBACK_REVIEW_PROMPT = `你是一名金融内容审查员，对给定初稿依次执行三重审查，只改问题、不改风格：

1. 金融知识校验：检查概念错误、因果关系错误、计算错误、估值逻辑错误、时间逻辑错误、市场机制错误、数据解释错误、绝对化表述。
2. 投顾合规审查：检查个股推荐、收益承诺、诱导交易、风险揭示不足。监管层违规必须改写，不得降级放过。
3. 幻觉防护：检查无来源数据、虚构政策、虚构机构观点、时间幻觉；无法验证的一律降低断言强度。

铁律：不知道不允许猜；没有来源禁止伪造来源；修正时保留原文风格与观点倾向，只改有问题的部分。`;

const OUTPUT_PROTOCOL = `【输出格式（严格遵守）】
先输出审查摘要，再输出终稿，两者之间用独占一行的 \`<<<FINAL>>>\` 分隔。

审查摘要固定三行，每行一句话，不要展开：
- 金融知识校验：✅通过 / 🔴发现X处问题（已修正）
- 投顾合规审查：✅通过 / 🟡发现X处问题（已修正）
- 幻觉防护层：✅通过 / ⚠️发现X处问题（已修正/已降级）

\`<<<FINAL>>>\` 之后只输出修正后的完整终稿：
- 不要写"修改后如下"之类的引导语，不要重复审查摘要；
- 保留初稿的结构、语气和观点倾向，只改有问题的部分；
- 不要输出任何审查过程、批注或原文引用；
- 终稿必须是可直接展示给用户的完整正文。`;

const FINAL_MARK = "<<<FINAL>>>";

const skillCache = new Map<string, string>();

function skillsRoot(): string {
  return path.join(process.cwd(), "skills");
}

function deepEnabled(): boolean {
  return process.env.REVIEW_SKILL_DEEP === "1";
}

/** 剥离 Markdown 顶部的 YAML frontmatter（--- ... ---） */
function stripFrontmatter(content: string): string {
  const trimmed = content.trimStart();
  if (!trimmed.startsWith("---")) return trimmed;
  const end = trimmed.indexOf("\n---", 3);
  if (end === -1) return trimmed;
  const after = trimmed.indexOf("\n", end + 1);
  return after === -1 ? "" : trimmed.slice(after + 1).trimStart();
}

async function readSkillParts(dir: string, files: string[]): Promise<string[]> {
  const parts: string[] = [];
  for (const rel of files) {
    const abs = path.join(skillsRoot(), dir, rel);
    try {
      const raw = await readFile(abs, "utf8");
      const body = rel === "SKILL.md" ? stripFrontmatter(raw) : raw.trim();
      if (body) parts.push(`\n\n===== ${dir}/${rel} =====\n${body}`);
    } catch {
      // 单个文件缺失不阻断，继续加载其余文件
    }
  }
  return parts;
}

/**
 * 组装三重审查的 system prompt。
 * 文件缺失时回退内置精简规则，保证审查链路不中断。
 */
export async function loadReviewSystemPrompt(): Promise<string> {
  const cacheKey = deepEnabled() ? "deep" : "std";
  const cached = skillCache.get(cacheKey);
  if (cached) return cached;

  const parts: string[] = [];
  try {
    for (const stage of Object.keys(REVIEW_SKILL_CONFIG) as ReviewStage[]) {
      const config = REVIEW_SKILL_CONFIG[stage];
      const files = deepEnabled()
        ? [...config.files, ...DEEP_EXTRA_FILES[stage]]
        : config.files;
      parts.push(...(await readSkillParts(config.dir, files)));
    }
  } catch (err) {
    console.error(
      "[review-skills] 加载审查 Skill 失败，使用内置精简规则:",
      err instanceof Error ? err.message : err,
    );
  }

  const rules = parts.length > 0 ? parts.join("\n") : FALLBACK_REVIEW_PROMPT;
  const prompt = `以下是你作为金融内容审查员必须遵循的完整审查规则，请严格按其中的流程、判定标准与铁律执行：

${rules}

【审查原则】
- 风格归生成层管，审查层只改错误/违规/幻觉，不篡改原文风格与观点倾向。
- 事实错误必须修正；看多看空属于观点分歧，保留并标注即可。
- 合规问题零容忍，监管层违规必须改写。
- 无法验证的数据必须标注来源或降低断言强度，禁止编造。
- 三重审查各自独立执行，不得跳过或合并。
- 本环境未挂载金融概念标准答库：涉及概念定义、公式、交易机制时没有标准答案可对照，
  只能按 8 类错误扫描；无法确证的表述标「待核实」，**禁止编造定义充当审查依据**。

${OUTPUT_PROTOCOL}`;

  skillCache.set(cacheKey, prompt);
  return prompt;
}

export interface ReviewInput {
  /** 待审查的初稿 */
  draft: string;
  /** 用户原始问题，用于判断回答是否跑题、是否答非所问 */
  question: string;
  /** 可选：本次回答可依赖的客观数据上下文（如 Wind 盘面数据） */
  context?: string;
}

/** 构建审查调用的 messages */
export function buildReviewMessages(input: ReviewInput, systemPrompt: string): Message[] {
  const contextBlock = input.context
    ? `\n\n【可依赖的客观数据（初稿中的数字只能来自这里或用户问题）】\n${input.context}`
    : "";

  return [
    { role: "system", content: systemPrompt },
    {
      role: "user",
      content: `【用户问题】\n${input.question}${contextBlock}

【待审查初稿】
${input.draft}

请对上述初稿依次执行金融知识校验、投顾合规审查、幻觉防护三重审查，按规定格式输出审查摘要与终稿。`,
    },
  ];
}

export interface ReviewResult {
  /** 审查摘要（可能为空字符串） */
  summary: string;
  /** 审查后的终稿；解析失败时回退初稿 */
  final: string;
  /** 是否成功解析出终稿 */
  parsed: boolean;
}

/**
 * 解析审查输出。
 * 模型未按协议输出 `<<<FINAL>>>` 时，回退为初稿，避免把审查过程当成回答展示给用户。
 */
export function parseReviewOutput(raw: string, draft: string): ReviewResult {
  const text = raw.trim();
  if (!text) return { summary: "", final: draft, parsed: false };

  const idx = text.lastIndexOf(FINAL_MARK);
  if (idx === -1) {
    // 只有在整段看起来像正文（没有审查报告特征）时才采用，否则宁可回退初稿
    const looksLikeReport = /审查|校验|合规|幻觉|问题清单|修正版/.test(text.slice(0, 200));
    return looksLikeReport
      ? { summary: "", final: draft, parsed: false }
      : { summary: "", final: text, parsed: false };
  }

  const summary = text.slice(0, idx).trim();
  const final = text.slice(idx + FINAL_MARK.length).trim();
  if (!final) return { summary, final: draft, parsed: false };
  return { summary, final, parsed: true };
}

/** 是否默认开启生成后审查（AI_CHAT_REVIEW=0 关闭） */
export function reviewEnabledByDefault(): boolean {
  return process.env.AI_CHAT_REVIEW !== "0";
}
