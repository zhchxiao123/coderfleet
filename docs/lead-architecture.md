# 领航（lead）现状架构

> 2026-12-14 起按 [`docs/plans/lead-rebuild.html`](plans/lead-rebuild.html) 重做，第 1、2 步已做：你和领航说的话接在落盘的会话上、思考量、读对话可翻全文；各处各跑各的（你的话不排在对话事件后面，各任务互不排队），任务里的对话一轮结束接在这件任务的会话上，你在它回话途中补的话并进那一轮。等批准、合并这类要授权的事仍是从零开始的单次运行（有意隔开）；逐件判断的旧流程和授权格子后面几步再换。
> 2026-12-14 第 4 步的一部分已做：规矩、记忆、打法改成领航目录里三份你能直接改的文字（`lead-files.ts`），旧的记忆条目、依据引用、打法步骤状态机和频道/任务备注已删，原有内容首次启动时搬进这三份文字。
> 2026-12-13 更新了任务委托、隔离执行与复审。早期架构图以 597acc3 为基础，最新操作方式见[频道与任务](jobs.md)。
> 浏览器直接看图：[`lead-architecture.html`](lead-architecture.html)（内嵌 SVG，不联网也能开）。

## 结论

- **领航是后端进程里的一个对象**（`node-app/src/lead.ts` 的 `class Lead`），不是单独的服务，也不是容器里的 agent。它用**给领航选的模型**（`models.conf` 里的一个，`config.conf` 的 `LEAD_MODEL` 指名，没指名用第一个；不占池子里的账号）在后端进程里跑 pi 的 agent 循环（`lead-engine.ts`，pi SDK 打包在 `dist/vendor/pi`，pi 自带的文件/命令工具全部去掉）。
- **你和它说的话接在落盘的会话上。** 每个说话的地方一条：全部（`lead/sessions/main`）、每个频道、每件任务各一条（`lead-engine.ts` 的 `session`）。之前说过什么，模型下一次和重启后都读得到；「现在的情况」（规矩、各对话状态、项目、任务）每次重新写进系统提示词，不进会话记录，所以不会越积越多。上下文快满时由 pi 压缩。
- **思考量**（关 / 低 / 中 / 高，默认高）存在 `state.json` 的 `thinking`，两端在模型菜单里改（`PUT lead/model {thinking}`），每次运行都带上；模型目录里写明不会思考的模型不带，只认自适应思考的按它的方式带。一次回答的长度不再压到 4096：目录里有的模型按它自己的上限（最多 32000），目录里没有的按 8192。
- **规矩、记忆、打法是三份文字**（`lead-files.ts`，在 `<stateDirectory>/lead/home/`：`rules.md`、`memory.md`、`playbooks/<slug>.md`，0600，写时先写临时文件再改名）。两端在「规矩」页整段读、整段改（`GET lead/knowledge`，`PUT lead/knowledge/rules|memory|playbook`）；保存带着读到的那一版（`base`，内容的哈希），这期间变了就拒绝并说明（409），所以一端不会悄悄盖掉另一端的改动或领航自己加的那一行。字数上限：规矩 8000、记忆 16000、每套打法 8000、打法最多 50 套；规矩和记忆整份进提示词，所以这也是一次运行带得动的上限。
- **文字只帮它判断，不给权限；它能自己办什么仍在代码里定。** 规矩一行一条，用那句话本身的哈希当编号（`ruleId`；开箱那一行「读文件、改文件、跑测试：直接批」是 `r1`，只管审批），代办审批和回答必须引用文件里现有的一条。写进代码的两条（合并门槛 `r2`、固定规矩）不在文件里，提示词里照说、页面上列在文字旁边。`state.json` 的 `rulesSeal` 记着规矩文件「你最后一次保存、或经你同意加了一行」时的版本：文件被别的东西改过（工作间、编辑器）时，领航一条也不照办、也不往里加，页面提示你看一遍再保存。记忆不进有可能授权的运行（审批、选择题、合并）。
- **谁能写这三份文字。** 你自己直接改。领航只在你同意时写：你说「记成规矩：…」（`add_rule` 只认这句原话）、卡片上勾「记成规矩」、你说「记住：…」（不调模型，记到你说话的那个频道或任务的小节）。别的它先出一行「记住？」（`propose_memory`，`to` 写 `memory` 或 `rules`；你没照它的建议办时也会出），你点了才写（`POST lead/remember/<id>`）。带授权意思的话不当记忆记。打法只在你这句话让它存或改时写（`write_playbook`，只在你说话的那次运行里有）；`start_work` 的 `playbook` 把整套文字跟在第一条消息后面，不再按步骤跟踪。
- **旧数据搬一次。** 没有 `rules.md` 时（`Lead.migrate()` → `lead-files.ts` 的 `carried`）：`state.json` 里的规矩、记忆（按项目分小节，带理由和查证时间）、旧经验、打法（当前版本写成编号步骤），以及任务面板里每个频道和任务的备注，全部写进三份文字；旧字段原样留在原处（`State.past`），不再读，所以退回旧版本还找得到。旧线程里带 `basis`、`play` 的行照常加载，只是不再画「依据」；还没定的旧「记住？」「存成打法？」仍然可以点。
- **它怎么知道对话停下了：轮询。** 后端主循环每秒调一次 `lead.scan()`（`server.ts` 里的 250 ms 定时器，`titlesTicked` 那一段），从回合记录里找新的 `permission`（等批准/等回答）、新结束的回合、「做完为止」活的状态变化；不是推送，`runner.onFinish` 没有通知领航。
- **各处各跑各的（`lead.ts` 的 `going` / `laneOf` / `pump`）。** 一条「道」同时只有一个模型运行，道与道并行：全部（`main`）、每个频道、每件任务各一条，不在任务里的对话每个一条。你的话不等任何对话事件（只等你自己前一句的回答：不管在哪说的，一次回答一句，页面上只有一个「正在回答」，见 `startable`）；对话事件最多 4 件同时处理（`EVENT_RUNS`）；同一件任务的事件按先后一件一件来（一条落盘会话只有一个写入者）。每个运行自己的草稿、当前步骤、运行的 id、停止开关放在它的 `Run` 里，用 `AsyncLocalStorage` 找到（`current`）；运行之外的代码（界面上点的操作、每秒的扫描）没有「当前运行」，写进线程的行不会被算到正在跑的那一轮头上，只有页面视图会被指给一个运行：你的话那一轮（别的在视图的 `going` 里逐条列出）。
- **任务里的对话一轮结束，接在这件任务的会话上**（`decide()` 里的 `keptFor(keptName('task', …))`）：你在任务里说过的话、上一轮它怎么定的，模型都读得到。等批准、等回答、合并这类要授权的事不进任务会话，仍从零开始：别的对话写的东西不能影响一次授权。
- **你在它回话途中补的话并进那一轮**（`say()` → `Run.add`，引擎的 `onOpen` / `onTaken`，pi 的 `steer`）：同一处（全部、同一频道、同一任务）正有一轮在办你前一句话时，新说的普通一句话直接交给那一轮的模型，在它下一步之前读到；它正在写最后的回答时说的，会再多跑一圈。线程里那行带 `into`（并进了哪一句的运行），不进 `pending`，两端显示「一起处理」，回答排在两句下面。带附件的、任务页按钮触发的、措辞本身就是指令的（`记住：`、`记成规矩：`、`批准`、`收下并合并`、交给领航这类，`instruction()`：这些只按它自己那句话判断算不算数）、以及前面还有话在排队时说的，仍各自一轮（排队，保持先后）；接着外部工具结果往下办的那一轮不收新话。并进去的话里提到的项目、验证要求、要不要复审，和第一句一起算（`handleUser` 的 `everything()`）。那一轮在模型读到之前就结束了（被停止、出了卡片、出错），没读到的话自动另起一轮，不会丢（之后不再显示「一起处理」）；后端在那一轮中途重启，重启提示里会写「连同后面补的 N 句」。
- **每件事是一次模型运行**：先过代码里写死的规则（`mustAsk` / `dangerous` / `mergeBlockers` / 每小时 120 次 / 连续代回 3 次），过了才让模型判断；模型要么调用动作工具，要么 `ask_user` 出一张卡片。
- **它只做决定不干活**：所有动作都走 App 和手机请求用的同一组函数（`LeadHost`，在 `server.ts` 里实现）——批准/回答走 `answerPermission → runner.decide`，回话走 `sendMessage`，收下走 `acceptJob`，开新活走 `workMode`（lead.ts，定带不带独立分支和复审）+ `newConversation + sendMessage({job, answer})`。代码、提交、合并都是原对话自己的 agent 做。
- **`run_command` 在后端所在那台机器的 Docker 里执行**：`docker exec <该对话账号的项目容器> bash -c 'cd <活的工作目录或 /workspace> && …'`（`server.ts` 的 `exec` → `docker.ts shellText`，120 s 超时）。后端是本机的就在本机 Docker，后端装在远程 SSH 主机上就在那台主机的 Docker；**不在用户自己的机器上跑**，也不经过机器助手（helper）。能跑什么由代码定：先过固定规则，再过查证命令白名单（`lead-commands.ts`），不在名单里的不进容器。
- **合并需单独授权。** 任务分支先根据需求和实际改动决定是否进行独立只读复审。跳过复审不会产生通过记录。自动合并还要检查授权、复审结论、改动规模和复审后内容是否变化。最终交付验收单独核对任务目标和各端证据。
- **自动操作只处理已委托的任务。** 领航派发的执行对话或用户明确委托的对话由 `LeadBoard.delegated()` 选出。仅关联、暂停、稍后、已完成和已交接的旧对话都不会进入自动处理。每秒扫描，执行前复查。
- **桌面和手机看同一份状态**：都长轮询 `GET lead/changes`（etag，最多等 20–25 s）。差别：手机不能开关领航（`PUT lead/settings` 不在 `DEVICE_ROUTES` 里）。
- **每一轮做了哪几步，两端都看得到（`lead-steps.ts`）。** 模型每调用一次工具是一步：一个大白话标题（`stepTitle`，表里没有的工具显示「使用工具」）、它是对着什么做的（`stepTarget`：对话、任务、卡片、项目按名字，文件只给文件名和所在目录，命令只给程序名，比如 `git diff`，绝不带参数）、成没成、以及模型在这一步之前自己写的那句话。调用的输入原文和输出都不进视图。步骤写在 `thread.jsonl` 里（`chat_step` 行，开始一行、结束一行，同一个 id 以后一行为准），重启后照样重放；内存里每一轮最多留最近 60 步、最多留最近 400 轮。你的话那一轮的步骤挂在你那句话下面（视图里那一行的 `progress`），对话事件那一轮的步骤挂在它写下的第一行上（那一行的 `steps`），两端都折成一行「执行过程 · N 步」。
- **正在处理的事件逐条列出（视图的 `going`）。** 你的话那一轮仍然用 `working` / `run` / `chatTurn` / `liveRun` / `draft` / `step` 这几项；对话事件的运行每个一条：`run`（给「停止」用的名字，`POST lead/stop {run}`）、`label`（这件事是什么）、对话和任务、`step`（现在在做的一步）、`steps`（已经做过的）。两端在对话末尾各画一行，各有自己的「停止」；输入框的「停止」只停你的话那一轮。`working` 只要有任何一轮在跑就不是 null。

## 1. 进程与机器边界

| 边界 | 里面是什么 | 怎么跨过去 |
|---|---|---|
| **桌面 App 渲染进程**（Electron BrowserWindow） | `node-app/ui/js/*.js`，领航页是 `ui/js/lead.js` | `preload.cjs` 的 `coderFleet.request` → IPC `backends:request` |
| **桌面 App 主进程**（`node-app/src/desktop.ts`） | 后端连接配置、系统通知（`notifications.ts`） | 带主 token 的 HTTP 请求到后端；远程后端经 SSH 端口转发（`remote.ts`） |
| **手机 App**（`mobile/`，Flutter） | 领航页 `mobile/lib/src/ui/lead_screen.dart` | 设备 token 直连后端 HTTP（局域网 / Tailscale / 反向隧道），只能走 `DEVICE_ROUTES` 里的路由（`server.ts:157`） |
| **后端进程** `serve`（Node，`server.ts`；本机时由 App 以分离进程启动，`local-backend.ts`；也可装在远程主机） | HTTP 路由、回合调度 `TaskRunner`、`Jobs`、**`Lead` 对象和它的 pi 引擎**、主循环定时器 | 对容器：`docker exec`（`docker.ts`）+ 绑定挂载的项目目录里的文件（`.coderfleet-tasks/`）；对系统模型：HTTPS（可选经 `SYSTEM_LLM_PROXY`） |
| **项目容器**（每个 项目×账号类型 一个，`compose.ts` 的 `container_name: <type>-<project>`，项目目录挂到 `/workspace`） | 各 AI 的 worker（`claude-worker.js`、`codex-worker.js`、`acp-worker.js`…，`tasks.ts WORKERS`），活的 git worktree `/workspace/.coderfleet-work/<id>`；领航的 `run_command` 也在这里执行 | 由后端 `docker exec` 分离启动；事件写回 `.coderfleet-tasks/<turn>.log`，审批/插话从 `<turn>.control` 邮箱读（`control.ts`） |
| **系统模型 API**（Anthropic / OpenAI 兼容） | 领航的「脑子」 | 后端进程直接发请求；不经过任何账号容器 |
| 机器助手（`helper/`，宿主机上单独的程序） | 容器里的 agent 要在宿主机上跑命令时的确认卡片 | 领航**不碰**：凡是 `HELPER_CARD` 开头的审批一律交给用户（`mustAsk`） |

## 2. 分层

### L1 界面层

| 端 | 文件 | 职责 |
|---|---|---|
| 桌面 | `node-app/ui/js/lead.js` | 领航页：顶部「正在跟的对话」面板（`view().watching`，按项目分组、项目筛选 chip、折叠 ▾/▸，折叠状态存 `localStorage['cf.leadWatchFolded']`；在跑的行有「停下」→ `POST turns/<turn>/cancel`；只是提醒的行有「我知道了」→ `POST lead/dismiss`）；线程（`did` 一行淡字、`ask` 卡片、`seen`、`note`、用户/领航的话）；卡片按钮 → `POST lead/asks/<id>`；撤回 → `POST lead/undo/<id>`；事件那一轮写下的行下面折着「执行过程 · N 步」（那一行的 `steps`，点开是每一步的标题、对象、成没成和它之前的那句话；不再向后端另取）；对话末尾列出正在处理的事件（`going`），每条有自己的「停止」；输入框 → `POST lead/messages`，运行中空输入时按钮变「停止」→ `POST lead/stop {run}`；开关 → `PUT lead/settings`；`CF.lead.watch()` 长轮询 `lead/changes`。卡片节点在重绘之间复用（`cards` Map），不丢正在选的选项。 |
| 桌面 | `ui/js/app.js`、`ui/js/chat.js` | 侧栏「领航」一行和等你数（`lead.waiting`）；对话页「交给领航」按钮 → `POST lead/board`；回合里标出「领航批准」「领航 替你回」（来自 `turn.lead` = `Lead.marks()`）。 |
| 手机 | `mobile/lib/src/ui/lead_screen.dart`、`state.dart`（长轮询）、`backend.dart`（`leadChanges/leadSay/leadAnswer/leadDismiss/leadStop/leadUndo`） | 同样的面板（含「停下」）、线程、卡片、附件；运行中空输入时发送键变「停止」；开关只读；和桌面一样有折着的「执行过程」和正在处理的事件列表（只占一行的记录点开后才显示它的执行过程）。⋯ 里「规矩」「记忆」「打法」三栏是能直接改的文字（`leadKnowledge/leadSaveText/leadSavePlaybook`），和桌面「规矩」页同一套接口。 |

### L2 领航服务 / 会话中枢（后端进程内）

| 文件 | 职责 |
|---|---|
| `node-app/src/lead.ts` `class Lead` | 状态（开关、规矩、manual、handled、dismissed）、线程、事件感知 `scan()`、队列 `pump()`、三种对话事件的处理 `handlePermission / handleFinished / handleJob`、用户的话 `handleUser`、固定规则与限额、卡片回答 `answerAsk`、撤回 `undo`、给界面的 `view()`/`marks()`/`asking()`/`reminders()` |
| `node-app/src/lead-engine.ts` `run()` | 一次模型运行：pi `createAgentSession`，只注册调用方给的工具，无 AGENTS.md/skills；给了 `session` 就接着那个目录里落盘的会话（用户的话），不给就是内存里的一次性会话（对话事件）；`thinking` 是思考量；流式文字、重试 2 次、上下文压缩；`limitMs` 超时与 `signal`（停止）都用 `session.abort()` |
| `node-app/src/lead-steps.ts` `LeadSteps` · `stepTitle` · `stepTarget` | 一步在两端显示成什么：工具名到标题的表、从输入里只取名字的规则、内存里按「挂在哪一行」存的步骤（有上限） |
| `node-app/src/server.ts`（`new Lead(..., LeadHost)` 和 `lead/*` 路由） | 把领航接到后端其它部分：`LeadHost` 的 13 个函数（llm · conversations · turns · liveTurns · job · changes · answer · send · accept · stop · exec · projects · start）；HTTP 路由；`conversationList` 里对「领航在跟」的对话改写 `attention`（停下的事先给领航，出了卡片才算等用户）；每秒 `lead.scan()` |

### L3 工具执行层

模型能调的工具按运行种类不同（`lead.ts` 里 `LOOK` / `ASK` / `decide()` / `handleUser()`）：

| 工具 | 何时有 | 实际执行 |
|---|---|---|
| `read_conversation` | 都有（对话事件限当前对话，写别的对话直接拒） | `Lead.lookAt` → `host.turns()`：默认最近 6 轮的提示、工具、回答（`first`、`count` 读任意一段，最多 12 轮；一轮的回答给最后 20000 字，更长的用 `turn`、`offset` 一页页读，整个对话都读得到）；内容里的 `</对话内容>` 和行首的 `#` 会被换掉，关不掉围栏、也起不了提示词里的小节；用户在回合里插的话，每轮用户附的文件和 AI 用 CF_SEND 发出的文件（`turnFiles`，相对项目的路径） |
| `read_file` | 都有（对话事件限当前对话，写别的对话直接拒） | 只读 `turnFiles` 列出的文件（该对话任一轮的附件或 CF_SEND 文件，代码里引用的标记不算）；`host.file` → `files.ts` 的 `resolveInside`（真实路径要在目录里，符号链接逃出去就拒；做完为止的活没结束时，AI 发出的文件在它的 worktree 里找，附件仍在项目根的 `.coderfleet-uploads/`），和文件面板、手机下载 CF_SEND 同一道闸。图片随工具结果给模型看（≤5 MB；pi 目录里不认识、或认识但不收图的模型只收到一句「图片略去」），文本给内容（≤40000 字），PDF 和其它二进制只说读不了。文件留在项目里，不复制给领航 |
| `job_status` | 都有（对话事件限当前对话） | `host.job()` + `host.changes()`（`jobs.changes`，容器里 `git diff`） |
| `run_command` | 都有（对话事件限当前对话；用户的话要写 `conversation`） | 两道闸，任一命中都不执行、不进容器：先 `dangerous(command)`（固定规则：删除/git clean/reset --hard/push/tag/publish/deploy/sudo/curl\|sh/密钥路径，命中让模型 `ask_user`），再 `checkOnly(command)`（`lead-commands.ts` 的**白名单**：读文件、只读 git、跑测试、看进程/磁盘；变量、`$'…'`、花括号展开、命令替换、子 shell、后台、here-doc、重定向写文件一律不行（检查的和执行的会不一样）；不加引号的通配符只给纯读命令（展开后可能变成好几个词、或以 `-` 开头变成选项；要用就加引号交给 git、`node --test` 自己匹配）；长选项的缩写和全称一样对待；注释（`#`）不行，`<` 读入的只能是普通路径；放行的读命令里能写文件或跑程序的选项另外挡（`git grep -O`、`find -exec`、`sort -o`…），跑测试的工具每个只认一小份选项白名单（筛选、输出详略），更新快照、写报告、加任务、加载代码都不行，给它的文件/包/筛选只能在项目里（相对路径或 `/workspace` 下面；`node --test`、`pytest`、`dart test`、`npm test --`、jest、vitest 拿到的只能是测试文件或测试目录（`test_a.py`、`a_test.go`、`a.test.mjs`、`a.spec.ts`、`tests.py`，或 `test/`、`tests/` 下面），不能是别的脚本（`run_tests.js` 这类跑测试的脚本也不算）或 `node_modules` 里的，`cd` 也进不了 `node_modules`；`timeout` 后面只能是命令，不能是变量赋值；`cargo test --` 后面只放行挑选和输出的选项（`--nocapture`、`--exact`…）、`cargo clippy --` 只放行 `-D`/`-W`/`-A`，不能 `--logfile`、`--emit`，`go test` 不能带 `--`；不能是 `/dev/stdin` 这类别的绝对路径、`..`、工具自己会展开的花括号和方括号、`@文件`；只认普通字符，没有 dart 会解码的 `%2E%2E/`、`file:///`），`cd`、`git -C`、`--git-dir`、`--work-tree` 只能指向项目里的子目录，`npm`/`pnpm`/`yarn` 只跑名字不带 fix/update/write/watch 的 test/check/typecheck 脚本，只转交路径和 `--grep=`、`--testNamePattern=` 这样的筛选；指向文件的选项值（`tsc -p`、`mvn -pl`）只能在项目里（`python3 -m …` 必须写成 `python3 -P -m …`，当前目录里的同名模块顶替不了 pytest、unittest、json.tool；unittest 只认 `discover -s 测试目录`、模式只能是测试文件名、不许 `-t`，因为它会调用给它的任何可调用对象，discover 又会导入匹配到的每个模块；`go test 包` 仍可能指到标准库里的测试，算已知边界），`npx` 只认 `npx --no -- <工具>`（不带 `--no` 没装时会下载同名包来跑，不带 `--` 后面的选项会被 npx 自己吃掉）；固定规则也查分词后的词和 `<` 读入的文件名，引号藏不住密钥（`cat '.e'nv`、`cat <.env`），带通配符的路径不能进隐藏目录或 `~`（`.env*`、`~/.ss?/id_*`）——但通配符恰好匹配到不隐藏的密钥文件（当前目录里的 `id_rsa` 被 `cat *` 读到）仍守不住；`timeout`、`xargs` 自己的参数不能带通配符；短开关不能带 `=…`（老版 argparse 会把 `-q=c文件` 读成 `-q -c 文件`）；固定规则把 `/proc` 下带 `environ` 或通配符的路径都算作密钥，`ps e`、jq 的 `env`/`$ENV` 不放行（都会打出环境变量）；往下搜项目外目录的常见写法会被拒绝（`grep -r`、`rg`、`find`、`diff -r`、`git diff --no-index`、`sort --files0-from`），`xargs` 只接 `find`、`git ls-files`、`grep -l`、`rg -l` 原样打印的文件名（不能 `find -printf`、不能自带 `<`）、接 grep 要以 `--` 结尾，jq 的程序只能写在命令行上。这些只是收窄查证能读到的范围，**不保证读不到密钥**：查证本来就要读，run_command 能读到容器里能读的文件，固定规则按命令里写出的名字认密钥，读命令往下读的办法也比这些规则知道的多；没按密钥名字出现的文件（项目自己的 `.env` 被 `grep -r .` 读到、`cat *` 匹配到 `id_rsa`）仍可能被读到。这是已知边界；`;` `&&` `\|\|` `\|` 连起来的每一段都要在名单里；挡下时告诉模型能跑什么）。都过了才执行，而且执行的不是模型写的原文，是检查器读出的词逐个重新加引号拼成的命令（`asChecked`，只有校验过的通配符、`$((数字))`、开头的 `~/` 不加引号），shell 不会再读出别的意思：`host.exec` → `docker exec` 项目容器，工作目录 = 活的 worktree 或 `/workspace`，120 s；输出给模型 ≤8000 字、存证据 ≤1500 字。被挡的步骤记进运行记录的 `blocked`，桌面时间线显示「没跑：原因」。（2026-11-29 起；之前只有黑名单。） |
| `ask_user` | 都有 | 结束运行 → 出 `ask` 卡片（问题 + 倾向 + 证据） |
| `approve` | 审批事件 | `host.answer` → `answerPermission` → `runner.decide` → 写 `.control` 邮箱 `approval-<id>` |
| `answer_question` | 选择题事件 | 同上，`answer-<id>` |
| `reply` | 回合结束 / 活待收下但还不能收 | 发出前再查一次：对话最新一轮仍是要回的那一轮、且没有回合在跑才发，否则作废（不发话、不出卡，不往用户刚开的回合里插话）；发时 `host.send` → `sendMessage` 开新回合（开不起来时排进 follow-ups）。回合结束后的回话只用于「接着查」「接着做用户交代过的事」或规矩写明的回法；话里有合并、推送、发布、部署、删除、往外发（`OUTWARD`）的在代码里拒掉、改出卡片；发出去的话末尾另起一行带 `REPLY_BOUNDARY`（只做能退回的事） |
| `nothing` | 回合结束 | 写一行 `seen` |
| `skip` | 回合结束 | 对话提议顺手多做一件事、而现在不用做：不发消息（对话不多跑一轮），写一行 `did`（`action: 'skip'`，`asked` 是它提议的事）；用户点「还是要做」走 `amend` |
| `accept_job` | 活待收下且过了 `mergeBlockers`（门槛按项目读 `state.json` 的 `limits`，没调过用 `MERGE_LIMITS`）；或收下了但没合进去（每件活只催一次） | `host.accept` → `acceptJob` → 起 `role:'accept'` 回合发 `acceptPrompt` |
| `answer_card` / `send` / `stop` / `start_work` / `add_rule` / `remove_rule` / `propose_memory` / `read_playbook` / `write_playbook` / `follow` | 只在用户对领航说话时 | `answerAsk` / `host.send` / `host.stop`（`runner.cancel`）/ `chooseAccount` + `workMode` + `host.start`（`newConversation` + `sendMessage({job: workMode 要带且项目支持, answer: 只要结论})`）/ 写 `rules.md`（`addRule`）/ 出「记住？」/ 读写 `playbooks/` / `setFollow` |

线程里「我做了什么」（`did`）都是**动作成功之后由代码写的**，不是模型写的。

### L4 各 AI 对话运行时

- `node-app/src/tasks.ts` `TaskRunner`：把 worker 包拷进项目的 `.coderfleet-tasks/`，`docker exec` 分离启动 `node <type>-worker.js --spec <turn>.sdk.json`；读 `<turn>.log` 的事件更新回合（`coderfleet_permission_pending` → `turn.permission`，这就是领航扫到的「等批准」）；`decide/message/cancel` 走 `.control` 邮箱。
- `Jobs` 保存工作目录、任务归属和复审策略。任务分支在同一项目交接时通过 `Jobs.transfer` 转移给新对话。明确只读的任务不创建工作目录，要求隔离的任务无法建分支时停止派发。
- 容器内 worker：`claude-worker.ts`、`codex-worker.ts`、`opencode-worker.ts`、`pi-worker.ts`、`hermes-worker.ts`、`acp-worker.ts`（antigravity/kimi/grok）。

### L5 存储

| 位置 | 内容 | 写法 |
|---|---|---|
| `<stateDirectory>/lead/thread.jsonl`（默认 `.coderfleet-node/`） | 线程：`user/lead/note/did/ask/seen/resolved/undone/amended`（`amended`：用户对领航替他回的话或没接的提议改口），带 `run`；还有不算线程条目的 `chat_step`（每一轮的步骤，见上） | 只追加，0600；启动时整份读回内存索引（`open`、`mine`、`approved`、`sent`、`started`、`touched`） |
| `<stateDirectory>/lead/home/` | 领航自己的目录（工作间里是 `/lead`）：`rules.md`、`memory.md`、`playbooks/<slug>.md` 三类文字 | `lead-files.ts`：目录 0700、文件 0600，临时文件改名；保存带版本，变了就拒绝 |
| `<stateDirectory>/lead/state.json` | `enabled`、`since`、`rulesSeal`（规矩文件算数的那一版）、`manual`、`handled`（最多 5000）、`dismissed`、`pending`（还没答完的用户的话）、`thinking`（思考量）、`kept`（每条落盘会话从哪句话开始）、`limits`（用户在合并卡上调高过的项目合并门槛） | `atomicJSON`，一次同步读-改-写（`update()`） |
| `<stateDirectory>/lead/sessions/<main｜channel-…｜task-…>/` | 落盘的会话（pi 的 JSONL）：你和领航在那个地方说过的话、它调过的工具和结果 | pi 追加；目录 0700、文件 0600；`state.json` 的 `kept` 记着每条会话从线程里哪句话开始 |
| `<stateDirectory>/lead/uploads/` | 用户给领航的文件 | 交给对话时复制到该项目的 `.coderfleet-uploads/` |
| `ask` / `seen` 条目的 `files` | 那一轮的文件（`turnFiles`），写条目时记下 | 领航页按条目的 `projectId` 显示成文件卡片（`CF.files.card`，和对话里 CF_SEND 的卡片同一个），点开走 `projects/:name/files/preview` |
| `<stateDirectory>/lead/engine/` | pi 的（空）凭据文件 `auth.json` | key 只在内存 |
| `<stateDirectory>/jobs.json`、`follow-ups.json` | 「做完为止」的活、排队消息 | 同上 |
| `<workspace>/conversations/<id>.json`、`tasks/<id>.json`、`tasks/<id>.log` | 对话和回合记录（领航读它们） | `store.ts` |
| 项目目录 `.coderfleet-tasks/<turn>.*` | worker 事件日志、退出文件、控制邮箱 | 容器和后端共享（绑定挂载） |

**只在内存里的**：事件队列（用户的话另记在 `pending`）、当前运行（`busy`/`draft`/`step`/`recording`）、每小时运行计数 `runs`。后端重启后队列没了，两类事件结局不同：

- **对话事件**（`p:` 等批准、`t:` 回合结束、`j:` 活的状态变化）能找回：下一次 `scan()` 会按 `handled` 重新找出还没处理的；它们只在 `pump` 的 `finally` 里（处理完之后）才记进 `handled`，所以重启时正在跑的那次不会续跑，而是从头再处理一遍。
- **用户对领航说的话**（`u:<线程行 id>`）：`say()` 写线程的同时把它记进 `state.json` 的 `pending`；`pump` 开始处理时标上 `started`，处理完（答了、出错、被停止）才删掉。并进前一句运行的话（`into`）不记 `pending`：它跟那一轮同生死，那一轮没来得及让模型读到的会重新记上、另起一轮。重启时构造函数里的 `resume()` 把还没开始的重新排队、照常回答；已经开始的不重跑（避免重复开对话、重复转达），线程里写一行「后端重启时你这句话我还没处理完…要接着办，再说一次」。升级前的 `state.json` 没有 `pending`，不会重放旧消息。（2026-11-28 修；之前这类话重启后会悄悄丢掉。）

## 3. 关键链路

### ① 对话停下 → 领航感知 → 卡片 → 用户批准/回答 → 回传

```mermaid
sequenceDiagram
  autonumber
  participant W as 容器里的 worker
  participant TR as TaskRunner (tasks.ts)
  participant L as Lead.scan/pump (lead.ts)
  participant E as lead-engine.run (pi + 系统模型)
  participant UI as 桌面 lead.js / 手机 lead_screen
  W->>TR: <turn>.log: coderfleet_permission_pending
  TR->>TR: turn.permission = {id,title,details,allow}
  Note over L: 每秒 server.ts 定时器 → lead.scan()
  L->>L: key p:<turn>:<perm> 不在 handled/queue → 入队
  L->>L: pump → handlePermission
  alt mustAsk 命中（删除/推送/密钥/机器助手…）或没有「批准」选项
    L->>L: 直接写 ask 卡片（kind approval/question）
  else 交给模型
    L->>E: material(规矩+所有对话状态+线程近 30 条) + 事件
    E-->>L: read_conversation / job_status / run_command …（查证）
    alt 模型 approve / answer_question
      L->>TR: host.answer → answerPermission → runner.decide
      TR->>W: <turn>.control 邮箱 approval-<id>
      L->>L: 写 did（可撤回 = 停掉这一轮）
    else 模型 ask_user / 出错 / 超时 / 被停止
      L->>L: 写 ask 卡片（倾向 + 证据）
    end
  end
  UI->>L: GET lead/changes?since=etag（长轮询）
  L-->>UI: view(): watching 行「等你 · 要你批一个操作」+ 卡片
  UI->>L: POST lead/asks/<id> {answer: 批准|拒绝|我去看 / answers}
  L->>TR: host.answer → runner.decide → .control 邮箱
  TR->>W: 回合继续
  L->>L: 写 resolved(by user)；若用户已在对话里直接回了 → resolved(by elsewhere)
```

回合结束（`finished`，key `t:<turn>`）和活的状态变化（`job`，key `j:<对话>:<活>:<state>:<reason>:<末回合>`）走同一条路：失败的回合直接出「让它重试 / 我去看」卡片；正常结束的由模型判断回答里有没有留事给用户（`nothing` / `reply` / `ask_user`），连续代回 3 次后不再给 `reply`。用户的回答（非批准类）经 `host.send` 作为一条消息发回该对话。

### ② 用户一句话 → `start_work` 开新对话 / `send` 转达

```mermaid
sequenceDiagram
  autonumber
  participant UI as 桌面 / 手机
  participant S as server.ts 路由
  participant L as Lead.handleUser
  participant E as lead-engine.run
  participant SV as sendMessage / newConversation / startJob
  participant TR as TaskRunner → 容器 worker
  UI->>S: POST lead/uploads（可选附件）→ /lead/uploads/<hex>-<name>
  UI->>S: POST lead/messages {text, attachments}
  S->>L: say(): 写 user 行，入队 u:<id>，pump
  L->>E: 系统提示词里：material + 项目与账号用量（现在的情况）；消息里：附件 + 用户的话，接在 lead/sessions 里落盘的会话上（live：draft 流式给界面）
  alt start_work {project, account?, text}
    L->>L: chooseAccount：指定的，或默认账号；默认账号 ≥90% 换用得最少的
    L->>L: workMode(用户原话, 任务, deliverable, said) → 带 / 只要结论 / 用户说不用
    L->>SV: host.start(mode) → chatProject + jobs.support（要带时；不支持就拒绝）→ newConversation → handOver 附件 → sendMessage({job, answer})
    SV->>TR: startJob（建 worktree + 分支）/ startTurn → runner.launch
    L->>L: 写 did(start)，该回合记为领航开的
  else send {conversation, text}
    L->>SV: host.send → sendMessage
    SV->>TR: 没在跑 → 新回合；在跑且支持插话 → runner.message(.control)；否则排进 follow-ups
  else answer_card / stop / add_rule / remove_rule / follow
    L->>L: answerAsk / runner.cancel / 改 state.json / setFollow
  end
  E-->>L: 最后的话
  L->>L: 写 lead 行（"好了。" 或模型的回答 / ask 的问题）
  UI->>S: GET lead/changes → 新线程
```

用户的话是唯一能开新活、改规矩、对任意对话动手的运行；对话事件的运行只能对那一个对话动手。

### ③ `run_command` 查证 → 判断 → 复审 accept → 合并

```mermaid
sequenceDiagram
  autonumber
  participant A as 作者回合（容器里 agent，worktree）
  participant J as settleJob / review / settleReview (server.ts) + Jobs
  participant R as 复审回合（只读，同一容器）
  participant L as Lead.handleJob
  participant E as lead-engine.run
  participant D as docker exec 项目容器
  Note over J,R: 需要独立复审时执行以下流程。跳过复审则记录原因并交用户决定。
  A->>J: 回合自己结束（失败或被停下 → waiting）
  J->>R: review(): 起一次 role=review 回合（readOnly，Claude 用子 agent）
  R->>J: 结论：通过 / 要改 + 理由
  J->>J: job.state = review, job.review = { verdict: pass | changes | unclear | failed, reasons }（不打回作者；非 pass 之后被 mergeBlockers 拦下，交给用户）
  Note over L: scan 看到 conversation.job = review → 入队 job 事件
  L->>J: host.changes（容器里 git diff 统计）
  L->>L: 检查合并授权与 mergeBlockers：复审通过？≤10 文件 ≤400 行？没删文件？
  alt 有任何一条不满足
    L->>L: 卡片「可以合并吗？」[收下并合并 / 我去看]，带复审理由，交给用户
  else 全满足
    L->>E: 活的标题、复审结论和理由、改动清单、工作目录
    E->>L: run_command "git diff …" / "npm test"
    L->>L: dangerous(command) 固定规则 → checkOnly(command) 白名单（任一挡下就不跑，原因回给模型）
    L->>D: shellText(container, job.directory, command, 120s)
    D-->>L: 输出（≤8000 给模型，≤1500 记为证据）
    alt accept_job
      L->>J: host.accept → acceptJob → startTurn(role=accept, acceptPrompt)
      J->>A: 「把改动合并回去」：提交到分支，在目标分支的检出目录里 git merge，不推送
      A->>J: 回合结束 → settleAccept → jobs.finish
      J->>J: git status 干净且分支 tip 被别的本地分支包含 → accepted，删 worktree 和分支；否则 waiting(merge)
    else reply（还不能收）
      L->>A: host.send 让它接着改
    else ask_user
      L->>L: 卡片交给用户
    end
  end
```

用户在卡片上点「收下并合并」走的是同一个 `acceptJob`。合并本身永远是原对话的 agent 在容器里做，领航和后端只发指令、事后用 git 核对。

## 4. 完整架构图

```mermaid
flowchart TB
  classDef ui fill:#eef4ff,stroke:#4a6fa5,color:#123
  classDef svc fill:#fff6e6,stroke:#c08a2b,color:#321
  classDef tool fill:#f3efff,stroke:#7a5cc2,color:#213
  classDef rt fill:#eaf7ee,stroke:#3c8f5a,color:#132
  classDef store fill:#f4f4f4,stroke:#777,color:#222
  classDef ext fill:#ffecec,stroke:#c0504d,color:#311

  subgraph L1["L1 界面层"]
    direction LR
    subgraph DESK["桌面 App（Electron，两个进程）"]
      LJS["渲染进程 ui/js/lead.js<br/>正在跟的对话面板（折叠 cf.leadWatchFolded / 项目筛选 / 停下 / 我知道了）<br/>线程 · 卡片 · 撤回 · 折着的执行过程 · 正在处理的事件 · 停止"]
      CHAT["ui/js/chat.js · app.js<br/>交给领航/仅关联 · 领航批准标记 · 侧栏等你数"]
      MAIN["主进程 desktop.ts<br/>backends:request IPC · notifications.ts"]
    end
    subgraph PHONE["手机 App（Flutter）"]
      MLS["lead_screen.dart · state.dart 长轮询 · backend.dart<br/>面板 · 线程 · 卡片 · 停止（无开关、无运行时间线）"]
    end
  end

  subgraph BE["后端进程 serve（server.ts）— 本机分离进程或远程 SSH 主机"]
    direction TB
    subgraph L2["L2 领航服务 / 会话中枢"]
      ROUTES["HTTP 路由 lead/*<br/>GET lead · lead/changes(etag 长轮询)<br/>POST messages · asks/:id · stop · dismiss · undo/:id · uploads<br/>PUT lead/settings（仅主 token）· conversations/:id/lead"]
      TICK["主循环定时器 250ms<br/>每 1s lead.scan()"]
      LEAD["Lead（lead.ts）<br/>scan → queue → pump（每条道一件，道与道并行）<br/>handlePermission · handleFinished · handleJob · handleUser<br/>固定规则 mustAsk/dangerous/mergeBlockers<br/>限额 120 次/时 · 连续代回 3 次 · 单次 10 分钟"]
      ENGINE["lead-engine.ts run()<br/>pi agent 循环（无内置工具、压缩、重试）<br/>用户的话、任务里一轮结束：落盘会话；要授权的事：一次性"]
      HOST["LeadHost（server.ts 实现）<br/>answer · send · accept · stop · exec · start · changes · job · turns"]
    end
    subgraph L3["L3 工具执行层"]
      LOOKT["看：read_conversation · job_status"]
      RUNC["查证：run_command<br/>dangerous() 固定规则 → checkOnly() 白名单 → docker exec"]
      ACTT["动作：approve · answer_question · reply · nothing · accept_job<br/>仅用户发话：answer_card · send · stop · start_work · add_rule · remove_rule · follow"]
      ASKT["ask_user → 卡片"]
    end
    subgraph L4H["L4 对话运行时（后端侧）"]
      SEND["sendMessage · startTurn · newConversation · startJob · acceptJob · answerPermission"]
      RUNNER["TaskRunner（tasks.ts）<br/>launch · tick 读事件 · decide/message/cancel"]
      JOBS["Jobs（jobs.ts）+ settleJob/review/settleReview/settleAccept<br/>独立分支状态机 · 按需复审 · git 确认合并"]
    end
  end

  subgraph DOCKER["同一台机器的 Docker：项目容器 &lt;type&gt;-&lt;project&gt;（/workspace = 项目目录）"]
    WORKER["L4 容器内 worker<br/>claude · codex · opencode · pi · hermes · acp"]
    WT["做完为止 worktree<br/>/workspace/.coderfleet-work/&lt;id&gt;"]
    SHELL["bash -c 'cd 目录 && 命令'（run_command，120s）"]
    CTRL[".coderfleet-tasks/&lt;turn&gt;.log / .control 邮箱"]
  end

  subgraph L5["L5 存储（后端 stateDirectory 与 workspace）"]
    THREAD["lead/thread.jsonl（只追加）"]
    STATE["lead/state.json（同步读改写）<br/>enabled · since · rulesSeal · manual · handled · dismissed · pending"]
    UPL["lead/uploads/ → 项目 .coderfleet-uploads/"]
    REC["conversations/*.json · tasks/*.json|.log<br/>jobs.json · follow-ups.json"]
  end

  LLM["领航的模型 API<br/>models.conf · LEAD_MODEL（可带出站代理）"]
  HELPER["机器助手 helper（宿主机）<br/>领航不碰：卡片一律交给用户"]

  LJS -- "IPC" --> MAIN
  CHAT -- "IPC" --> MAIN
  MAIN == "HTTP 主 token（远程经 SSH 转发）" ==> ROUTES
  MLS == "HTTP 设备 token（DEVICE_ROUTES）" ==> ROUTES
  ROUTES --> LEAD
  TICK --> LEAD
  LEAD <--> ENGINE
  ENGINE <== "HTTPS" ==> LLM
  ENGINE --> LOOKT & RUNC & ACTT & ASKT
  LOOKT --> HOST
  RUNC --> HOST
  ACTT --> HOST
  ASKT --> THREAD
  HOST --> SEND
  HOST -- "exec" --> SHELL
  SEND --> RUNNER
  SEND --> JOBS
  JOBS --> RUNNER
  RUNNER == "docker exec 分离启动" ==> WORKER
  RUNNER <--> CTRL
  WORKER <--> CTRL
  WORKER --> WT
  SHELL --> WT
  JOBS -- "git（docker exec）" --> WT
  LEAD --> THREAD & STATE
  ROUTES --> UPL
  RUNNER --> REC
  JOBS --> REC
  LEAD -. "读回合 / 活状态" .-> REC
  WORKER -. "要在宿主机跑命令" .-> HELPER

  class LJS,CHAT,MAIN,MLS ui
  class ROUTES,TICK,LEAD,ENGINE,HOST svc
  class LOOKT,RUNC,ACTT,ASKT tool
  class SEND,RUNNER,JOBS,WORKER,WT,SHELL,CTRL rt
  class THREAD,STATE,UPL,REC store
  class LLM,HELPER ext
```

## 5. 和设计稿的出入、值得注意的点

1. **感知方式**：设计稿说「回合结束在 `runner.onFinish` 里加一行通知领航」；实际 `onFinish` 不通知领航，三类事件全靠每秒 `scan()` 轮询（`server.ts` 主循环）。延迟最多约 1 s，代价是每秒读一遍对话列表。
2. **`run_command` 的「只查不改」现在由白名单在代码里守住（2026-11-29）**：原先只有 `dangerous()` 黑名单加提示词，`sed -i`、`git commit`、`npm install` 都能跑；现在只放行查证类命令（见 L3）。仍然要知道的：跑测试本身是执行项目代码，测试脚本若写文件（构建产物、快照）会写进工作目录；白名单管的是领航「发出的命令」，管不到测试代码内部做什么。
3. **`run_command` 跑在后端那台机器**：后端在远程主机时，命令在远程主机的项目容器里执行；和那个对话的 agent 看到的环境一致，账号/容器/代理隔离不变。
4. **系统模型的请求从后端进程直接发出**，不经过账号容器的 relay；要走代理得给那个模型填出站代理。OpenAI 官方接口走 Responses API，其他兼容接口走 Chat Completions（`lead-engine.ts` 的 `openaiApi`）。
5. **手机端能力是桌面的子集**：没有开关（`PUT lead/settings` 不在 `DEVICE_ROUTES`），但能换领航用的模型和思考量（`PUT lead/model`），每一轮的执行过程和正在处理的事件两端一样。
6. **用户对领航说的话重启后不再丢（2026-11-28 已修）**：原先只在内存队列里，重启后既不处理也不提示；现在记在 `state.json` 的 `pending`，见 L5 存储末尾。同时，关掉领航开关只清掉对话事件，已排队的用户的话照常回答（原先也会被一起清掉）。
7. **没有「睡觉期间」专门的策略**（见结论）。如果要做，比较自然的挂点是 `Lead.decide()` 之前那一道闸（现在是 `budget()`）和 `REPLY_STREAK`。
8. **2026-12-06 起的几条（依据见 `prototypes/lead-relief/NOTES.md` 的回放数据）**：（其中「用户自己在聊的对话先不插手 10 分钟」同日撤销，改为一轮结束就接手，见开头结论）；回合结束后领航自己能办的收窄为「接着查 / 接着做交代过的 / 不接提议」，回的话带边界；「改口」（`POST lead/amend/<id>`）取代靠不住的「撤回」来纠正它替用户说的话（撤回仍在，只管停掉还在跑的那一轮）；用户没照建议办的事进模型材料（`overruled`），同类多次时卡片上可勾「记成规矩」；合并门槛按项目可在卡片上调高（`MERGE_STEPS`）；「收下了但没合进去」先让对话自己处理一次；多张带建议的卡可一次按建议办（`POST lead/follow`）。手机可用的路由相应加了 `lead/amend/<id>`、`lead/follow`、`DELETE lead/limits/<项目>`。
