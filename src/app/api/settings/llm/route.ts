import { NextRequest, NextResponse } from 'next/server';
import {
  clearLlmSettings,
  maskApiKey,
  readLlmSettings,
  writeLlmSettings,
} from '@/lib/llm-config';
import { Config, LLMClient } from '@/lib/llm';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * AI 连接设置接口（清单表 1 第 7 项）
 *   GET    —— 查看当前连接状态（密钥只回掩码，绝不回明文）
 *   POST   —— 保存连接配置到本机 data/llm-config.json（不入库）
 *   DELETE —— 清除本机配置，回退到环境变量
 *   PUT    —— 用当前配置发一条极短请求，测试连接是否可用
 */

function status() {
  const stored = readLlmSettings();
  const page = stored?.apiKey ? stored : null;
  const envConfigured = Boolean(
    process.env.LLM_BASE_URL && process.env.LLM_API_KEY && process.env.LLM_MODEL,
  );
  const source = page ? 'page' : envConfigured ? 'env' : 'none';
  // 页面配置生效时完全以页面为准；否则展示环境变量信息（环境变量里也不回显密钥）
  const baseUrl = page?.baseUrl || process.env.LLM_BASE_URL || '';
  const model = page?.model || process.env.LLM_MODEL || '';
  const reviewModel = page ? page.reviewModel : process.env.LLM_REVIEW_MODEL || '';
  const apiKeyMasked = page?.apiKey
    ? maskApiKey(page.apiKey)
    : process.env.LLM_API_KEY
      ? maskApiKey(process.env.LLM_API_KEY)
      : '';
  return {
    configured: Boolean(baseUrl && model && (page?.apiKey || envConfigured)),
    source,
    baseUrl,
    model,
    reviewModel,
    apiKeyMasked,
    updatedAt: page?.updatedAt || null,
  };
}

export async function GET() {
  return NextResponse.json({ success: true, data: status() });
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: '请求格式错误' }, { status: 400 });
  }
  const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  const reviewModel = typeof body.reviewModel === 'string' ? body.reviewModel.trim() : '';

  // 页面已保存过配置时，API Key 留空表示沿用已存密钥；否则必须填（不把环境变量密钥复制进文件）
  const existing = readLlmSettings();
  const existingKey = existing?.apiKey || '';
  const effectiveKey = apiKey || existingKey;

  // 安全约束：留空沿用旧密钥时不允许更换接口域名，避免把已保存的密钥发往另一个地址
  if (!apiKey && existingKey) {
    let oldHost = '';
    let newHost = '';
    try {
      oldHost = new URL(existing?.baseUrl || '').host;
    } catch {
      oldHost = '';
    }
    try {
      newHost = new URL(baseUrl).host;
    } catch {
      newHost = '';
    }
    if (!oldHost || oldHost !== newHost) {
      return NextResponse.json(
        { success: false, error: '更换接口地址（域名）时需重新填写 API Key，不能留空沿用旧密钥' },
        { status: 400 },
      );
    }
  }

  if (!baseUrl || !model || !effectiveKey) {
    return NextResponse.json(
      {
        success: false,
        error:
          'Base URL、模型名、API Key 三项都要填写（仅当页面里已保存过密钥时，API Key 才可留空不更换）',
      },
      { status: 400 },
    );
  }
  if (!/^https?:\/\//i.test(baseUrl)) {
    return NextResponse.json(
      { success: false, error: 'Base URL 需以 http:// 或 https:// 开头' },
      { status: 400 },
    );
  }

  try {
    writeLlmSettings({ baseUrl, apiKey: effectiveKey, model, reviewModel });
  } catch (err) {
    console.error('[settings/llm] 保存失败:', err);
    return NextResponse.json({ success: false, error: '保存到本机失败，请检查目录权限' }, { status: 500 });
  }
  return NextResponse.json({ success: true, data: status() });
}

export async function DELETE() {
  clearLlmSettings();
  return NextResponse.json({ success: true, data: status() });
}

/** 用当前配置发一条极短请求验证连通性；不写任何数据。 */
export async function PUT() {
  const current = status();
  if (!current.configured) {
    return NextResponse.json({ success: false, error: '尚未配置连接' }, { status: 400 });
  }
  try {
    const client = new LLMClient(new Config());
    const reply = await client.complete(
      [{ role: 'user', content: '只回复两个字：正常' }],
      { max_tokens: 16, temperature: 0 },
    );
    return NextResponse.json({
      success: true,
      message: '连接正常',
      // 只回前 40 字，避免把模型输出当证据塞满面板
      preview: reply.trim().slice(0, 40),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '未知错误';
    console.error('[settings/llm] 连接测试失败:', message);
    // 上游错误可能带回一整页 HTML（且响应体已被截断、标签往往不闭合），
    // 只保留 HTML 起始符之前的文本；常见的 JSON 错误文本不含 <，不受影响
    const brief = (message.split('<')[0] || message).trim().slice(0, 120);
    return NextResponse.json({ success: false, error: `连接失败：${brief}` }, { status: 200 });
  }
}
