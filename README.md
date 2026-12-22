# next-dashboard-kit

> 投资者用的**日报容器** —— Next.js 16 + shadcn/ui + ECharts
> 仓库不带任何行情内容，只呈现「今天」，数据由你自己抓取后投放到 `data/`

Apple 式极简 × Bloomberg 数据密度。双视图（今日日报 / 今日事件）、
情绪温度计、连板梯队、板块解析、事件卡片、AI 双人格对话、一键导出 PNG/JPG/PDF。

**为什么是容器**：日报天然每天一换，把它做成"内容站"必然要维护日期选择、历史归档、
月报周报。这个模板反过来——只保留一天的版式与渲染能力，其余交给你的数据管线。
放进当天的 JSON 就出当天的日报，没有就显示引导式空态并告诉你缺什么。

## 两个视图

| 视图 | 内容 | 数据来源 |
|---|---|---|
| 今日日报 | 三页式（总览 / 分析 / 策略）+ 情绪温度 + 图表 | `data/reports/<今天>.json` |
| 今日事件 | 当天的定时事件卡片（时间 / 主体 / 星级） | `data/events/<今天>.json` |

没有任何日期选择器、月份切换或历史浏览入口 —— 这是刻意的设计，不是缺失的功能。

## 🤖 让 AI 帮你搭建

复制 **[`docs/quickstart-prompt.md`](docs/quickstart-prompt.md)** 里那段 prompt 发给你的智能体，
它会 clone 仓库、读 `AGENTS.md`、装环境、跑体检、出今天的第一份日报。

prompt 只有几行 —— **部署指令全在仓库的 `AGENTS.md` 第 0 节**，智能体 clone 后自动读。
这样仓库更新时 prompt 不会过期。

## 快速开始

```bash
git clone https://github.com/Yongyi-huang/findashboard-kit.git
cd findashboard-kit
scripts/setup      # Windows: scripts\setup.cmd
scripts/start      # Windows: scripts\start.cmd
```

- `scripts/setup` 幂等：查版本 → 建 `.venv` → 装依赖 → `pnpm install` → 跑体检。
  `--no-akshare` 跳过 akshare（快很多，但 4 个接口不可用）。
- `scripts/doctor` 单独跑体检，20 项，退出码 `0` 全 ok / `2` 只有 warn / `3` 有 fail。
  `--json` 给机器读，`--net` 查外部数据源。
- `scripts/start` 端口预检（被占自动换）+ 健康检查通过才提示打开。

首次打开会看到「今日日报尚未就绪」，并直接给出需要创建的文件路径与最小 JSON 示例。

## 每天怎么用

1. 抓取当天数据（自己的脚本、akshare、手工录入都行）。
2. 写到 `data/reports/2026-11-09.json`（结构见 [`docs/data-contract.md`](docs/data-contract.md)）。
3. 刷新页面 —— 服务端每次请求都实时读文件，**不需要重新构建**。

可选：把事件写到 `data/events/2026-11-09.json`，顶栏「今日事件」就有内容。

> 文件内的 `date` 必须与文件名一致。缺必填字段时页面不会白屏，而是列出具体缺了哪一项。

## 数据契约

完整字段表、数组元素结构、图表字段、常见错误见 **[`docs/data-contract.md`](docs/data-contract.md)**。

最小可用日报只需要：`date`、`dateLabel`、`weekday`、`mainTitle`、`subtitle`、`summary`、
`ladder`、`scores`、`signal`、`metrics`、`movingAverages`、`factors`、`alerts`、`followUp`、
`catalysts`、`overseas`、`strategies`、`directions`、`charts`、`maView`、`qianView`。
空数组合法（对应模块显示为空），字段缺失才判定为不可用。

## 情绪温度：六因子自动计算（v2）

温度计分数**不需要手写**，由 [`src/lib/temperature.ts`](src/lib/temperature.ts) 从当天数据算出，
输出区间 **-100 ~ +100**：

| 因子 | 权重 | 口径 |
|------|------|------|
| 广度 | 25 | 中位数涨幅优先（±2% 满分），缺失退化为涨跌比 |
| 涨停 | 20 | 相对 20 日均值的倍数优先，缺失退化为绝对家数 |
| 炸板 | 15 | 炸板率 = 炸板/(涨停+炸板)，25% 为零轴 |
| 连板 | 20 | 最高板高度分与 2进3 晋级率分的平均 |
| 跌停 | 10 | 跌停家数与大面股（跌幅 >7%）取更差者 |
| 量能 | 10 | 成交额 / 20 日均值的方向加权 |

**缺失因子剔除后权重重新归一**，`confidence` = 可用权重占比。
置信度低于 60% 的温度不得作为仓位依据。

除温度外还输出：**动量**（较前日变化）、**历史分位**（近 N 日百分位，需 ≥20 个样本）、
**相位**（升温 / 见顶 / 降温 / 见底 / 震荡）。同样的温度，方向不同，操作完全相反。

等级按 **+60 / +35 / +10 / -15 / -40** 六档划分（过热 / 活跃 / 正常 / 偏冷 / 次冰 / 深冰）。

```ts
import { calculateTemperatureV2, resolveTemperature } from '@/lib/temperature';

const result = calculateTemperatureV2({
  advance: 1891, decline: 3564, medianChange: -0.82,
  limitUp: 51, limitDown: 15, brokenLimit: 22, bigDropCount: 85,
  maxBoard: 5, promotion2to3: 0.42,
  turnover: 17600, turnoverMa20: 19800, limitUpMa20: 50,
});
// → { score: -8.1, level: '偏冷', confidence: 1, breakdown: {...}, missing: [] }
```

系数集中在 `WEIGHTS_V2` / `LEVELS_V2`。日报里的 `temperature.note` 会在自动结论之后追加人工解读；
需要完全手写文案时用 `temperature.tipHtml` 覆盖。

> ⚠️ **六档阈值未经历史回测**，是经验初始值。30 天样本不足以校准。
> 详见 [`skills/market-sentiment-methodology/boundaries.md`](skills/market-sentiment-methodology/boundaries.md)。

### 两套实现必须数值一致

同一套方法论有两份实现：页面用 TS（`src/lib/temperature.ts`），
方法论包用 Python（`skills/market-sentiment-methodology/scripts/score.py`）。
**改任何参数都必须同时改两处，并重跑 `npx tsx tests/crosscheck.ts`**（9 组用例）。

### v1 四因子基线

旧的四因子口径（涨跌比 / 涨停 / 跌停 / 最高连板，-75 ~ +95）保留为 `calculateTemperature`，
仅供与 v2 对照，不再作为页面主口径。同一份数据两个口径可以差 20 分以上——差异本身就是教学材料。

## 目录结构

```
├── data/                     # ★ 你的数据（默认 .gitignore，不入库）
│   ├── reports/YYYY-MM-DD.json
│   └── events/YYYY-MM-DD.json
├── docs/
│   ├── data-contract.md      # ★ 数据契约（填数据前必读）
│   └── local-api.md          # ★ 29 个 API 路由调用手册（哪些要 akshare/DB/LLM）
├── src/
│   ├── app/                  # 路由：/、/ai/[teacher]、/api/*
│   ├── components/           # 业务组件
│   │   ├── dashboard-shell.tsx   # 首屏壳：视图切换 + 空态 + 导出
│   │   ├── top-bar.tsx           # 只读的「今天」+ 视图切换
│   │   ├── empty-state.tsx       # 引导式空态（缺什么、放哪里、怎么写）
│   │   └── report/               # 日报模块组件（总览/分析/策略/图表）
│   ├── config/dashboard.config.ts  # ★ 站点级配置
│   └── lib/
│       ├── data/report-store.ts    # ★ 唯一数据入口（fs 读取 + 校验）
│       ├── date.ts                 # 北京时间「今天」
│       └── temperature.ts          # 四因子情绪温度
├── public/                   # 仅存图标与人设头像（无行情数据）
├── scripts/                  # ★ 安装入口 + Python 采集管线
│   ├── setup / setup.cmd     #   一键安装（幂等）
│   ├── start / start.cmd     #   一键启动（端口预检 + 健康检查）
│   ├── doctor.mjs            #   20 项体检，退出码 0/2/3
│   └── fetch_*.py            #   akshare 采集参考实现
├── requirements.txt          # Python 依赖（akshare / pandas / requests）
├── skills/                   # ★ 能力包（方法论 / 人设 / 三重审查）
│   ├── market-sentiment-methodology/  # 情绪温度 · 主线 · 仓位映射 + 取数打分脚本
│   ├── trend-leader-perspective/      # 马老师：视角包 + 蒸馏版 + 辩论立场
│   ├── qian-duoduo-perspective/       # 钱多多：视角包 + 蒸馏版 + 辩论立场
│   ├── combined-advisor/              # 双师融合框架（仅 API）
│   ├── qian-advisor-pipeline/         # 投顾生成 + 三重审查总控
│   ├── finance-fact-checker/          # 金融错误纠正器（8 类错误）
│   ├── compliance-review/             # 投顾合规审查（四维度 / 四层规则）
│   └── hallucination-guard/           # 幻觉防护（四类幻觉 / 5 级断言强度）
├── src/config/personas.config.ts  # ★ 人设注册表（加/换人设只改这里）
├── DESIGN.md                 # 设计系统与禁忌清单
└── AGENTS.md                 # ★ 给 Agent 的部署与开发指南（第 0 节是部署入口）
```

## 换成你的领域

这个容器不绑定 A 股。改三个地方就能换成任意日报：

1. **站点信息**：`src/config/dashboard.config.ts` —— 站点名、导出前缀、免责声明、外部链接、模块开关。
2. **版式文案**：`src/components/report/page-*.tsx` 里的标题与栏目名。
3. **数据字段**：`src/lib/types.ts` 的 `ReportData` 与 `docs/data-contract.md` 同步调整。

温度公式这类强领域逻辑如果不需要，把 `page-overview.tsx` 里的温度区块删掉即可。

## 可选：采集脚本

`scripts/` 保留了 akshare 系列 Python 采集脚本，作为"怎么把数据变成 JSON"的参考：

```bash
pip install akshare
bash scripts/fetch_all_akshare_data.sh          # 全量采集
python3 scripts/fetch_daily_events.py 20261109  # 单日事件 → data/events/
```

这些脚本输出的是 `public/` 下的行情快照（供图表类 API 使用），日报本身需要你按契约组装；
也可以完全不使用它们，自己写任意语言的采集器。

## AI 能力（可选）

- **LLM 对话**：`.env.local` 配任意 OpenAI 兼容接口（`LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`），
  支持 DeepSeek、豆包 Ark、通义、Ollama。未配置时 AI 路由返回友好提示，看板其余功能不受影响。
- **人设笔记**：`/ai/ma`、`/ai/qianduo` 由当天日报数据生成（情绪拆解、板块异动、次日计划），
  不依赖 LLM，也不会编造数字。入口在首页「AI 投顾助手」下方。
- **人设资产**：`skills/trend-leader-perspective`（马老师）、`skills/qian-duoduo-perspective`（钱多多），
  每人两套提示词（视角包 / 蒸馏版 v3.0）。「有谁、读哪些文件」集中在
  `src/config/personas.config.ts` —— **加自己的老师 = 丢一个目录 + 加一条配置**，
  不用改组件、路由或类型。详见 `skills/README.md`。
- **Wind 行情注入**（可选）：配置 `WIND_API_KEY` 后，AI 对话自动注入当日客观盘面；无 key 静默降级。
- **三重审查**（默认开启）：AI 回答先出初稿，再依次过 **金融知识校验 → 投顾合规审查 → 幻觉防护**，
  只把审查后的终稿给用户，审查摘要展示在气泡下方。规则来自 `skills/` 下三个审查 Skill，
  服务端加载（`src/lib/review-skills.ts`），不下发前端。

  | env | 作用 |
  |---|---|
  | `AI_CHAT_REVIEW=0` | 关闭生成后审查，回到直出流式（首字更快，无审查） |
  | `REVIEW_SKILL_DEEP=1` | 审查时额外加载完整规则库（约 +60KB 上下文，更准但更慢） |

  审查失败不会阻断对话：自动退回初稿，并在气泡下标注「三重审查未生效」。
  同一套审查规则也用于**日报判断字段**的写作验收，见 `docs/agent-setup.md`。

## 常用命令

```bash
pnpm dev / build / start    # 开发 / 构建 / 生产
pnpm validate               # tsc + eslint + stylelint 全量检查
pnpm ts-check               # 仅类型检查
```

## 部署

- **Vercel**：导入仓库即可。注意 `data/` 需要随部署走（或挂载持久化存储），
  因为服务端按请求读取文件；纯粹的无状态平台上，"每天上传数据"应改为对象存储 + 读取适配。
- **自托管**：`pnpm build && pnpm start`（默认 3000 端口），数据目录与进程同机即可。

## License

MIT。`skills/` 下的人设包为独立授权作品（MIT, © Kafka-Oreo），保留其原 LICENSE。

## 致谢

感谢马老师、钱老师的指导，和实习生的辛勤劳动。
