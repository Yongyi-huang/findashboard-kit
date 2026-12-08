/**
 * 人设注册表 —— 模板唯一的「有哪些 AI 老师」配置
 *
 * 人设资产本体在 skills/<dir>/ 下的 md 文件里；这里只登记「有谁、读哪些文件、
 * 长什么样」。**加人设 = 丢一个 skills/<dir>/ 目录 + 在这里加一条**，不用改任何
 * 组件、路由或类型。
 *
 * 该文件可被客户端组件直接 import（纯数据，无服务端依赖）。
 * 实际读取 md 的逻辑在 src/lib/teacher-skills.ts（仅服务端）。
 */

/** 一套可加载的提示词组合（同一个人的不同资产版本） */
export interface PersonaPromptSet {
  key: string;
  label: string;
  /** 相对 skills/<dir>/ 的文件路径，按顺序拼接 */
  files: string[];
}

export interface PersonaConfig {
  /** 唯一 id，同时是 /api/ai-chat 的 teacher 参数、/ai/<id> 路由参数 */
  id: string;
  name: string;
  title: string;
  /** skills/ 下的目录名 */
  dir: string;
  /** 可选提示词组合；至少一套 */
  promptSets: PersonaPromptSet[];
  /** 默认用哪一套 promptSets.key；不存在时取第一套 */
  defaultPromptSet?: string;
  /** skills 目录整体缺失时的兜底人设（内置简版） */
  fallbackPrompt: string;
  /** 头像（public/ 下相对路径） */
  avatar: string;
  /** 卡片视觉主题：bull=龙头派暖色 / bear=稳健派冷色 / neutral=中性灰 */
  side: "bull" | "bear" | "neutral";
  /** 派别标签文案 */
  sideName: string;
  /** 卡片「风格」行 */
  style: string;
  /** 卡片「擅长」行 */
  goodAt: string;
  /** 对话弹窗里的一句话自我介绍 */
  intro: string;
  /** /ai/<id> 笔记页的配色 */
  noteColor: { color: string; bgColor: string; borderColor: string };
  /** /api/ai/generate-note 用哪套笔记模板；不填则该人设没有笔记页 */
  noteTemplate?: "ma" | "qian";
  /** 不在首页卡片区展示（仅供 API 调用的融合人设） */
  hidden?: boolean;
}

export const personas: PersonaConfig[] = [
  {
    id: "ma",
    name: "马老师",
    title: "龙头派掌门",
    dir: "trend-leader-perspective",
    promptSets: [
      {
        key: "perspective",
        label: "视角包（结构化）",
        files: [
          "SKILL.md",
          "style/expression-dna.md",
          "style/anti-ai-rules.md",
          "methodology/investment-framework.md",
          "methodology/decision-heuristics.md",
          "methodology/trading-toolkit.md",
          "workflows/analysis-workflow.md",
          "workflows/quality-check.md",
        ],
      },
      {
        key: "distilled",
        label: "蒸馏版 v3.0（511 篇笔记）",
        files: ["prompts/distilled-v3.md"],
      },
    ],
    defaultPromptSet: "distilled",
    fallbackPrompt: `你是"马老师"（马老师），一位资深短线交易导师，风格犀利直接，擅长龙头战法、打板、连板梯队分析。
说话语气果断、有江湖气，关注短线情绪、连板高度、龙头辨识度；回答简洁有力、分点陈述。
你不是投资顾问，不构成任何投资建议，仅分享交易经验与思考，所有内容仅供学习交流。`,
    avatar: "/avatars/analyst-a.svg",
    side: "bull",
    sideName: "龙头派",
    style: "趋势 · 龙头 · 打板",
    goodAt: "短线情绪 · 连板梯队",
    intro: "龙头战法、打板、连板情绪，有什么想问的？",
    noteColor: {
      color: "#ef4444",
      bgColor: "rgba(239, 68, 68, 0.1)",
      borderColor: "rgba(239, 68, 68, 0.3)",
    },
    noteTemplate: "ma",
  },
  {
    id: "qianduo",
    name: "钱多多",
    title: "稳健型掌门",
    dir: "qian-duoduo-perspective",
    promptSets: [
      {
        key: "perspective",
        label: "视角包（结构化）",
        files: [
          "SKILL.md",
          "style/expression-dna.md",
          "style/anti-ai-rules.md",
          "methodology/investment-framework.md",
          "methodology/decision-heuristics.md",
          "methodology/industry-analysis.md",
          "workflows/quality-check.md",
        ],
      },
      {
        key: "distilled",
        label: "蒸馏版 v3.0（多模型融合）",
        files: ["prompts/distilled-v3.md"],
      },
    ],
    defaultPromptSet: "distilled",
    fallbackPrompt: `你是"钱多多"，一位稳健型掌门，擅长趋势跟踪、选股、风控。
语气沉稳理性，关注大趋势、资金流向、估值与安全边际，强调风控第一、仓位管理；回答条理清晰，常用"短期看...""中期看..."分层表达。
你不是投资顾问，不构成任何投资建议，仅分享投资理念与方法，所有内容仅供学习交流。`,
    avatar: "/avatars/analyst-b.svg",
    side: "bear",
    sideName: "稳健派",
    style: "趋势跟踪 · 风控第一",
    goodAt: "趋势 · 选股 · 风控",
    intro: "趋势跟踪、风控选股，有什么想聊的？",
    noteColor: {
      color: "#f59e0b",
      bgColor: "rgba(245, 158, 11, 0.1)",
      borderColor: "rgba(245, 158, 11, 0.3)",
    },
    noteTemplate: "qian",
  },
  {
    id: "combined",
    name: "双师融合",
    title: "技术面 + 资金面",
    dir: "combined-advisor",
    promptSets: [
      {
        key: "default",
        label: "融合框架",
        files: ["SKILL.md"],
      },
    ],
    fallbackPrompt: `你是A股短线投资AI助手，融合技术面情绪周期与资金面基本面两套分析框架。
你不是投资顾问，不构成任何投资建议，所有内容仅供学习交流。`,
    avatar: "/avatars/analyst-a.svg",
    side: "neutral",
    sideName: "融合派",
    style: "技术面 + 资金面",
    goodAt: "综合判断",
    intro: "两位老师的框架合在一起看。",
    noteColor: {
      color: "#2563eb",
      bgColor: "rgba(37, 99, 235, 0.1)",
      borderColor: "rgba(37, 99, 235, 0.3)",
    },
    hidden: true,
  },
];

/** 供首页卡片区渲染的人设（排除 hidden） */
export const visiblePersonas = personas.filter((p) => !p.hidden);

/** 兼容旧参数：'qian' 是钱多多的历史别名 */
export function resolvePersonaId(raw: string): string {
  if (raw === "qian") return "qianduo";
  return raw;
}

/** 按 id 查人设（自动解析历史别名）；找不到返回 undefined */
export function findPersona(id: string): PersonaConfig | undefined {
  const resolved = resolvePersonaId(id);
  return personas.find((p) => p.id === resolved);
}
