# CoderFleet 接入 DeepSeek Harness

2026-12-15，基于 CoderFleet `f967a2c`，对照 [DeepSeek Harness 源码 5cbf6b8](https://github.com/deepseek-ai/deepseek-harness/tree/5cbf6b8d614020bb10f4c1343b0f26c61a40767f) 和 [npm 发布包 0.3.0-rc.2](https://registry.npmjs.org/@deepseek-ai/dsh/0.3.0-rc.2)。研究分支将共享镜像模板升级到 Node.js 24，尚未预装 dsh 或启用新账号。

## 建议

把 DeepSeek Harness 作为一种可选的编程账号 `dsh`。用户给项目绑定账号，发消息时由项目容器启动 `dsh --profile acp`。CoderFleet 掌握任务、审批和记录，Harness 负责模型、工具循环和原生会话。领航、翻译、标题继续用 `models.conf`，它们无需加载 Harness。

| 入口 | 适用场景 | 对本项目的影响 |
| --- | --- | --- |
| [ACP](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/acp/acp/README.md) | 常规项目对话 | 与 Kimi、Grok 共用 [acp-worker.ts](../../node-app/src/acp-worker.ts)，保留任务日志、控制邮箱和 HTTP MCP。逐条提交消息后才产生文字更新，不能承诺逐 token 刷新。 |
| [TypeScript SDK](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/sdk/client/README.md) | 需要原生提问、命令或更改工作目录 | 可用 `onUserQuestion`、`resumeSession`、`setWorkingDirectory`，需独立 worker 处理事件和审批。若首版必须覆盖跨目录任务，优先验证它。 |
| [Headless](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/apps/cli/reference/README.md) | 单次命令 | stdout 只有最终文本，无法直接驱动对话中的审批卡和工具记录。 |

## 实测结果

[验证脚本](../../scripts/deepseek-harness-probe.mjs) 在独立子进程里临时注册 dsh，调用项目现有的 `runWorker`、`ControlMailbox` 和 `applyEvent`。每轮都启动真实的 dsh 进程。模型由回环地址的 Messages 流式响应模拟，定时列表由测试脚本回复。未使用真实 API Key，也未调用付费模型。

| 检查 | 结果 |
| --- | --- |
| 首轮与续聊 | 默认请求使用 `deepseek-v4-flash`。第二个进程恢复同一会话，下一次模型请求含上轮回答，界面数据中的回答没有重复。 |
| 切换目录 | 换成另一个实际目录后，返回 `session cwd does not match`，退出码 1，模型请求为零。回到原目录仍能恢复。 |
| 项目工具 | 恢复会话后通过 HTTP MCP 调用 `mcp__coderfleet__list_schedules`，控制邮箱返回的测试数据进入下一次模型请求。未读写真实定时任务。 |
| 选模型 | 指定本版本的 ACP 选项值后，收到的模型请求变为 `deepseek-v4-pro`。没有验证真实账号可用的模型清单。 |
| 命令 | 默认权限下 `bash` 执行 `printf cf-check`，工具状态为完成，输出正确。 |
| 拒绝与允许 | 对测试项目目录外、仍在临时目录内的文件请求一次写入授权。拒绝时文件未出现，允许时实际文件内容正确。审批卡缺参数，见下文。 |
| 中断 | 模型请求尚未返回时，通过邮箱发送中断，收到中断事件，worker 返回 143。 |

### 开放审批前需修复

[上游 ACP 实现](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/acp/acp/src/index.ts) 先发送工具事件，再请求审批。请求的 `toolCall` 只有 ID。当前 `Turn.acceptRequest` 只看请求本身，因此待审批事件的标题是 `Tool`，参数为 `{}`，同一轮的工具记录已经有 `write` 和目标路径。

在临时源码副本中，给 dsh 的审批显示逻辑加了以下查找，随后用 `display` 生成标题和详情。重新编译并复跑，允许和拒绝两张卡的数据都包含 `write` 和正确路径。分支保留原 worker，便于复现缺陷。

```ts
const prior = this.spec.agent === 'dsh' ? this.tools.get(str(tool.toolCallId)) : undefined;
const display = { ...prior, ...tool };
```

正式接入时只把合并结果用于展示，不能据此自动批准。缺失或无法关联的工具信息应禁止放行。补测并发审批、过期和取消，再从桌面与手机检查用户实际看见的路径和理由。

## 落地顺序

1. **共享 Node.js 24。** dsh 发布包要求 `^24.22.3 || >=26.13.1`。[Dockerfile](../../node-app/template/Dockerfile) 用 NodeSource 的 24.x，构建时检查最低版本 24.22.3，保留 npm 11.4.2。worker 和 dsh 可用同一个 Node。后续在镜像中安装固定版本的 dsh，分别验证 Linux arm64 和 amd64 的原生依赖、默认权限下的读写、执行测试、取消和退出。Linux 的[沙箱实现](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/sandbox/sandbox-local/README.md) 会探测 bubblewrap 和 Landlock。运行器不可用时明确报告，不自动提权。
2. **账号和凭据。** 在 [accounts.ts](../../node-app/src/accounts.ts) 注册 `dsh`，独立挂载 `/home/byclaw/.dsh`，设置 `DSH_HOME`、`DSH_TELEMETRY_DISABLED=1`，首版只接受 `DEEPSEEK_API_KEY`。在 [conf.ts](../../node-app/src/conf.ts)、[桌面](../../node-app/ui/js/accounts.js) 和 [手机](../../mobile/lib/src/ui/account_manager.dart) 补齐只允许环境变量认证的选择及校验。现有 `envAuth` 只表示允许环境变量，仍会给出登录选项。ACP 的 `authenticate` 不验证模型凭据。[官方适配器](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/llm/llm-deepseek-api-key/README.md) 使用 Messages 协议，不能直接照搬系统模型的 Chat Completions 地址。
3. **先核对隔离再开放共享。** [compose.ts](../../node-app/src/compose.ts) 在单账号项目使用 `env_file`，多账号项目由 [docker.ts](../../node-app/src/docker.ts) 的 `accountExec` 按轮注入。同一容器会挂载各账号目录，[基础配置](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/bundle/base/cordis.patch.yml) 还会优先读取托管凭据。验证换 key、空 key、账号切换和两个项目共用账号，避免读到旧凭据或其他账号的文件。分别测直连与 relay，确认模型请求遵守出口，回环 MCP 走 `NO_PROXY`。
4. **复用现有对话链。** 分别在 [tasks.ts](../../node-app/src/tasks.ts) 的 `WORKERS` 和 [acp-worker.ts](../../node-app/src/acp-worker.ts) 的 `ACP_AGENTS` 注册，`requireDefaultMode: false`，关闭机器助手和插话，后续消息排队。保持手动审批，不加入 `AUTO_KEEPS_FIXED_RULES`。先用默认模型，同步收紧 `takesModel`，否则新类型会自动接受任意模型名。开放模型选择时读取 [分组配置项](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/acp/acp/src/model-control.ts) 中的原始 `value`，显示 `name`。思考强度也需读取实际选项。
5. **保留分支限制。** [jobs.ts](../../node-app/src/jobs.ts) 当前只允许 Claude 和 Codex 开独立分支。[server.ts](../../node-app/src/server.ts) 会在切换工作目录后继续使用作者会话 ID，且任务运行时会自动放行。将来放开前，须验证 SDK 恢复后切目录和权限根的变化，或明示用户另开工作树会话并交接上下文。恢复失败时保留原记录，禁止静默换会话或重发提示词。

## 复现

在 Linux arm64 上使用 NodeSource 的 Node.js 24.24.0 同时运行 worker 与 dsh，9 项检查全部通过。另在宿主机现有的 CoderFleet arm64 镜像中离线升级 Node 和 npm，确认 Codex、Claude Code、OpenCode、Pi、Trellis、Playwright 均能输出版本。该检查只覆盖已有的 CLI 版本。在当前工作容器中切到 Node.js 24.24.0 后，另确认了 Codex 0.177.3、Claude Code 2.1.335、OpenCode 1.19.6、Pi 1.7.0、Trellis 0.6.17 和 Playwright 1.65.2 能启动并输出版本。

在仓库根目录运行以下命令，使用符合要求的 Node 24 和 pnpm 10（实测 10.34.10）。已编译的项目可以跳过第一行。临时安装跳过生命周期脚本，排除了下载较慢的 Linux arm64 LibreOffice 二进制包，本次未验证文档工具。pnpm 提示 OpenTelemetry 同级依赖版本不匹配，实验关闭了遥测。

```bash
(cd node-app && npm ci && npm run build)
probe_dir="$(mktemp -d)"
cat > "$probe_dir/package.json" <<'JSON'
{
  "private": true,
  "dependencies": { "@deepseek-ai/dsh": "0.3.0-rc.2" },
  "pnpm": { "overrides": { "@deepseek-ai/libreoffice-kit-linux-arm64-glibc": "-" } }
}
JSON
(cd "$probe_dir" && pnpm install --ignore-scripts)
node scripts/deepseek-harness-probe.mjs "$(command -v node)" "$probe_dir/node_modules/@deepseek-ai/dsh/lib/bin.js"
```

预期出现 9 行 `PASS`。其中 `moved` 验证跨目录请求会被拒绝，`interrupt` 验证中断退出。脚本会清理临时会话和测试文件，安装目录可复用。Docker Hub 拉取 Ubuntu 基础镜像时连接被重置。完整双架构镜像构建、真实账号登录与计费、代理出口、容器重建和客户端交互仍需单独验收。
