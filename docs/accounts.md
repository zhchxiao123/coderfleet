# 账号

一个账号对应一份第三方 CLI 的登录数据（或一组 API Key）。每个账号的登录数据只挂载到它自己的容器里。

在「账号」里管理。

## 添加账号

| 字段 | 说明 |
| --- | --- |
| 类型 | Claude Code、Codex CLI、Antigravity CLI、OpenCode、Hermes Agent、Grok Build、Kimi Code、Pi Agent、DeepSeek Harness、GitHub Copilot、Kiro CLI、Factory Droid |
| 名称 | 字母、数字和连字符；App 会建议 `claude`、`claude-2` 这样的名字 |
| 认证方式 | 「登录账号」或「API Key 等环境变量」。Codex CLI 和 Kiro CLI 只支持登录账号，DeepSeek Harness、GitHub Copilot 和 Factory Droid 只支持密钥 |
| 环境变量 | 选了 API Key 方式时填写，例如 `ANTHROPIC_API_KEY` |
| 网络 | 「经 relay（推荐）」或「直连」，见 [网络与代理](network.md) |

同一类型可以添加多个账号，用不同的名称区分。

## GitHub Copilot、Kiro 和 Factory Droid

先用包含新工具的[项目镜像](projects.md#镜像)重建容器。在桌面或有管理权限的手机上添加账号，把账号绑定到项目，然后在新对话中选择它。已有对话保留原账号，换绑为同类型的其他账号后不能接着用原会话。

| 账号 | 如何配置 | 可以做什么 |
| --- | --- | --- |
| GitHub Copilot | 在密钥框填写带有 [Copilot Requests 权限](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli)的细粒度 GitHub 令牌。后端用 `COPILOT_GITHUB_TOKEN` 传入 | 流式回复、工具审批、回答提问、文字插话、中断和续聊。组织需允许 Copilot CLI |
| Kiro CLI | 点「登录」，按终端提示完成[设备授权](https://kiro.dev/docs/cli/reference/cli-commands/)。每个账号的登录和会话保存在自己的 `.kiro` 挂载目录 | [V3 ACP](https://kiro.dev/docs/cli/v3/acp-migration/) 对话、工具审批、停止。恢复时按服务端声明使用 resume 或 load，不支持就停止。启动时将工作区设为不受信任 |
| Factory Droid（只读） | 填写 `FACTORY_API_KEY` | [Droid Exec](https://docs.factory.com/droid-exec/overview) 单次只读分析、复审、停止和续聊。完成后一次返回结果。使用 CLI 默认只读策略，忽略未受信任目录中的钩子和工具配置 |

Copilot 和 Droid 的密钥文件放在挂载目录外，更新密钥从下一轮生效。费用和配额请在各自的服务里查询。以上三个账号不支持机器助手、自动批准或新开独立分支。Copilot 和 Kiro 发起的审批由你处理，即使在领航派出的对话里也是如此。

领航只在点名时使用这三个账号。例如让它「用 cp 账号只读分析登录失败的原因」，或「让 Codex 在分支上修复登录，交回后指定 fd 账号用 Droid 复审」。后者将复审人和分支一起记录，指定账号不可用时会报错。每个版本仍只接受一次有效复审。

## Hermes 新对话试用 ACP

在使用环境变量的 Hermes 账号中添加 `CODERFLEET_HERMES_ACP=1`，按提示重启容器，然后新开对话。这个模式支持手动审批和停止，需要镜像中有 `hermes-acp` 及 ACP 依赖。旧 CLI 对话始终用原方式续聊。移除开关后，新对话回到 CLI，已建的 ACP 对话继续使用 ACP。恢复失败时不会自动换一条新会话。

## OpenCode 选用 Augment 代码检索

**开启后可能把项目代码发送到 Augment 建立远程索引。** 先确认项目允许，并检查要排除的敏感文件。新镜像安装 Auggie，默认不会通过这项集成启动索引。

在使用环境变量的 OpenCode 账号里保留原模型配置，另加两项。

- `CODERFLEET_AUGMENT_PROJECTS` 填允许索引的项目 ID，多个用英文逗号隔开，例如 `demo,public-docs`。按完整 ID 匹配。
- `AUGMENT_SESSION_AUTH` 填 [Auggie 登录会话](https://docs.augmentcode.com/cli/setup-auggie/authentication)的单行 JSON。请按密钥保管。

重启相关项目容器后，新一轮 OpenCode 对话会为名单中的项目配置 [Context Engine MCP](https://docs.augmentcode.com/context-services/mcp/quickstart-open-code)。工作目录固定为本轮目录，关闭自动发现其他工作区。若 `OPENCODE_CONFIG_CONTENT` 已有同名的 `augment-context-engine`，请先选择保留哪份配置。移除项目 ID 并重启容器可停止后续注入，已有的远程索引需在服务端另行管理。

## DeepSeek Harness

1. 先按[镜像说明](projects.md#镜像)确认项目里有 `dsh 0.3.0-rc.2`。
2. 在桌面或有管理权限的手机上点「添加账号」，选择「DeepSeek Harness」。选「DeepSeek 官方」时填写官方 API Key。选「自定义提供商」时只需该服务的密钥。
3. 在「账号」里打开该账号的「提供商」或「模型提供商」，可以继续添加服务、更新密钥、编辑模型列表或设为默认。
4. 创建项目时选这个账号，或把它加入已有项目并重启项目。新对话在输入栏选择「提供商 / 模型」，默认选中账号指定的提供商和默认模型。官方服务沿用 Harness 默认模型。

### 填写自定义提供商

填写名称，按服务商文档选择协议和 Base URL，再填 API Key、模型 ID 和默认模型。模型 ID 每行一个，也可用逗号分隔，例如 `team/model-a,team/model-b`。模型列表手动维护，服务需要支持对应的流式响应和工具调用。

| API 协议 | Base URL 示例 | Harness 追加的请求路径 |
| --- | --- | --- |
| OpenAI Chat Completions | `https://gateway.example/team/v1` | `/chat/completions` |
| OpenAI Responses | `https://gateway.example/edge/v1` | `/responses` |
| Anthropic Messages | `https://gateway.example` | `/v1/messages` |
| Gemini API | `https://gateway.example/v1beta` | `/models/<模型 ID>:streamGenerateContent` |

请使用项目容器能访问的地址，保留网关需要的路径前缀。不要在地址中放密钥、查询参数或片段。HTTP 会明文传输密钥和对话，需单独确认。

### 续聊和密钥

首条消息发出后，对话固定使用原提供商，可以在它的模型之间切换。更改默认提供商只影响新对话，升级前的对话仍使用官方服务。更换地址或协议时请添加提供商并新建对话。删除提供商会删除它的密钥，用它的旧对话仍可查看，无法继续发送。要续聊，请保留原提供商和会话正在使用的模型。

更新密钥从下一轮生效，编辑自定义提供商时密钥留空会保留原值。后端在 `accounts/<名称>/env` 保存官方密钥，在 `dsh-providers/<账号标识>/` 分开保存各自定义提供商的密钥。每轮只注入选中提供商的密钥。项目终端不会自动获得这些密钥。删除账号会保留文件，若要移除凭据，请先清除官方密钥并逐个删除自定义提供商。

后续消息排队，可以中断、在原项目目录续聊。Harness 在工作区内可直接执行常规操作，需要额外授权时才显示审批卡。开启「自动」或运行定时任务会自动批准能关联到工具的请求。暂不支持插话、机器助手和独立分支任务。

## 登录

点账号行上的「登录」，App 打开一个终端并运行这个 CLI 自己的登录命令。在浏览器里完成授权，需要时把授权码粘贴回终端，完成后关闭窗口。

登录在这个账号正在运行的项目容器里进行；没有运行中的容器时会起一个临时容器，这时镜像必须已经准备好。

登录过期后，同一位置的按钮变成「重新登录」。

## 套餐额度

以登录方式认证的 Claude Code 和 Codex 账号会显示「5 小时」和「本周」的已用比例以及重置时间，对话页顶栏也有一个小标签。

- 账号至少要有一个项目容器在运行，额度才查得到。
- 账号忙的时候每 5 分钟刷新一次，空闲时每小时一次；也可以在账号菜单里点「刷新额度」。

## 修改和删除

账号行的菜单里可以「编辑环境变量」「重新登录」「刷新额度」「删除账号」。

删除账号前，先在使用它的每个项目中[移除或替换该账号](projects.md#更换项目账号)。删除后，登录数据仍保留在工作区的 `accounts/<名称>/` 里，需要的话自己删除。
