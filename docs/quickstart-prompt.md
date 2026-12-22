# 一句话搭建 prompt

把下面这段**完整复制**发给你的智能体（WorkBuddy / Claude Code / Codex / Cursor 等任何能执行命令的 AI 助手）。

---

## 复制这段

```
请帮我在本地搭建一套 A 股每日情绪日报系统。

git clone https://github.com/Yongyi-huang/findashboard-kit.git
cd findashboard-kit

然后读 AGENTS.md，从第 0 节「帮使用者部署」开始按它做。
装完运行 scripts/start（Windows 用 scripts\start.cmd），把「页面已就绪」的地址给我。

装好之后，再按 docs/agent-setup.md 的六步出今天的第一份日报
（取数必须等 15:00 收盘后）。每一步卡住就停下来把错误贴给我，不要绕过。

最后告诉我：体检结果、今天的温度/档位/置信度/相位、三重审查各改了什么。
```

---

## 为什么只有这几行

**指令在仓库里，不在 prompt 里。** 智能体 clone 下来会自动读 `AGENTS.md`，
`AGENTS.md` 第 0 节就是完整部署流程：环境要求、`scripts/setup` / `scripts/doctor` / `scripts/start`
三条命令、每条命令做什么、装完怎么确认、哪些 warn 可以忽略、哪些 fail 必须先修。

两个好处：

1. **仓库更新，prompt 不会过期。** 脚本改了、命令改了、踩坑记录更新了，prompt 一行都不用动。
   反过来，把 100 行步骤写进 prompt，仓库一改 prompt 就成了旧指令。
2. **智能体拿到的是仓库当前版本的真实状态**，不是别人复制粘贴时的快照。

这是从 [Vibe-Research](https://github.com/simonlin1212/Vibe-Research) 学来的做法 —— 它的
`AGENTS.md` 开头就是「你是来帮使用者部署本仓库的 Agent，动手前先读完这一页」，
然后第 2 节直接给命令。用户发的提示词同样只需要「clone + 读 AGENTS.md」。

## 如果你想自己看

| 想做的事 | 看哪里 |
|---|---|
| 手动装（不用智能体） | 跑 `scripts/setup` 然后 `scripts/start`，选项见 `AGENTS.md` 第 0 节 |
| 环境体检 / 排查问题 | `node scripts/doctor.mjs`（`--json` 给机器读，`--net` 查外部数据源） |
| 出日报的六步 | `docs/agent-setup.md` |
| 调接口 | `docs/local-api.md`（29 个路由的 curl 示例与依赖） |
| 日报 JSON 字段 | `docs/data-contract.md` |
| 方法论（温度算法 / 判断规则） | `skills/market-sentiment-methodology/SKILL.md` |
| 失效边界（先读再信结论） | `skills/market-sentiment-methodology/boundaries.md` |
| 三重审查 | `skills/qian-advisor-pipeline/SKILL.md` |
| 核心资产清单 | `docs/core-assets.md` |

## 定制

| 需求 | 改哪里 |
|---|---|
| 只要环境，不出日报 | prompt 里删掉「装好之后」那段 |
| 每天自动生产 | 按 `docs/local-api.md` 第七节的 cron 方案配 |
| 不装 akshare（快很多） | `scripts/setup --no-akshare` |
| 换数据源（不用 akshare） | 用 `skills/market-sentiment-methodology/templates/manual-input.json` 手工填数 |
| 接自己的 LLM | `cp .env.example .env.local`，填 `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` |
| 换审查严格度 | 审查规则全在 `skills/` 下的 md，改 md 即可，不用动 TS |
| 加自己的人设 | `skills/<目录>/SKILL.md` + `src/config/personas.config.ts` 加一条 |

## 已知限制（先说清楚）

- **六档阈值未经回测**。温度档位是经验初始值，30 天样本不足以校准。用它做仓位决策前请自己验证。
- **历史涨跌家数无任何数据源**。回测中广度因子全程缺失，置信度上限 75%。
- **零轴偏冷是有意设计**。中性日算出约 0°「偏冷」是正常的 —— A 股涨跌家数天然偏正态下跌。
- **首日没有动量、分位、相位**。这三项需要历史温度序列，靠每天跑一次逐日累积（分位需 ≥20 个交易日）。
- **删掉了金融知识库**（29 个概念标准答库）。概念定义类表述只能标「待核实」，判不出对错。合规与幻觉两层不受影响。
- **所有接口无鉴权**。`POST /api/update-report` 尤其要注意 —— 它无鉴权且会拉起子进程。公网部署前必须加鉴权。
