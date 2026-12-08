# 核心资产清单（结合项目实际）

> 这份文档回答一个问题：**客户 clone 这个仓库后，实际拿到了哪些能力。**
> 每一条都对应仓库里的真实文件、真实参数、真实代码位置，不是概念描述。
> 最后两节写明「拿到后能做什么」和「现在的缺口」——后者比前者重要。

---

## 资产一：情绪温度算法

**本体**：`src/lib/temperature.ts`（773 行）+ `skills/market-sentiment-methodology/scripts/score.py`（715 行）
**说明文档**：`skills/market-sentiment-methodology/methodology/decision-rules.md`

两套实现逐参数对齐：Python 给智能体调用，TypeScript 给页面渲染。

### 六因子与权重

| 因子 | 权重 | 归一规则（-1 ~ +1） | 缺失时退化口径 |
|---|---|---|---|
| 广度 `breadth` | 25 | 中位数涨幅 ÷ 2（±2% 满分） | `(涨-跌)/(涨+跌)` |
| 涨停强度 `limitUp` | 20 | 相对 20 日均值倍数 − 1（2 倍满分、0.5 倍零分） | `(家数-30)/30` |
| 炸板率 `broken` | 15 | `(0.25 - 炸板率) / 0.25` | 剔除 |
| 连板 `board` | 20 | 最高板 `(n-3)/3` 与 2进3 晋级率 `(p-0.35)/0.35` 取平均 | 两项任一缺失则用另一项 |
| 跌停 `limitDown` | 10 | `min(-跌停/40, -大面股/150)` | 剔除 |
| 量能 `volume` | 10 | 放量 `(rel-1)/0.3` × 涨跌方向；缩量 `-0.5×(1-rel)/0.3` × 方向 | 剔除 |

**总分 = Σ(因子分 × 权重) ÷ 可用权重 × 100**，量程 -100 ~ +100。
缺失因子剔除后权重重新归一，并如实输出 `confidence = 可用权重/100`。
`confidence < 0.6` 时页面明确标注「补齐前不应作为仓位依据」。

### 六档与仓位

| 分数 | 档位 | 信号 | 基准仓位 | 操作方式 |
|---|---|---|---|---|
| ≥ 60 | 过热 | 减仓 | 1.5 成 | 只减不加，兑现为主 |
| 35 ~ 60 | 活跃 | 积极 | 6.5 成 | 围绕主线做，容忍波动 |
| 10 ~ 35 | 正常 | 中性 | 5.0 成 | 结构性机会，择优参与 |
| -15 ~ 10 | 偏冷 | 谨慎 | 3.0 成 | 只做低吸，不追高 |
| -40 ~ -15 | 次冰 | 防守 | 2.0 成 | 等企稳信号，不抄底 |
| < -40 | 深冰 | 观望 | 1.0 成 | 风险偏好极低，以观望为主 |

### 相位、动量、分位

- 相位阈值：`PHASE_DELTA = 8`、`PHASE_HOT = 60`、`PHASE_COLD = -40`
- 判定：温度 ≥60 且动量 ≤0 → 见顶；≤ -40 且动量 ≥0 → 见底；动量 ≥ +8 → 升温；≤ -8 → 降温；其余震荡
- 相位对仓位修正：升温 +1 成、见底 +1 成、震荡 0、降温 -1 成、见顶 -2 成，最终夹在 0 ~ 10 成
- 历史分位：至少 `PERCENTILE_MIN_SAMPLES = 20` 个交易日才计算，不足时返回 `available: false` 并说明原因

### 保留的 v1 基线

四因子（涨跌比 45 / 涨停 30 / 跌停 30 / 连板 20，量程 -80 ~ +100），仅用于与 v2 对照差异来源，页面主口径已是 v2。

### 数值一致性保障

`tests/crosscheck.ts` 用 9 组用例校验 TS 与 Python 输出一致，覆盖六档 + 三种缺失场景。
已知陷阱已修：Python `round()` 是银行家舍入、TS 是四舍五入，`score.py` 的 `round1` 改为显式 half-up。

---

## 资产二：主线识别与阶段判断

**本体**：`score.py` 的 `score_sectors` / `stage_of` / `action_for`
**说明文档**：`decision-rules.md` 第四节

### 四维打分

| 维度 | 权重 | 归一规则 |
|---|---|---|
| 当日涨幅 | 0.30 | `涨跌幅 ÷ 3`（±3% 满分） |
| 连板聚集度 | 0.30 | `该板块涨停数 / 全市场涨停数 ÷ 0.25` |
| 主力净流入 | 0.25 | `净流入 ÷ 50 亿` |
| 持续天数 | 0.15 | `连续天数 ÷ 3` |

**分类**：≥ 50 主线、20 ~ 50 支线、< 20 噪音。

### 阶段判定（当日截面，启发式）

| 条件 | 阶段 |
|---|---|
| 涨幅 ≤ 0 且 持续 ≥ 2 天 且 资金净流出 | 退潮 |
| 涨幅 ≥ 3% 或 60 日乖离 ≥ 8% | 高潮 |
| 持续 ≤ 1 天 且 连板聚集度 ≥ 0.4 | 启动 |
| 持续 ≥ 2 天 且 连板聚集度 ≥ 0.25 | 发酵 |
| 其余 | 观察 |

### 操作建议（先看分类，再看阶段）

| 分类 | 建议 |
|---|---|
| 噪音 | 不参与，等信号（无论什么阶段） |
| 支线 | 小仓位跟随，不做核心仓 |
| 主线 · 启动 | 可小仓位试错，验证承接 |
| 主线 · 发酵 | 主线确认，围绕核心股参与 |
| 主线 · 高潮 | 不追高，只减不加 |
| 主线 · 退潮 | 离场，不抄底 |

---

## 资产三：日报信息架构

**本体**：`src/components/report/*`、`src/components/toc-sidebar.tsx`、`src/components/top-bar.tsx`
**设计系统**：`DESIGN.md`　**数据契约**：`src/lib/types.ts`（352 行）+ `docs/data-contract.md`

### 导航结构

- 顶栏两视图：**今日日报** / **今日事件**（只呈现当天，无日期切换、无历史归档）
- 左侧 TOC：7 项分 4 组——情绪（市场情绪温度 / 催化因素 / 连板梯队）、数据（板块解析）、策略（交易信号）、观点（机构观点 / 避雷提醒）
- 底部：AI 双师入口卡片 + 对话弹窗 + 「今日笔记」入口 + 导出工具箱

### 八个渲染区（`report-viewer.tsx`）

| 区段 id | 内容 | 组件 |
|---|---|---|
| `sec-temperature` | 情绪温度总览 | `page-overview` |
| `sec-catalysts` | 催化因素 | `page-overview` |
| `sec-ladder` | 连板梯队 | `page-overview` |
| `sec-signals` | 交易信号 | `page-strategy` |
| `sec-intraday` | 板块解析 | `page-analysis` |
| `sec-institutional` | 机构观点（可选） | `institutional-views` |
| `sec-global-events` | 全球市场热点 | `global-market-events` |
| `sec-risk-warnings` | 避雷提醒（可选） | 内联 |

顺序即阅读优先级：先情绪定调 → 再看催化与梯队 → 然后策略与数据 → 最后观点与风险。

### 设计规则（`DESIGN.md`）

Apple 式极简 + 金融数据密度；涨红跌绿（中国市场约定）；单色蓝强调；无卡片阴影、无装饰性渐变；深浅双模式 token 独立。

### 数据契约

- `ReportData` 是唯一结构，`docs/data-contract.md` 同步维护字段表
- 20 项必填字段：`date / dateLabel / weekday / mainTitle / subtitle / ladder / catalysts / overseas / metrics / movingAverages / factors / alerts / followUp / strategies / directions / scores / signal / charts / maView / qianView`
- **客观字段由脚本自动填，判断字段留 `__TODO__`**：8 处——`mainTitle / subtitle / factors / followUp / catalysts / overseas / strategies / directions / maView / qianView`（含嵌套项）
- 读取失败返回 `issues` 交给 `EmptyState`，不允许抛错白屏

---

## 资产四：双师人设

**本体**：`skills/trend-leader-perspective/`（马老师，1762 行 md）、`skills/qian-duoduo-perspective/`（钱多多，2155 行 md）、`skills/combined-advisor/`（双师融合，76 行）
**注册表**：`src/config/personas.config.ts`（181 行，纯数据）
**加载器**：`src/lib/teacher-skills.ts`（127 行，只读文件、拼接、缓存，不含任何人设文本）

### 每个人设有两套提示词

| 人设 | `perspective`（视角包，结构化） | `distilled`（蒸馏版 v3.0） | 默认 |
|---|---|---|---|
| 马老师 | SKILL 239 + style 217 + methodology 533 + workflows 156 | `prompts/distilled-v3.md` 539 行 | distilled |
| 钱多多 | SKILL 637 + style 199 + methodology 498 + workflows 253 | `prompts/distilled-v3.md` 489 行 | distilled |

蒸馏版是从 511 篇笔记蒸馏出的单文件提示词，风格最厚；视角包结构清晰、可维护。两者都注册，改 `defaultPromptSet` 一行即可切换，API 也接受 `promptSet` 参数临时覆盖。

### 资产分层

- `style/expression-dna.md` —— 表达风格 DNA
- `style/anti-ai-rules.md` —— 反 AI 腔规则
- `methodology/investment-framework.md` / `decision-heuristics.md` / `trading-toolkit.md` / `industry-analysis.md` —— 分析框架与决策启发式
- `workflows/analysis-workflow.md` / `evening-review.md` / `quality-check.md` / `copywriting-workflow.md` —— 作业流程
- `prompts/debate-bull.md` / `debate-bear.md` —— 多空辩论立场

### 注入方式

`loadPersonaSystemPrompt()` 拼装三段：**人设资产** + **补充约定**（第一人称、Markdown 格式、不预测涨跌、不给操作指令、引用 Wind 数字须一致、不构成投资建议）+ **三重审查前置约束**。文件全部缺失时回退注册表里的 `fallbackPrompt`，对话不中断。

### 加一个人设

1. `skills/<目录>/` 放 md
2. `personas.config.ts` 加一条（id / name / dir / promptSets / fallbackPrompt / 头像 / side / 文案）
3. `npx tsx tests/personas-smoke.ts` 验证路径

不用改组件、路由、类型。`side` 支持 `bull` / `bear` / `neutral` 三套卡片配色，`hidden: true` 可只供 API 调用不展示。

---

## 资产五：AI 内容三重审查

**本体**：`skills/finance-fact-checker/`（823 行）、`skills/compliance-review/`（853 行）、`skills/hallucination-guard/`（657 行）、`skills/qian-advisor-pipeline/`（1954 行）
**执行器**：`src/lib/review-skills.ts`（236 行）

### 第一重：金融错误纠正器

8 类错误扫描——概念错误、因果关系错误、财务计算错误、估值逻辑错误、时间逻辑错误、市场机制错误、数据解释错误、绝对化表述。
配套 `references/error-taxonomy.md`（256 行分类标准）+ `references/correction-examples.md`（436 行改写范例）。
原则：只改错误不改风格；无法确证标「⚠️ 待核实」，不强行修改。

### 第二重：投顾合规审查

- **四维度**：个股推荐风险（R1.1–R1.5）、收益承诺（R2.1–R2.7）、诱导交易（R3.1–R3.7）、风险揭示不足（R4.1–R4.6）
- **四层规则**：🔴 监管层（法规明文禁止，必须删改）/ 🟠 平台层 / 🟡 公司层 / 🟢 AI 输出层
- **语义理解而非关键词匹配**：识别「买入」→「可以布局」→「值得关注」这类变异表述
- 配套 `references/compliance-rules.md`（384 行）+ `references/alternative-phrasing.md`（250 行合规改写）

### 第三重：幻觉防护

- **四类幻觉标记**：`DATA_UNVERIFIED` / `DATA_CONTRADICTED`、`REGULATION_UNVERIFIED`、`SOURCE_FABRICATION`、`TIME_HALLUCINATION`
- **5 级断言强度**：L5 确定性断言（需铁证，无证强制降 L3）→ L4 高置信判断（预测性内容上限）→ L3 有条件判断 → L2 推测 → L1 存疑
- 三条铁律：不知道不允许猜；无法验证则降低断言强度；没有来源禁止伪造来源
- 配套 `references/assertion-levels.md`（186 行）+ `references/verification-checklist.md`（152 行）

### 运行时链路（`/api/ai-chat`）

```
用户问题 + 人设 system prompt + Wind 当日客观盘面 + 历史对话
  ↓  ① 生成初稿（缓冲，不下发前端）
  ↓  ② 三重审查（独立 system prompt + 审查 messages）
  ↓  ③ 按「审查摘要 + <<<FINAL>>> + 终稿」协议解析
  ↓  只把终稿送进气泡，附审查摘要
```

- 默认注入 3 个 `SKILL.md` + `assertion-levels.md`，约 46KB 上下文
- `REVIEW_SKILL_DEEP=1` 追加 4 个完整规则库，约 +60KB，更准但更贵
- `AI_CHAT_REVIEW=0` 关闭审查
- **解析失败或审查报错时回退初稿**，前端标注「三重审查未生效」，不阻断对话
- `GUARD_PROMPT`（4 条硬约束）随人设提示词一起注入，让初稿就少违规

### 总控 Skill

`skills/qian-advisor-pipeline/`：意图路由（盘面分析 / 短视频文案 / 教学长口播）+ 三套 persona 生成模板 + 三份审查指南，用于脱离本项目单独做投顾内容生产。

---

## 资产六：日报生产管线

**本体**：`skills/market-sentiment-methodology/scripts/`

| 脚本 | 行数 | 作用 |
|---|---|---|
| `fetch_snapshot.py` | 601 | akshare 全量取数，字段级容错，内置限流跳过 |
| `score.py` | 715 | 温度 v2、动量、分位、相位、主线打分、仓位映射、结论合成、warnings |
| `build_report.py` | 649 | snapshot → `ReportData` 骨架；`build` 生成、`check` 验收 |
| `backtest.py` | 454+ | `collect` 逐日累积（含当日广度）、`import` 导入外部 CSV、`run` 回测 |
| `calibrate.py` | 176 | akshare 升级后查接口是否存在、真实列名是什么 |

### 取数覆盖

`stock_market_activity_legu`（涨跌家数）、`stock_zh_a_spot_em`（全市场快照）、`stock_zt_pool_em`（涨停池）、跌停/炸板池计数、`index_zh_daily_em`（指数日线）、`stock_fund_flow_market_em`（大盘资金）、`stock_board_industry_name_em` + `stock_fund_flow_sector_rank_em`（板块涨幅与资金流）。

### 半自动生成器的设计

- 客观字段（日期、ladder 股票名、metrics、均线、alerts、charts、scores、signal）**脚本自动填**
- 判断字段留 `__TODO__`，由智能体解读填写
- `check` 是独立子命令，检查**已填写文件**的三件事：20 项必填齐全、无 `__TODO__` 残留、判断字段内容不过短
- 明确写进文档：`check` 只查结构不查内容，内容质量靠三重审查

### 手工兜底

`templates/manual-input.json` —— 不装 akshare 也能出日报。

---

## 资产七：工程底座

| 能力 | 位置 | 说明 |
|---|---|---|
| 站点级配置 | `src/config/dashboard.config.ts`（57 行） | 站点名、导出前缀、免责声明、导航链接、`features` 模块开关 |
| 人设注册表 | `src/config/personas.config.ts`（181 行） | 有哪些老师、读哪些文件、长什么样 |
| 数据入口唯一 | `src/lib/data/report-store.ts`（200 行） | 服务端读 `data/reports/YYYY-MM-DD.json` 与 `data/events/YYYY-MM-DD.json`；页面不得直接 `fs` 读文件 |
| 时区铁律 | `src/lib/date.ts`（65 行） | 一律 `todayInShanghai()`，禁止 `new Date().toISOString()` 切片 |
| LLM 统一出口 | `src/lib/llm.ts`（191 行） | OpenAI 兼容，`stream()` + `complete()`；无厂商 SDK、密钥不下发前端 |
| Wind 行情 | `src/lib/wind.ts`（346 行） | Wind 官方 MCP（JSON-RPC），`WIND_API_KEY` 缺失静默降级 |
| 事件调度 | `src/lib/daily-events-scheduler.ts` | 每日 18:00 抓当日事件，启动自检补跑，`ENABLE_EVENTS_SCHEDULER=1` 启用 |
| 自检 | `tests/` | `crosscheck.ts`（TS/Python 数值一致，12 组）、`review-smoke.ts`（审查层离线自检）、`personas-smoke.ts`（人设路径自检）、`ai-chat-e2e-mock.ts`（AI 对话全链路端到端，27 项） |

---

## 客户拿到后能做什么

1. **发一段 prompt 给自己的智能体**，智能体 clone 仓库、装环境、取数、打分、生成日报 JSON、填判断字段、过三重审查、启动页面 —— 全流程有文档约束（`docs/quickstart-prompt.md`、`docs/agent-setup.md`）
2. **直接用温度算法**：`score.py` 可独立调用，输出温度、档位、置信度、相位、主线、仓位、warnings
3. **直接用双师人设**：`skills/*/prompts/distilled-v3.md` 单文件即可塞进任何 LLM
4. **直接用三重审查**：`skills/` 下 4 个 Skill 与本项目解耦，可挂到任意内容生产链路
5. **换人设 / 加人设**：丢目录 + 加一条配置
6. **换数据源**：`templates/manual-input.json` 手工填数，或改 `fetch_snapshot.py` 的字段映射
7. **改规则不改代码**：温度参数改 `temperature.ts` + `score.py` 两处；审查规则、人设、判断表只改 md

---

## 现在的缺口（先看这节再信上面的能力）

### 方法论层面

1. **六档阈值、主线阈值、各因子归一系数全部是经验初始值，未经历史回测校准。** 后果：档位可能系统性偏热或偏冷，仓位建议跟着偏差。
   → **已提供校准路径**：`backtest.py import` 接受外部 CSV（同花顺/Choice/聚源），
   能一次拿到 60+ 交易日的完整口径（含广度）。模板见 `data/external-history.template.csv`。
   **阈值本身仍未校准** —— 这需要真实数据，不是代码能补的。
2. **回测样本不足**：`backtest.py collect` 最多拿到 30 个交易日（涨跌停池只有最近 30 天）；
   历史涨跌家数无 akshare 数据源 → 现在 `collect` 会额外采当日广度，**每天跑一次即可逐日累积**。
   一次补齐仍需 `import` 外部 CSV。
3. **`streakDays` 长期为空** → **已解决**。`fetch_snapshot.py` 把每天的 `sectorLimitUp` 写进
   `data/limit-cache.json`，用 `compute_sector_streaks` 算「板块连续多少个交易日有涨停」。
   首次运行必然为空，次日再跑即可用。
   ⚠️ 定义是「连续有涨停的天数」，不是「连续上涨天数」—— 后者需要板块涨幅历史，仍无数据源。
4. **晋级率只算 2进3** → **部分解决**。三级（2进3/3进4/4进5）现在都会算出来放进 `relay.rates`，
   断层时给警告；但**只有 2进3 参与温度**（`BOARD_PROMO_ENABLED`），避免在未校准阈值上再叠未校准零轴。
   5进6 因连板分布把 6 板以上合并成 `"6+"` 桶，**永远算不出**。
5. **零轴偏冷是有意设计**：v2 的「正常」档是 +10 ~ +35，0° 落在「偏冷」。若期望「中性日显示正常」需把 `LEVELS_V2` 整体下移约 10 点——但阈值未回测，不要凭感觉改。
6. **只适用于震荡与趋势市**：政策驱动单日暴涨暴跌、流动性枯竭、极端缩量阴跌、新股次新主导、指数与个股严重背离 —— 五类场景下失效（详见 `boundaries.md` 第三节）。
   → **其中四类已做成运行时警告**（`score.py` 的 `detect_regime_risks`）。
   第五类「新股/次新主导」需要板块口径，snapshot 里没有，仍靠人工判断。

### 审查层面

7. **已删除 `finance-knowledge-base`（29 个金融概念标准答库）。** 后果：涉及概念定义、公式的表述没有标准答案可对照，只能按 8 类错误扫描并标「待核实」，**判不出对错**。合规与幻觉两层不受影响。要恢复可从 `Kafka-Oreo/qian-advisor-workflow` 取回。

### 验证层面

8. **LLM 链路已闭环**：`tests/ai-chat-e2e-mock.ts` 起本地假 OpenAI 兼容服务，
   27 项断言覆盖正常两段式、审查不按协议输出、审查输出像报告（回退初稿）、
   审查上游 500、初稿为空、关闭审查、参数校验。**不需要 key、不联网。**
   仍需实机验证的只剩「真实模型的审查质量」—— mock 验证的是链路，不是模型判断力。
9. **`/api/chat` 与 `/api/chat/debate` 仍无前端调用方**，仅作为 API 存在（已接注册表，人设资产已迁出，但界面没接）。

### 交付层面

10. **当前工作区有未提交改动**：远端 `findashboard-kit` 仍停在 `bde71af`。
