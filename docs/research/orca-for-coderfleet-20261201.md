# Orca 对 CoderFleet 的启发：调研结论与试点方案

日期：2026-12-01。全程只读：没有安装或运行 Orca，只读了它的公开源码、文档和 issue；CoderFleet 这边只读代码，没有改动。

标注：**[码]** 源码里看到的；**[文]** 只在文档里这么说；**[推]** 推断。Orca 的路径相对它的仓库根目录，CoderFleet 的路径相对本仓库。

## 0. 调研的是哪个 Orca

叫 Orca 的项目有好几个（星数是 2026-12-01 用 GitHub API 查的）：

| 候选 | 星数 | 是什么 |
|---|---|---|
| **[stablyai/orca](https://github.com/stablyai/orca)**（[orca.dev](https://orca.dev)） | 约 14.95 万 | 用自己的订阅跑一组 Claude Code、Codex、Grok 等智能体，有桌面、手机和远程运行时；带一个编排层，由主控智能体把活派给执行智能体 |
| [DimiMikadze/orca](https://github.com/DimiMikadze/orca) | 1,326 | 单个 AI 智能体，分析 LinkedIn 资料 |
| [echoVic/orca-agent](https://github.com/echoVic/orca-agent) | 520 | 单个终端编码智能体，基于 DeepSeek |
| [VirtusLab/orca](https://github.com/VirtusLab/orca) | 204 | 用 Scala 脚本定义开发流程 |
| [junkyard22/Orca](https://github.com/junkyard22/Orca) | 43 | Windows 上的多角色流水线 |
| [orca-cli/orca](https://github.com/orca-cli/orca) | 5 | Go 写的工作树编排工具 |
| [weill-labs/orca](https://github.com/weill-labs/orca) | 1 | amux 终端复用器的守护进程 |

stablyai/orca 的星数比其余候选高两到三个数量级，产品形态（多账号、桌面加手机、主控派活给执行者）也和 CoderFleet 同类，没有同样吻合的候选，所以选定它。

分析的版本：标签 `v1.4.286`，提交 `761f5274edab678710c2a97e797de6f827b9e301`（2026-12-01）。

## 1. Orca 的编排是怎么做的

### 整体模型

- **[文]** Orca 的编排有五个概念（`docs/site/content/docs/cli/orchestration.mdx`）：
  - Run：一次编排的命名空间，带主控智能体的收件箱。
  - Task：一个任务，任务之间可以有依赖，构成依赖图。
  - Dispatch：一个任务的一次派发尝试。
  - Message：收件箱里的消息。
  - Decision gate：决策门，用来卡住某个任务，等一个答复。
- **[文]** 这套编排在设置里标为"实验功能"（同一文件第 12 行）。
- **[推]** 在拉下来的编排代码里没找到这个开关，可能在没拉的代码里。

### 一个任务从派出到结束

1. **[码] 创建记录**：主控调用 `orca orchestration worker-start`，入口在 `src/main/runtime/rpc/methods/orchestration/worker/start/local-worker-start.ts:53`。它先写入任务、派发、执行者三条记录（`db/worker-dispatch/worker-dispatch-start.ts`）。
2. **[码] 准备工作目录**：可以用当前工作树、新建一个子工作树，或新建一个顶层工作树（`placement/worker-worktree-creation.ts:119`）。
3. **[码] 启动执行者**：启动终端里的智能体或聊天会话，默认等 60 秒确认就绪（`readiness/placed-worker-readiness.ts:34`）。
4. **[码] 注入开头说明**（`workers/launch/worker-dispatch-preamble.ts:97`），大意是：
   - 你是被派来的执行者，只做这一个任务，不要再派子智能体。
   - 有问题用 `ask`。
   - 结束时只发一次 `worker_done`，带上 taskId 和 dispatchId。
5. **[文] 主控结束本轮**：主控派完活就结束这一轮，不轮询。执行者回报、提问或停下时，Orca 会唤醒主控（`skill-guides/orchestration.md`）。
6. **[码] 校验回报**：收到 `worker_done` 后，先核对这次派发属于这个任务，并且发送者就是被派的那个执行者（`workers/lifecycle/lifecycle-reconciliation.ts:183-305`）。
7. **[码] 写入结果**：结果写进 `tasks.result`，字段有结果、正文、改动文件列表、报告路径等（同文件 :276-289）。
8. **[码] 自动关闭**：结算后 2 分钟关掉执行者的终端；如果智能体又开始干活，倒计时暂停（`shared/orchestration/workers/worker-auto-close.ts:56`）。

### 协作、通信与上下文

- **[码] 收件箱**（`db/messages/role-mailbox-delivery.ts`）：
  - 每个收件箱同一时刻只有一批未确认的投递，按先进先出取。
  - 确认在数据库事务里完成，旧的消费者来确认会被拒绝。
- **[码] 消息送达方式**：
  - 终端里的智能体：Orca 往终端里敲一行"你有 N 条消息，运行 check"（`mailbox/terminal-pointer/`）。
  - 聊天会话：整条消息作为新的一轮推进去（`mailbox/structured-mail/`）。
- **[码] 停下原因**：执行者停下的原因分为完成、出错、等输入、已退出、失联、启动失败等，都会变成一封升级信发给主控（`workers/turn-stops/worker-turn-stop-report.ts:19-32`）。
- **[码] 上下文**：执行者只拿到任务说明加开头说明。任务说明有字节预算，超了会被拒（`start/admission/worker-start-prompt-budget.ts`）。

### 调度与并发

- **[码] 自动调度器已停用**：`coordinator/coordinator.ts` 里有一个每 2 秒扫一次、最多同时 4 个执行者的调度器，但它的接口 `orchestration.run` 已列为停用（`shared/orchestration/orchestration-rpc-contract.ts:50`）。
- **[推] 实际由主控模型派活**：命令行里没有任何地方调用这个调度器，现在是主控智能体自己调 `worker-start`。
- **[文] 并发只靠提示**：指南里只叫主控"一次大约 4 个"。
- **[码] 没有强制上限**：派活路径上没有并发上限，公开 issue [#52192](https://github.com/stablyai/orca/issues/52192) 在要求加。
- **[码] 依赖图**：一个任务完成时，在同一个事务里把等它的任务放出来（`db/tasks/task-store.ts:209-231`）。
- **[码] 嵌套深度**：嵌套派发默认最多 4 层。

### 状态持久化与恢复

- **[码] 存储**：用 SQLite（`orchestration.db`，WAL 模式），数据库结构已经迁移到第 52 版。
- **[码] 状态迁移**：哪些状态可以转到哪些状态有白名单，进了最终状态就不能再出来（`db/lifecycle-transition.ts:71-99`）。
- **[码] 重启续跑**：打开"重启后继续工作"后，被中断的执行者在原对话里续跑一次；不打开就问人（`workers/restart-resume/`）。
- **[码] 防重复执行**：会改状态的命令带请求 ID，同一个请求不会执行两次（`db/mutation-receipts/`）。
- 公开 issue 暴露的问题：
  - [#52682](https://github.com/stablyai/orca/issues/52682)：同步执行 SQLite 让主进程卡 2–10 秒。
  - [#50899](https://github.com/stablyai/orca/issues/50899)：主控对话被删后，它的 Run 没人接管。

### 人工审批与权限隔离

- **[码] 权限请求转成升级信**：执行者（Claude）碰到权限请求时，Orca 通过权限钩子把请求挂住，转成发给主控的升级信（`workers/approvals/terminal-worker-approval-hold.ts`）。
- **[码] 谁能放行**（`rpc/methods/orchestration/access/worker-approval-access.ts:33-45`）：
  - 默认只有"人"能放行。"人"靠连接方式证明：桌面自身的进程通信，或已配对的手机；命令行调用不算人。
  - 智能体可以拒绝，但必须写理由。
  - 用户在设置里打开开关后，主控也能放行，同样必须写理由。
- **[码] 第一个答复生效**：同一个请求只认第一个答复，后来的答复都返回"已经不再等待答复"（`chat-worker-approval-prompt.ts:95,151-158`）。
- **[码] 隔离只到工作树**：执行者之间只隔离工作树，没有操作系统级的沙箱；用"当前工作树"启动的执行者和主控共用一个目录。
- 公开 issue [#41771](https://github.com/stablyai/orca/issues/41771)：执行者被重新打开后，丢了启动时给的权限参数。

### 失败、重试与取消

- **[码] 熔断**：同一条重试链里连续 3 次启动失败，这次派发就熔断，任务判失败，之后不能再"接着上一次重试"（`db/dispatch-context/dispatch-circuit-breaker.ts:1`，`task-start-claim.ts:77`）。执行者自己报失败不计入这 3 次。
- **[码] 停止要有证据**：确认进程停了才算停，不能确认就返回"停止结果未知"。另有一个"放弃"操作，只把派发作废，不杀进程（`db/worker-dispatch/worker-dispatch-stop.ts`、`worker-dispatch-abandon.ts`）。
- **[文] 不凭猜测清理**：沉默、超时、存活状态无法确认，都不能当作已经退出，主控不能据此自动重试或清理（`skill-guides/orchestration/references/recovery-and-cleanup.md`）。

### 可观测性

- **[码] 尝试事实表**：每次派发尝试有一张事实表 `attempt_observation_facts`，但拉下来的代码里只看到"执行者回报"这一类在写入。
- **[码] 关闭前存档**：关闭执行者之前，会存下它的对话记录或终端末尾（`worker-release-archive-capture.ts`），之后用 `worker-read` 还能读。
- **[码] 没有审计表**：消息读过只做标记、不删除；没有专门的审计日志表。

### 产物交接与复审

- **[码] 回报只有文字**：`worker_done` 只带文字说明和改动文件名列表，不带 diff，也不帮你合并。
- **[码] merge_ready 无人处理**：有 `merge_ready` 这个消息类型，但没有代码处理它。
- **[文] 复审靠提示词和人工**：
  - 复审是提示词层面的做法，例如"让 Codex 审一下再回报"，就是再派一个审查用的执行者。
  - 人工复审在桌面的 diff 界面上做，在改动行上写批注，再发回给智能体。

### 移动端

- **[文]** 手机 App 能在智能体需要你时推送提醒，也能在聊天里回复（README 第 94 行）。
- **[码]** 手机配对后算作"人"，能回答权限请求。

## 2. CoderFleet 现状（只读核对）

| 方面 | 现状 | 证据 |
|---|---|---|
| 领航怎么被唤醒 | 后端每秒调一次 `scan()` 去查，不是有事件就推。只处理三类事件：一轮结束、等权限、分支任务等复审 | `node-app/src/server.ts:1859`，`node-app/src/lead.ts:1068-1082` |
| 执行者提问 | 执行者**在一轮结束时**提问，领航已经能处理：普通对话走"一轮结束"事件，分支任务的对话走 job 事件。**一轮还没结束时没法提问并等回答**：`cf-task` 只有 show/progress/check/uncheck/done，没有提问 | `lead.ts:1073-1078`，`taskboard.ts:403` 起 |
| 执行者回报 | 回报按派发分文件写到 `.coderfleet-tasks/taskboard/<dispatch>.jsonl`，后端每 2 秒读一次，只读还在跑的派发。派发已结束后来的进展和交回会被拒收（"这次派发已经结束了"），但**只打到控制台，任务记录里看不到**。进展和交回**不会唤醒领航** | `taskboard.ts:308,320,416,463`，`server.ts:1044-1056` |
| 收回 | `recall()` 只把状态改成"已收回"，**不会停掉正在跑的那一轮** | `taskboard.ts:292-297` |
| 并发 | 每个对话同时只跑一轮；排队的消息最多 5 条；**没有按账号或全局的并发上限** | `follow-ups.ts:20` |
| 失败 | 60 秒内没启动就判失败；停止时按"中断 → 终止 → 强杀"升级，每步隔 20 秒；**失败的一轮不会自动重试** | `tasks.ts:19,22` |
| 独立分支 | 每个任务一个 `cf/<名字>-<id>` 分支加一个工作树；标准没达到就退回，最多 3 轮；之后跑一轮只读复审 | `jobs.ts:51`，`server.ts:432-470` |
| 复审账号 | 代码里**用的是同一个账号**（`server.ts:463-466` 的注释写着 "always on the conversation's own project and account"），但 `mobile/README.md` 和界面文案说的是"换个账号复审" | 见左 |
| 合并 | 领航能自己合并的条件：复审通过、标准全部完成、改动最多 10 个文件或 400 行、没有删文件 | `lead.ts:225,306` |
| 审批与审计 | 机器助手的每次调用都写审计；**用户和领航做的审批没有统一审计**，散在对话记录和领航的对话线程里 | `node-app/helper/src/audit.ts` |
| 通知 | 桌面和手机都只对对话本身发通知，**领航的卡片和任务面板的事件不发提醒** | `node-app/src/notifications.ts`，`mobile/lib/src/notifications.dart` |
| 两端一致性 | 任务面板和领航两端都有；领航的判断依据、对话级的分支任务、机器助手审计只有桌面有 | `server.ts:160-175`（手机可用的接口列表） |

## 3. 最终优先级清单

这一节是复核后的最终清单（取代第一版的排序）。复核改了两处说法：

1. **只有 Claude 能在同一轮接到答案。** 一轮进行中能接收插进来的消息，这个能力只有 Claude 的执行器声明了（`node-app/src/claude-worker.ts:297` 的 `capabilities` 含 `message`；`node-app/src/tasks.ts:505` 在没有该能力时拒绝）。Codex 等其他类型的执行器没有，它们的答案只能在这一轮结束后，作为下一轮送进去。
2. **iOS 本地通知不能当可靠的后台推送。** 手机 App 的通知只在 App 退到后台时发出，iOS 会把后台的 App 挂起，挂起后就收不到（见第 2 节"通知"一行）。所以"提醒推到手机"在桌面上是确定的，在 iPhone 上只在刚切走的一小段时间有效；要可靠，需要接 Apple 的推送服务，不在本轮范围。

### 值得做的（按建议顺序）

| 顺序 | 事项 | 现状（已核对） | 做法 | 复杂度 |
|---|---|---|---|---|
| 1 | 收回时真的停掉那一轮 | `recall()` 只改状态（`taskboard.ts:292`），路由里也没有停轮的调用（`server.ts:1735`）；任务被"放弃"时同样只标"已收回"（`taskboard.ts:237`），执行者还在继续改代码 | 在 server 路由里先停掉那一轮，确认停了才标"已收回"，停不掉就标"停止未知"；放弃任务走同一条路径 | 低 |
| 2 | 复审的界面文案和实际对不上 | 桌面和手机界面都写"做完自动换个账号复审"（`ui/js/taskboard.js:544`、`mobile/lib/src/ui/tasks_screen.dart:1047`、`mobile/README.md:21`），代码实际是同一个账号复审（`server.ts:472-490`，`account = target.account.name`） | 先把文案改成实话；是否真的换账号见下面的后续选项 | 文案低 |
| 3 | 被拒的迟到回报留痕 | 派发结束后的回报被拒收，但只打到控制台（`server.ts:1052`），任务记录里看不到 | 写一条任务日志"迟到的回报，已拒收"。按派发 ID 拒收本身已经有（`taskboard.ts:308,320`） | 低 |
| 4 | 执行者可以提问（`cf-task ask`） | `cf-task` 只有 show/progress/check/uncheck/done（`taskboard.ts:403` 起）；一轮结束时的提问领航已能处理（`lead.ts:1073-1078`），缺的是一轮中途提问 | Claude：原地等答案接着干；其他账号：结构化提问加选项，答案在下一轮送入。带回退开关 | 低到中 |
| 5 | 领航卡片和任务面板事件的通知 | 通知只针对对话的"等批准、完成、失败"（`notifications.ts:17`） | 桌面直接做；手机按上面第 2 点，只做 App 在后台时的本地通知 | 低 |
| 6 | 审批审计统一记录 | 机器助手有审计（`node-app/helper/src/audit.ts`），用户和领航做的审批没有统一记录 | 用一个 jsonl 文件记谁批的、什么渠道、理由 | 低到中 |

### 不做的

| 事项 | 理由 |
|---|---|
| SQLite 状态库、请求回执表 | 和项目"一次同步完成读、改、写"的规矩冲突；Orca 自己的同步 SQLite 已造成主进程卡顿（[#52682](https://github.com/stablyai/orca/issues/52682)） |
| 跨机器派发、Bot 人设、Slack/Linear 接入 | 超出 CoderFleet 当前范围 |
| 往终端里敲一行提示叫智能体去查信 | CoderFleet 的执行者是 SDK 进程，直接往对话里发消息更可靠 |
| 按依赖图自动批量派活 | Orca 自己也把自动调度器停了，交给主控模型 |
| 熔断（连续 3 次失败就停） | 只有加了自动重试才需要；CoderFleet 失败不会自动重试 |
| 每账号并发上限 | Orca 自己也没做（[#52192](https://github.com/stablyai/orca/issues/52192)）；没有证据表明 CoderFleet 现在出过并发问题 |
| 状态迁移白名单 | 没有已知 bug 要它来修，价值低 |

### 后续实施时才定的选项（不属于本轮调研）

- **复审是否真的换账号**：做法是优先从同类型的其他账号里选一个，没有可用账号再退回原账号，并在复审记录里写明实际用了谁。不做的话，就只保留第 2 项的文案修正。
- **提问的覆盖范围**：全部账号类型都做（其他账号只有结构化提问，没有原地等待），还是先只做 Claude。
- **审批审计、iPhone 可靠推送**：是否做、做到什么程度。

### 这次调研没覆盖到的

CoderFleet 的核心目标是多账号合并额度，现在没有按额度自动选账号或切换，用量只用来显示（`node-app/src/usage.ts`）。Orca 的 README 提到能看额度、切换账号而不用重新登录，这次没有读这部分源码，不能判断它值不值得借鉴；要判断需另做一轮调研。

## 4. 最小试点方案（草案，等用户点头才实现）：执行者一轮中途提问，唤醒领航

本节是第 3 节第 4 项的方案草案，本轮不实现。按复核结果，下面"唤醒领航、原地等答案"的完整效果只适用于 Claude 账号；其他账号只能做到"结构化提问加选项，答案在下一轮送入"。手机端的提醒受第 3 节第 2 点限制。

**为什么做**：执行者在一轮结束时提问，领航已经能处理（`lead.ts:1073-1078`）。缺的是一轮还没结束时就提问、并停下等回答再接着干。现在只能结束这一轮再问，或者不问就往下做。

**改动边界**（只动下面这些，不碰容器、账号、代理）：

- `node-app/src/taskboard.ts`：
  - 回报脚本里加 `ask "问题" [--options a,b]`。
  - 报告类型加"提问"。
- `node-app/src/server.ts` 的 `syncTaskReports`：读到"提问"时给领航排一个事件。
- `node-app/src/lead.ts`：处理这个事件。
  - 能从任务目标、验收标准和你定过的规则推出答案的，用现有的 `reply` 发进那个对话。对话还在跑就作为跟进消息，已经停了就排成下一轮。
  - 推不出答案的，或者规定必须问你的（删除、推送、密钥），出一张"问题"卡片给你。
- 界面：桌面 `node-app/ui/js/lead.js`、`taskboard.js`，手机 `mobile/lib/src/ui/lead_screen.dart`、`tasks_screen.dart` 显示"等回答"和回答内容；手机再加一条本地通知。

**两端验收**：

- 在桌面和手机上各派一个任务，让执行者在一轮进行中跑 `ask`。5 秒内领航要有动作：要么在对话里答复，要么出一张问题卡片。
- 在手机上点卡片作答后，执行者能收到，或者在下一轮收到，然后接着干。
- `cd node-app && npm test` 全部通过。
- `cd mobile && flutter analyze && flutter test` 全部通过。

**失败回退**：

- 领航设置里加一个开关"执行者提问交给领航"。关掉以后，`ask` 只当作普通进展记下，并给你出一张卡片，相当于回到今天的行为。
- 回报文件格式只加字段，旧格式照常能读，不用迁移数据。

**验证指标**（试点两周）：

- 一轮中途提问到得到回答的中位时间。
- 这类提问里领航自己答掉的占比，以及被你撤销或纠正的次数。
- 任务停在"卡住了"的次数，以及执行者瞎猜导致复审退回的次数。这两项应该下降。

## 5. 没有验证的部分

- 以上都是读代码得出的，没有运行 Orca 对照实际行为。
- Orca"实验功能"开关的位置，以及 `artifact_git` 那类事实有没有在别处写入，在拉下来的代码里没找到。
- CoderFleet 这边的关键行经过两位独立复审人逐个核对；其余部分是读代码后的汇总，没有运行验证。
- 第 3 节的两处复核修正（只有 Claude 能在同一轮接到答案、iOS 本地通知不可靠）依据的是 `claude-worker.ts:297`、`tasks.ts:505` 的代码和手机通知模块的既有行为，没有在真机或容器里运行验证。

## 来源

- Orca 仓库：https://github.com/stablyai/orca （v1.4.286 @761f5274）
- 编排文档：https://orca.dev/docs/cli/orchestration
- 公开 issue：
  - [#52682](https://github.com/stablyai/orca/issues/52682)：同步 SQLite 卡主进程
  - [#52192](https://github.com/stablyai/orca/issues/52192)：要求加并发上限
  - [#50899](https://github.com/stablyai/orca/issues/50899)：主控对话删除后 Run 无人接管
  - [#41771](https://github.com/stablyai/orca/issues/41771)：执行者重开后丢失权限参数
- 第三方介绍：https://betterstack.com/community/guides/ai/orca-ai/
