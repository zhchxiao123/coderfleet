# DeepSeek Harness 接入多家模型提供商

2026-12-15 · CoderFleet `a68ca1f8` · Linux arm64 · Node.js 24.24.0 · `@deepseek-ai/dsh@0.3.0-rc.2`

**结论**　现有镜像固定的 Harness 版本已经支持自定义提供商。建议保留官方账号的现有行为，在一个 Harness 账号下增加多份提供商配置，创建对话时选择「提供商 / 模型」。首条消息发出后固定提供商，避免将历史发给其他服务。后续已在同一分支实现，见[账号设置](../accounts.md#deepseek-harness)和[验证脚本](../../scripts/dsh-providers-probe.mjs)。

## 用户怎么用

例如一个项目绑定一个 Harness 账号。账号下有「DeepSeek 官方」「公司网关」「自建推理服务」三项，新对话可以分别选它们。公司网关可以有多个模型，包括带斜杠的模型 ID。相同模型名也要显示提供商名，便于辨认目的地。

添加自定义提供商时填显示名称、协议、Base URL、API Key 和至少一个模型 ID，选一个默认模型。提供商内部 ID 由后端生成，改显示名称时保留。先支持手填模型，不依赖网关提供模型枚举。选填的「测试连接」应从项目容器经实际出口发送一次用户确认的最小请求，明确可能收费，不带项目文件或会话历史。

## 本地验证

使用真实的 Harness ACP 进程和两个回环 HTTP 服务。各服务模拟流式模型响应，脚本只提供临时密钥。下表是测试服务收到的请求。Base URL 列只列出主机后的路径，四种协议均保留了自定义前缀。

| 协议 | Base URL 路径 | 收到的请求路径 | 认证头 |
| --- | --- | --- | --- |
| OpenAI Chat Completions | `/team/v1` | `/team/v1/chat/completions` | `Authorization: Bearer …` |
| OpenAI Responses | `/edge/v1` | `/edge/v1/responses` | `Authorization: Bearer …` |
| Anthropic Messages | `/gateway` | `/gateway/v1/messages` | `x-api-key` |
| Gemini API | `/google/v1beta` | `/google/v1beta/models/model-d:streamGenerateContent` | `x-goog-api-key` |

各协议均验证了模型 ID、工具声明和完整文本回复。Chat Completions 另验证了以下行为。

- **工具与续聊**　模拟模型要求运行 `printf harness-ok`，Harness 在临时项目中执行后将输出以工具结果回传。换进程和密钥后，旧会话带上前一轮回答并使用新密钥。
- **地址变化**　原提供商 ID 和模型 ID 不变，仅改到另一个本地监听端口。恢复后新端点收到旧会话内容。地址变更应创建新的提供商绑定，旧 Key 也不能默认复制给新地址。
- **失效配置**　在无其他凭据来源的临时环境中，缺少指定密钥、移除原提供商、移除原模型均失败，两个测试服务都没有收到对应请求。后两种情况 CLI 只返回内部错误，产品应在启动前给出具体提示。
- **项目代码**　验证脚本通过 `CF_DSH_ROUTE` 和 `CF_MODEL_KEY` 启动项目的 `runWorker`，经 `applyEvent` 验证首轮、续聊和同一提供商内换模型。该脚本不经过账号 API、Docker 和客户端界面。

另外，在同一项目目录与 `DSH_HOME` 下同时启动 Messages 和 Responses 两个进程，分别传入独立配置文件和密钥。两边收到的路径和认证头均正确。没有对真实提供商计费、代理出口、图片输入、各家推理参数和全部协议的工具调用做验证。更换网关后需要核实其流式和工具调用兼容性。

## 改造前的限制

- [账号注册表](../../node-app/src/accounts.ts) 固定了 `DEEPSEEK_BASE_URL`，并指定 `DEEPSEEK_API_KEY`。[账号配置](../../node-app/src/conf.ts) 拒绝额外环境变量。[worker](../../node-app/src/acp-worker.ts) 会检查官方密钥，直接修改项目环境变量无法完整切换协议和模型。
- [账号绑定](../../node-app/src/conf.ts) 和 [Compose](../../node-app/src/compose.ts) 都限制一个项目里每种账号只能有一个。一个提供商建一个 dsh 账号不能满足同项目自由选择的需求。[会话解析](../../node-app/src/server.ts) 在原账号被替换时还会尝试同类账号，新的提供商绑定要禁止这种静默替换。
- [模型能力](../../node-app/src/tasks.ts) 和 [发送入口](../../node-app/src/server.ts) 目前只支持 Harness 默认模型。现有 `models.conf` 给领航、翻译和标题使用，只有 `openai` 与 `anthropic` 两类。建议复用表单和校验逻辑，保持系统模型和项目账号分开授权，避免把系统模型密钥自动送进项目容器。

## 建议的实现

[上游模型指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md)列出了内置提供商和四种自定义协议。[pi-ai 适配器](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/llm-pi-ai/README.md)负责协议转换。[ACP 配置](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)决定新会话默认使用的提供商与模型。实测可由 worker 生成下列配置，并用 `dsh --profile acp --patch <临时文件>` 加载。这里的 URL、名称和模型均为示例。

```yaml
- id: llm-pi-ai
  config:
    providers:
      cf-gateway:
        api: openai-completions
        apiKeyEnv: CF_MODEL_KEY
        baseURL: https://gateway.example/team/v1
        models:
          - id: team/model-a
- id: acp
  config:
    provider: cf-gateway
    model: team/model-a
```

1. **配置与兼容**　官方账号沿用现有启动路径，旧会话继续走官方服务。允许新账号仅配置第三方服务，不要求先填 DeepSeek Key。后台只接受结构化字段，协议限定为表中四种。Base URL 保留路径前缀，禁止嵌入凭据、查询串和片段。默认 HTTPS，内网 HTTP 需要用户明确选择。不要开放任意插件、YAML、请求头或变量名输入。
2. **凭据与启动**　每个提供商的密钥单独保存在挂载目录外，管理 API 只回传是否已设置。沿用 [accountExec](../../node-app/src/docker.ts) 的 `docker exec --env-file`，只为本轮注入所选密钥。自定义模式用专用变量，不注入官方 Key。由 worker 在容器临时目录为每轮创建独立的 0600 配置，结束后清理。配置只含密钥引用。保留现有托管凭据冲突检查，缺密钥时在启动前拒绝，防止从项目环境取到其他凭据。共享容器里的进程与项目文件并不构成不同用户间的安全隔离。
3. **会话与调度**　在首轮记录账号身份、不可复用的提供商 ID、地址与协议版本、模型 ID。普通续聊、排队消息、定时和领航派活均复核绑定。密钥轮换沿用绑定。换提供商、协议或目的地址时新开会话。原绑定失效则保留只读历史并提示修复，不自动切回默认服务。前端使用后端返回的配置 ID，不能在发消息时直接指定外发 URL。需要会话内切换同一提供商的模型时，从 ACP `configOptions` 读取实际选项值。
4. **发布验收**　覆盖官方老账号、纯第三方账号、多端选择、不同项目共用账号、代理与直连、过期密钥、错误地址和续聊。用两个明确授权的真实端点分别验证一次流式回复、工具调用及审批。未验证过的多模态和推理能力不默认开启。

## 复现

在研究分支根目录使用 Node.js 24.22.3 以上的 24.x，实测 npm 11.4.2。已有编译产物和对应版本的 dsh 时只需最后一行，确保 dsh 已在 PATH 上。

```bash
(cd node-app && npm ci && npm run build)
probe_dir="$(mktemp -d)"
npm install --prefix "$probe_dir" --global --ignore-scripts @deepseek-ai/dsh@0.3.0-rc.2
export PATH="$probe_dir/bin:$PATH"
node scripts/dsh-providers-probe.mjs
```

脚本打印 `PASS` 和一行 `OBSERVED`。后者记录地址改变仍会发送历史的上游行为。脚本结束后清理临时会话与配置，保留安装目录供复用。
