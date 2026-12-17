'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Settings2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

/**
 * AI 连接设置面板（清单表 1 第 7 项：在设置功能中集成 API 连接入口）
 *
 * 页面填的连接写到本机 data/llm-config.json，保存后立即生效、无需重启；
 * 密钥只回掩码，不回明文；该文件已被 .gitignore 排除，不会进公开仓库。
 */

interface LlmStatus {
  configured: boolean;
  source: 'page' | 'env' | 'none';
  baseUrl: string;
  model: string;
  reviewModel: string;
  apiKeyMasked: string;
  updatedAt: string | null;
}

const EMPTY_FORM = { baseUrl: '', apiKey: '', model: '', reviewModel: '' };

export function SettingsDialog() {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<LlmStatus | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [loading, setLoading] = useState(false);
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/settings/llm', { cache: 'no-store' });
      const data = await res.json();
      if (data.success) {
        setStatus(data.data as LlmStatus);
        // 表单不回填密钥明文：仅在用户要改时自己输入
        setForm({
          baseUrl: data.data.baseUrl || '',
          apiKey: '',
          model: data.data.model || '',
          reviewModel: data.data.reviewModel || '',
        });
      }
    } catch {
      // 面板打不开接口时保持空态，不阻塞看板
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const handleSave = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/settings/llm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (data.success) {
        setStatus(data.data as LlmStatus);
        setForm({
          baseUrl: data.data.baseUrl || '',
          apiKey: '',
          model: data.data.model || '',
          reviewModel: data.data.reviewModel || '',
        });
        toast.success('已保存，立即生效', { description: '刷新 AI 助手对话即可使用新连接' });
      } else {
        toast.error(data.error || '保存失败');
      }
    } catch {
      toast.error('网络错误，请重试');
    } finally {
      setLoading(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await fetch('/api/settings/llm', { method: 'PUT' });
      const data = await res.json();
      if (data.success) {
        toast.success(data.message || '连接正常', { description: data.preview });
      } else {
        toast.error(data.error || '连接失败');
      }
    } catch {
      toast.error('网络错误，请重试');
    } finally {
      setTesting(false);
    }
  };

  const handleClear = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/settings/llm', { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        setStatus(data.data as LlmStatus);
        setForm(EMPTY_FORM);
        toast.success('已清除本机配置', { description: '恢复使用环境变量；如未配置则助手回到未启用状态' });
      } else {
        toast.error(data.error || '清除失败');
      }
    } catch {
      toast.error('网络错误，请重试');
    } finally {
      setLoading(false);
    }
  };

  const sourceLabel =
    status?.source === 'page' ? '页面设置' : status?.source === 'env' ? '环境变量' : '未配置';

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          data-export-hide
          title="AI 连接设置"
          aria-label="AI 连接设置"
          className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-transparent text-text-primary transition-colors hover:bg-accent/50"
        >
          <Settings2 className="h-4 w-4" />
        </button>
      </DialogTrigger>
      <DialogContent className="max-h-[88vh] w-[95vw] max-w-[520px] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg">
            <Settings2 className="h-4 w-4" /> AI 连接设置
          </DialogTitle>
          <DialogDescription className="text-[12px] leading-relaxed">
            填写任意 OpenAI 兼容模型的接口，供 AI 投顾助手使用。配置保存在本机项目目录（data/llm-config.json），不会上传、不会进入公开仓库，保存后立即生效、无需重启。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2 text-[11.5px]">
            <span className="text-text-muted">当前状态</span>
            <span className="font-medium text-text-primary">
              {status?.configured ? `已配置（来源：${sourceLabel}）` : '未配置 · 助手不可用'}
            </span>
          </div>
          {status?.configured && (
            <div className="space-y-1 rounded-lg border border-border bg-muted/40 px-3 py-2 font-data text-[11px] text-text-caption">
              <div>Base URL：{status.baseUrl}</div>
              <div>模型：{status.model}</div>
              {status.reviewModel && <div>审查模型：{status.reviewModel}</div>}
              <div>API Key：{status.apiKeyMasked}</div>
              {status.updatedAt && <div>更新于：{status.updatedAt}</div>}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-[11.5px] font-medium text-text-secondary" htmlFor="llm-base-url">
              Base URL <span className="text-danger">*</span>
            </label>
            <Input
              id="llm-base-url"
              value={form.baseUrl}
              onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
              placeholder="https://open.bigmodel.cn/api/paas/v4"
              className="h-9 text-[12.5px]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[11.5px] font-medium text-text-secondary" htmlFor="llm-api-key">
              API Key <span className="text-danger">*</span>
              <span className="ml-1 font-normal text-text-muted">
                {status?.source === 'page' && status.apiKeyMasked
                  ? `（当前：${status.apiKeyMasked}，留空表示不更换）`
                  : status?.source === 'env' && status.apiKeyMasked
                    ? '（当前使用环境变量密钥，保存页面配置需重新粘贴）'
                    : ''}
              </span>
            </label>
            <Input
              id="llm-api-key"
              type="password"
              value={form.apiKey}
              onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
              placeholder="粘贴密钥；智谱密钥形如 xxxx.xxxx，不是 sk- 开头"
              className="h-9 text-[12.5px]"
              autoComplete="off"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[11.5px] font-medium text-text-secondary" htmlFor="llm-model">
              模型名 <span className="text-danger">*</span>
            </label>
            <Input
              id="llm-model"
              value={form.model}
              onChange={(e) => setForm({ ...form, model: e.target.value })}
              placeholder="glm-4-flash-250414"
              className="h-9 text-[12.5px]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[11.5px] font-medium text-text-secondary" htmlFor="llm-review-model">
              审查模型 <span className="font-normal text-text-muted">（可选）</span>
            </label>
            <Input
              id="llm-review-model"
              value={form.reviewModel}
              onChange={(e) => setForm({ ...form, reviewModel: e.target.value })}
              placeholder="留空则与生成模型相同（建议配更强的模型做三重审查）"
              className="h-9 text-[12.5px]"
            />
          </div>

          <p className="rounded-lg bg-warning/10 px-3 py-2 text-[11px] leading-relaxed text-warning">
            免费方案：智谱 GLM Flash（bigmodel.cn，glm-4-flash-250414）；付费备选 DeepSeek。填完可点「测试连接」验证。
          </p>
        </div>

        <DialogFooter className="flex-wrap gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleClear}
            disabled={loading || status?.source !== 'page'}
            title={status?.source === 'page' ? '删除页面保存的配置，回退到环境变量' : '当前未使用页面保存的配置'}
            className="mr-auto text-text-muted"
          >
            <Trash2 className="h-3.5 w-3.5" /> 清除配置
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleTest}
            disabled={testing || !status?.configured}
            title="测试当前已保存的配置；表单里填了新值请先保存再测"
          >
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} 测试连接
          </Button>
          <Button type="button" size="sm" onClick={handleSave} disabled={loading}>
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} 保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
