# 在同一套 CoderFleet 中使用多台机器

本分支提供多机试用。A 运行完整后端，常驻执行机 B 使用 Linux 和 Docker。开发试用也支持经 SSH 接入另一台 Mac。B 主动连接 A。桌面和手机都连接 A。项目、账号、工作树和登录数据留在各自的机器，调度和历史归 A。单机用户无需执行下列步骤。

## 在开发用 Mac 上并排试跑

一台 Mac 加一台空闲 Linux 或另一台 Mac 即可。Mac 运行独立的开发窗口和控制端，试用后端禁用本机 Docker。整个流程不迁移日常数据，不安装系统服务。准备 Node 24、分支构建产物和 Mac 版 Electron。全新检出可在独立目录的 `node-app` 下执行 `npm ci` 和 `npm run package:backend`。共享 worktree 已备好 `dist`、`ui/vendor` 和 `bundles` 时跳过构建。

1. 在 Mac 终端进入本分支的 `node-app`，执行 `node scripts/try-fleet.mjs`。窗口左下角应显示「多机试用」，初始对话为空。试用数据在 `~/.coderfleet-multi-host-trial`，后端只监听回环地址。接入前可能提示本机 Docker 不可用。
2. 在 Mac 另一个终端进入同一目录。先核对 SSH 主机指纹，配置免密登录。Linux 需要 Docker、Compose 插件、Git、tar、sha256sum、ss 和 SSH 回环反向转发。执行 `node scripts/try-fleet.mjs link user@linux-b`，替换成实际登录目标。脚本上传并校验对应架构的包，自动配对，打印远端私有目录。保留这个终端，重连时使用相同的 SSH 目标。
3. 打开「设置 → 执行机」，刷新，找到 `linux-` 开头的机器，确认在线且 Docker 正常。在该行点「管理」，检查镜像平台，按需下载镜像。访问模型服务使用执行机的网络。服务器可以直接访问时，添加账号选「直连」。使用 relay 时先配置执行机能连到的代理。
4. 「账号 → 添加账号」选 Linux，添加专用测试账号并登录。「项目 → 新建项目」选同一台机器，选择「新建空仓库」，用全新名称和默认目录。容器启动后，让模型新建一个文件，从文件栏读回内容。真实模型会消耗账号额度。
5. 再让模型执行一次 `sleep 30 && echo done >> check.txt` 并读回文件。看到命令运行后，在第二个终端按 Ctrl+C，确认离线期间能读历史。等命令完成后重跑同一条 `link` 命令，确认原对话恢复且文件只增加一行。不要重复派发。
6. 结束时先在线停止测试项目，按需退出账号。第二个终端按 Ctrl+C，用 ⌘Q 退出试用窗口，再执行 `node scripts/try-fleet.mjs stop` 停止试用后端。两端数据保留。断开连接不会停止容器或删除凭证。继续试用时不要撤销机器或删除私有目录。

Linux 上的容器名、镜像和网络与同一 Docker 服务上的其他工作区共享。请勿在有其他 CoderFleet 工作区运行的服务器上试跑。常驻服务使用下文的正式安装流程。

### 让领航查看项目当前的文件

在「设置 → 模型与派活」选好领航模型。直接问「看看 demo 的入口文件，告诉我有哪些接口」即可。领航按项目名或唯一别名定位项目，未点名时优先使用任务绑定的项目或当前频道唯一的项目。项目登记信息决定去本机还是远程执行机读取，与 Git 远程仓库、账号代理和当前桌面所在机器无关。要比较两个项目，请说出两个项目名。

领航看到统一的工作间。每个项目都有只读路径 `/projects/<项目名>`。例如在 demo 项目频道里，领航可以用 `ls` 列目录、用 `read` 读取 `main.py`、用 `grep` 搜内容、用 `find` 找文件，或运行 `git status --short`。这些操作都从同一个项目目录开始。项目在本机或远端时用法相同，无需在问题中指定执行机、SSH 地址或宿主机路径。

例如，单独问「分析一下 demo 项目的当前代码结构，看看有哪些接口。」领航会先查看当前项目目录，尝试读取入口或路由文件，再把目录名和源码片段发给你配置的领航模型。展开「执行过程」可以核对「查看目录」「读取文件」的路径和结果。只分析目录结构时，自动预读限于目录。执行机断线时，领航会报告读取失败，重连后再问会重新读取。

这类只读分析需要能确定唯一项目。自动预读最多查看 6 个目录、3 个常见入口或路由文件，源码合计约 2 万字符。模型可以继续在该项目内只读查询。目录很深、入口命名特殊或路由动态注册时，分析结果可能不完整。带附件、要求回顾历史、同时要求修改代码等复合请求仍走普通对话。

希望直接核对文件且本次查询不调用模型时，可以单独发送以下命令。

| 想做什么 | 在领航里发送 |
|---|---|
| 查看项目根目录 | `/ls demo` |
| 查看子目录 | `/ls demo/fastapi-demo` |
| 核对具体的文本文件 | `/read demo/fastapi-demo/app/main.py` |
| 已在 demo 项目频道内 | `/read fastapi-demo/app/main.py` |

单独发送这些查询时，后端直接列目录或读文件，回复会显示执行机名和路径，不请求模型。原文会保存在领航的对话记录中，长文件只展示开头。项目不明确时请写全项目名，远端离线时不会改读本机同名文件。正常对话需要分析代码时，模型可以按需调用 `ls` 和 `read`，读到的材料会发给配置的模型。展开「执行过程」查看「查看目录」和「读取文件」步骤。

远程目录和不超过 512 KiB 的普通 UTF-8 源码通过执行机的项目文件接口读取。文件列表会过滤部分内部目录。大文件、图片、`grep`、`find`、`bash` 和本机项目读取仍需要对应机器的 Docker 工作间。执行机需在线，项目绑定与身份需一致。密钥和登录信息文件禁止读取。新版执行端还会拒绝通过链接读取文本，旧版执行端对链接的检查能力有限，建议使用新版。

项目已有 `fastapi-demo` 子目录时，可从与桌面相同构建的目录运行 `node scripts/check-trial-lead.mjs user@linux-b demo --direct`。它会在试用领航里留下一条查询，核对这条消息的工具步骤和项目文件接口中的非隐藏条目。两次查询使用同一个目录数据源，验证范围不含源码读取、搜索和模型自主调用。去掉 `--direct` 会发一条自然语言消息并使用模型额度，用于单独验证模型是否主动调用目录工具。脚本遇到离线会先核对 SSH 试用记录，再临时连接已配对的 Linux 执行端，结束后只关闭本次启动的连接。

跨机器比较时，领航分别读取每个项目，再汇总结果。一次 shell 命令只访问一个项目。领航自己的笔记和交付物保存在控制面的 `/lead`。需要根据远端源码写报告时，先用 `read` 读源码，再用 `write` 写入 `/lead/deliverables/`。控制面 Docker 关闭时仍能查看在线远程项目，但无法在本机工作间写报告。

核验时可以让项目对话在测试项目里新建一个内容随机的文件，不把内容发给领航。请领航读出内容，断开执行机后再问一次，应说明离线。修改测试文件，重新连接后再问，核对新内容。对话附件和旧交付只能证明当时交付了什么。

### 仅更新试用控制端

先确认没有活动回合，退出试用桌面，在分支的 `node-app` 目录执行 `node scripts/try-fleet.mjs stop`，然后执行 `npm run build` 和 `node scripts/try-fleet.mjs`。仍在运行的执行端会自动尝试重连。已在线时不用再开一条 SSH 连接。

桌面和 `link` 要用同一份启动脚本。如果启动桌面时使用了 `.cache/trial-<构建号>/scripts/try-fleet.mjs`，在第二个终端也用这个路径，后面加 `link user@host`。误用旧目录时，脚本会在发起 SSH 前显示正在运行的桌面构建号和当前脚本对应的构建号。找到对应的缓存目录时可以直接复制提示中的连接命令，保留当前桌面。

如果原来的 SSH 终端已关闭，使用同一份脚本和原目标重新连接。执行端构建号不同会停止并提示已安装的构建号。确认原执行端支持所需功能时，在连接命令后加 `--reuse-build <原执行端的12位构建号>`。此选项只连接已配对的试用机，核对安装记录和程序构建号，不上传新包或重新配对。协议、版本或执行机身份不兼容时仍无法接入。需要新执行端能力时应单独升级。

### 把另一台 Mac 接入试用控制端

控制端 Mac A 可以同时连接 Linux 和 Mac B。每台执行机使用一个单独的前台终端。下面命令适用于开发试用，正式的 SSH 安装包和 systemd 服务仍仅适用于 Linux。

1. 在 Mac B 为指定用户开启「系统设置 → 通用 → 共享 → 远程登录」。安装原生 Node 24 和 Docker Desktop，启动 Docker，确认当前 Docker 上下文使用 B 的本机引擎。不要复用正在跑另一套 CoderFleet 的 Docker 引擎。B 的 SSH 会话需要能够运行 `node`、`docker version` 和 `docker compose version`。使用默认目录时，Docker Desktop 需能共享 B 的用户目录。
2. 在 Mac A 核对 B 的 SSH 主机指纹，配置免密登录和 SSH 回环反向转发。在 A 的分支 `node-app` 目录打开多机试用窗口后，另开终端运行下方命令，把登录名和主机名换成实际值。

```sh
node scripts/try-fleet.mjs link user@mac-b.local
```

3. 在「设置 → 执行机」确认 `mac-` 开头的机器在线。在该机上添加专用账号和测试项目。脚本只向 B 的私有试用目录发送编译后的程序、依赖和模板，使用 B 的 Node 运行执行端。项目和账号在 B 上。容器仍用 Linux 镜像，Apple 芯片默认选 `linux/arm64`，Intel 默认选 `linux/amd64`。
4. 让 B 保持唤醒并保留终端。B 休眠时容器也可能暂停。SSH 因网络故障退出且返回 255 时，脚本等待 1、2、4、8、16、30 秒依次重试，每次都会检查反向端口是否仅监听回环地址。手动按 Ctrl+C 会结束连接。若重试耗尽，待 B 唤醒且 Docker 可用后，用同一 SSH 目标再次运行 `link`。先核对原对话状态，避免重复派工。

当前的 macOS 接入测试使用真实 OpenSSH 和独立进程，在 Linux 上模拟 Darwin 命令输出。第二台 Mac 的 Docker Desktop 文件共享、系统休眠和唤醒仍待真机验证。

### 旧版 Linux 试用机的下载一直重试，界面没有取消按钮

如果界面显示「执行端未提供取消功能」，点击「如何停止」查看任务编号。只升级桌面界面无法接管旧执行端已经启动的下载。旧版没有上报最后一行日志的时间，任务开始于四小时前也可能仍在传输。

仅适用于用 `try-fleet.mjs link` 接入的 Linux 试用执行机上的 Worker 镜像下载。保留试用桌面和连接终端，在 Mac 的分支 `node-app` 下另开终端，使用接入时的 SSH 目标运行只读预检。

```sh
node scripts/try-fleet.mjs stop-pull user@linux-b
```

核对打印的执行机、镜像和任务编号。确定要停止时执行预检打印的带 `--confirm` 和任务编号的命令。命令再次核对控制端状态、执行机回执、父进程、工作目录和 Docker 参数，通过 Linux pidfd 只对匹配的下载进程发送 SIGTERM。旧版失败后可能自动拉取一次 `latest`，工具也会检查并停止同一任务的这次重试。无需重启 Docker、终止执行端或删除缓存。旧版界面会把结束状态记为「失败」，可在日志里核对。

需要执行机有 Python 3.9+ 和支持 pidfd 的 Linux 内核。身份不匹配、状态无法核对或缺少支持时，保留现场并查看提示。工具不会按进程名批量停止，也不处理构建、Relay 或其他安装方式。

### 容器在运行，对话却停在「正在启动」

旧版试用端可能在一分钟后显示 `The worker did not start in the container`。先在执行机上用容器的默认用户检查实际挂载权限。将下方容器名替换为项目的容器名，在至少发送过一次消息后执行。

```sh
docker exec --workdir / dsh-demo sh -ec '
  id
  ls -ldn /workspace /workspace/.coderfleet-tasks
  test -x /workspace
  test -w /workspace/.coderfleet-tasks
  echo "任务目录可写"
'
```

Linux 上以 root 运行执行端时，新建和克隆项目会把本次新建的挂载目录交给容器用户，并用该用户执行 Git。已有目录保留原属主。若检查失败，请按实际 UID 和 GID 给容器用户授予目录访问权限，修改代码时还需能写工作区和 Git 元数据。保留 SSH 试用进程的 `umask 077`，避免放开账号目录或整个仓库的权限。修好后重新发一条消息，已失败的回合不会自动重放。

## 先准备控制面

A 和 B 使用相同版本。A 需要一个从 B 长期可达的 HTTPS 基址。反向代理必须转发 `/v1/hosts/join`、`/v1/hosts/connect` 和 WebSocket Upgrade，空闲超时应大于 30 秒。加入时填写基址，省略 `/v1`。只有回环地址可以走 HTTP。两台机器的时间差须在 30 秒以内。

以下命令使用安装包中的 `bin/coderfleet-backend`。控制面默认使用 `~/.coderfleet-backend/config.json`，使用其他配置时加 `--config /绝对路径/config.json`。先核对路径，避免在其他工作区执行。

旧项目没有 UID 时，邀请入口会提示升级。先备份整个工作区、配置文件和 stateDirectory，关闭自动拉起服务的程序，停止旧服务。首次升级建议在副本上演练。

```sh
coderfleet-backend fleet preflight
coderfleet-backend fleet upgrade
coderfleet-backend fleet preflight
```

核对项目、账号、对话、回合、定时数量和未归属记录。活动回合、队列、未确认发送、开放分支、目录和账号错误都要先处理。预检只读取文件，不能判断老版本的外部调度进程是否仍在运行。停服后升级给本机项目和旧记录写入固定身份，保留日志。遇到中断，使用原配置再运行同一命令。升级事务和被修改的文件副本在 `stateDirectory/fleet/`。尚无后续写入且未加入执行机时可以停服运行 `coderfleet-backend fleet rollback`。已有新写入时先人工核对差异。

## 添加执行机

1. 启动 A。在桌面「设置 → 执行机」选择「SSH 安装」，填写 B 的 SSH 地址、密钥和 A 的 HTTPS 基址。也可在 A 上运行 `coderfleet-backend host install user@linux-b https://fleet.example.com /path/to/bundles linux-b`，指定存放安装包的目录。已有「后端连接」入口继续用于安装独立后端。
2. 手动安装时，在 A 运行 `coderfleet-backend host invite --name linux-b`，或在桌面邀请，复制十分钟内一次有效的加入码。在 B 解压对应架构的包，进入解压后的 coderfleet-backend 目录，运行下面的安装命令，在提示时输入加入码。不要把加入码写在命令参数、脚本或日志里。
3. B 使用独立目录 `~/.coderfleet-host` 和 `coderfleet-host` 服务。不要与完整后端共用 Docker 资源。已有完整后端或容器冲突时，请另外准备一台空闲机器。systemd 模式需要 systemd-notify，执行端完成初始化后才报告就绪。没有可用 systemd 时安装输出会提示手动启动。用户服务还需核对退出登录后是否持续运行。

```sh
sh install.sh host https://fleet.example.com
~/.coderfleet-host/current/bin/coderfleet-backend host status
# 仅在安装结果为 manual 时手动启动
~/.coderfleet-host/current/bin/coderfleet-backend host serve
```

B 的 status 显示登记信息，在线状态以 A 的 `coderfleet-backend host list` 为准。仅调试时可在未安装的新目录直接使用 `host join` 和 `host serve`。不要在 B 无参数运行 install.sh，那会安装完整后端。

在 A 的执行机管理页刷新并确认 B 在线。选择「管理」配置镜像、平台、代理和默认目录。添加账号时先选择 B，在 B 登录或配置密钥，再创建同机项目。完整管理手机可以选择已有机器。旧机离线时仍能读同步过来的历史。不要把待核对的启动当成没执行，再发一次相同提示。遇到发送结果不明，用原设备在 `GET /v1/sends/<sendId>` 核对记录。没有确切证据时保留现场日志、回合和执行端 operations 目录。

创建或删除远端项目、账号等操作遇到断线时，所有者或发起操作的管理设备可以查询 `GET /v1/hosts/<id>/requests`。按请求 ID 查找，`unknown` 代表证据不足，`running` 代表执行中。控制面保留最近 100 条和更早的未决记录。重连会自动核对回执。不要清空执行机的 operations 目录或擅自释放项目名。登录、终端输入、浏览器会话和文件传输不使用这组回执。

## 管理执行机和后台任务

在「设置 → 执行机」看三件事。在线表示控制通道可用。Docker 正常表示执行端能联系 Docker。镜像就绪表示在执行机上找到了配置的共享镜像，具体项目还可能有独立镜像、目录权限或账号问题。旧版执行端可能只报告 Docker 状态。试用模式下控制机禁用了本地 Docker，判断远端能否启动时看远端那一行。

- **项目与网络**。选择目标机器的「管理 → 项目与网络 → 浏览」。目录由执行端以运行它的用户身份读取，免密 SSH 只用于接入或维护。所有者可以浏览执行机主目录和已配置的默认项目目录。其他位置可手填绝对路径，例如 `/data/projects`。选择父目录后点「保存设置」。新建或克隆时默认使用 `父目录/项目名`，已有项目不移动。Mac 上还要确认 Docker Desktop 能挂载该路径。
- **容器镜像**。先保存修改，再下载或构建。「下载来源」是去哪里拉取，「镜像名」和「本地标签」决定容器启动时用哪个名称。只填仓库名会先尝试版本标签，仅当仓库明确报告版本不存在时尝试 `latest`。填完整的 `仓库:标签` 或 `仓库@sha256:摘要` 会固定来源。带端口的仓库也可以用。Docker 拉取使用执行机的网络和 Docker 配置，容器内的 HTTP 代理不控制这次下载。
- **后台任务**。点击侧栏进度看日志，在「设置 → 后台任务」按机器和状态筛选。执行机行内的「后台任务」会预选这台机器。关闭日志窗口不会停止操作。镜像层数只表示完成层数，不能换算成已下载的字节比例。反复出现 `Retrying` 时查看机器名和实际来源，确认是否需要取消。
- **取消和重试**。在任务行或日志内取消下载或构建。等到「已取消」后，可改来源、保存并重新下载。重新下载会按当前配置创建新操作。共享的 Relay 下载取消后，正在等待它的项目会停止启动。Docker 已有缓存保留。项目删除、助手升级和写入本地标签时不能强行停止。切断 SSH、关闭应用和清理缓存都不能代替取消。

操作列表保留每台机器最近 30 项和所有还在运行的操作。进程重启后日志可能不可用。掉线时显示的是上次状态，重新连接后用上文的请求回执核对。只有执行端报告支持取消时才显示按钮。旧进程启动的下载无法由新版界面接管，升级前先核对正在运行的操作。

## 执行机升级与停用

暂停相关定时与领航派工，确认没有运行中的回合、未决操作和未同步日志，再备份执行机私有目录。在 B 的新包目录运行 `sh install.sh host-upgrade`。安装程序会检查启动记录并切换 current 指针，同时保留 previous。手动模式需先停止旧进程，再启动新进程。核对 A 看到的机器 ID、项目和登录状态，确认可用后才恢复派发。启动新版本失败时，systemd 安装流程会尝试还原原服务文件以及 current 和 previous 指针。仍要核对服务状态和控制面登记。进程就绪只说明本机初始化成功。版本不匹配会阻止接入，需更新到相同版本并重启。尚未发生新写入时可运行 `sh install.sh host-rollback` 切回上一版程序，数据格式变更时还需恢复配套备份。

撤销会使机器令牌失效，历史和远端目录均保留。无法确认工作已结束时普通撤销会被拒绝。仅在机器丢失时，所有者才应考虑 `DELETE /v1/hosts/<id>?force=true`。这无法保证远端进程已经退出。

## 将单机历史迁到空的新控制面

仅支持单机来源。源机完成上述原地升级后，先停服。不要在两台机器同时运行自动派工。目标使用全新的配置和状态目录，导入前不要启动服务。

```sh
# 源机，导出目录必须事先不存在
coderfleet-backend fleet export /private/cf-export
# 通过可信渠道复制目录，单独记录源机输出的 digest
# 目标机，核对 verify 输出的摘要与源机相同
coderfleet-backend fleet verify /private/cf-export
coderfleet-backend fleet import /private/cf-export "$DIGEST"
coderfleet-backend fleet activate --confirm "$DIGEST"
```

将 `DIGEST` 设为核对过的摘要。导入中断时重复同一条 import，完成后核对数量再 activate。导出使源服务保持维护状态。目标激活后，历史对话保留为只读，桌面可从最后一轮生成新对话草稿。领航保持关闭，定时保持停用。导出目录包含对话正文、原始日志、领航文本消息、看板、规则、记忆、交付文件及归档，可能含有用户写入的私密内容，按私有备份保管。另行迁移仓库、未提交改动和普通项目附件。账号、设备和凭据需重新配置。原生 AI 会话、工具授权、待处理指令不随历史迁入。

准备好新项目与账号后，停服运行 `coderfleet-backend fleet map`，按输出中的 unbound 和 targets 核对独立定时。每条映射写明源定时 ID、原 UID 以及目标项目、机器、路径和账号。例如下方文件中的各项都应替换为实际值。

```json
{"mappings":[{"id":"daily","sourceUid":"old-uid","projectId":"api","projectUid":"new-uid","hostId":"local","path":"/srv/api","account":"codex"}]}
```

运行 `coderfleet-backend fleet map mapping.json "$DIGEST"`，重启后再逐项启用。接着旧对话的定时需要在新对话重新创建。抽查搜索、归档、两个项目的登录与续聊，核对下一次触发时间。只读验收失败且目标未开始业务写入时，停用目标服务和自动拉起程序，再在源机运行 `coderfleet-backend fleet resume-source --confirm-target-stopped`。目标已有真实写入时禁止直接恢复旧快照。

## 隔离验证

在 node-app 目录运行 `npm test`、`npm run package:backend` 和 `node scripts/check-host-bundle.mjs`。最后一条使用独立临时 HOME、回环控制面、模拟 Docker 和手动服务模式。它会安装、启动、升级、回退，并验证存在未决启动或管理操作时拒绝升级。真实双机上线前，另按仓库 `docs/plans/multi-host-control-plane.md` 中的分期验收表检查网络中断、登录、跨机交付、助手和系统服务。

<a id="two-host-check"></a>
### 用两台机器复现断线恢复

先在开发机的 node-app 目录构建后端包。开发机需要 Node 24 或其他支持 SQLite FTS5 的兼容版本。准备允许临时运行容器的 Linux 测试机和可免密登录的 SSH 别名，事先核对主机指纹。远端需要允许回环反向转发，提供 Docker、ss、timeout、tar 和 sha256sum，并已缓存带 bash 和 setsid 的兼容镜像。以下示例使用 node:20-slim。

```sh
npm run package:backend
node scripts/check-two-hosts.mjs linux-test node:20-slim
```

脚本为本轮创建独立的控制面和执行端，上传并校验对应架构的压缩包，使用临时账号执行脚本模型。开发机使用测试用 Docker 命令，Linux 上启动一个无外网的临时容器。测试只中断本轮隧道和进程，模拟启动回执丢失、控制面崩溃、执行端重启和离线定时，再核对启动次数、日志、搜索、问答、插话和停止。它不会安装系统服务或使用原有模型登录。

正常结束和断言失败都会尝试清理。遇到 SSH 中断或进程被外部终止，请核对本次打印的 `/tmp/cf-check-<随机串>` 和带 `cfcheck=<同一随机串>` 标签的容器，仅清理确认属于该次测试的资源。

已有 Linux 试用机缓存了唯一一份相同构建的压缩包时，追加 `--trial` 可免去重复上传。它只读取缓存包，另建临时执行机和无外网的容器，增加 12 轮中文对话，每轮重复提交相同的发送编号，另断开和恢复 3 次测试隧道。输出每轮耗时、重连耗时、实际启动数及内容一致的日志数。

```sh
node scripts/check-two-hosts.mjs linux-test ghcr.io/zhchxiao123/coderfleet-worker:0.7.0 --trial
```

如需检查真实 DeepSeek 账号，先确认愿意使用两轮模型额度。运行 `node scripts/check-trial-chat.mjs demo` 会在试用后端的远程 `demo` 项目新建测试对话，发送随机校验码，再要求模型回忆校验码。脚本核对原生会话 ID 和发送去重，保留该对话。它只连接试用后端，不打印模型密钥、原始回答或历史对话。

### 在隔离的 Linux 上演练系统服务

准备一台允许以 root 身份创建、重启和删除测试服务的 Linux 测试机。需要 Docker、systemd 和 systemd-notify。核对机器上没有在用的 CoderFleet 服务、项目容器和网络。将 node-app/scripts/check-host-systemd.mjs 和已经核验并解压的发行包放在同一个目录。

```sh
./coderfleet-backend/node/node ./check-host-systemd.mjs --disposable ./coderfleet-backend
```

脚本在临时目录启动回环控制面，使用包内安装器创建真实的 coderfleet-host.service，检查服务已启用、机器在线和登记一致。随后使用同一构建的新安装目录演练升级、回退，并注入一次进程初始化失败，检查原程序能否重新上线。最后验证未确认启动会阻止升级。脚本退出时停用并移除本轮测试的服务和目录。

这项检查不重启机器，也不验证跨版本数据兼容性。测试中断后，先核对服务文件内的 CODERFLEET_HOST_HOME 与脚本打印的临时目录，避免误删其他安装。

### 从开发机迁移样例到 Linux

开发机在 node-app 目录完成构建后运行下方命令。最后一个参数是远端事先解压的后端包绝对路径。使用已核对指纹的 SSH 别名，确保两端有 tar 命令。

```sh
node scripts/check-host-migration.mjs linux-test /opt/test/coderfleet-backend
```

脚本自行创建临时工作区、虚构的对话、归档和定时。它演练原地升级回退、跨机导出导入、重复导入、只读历史和搜索，并在停用临时目标后恢复临时源工作区。它不读取正在使用的工作区，也不安装服务。
