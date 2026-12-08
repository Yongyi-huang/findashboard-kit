# skills/ —— 能力包索引

这个目录是本仓库的**核心资产**，不是参考资料。
日报页面只是这些能力的展示壳；真正值钱的是这里的算法、规则、阈值、人设和审查标准。

## 一、方法论（怎么算）

| 目录 | 能力 | 入口 |
|---|---|---|
| `market-sentiment-methodology/` | 六因子情绪温度、情绪相位、主线识别、仓位映射；含取数与打分脚本 | `SKILL.md` |
| | 关键文件：`scripts/score.py`（规则内核）、`methodology/decision-rules.md`（if-then 判断表）、`boundaries.md`（**失效边界，先读再信结论**） | |

## 二、人设（怎么说）

| 目录 | 能力 | 资产 |
|---|---|---|
| `trend-leader-perspective/` | 马老师：龙头战法、打板、连板梯队、情绪周期 | 视角包 8 文件 + `prompts/distilled-v3.md`（511 篇笔记蒸馏）+ `prompts/debate-bull.md`（辩论多头立场） |
| `qian-duoduo-perspective/` | 钱多多：趋势跟踪、资金面、风控与仓位 | 视角包 7 文件 + `prompts/distilled-v3.md` + `prompts/debate-bear.md`（辩论空头立场） |
| `combined-advisor/` | 双师融合框架（仅 API 调用，不在卡片区展示） | `SKILL.md` |

**每个人有两套提示词资产**，都注册在 `src/config/personas.config.ts`：

- `perspective` —— 视角包：`SKILL.md` + `style/` + `methodology/` + `workflows/`，结构化、可维护
- `distilled` —— 蒸馏版 v3.0：单文件长 prompt，表达风格最完整

用哪一套由注册表的 `defaultPromptSet` 决定（当前两位都默认 `distilled`）；
API 可用 `promptSet` 参数临时覆盖。

### 怎么用 / 换 / 加

**用**：装好项目即生效。首页「AI 投顾助手」卡片由注册表渲染，
`/api/ai-chat` 按注册表从 `skills/` 读人设，服务端拼接，不下发前端。

**换内容**：直接改 `skills/<dir>/` 下的 md。改完重启 `pnpm dev` 生效，不用改代码。

**加自己的老师**：

1. 在 `skills/` 下建目录，至少放一个 `SKILL.md`（可再分 `style/` `methodology/` 等）
2. 在 `src/config/personas.config.ts` 加一条 `PersonaConfig`：
   `id` / `name` / `title` / `dir` / `promptSets` / `fallbackPrompt` / 头像 / `side` / 文案
3. 跑 `npx tsx tests/personas-smoke.ts` 确认文件路径没写错

`side` 选 `bull` / `bear` / `neutral` 决定卡片配色；`noteTemplate` 不填则没有 `/ai/<id>` 笔记页。
**不用改任何组件、路由或类型。**

## 三、三重审查（说得对吗、合规吗、有没有编）

来自 [qian-advisor-workflow](https://github.com/Kafka-Oreo/qian-advisor-workflow)，四个 Skill 可独立使用，也可串联：

| 目录 | 职责 | 规模 |
|---|---|---|
| `qian-advisor-pipeline/` | 总控：意图路由、Persona 初稿、串联三重审查、输出协议 | 8 文件 |
| `finance-fact-checker/` | 金融错误纠正器：8 类错误（概念/因果/计算/估值/时间/机制/数据解释/绝对化） | 4 文件 |
| `compliance-review/` | 投顾合规审查：四维度 + 四层规则（监管/平台/公司/AI）+ 35 组违规合规对照 | 4 文件 |
| `hallucination-guard/` | 幻觉防护：四类幻觉标记 + 5 级断言强度校准 | 4 文件 |

**上游还有一层 `finance-knowledge-base`（29 个金融概念标准答案），本仓库刻意不带。**
后果：涉及概念定义、公式的表述没有标准答案可对照，只能按 8 类错误扫描，
无法确证的标「待核实」。需要时从上游仓库单独取用。

**两个使用场景**：

1. **AI 对话**：`src/lib/review-skills.ts` 服务端加载三个审查 Skill，
   `/api/ai-chat` 走「生成初稿 → 三重审查 → 输出终稿」。`AI_CHAT_REVIEW=0` 可关闭。
2. **日报判断字段**：智能体写完 `data/reports/*.json` 的判断字段后，按
   `docs/agent-setup.md` 第三节第 ⑤ 步自查。

## 改规则改哪里

**改 md，不要改 TS。** 审查规则、人设、方法论判断表都在本目录的 md 里；
TS/Python 只是加载器和执行器。改完：

- 审查 / 人设 md → 无需重新构建，重启 `pnpm dev` 即生效（服务端按请求读取并缓存）
- 人设**清单**（有谁、读哪些文件）→ 改 `src/config/personas.config.ts`
- 温度参数 → 必须同时改 `src/lib/temperature.ts` 与 `scripts/score.py`，并重跑 `npx tsx tests/crosscheck.ts`

改完跑自检：

```bash
npx tsx tests/personas-smoke.ts   # 人设注册表与加载器
npx tsx tests/review-smoke.ts    # 三重审查加载器
```

## 授权

各 Skill 包为独立授权作品（MIT, © Kafka-Oreo），保留其原 LICENSE。
