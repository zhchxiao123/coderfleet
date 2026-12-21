# 领航声明式智能 UI 设计基础

本文档是 **领航（Lead Agent）声明式智能 UI（Intelligent UI）** 的权威架构与设计规范。后续扩展原语、新增宿主机实况源、调整桌面/移动端渲染器或修改领航工具提示时，均以本文档为基准。

> 跨端整体导航、三栏断点与柔卡色彩体系见 [`docs/agents/ui-layout-standard.md`](./ui-layout-standard.md)。

---

## 1. 设计目标与硬性边界

领航不是生成任意网页的前端生成器，而是**在严格受控的安全边界内，用封闭的工程原语把结构化决策、代码变更、额度趋势和宿主机实况一次性呈现给用户**。

1. **零任意代码执行（Zero Arbitrary JS / Zero WebView）**：
   - 模型只通过工具 `present_ui` 提交结构化声明（JSON），**永远不输出 HTML、CSS 或 JavaScript**。
   - 桌面端（`node-app/ui/js/rich-ui.js`）以受控 DOM / SVG 原生渲染；手机/平板端（`mobile/lib/src/ui/rich_ui.dart`）以纯 Flutter Widget / `CustomPainter` 原生渲染。
2. **单一编译真值源（Single Backend Compiler）**：
   - 全部校验、归一化、数值容错解析、空列剪枝、diff 预计算、纯文本摘要生成（`summary`）只在 **`node-app/src/rich-ui.ts`** 的 `compileRichUi` 中完成一次。
   - 客户端只消费编译后的安全 IR（`RichUiSpec`），不各自猜测或重复实现容错规则；遇到非法结构直接向模型报错触发自修正，绝不静默降级为脏状态。
3. **动作安全白名单（Closed Action Surface）**：
   - `actions` 与表格 `rowActions` 仅允许 4 种受控动作：`conversation`（打开对话）、`task`（打开任务）、`ask`（打开待办卡片）、`draft`（把受控文本填入输入框草稿，需用户手动确认发送）。
   - **禁止**从 UI 面板直接执行外发、合并、推送、删除或绕过固定审批规矩的操作。
4. **宿主机实况由后端权威解析（Host-Authoritative Live Data）**：
   - `live` 块中的数据不由模型手抄或编造，而是由后端 `Lead.resolveLiveUi` 读取宿主机状态、附件、交付文件或配置的只读来源，支持前端一键刷新（`POST /v1/lead/ui/live`，同时放行给配对手机 `DEVICE_ROUTES`）。
5. **刷新不丢交互态（State Preservation Across Rerenders）**：
   - 流式生成阶段的 `draftUi` 与最终落盘的 `item.ui` 共享同一稳定 `stateKey`（按 `run:<runId>` 或消息 `id`）。
   - 桌面端通过模块级状态表、移动端通过 `RichUiStateStore` 持久化 Tab、表格排序/筛选/胶囊、Diff 视图模式、Checklist 勾选、Master-Detail 选中项、Decision 表单/滑块输入、Diagram 视图模式与缩放比例；后台轮询刷新绝不能清空用户正在操作的控件。

---

## 2. 端到端数据流与模块归属

| 层级 | 文件 | 职责 |
|---|---|---|
| **协议与编译器** | `node-app/src/rich-ui.ts` | 定义 `RichUiSpec` 类型、全部 15 种块结构、`LIVE_SOURCES`、工具 schema `PRESENT_UI`、严格编译器 `compileRichUi`、实时推演引擎 `evaluateDecisionEstimates` 与 `computeLineDiff`。 |
| **领航工具与实况解析** | `node-app/src/lead.ts`、`node-app/src/lead-tools.ts`、`node-app/src/lead-types.ts`、`node-app/src/lead-spend.ts` | 接入 `present_ui` 工具、流式 `draftUi` 同步、重启持久化、`Lead.resolveLiveUi` 异步解析 6 个内置来源、自定义数据集与每日简报驾驶舱。 |
| **HTTP 路由** | `node-app/src/server.ts` | 暴露 `POST /v1/lead/ui/live`（列入 `DEVICE_ROUTES`，桌面端与配对手机共用）。 |
| **桌面端渲染器** | `node-app/ui/js/rich-ui.js`、`node-app/ui/js/lead.js`、`node-app/ui/theme.css` | 原生 DOM/SVG 渲染全部原语、Mermaid 缩放栏、宽屏右侧「固定到抽屉（Pin）」、历史长面板（`blocks >= 3`）默认折叠。 |
| **移动端渲染器** | `mobile/lib/src/ui/rich_ui.dart`、`mobile/lib/src/ui/lead_screen.dart`、`mobile/lib/src/backend.dart`、`mobile/lib/src/models.dart` | 纯 Flutter 原生 Widget + `CustomPainter`（折线图与流程图画布）、`RichUiStateStore` 状态保活、响应式断点适配与 `client.leadUiLive` 实况刷新。 |
| **自动化回归** | `node-app/test/rich-ui.test.mjs`、`mobile/test/rich_ui_test.dart` | 覆盖编译器边界、6 个内置来源和自定义数据集、流式到落盘状态保留、4 视口 Chromium 零溢出与 Flutter Widget 交互测试。 |

---

## 3. 原语清单与分层结构（`RichUiSpec` v1）

为了防止嵌套失控、保证窄屏可读性，块结构分为 **4 个严格层级**：

1. **原子叶块（`RichUiAtomicLeafBlock`，12 种）**：
   - `metrics`：KPI 指标卡，支持 `delta`、`tone`、`note` 与 `0–100` 进度条（`progress`）。
   - `grid`：2 列或 3 列对比卡片（窄屏自动塌缩为单列），支持键值项、说明正文与卡片内 `actions`。
   - `diff`：行级代码对比，后端预计算 `hunks`、`addedCount`、`removedCount`；双端支持「统一 / 仅变更 / 改后」切换。
   - `chart`：三种形态（`variant`）：
     - `bar`（默认）：横向占比条形图；
     - `line`：多系列折线/面积图（`categories` + `series`，双端支持图例开关与读数提示）；
     - `stacked`：多段彩色堆叠条（`stacks[].segments`）。
   - `table`：结构化表格，支持搜索框、数值/文本智能排序（`sortable`）、状态筛选胶囊（`filterColumn`，编译器在剪枝空列时自动重映射列索引）与行内按钮（`rowActions`）。
   - `checklist`：可勾选清单，带进度计数与可选一键汇总回填草稿（`submitLabel` / `submitPrefix`）。
   - `timeline`：状态时间线（`done` / `active` / `pending` / `blocked` / `failed`）。
   - `code`：等宽代码块（带文件名/语言标与一键复制）。
   - `callout`：语义提示条（`neutral` / `info` / `good` / `warn` / `bad`）。
   - `actions`：受控动作按钮组。
   - `decision`：声明式条件决策向导：
     - 字段支持 `single`、`multi`、`toggle`、`text` 与 `number`（数值滑块，含 `min` / `max` / `step` / `unit`）；
     - 支持 `showWhen: { field, equals }` 条件显隐（编译器校验禁止自引用或引用不存在字段）；
     - 支持 `estimates` 声明式零 JS 实时推演（`linear` / `product` 公式，桌面、手机与后端共用完全一致的计算规则和提交文案格式 `- 实时推演：...`）。
   - `diagram`：结构图（经后端净化后的 Mermaid 源码）。桌面端走 `mermaid.min.js` SVG + 缩放控制栏（`−` / `100%` / `+`，步进 20%）+ 源码切换；手机端走内置 `graph` / `flowchart` 原生 `CustomPainter` 画布 + 源码切换（非流程图语法自动优雅回退源码）。
2. **主从复合块（`master_detail`）**：
   - 左侧/顶部主列表（`title`、`subtitle`、`badge`、`tone`）+ 右侧/下方详情区（只允许包含 `RichUiAtomicLeafBlock`，**禁止嵌套 `master_detail`、`live` 或 `tabs`**）。
   - 响应式规则：桌面端容器 `>= 600px`、移动端 `>= 560pt` 时左右分栏；更窄视口自动切换为顶部横向主列表 + 下方详情，主列表 badge 强制 `white-space: nowrap` 单行不折行。
3. **宿主机实况块（`live`）**：
   - 由 `source` + 可选查询参数（`projectId`、`status`、`days`、`limit`、`binding`）构成，解析结果只允许包含 `RichUiStaticLeafBlock`（原子块或 `master_detail`），前端附带刷新按钮与解析时间戳。
4. **顶层页签块（`tabs`）**：
   - 仅允许出现在顶层 `blocks` 中（`2–6` 个页签），每个页签内可放 `RichUiLeafBlock`，**禁止嵌套 `tabs`**。

---

## 4. 宿主机实况真值源（`LIVE_SOURCES`）

| `source` | 用途 | 核心输出原语 | 关键参数 |
|---|---|---|---|
| `accounts_quota` | 账号池当前额度与可用性 | `metrics` + `chart(bar)` / `table` | `limit` |
| `pending_decisions` | 待用户拍板的卡片汇总 | `metrics` + `table` / `callout` | `projectId`, `limit` |
| `project_tasks` | 项目任务板状态与操作 | `metrics` + `table(filterColumn, rowActions)` | `projectId`, `status`, `limit` |
| `branch_changes` | 开放工作分支 git 变更审查 | `metrics` + `master_detail(diff + actions)` | `projectId`, `limit` |
| `schedules_status` | 定时任务运行状态与启停 | `metrics` + `table(filterColumn, rowActions)` | `projectId`, `limit` |
| `spend_trends` | 近 N 天花费、运行次数与 Token 趋势 | `metrics` + 双 `chart(line)` | `days` (`1–30`) |
| `dataset` | 自定义数据 | `metrics` + 可选 `chart` + `table` | `binding`, `limit` |

**新增实况源的硬性规则**：
1. 只能从经授权的来源只读推导，不得执行带副作用的命令或泄露密钥/token。
2. 必须在 `LIVE_SOURCES` 注册、在 `Lead.resolveLiveUi` 实现、在 `PRESENT_UI` 文档化，并在 `node-app/test/rich-ui.test.mjs` 补齐单测（覆盖真实宿主机格式解析与空状态）。
3. 返回的块必须能被 `compileRichUi` 再次通过校验，且在桌面端与移动端无需新增任何特判代码即可直接渲染。

### 4.1 绑定自己的数据

可以把 [销售示例 CSV](../../examples/lead-data/sales.csv) 作为附件发给领航，输入「按月份画销售额折线，单位是万，显示合计和订单明细，保留刷新按钮」。四个月共 680 万。模型只需指定数据的位置和列名。后端读取、校验、计算并生成图表，客户端点「刷新」会重读同一来源，不调用模型。

```json
{
  "type": "live",
  "source": "dataset",
  "title": "月度销售额",
  "limit": 20,
  "binding": {
    "path": "/lead/deliverables/sales.csv",
    "columns": ["月份", "销售额", "订单数"],
    "chart": "line",
    "aggregate": "sum",
    "unit": "万"
  }
}
```

- `binding.path` 取领航消息里已经发送的 `/lead/uploads/…` 路径、工作间的 `/lead/deliverables/…` 成果，或配合 `conversationId` 指向该对话已发出的文件（含 Agent 交付的文件和用户附件）。每次刷新都检查可读范围。新上传的同名文件有新路径，需要重新绑定。想持续追踪时，让 Agent 更新同一路径的成果文件。
- `binding.name` 对应下节的配置名，和文件路径二选一。请求里没有服务器地址、数据库路径、SQL 或认证参数。
- 文件使用 UTF-8 带表头 CSV 或 JSON 对象数组，最多 1 MiB、10000 行。CSV 支持引号、逗号、转义双引号及跨行字段。表头须唯一，最多 256 列。`columns` 按顺序选 1–10 列，每个列名最多 48 字。值限字符串、数字、布尔值和 null。缺列时报告错误。
- 首列是图表标签（1–24 字），第二列是数字，其他列进明细。`chart` 可选 `line`、`bar`，图表需要非负数。单个点先画条形图，数据增加后可恢复折线。`aggregate` 可选 `sum`、`avg`，按全部行计算。`unit` 只控制显示，数据应已按该单位换算。只需表格时省略图表和统计选项。
- 图表和表格按文件或查询结果原顺序取末尾 `limit` 行（1–20，默认 20）。时间序列应按时间升序提供。一次最多 4 个不同的自定义绑定。数据为空会显示「暂无数据」，刷新失败保留上次结果和时间戳，并提示原因。
- 生成时的结果和绑定随消息保存。刷新只更新当前客户端的视图，复制原始摘要、重启及历史消息仍保留生成时的数据。删除数据源配置会阻止后续读取，已有消息中的快照会保留。当前按需手动刷新，不做后台轮询。

### 4.2 可选的 HTTPS 和 SQLite 配置

在后端状态目录的 `lead/data-sources.json` 配置需要开放的只读来源。文件放在工作间的 `home` 目录之外，仅后端用户可读。没有配置时仍可使用附件和成果文件。以下内容展示配置格式，地址和数据库路径是示例。

```json
{
  "sales_api": {
    "kind": "https",
    "url": "https://reports.example.com/monthly",
    "rowsKey": "rows",
    "columns": ["月份", "销售额", "订单数"]
  },
  "sales_db": {
    "kind": "sqlite",
    "database": "/srv/reports/sales.sqlite",
    "select": "SELECT month AS 月份, sales AS 销售额, orders AS 订单数 FROM monthly ORDER BY month",
    "columns": ["月份", "销售额", "订单数"]
  }
}
```

将上例 `binding` 中的 `path` 替换为 `"name": "sales_api"` 或 `"name": "sales_db"`。领航工具描述只公布名称和可选列名。每次读取重新校验配置和列权限。只登记允许领航及配对设备查看的数据，列名和输出中不要含密钥。

- 配置上限为 64 KiB 和 32 个来源。名称由 1–96 个英文字母、数字、下划线、点、冒号或短横线组成。并发最多读 4 个不同的命名来源，同一个来源的并发调用复用同一请求。
- HTTPS 只向固定地址发 GET，拒绝重定向、URL 用户名和密码。不需要额外请求头。响应为 JSON 对象数组，或用 `rowsKey` 指向顶层的一个数组字段。只登记可信且无副作用的接口。
- SQLite 使用绝对路径和固定的 SELECT，独立进程以只读模式打开数据库，不加载扩展。查询应在 SQL 中筛选需要的记录，有明确排序。两种来源均限时 5 秒，结果限 1 MiB。
- `node-app/src/lead-data-sources.ts` 管理命名来源，`lead-sqlite.ts` 执行只读查询，`lead-dataset.ts` 将所有来源的行转换成同一组原语，再由 `compileRichUi` 校验。

---

## 5. 双端一致性与平台差异约定

- **必须 100% 一致的部分**：
  - 所有 15 种块结构的解析与展示能力；
  - `decision` 的 `showWhen` 显隐逻辑、`estimates` 数值推演结果与点击提交回填的草稿格式；
  - 6 个内置来源和自定义数据集的请求参数与刷新接口（`POST /v1/lead/ui/live`）；
  - 流式 `draftUi` 到落盘消息的状态键连续性、以及历史消息中多块面板（`>= 3` 块）的默认折叠行为。
- **允许按设备形态差异化的部分**：
  - 桌面端宽屏额外提供「固定到右侧抽屉（Pin）」；手机竖屏通过「展开/收起」和「全文弹窗」查看。
  - 桌面端 `diagram` 使用完整 `mermaid.min.js` SVG 与缩放栏；手机端保持零 WebView，使用原生 `CustomPainter` 渲染 `graph` / `flowchart` 并在不支持的图种上降级到可复制源码。
  - 折线图读数交互：桌面端为悬浮指针，移动端为点击/拖动点选。

---

## 6. 变更验收清单

修改智能 UI 协议、原语、实况源或任意一端渲染器后，合并前必须全部通过：

1. **端到端贯通**：新增字段必须同时打通 `rich-ui.ts` 编译 → `rich-ui.js` 桌面渲染 → `rich_ui.dart` 手机渲染 → 摘要回退（`summary`），不留半截占位字段。
2. **后端与桌面全量测试**：`cd node-app && env -u GROK_HOME npm test`（含 `test/rich-ui.test.mjs` 4 视口 Chromium 零横向溢出、状态保活、交互回调验证）。
3. **手机端分析与全量测试**：`cd mobile && flutter analyze && flutter test`（含 `test/rich_ui_test.dart`）。
4. **仓库守卫**：`bash scripts/verify.sh` 全绿。
5. **实机视觉复查**：对视觉改动至少抽查浅色与深色模式渲染截图，确认无文字截断、badge 换行、图表塌缩或横向滚动溢出。
