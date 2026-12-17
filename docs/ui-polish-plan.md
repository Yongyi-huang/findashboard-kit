# 前端外观优化方案（审查结论 + 分阶段改法）

> 审查范围：`src/app/globals.css`、`src/components/**`、`src/lib/chartTheme.ts`、`DESIGN.md`
> 审查方式：读代码 + 统计类名/字号/圆角/配色出现次数 + 对照用户整页截图
> 状态：**仅方案，未改任何代码**

---

## 0. 结论摘要

截图上"层级糊、卡片边界不清、颜色乱"不是审美问题，是三个技术根因叠加：

| # | 根因 | 影响面 | 严重度 |
|---|---|---|---|
| 1 | **180 处颜色类名在 Tailwind v4 里根本没定义**，全部静默失效 | 所有标题/正文/说明文字的灰度层级整体消失 | 致命 |
| 2 | `globals.css` 里 `:root` / `.light` / `.dark` 三套变量互相覆盖，含 150+ 行死代码 | 浅色/深色两套色值不一致，部分变量深色下悬空 | 严重 |
| 3 | `DESIGN.md` 与实现全面冲突（宽度/阴影/主色/渐变/多色强调） | 设计规范失去约束力，改动无依据 | 严重 |

修完 1+2，页面观感会立刻改善一大半——不需要动任何布局。

---

## 1. 根因一：失效类名（最优先）

### 1.1 事实

`@theme inline`（`globals.css:5-62`）只声明了 `--color-background / page / surface / surface-secondary /
card-content / foreground / primary / muted / accent / danger / success / warning / border / card …`

**没有** `--color-text-secondary` / `--color-text-muted` / `--color-text-primary` / `--color-text-tertiary` /
`--color-text-weak` / `--color-up` / `--color-down` / `--color-accent-blue`。

Tailwind v4 的颜色类必须由 `@theme` 里的 `--color-*` 生成。未定义 → **类名不生成任何 CSS**，
文字回落到 `body` 的继承色（`--foreground`）。所以全站所有"次级文字"都跟"主文字"同色。

### 1.2 失效清单（实测统计）

| 失效类名 | 出现次数 | 位置举例 | 实际后果 |
|---|---|---|---|
| `text-text-muted` | 80 | 全站说明文字 | 与正文同色，层级消失 |
| `text-text-secondary` | 66 | 所有卡片标题 | 标题不突出 |
| `text-text-primary` | 26 | 强调文字 | 无强调效果 |
| `text-text-tertiary` | 1 | `page-strategy.tsx:35` | 口径说明不可辨 |
| `text-text-weak` | 2 | `page-analysis.tsx:102,121` | 兜底破折号不可见 |
| `text-up` / `text-down` | 各 1 | `page-analysis.tsx:97` | **BIAS 涨跌红绿失效**，变成黑字 |
| `text-accent-blue` | 3 | `page-overview.tsx:119,137` | 新闻标题 hover 不变蓝、"原文 →" 不显示 |
| `text-[var(--color-text-primary)]` | 4 | `charts.tsx:1291,1302,1311,1314,1328,1331,1344` | 变量本身不存在 → 失效 |
| `glass-card` | 5 | `page-overview.tsx:161,175,447`、`ladder-section.tsx:216,227` | **这 5 张"卡片"没有背景/边框/圆角**，是裸 div |
| `bg-warning/20/30`、`bg-primary/20/30` | 2 | `report-viewer.tsx:192,193` | 双斜杠是无效语法 → 避雷提醒底色失效 |

`glass-card` 这一条最能解释截图：温度计区块、连板梯队区块和旁边 `bg-surface border rounded-lg`
的卡片**看起来不是同一套组件**——因为它们确实不是，前者什么容器样式都没有。

### 1.3 改法

在 `@theme inline` 补齐语义色 token（用现有 `:root` 变量，不新造色值）：

```
--color-text-primary:   var(--text-primary);
--color-text-secondary: var(--text-secondary);
--color-text-muted:     var(--text-muted);
--color-text-caption:   var(--text-caption);
--color-text-label:     var(--text-label);
--color-text-tertiary:  var(--text-caption);   /* 复用，不新增色阶 */
--color-text-weak:      var(--text-label);     /* 复用 */
--color-up:             var(--up);             /* 红涨 */
--color-down:           var(--down);           /* 绿跌 */
--color-accent-blue:    var(--primary);
```

同时把 `.glass-card` 落成真实工具类（1 行），或直接删掉这 5 处改用统一的卡片类——
**建议后者**，见 §3.1。

`bg-warning/20/30` → `bg-warning/20`。

---

## 2. 根因二：主题变量三套打架

### 2.1 `:root` vs `.light` 同特异性，后者覆盖前者

| 变量 | `:root`（L68-131） | `.light`（L484-512） | 实际生效（浅色） |
|---|---|---|---|
| `--background` | `#F4F7FC` | `#F5F7FA` | `#F5F7FA` |
| `--primary` | `#2563EB` | `#06c` | `#06c` |
| `--danger` | `#DC2626` | `#ff3b30` | `#ff3b30` |
| `--success` | `#16A34A` | `#34c759` | `#34c759` |
| `--text-primary` | `#1E293B` | `#111827` | `#111827` |

`ThemeInit`（`theme-init.tsx:21`）默认 `dark`，但截图是浅色，说明当前处于 `.light`。
两套色值并存意味着：**同一个"红"在代码里可能是两个值**，改一处漏一处。

### 2.2 `.dark` 缺变量导致深色模式降级

`.dark`（L137-193）只定义了 `--text-primary / secondary / muted`，
**没有 `--text-caption` / `--text-label`**。而 `--muted-foreground: var(--text-caption)` 定义在 `:root`，
深色下不重定义 → 仍取 `:root` 的 `#64748B`（深灰），在 `#000` 背景上对比度约 3.9:1，**低于 WCAG AA 4.5:1**。

### 2.3 150+ 行死代码

`globals.css:521-838` 是 `.light [class*="bg-[#0a0e17]"]` 这类"按类名子串猜颜色"的 hack。
实测组件里这些硬编码色**几乎全部已不再使用**：

| 色值 | 仍在使用的文件数 |
|---|---|
| `#0a0e17` / `#111827` / `#0f172a` / `#1a2332` / `#422006` / `#1e3a5f` / `#c8d6e5` / `#e2e8f0` / `#94a3b8` | **0** |
| `#1e293b` | 1（`institutional-views.tsx:150` 的渐变） |

这批 hack 的副作用是**误伤**：`[class*="text-[#475569]"]` 会命中任何含该子串的类，
包括带透明度的变体，且全部带 `!important`——后续改色会被静默吃掉。

### 2.4 改法

1. **合并为两套**：`:root`（浅色）+ `.dark`。删掉整个 `.light` 块，把需要的值并回 `:root`。
2. 删 L521-838 全部 hack（保留 `.light input/textarea` 的圆角规则，但把 `textarea` 从
   `border-radius: 9999px` 里排除——多行输入框变胶囊是错的，AI 对话框就中招了）。
3. `.dark` 补齐 `--text-caption` / `--text-label`。
4. `theme-init.tsx` 默认值 `dark` 与首屏 SSR 无 class 之间存在闪色，建议加
   `<script>` 内联前置执行（AGENTS.md hydration 规范允许在 `layout.tsx` 里放 `suppressHydrationWarning`）。

---

## 3. 视觉层问题（按模块）

### 3.1 卡片体系：4 套并存的容器样式

| 写法 | 出现处 | 圆角 | 内边距 |
|---|---|---|---|
| `glass-card`（**无定义**） | 5 处 | 无 | p-6 |
| `bg-card-content border rounded-[16px] p-6` | 新闻双栏、连板 | 16px | 24px |
| `bg-surface border rounded-lg p-5` | 机构观点、板块异动 | 8px | 20px |
| `bg-surface border rounded-lg p-4` | 图表 2×2、乖离、催化 | 8px | 16px |
| `bg-surface border rounded-xl p-5` | 避雷提醒 | 12px | 20px |

**改法**：抽一个 `<SectionCard>`（`src/components/ui/section-card.tsx`），
统一 `rounded-2xl`(16px) + `p-5`(20px) + `border-border` + `bg-card`。
`<SectionTitle>` 统一标题：竖条 + 15px + semibold + `text-text-secondary`。
5 处 `glass-card` 全部替换。

### 3.2 字号：8 级混用，最小 8px

| 字号 | 次数 | 用途 |
|---|---|---|
| 8px | 3 | `page-analysis.tsx:178,179` BIAS 口径说明 |
| 9px | 9 | 表格表头、展开按钮、图表轴标签 |
| 10px | **80** | 说明文字、时间戳、标签 |
| 11px | 51 | 新闻正文、列表项 |
| 12px | 25 | 次级正文 |
| 13px | 23 | 解读正文 |
| 15px | 13 | 卡片标题 |
| 17px | 5 | 大卡片标题 |

8px/9px 中文在 1x 屏基本不可读（截图里那些"注释小字"就是这样糊掉的）。

**改法**：收敛到 5 级 —— `11px`（下限，辅助）/ `12px`（说明）/ `13px`（正文）/
`15px`（卡片标题）/ `20px`（区块标题）。8/9px 全部提到 11px。图表轴标签 9px → 11px。

### 3.3 标题竖条：7 种颜色

实测 `w-1 h-3/h-4 bg-*`：`primary`×8、`danger`×4、`warning`×3、`red-500`/`green-500`/`blue-500`/`amber-500` 各 1。

`DESIGN.md:73` 明写「不使用多色强调（仅 Action Blue）」。**改法**：竖条统一 `bg-primary`，
语义色只留给数据（涨跌、星级）。或者折中：竖条统一灰 `bg-border`，用文字区分。

### 3.4 Hero 区：装饰信息占满首屏，真数据被挤到第二屏

`page-overview.tsx:391-444`，`minHeight: 180px` + `py-6`，从上到下 7 层：
农历行 → 年月 → **7xl 大日期** → 星期 → 看涨/看跌 → 投资名言 → 宜忌 → **主标题** → 免责声明。

问题：
- 主标题（日报唯一的一句话结论）被压在最底下，视觉权重不如日期数字。
- **农历是硬编码的假算法**：`page-overview.tsx:395` 写死「丙午（马年）六月」，
  `day` 用 `初/十/廿/三` 拼凑。**12 月 8 日会显示成"六月廿八"**——这是错误信息，不是装饰。
- 「宜忌」「投资名言」是随机语录（`quote-corpus.ts` + `day % length`），
  和日报数据无关，却占了首屏黄金位置。
- 「看涨/看跌」由 `advance > decline` 直接推出，与下方情绪温度计（`resolveTemperature`）是两套口径，
  **可能互相矛盾**。

**改法**：
1. 主标题提到最上方，24-28px bold；副标题（成交额·涨停数）紧随。
2. 日期降为一行元信息：`2026年12月8日 · 周二`，12px 灰。
3. **删掉农历**（或接真实农历库，不建议为装饰引入依赖）。
4. 宜忌/名言移出首屏：要么删，要么收到页脚"每日一句"。
5. 「看涨/看跌」与情绪温度统一口径，或直接删除——避免两套结论打架。
6. 免责声明移到页脚（`dashboardConfig.site.disclaimer` 已有）。

### 3.5 情绪温度计：7 色渐变 + 不可读刻度

`page-overview.tsx:447-531`：
- 温度计本体是 `linear-gradient(180deg, #991b1b → #ef4444 → #f97316 → #eab308 → #22c55e → #3b82f6 → #1e40af)`
  ——**直接违反 `DESIGN.md:74`「不使用装饰性渐变」**。
- 左侧 6 档刻度标签各用一个色（danger/warning/success/primary），红绿蓝混排。
- 布局用 `w-1/4` + `ml-20`（80px 硬编码）堆出来，窄屏必挤压。
- 指针是白色 `w-10 h-1` + `shadow-[0_0_8px_rgba(255,255,255,0.6)]` 发光阴影，浅色底上几乎看不见。

**改法**：改为**横向刻度条**（与下方 7 日折线图同宽，视觉连贯）：
- 轨道 `bg-muted`，填充段用单色 `bg-primary`，当前值用大数字 + 文字标签（"80° 活跃"）。
- 5 档阈值用刻度线 + 11px 灰字标注，不上色。
- 保留涨跌红绿只在"温度历史折线"的涨跌段。
- 高度从 `h-48`(192px) 降到 `h-16`(64px)，把省下的空间给折线图。

### 3.6 五指标卡：3xl 红绿黑混排

`page-overview.tsx:534-558`：`bg-[#f0f4ff]` 硬编码（与 `--surface` 体系脱节），
5 列 `text-3xl` 数字，涨停/上涨用红、跌停/下跌用绿、成交量用黑。

问题：
- 数字没有单位（`80` 是什么？家）、没有对比基准（较昨日 ±）。
- 成交量 `0.8万亿` 与其他 4 个纯数字字号相同但语义不同，混在一排。
- 红绿在无基准时没有信息量——涨 80 家是多是空？

**改法**：
- 底色改 `bg-muted`（走 token），去掉硬编码 `#f0f4ff`。
- 每格：11px 灰标签 + 20px `tabular-nums` 数字 + 单位小字 + 12px 涨跌色变化量。
- 成交量单独一格加宽，或降级为副标题里的一个数字。
- 数字统一 `font-data`（已有该类，`globals.css:896`），保证等宽对齐。

### 3.7 双栏网格无响应式断点

`page-overview.tsx:159`（新闻）、`page-strategy.tsx:15`（图表 2×2）、
`page-analysis.tsx:169`（乖离+催化）、`institutional-views.tsx:214,235`（5 列金股）
全部写死 `grid-cols-2` / `grid-cols-5`。

**改法**：统一 `grid-cols-1 lg:grid-cols-2`、`grid-cols-2 sm:grid-cols-5`。
截图是桌面宽屏所以没暴露，但 1280px 以下 TOC 收起后内容区变宽、
导出平板（`export-tablet` 720px）时双栏会挤压——`.exporting.export-mobile` 里已有
`grid-cols-1 !important` 兜底，但 720px 平板档没有。

### 3.8 机构观点：深色渐变条压字

`institutional-views.tsx:150`：
```
background: linear-gradient(90deg, #f59e0b ${percent}%, #1e293b ${percent}%)
```
`#1e293b` 是深色硬编码。浅色模式下条形未填充部分是**深蓝黑**，
而文字 `text-primary` 叠在上面——截图里那排"关注度"条正是这个效果。

**改法**：填充 `bg-warning`(琥珀)，轨道 `bg-muted`，文字移到条外右侧。

### 3.9 热点分类标签：16 种颜色

`global-market-events.tsx:131-151`，`getCategoryColor` 映射 16 个分类到
red/purple/blue/indigo/slate/teal/amber/orange/rose/cyan/violet/emerald/lime/green/gray。
截图里那条热点列表就是彩虹糖。

**改法**：收敛到 5 种（对齐 `DESIGN.md:98-106` 已有的分类 Badge 表）：
宏观(蓝) / 政策(紫) / 财报(橙) / 行业(绿) / 其他(灰)。未命中一律灰。

### 3.10 图表主题与页面 token 脱钩

`src/lib/chartTheme.ts` 独立硬编码 `#dc2626` / `#16a34a` / `#f59e0b` / `#2563eb`，
而页面 `.light` 用 `#ff3b30` / `#34c759` / `#ff9500` / `#06c`。**同一个"涨"在图和文字里是两个红。**

另外图表内部：
- 轴标签 `fontSize: 9`（`charts.tsx` 多处）→ 统一 11。
- 图例用 `left: 50` / `left: 110` / `right: 50` 像素硬定位（`charts.tsx:1609-1611`）→ 改 `top/center` 或百分比。
- `grid: { left: 40, right: 20 }` 各处不一 → 统一。

**改法**：`chartTheme.ts` 改为从 CSS 变量读（`getComputedStyle`），
或至少与 `:root` 数值对齐。推荐前者，一次改完全局同步。

### 3.11 AI 投顾区：独立配色体系 + 魔法数字对齐

`dashboard-shell.tsx:229-246`：
- 背景 `bg-[#F5F7FB] dark:bg-[#09090B]` 硬编码，与 `--background` 脱钩。
- 左侧 `md:pl-[236px]`（TOC 180px + 间距 56px）硬编码对齐，
  而正文区用 `TocSidebar` 的 spacer div 实现——**两套对齐逻辑**，TOC 宽度一改就错位。
- 卡片用橙/绿独立主题（`ai-avatars.tsx:58-101`），与全站蓝灰体系割裂。
  `DESIGN.md:150` 已声明「不做大面积橙/绿」，实现遵守了，但橙色卡在蓝色页面里仍显突兀。

**改法**：
- 背景改 `bg-muted`。
- 对齐改用同一个容器：把 AI 区放进正文同一条 flex 容器里，不用 `pl-[236px]`。
- 卡片主题色保留（这是产品区分，有价值），但把饱和度降一档、卡片底色改为 `bg-card`，
  只留边框和头像用主题色。

### 3.12 顶栏：选中态 `bg-accent text-warning`

`top-bar.tsx:87` 选中按钮是**蓝底 + 琥珀字**，对比度约 2.1:1，几乎读不出。
`toc-sidebar.tsx:187,222` 的 hover 也用 `hover:text-warning`。

**改法**：选中态 `bg-primary text-primary-foreground`；hover 用 `hover:text-foreground`。
`text-warning` 只留给数据（星级、BIAS 预警）。

---

## 4. `DESIGN.md` 与实现的冲突（需你决策）

| 项 | `DESIGN.md` 写的 | 代码实际 |
|---|---|---|
| 最大宽度 | 920px 居中（L54） | `max-w-[1400px]`（`dashboard-shell.tsx:154`） |
| 卡片阴影 | 无阴影，靠背景色区分（L50, L75） | `--shadow-card: 0 8px 24px rgb(15 23 42 / 5%)` |
| 强调色 | `#0066cc` Action Blue（L18） | `#2563EB`（`:root`）/ `#06c`（`.light`） |
| 涨/跌 | `#dc2626` / `#16a34a`（L19-20） | `#ff3b30` / `#34c759`（`.light` 生效值） |
| 装饰性渐变 | 禁止（L74） | 温度计 7 色渐变、AI 卡 radial-gradient、机构条渐变 |
| 多色强调 | 禁止，仅 Action Blue（L73） | 7 色竖条 + 16 色分类标签 |
| 区块间距 | 80px（L45） | `space-y-3` / `space-y-4` / `space-y-6` 混用 |

**我的建议：以代码现状为基准重写 `DESIGN.md`**，而不是把代码改回 920px。
理由：920px 是"Apple 产品页"宽度，装不下 2×2 图表 + 双栏新闻；
`DESIGN.md:69` 自己已经写了「❌ 大留白（金融数据需要密度）」，与 920px + 80px 间距自相矛盾。

---

## 5. 分阶段实施计划

### P0 — 修根因（不改布局，风险最低，收益最大）
| 任务 | 文件 | 预计改动 |
|---|---|---|
| 补 `@theme` 语义色 token | `globals.css` | +12 行 |
| 修 `bg-warning/20/30` 语法 | `report-viewer.tsx` | 2 行 |
| 删 150+ 行死代码 hack | `globals.css:521-838` | −300 行 |
| 合并 `:root` / `.light`，`.dark` 补变量 | `globals.css` | 重写 3 块 |
| `glass-card` 5 处替换为统一卡片类 | `page-overview.tsx`、`ladder-section.tsx` | 5 处 |

**验收**：截图对比，所有次级文字出现灰度层级；BIAS 涨跌恢复红绿；
5 张卡片有边框圆角；深色模式辅助文字对比度 ≥4.5:1。

### P1 — 统一体系
| 任务 | 文件 |
|---|---|
| 抽 `<SectionCard>` / `<SectionTitle>` | 新建 `src/components/ui/section-card.tsx`，替换 4 套写法 |
| 字号收敛到 5 级，8/9px → 11px | 全站（`charts.tsx` 含图表内 `fontSize`） |
| 竖条统一 `bg-primary` | 19 处 |
| 圆角统一 16px，内边距统一 20px | 随 `<SectionCard>` 一起 |
| 图表主题接 CSS 变量 | `src/lib/chartTheme.ts` |
| 分类标签 16 色 → 5 色 | `global-market-events.tsx` |
| 机构条渐变改纯色 | `institutional-views.tsx:150` |
| 顶栏选中态蓝底黄字修正 | `top-bar.tsx`、`toc-sidebar.tsx` |
| 响应式断点 | 4 处 `grid-cols-2/5` |

### P2 — 重排首屏
| 任务 | 说明 |
|---|---|
| Hero 重构 | 主标题上移、日期降级、**删假农历**、宜忌名言移出首屏、看涨看跌统一口径 |
| 温度计改横向刻度条 | 去 7 色渐变、去发光阴影、高度 192→64px |
| 五指标卡重做 | 加单位、加变化量、走 token 底色、等宽数字 |
| AI 区并入主容器 | 去 `pl-[236px]`、背景走 token |
| 重写 `DESIGN.md` | 以现状为基准 |

---

## 6. 需要你决策的 4 件事

1. **`DESIGN.md` 走哪边**——重写规范迁就代码（推荐），还是把代码改回 920px/无阴影/单色蓝？
2. **农历删不删**——现在是错的（12 月显示"六月"）。删掉 / 接真实农历库 / 先硬编码正确的？
3. **宜忌 + 投资名言**——删掉 / 移到页脚 / 保留在首屏？
4. **P0 能不能直接开工**——P0 不动布局、不动数据，纯样式层，我可以做完给你截图对比再决定 P1/P2。

---

## 7. 不在本次范围

- 数据层问题（14 处 `__TODO__`、5 个图表字段空、9 个接口不可用）——是另一条线。
- 导出模式样式（`.exporting` 段）——P1 改圆角/字号时会波及，需一起回归。
- 移动端适配——P1 只加断点，不做专门优化。
