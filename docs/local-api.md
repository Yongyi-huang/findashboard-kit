# 本地接口调用手册

> 本项目**不是纯静态站点**。29 个 API 路由里只有 5 个在裸装（`pnpm install` + `pnpm dev`）下能用，
> 其余分别依赖 Python 子进程、外部行情站点、PostgreSQL 或 LLM。
> 本页按「能不能跑起来」分类，写明每个接口怎么调、缺什么会怎样。

**核实时间**：2026-12-07。所有结论来自仓库实际代码与实跑 curl，非推断。

## ⚠️ 先记这条：HTTP 200 不代表成功

本项目多处接口在失败时**仍返回 HTTP 200**，把错误放在 body 或 SSE 事件里。
只判断状态码会误以为一切正常。实测确认的三处：

| 接口 | 失败时 HTTP | 失败信号位置 |
|---|---|---|
| `stock-quote`（无 akshare） | `200` | body `success: false` |
| `ai-chat`（无 LLM 配置） | `200` | SSE 事件 `{"type":"error"}` |
| `daily-events/status`（无数据） | `200` | body `status: "failed"`、`total: 0` |

**判断成败要看 body / SSE，不能只看状态码。**

---

## 零、先看这张表：我装完能用什么

| 分类 | 接口数 | 装完即用 |
|---|---|---|
| A 纯本地计算 | 5 | ✅ |
| B 调 Python 子进程 | 4 | ❌ 需 `akshare` |
| C 调外部行情站点 | 9 | ⚠️ 需联网，部分反爬 |
| D 读 `public/` 数据文件 | 5 | ❌ 需先跑采集脚本 |
| E 需要 PostgreSQL | 4 | ❌ 需建库建表 |
| F 需要 LLM | 6 | ❌ 需配 `.env.local` |
| G 调度器与状态 | 3 | ⚠️ 部分是死接口 |

> A 类 5 个 = `ai/generate-note`、`industry-chain/qa`、`daily-events/status`、`health`，加 `market-data` 的文件回退路径。
> 计数有重叠：`market-data` 同时属 D（读文件）和 E（优先读库），`classify-event` 同时属 E 和 F。

**最快的自检**：

```bash
pnpm dev
curl http://localhost:3000/api/ai/generate-note -X POST \
  -H 'Content-Type: application/json' -d '{"teacher":"ma","date":"2026-12-07"}'
```

返回 `200` + 中文笔记 → A 类正常。返回 404 → `data/reports/<date>.json` 不存在，先跑方法论包生成日报。

---

## 一、A 类：纯本地计算（5 个，装完即用）

不联网、不调子进程、不读数据库。只读 `data/` 和 `skills/`。

### `POST /api/ai/generate-note`

由当日日报数据生成人设视角笔记。**不走 LLM，不编造数字。**

```bash
curl -X POST http://localhost:3000/api/ai/generate-note \
  -H 'Content-Type: application/json' \
  -d '{"teacher":"ma","date":"2026-12-07"}'
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `teacher` | ✅ | 人设 id：`ma` / `qianduo`（`qian` 是历史别名，自动解析） |
| `date` | ✅ | `YYYY-MM-DD`，须存在 `data/reports/<date>.json` |

- **成功**：`{ success: true, data: { teacher, date, content, timestamp } }`
- **未注册人设** → `400 未知的老师类型`
- **日期无日报** → `404 未找到当日数据`，`issues` 字段会说明缺什么

### `GET /api/industry-chain/qa` 的 POST 形式

`POST /api/industry-chain/qa` —— **内置静态知识库，不调 LLM**。

```bash
curl -X POST http://localhost:3000/api/industry-chain/qa \
  -H 'Content-Type: application/json' \
  -d '{"question":"光刻机","date":"2026-12-07"}'
```

覆盖 4 个硬编码词条：`光刻机` / `CRO` / `AI 服务器` / `机器人`。其他问题返回模板化默认答案。
**注意**：代码注释写明「实际应使用向量数据库或外部 API」，目前是简化版。

### `GET /api/daily-events/status`

读 `data/events/` 目录，返回当日事件抓取状态。

```bash
curl 'http://localhost:3000/api/daily-events/status?date=20261207'
```

**`date` 格式是 `YYYYMMDD`（无横线）**，格式错 → `400 date 格式错误，应为 YYYYMMDD`。
可省略（默认今天）。无数据时返回 `200` + `status: "failed"` + `total: 0`，**不是 404**。

实测响应：

```json
{ "success": true, "status": "failed", "date": "20261207", "total": 0,
  "last_updated": null, "sources": {},
  "message": "该日期无抓取数据文件（可能尚未抓取或抓取失败）" }
```

### `GET /api/health`

健康检查 + 调度器状态。**副作用**：会调用 `scheduler.start()` 懒启动调度器。

```bash
curl http://localhost:3000/api/health
```

返回 `{ success, cronRunning, lastUpdate, todayVerified }`。

---

## 二、B 类：调 Python 子进程（4 个，必须装 akshare）

这 4 个接口在 Next.js 里用 `child_process` 直接 `spawn`/`exec` Python 脚本。
**没装 `akshare` 时不返回 500，而是 `200` + `success: false`** —— 前端看不出是 HTTP 错误，
只看到业务失败。这是最容易误判的一类。

### 前置

```bash
python3 -m pip install akshare pandas requests
```

> 必须用 `python3 -m pip`。`python3` 和 `pip` 可能指向不同解释器，装了 import 不到。
> 当前环境实测：Python 3.13.14，**akshare / requests / pandas 均未安装**。

### `GET /api/stock-quote`

```bash
curl 'http://localhost:3000/api/stock-quote?name=贵州茅台&date=2026-12-05'
curl 'http://localhost:3000/api/stock-quote?code=600519&date=2026-12-05'
```

| 参数 | 说明 |
|---|---|
| `name` | 股票名称，走 `name-code-map.json` 本地映射 |
| `code` | 股票代码，直接用（优先于 `name`） |
| `date` | `YYYY-MM-DD`，可省略 |

→ `spawn python3 scripts/fetch_stock_quote_akshare.py <query> <date>`

**实测（无 akshare）**：`HTTP 200` + `{"success":false,"error":"个股行情加载失败，请刷新页面"}`
—— 注意 HTTP 状态是 200，失败只在 body 里。

### `GET /api/index-detail`

```bash
curl 'http://localhost:3000/api/index-detail?index=上证指数&indexChange=1.23&date=2026-12-05'
```

| 参数 | 说明 |
|---|---|
| `index` | 指数名 |
| `indexChange` 或 `change` | 涨跌幅（%），默认 `0` |
| `date` | 可省略 |
| `force=1` | 跳过缓存强制重取 |

→ `python3 scripts/fetch_index_detail.py <args>`

### `GET /api/sector-cons`

```bash
curl 'http://localhost:3000/api/sector-cons?sector=半导体&change=2.5'
```

→ `execSync python3 scripts/fetch_sector_cons_multi.py "<板块>" "<涨跌幅>"`

**注意**用的是同步 `execSync`，会阻塞 Node 事件循环。板块成分股多时响应慢。

### `GET /api/cls-search`

```bash
curl 'http://localhost:3000/api/cls-search?keyword=降准&limit=20'
```

→ `python3 scripts/search_cls_news.py "<关键词>" <limit>`

财联社新闻检索，爬 `www.cls.cn`，反爬较严。

### 为什么是子进程而不是直接 fetch

行情站的反爬（Referer 校验、签名、Cookie）在 Node 里手写请求头容易失效，
Python 侧有 `requests` + 现成解析代码。代价是**部署必须同时有 Node 和 Python 两个运行时**。

---

## 三、C 类：调外部行情站点（9 个，需联网）

Node 侧直接 `fetch` 第三方。不需要 Python，但依赖对方站点可用性。

> **日期格式不统一，是本项目最容易踩的坑。** 传错格式返回 `400 日期格式错误`，
> 看起来像接口坏了。格式对照见下方「日期格式速查」。

| 接口 | 数据源 | 参数 |
|---|---|---|
| `GET /api/stock-quote/realtime` | 新浪 `hq.sinajs.cn` + 腾讯 | `names`（逗号分隔）或 `codes` |
| `GET /api/index-detail/batch` | 腾讯 `web.ifzq.gtimg.cn` | `date`、`indices`（逗号分隔） |
| `GET /api/cls-telegraph` | 财联社 `www.cls.cn` | `date` |
| `GET /api/cls-hotspots` | 财联社 + 本地生成 | `date` |
| `GET /api/lhb-data` | 东财 `datacenter-web.eastmoney.com` | `date`、`type=lhb\|block`、`force=1` |
| `GET /api/sector-bias` | 东财 `data.eastmoney.com` | `date`、`force=1` |
| `GET /api/golden-stocks` | 读 `public/golden-stocks/` | `month=YYYY-MM` |
| `GET /api/industry-ratings` | 读 `public/industry-ratings/` | `industry`、`date` |
| `GET /api/daily-events` | 读 `data/events/` + 调度器 | `status`、`date` |

**共性**：
- `force=1` 跳过本地缓存强制重取
- 缓存写入 `public/<name>/<date>.json`，该路径已被 `.gitignore` 忽略（`public/**/*.json`）
- 外部站超时/改版 → 返回空态或 500，**不会自动降级到其他数据源**

**实时行情示例**：

```bash
curl 'http://localhost:3000/api/stock-quote/realtime?names=贵州茅台,宁德时代'
curl 'http://localhost:3000/api/stock-quote/realtime?codes=600519,300750'
```

未匹配到代码 → `404 未找到匹配的股票代码`；未传参数 → `400 请指定股票名称或代码`。

### 日期格式速查（实测确认）

| 接口 | 接受格式 | 传错后果 |
|---|---|---|
| `cls-data` | `YYYYMMDD` | `400` |
| `limit-up-data` | `YYYYMMDD` | `400 日期格式错误，应为 YYYYMMDD` |
| `daily-events/status` | `YYYYMMDD` | `400 date 格式错误，应为 YYYYMMDD` |
| `stock-quote` | `YYYY-MM-DD` | — |
| `sector-bias` | `YYYY-MM-DD` | — |
| `lhb-data` | 两种都收 | — |
| `index-detail` | 两种都收 | — |
| `daily-events` | 两种都收 | — |
| `golden-stocks` | `month=YYYY-MM`（不是 date） | — |

实测对照（`limit-up-data`）：

```bash
curl 'http://localhost:3000/api/limit-up-data?date=2026-12-07'  # → 400 格式错误
curl 'http://localhost:3000/api/limit-up-data?date=20261207'    # → 404 文件不存在
```

`400` = 格式错，`404` = 格式对但文件没生成。**两个错完全不同，别混。**

---

## 四、D 类：读 `public/` 数据文件（5 个，需先跑采集脚本）

这些接口本身没问题，但**它们读的文件在仓库里不存在** —— `.gitignore` 的
`public/**/*.json` 把它们全部排除了。当前 `public/` 只有 `avatars/`、
`cls-telegraph/`、`industry-chain-kb/` 三个目录。

| 接口 | 期望文件 | 产出脚本 |
|---|---|---|
| `GET /api/cls-data` | `public/cls-data/<date>.json` | `scripts/fetch_cls_articles.py` |
| `GET /api/limit-up-data` | `public/limit-up-data/<date>.json` | `scripts/fetch_limit_up_data.py` |
| `GET /api/market-data` | `public/market-data/user-input.json` | 手工创建或 `scripts/fetch_market_data_akshare.py` |
| `GET /api/golden-stocks` | `public/golden-stocks/<month>.json` | `scripts/fetch_cls_golden_stocks.py` |
| `GET /api/industry-ratings` | `public/industry-ratings/<date>-details.json` | `scripts/generate_index_details.py` |

**缺文件时的行为**（各接口不同，别假设一致；以下为实测）：

| 接口 | 缺文件返回 |
|---|---|
| `cls-data` | `404` + `{"success":false,"error":"数据文件不存在，请先运行数据采集脚本"}` |
| `limit-up-data` | `404`（`date` 须 `YYYYMMDD`，格式错先得 `400`） |
| `market-data` | `404` + `市场数据文件不存在，请先运行数据采集脚本` |
| `golden-stocks` | 先回退 `latest.json`，再无则 `404` |
| `industry-ratings` | 先回退 `latest-details.json`，再无则 `404` |

**手动造一个最小文件验证链路**（`market-data` 不接受 `date` 参数，只读 `user-input.json`）：

```bash
mkdir -p public/market-data
echo '{"date":"2026-12-07","indices":[],"breadth":{}}' > public/market-data/user-input.json
curl http://localhost:3000/api/market-data
# → {"success":true,"data":{...},"source":"file"}
```

`source` 字段区分数据来源：`database` 或 `file`。

---

## 五、E 类：需要 PostgreSQL（4 个）

`src/lib/db.ts` 用 `pg.Pool`，连接配置读 `DB_HOST` / `DB_PORT` / `DB_NAME` /
`DB_USER` / `DB_PASSWORD`，默认 `localhost:5432` / `market_data` / `postgres` / `postgres`。

| 接口 | 用途 |
|---|---|
| `GET /api/market-data` | 优先读 DB，**DB 不可用时回退** `public/market-data/user-input.json` |
| `GET /api/market/latest` | `getLatestMarketData()`，**纯 DB，无回退** |
| `GET /api/historical-impact` | `getMarketDataByDateRange()`，**纯 DB** |
| `POST /api/classify-event` | 写 `investment_events` 表 + 调 LLM 分类 |

**未建库时**：`getPool()` 返回 Pool 对象但不报错，**首次查询时才抛连接错误**。
`connectionTimeoutMillis: 2000`，所以会卡 2 秒再失败。

### 建库

```sql
CREATE DATABASE market_data;
```

**表结构不在仓库里。** `db.ts` 只定义了 TS 接口（`MarketDataRecord` 等），
没有 migration 文件，也没有任何 `.sql`。要用 E 类接口，得自己按
`src/lib/db.ts` 的接口定义建表 —— 这是当前的实质缺口。

---

## 六、F 类：需要 LLM（6 个）

全部走 `src/lib/llm.ts`，任意 OpenAI 兼容接口。

### 配置（两种方式，页面设置优先）

**方式一（推荐）：页面「设置」面板。** 看板右上角齿轮图标 → 填 Base URL / API Key / 模型名 → 保存。
配置写到本机 `data/llm-config.json`（已被 `.gitignore` 排除，不进公开仓库），
`Config` 每次实例化都读它，**保存后立即生效、无需重启**，也不改动 `.env.local`。
面板里可读到当前来源（页面设置 / 环境变量）、掩码后的密钥，并可「测试连接」或「清除配置」。
接口：`GET/POST/DELETE /api/settings/llm` 查状态 / 保存 / 清除（密钥只回掩码），`PUT` 测试连通性。

**方式二：环境变量。** 复制 `.env.example` 为 `.env.local`：

```bash
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=sk-xxxx
LLM_MODEL=deepseek-chat          # 生成模型
LLM_REVIEW_MODEL=deepseek-reasoner  # 审查模型（可选，不配则用 LLM_MODEL）
AI_CHAT_REVIEW=1                 # 三重审查开关，设 0 关闭
REVIEW_SKILL_DEEP=1              # 加载完整审查规则库（+60KB 上下文，可选）
```

改环境变量需重启服务才生效；页面一旦保存过配置，就以页面配置为准（清除后回退到环境变量）。

免费方案见 `.env.example`：智谱 GLM Flash（`https://open.bigmodel.cn/api/paas/v4`，模型 `glm-4-flash-250414`，永久免费、国内直连）；付费备选 DeepSeek。任意 OpenAI 兼容接口均可。

**未配置时**：`HTTP 200` + SSE 流内直接返回可操作的引导文案，不再先抓盘面行情（不干等十几秒）。
**注意 HTTP 状态仍是 200**，失败只在 SSE 事件里。实测：

```
data: {"type":"error","error":"AI 连接未配置：请点击页面右上角齿轮「设置」填写 Base URL、API Key 和模型名后再试"}
data: [DONE]
```

其他错误（上游限流、网络超时等）仍统一为 `{"type":"error","error":"生成失败，请稍后重试"}`。

路由捕获了 `LLMNotConfiguredError`，前端按 SSE 事件判断成败。

### `POST /api/ai-chat` —— 唯一带三重审查的接口

```bash
curl -N -X POST http://localhost:3000/api/ai-chat \
  -H 'Content-Type: application/json' \
  -d '{"teacher":"ma","message":"今天情绪怎么样？","review":true}'
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `teacher` | ❌ | 默认 `ma`；`qianduo` / `qian` / `combined` |
| `message` | ✅ | 空则 `400 问题内容不能为空` |
| `messages` | ❌ | 历史对话数组，传了则覆盖 `message` 单独使用 |
| `review` | ❌ | 布尔，默认读 `AI_CHAT_REVIEW` |
| `promptSet` | ❌ | `distilled`（默认）/ `perspective` |

**返回 SSE 流**，事件类型：

| 事件 | 含义 |
|---|---|
| `status` | 阶段切换：`generating` → `reviewing` → `done` |
| `content` | 增量文本。**审查开启时只下发终稿**，初稿缓冲不下发 |
| `review` | 审查摘要 |
| `error` | 错误信息 |

**审查失败会回退**：`<<<FINAL>>>` 协议解析失败或审查接口报错 → 采用初稿并标注「三重审查未生效」，对话不中断。

**`teacher` 传未注册 id → `400`。**

### 其余 5 个 LLM 接口

| 接口 | body | 说明 |
|---|---|---|
| `POST /api/chat` | `{ teacher, messages, promptSet }` | 单人设流式对话。`teacher` 默认 `combined` |
| `POST /api/chat/debate` | `{ question, marketData }` | 双师多空辩论，两路并发流 |
| `POST /api/analyze-event` | `{ title, summary, type, markets, time }` | 单事件 AI 分析 |
| `POST /api/industry-chain-qa` | `{ question, persona }` | 产业链问答，读 `public/industry-chain-kb/` |
| `POST /api/classify-event` | `{ title, summary, event_date }` | 事件分类，**同时需要 DB** |

> `chat` / `chat/debate` / `analyze-event` / `classify-event` **当前无前端调用方**，
> 仅作为 API 存在。已全部接人设注册表，人设资产在 `skills/` 下。

---

## 七、G 类：调度与日报生产（3 个）

### `POST /api/update-report` —— 真实执行日报流水线

```bash
# 跑当天
curl -X POST http://localhost:3000/api/update-report -H "Content-Type: application/json" -d '{}'

# 跑指定日期（YYYYMMDD 或 YYYY-MM-DD 都收）
curl -X POST http://localhost:3000/api/update-report \
  -H "Content-Type: application/json" -d '{"date":"20261208","timeoutMs":300000}'
```

服务端依次 spawn 三段方法论脚本（`fetch_snapshot.py` → `score.py` → `build_report.py`），
产出 `data/reports/<YYYY-MM-DD>.json`。**带超时保护**（默认 300s，可通过 `timeoutMs` 调，10s–600s），
超时返回 504 并指出卡在哪一步。

| 状态码 | 含义 |
|---|---|
| 200 | 骨架已生成（判断字段 `__TODO__` 仍需人工填） |
| 400 | `date` 格式不对（只收 `YYYYMMDD` / `YYYY-MM-DD`） |
| 500 | 某一步失败，`failedStep` + `steps[].stderr` 给出原因；`exitCode: 3` 表示没装 akshare |
| 504 | 超时，常见于东方财富限流 |

> **历史**：本接口原先恒返回 400，并把调度器指向 `python/task.py` —— 该文件从不存在。
> 已重写为真实执行流水线。

### `GET /api/update-report`

返回流水线说明、三段脚本路径、四种触发方式（HTTP / CLI / cron / 前台常驻）与安全提示。

### `ENABLE_EVENTS_SCHEDULER`

`src/lib/daily-events-scheduler.ts` 内置调度器。设 `ENABLE_EVENTS_SCHEDULER=1` 启用，
依赖 Python + akshare。`GET /api/health` 会懒启动它。

### 日报生产的四种方式（都可用）

```bash
# 1. CLI（推荐先跑一次，确认能用）
bash scripts/daily_report.sh                    # 当天
bash scripts/daily_report.sh 20261208           # 指定日期
bash scripts/daily_report.sh 20261208 --merge manual.json   # 手工补数
bash scripts/daily_report.sh --check            # 只验收已有日报

# 2. cron（交易日 17:15 自动跑）
bash scripts/setup_cron.sh

# 3. 前台常驻
bash scripts/start_scheduler.sh --once          # 立刻跑一次
bash scripts/start_scheduler.sh --time 16:30    # 每天定点

# 4. HTTP（见上）
```

`scripts/start_scheduler.sh` 原先 `cd python && python3 task.py` 必然失败，现已改为调用
`scripts/daily_report.sh`。`scripts/setup_cron.sh` 原先指向不存在的
`scripts/auto_update_daily_report.py`，`scripts/setup_cron_events.sh` 原先指向不存在的
`scripts/fetch_all_daily_events.sh` —— 三处断裂均已修复，并加了「目标脚本必须存在」的前置检查。

---

## 八、方法论包：5 个 Python 脚本的 CLI

路径 `skills/market-sentiment-methodology/scripts/`，与 Next.js 无关，可独立运行。

### 完整日报生产链

```bash
# ① 取数（必须 15:00 收盘后；盘中涨跌家数不完整）
python3 skills/market-sentiment-methodology/scripts/fetch_snapshot.py \
  --date 20261207 --out /tmp/snap.json

# ② 打分
python3 skills/market-sentiment-methodology/scripts/score.py /tmp/snap.json --text

# ③ 生成日报骨架（判断字段为 __TODO__）
python3 skills/market-sentiment-methodology/scripts/build_report.py build /tmp/snap.json

# ④ 填写 data/reports/2026-12-07.json 里的 __TODO__

# ⑤ 验收（必须退出码 0）
python3 skills/market-sentiment-methodology/scripts/build_report.py check \
  data/reports/2026-12-07.json
```

### 各脚本参数

**`fetch_snapshot.py`**

| 参数 | 说明 |
|---|---|
| `--date YYYYMMDD` | 默认今天 |
| `--out PATH` | 输出文件 |
| `--history PATH` | 历史序列 JSON（提供动量/分位/相位所需的 `temps`） |
| `--merge PATH` | 手工数据 JSON，覆盖或补齐取数结果 |
| `--probe` | 只检查接口可用性，不取数 |

**`score.py`**

| 参数 | 说明 |
|---|---|
| `snapshot` | 位置参数，必填 |
| `--text` | 输出可读摘要而非 JSON |
| `--out PATH` | 结果写入文件 |

**`build_report.py`**

| 子命令 | 参数 |
|---|---|
| `build` | `snapshot`（必填）、`--score`（可选，默认现场算）、`--out`（默认 `data/reports/<date>.json`） |
| `check` | `report`（必填） |

**`backtest.py`**

| 子命令 | 说明 |
|---|---|
| `collect` | 逐日累积涨跌停缓存（可续传），`--limit N` 只采最近 N 天 |
| `run` | 用缓存 + 指数数据回测，`--text` 可读摘要 |
| `import PATH` | 导入外部历史 CSV（突破 30 日上限、补齐广度因子） |

**`calibrate.py`**

| 参数 | 说明 |
|---|---|
| `--fetch YYYYMMDD` | 联网取样并打印真实列名（akshare 升级后查接口用） |

### 外部 CSV 导入格式

模板见 `skills/market-sentiment-methodology/data/external-history.template.csv`。
表头认中英文别名、带单位括号、BOM；成交额元/亿元自动判断；连板分布支持
JSON 和 `1:31;2:12` 两种写法；缺失字段保持 `None`，**不会编造 0**。

---

## 九、常见故障速查

| 现象 | 原因 | 处理 |
|---|---|---|
| 4 个 B 类接口全 500 | 没装 akshare | `python3 -m pip install akshare pandas requests` |
| `pip install` 装了 import 不到 | `python3` 和 `pip` 不同解释器 | 改用 `python3 -m pip` |
| D 类接口全 404 | `public/<name>/` 目录不存在 | 先跑对应采集脚本，或手造最小 JSON |
| E 类接口卡 2 秒后 500 | PostgreSQL 未启动 | 启库，或只用 `market-data`（它有文件回退） |
| `market/latest` 无回退直接失败 | 纯 DB 接口 | 必须建库建表 |
| F 类接口返回「未配置 LLM」 | 页面设置与 `.env.local` 都没填连接 | 右上角齿轮「设置」填连接，或按 `.env.example` 填 `.env.local` |
| `update-report` 返回 500 且 `exitCode: 3` | 没装 akshare | 运行 `scripts/setup` |
| `update-report` 返回 504 | 取数超时，多为东方财富限流 | 等 5 分钟以上再试，不要连续重试 |
| `sector-cons` 响应很慢 | 用了同步 `execSync` 阻塞事件循环 | 减少并发请求 |
| 东方财富接口 `Push2RateLimitError` | 连续调用约 5 次触发限流 | 间隔 ≥2.5s，**触发后立即停止不要重试**（首次约 5 分钟恢复，反复触发 40 分钟以上） |
| 日报温度偏低 | 盘中取数，涨跌家数不完整 | 15:00 后重跑；`meta.warnings` 会有警告 |
| `ai-chat` 标注「三重审查未生效」 | 审查模型没按 `<<<FINAL>>>` 协议输出，或审查接口报错 | 属预期回退，不影响对话；换更强的 `LLM_REVIEW_MODEL` 可改善 |

---

## 十、验证清单（改完代码跑一遍）

```bash
# TypeScript 侧
pnpm validate                        # tsc + eslint + stylelint
npx tsx tests/crosscheck.ts          # TS/Python 温度数值一致（12 组）
npx tsx tests/personas-smoke.ts      # 人设注册表与加载器（离线）
npx tsx tests/review-smoke.ts        # 三重审查加载器（离线，无需 LLM）
npx tsx tests/ai-chat-e2e-mock.ts    # AI 对话链路（本地 mock server，27 项）

# Python 侧
python3 skills/market-sentiment-methodology/tests/test_pipeline.py         # 打分内核
python3 skills/market-sentiment-methodology/tests/test_build_report.py     # 生成器（22 项）
python3 skills/market-sentiment-methodology/tests/test_backtest_import.py  # CSV 导入（26 项）
```

`tests/ai-chat-e2e-mock.ts` 起本地假 OpenAI 服务直调 route，**不需要真实 API key** ——
这是验证 F 类链路又不花钱的方式。

---

## 十一、当前缺口（与接口相关的）

1. **无数据库 migration** —— `db.ts` 只有 TS 接口定义，没有建表 SQL。E 类 4 个接口无法开箱使用。
2. **`public/` 数据目录全空** —— D 类 5 个接口装完必然 404，需先跑采集脚本。
3. **`industry-chain/qa` 是硬编码 4 词条** —— 代码注释自认「实际应使用向量数据库」。
4. **5 个 LLM 接口无前端入口** —— `chat` / `chat/debate` / `analyze-event` / `classify-event` / `industry-chain-qa` 之外的 `industry-chain/qa`。
5. **无鉴权** —— 所有接口无任何认证，本地开发无妨，**公网部署前必须加**。
   `update-report` 尤其危险：它无鉴权且会拉起子进程。
6. **B 类子进程无超时保护** —— `stock-quote` / `sector-cons` 等 `spawn` 未设 timeout，
   Python 卡死会让请求永久挂起。（`update-report` 已加超时，其余未加。）
