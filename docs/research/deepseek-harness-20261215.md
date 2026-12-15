# CoderFleet 接入 DeepSeek Harness

2026-12-15，基于 CoderFleet `f967a2c`，对照 [DeepSeek Harness 源码 5cbf6b8](https://github.com/deepseek-ai/deepseek-harness/tree/5cbf6b8d614020bb10f4c1343b0f26c61a40767f) 和 [npm 发布包 0.3.0-rc.2](https://registry.npmjs.org/@deepseek-ai/dsh/0.3.0-rc.2)。研究分支已把 DeepSeek Harness 接入桌面和手机，更新了共享镜像模板。已有工作区需要自行同步模板并重新构建，见[账号设置](../accounts.md#deepseek-harness)。

本文记录最初的官方 API 接入。自定义网关和多提供商配置见[后续验证](dsh-providers-20261215.md)。

## 接入方式

DeepSeek Harness 是一种可选的编程账号 `dsh`。用户给项目绑定账号，发消息时由项目容器启动 `dsh --profile acp`。CoderFleet 掌握任务、审批和记录，Harness 负责模型、工具循环和原生会话。领航、翻译、标题继续用 `models.conf`，它们无需加载 Harness。

| 入口 | 适用场景 | 对本项目的影响 |
| --- | --- | --- |
| [ACP](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/acp/acp/README.md) | 常规项目对话 | 与 Kimi、Grok 共用 [acp-worker.ts](../../node-app/src/acp-worker.ts)，保留任务日志、控制邮箱和 HTTP MCP。逐条提交消息后才产生文字更新，不能承诺逐 token 刷新。 |
| [TypeScript SDK](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/sdk/client/README.md) | 需要原生提问、命令或更改工作目录 | 可用 `onUserQuestion`、`resumeSession`、`setWorkingDirectory`，需独立 worker 处理事件和审批。若首版必须覆盖跨目录任务，优先验证它。 |
| [Headless](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/apps/cli/reference/README.md) | 单次命令 | stdout 只有最终文本，无法直接驱动对话中的审批卡和工具记录。 |

## 实测结果

[验证脚本](../../scripts/deepseek-harness-probe.mjs) 直接使用项目注册的 dsh，在独立子进程里调用 `runWorker`、`ControlMailbox` 和 `applyEvent`。每轮都启动真实的 dsh 进程。模型由回环地址的 Messages 流式响应模拟，定时列表由测试脚本回复。未使用真实 API Key，也未调用付费模型。

| 检查 | 结果 |
| --- | --- |
| 首轮与续聊 | 默认请求使用 `deepseek-v4-flash`。第二个进程恢复同一会话，下一次模型请求含上轮回答，界面数据中的回答没有重复。 |
| 切换目录 | 换成另一个实际目录后，返回 `session cwd does not match`，退出码 1，模型请求为零。回到原目录仍能恢复。 |
| 项目工具 | 恢复会话后通过 HTTP MCP 调用 `mcp__coderfleet__list_schedules`，控制邮箱返回的测试数据进入下一次模型请求。该轮模型地址使用不可解析的测试域名，经本地 HTTP 代理访问，MCP 走回环地址。未读写真实定时任务。 |
| 选模型 | 指定本版本的 ACP 选项值后，收到的模型请求变为 `deepseek-v4-pro`。没有验证真实账号可用的模型清单。 |
| 命令 | 默认权限下 `bash` 执行 `printf cf-check`，工具状态为完成，输出正确。 |
| 拒绝与允许 | 对测试项目目录外、仍在临时目录内的文件请求一次写入授权。拒绝时文件未出现，允许时实际文件内容正确。脚本还核对了两次审批卡上的工具名与路径。 |
| 中断 | 模型请求尚未返回时，通过邮箱发送中断，收到中断事件，worker 返回 143。 |

## 实现与边界

- **工具审批。** [上游 ACP 实现](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/acp/acp/src/index.ts) 先发工具事件，随后用工具 ID 请求审批。[worker](../../node-app/src/acp-worker.ts) 从本轮同一会话的记录读取标题和参数。找不到记录、工具已经结束或缺少必要信息时拒绝，包括自动模式。默认使用 `workspace-write`，工作区内的常规操作未必会触发审批。定时任务按现有规则使用自动模式，Harness 没有固定规矩钩子。
- **凭据。** [账号注册表](../../node-app/src/accounts.ts) 声明只收 `DEEPSEEK_API_KEY`。[桌面](../../node-app/ui/js/accounts.js)和[手机](../../mobile/lib/src/ui/account_manager.dart)不提供终端登录。[工作区](../../node-app/src/conf.ts)把密钥写入 `accounts/<名称>/env`，文件权限为 0600。[Compose](../../node-app/src/compose.ts) 仅挂载同级的 `home/` 到 `/home/byclaw/.dsh`。[docker exec](../../node-app/src/docker.ts) 按轮传入密钥文件，单账号项目也如此。清空密钥后无法发起下一轮。[上游配置](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/bundle/base/cordis.patch.yml) 会优先读取 `.credentials.yaml`，因此发现这个文件时会提示冲突并停止。多账号项目仍共用容器和挂载目录，不能用作不互信用户之间的隔离边界。
- **模型与会话。** 首版使用默认模型，其他显式选择会被拒绝。验证脚本直接向 ACP 传递模型选项，仅用于验证协议。将来开放选择时需从 [configOptions](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/acp/acp/src/model-control.ts) 读取选项。新消息排队，机器助手和独立分支任务未开放。跨目录恢复失败时保留历史，不自动重发。
- **镜像。** [Dockerfile](../../node-app/template/Dockerfile) 用 NodeSource 的 Node.js 24.x，最低 24.22.3，npm 固定 11.4.2。镜像和 worker 都检查 dsh 版本。旧镜像不会自动升级。自动化回归覆盖[账号、挂载、密钥轮换、会话与审批](../../node-app/test/dsh.test.mjs)。

## 复现

在仓库根目录使用符合要求的 Node.js 24 和 npm 11.4.2 运行。已有编译产物时可跳过第一行。脚本使用临时工作目录和假密钥，退出时清理会话和写入文件。安装目录可以复用。

```bash
(cd node-app && npm ci && npm run build)
probe_dir="$(mktemp -d)"
npm install --prefix "$probe_dir" -g --ignore-scripts @deepseek-ai/dsh@0.3.0-rc.2
PATH="$probe_dir/bin:$PATH" node scripts/deepseek-harness-probe.mjs
```

预期出现 9 行 `PASS`。其中 `moved` 验证跨目录请求会被拒绝，`interrupt` 验证中断退出。Linux arm64 上已用 Node.js 24.24.0 和本地 npm 缓存安装的 dsh 验证。另在现有 CoderFleet arm64 镜像上离线加入 Node.js 24.24.0 和 pnpm 安装的同版 dsh，使用非特权用户 `byclaw`、关闭外网运行同一脚本，9 项均通过。

Docker Hub 拉取 Ubuntu 基础镜像时连接被重置。尚未完成从头构建双架构镜像、真实 API 计费请求、实际 relay 出口或容器重建验证。离线安装不含部分可选原生依赖，未验证图片和 Office 文档工具。
