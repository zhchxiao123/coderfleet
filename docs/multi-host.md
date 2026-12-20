# 在同一套 CoderFleet 中使用多台机器

本分支提供多机试用。A 运行完整后端，B 是安装了 Docker 的独立 Linux 执行机。B 主动连接 A。桌面和手机都连接 A。项目、账号、工作树和登录数据留在各自的机器，调度和历史归 A。单机用户无需执行下列步骤。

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

1. 启动 A。在桌面「通用 → 执行机」选择「SSH 安装」，填写 B 的 SSH 地址、密钥和 A 的 HTTPS 基址。也可在 A 上运行 `coderfleet-backend host install user@linux-b https://fleet.example.com /path/to/bundles linux-b`，指定存放安装包的目录。已有「后端连接」入口继续用于安装独立后端。
2. 手动安装时，在 A 运行 `coderfleet-backend host invite --name linux-b`，或在桌面邀请，复制十分钟内一次有效的加入码。在 B 解压对应架构的包，进入解压后的 coderfleet-backend 目录，运行下面的安装命令，在提示时输入加入码。不要把加入码写在命令参数、脚本或日志里。
3. B 使用独立目录 `~/.coderfleet-host` 和 `coderfleet-host` 服务。不要与完整后端共用 Docker 资源。已有完整后端或容器冲突时，请另外准备一台空闲机器。没有可用 systemd 时安装输出会提示手动启动。用户服务还需核对退出登录后是否持续运行。

```sh
sh install.sh host https://fleet.example.com
~/.coderfleet-host/current/bin/coderfleet-backend host status
# 仅在安装结果为 manual 时手动启动
~/.coderfleet-host/current/bin/coderfleet-backend host serve
```

B 的 status 显示登记信息，在线状态以 A 的 `coderfleet-backend host list` 为准。仅调试时可在未安装的新目录直接使用 `host join` 和 `host serve`。不要在 B 无参数运行 install.sh，那会安装完整后端。

在 A 的执行机管理页刷新并确认 B 在线。选择「管理」配置镜像、平台、代理和默认目录。添加账号时先选择 B，在 B 登录或配置密钥，再创建同机项目。完整管理手机可以选择已有机器。旧机离线时仍能读同步过来的历史。不要把待核对的启动当成没执行，再发一次相同提示。遇到发送结果不明，用原设备在 `GET /v1/sends/<sendId>` 核对记录。没有确切证据时保留现场日志、回合和执行端 operations 目录。

创建或删除远端项目、账号等操作遇到断线时，所有者或发起操作的管理设备可以查询 `GET /v1/hosts/<id>/requests`。按请求 ID 查找，`unknown` 代表证据不足，`running` 代表执行中。控制面保留最近 100 条和更早的未决记录。重连会自动核对回执。不要清空执行机的 operations 目录或擅自释放项目名。登录、终端输入、浏览器会话和文件传输不使用这组回执。

## 执行机升级与停用

暂停相关定时与领航派工，确认没有运行中的回合、未决操作和未同步日志，再备份执行机私有目录。在 B 的新包目录运行 `sh install.sh host-upgrade`。安装程序会检查启动记录并切换 current 指针，同时保留 previous。手动模式需先停止旧进程，再启动新进程。核对 A 看到的机器 ID、项目和登录状态，确认可用后才恢复派发。版本不匹配会阻止接入，需更新到相同版本并重启。尚未发生新写入时可运行 `sh install.sh host-rollback` 切回上一版程序，数据格式变更时还需恢复配套备份。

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
