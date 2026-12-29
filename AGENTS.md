# 项目上下文（AI 协作开发规范）

> **你是来帮使用者部署、使用或改造本仓库的 Agent**（Claude Code、Codex、WorkBuddy / CodeBuddy、Cursor 等）。
> 动手前先读完这一页。**第 0 节是部署入口，用户说「帮我装一下」就从那里开始。**
>
> 方法论与判断规则不在这里 —— 情绪温度算法在 `skills/market-sentiment-methodology/`，
> 写日报判断字段前必读其中的 `SKILL.md` 与 `boundaries.md`。

## 0. 帮使用者部署（从这里开始）

环境：Node ≥ 20、pnpm ≥ 9、Python ≥ 3.10（可选，仅取数与回测需要）、git。

```bash
git clone https://github.com/Yongyi-huang/findashboard-kit.git
cd findashboard-kit
scripts/setup        # Windows: scripts\setup.cmd
scripts/start        # Windows: scripts\start.cmd
```

- **`scripts/setup`**（幂等，可重复跑）：查 Node / pnpm / Python 版本 → 建 `.venv` → 装 Python 依赖
  → `pnpm install` → 建数据目录 → 跑体检。选项：`--no-akshare`（不装 akshare，快很多，
  但 4 个调 Python 的接口会不可用）、`--skip-doctor`、`--skip-npm`。
- **`scripts/doctor`**（`node scripts/doctor.mjs`）：体检 20 项，每项 `ok / warn / fail / skip`
  + 中文修复提示。**退出码 0 全 ok / 2 只有 warn / 3 有 fail**。`--json` 给机器读，`--net` 额外
  查外部数据源连通性（会发真实请求）。
- **`scripts/start`**（`node scripts/start.mjs`）：启动前跑体检（`--skip-doctor` 可跳过，
  体检 fail 直接不启动）→ 端口预检（3000 被占自动往后找并说明，`--port` 固定端口则被占直接报错、
  不擅自换）→ **真实健康检查通过才提示打开浏览器**。`--no-open` 不自动开浏览器。

### 装完怎么确认成功

`scripts/start` 打印「页面已就绪：http://localhost:3000」就是成功。
`scripts/doctor` 退出码 0 或 2 都可以继续（2 表示有 warn，不影响日报主链路）。

### 不要绕过卡点

体检有 `fail` 时**先修再继续**，不要加 `--skip-doctor` 硬闯。静默跳过会让后面所有步骤基于错误前提。

### 已知会 warn 但不影响主链路的事项

| warn | 影响 | 处理 |
|---|---|---|
| `akshare` 未安装 | 4 个接口返回 `success:false`，`update-report` 返回 500 | `scripts/setup` 默认会装；赶时间可 `--no-akshare` |
| akshare 版本过旧（<1.20.44） | 日报主链路 `fetch_snapshot.py` 缺新 API 名，取数失败 | 升到 `>=1.20.44`（`requirements.txt` 已约束） |
| akshare 1.20.44+ 的 API 改名（**部分已知未修**） | `index-detail` 不带 `date` 时 500；带 `date` 可用但 `history` 恒空；`fetch_cls_golden_stocks.py`、`fetch_sector_cons_multi.py` 各有 1 个旧 API 无替代 | 主链路、事件/搜索/热点脚本已切新名，中文路径 CA 已自动固化；锁旧版本不可行。详见 `requirements.txt` 注释 |
| `public/` 缓存目录缺 5 个 | 5 个接口 404 | 跑对应采集脚本，或见 `docs/local-api.md` 第四节手造最小 JSON |
| `.env.local` 不存在 | AI 对话与三重审查不可用 | `cp .env.example .env.local` 填 LLM 三件套 |
| 端口被占 | 无 | `scripts/start` 自动换 |

### 出日报的完整流程

`scripts/setup` 装完只给了环境，**不出日报**。出日报按 `docs/agent-setup.md` 的六步走：
取数（**必须 15:00 收盘后**）→ 打分 → 生成骨架 → 填判断字段 → 三重审查 → `check` 验收。

**补历史日期的口径**（`daily_report.sh YYYYMMDD` 传非今天的日期）：
免费实时接口没有历史，`fetch_snapshot.py` 会自动跳过「仅当日」接口（全市场快照、
行业板块实时行情），指数日线与大盘资金流只取 `<= 请求日期` 的部分；日期对不上的
数据一律弃用并记入 `meta.missing`，**绝不拿今天的数据冒充历史日期**。缺的字段用
`templates/manual-input.json` + `--merge` 手工补。

## 0.1 需要调接口时

`docs/local-api.md` 是 29 个 API 路由的调用手册。**别假设接口都能用** —— 裸装下只有 5 个可用，
其余分别要 akshare / PostgreSQL / LLM。文档里有每个接口的 curl 示例、日期格式对照和故障速查。

**最容易踩的两个坑**（文档里有详细说明）：
1. **HTTP 200 不代表成功** —— `stock-quote`、`ai-chat`、`daily-events/status` 失败时都返回 200，
   错误只在 body 或 SSE 事件里。
2. **日期格式不统一** —— 有的接口要 `YYYYMMDD`，有的要 `YYYY-MM-DD`。传错得 400，
   格式对但文件没生成得 404，两个错含义完全不同。

### 版本技术栈

- **Framework**: Next.js 16 (App Router)
- **Core**: React 19
- **Language**: TypeScript 5
- **UI 组件**: shadcn/ui (基于 Radix UI)
- **Styling**: Tailwind CSS 4
- **图表**: ECharts 6 (echarts-for-react)
- **包管理**: 仅允许 pnpm（已配置 only-allow 强制）

## 目录结构

```
├── data/                   # ★ 使用者数据：reports/ 与 events/，按「当天」一份 JSON
├── docs/data-contract.md   # ★ 数据契约（字段表 / 示例 / 常见错误）
├── public/                 # 仅图标与人设头像（不含行情数据）
├── scripts/                # Python 数据采集管线（可选，akshare 系）
├── skills/                 # AI 人设 Skill 包（SKILL.md + methodology + style + workflows）
├── src/
│   ├── app/                # 页面路由与 API 路由
│   ├── components/         # 业务组件；ui/ 为 shadcn 基础组件
│   ├── config/
│   │   └── dashboard.config.ts   # 站点级配置（模块开关/站点信息/导航链接）
│   ├── hooks/              # 自定义 Hooks
│   ├── lib/                # 数据层（data/report-store 读取 / types / llm / wind / db）
│   └── instrumentation.ts  # 可选事件调度器（ENABLE_EVENTS_SCHEDULER=1 启用）
├── DESIGN.md               # 设计系统（design tokens / 布局规则 / 禁忌清单）
├── next.config.ts
└── package.json
```

## 编码规范

- TypeScript `strict` 心智；优先复用当前作用域已声明的变量、函数、类型和导入。
- 禁止隐式 `any` 和 `as any`；函数参数、返回值、解构项、事件对象、`catch` 错误
  在使用前应有明确类型或先完成类型收窄，并清理未使用的变量和导入。
- next.config 中不写死绝对路径，用 `path.resolve(__dirname, ...)` / `import.meta.dirname` /
  `process.cwd()` 动态拼接。

### Hydration 防范

1. 严禁在 JSX 渲染逻辑中直接使用 `typeof window`、`Date.now()`、`Math.random()` 等
   动态数据。必须 `'use client'` + `useEffect`/`useState` 确保动态内容仅在客户端渲染；
   严禁非法 HTML 嵌套（如 `<p>` 嵌套 `<div>`）。
2. 禁止使用 `head` 标签，用 metadata API；三方资源在 `globals.css` 顶部 `@import`
   或用 next/font。

## UI 规范

- 默认采用 shadcn/ui 组件、风格和规范（`src/components/ui/`），除非用户另行指定。
- 设计语言遵循 `DESIGN.md`：Apple 式极简 + 金融数据密度；涨红跌绿（中国股市约定）；
  单色蓝强调、无卡片阴影、无装饰性渐变。

## 数据层规范

- **页面只呈现「今天」**：没有日期选择、历史归档、月报周报入口。任何"加回日期切换"的改动
  都与模板定位冲突，需先确认需求。
- **数据入口唯一**：服务端由 `src/lib/data/report-store.ts` 读 `data/reports/YYYY-MM-DD.json`
  与 `data/events/YYYY-MM-DD.json`；页面组件不得直接 `fs` 读文件或 import 静态数据。
- **契约**：以 `src/lib/types.ts` 的 `ReportData` 为准，并同步更新 `docs/data-contract.md`。
  读取失败必须返回 issues 交给 `EmptyState` 呈现，不允许抛错白屏。
- **时区**：一律用 `src/lib/date.ts` 的 `todayInShanghai()`，禁止 `new Date().toISOString()` 切片。
- **站点级定制**：模块开关、站点名、导航链接集中在 `src/config/dashboard.config.ts`，
  不要在组件里散落硬编码。

## LLM / AI 规范

- 所有 AI 路由统一走 `src/lib/llm.ts`（OpenAI 兼容，env 配置），
  禁止引入特定厂商 SDK 或在前端暴露密钥。
- AI 人设（`skills/` 目录）由 `src/lib/teacher-skills.ts` 服务端读取拼接，
  仅服务端，不下发前端；文件缺失回退内置简版人设，不阻断对话。
- `WIND_API_KEY` 等外部数据源 key 仅存于 `.env.local`，缺失时静默降级。

## 命令

```bash
pnpm dev / build / start   # 开发 / 构建 / 生产
pnpm validate              # tsc + eslint + stylelint
python3 scripts/fetch_all_akshare_data.sh   # 可选：数据采集
```
