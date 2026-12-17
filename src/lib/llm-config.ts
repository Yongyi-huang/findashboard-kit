/**
 * LLM 连接配置（本地文件存储）
 *
 * 清单表 1 第 7 项：在设置功能中集成 API 连接入口，支撑 AI 投顾助手运行。
 *
 * 为什么用本地文件而不是环境变量：
 *   - 页面填完立即生效，不需要重启服务（Config 每次实例化都会读这个文件）；
 *   - 不改动 .env.local，避免把密钥写进可能被同步的文件；
 *   - 仓库是公开的，所以该文件必须被 .gitignore 排除（已加）。
 *
 * 优先级：页面设置（本文件）> 环境变量 > 无配置。
 * 仅限服务端使用，禁止在客户端组件导入。
 */

import fs from 'node:fs';
import path from 'node:path';

export interface LlmSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  reviewModel: string;
  updatedAt: string;
}

const CONFIG_PATH = path.join(process.cwd(), 'data', 'llm-config.json');

/** 读取页面保存的配置；文件不存在或格式损坏一律返回 null，回退到环境变量。 */
export function readLlmSettings(): LlmSettings | null {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return null;
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    return {
      baseUrl: typeof obj.baseUrl === 'string' ? obj.baseUrl : '',
      apiKey: typeof obj.apiKey === 'string' ? obj.apiKey : '',
      model: typeof obj.model === 'string' ? obj.model : '',
      reviewModel: typeof obj.reviewModel === 'string' ? obj.reviewModel : '',
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : '',
    };
  } catch {
    return null;
  }
}

/** 保存配置到本机 data/llm-config.json（不入库）。 */
export function writeLlmSettings(input: {
  baseUrl: string;
  apiKey: string;
  model: string;
  reviewModel?: string;
}): LlmSettings {
  const settings: LlmSettings = {
    baseUrl: input.baseUrl.trim().replace(/\/+$/, ''),
    apiKey: input.apiKey.trim(),
    model: input.model.trim(),
    reviewModel: (input.reviewModel ?? '').trim(),
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(settings, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return settings;
}

/** 清除页面配置，恢复使用环境变量（若环境变量也没配，则助手回到未配置状态）。 */
export function clearLlmSettings(): void {
  try {
    if (fs.existsSync(CONFIG_PATH)) fs.unlinkSync(CONFIG_PATH);
  } catch {
    // 删除失败不抛错：接口仍返回当前状态，由调用方判断
  }
}

/** 密钥掩码：只保留末 4 位，其余用圆点，避免明文回到页面。 */
export function maskApiKey(key: string): string {
  if (!key) return '';
  if (key.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(key.length - 4, 12))}${key.slice(-4)}`;
}
