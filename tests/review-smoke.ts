/**
 * 三重审查加载器自检（离线，无需 LLM、无需网络）
 * ------------------------------------------------------------------
 * 验证 src/lib/review-skills.ts 的三件事：
 *  1. 能从 skills/ 读到三个审查 Skill（不是回退到内置精简规则）；
 *  2. parseReviewOutput 能正确拆分「审查摘要 / 终稿」，且异常输出不会把审查过程当成回答；
 *  3. 审查 messages 的组装符合预期。
 *
 * 运行：npx tsx tests/review-smoke.ts
 */

import {
  loadReviewSystemPrompt,
  buildReviewMessages,
  parseReviewOutput,
  GUARD_PROMPT,
  reviewEnabledByDefault,
} from '../src/lib/review-skills';

let failed = 0;

function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    console.log(`  ✅ ${name}`);
  } else {
    failed += 1;
    console.error(`  ❌ ${name}${detail ? ` —— ${detail}` : ''}`);
  }
}

async function main(): Promise<void> {
  console.log('1) Skill 加载');
  const systemPrompt = await loadReviewSystemPrompt();
  check('加载到 finance-fact-checker', systemPrompt.includes('finance-fact-checker/SKILL.md'));
  check('加载到 compliance-review', systemPrompt.includes('compliance-review/SKILL.md'));
  check('加载到 hallucination-guard', systemPrompt.includes('hallucination-guard/SKILL.md'));
  check('加载到断言强度体系', systemPrompt.includes('assertion-levels.md'));
  check('包含输出协议分隔符', systemPrompt.includes('<<<FINAL>>>'));
  check('未回退到内置精简规则', !systemPrompt.includes('你是一名金融内容审查员，对给定初稿依次执行三重审查'));
  console.log(`     system prompt 长度：${systemPrompt.length} 字符`);

  console.log('2) 输出解析');
  const draft = '今天的情绪温度是 12 分，属于正常区间。';
  const good = parseReviewOutput(
    `📋 审查摘要\n- 金融知识校验：✅通过\n- 投顾合规审查：🟡发现1处问题（已修正）\n- 幻觉防护层：✅通过\n\n<<<FINAL>>>\n${draft}`,
    draft,
  );
  check('摘要与终稿都解析出来', good.parsed && good.summary.includes('投顾合规审查') && good.final === draft);

  const noMark = parseReviewOutput(draft, draft);
  check('无分隔符且像正文 → 采用原文', !noMark.parsed && noMark.final === draft);

  const reportOnly = parseReviewOutput('## 审查结果\n共发现 2 处问题：概念错误、绝对化表述。', draft);
  check('无分隔符且像审查报告 → 回退初稿', !reportOnly.parsed && reportOnly.final === draft);

  const emptyFinal = parseReviewOutput('<<<FINAL>>>\n   ', draft);
  check('终稿为空 → 回退初稿', !emptyFinal.parsed && emptyFinal.final === draft);

  console.log('3) messages 组装');
  const messages = buildReviewMessages(
    { draft, question: '今天情绪怎么样？', context: '涨停 42 家' },
    systemPrompt,
  );
  check('两条消息（system + user）', messages.length === 2 && messages[0].role === 'system');
  check('user 含问题 / 初稿 / 上下文', messages[1].content.includes('今天情绪怎么样？') && messages[1].content.includes(draft) && messages[1].content.includes('涨停 42 家'));

  console.log('4) 前置守卫与开关');
  check('GUARD_PROMPT 覆盖事实/合规/幻觉三层', /事实层/.test(GUARD_PROMPT) && /合规层/.test(GUARD_PROMPT) && /幻觉层/.test(GUARD_PROMPT));
  console.log(`     reviewEnabledByDefault() = ${reviewEnabledByDefault()}`);

  if (failed > 0) {
    console.error(`\n✗ ${failed} 项未通过`);
    process.exit(1);
  }
  console.log('\n✓ 全部通过');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
