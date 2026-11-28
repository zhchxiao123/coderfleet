# 工作容器镜像：基础组件调研

对象：`node-app/template/Dockerfile`（ubuntu:24.04，amd64 + arm64）。
日期：2026-11-28。本轮只做调研，Dockerfile 没改，镜像没构建。

## 数据怎么来的

- **逐行读了 Dockerfile**（267 行）。
- **实物核查**：做这次调研的 worker 容器就是用这份 Dockerfile 的较早版本构建的（arm64，2026-07-30 构建）。
  `/var/log/apt/history.log` 里的安装顺序跟 Dockerfile 一一对应（基础层 → gh → NodeSource → deadsnakes →
  ripgrep → JDK/Maven → FFmpeg → LibreOffice → Playwright 依赖 → sudo），所以能分清每个包是
  基础镜像自带、Dockerfile 显式装的、被别的包间接带进来的，还是镜像建好后在运行时手动装的。
  这个镜像比现在的 Dockerfile 旧：**没有 agy**（agy 是 2026-11-23 的 d071f093 才加进 Dockerfile 的）。
- **体积**：在这个容器里对每个候选包跑 `apt-get install -s --no-install-recommends`（只模拟，不安装），
  只统计会**新装**的包（已装包的升级不算），把它们的 `Installed-Size` 加起来。这是解压后占用的空间，
  不是下载大小；镜像层压缩后一般约为它的 1/3～1/2。
  依赖是按现有镜像算的：已有的库（libssl、libedit2、libgssapi…）不会重复计算。
- **amd64**：逐个包在 packages.ubuntu.com 的 `noble/amd64/<包>/download` 查过 .deb 文件名（全部都有）。
  arm64 就是这个容器本身（ports.ubuntu.com 的候选版本都在）。

## 1. 容器里现在有什么

图例：**apt** = Dockerfile 里显式 apt 装的；**带入** = 被别的包间接带进来，Dockerfile 里没写；
**自带** = ubuntu:24.04 基础镜像本身就有；**其他** = 非 apt 安装；**无** = 没有。

### 网络

| 工具 | 状态 | 来源 |
|---|---|---|
| curl、wget、ca-certificates | 有 | apt（基础层） |
| `nc`（netcat-openbsd，支持 `-X connect` 走 HTTP 代理） | 有 | apt |
| `ping` | 有 | apt（iputils-ping；relay 容器里永远不通，这是网络结构决定的） |
| `dig` / `nslookup` / `host` | 有 | apt（dnsutils → bind9-dnsutils / bind9-host） |
| `ssh` / `scp` / `sftp` / `ssh-keygen` | **无** | git 只是 *Recommends* openssh-client，而基础层用了 `--no-install-recommends`，所以没装上。这个 worker 容器里之所以有，是 2026-11-26 有人在运行时手动 `apt-get install openssh-client`（apt 日志里 `Requested-By: byclaw`），**重建镜像就没了** |
| `ip`、`ss`（iproute2） | **无** | — |
| `netstat`、`ifconfig`（net-tools） | **无** | — |
| `traceroute`、`tracepath`、`mtr` | **无** | — |
| `telnet`、`socat` | **无** | — |
| `http`（httpie） | **无** | — |

### 构建

| 工具 | 状态 | 来源 |
|---|---|---|
| gcc/g++/make、`dpkg-dev`、`patch` | 有 | apt（build-essential） |
| pkg-config、各类 `-dev` 头文件（ssl/ffi/zlib/bz2/readline/sqlite3/lzma） | 有 | apt |
| git、git-lfs | 有 | apt |
| gh | 有 | apt（GitHub 官方源） |
| Node 22 + npm 11.4.2 | 有 | apt（NodeSource） |
| Python 3.12 + pip、uv/ruff/black/mypy | 有 | apt（deadsnakes）+ pip |
| Rust 1.93.0 | 有 | 其他（rustup） |
| JDK 21 + Maven | 有 | apt |
| cmake | **无** | —（不在本次候选里，只记一笔） |
| `gpg`（gnupg） | 有 | **带入**：NodeSource 的 `setup_22.x` 脚本自己执行了 `apt install -y apt-transport-https ca-certificates curl gnupg`（history.log 2026-07-30 14:28:45）。哪天 NodeSource 改了脚本，gpg 会悄悄消失 |
| `xz` | 有 | **带入**：build-essential → dpkg-dev → xz-utils；tar 也依赖它 |
| `tar`、`gzip` | 有 | 自带 |
| `bzip2` | 有 | 带入 |
| `zip` / `unzip` | 有 | apt |
| `zstd` | **无** | — |

### 诊断排障

| 工具 | 状态 | 来源 |
|---|---|---|
| `ps`、`top`、`pgrep`/`pkill`、`free`、`vmstat`、`uptime`、`watch` | 有 | **自带**：procps 在基础镜像里（dpkg.log 里它跟 coreutils、tar 一起在基础层就装了，早于 Dockerfile 的第一步） |
| `which` | 有 | 自带（debianutils） |
| `lscpu`、`dmesg` 等 util-linux 工具 | 有 | 自带 |
| htop、tmux、less、vim、nano、tree、jq、fzf、`fd`、`rg` | 有 | apt |
| `lsof` | **无** | — |
| `strace` | **无** | — |
| `file` | **无** | — |
| `fuser`、`killall`、`pstree`（psmisc） | **无** | — |
| shellcheck、hyperfine、entr、git-delta、yq | **无** | — |

### 数据库客户端

| 工具 | 状态 | 来源 |
|---|---|---|
| `sqlite3` 命令行 | **无** | 只有 libsqlite3-dev（给 Python 编译用的库），没有 CLI；Python 的 `sqlite3` 模块可以用 |
| `psql` | **无** | — |
| `mysql` / `mariadb` | **无** | — |
| `redis-cli` | **无** | — |

### 传输

| 工具 | 状态 | 来源 |
|---|---|---|
| curl、wget、git、`gh` | 有 | apt |
| `scp` / `sftp` | **无** | 跟 ssh 同属 openssh-client |
| `rsync` | **无** | — |

### 其他（跟本次无关，只为完整）

FFmpeg、LibreOffice（Writer/Calc/Impress/Draw + 中文字体）、Playwright + Chromium（`playwright install-deps`
装的 X/字体等运行库 + xvfb）、code-server、各 AI CLI（codex/claude/opencode/hermes/grok/kimi/pi/trellis/rtk/agy）。

## 2. 候选逐项评估

「体积」= 新装包的 Installed-Size 合计（模拟安装，依赖按现有镜像算）。所有包在 amd64 和 arm64 上都有
（main 或 universe，下面标了）。**所有包都应该用 `--no-install-recommends`**，跟现有 Dockerfile 一致；
单列的几处是不加这个参数时会多拉进来的东西。

**和 Playwright / peek 的冲突**：没有一个候选会跟 `playwright install-deps chromium` 装的运行库冲突，
都是新增的 CLI 和它们自己的小库（libpopt0、libmnl0、libtirpc、libmagic、libpq5…），模拟安装时也没有
任何包被删除或降级。只是装的顺序有讲究：放进 Dockerfile 第一个 `RUN`（基础层）就行，不会影响后面
Playwright 那一层。peek 在这份 Dockerfile 里没有出现，也没找到它装过系统包，所以没有可比对的对象
——如果它是在别的镜像或运行时装的，需要你告诉我它依赖什么。

| 候选 | 场景（装了解决什么） | apt 包 | 体积 | 仓库 | 风险 / 备注 | 建议 |
|---|---|---|---|---|---|---|
| openssh-client | git 走 SSH 拉私有仓库；`ssh -L/-R` 端口转发；连生产/测试机排查；`scp`/`sftp`；`ssh-keygen` 生成 deploy key | `openssh-client` | **4.0 MB**（+ libfido2-1、libcbor0.10） | main | Recommends 是 `xauth`，加 `--no-install-recommends` 就不会装。**relay 容器里光装它还不够**，见 §4 | **装**（最小） |
| openssh-server | 容器里跑 sshd 让外面连进来 | `openssh-server` | 2.4 MB | main | 不要装：容器的入口是 docker exec / code-server / App 终端，不需要 sshd；装了会生成主机密钥、要管 PAM 和 `/run/sshd`，还会多开一个监听口子，跟按账号隔离的设计相悖 | **不装** |
| sshpass | 非交互地用密码登 SSH | `sshpass` | 34 KB | universe | 鼓励把密码写在命令行/环境里（`ps` 可见），跟密钥登录相比是退步；agent 用了它容易把密码写进日志 | **不装**（全量也不放；真需要时在容器里 `sudo -E apt-get install sshpass`） |
| rsync | 大目录增量同步、带 `--partial` 的断点续传、`rsync -e ssh` 传部署包 | `rsync` | 0.9 MB | main | 无 | **装**（最小） |
| gnupg | 校验签名（apt key、release 的 `.asc`）、`git commit -S`、导入第三方 apt 源 | `gnupg` | 新增 0（已被 NodeSource 脚本带入） | main | 不写的话它依赖一个第三方脚本的副作用 | **在 Dockerfile 里显式写上**（最小，零成本） |
| iproute2 | `ip addr` / `ip route` 看容器网络、`ss -tlnp` 看谁在监听哪个口。排查「relay 容器为什么不通」第一步就是 `ip route` | `iproute2` | 4.3 MB（含 libbpf1、libmnl0、libxtables12） | main | 无 | **装**（最小） |
| net-tools | `netstat`、`ifconfig`、`route` | `net-tools` | 1.2 MB | main | Ubuntu 早就弃用，功能被 iproute2 完全覆盖；输出可能不准（比如只看得到 IPv4 别名地址）。唯一理由是 AI 照着老教程会先敲 `netstat -tlnp` | 最小/推荐**不装**，全量里放（便宜，省 agent 一次失败重试） |
| procps | `ps`、`top`、`pgrep`、`watch` | `procps` | 新增 0（基础镜像自带） | main | 无 | **在 Dockerfile 里显式写上**（最小，零成本，防基础镜像变瘦） |
| lsof | 谁占着端口/文件（`lsof -i :8080`）、删不掉的目录、句柄泄漏 | `lsof` | 0.8 MB | main | 无 | **装**（最小） |
| strace | 进程卡住时看它在等什么系统调用；查「找不到配置文件到底读的哪个路径」 | `strace` | 1.8 MB | main | Docker 默认的 seccomp 配置在内核 ≥ 4.8 时放行 ptrace，按理 `strace cmd` 能用；`strace -p` 附加到别的进程可能要 `CAP_SYS_PTRACE`。这两点都没在本机验证（strace 没装） | **装**（推荐） |
| file | 判断一个文件是什么（ELF 哪个架构、是不是文本、什么编码），排查「下载的二进制跑不起来」 | `file` | 8.7 MB（主要是 libmagic-mgc 的魔数库） | main | 无 | **装**（最小） |
| which | 定位命令 | — | 已自带（debianutils） | — | — | 不用动 |
| xz-utils | 解 `.tar.xz`（Node、Go、很多 GitHub release 都用这个） | `xz-utils` | 新增 0（已被 build-essential 带入） | main | 无 | **显式写上**（最小，零成本） |
| tar、unzip | 解包 | — | 已有 | — | — | 不用动 |
| zstd | 解 `.tar.zst`（越来越多的 release 和 Docker 层用它） | `zstd` | 1.6 MB | main | 无 | 全量 |
| psmisc | `fuser -k 8080/tcp`、`killall`、`pstree` | `psmisc` | 0.8 MB | main | 无 | **装**（推荐） |
| httpie | 比 curl 好读的 HTTP 调试 | `httpie` | 9.4 MB（拉进 15 个 `python3-*` 包，装在系统 Python 里） | universe | 那些 python3-* 包会被 apt 管住，日后 `pip --break-system-packages` 升级同名包可能出现 RECORD 缺失（Dockerfile 里 Hermes 那段注释说的就是这个问题）；curl + jq 已经够用 | 全量 |
| mtr-tiny | 一条命令看到每一跳的丢包和延迟 | `mtr-tiny` | 0.2 MB | main | 走 ICMP/UDP，**relay 容器里没有路由，必然不通**；只在 `PROXY=off` 容器里有用 | **装**（推荐，便宜；文档里说明 relay 容器用不了） |
| traceroute | 同上，经典版 | `traceroute` | 0.2 MB | universe | 同上；有了 mtr 后基本重复 | 全量 |
| telnet | 手工测一个 TCP 端口 | `telnet`（→ inetutils-telnet） | 0.3 MB | main | `nc -vz host port` 已覆盖，而且 `nc -X connect` 还能走代理 | 全量 |
| socat | 端口转发 / 把 unix socket 映射成 TCP / 调试双向流，比 nc 强 | `socat` | 1.8 MB（含 libwrap0） | main | 无 | **装**（推荐） |
| jq | — | — | 已有 | — | — | 不用动 |
| yq | 改 YAML（k8s、compose、CI 配置） | `yq` | 0.8 MB | universe | **注意**：Ubuntu 的 `yq` 是 Python 版（kislyuk/yq，jq 的包装），语法跟大家常说的 Go 版 mikefarah/yq **不一样**；agent 照 Go 版的写法用会出错。要 Go 版只能从 GitHub release 下二进制（要像 agy 一样分架构写 sha 校验） | 全量（并注明是 Python 版） |
| sqlite3 | 直接打开 `.db` 看表、改数据 | `sqlite3` | 0.6 MB | main | 无 | **装**（推荐） |
| postgresql-client | `psql` / `pg_dump` 连 PG（包括 openGauss 的兼容模式） | `postgresql-client` | 5.5 MB（PG 16 客户端） | main | 版本固定是 16；连更新的服务端时 `pg_dump` 会拒绝（`psql` 一般能用） | **装**（推荐） |
| mariadb-client | `mysql` / `mariadb` 命令连 MySQL/MariaDB | `mariadb-client` | **80.5 MB** | universe | 体积是其他所有包加起来的两倍多；另一个选项 `default-mysql-client`（MySQL 8.0）也有 60.3 MB。两者都带 `mysql-common`，**只能选一个** | 全量（不放推荐） |
| redis-tools | `redis-cli` | `redis-tools` | 7.3 MB（含 libjemalloc2） | universe | 只要 `redis-cli` 也只能整包装（里面带了 redis-benchmark 等） | **装**（推荐） |
| shellcheck | 检查 agent 写的 shell 脚本 | `shellcheck` | **41.1 MB**（单个 Haskell 静态二进制） | universe | 版本 0.9.0，有点旧但能用 | 全量 |
| git-delta | 好看的 diff | `git-delta` | 7.5 MB（含 libgit2） | universe | 给人看的，agent 用不上；装了**不要**设成全局 `core.pager`，否则 agent 读到的 `git diff` 全是转义码 | 全量 |
| hyperfine | 命令跑分 | `hyperfine` | 1.2 MB | universe | 无 | 全量 |
| entr | 文件变了就重跑命令 | `entr` | 0.1 MB | universe | 无 | 全量 |
| watch | 定时重跑命令 | — | 已自带（procps） | — | — | 不用动 |
| fd | — | — | 已有（`fd-find` + 软链） | — | — | 不用动 |

## 3. 三档方案

现有镜像大小：这个 arm64 worker 实测 `/usr` + `/opt` + `/var` + `/etc` ≈ **7.5 GB**（解压后；
`dpkg` 管的部分 2.9 GB，其余是 Playwright 浏览器、Rust 工具链、npm 全局包、各 CLI 的 venv）；
`/root` 还有 0.9 GB，大多是构建时留下的缓存，可能也在镜像里。按现在的 Dockerfile 重建还会多一个 agy。
下面的增量是这几组包**一起**模拟安装算出来的（共用的库只算一次）；openssh-client 因为这个容器
已经手动装过，模拟时看不到，按它实际占的 4.0 MB 另外加上。

| 档 | 新增的包 | 多出的空间（解压后） | 镜像大约 | 占比 |
|---|---|---|---|---|
| **最小** | openssh-client、rsync、iproute2、lsof、file；另外把已有的 procps、xz-utils、gnupg 显式写进清单（零成本） | **约 19 MB** | 7.5 GB → ~7.52 GB | +0.25% |
| **推荐** | 最小 + strace、psmisc、socat、mtr-tiny、sqlite3、postgresql-client、redis-tools | **约 37 MB** | ~7.54 GB | +0.5% |
| **全量** | 推荐 + mariadb-client、shellcheck、httpie、traceroute、telnet、yq、git-delta、hyperfine、entr、net-tools、zstd | **约 181 MB** | ~7.68 GB | +2.4% |

推荐档 + mariadb-client（不要全量里的其他东西）≈ 117 MB。全量里 80 MB 来自 mariadb-client、41 MB 来自 shellcheck，
这两个占了全量增量的三分之二。

压缩后的推送/拉取体积大约是上面数字的 1/3～1/2；这一项没有实测（本轮不构建镜像）。

## 4. openssh-client 单独说明

**多平台**：Ubuntu main，amd64 和 arm64 都有（noble-updates 里是 `1:9.6p1-3ubuntu13.20`，两边版本相同）。
依赖里唯一新增的是 libfido2-1 和 libcbor0.10（硬件密钥支持），其余的库镜像里已经有了。

**容器里会用到它的地方**

1. **git 走 SSH**：`git clone git@github.com:org/private.git`、私有 GitLab/Gitea、`git submodule` 里写了
   `git@` 地址的仓库。现在镜像里没有 `ssh`，git 报的是 `cannot run ssh: No such file or directory`，
   agent 很容易误判成「密钥不对」或者「仓库没权限」。
2. **端口转发**：`ssh -L` 把远端数据库或内网服务映射到容器里调试，`ssh -R` 往外暴露端口。
3. **relay / 跳板调试**：连测试机、生产集群的跳板机，或者 `ssh -J` 多跳。
4. **`scp` / `sftp` / `rsync -e ssh`** 传文件，**`ssh-keygen`** 生成 deploy key 或者校验指纹。

**光装它还不够：relay 容器里的 ssh 必须走代理**

在这个 worker（relay 账号，`internal: true` 网络）里实测：

| 做法 | 结果 |
|---|---|
| `ssh -T git@github.com`（直连） | `connect to host github.com port 22: Network is unreachable` |
| `ssh -o ProxyCommand='nc -X connect -x 172.21.0.2:10808 %h %p' -T git@github.com` | 握手成功，GitHub 回 `Permission denied (publickey)`（本来就没配密钥，说明网络是通的；relay 放行 22 端口的 CONNECT） |

也就是说，**就算镜像里装了 openssh-client，relay 容器里直接 `ssh` 也一定报「Network is unreachable」**，
看起来跟服务器防火墙拦了一模一样。你怀疑的「沙箱 → 172 生产集群 SSH relay 那条链路排查卡住/误判」，
可能有两层原因：先是没有 `ssh`，装上之后又因为 ssh 不认 `ALL_PROXY` 而直连失败。那次排查的现场我看不到，
这一点只能说「很可能」，没法证实。

建议在镜像里放一个**静态的**系统级 ssh 配置，让 ssh 自己跟着代理环境变量走，不用改 entrypoint，
也不用每个用户自己写 `~/.ssh/config`：

```
# /etc/ssh/ssh_config.d/coderfleet-relay.conf
# relay 账号的容器没有出网路由：设了 ALL_PROXY 时，ssh 也经 relay 的 HTTP CONNECT 出去。
# PROXY=off 账号没有 ALL_PROXY，这一段不生效；容器网段和本机永远直连。
Match host *,!localhost,!127.0.0.1,!172.21.* exec "env | grep -q ^ALL_PROXY=."
    ProxyCommand sh -c 'p="${ALL_PROXY#*://}"; p="${p##*@}"; exec nc -X connect -x "${p%%/*}" "$0" "$1"' %h %p
```

这段在当前 worker 里用 `ssh -F <这个文件>` 验证过：

- 设了 `ALL_PROXY` 时，`ssh -T git@github.com` 和 `git ls-remote git@github.com:git/git.git` 都能连到 GitHub
  （都停在 publickey 这一步，因为没有密钥）；
- `env -u ALL_PROXY` 时回到直连（`Network is unreachable`），说明 `Match exec` 的判断是生效的；
- `ssh -G 172.21.0.2` 不带 ProxyCommand，说明容器网段确实被排除了。

没验证的：放进 `/etc/ssh/ssh_config.d/` 之后被系统 `ssh_config` 的 `Include` 加载这一步（这个 worker 里
`/etc/ssh/ssh_config` 第 19 行就是 `Include /etc/ssh/ssh_config.d/*.conf`，所以按理没问题）；`172.21.*` 是写死的
默认网段，如果 `docker-compose.yml` 生成时网段可以配置，这里要跟着改，或者改成「从 `NO_PROXY` 里读」。
另外，`ALL_PROXY` 里带用户名密码时，这段会把认证信息丢掉（netcat-openbsd 的 `-X connect` 只能交互式输入密码），
现在的 relay 不需要认证，所以没有影响。

**`~/.ssh` 权限和 known_hosts：只给建议**

- **密钥不要放进镜像。** `/home/byclaw/.ssh` 目前没有挂载（`compose.ts` 只挂账号认证目录、code-server 数据和
  项目的 `EXTRA_MOUNTS`），容器重建后里面的东西就没了。需要密钥的项目，用项目级 `EXTRA_MOUNTS`
  **只读**挂一个专用的 deploy key 目录（不是把主机的 `~/.ssh` 整个挂进来），这样每个项目的密钥互相看不到，
  符合「账号/容器隔离」的原则。
- **权限**：ssh 要求私钥是 `600`、`~/.ssh` 是 `700`，属主是 byclaw。从 macOS/Windows 主机 bind mount 进来的
  文件权限经常不对（ssh 会报 `UNPROTECTED PRIVATE KEY FILE` 并拒绝使用这把密钥）。建议在 entrypoint 里加一步：
  如果 `~/.ssh` 存在且可写，就 `chmod 700 ~/.ssh` 和 `chmod 600` 私钥；只读挂载的，在文档里说明需要在主机那边先把权限设好。
  这一步本轮没有写代码。
- **known_hosts**：在镜像里预置 GitHub / GitLab 的官方主机公钥
  （`/etc/ssh/ssh_known_hosts`，来自它们公开的指纹页面，构建时用 `ssh-keyscan` 抓取并跟官方指纹比对），
  其他主机用 `StrictHostKeyChecking accept-new`（第一次连接自动记下，之后如果变了就拒绝）。**不要**用
  `StrictHostKeyChecking no` 或 `UserKnownHostsFile /dev/null`：agent 遇到 host key 报错时很容易照网上的写法
  这么干，这样就失去了防中间人的保护。
- 领航那边已经有对应的保护：`node-app/src/lead.ts:182` 的 `SECRET` 规则会把碰到 `.ssh/`、`id_rsa`/`id_ed25519`/`id_ecdsa`
  的命令或文件改动标成「要动密钥或登录信息」，交给你本人批准，不让领航自己决定。挂载密钥之后这条规则照样有效。

## 5. Dockerfile 片段草稿（只写在这里，没有改文件）

做法是并进现有的第一个 `RUN`（基础层），不新开一层：这样 apt 索引只下载一次，也不会影响后面
Playwright 那一层的缓存（但会让整个镜像从第一层开始重新构建）。下面是**推荐档**；去掉标了「推荐」的两行
就是最小档，全量档的额外一行附在最后。

```dockerfile
# ── 基础系统工具 ──────────────────────────────────────────
RUN apt-get update && apt-get install -y --no-install-recommends \
    # 网络工具
    curl wget ca-certificates netcat-openbsd iputils-ping dnsutils iproute2 \
    # 远程与传输（ssh/scp/sftp/ssh-keygen；relay 容器里 ssh 经 ALL_PROXY 出网，见下面的 ssh_config）
    openssh-client rsync \
    # 开发基础
    git git-lfs build-essential pkg-config gnupg xz-utils \
    # Python 依赖
    libssl-dev libffi-dev zlib1g-dev libbz2-dev \
    libreadline-dev libsqlite3-dev liblzma-dev \
    # 系统工具与常用开发工具
    bash-completion less vim nano tmux jq fzf htop tree zip unzip fd-find tzdata \
    # 诊断排障（procps 基础镜像已带，这里写明是为了不依赖基础镜像）
    procps lsof file \
    # 诊断排障（推荐）：mtr 走 ICMP，只在 PROXY=off 的容器里能用
    strace psmisc socat mtr-tiny \
    # 数据库客户端（推荐）
    sqlite3 postgresql-client redis-tools \
    && ln -s /usr/bin/fdfind /usr/local/bin/fd \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# relay 容器没有出网路由：ssh 也经 ALL_PROXY 走 relay；PROXY=off 容器和容器网段直连
RUN printf '%s\n' \
    'Match host *,!localhost,!127.0.0.1,!172.21.* exec "env | grep -q ^ALL_PROXY=."' \
    "    ProxyCommand sh -c 'p=\"\${ALL_PROXY#*://}\"; p=\"\${p##*@}\"; exec nc -X connect -x \"\${p%%/*}\" \"\$0\" \"\$1\"' %h %p" \
    > /etc/ssh/ssh_config.d/coderfleet-relay.conf
```

这里用 `printf` 直接写文件，没有用 `COPY`：新 workspace 只从模板拷固定的几个文件
（`node-app/src/conf.ts:427-429`：Dockerfile、entrypoint.sh、`scripts/` 下两个脚本），要 `COPY` 一个新文件就得同时改这份清单。
这一段的转义在本机用 `sh` 跑过一遍（把输出路径换成临时文件），生成的内容跟 §4 一字不差，`ssh -F` 加载后连 GitHub 的结果也一样；但没有经过 `docker build` 实际构建。

全量档在「数据库客户端」后面再加：

```dockerfile
    # 锦上添花（全量）：yq 是 Python 版（kislyuk），语法与 Go 版 mikefarah/yq 不同
    mariadb-client shellcheck httpie traceroute telnet yq git-delta hyperfine entr net-tools zstd \
```

落地时还要做的（本轮没做）：加一个构建后的检查 `ssh -V && rsync --version && ip -V && lsof -v && file --version`，失败就让构建失败，
跟 agy 那段 `test "$(agy --version)" = …` 的做法一样。

## 6. 顺带：agy

现在的 Dockerfile 第 241–254 行会按架构下载 Antigravity CLI 1.5.15、做 sha512 校验、装到
`/usr/local/bin/agy`，最后还校验了版本号。这个 worker 里没有 agy，是因为它的镜像是 2026-07-30 构建的，
比加入 agy 的提交 d071f093（2026-11-23）早。**按现在的 Dockerfile 重建镜像后就会有 agy，不需要再单独装。**
本轮没有构建镜像，这句话是读 Dockerfile 和 git 历史得出的，没有在新镜像里实际运行 `agy --version`。
