/**
 * 人设注册表与加载器自检（离线，无需 LLM、无需网络）
 * ------------------------------------------------------------------
 * 验证三件事：
 *  1. 注册表里每个人设的 promptSet 文件在 skills/ 下真实存在（防止配置写错路径）；
 *  2. loadPersonaSystemPrompt 能读出内容，且不落回 fallbackPrompt；
 *  3. 兜底链路可用：未注册 id 抛错、别名解析正确。
 *
 * 运行：npx tsx tests/personas-smoke.ts
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { personas, visiblePersonas, findPersona, resolvePersonaId } from '../src/config/personas.config';
import { loadPersonaSystemPrompt, loadPersonaFile } from '../src/lib/teacher-skills';

let failed = 0;

function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    console.log(`  ✅ ${name}`);
  } else {
    failed += 1;
    console.error(`  ❌ ${name}${detail ? ` —— ${detail}` : ''}`);
  }
}

async function exists(rel: string): Promise<boolean> {
  try {
    await readFile(path.join(process.cwd(), 'skills', rel), 'utf8');
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  console.log('1) 注册表文件存在性');
  for (const p of personas) {
    check(`${p.id} 至少有一套 promptSet`, p.promptSets.length > 0);
    for (const set of p.promptSets) {
      const missing: string[] = [];
      for (const rel of set.files) {
        if (!(await exists(path.join(p.dir, rel)))) missing.push(rel);
      }
      check(
        `${p.id}/${set.key} 的 ${set.files.length} 个文件都在`,
        missing.length === 0,
        missing.length ? `缺失：${missing.join(', ')}` : '',
      );
    }
    check(
      `${p.id} 的 defaultPromptSet 有效`,
      !p.defaultPromptSet || p.promptSets.some((s) => s.key === p.defaultPromptSet),
    );
  }

  console.log('2) 加载器');
  for (const p of visiblePersonas) {
    const prompt = await loadPersonaSystemPrompt(p.id);
    check(`${p.id} 读到人设资产（非 fallback）`, !prompt.includes(p.fallbackPrompt.trim().slice(0, 20)));
    check(`${p.id} 含补充约定与审查前置约束`, prompt.includes('【补充约定】') && prompt.includes('三重审查前置约束'));
    console.log(`     ${p.id} system prompt：${prompt.length} 字符`);
  }

  const explicit = await loadPersonaSystemPrompt('ma', 'perspective');
  check('显式指定 promptSet=perspective 生效', explicit.includes('style/expression-dna.md'));

  const debate = await loadPersonaFile('ma', 'prompts/debate-bull.md');
  check('辩论立场文件可读', debate !== null && debate.includes('看多'));

  console.log('3) 兜底与别名');
  check("别名 'qian' → 'qianduo'", resolvePersonaId('qian') === 'qianduo' && findPersona('qian')?.id === 'qianduo');
  check('未注册 id 抛错', await loadPersonaSystemPrompt('nobody').then(() => false).catch(() => true));
  check('combined 已注册但不在卡片区', findPersona('combined') !== undefined && !visiblePersonas.some((p) => p.id === 'combined'));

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
