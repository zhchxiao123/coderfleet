下面三张图分别是：用户点名直接派发（主流程）、中途停止和出错、主模型自己委托。图里标“新增”的是要做的部分，其余都是现有能力。

### 图 1：用户点名 Claude Code，跳过主 Agent

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant FE as 前端
    participant BE as ByClaw BE
    participant W as Harness Worker<br/>(worker.ts)
    participant SR as session-runtime<br/>(A 上)
    participant SA as DSH ctx.subagents
    participant P as claude-code provider<br/>(新增 ByClaw 插件)
    participant TE as dsh-tool-env<br/>ToolSandboxManager
    participant B as coding 沙箱 B<br/>(Claude Code CLI)
    participant M as 平台模型<br/>(anthropic-messages)

    U->>FE: 发消息，选择“交给 Claude Code”
    FE->>BE: 消息 + subagentTarget=claude-code（新增字段）
    BE->>W: AskAgentCommand（经 Redis）
    W->>SR: ask(command)
    Note over SR: 识别点名（新增）<br/>不调用主模型
    SR->>SA: startActivation(provider=claude-code,<br/>delivery=caller, parent=本会话 Agent)
    SA->>P: start(request: prompt, cwd, signal)
    P->>TE: 申请 coding 租约
    TE-->>P: leaseId, workspaceRoot=/by
    P->>P: 从模型管理取连接，按次生成环境变量
    P->>TE: spawn(claude CLI, cwd, env)（新增：按租约 spawn）
    TE->>B: SSH 起进程（stdin/stdout 双向管道）
    SA-->>SR: activation(childId)

    loop Claude 执行中
        B->>M: 模型请求
        M-->>B: 流式返回
        B-->>P: SDK 消息（正文 / 工具调用 / 工具结果）
        P-->>SR: 子 Agent 事件（新增桥接）
        SR-->>BE: emitChunk（session_scope=child）
        BE-->>FE: 推送
        FE-->>U: 子任务卡实时更新正文和步骤
    end

    B-->>P: result（success）后进程退出
    P->>TE: 归还租约
    P-->>SA: SubagentResult（最终答案）
    SA-->>SR: activation.result
    SR->>SR: 把任务和结果写进 DSH 会话<br/>（parent.inject，持久性待实测）
    SR-->>W: 最终答案
    W-->>BE: AgentTaskResult
    BE-->>FE: 本轮完成
    FE-->>U: 显示最终答案
```

### 图 2：中途停止和出错

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant FE as 前端
    participant BE as ByClaw BE
    participant W as Harness Worker
    participant SR as session-runtime
    participant P as claude-code provider
    participant TE as ToolSandboxManager
    participant B as coding 沙箱 B

    rect rgb(245,245,245)
    Note over U,B: 情况 A：用户停止
    U->>FE: 点“停止”
    FE->>BE: 取消
    BE->>W: CancelTaskCommand
    W->>SR: cancel(messageId)
    SR->>P: activation.dispose() / 中止信号
    P->>B: SDK abort，按租约终止进程组（宽限后强杀）
    P->>TE: 归还租约
    P-->>SR: stopReason=aborted
    SR-->>BE: 子任务卡结束（已停止）
    BE-->>FE: 本轮已取消
    end

    rect rgb(245,245,245)
    Note over U,B: 情况 B：执行出错（模型连接错、CLI 起不来、沙箱断开）
    B-->>P: 异常退出或没有 success 结果
    P->>TE: 归还租约（无论成败都归还）
    P-->>SR: stopReason=error + 脱敏诊断
    SR-->>BE: 子任务卡标为失败 + 可读提示
    BE-->>FE: 显示错误，不改由 DSH 兜底回答
    end
```

### 图 3：主模型自己委托（不点名时）

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant SR as session-runtime
    participant LLM as 主 Agent 模型
    participant SA as ctx.subagents
    participant P as claude-code provider
    participant B as coding 沙箱 B

    U->>SR: 普通消息
    SR->>LLM: 主 Agent 推理
    LLM->>SA: 调工具 subagent_claude_code(task)
    SA->>P: start(...)
    P->>B: 同图 1：申请租约、起进程、执行
    SA-->>LLM: 立即返回 childId（后台运行）
    B-->>SR: 执行过程同图 1，按子会话推给前端
    P-->>SA: 最终结果
    SA->>LLM: subagent-settled 通知唤醒父 Agent
    LLM-->>U: 主 Agent 结合结果作答
```

**几点说明：**
- 图 1 和图 3 的区别只在开头：点名时由 Harness 直接调 `startActivation`，所以 `delivery=caller`，主模型一次都不调用；不点名时由主模型调工具发起，结束后父 Agent 被唤醒，再做一轮推理。
- 第 13 步“按租约 spawn”和“子 Agent 事件桥接”是这次要新加的两个接口，也是实时显示能做到的前提。
- 图 1 末尾“写进 DSH 会话”要先实测 `inject` 会不会因会话回收而丢；会丢的话，就退到图 3 那样由父 Agent 做一次很短的收尾。

如果你的界面不渲染 Mermaid，我可以把这三张图做成一个 HTML 文件发给你。
