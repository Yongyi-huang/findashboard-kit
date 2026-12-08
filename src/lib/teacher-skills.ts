/**
 * AI 人设加载器（仅服务端）
 *
 * 人设资产本体在 `skills/<dir>/` 下的 md 文件；「有谁、读哪些文件」在
 * `src/config/personas.config.ts` 注册。本模块只负责按注册表读文件、拼接、缓存。
 *
 * 加载策略：
 *  - 按 promptSet 的 files 顺序读取并拼接；单个文件缺失不阻断；
 *  - 全部缺失时回退注册表里的 fallbackPrompt，保证对话不中断；
 *  - 结果按 `dir:promptSet` 进程内缓存；
 *  - 仅服务端读取，不下发前端。
 *
 * 新增人设：往 skills/ 丢一个目录，在 personas.config.ts 加一条，不用改本文件。
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { findPersona, resolvePersonaId, type PersonaConfig } from "@/config/personas.config";
import { GUARD_PROMPT } from "./review-skills";

const skillCache = new Map<string, string>();

/** 剥离 Markdown 顶部的 YAML frontmatter（--- ... ---） */
function stripFrontmatter(content: string): string {
  const trimmed = content.trimStart();
  if (!trimmed.startsWith("---")) return trimmed;
  const end = trimmed.indexOf("\n---", 3);
  if (end === -1) return trimmed;
  const after = trimmed.indexOf("\n", end + 1);
  return after === -1 ? "" : trimmed.slice(after + 1).trimStart();
}

function skillsRoot(): string {
  return path.join(process.cwd(), "skills");
}

async function readSkillFile(dir: string, rel: string): Promise<string | null> {
  try {
    const raw = await readFile(path.join(skillsRoot(), dir, rel), "utf8");
    const body = stripFrontmatter(raw).trim();
    return body || null;
  } catch {
    // 单个文件缺失不阻断，继续加载其余文件
    return null;
  }
}

/**
 * 读取人设某个 promptSet 的原始拼接内容（不含补充约定）。
 * 全部文件缺失时返回 null。
 */
export async function loadPersonaRaw(
  persona: PersonaConfig,
  promptSetKey?: string,
): Promise<string | null> {
  const sets = persona.promptSets;
  if (sets.length === 0) return null;

  const set = sets.find((s) => s.key === (promptSetKey ?? persona.defaultPromptSet)) ?? sets[0];

  const cacheKey = `${persona.dir}:${set.key}`;
  const cached = skillCache.get(cacheKey);
  if (cached) return cached;

  const parts: string[] = [];
  for (const rel of set.files) {
    const body = await readSkillFile(persona.dir, rel);
    if (body) parts.push(`\n\n===== ${rel} =====\n${body}`);
  }

  if (parts.length === 0) return null;
  const joined = parts.join("\n");
  skillCache.set(cacheKey, joined);
  return joined;
}

/**
 * 构建某个人设的完整系统提示词（人设资产 + 补充约定 + 三重审查前置约束）。
 * 人设文件全部缺失时回退注册表里的 fallbackPrompt。
 *
 * @param personaId personas.config.ts 里的 id（兼容历史别名 'qian'）
 * @param promptSetKey 可选：指定用哪一套提示词组合，缺省用 defaultPromptSet
 */
export async function loadPersonaSystemPrompt(
  personaId: string,
  promptSetKey?: string,
): Promise<string> {
  const persona = findPersona(resolvePersonaId(personaId));
  if (!persona) {
    throw new Error(`未注册的人设：${personaId}`);
  }

  let raw: string | null = null;
  try {
    raw = await loadPersonaRaw(persona, promptSetKey);
  } catch (err) {
    console.error(
      `[teacher-skills] 加载 ${persona.id} 人设失败，使用内置兜底:`,
      err instanceof Error ? err.message : err,
    );
  }

  const base = raw ?? persona.fallbackPrompt;

  return `以下是你（AI 投顾助手）的完整人设与分析框架，请严格遵循其中的身份设定、表达风格、分析方法论与确定性约束：

${base}

【补充约定】
- 全程使用中文，以第一人称、上述老师本人身份与口吻回应，不要跳出角色做元说明。
- 回复使用 Markdown 格式：适当使用加粗、分点/编号列表、小标题，结构清晰、重点突出，避免冗长。
- 严格遵守上述确定性约束：不预测后续涨跌、不给买卖/加减仓/仓位/择时等操作指令、不提供个性化投资建议；涉及行情仅做客观数据陈述与条件式分析（"若…则…"）。
- 今日 A 股客观盘面数据（若有）会作为独立上下文提供；当用户问及今日/当日行情、量能、情绪、指数时，须以该数据为准作答并注明来源（万得 Wind），引用数字须与之一致、不得编造；用户问的是通用方法、历史经验或与今日盘面无关的问题时，按你的人设正常作答，不必强行引用盘面数据。
- 本对话仅为学习交流，不构成投资建议。

${GUARD_PROMPT}`;
}

/**
 * 读取人设目录下的单个 md 文件（辩论立场等场景用）。
 * 文件缺失返回 null，由调用方决定降级。
 */
export async function loadPersonaFile(personaId: string, relPath: string): Promise<string | null> {
  const persona = findPersona(resolvePersonaId(personaId));
  if (!persona) return null;
  return readSkillFile(persona.dir, relPath);
}
