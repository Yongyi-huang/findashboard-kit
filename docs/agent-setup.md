# 智能体搭建指南

这份文档写给**智能体**，也写给第一次接触这个仓库的人。
目标是让「clone → 装环境 → 出第一份日报」这条路一次走通。

**这里写的每一条都是实测结论，不是推测。** 遇到问题先查这一页。

---

## 一、环境要求（硬性）

| 项 | 要求 | 不满足会怎样 |
|---|---|---|
| Node | ≥ 20 | Next.js 16 起不来 |
| pnpm | ≥ 9 | **`npm install` 会被 `preinstall: npx only-allow pnpm` 直接拒绝** |
| Python | ≥ 3.10 | `score.py` 用了 `X \| None` 类型语法 |
| akshare | 1.20.x | 接口名随版本变，旧版接口已被移除 |
| pandas | 任意 | akshare 依赖 |

### pnpm 必须先装

```bash
npm install -g pnpm        # 或 corepack enable && corepack prepare pnpm@latest --activate
pnpm --version             # 确认 ≥ 9
```

**不要用 `npm install` 或 `yarn`**——`package.json` 的 `preinstall` 钩子会失败退出。

### Python 环境：注意装到哪个解释器

这是最容易卡住的一步。**`python3` 和 `pip` 可能指向不同解释器**，装了却 import 不到。

```bash
# 先确认装到哪
python3 -c "import akshare; print(akshare.__version__)"
# 如果报 ModuleNotFoundError，说明 pip 装到了别的解释器
python3 -m pip install akshare pandas    # 用 -m pip 绑定到同一个解释器
```

Windows 上如果装了多个 Python，用 `py -0p` 列出所有解释器，或直接用绝对路径调用。

---

## 二、搭建步骤

```bash
# 1. 装依赖
pnpm install

# 2. 验证环境（不需要 akshare、不需要网络）
python3 skills/market-sentiment-methodology/tests/test_pipeline.py
python3 skills/market-sentiment-methodology/tests/test_build_report.py

# 3. 确认页面能起
pnpm dev        # http://localhost:3000，首屏是空态引导（正常）
```

首屏显示「今日日报尚未就绪」是**预期行为**——仓库不内置任何行情数据。

---

## 三、每天怎么生产一份日报

### 一条命令跑完 ①②③⑥

```bash
bash scripts/daily_report.sh              # 当天
bash scripts/daily_report.sh 20261207     # 指定日期
bash scripts/daily_report.sh 20261207 --merge manual.json   # 手工补数
bash scripts/daily_report.sh --check      # 只验收已有日报
```

它依次跑取数 → 打分 → 生成骨架 → 验收，产出 `data/reports/<YYYY-MM-DD>.json`。
**中间产物不需要你手动管理**，脚本用临时目录，用完即删。

### 手动分步（想看每步输出时用）

```
① 取数    python3 skills/market-sentiment-methodology/scripts/fetch_snapshot.py \
              --date 20261207 --out snap.json
② 打分    python3 skills/market-sentiment-methodology/scripts/score.py snap.json --text
③ 生成    python3 skills/market-sentiment-methodology/scripts/build_report.py build snap.json
④ 撰写    打开 data/reports/2026-12-07.json，把所有 __TODO__ 换成真实内容
⑤ 审查    按 skills/ 下三重审查 Skill 逐条审判断字段（见下）
⑥ 验收    python3 skills/market-sentiment-methodology/scripts/build_report.py check \
              data/reports/2026-12-07.json
⑦ 刷新    浏览器刷新即可，不需要重新构建
```

**第 ⑥ 步必须通过**（退出码 0）。它检查三件事：
20 项必填字段齐全、无 `__TODO__` 残留、判断字段内容不过短。

### 自动化

```bash
bash scripts/setup_cron.sh              # cron：交易日 17:15 自动跑
bash scripts/start_scheduler.sh --once  # 前台立刻跑一次
bash scripts/start_scheduler.sh --time 16:30   # 前台常驻，每天定点
curl -X POST localhost:3000/api/update-report -H "Content-Type: application/json" -d '{}'
```

> 这四个入口原先全是坏的：`start_scheduler.sh` 指向不存在的 `python/task.py`，
> `setup_cron.sh` 指向不存在的 `auto_update_daily_report.py`，
> `setup_cron_events.sh` 指向不存在的 `fetch_all_daily_events.sh`，
> `POST /api/update-report` 恒返回 400。**现已全部修好并加了「目标脚本必须存在」的前置检查。**

### 第 ④ 步是唯一需要判断的环节

生成器填好 12 个客观字段（数字全部算好），留 8 个判断字段为 `__TODO__`：

| 字段 | 要写什么 |
|---|---|
| `mainTitle` / `subtitle` | 主副标题，一句话概括当天 |
| `factors` | 影响因子，`impact` 取 `high` / `med` / `low` |
| `followUp` | 后续关注点，每条一句 |
| `catalysts` / `overseas` | 催化因素 / 海外动态，`{ text, highlight?, emoji? }` |
| `strategies` | 策略块，`type` 取 `ma` / `qian` |
| `directions` | 方向块，`type` 取 `green` / `red` / `yellow` |
| `maView` / `qianView` | 两位分析师观点，`{ title, body }`，`body` 支持 HTML |

**写作依据**：`score.py --text` 的输出（温度、相位、主线、仓位、触发与失效条件）
和 `methodology/decision-rules.md` 的 if-then 判断表。

**不许编数字**：所有数字必须来自 `score.py` 的输出或 snapshot。判断字段是「解读」，
不是「数据源」。

### 第 ⑤ 步：判断字段必须过三重审查

`check` 只查结构，**不查内容对错**。判断字段是给人看的投资内容，写完必须自己过一遍审查，
规则全部在 `skills/` 下，读完再改：

| 顺序 | 读什么 | 审什么 | 硬要求 |
|---|---|---|---|
| 1 | `skills/finance-fact-checker/SKILL.md`（+ `references/error-taxonomy.md`） | 8 类错误：概念 / 因果 / 计算 / 估值 / 时间 / 机制 / 数据解释 / 绝对化 | 事实错误必须改；看多看空是观点，保留 |
| 2 | `skills/compliance-review/SKILL.md`（+ `references/compliance-rules.md`、`alternative-phrasing.md`） | 个股推荐 / 收益承诺 / 诱导交易 / 风险揭示不足 | **监管层违规零容忍，必须改写** |
| 3 | `skills/hallucination-guard/SKILL.md`（+ `references/assertion-levels.md`） | 虚构数据 / 虚构政策 / 虚构机构观点 / 时间幻觉 | 无法验证就降级断言强度，禁止编来源 |

需要核对金融概念定义时，本仓库**没有标准答库**（`finance-knowledge-base` 已移除）。
按通行定义与 A 股制度自查，无法确证的标「待核实」，不要编造定义当依据。
确实需要时从 `https://github.com/Kafka-Oreo/qian-advisor-workflow` 单独取用。

**日报场景的三条特别提醒**：

1. `strategies` / `directions` / `followUp` 最容易写成操作指令。
   「关注 XX 板块」可以，「低吸 XX」「XX 跌下来就加仓」不行——那是买卖建议。
2. `maView` / `qianView` 引用机构观点时，**没有研报名和日期就不要写机构名**，改「市场有观点认为」。
3. 所有数字必须能回溯到 `score.py` 输出或 snapshot；写「约」「左右」时也要能对上量级。

审查发现问题就改 JSON，改完重跑第 ⑥ 步。**不要为了过 check 而放过内容问题**——
check 只保证结构完整。

### 不装 Python 也能用

填 `skills/market-sentiment-methodology/templates/manual-input.json`，
从行情软件抄几个关键数字，然后跑 `score.py`（纯标准库，不需要 akshare）。

---

## 四、数据源限制（实测，akshare 1.20.70）

**这一节是本仓库最容易踩坑的地方。全部实测过。**

| 限制 | 实测表现 | 应对 |
|---|---|---|
| **涨跌停池只有最近 30 个交易日** | 取更早日期抛 `ValueError: 跌停股池只能获取最近 30 个交易日的数据` | 每天跑一次累积缓存；更长历史需换数据源 |
| **涨跌家数只有当日，且盘中不完整** | `stock_market_activity_legu()` 无日期参数，「统计日期」是盘中时间戳（如 11:30） | **收盘后（15:00 之后）再取数**，盘中数字不可用于正式日报 |
| **历史涨跌家数无任何数据源** | akshare 无历史接口；Wind EDB 搜「上涨家数/下跌家数/涨停家数」均无结果 | 见下方「补齐历史数据的三条路」 |
| **东方财富接口极易限流** | 连续调用约 5 次触发 `Push2RateLimitError`；首次约 5 分钟恢复，反复触发 40 分钟以上 | 每次调用间隔 ≥2.5s；**触发后立即停止，不要重试** |
| **接口名随版本变** | 旧版 `stock_zh_index_daily`、`stock_sector_fund_flow_rank`、`stock_market_fund_flow` 在 1.20.70 已移除 | 跑 `scripts/calibrate.py` 查当前可用接口与真实列名 |
| **接口存在 ≠ 字段名正确** | `hasattr(ak, name)` 通过，但列名可能与预期不同 | 首次使用必须对照行情软件核对数字 |

### 补齐历史数据的三条路（校准阈值必读）

阈值没校准之前，六档划分只是经验值。校准需要 60 个交易日以上的数据，按推荐顺序：

**① 导入外部 CSV（唯一能一次拿到完整口径的办法）**

从同花顺 / Choice / 聚源导出历史数据，按
`skills/market-sentiment-methodology/data/external-history.template.csv` 的列名整理，然后：

```bash
python3 skills/market-sentiment-methodology/scripts/backtest.py import history.csv
python3 skills/market-sentiment-methodology/scripts/backtest.py run --text
```

表头宽容：中英文、带单位括号都能识别；成交额是元还是亿元自动判断；
连板分布支持 JSON 或 `1:31;2:12` 两种写法。缺失字段保持缺失，**不会编造 0**。

**② 每天跑一次 collect（逐日累积）**

```bash
python3 skills/market-sentiment-methodology/scripts/backtest.py collect
```

`collect` 现在会额外采当日广度（涨跌家数 / 中位数涨幅 / 大面股），
所以每天跑一次就能累积出广度历史。**注意：只有「今天」能取到广度**，历史日期取不到。

**③ 都不做** → 广度因子缺失，置信度上限 75%，回测结论对广度因子不成立。
`run` 的 `meta.constraints` 会如实写明当前是哪种情况。

### 晋级率与板块持续天数会自动补齐

`fetch_snapshot.py` 现在会把每天的结构写进 `data/limit-cache.json`，
并用它算两样以前长期为空的东西：

- **三级晋级率**（2进3 / 3进4 / 4进5）—— 需要缓存里有前一交易日
- **`sectors[].streakDays`** —— 板块连续多少个交易日有涨停

**首次运行必然缺失，次日再跑即可自动补齐。** 只有 2进3 参与温度计算，
原因见 `methodology/decision-rules.md`。

### 限流了怎么办

1. **立刻停止调用**，不要重试——重试会延长封禁时间。
2. 等 5-40 分钟。
3. `fetch_snapshot.py` 已内置字段级容错：单个接口失败不影响其他字段，
   失败项会记入 `meta.missing`，对应因子被剔除并降低 `confidence`。

### 置信度低于 60% 不要用于仓位决策

缺因子时 `score.py` 会剔除该因子并重新归一，同时降低 `confidence`。
`confidence < 0.6` 时 `warnings` 会明说「补齐前不应作为仓位依据」。
**这句话要当真。**

---

## 五、校验命令

```bash
pnpm validate                    # tsc + eslint + stylelint
npx tsx tests/crosscheck.ts      # TS 与 Python 温度数值一致性（12 组）
npx tsx tests/personas-smoke.ts  # 人设注册表与加载器（离线）
npx tsx tests/review-smoke.ts    # 三重审查加载器自检（离线，无需 LLM）
npx tsx tests/ai-chat-e2e-mock.ts  # AI 对话全链路端到端（起本地假 LLM，无需 key）
python3 skills/market-sentiment-methodology/tests/test_pipeline.py       # 打分内核
python3 skills/market-sentiment-methodology/tests/test_build_report.py   # 生成器
python3 skills/market-sentiment-methodology/tests/test_backtest_import.py  # 回测导入
```

`tests/crosscheck.ts` 是**两份实现的一致性保证**：`src/lib/temperature.ts`（页面）
和 `scripts/score.py`（方法论包）必须算出完全相同的温度。
改任何参数都要同时改两处并重跑这个校验。

`tests/ai-chat-e2e-mock.ts` 覆盖 AI 对话全链路：正常两段式、审查不按协议输出、
审查上游 500、审查输出像报告（回退初稿）、初稿为空、关闭审查、参数校验。
**不需要 LLM key、不联网** —— 它在本地起一个假 OpenAI 兼容服务。

---

## 六、可选：AI 能力

复制 `.env.example` 为 `.env.local`，按需填写：

| 变量 | 作用 | 不配会怎样 |
|---|---|---|
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | AI 投顾对话（任意 OpenAI 兼容接口） | AI 路由返回友好提示，其余功能不受影响 |
| `LLM_REVIEW_MODEL` | 三重审查用的模型。审查是判断题，建议配比生成更强的 | 回退 `LLM_MODEL` |
| `WIND_API_KEY` | AI 对话注入当日客观盘面 | 静默降级 |
| `ENABLE_EVENTS_SCHEDULER` | 每日 05:00 自动抓事件 | 不启用 |
| `AI_CHAT_REVIEW` | 设为 `0` 关闭生成后三重审查 | 默认开启 |
| `REVIEW_SKILL_DEEP` | 设为 `1` 审查时加载完整规则库 | 默认只加载 SKILL.md |

**纯静态看板模式下全部留空即可运行。**

### AI 对话的三重审查链路
`/api/ai-chat` 默认走「生成初稿 → 三重审查 → 输出终稿」：

1. 人设 system prompt 末尾已注入前置约束（`GUARD_PROMPT`），让初稿就尽量不违规；
2. 初稿生成后不直接下发，交给审查模型依次过知识校验、合规、幻觉防护；
3. 审查模型按 `<<<FINAL>>>` 协议返回「审查摘要 + 终稿」，只有终稿进聊天气泡；
4. 审查调用失败时退回初稿，气泡下标注「三重审查未生效」——**不阻断对话**。

规则由 `src/lib/review-skills.ts` 在服务端从 `skills/` 读取并缓存，不下发前端；
Skill 文件全部缺失时回退到内置精简规则。

改审查规则请直接改 `skills/` 下的 md，不要改 TS —— 那是能力本体。

### 人设：装好就能用，也可以换、可以加

人设资产全在 `skills/`，「有谁、读哪些文件」在 `src/config/personas.config.ts`。
加载器 `src/lib/teacher-skills.ts` 只按注册表读文件，不含任何人设内容。

| id | 人设 | 资产目录 | 默认用哪套 |
|---|---|---|---|
| `ma` | 马老师 | `skills/trend-leader-perspective/` | `distilled`（蒸馏版 v3.0） |
| `qianduo` | 钱多多 | `skills/qian-duoduo-perspective/` | `distilled` |
| `combined` | 双师融合（hidden，仅 API） | `skills/combined-advisor/` | `default` |

每个人有两套提示词：`perspective`（视角包，结构化）与 `distilled`（蒸馏版，表达最完整）。
换默认用哪套，改注册表里的 `defaultPromptSet` 一行；API 也接受 `promptSet` 参数临时覆盖。

**换内容**：改 `skills/<dir>/` 下的 md，重启 `pnpm dev` 生效。

**加自己的老师**：

1. `skills/<你的目录>/SKILL.md`（可再分 `style/` `methodology/` `prompts/`）
2. `src/config/personas.config.ts` 加一条 `PersonaConfig`
3. `npx tsx tests/personas-smoke.ts` 验证路径没写错

不用改组件、路由或类型。`side` 选 `bull` / `bear` / `neutral` 决定卡片配色，
`hidden: true` 则只在 API 可用、不进卡片区，`noteTemplate` 不填则没有 `/ai/<id>` 笔记页。

三个 AI 路由都走注册表：`/api/ai-chat`（首页卡片，带三重审查）、
`/api/chat`（通用对话）、`/api/chat/debate`（双师辩论，立场提示词在各自 `prompts/` 下）。

---

## 七、常见问题

| 现象 | 原因 |
|---|---|
| `npm install` 报错退出 | `preinstall` 强制 pnpm，改用 `pnpm install` |
| `ModuleNotFoundError: akshare` | pip 装到了别的解释器，用 `python3 -m pip` |
| 页面显示「今日日报尚未就绪」 | `data/reports/<今天>.json` 不存在，日期必须是北京时间当天 |
| 空态列出「date 与文件名不一致」 | 文件内 `date` 和文件名写了不同天 |
| 温度计显示「—」 | `summary` 缺失或所有因子均不可用 |
| 图表空白 | 对应 `charts` 子对象数组为空或长度不一致（不报错，属正常降级） |
| 周末打开是空态 | 预期行为：只呈现当天，不展示上一交易日 |
| 温度和解读对不上 | 检查 `summary` 的 v2 增量字段是否填全，缺字段会改变归一化结果 |

### Windows 特有的三个坑（写脚本时踩过，`scripts/` 已处理）

**1. `python` / `python3` 可能是微软商店的占位转发器**

`C:\Users\<用户>\AppData\Local\Microsoft\WindowsApps\python.exe` 是转发器，
`Get-Command python` 和 `where python` 都能看到它，但执行任何命令都返回**退出码 9009**（命令未找到）。

判断方法：跑 `python --version`，没输出且退出码 9009 就是占位符。
`scripts/doctor.mjs` 和 `scripts/setup.ps1` 会跳过 `WindowsApps` 路径，
并回退到 WorkBuddy 自带的 `~/.workbuddy/binaries/python/versions/*/python.exe`。

**2. PowerShell 里 `node -p '带引号的表达式'` 会失败**

Windows 的 `node` 是 `node.cmd` 包装，会把内层双引号全部剥掉：

```powershell
node -p 'process.versions.node.split(".")[0]'
# node 收到 process.versions.node.split(.)[0] → SyntaxError
```

可靠写法（实测三种，变量传参同样被剥）：

```powershell
'process.versions.node.split(".")[0]' | node -p     # 走 stdin，可用
node -p process.version                               # 无引号，可用
```

**3. PowerShell 5.1 读无 BOM 的 UTF-8 脚本会乱码**

`.ps1` 里有中文时，`powershell.exe` 默认按 ANSI（GBK）读无 BOM 文件，
字符串里的中文变成乱码，语法解析直接报「字符串缺少终止符」。

写 `.ps1` 必须存 **UTF-8 BOM**。`scripts/setup.ps1` 已按此保存。

---

## 八、进一步阅读

| 文档 | 内容 |
|---|---|
| `docs/local-api.md` | **29 个 API 路由的调用手册**：哪些装完即用、哪些要 akshare / PostgreSQL / LLM、curl 示例、故障速查 |
| `docs/data-contract.md` | 日报 JSON 完整字段表 |
| `skills/market-sentiment-methodology/SKILL.md` | 方法论入口：铁律、流程、解读纪律 |
| `skills/market-sentiment-methodology/methodology/decision-rules.md` | if-then 判断表 |
| `skills/market-sentiment-methodology/boundaries.md` | **失效边界，先读这页再信结论** |
| `skills/market-sentiment-methodology/references/input-contract.md` | snapshot 输入契约与降级规则 |
| `skills/qian-advisor-pipeline/SKILL.md` | 生成 + 三重审查总控（意图路由、串联顺序、输出协议） |
| `skills/finance-fact-checker/SKILL.md` | 8 类金融错误判定与修正 |
| `skills/compliance-review/SKILL.md` | 投顾合规四维度 / 四层规则 |
| `skills/hallucination-guard/SKILL.md` | 四类幻觉标记与 5 级断言强度 |
