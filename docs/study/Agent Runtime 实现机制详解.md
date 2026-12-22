# WeKnora Agent Runtime 实现机制详解

> 深入解析 Engine、工具系统、权限治理、上下文管理和事件流的完整运行机制。

---

## 一、核心架构总览

Agent Runtime 的核心是一个自研的 ReAct（Reasoning + Acting）循环引擎，运行在 Go 语言中。整体由四个支柱组成：

```
┌──────────────────────────────────────────────────────────────────────┐
│                        HTTP Request (POST /sessions/stream)          │
└─────────────────────────────┬───────────────────────────────────────┘
                              │
                              ▼
┌──────────────────────────────────────────────────────────────────────┐
│                     AgentEngine.Execute()                            │
│                                                                      │
│  Phase 1: 初始化                                                     │
│    ├─ buildSystemPrompt()    ← 拼装多段 System Prompt                │
│    ├─ buildMessagesWithLLMContext()  ← 组装历史 + 当前问题            │
│    └─ buildToolsForLLM()     ← ToolRegistry 输出 LLM 可用的工具定义   │
│                                                                      │
│  Phase 2: executeLoop() — ReAct 主循环                               │
│    for round in max_iterations:                                      │
│      ├─ manageContextWindow()  ← 压缩或校验上下文                    │
│      ├─ drainSteerMessages()   ← 处理用户中途注入消息                  │
│      ├─ collaboration.Poll()   ← 检查子 Agent 回调                   │
│      ├─ callLLMWithRetry()     ← ① Think: LLM 调用                   │
│      ├─ analyzeToolCalls()     ← ② Analyze: 分析工具调用              │
│      └─ runRoundTools()        ← ③ Act + Observe: 执行工具            │
│                                                                      │
│  Phase 3: 收尾                                                       │
│    ├─ finalizeTurn()           ← 生成最终答案                        │
│    └─ emitCompletionEvent()    ← 发出完成事件                         │
└──────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌──────────────────────────────────────────────────────────────────────┐
│                     EventBus (SSE 推送)                              │
│   progress → thought → tool_call → tool_result → final_answer       │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 二、核心组件详解

### 2.1 AgentEngine — 运行时核心

[engine.go](../../internal/agent/engine.go) 是唯一的入口点，共 1596 行代码，关键方法如下：

| 方法 | 职责 |
|------|------|
| `Execute()` | 入口方法，创建状态、初始化消息、启动循环 |
| `executeLoop()` | ReAct 主循环，管理轮次控制流 |
| `runReActIteration()` | 单轮迭代：Think → Analyze → Act → Observe |
| `runRoundTools()` | 批量并行执行工具调用 |
| `buildSystemPrompt()` | 拼接多段 System Prompt |
| `estimateCurrentTokens()` | 估算当前消息 token 数 |
| `manageContextWindow()` | 上下文窗口管理（主动压缩） |
| `forceCompaction()` | 溢出恢复（被动压缩后重试） |

**状态结构**（[types.AgentState](../../internal/types/agent.go)）：

```go
type AgentState struct {
    RoundSteps    []AgentStep    // 每一轮的步骤记录（思考文本 + 工具调用列表）
    KnowledgeRefs []*SearchResult // 检索到的知识库引用
    IsComplete    bool           // 是否已产出最终答案
    CurrentRound  int            // 当前轮次编号
    TurnUsage     TokenUsage     // 本 turn 累计 token 用量
    Suspended     *PromptSuspension // 被暂停的原因（HITL/MCP OAuth 等）
}
```

---

### 2.2 ToolRegistry — 工具注册中心

[tools/registry.go](../../internal/agent/tools/registry.go) 管理 Agent 可调用的所有工具：

```go
type ToolRegistry struct {
    tools           map[string]types.Tool      // 已完全注册的工具体系
    deferred        map[string]bool             // 仅声明但未暴露给 LLM 的工具
    executionGuard  func(context.Context, Tool) error  // 执行前权限门控
    mcpCallGuard    MCPCallGuard               // MCP 调用安全守卫
    maxToolOutputSize int                       // 工具输出字符上限（默认 16384）
}
```

**关键设计**：

- **First-Wins 策略**：同名工具只注册第一个，防止工具劫持（GHSA-67q9-58vj-32qx）
- **Deferred 注册**：MCP 工具先注册名称但不暴露 schema 给 LLM，首次使用时才拉取完整定义
- **Panic 隔离**：工具执行 panic 时 catch 并转为失败结果，不影响整个 Agent
- **Session 绑定**：每个 session 可有不同的工具视图（`BindSession(id)`）

工具输出限制：

```go
const DefaultMaxToolOutput = 16 * 1024  // 16KB per tool output
```

---

### 2.3 Policy Engine — 权限治理

[policy/policy.go](../../internal/agent/policy/policy.go) 定义了**风险等级 × 访问级别**的二维决策矩阵：

**风险等级**：

| Risk | 含义 | 典型工具 |
|------|------|---------|
| `read` | 无副作用读取 | read_document, list_documents |
| `probe` | 查询外部资源 | search_knowledge, web_fetch |
| `write` | 可恢复的数据变更 | wiki_write_page, parse_update |
| `destructive` | 不可逆操作 | knowledge_delete, user_delete |

**访问级别**（[assistant.go](../../internal/types/assistant.go)）：

| Level | 含义 | Read | Probe | Write | Destructive |
|-------|------|------|-------|-------|-------------|
| `read_only` | 只读 | ✅ | ❌ Deny | ❌ Deny | ❌ Deny |
| `confirm`（默认）| 需确认 | ✅ | ✅ | ⚠️ Ask | ⚠️ Ask |
| `auto_write` | 自动写 | ✅ | ✅ | ✅ | ⚠️ Ask |

额外 override：工具可通过 `RequiresAlwaysApproval()` 标记强制审批，不论风险等级如何。

---

### 2.4 HITL Broker — 人工介入协调器

[hitl/broker.go](../../internal/agent/hitl/broker.go) 实现分布式的审批等待：

```go
type Broker struct {
    store       Store              // Redis/DB 持久化审批请求
    rdb         *redis.Client      // Pub/Sub 唤醒等待者
    suspensions SuspensionStore    // 挂起状态存储
}
```

流程：

```
Agent 要执行一个 destructive 操作
    ↓
Broker.Await(ctx, Spec{kind:"delete_knowledge", payload:{...}})
    ↓ 写入 DB + Redis pub/sub 广播
    ↓ Agent goroutine 阻塞等待...

用户在 UI 上收到通知（WebSocket/SSE 推送）
    ↓ 点击"同意"或"拒绝"
Broker.Resolve(ctx, ResolveRequest{id, resolution})
    ↓ compare-and-set（CAS）保证多副本一致性
    ↓ Redis pub/sub 唤醒阻塞的 Await()
    ↓ Agent 获得 Outcome 继续执行
```

关键保障：

- **Lease 续期**：每 10 秒 renew lease（TTL 30 秒），防 owner 进程崩溃
- **Poll 兜底**：即使 pub/sub 丢失，waiter 也持续 poll DB
- **Collaboration 集成**：子 Agent 的审批请求通过父子 mailbox 透传

---

### 2.5 Compaction — 上下文压缩

[compaction/settings.go](../../internal/agent/compaction/settings.go) 定义了两层预算管理：

| 参数 | 默认值 | 含义 |
|------|--------|------|
| `MaxContextTokens` | 200,000 | 模型上下文窗口上限 |
| `ReserveTokens` | 16,384 | 预留给下一次回复的预留空间 |
| `KeepRecentTokens` | 20,000 | 压缩后必须保留的最新对话量 |
| `Threshold()` | Max - Reserve | 超过此值触发压缩 |
| `summaryBudget()` | Reserve × 4/5 | 单次摘要最大输出 token 数 |

**触发逻辑**（[engine.go:924-929](../../internal/agent/engine.go#L924-L929)）：

```go
currentTokens := e.estimateCurrentTokens(*messagesPtr)
managed, changed := e.manageContextWindow(ctx, *messagesPtr, round, currentTokens)
if changed {
    *messagesPtr = managed  // 用摘要替换旧消息
    currentTokens = e.tokenEstimator.EstimateMessages(managed)
}
```

**溢出恢复**（[engine.go:989](../../internal/agent/engine.go#L989)）：如果模型返回时提示 context limit exceeded，则调用 `forceCompaction()` 并立即重试一次，避免浪费整轮预算。

---

### 2.6 Progressive Disclosure — 渐进式技能披露

[skills/manager.go](../../internal/agent/skills/manager.go) 解决工具定义膨胀问题：

```go
type Manager struct {
    installed map[string]*Skill   // 全部已安装 skill
    active    map[string]bool     // 本次会话激活的 skill
}
```

工作原理：

- 系统预装了数十个 skill（文件操作、数据分析、wiki 管理等）
- 并非所有 skill 一开始就暴露在 LLM 面前
- Agent 运行过程中根据上下文按需激活相关 skill
- 通过 prompt injection 将 skill 描述动态插入 system prompt

System Prompt 构成：

```
System Prompt = 基础指令
             + Knowledge Base Profile（知识库描述）
             + Memory Prompt（长期记忆）
             + Active Skills 说明（动态插入）
             + MCP 工具列表（动态加载）
```

---

### 2.7 Collaboration — 多 Agent 委托

[collaboration/binding.go](../../internal/agent/collaboration/binding.go) 实现父-子 Agent 链：

```go
type Binding struct {
    Runtime *Runtime
    Scope   types.GroupScope
    Child   *Binding  // 子 Agent 引用
    Parent  *Binding  // 父 Agent 引用
}
```

- 最多支持 **16 个子 Agent 并发**
- 事件通过持久化的 `agent_collaborations` 表存盘，进程崩溃后可从断点恢复
- `Binding.Poll()` 读取子 Agent 的 mailbox，`WaitCursor` 控制消费进度
- 父 Agent 在每轮开始时 `poll()` 检查子任务完成状态

---

### 2.8 EventBus — SSE 事件流

[event/event.go](../../internal/event/event.go) 定义了一套完整的事件类型体系：

```go
// Agent streaming events (for real-time feedback)
EventAgentProgress      EventType = "progress"       // 中间状态更新
EventAgentThought       EventType = "thought"        // 思考过程
EventAgentCommandOutput EventType = "command_output" // 命令输出（有长度限制）
EventAgentToolCall      EventType = "tool_call"      // 工具调用通知
EventAgentToolResult    EventType = "tool_result"    // 工具结果
EventAgentReflection    EventType = "reflection"     // Agent 反思
EventAgentReferences    EventType = "references"     // 知识引用
EventAgentFinalAnswer   EventType = "final_answer"   // 最终答案

// Human-in-the-loop events
EventAgentPromptRequired EventType = "agent_prompt_required"   // 需要用户输入
EventAgentPromptResolved EventType = "agent_prompt_resolved"   // 用户已回答
EventToolApprovalRequired EventType = "tool_approval_required"  // 需要审批
EventToolApprovalResolved EventType = "tool_approval_resolved"  // 审批已完成
EventMCPOAuthRequired  EventType = "mcp_oauth_required"        // MCP OAuth 授权
EventMCPOAuthResolved  EventType = "mcp_oauth_resolved"        // OAuth 完成
```

这些事件通过 WebSocket/SSE 实时推送到前端，驱动 UI 显示思考动画、工具调用卡片、审批按钮等。

---

## 三、单轮执行详细流程（runReActIteration）

[engine.go:860-1420](../../internal/agent/engine.go#L860-L1420) — 每一步都有 Langfuse span 埋点：

```
第 N 轮开始
    │
    ├─ ① 上下文压缩检测
    │     estimateCurrentTokens() → manageContextWindow()
    │     若超限 → compactor.compact() 生成摘要替换旧消息
    │
    ├─ ② 处理中途注入消息（用户点击 steer 注入的补充文本）
    │     drainSteerMessages()
    │
    ├─ ③ 检查子 Agent 回调
    │     collaboration.Poll() → 追加子任务结果到 messages
    │
    ├─ ④ LLM 调用（带 function calling）
    │     callLLMWithRetry()
    │     ├─ 成功返回 → resp
    │     └─ 溢出 → forceCompaction() + 重试一次
    │
    ├─ ⑤ 分析响应
    │     analyzeToolCalls()
    │     ├─ 纯文本回答 → iterOutcomeBreak（结束）
    │     ├─ 含 tool_call → iterOutcomeContinue（继续）
    │     └─ 需要审批 → iterOutcomeNext（暂停等待）
    │
    ├─ ⑥ 执行工具调用（并行 or 串行）
    │     runRoundTools()
    │     ├─ ApprovalGate.BeforeExecution() → 权限检查
    │     ├─ HITL Broker.Await() [if Ask verdict] → 等待审批
    │     ├─ OutputBudget.LimitOutput() → 截断输出
    │     └─ Panic recovery → catch panic as error result
    │
    └─ ⑦ 守卫检测
          consecutiveSameContent ≥ 2 → finishStalledTurn()（防重复死循环）
          consecutiveLength ≥ 2      → finishStalledTurn()（防截断死循环）
          consecutiveFailedToolCalls ≥ 3 → 停止循环
```

---

## 四、设计点评

### 优点

| 维度 | 评价 |
|------|------|
| **分层清晰** | Engine 只做编排，工具注册、权限、压缩各归其位，职责单一 |
| **容错性好** | Panic recover、overflow retry、stuck loop detection 三层防护 |
| **可扩展性** | Plugin 化 Pipeline + Deferred Tool 注册 + Collaboration 委托，新能力易添加 |
| **可观测性** | 每轮都有 Langfuse span，工具调用、审批、压缩都打点，便于排查 |
| **Token 管理精细** | Estimator + Compaction + Summary 三层管理，阈值可配置 |
| **权限模型灵活** | Risk × AccessLevel 二维矩阵 + Always approval override |

### 潜在改进点

| 维度 | 说明 |
|------|------|
| **Compaction 策略保守** | KeepRecentTokens 硬编码 20K，对超长对话可能过早丢弃早期信息；可考虑按语义重要性排序保留 |
| **Collaboration 复杂度** | 父子委托模式增加了调试难度，错误追踪需要跨多个 Group 实体 |
| **HITL 依赖 Redis** | Broker 强依赖 Redis pub/sub，集群部署时需要多实例协调 |
| **工具数量上限未显式限制** | 虽然 Progressive Disclosure 缓解了问题，但没有硬性上限保护 |

---

## 五、与主流框架对比

| 维度 | WeKnora | LangChain / LangGraph | AutoGen | Microsoft Semantic Kernel |
|------|---------|----------------------|---------|--------------------------|
| **Agent 循环** | 自研 ReAct，精细控制每一轮（`iterOutcome` 三态） | 封装 `AgentExecutor` / `StateGraph`，黑盒较多 | 多 Agent 对话驱动，异步事件总线 | 内置 `Kernel` 循环，中等黑盒 |
| **上下文管理** | TokenEstimator + Compaction（Cut Point）+ Summary 三层 | 依赖框架的 padding/truncation 策略（较少细节） | 无原生管理，需自行处理 | 简单截断，无自动压缩 |
| **工具治理** | Policy 引擎（Risk 4级 × Access 3级）+ HITL Broker + Output Budget | Tool 元数据声明，审批逻辑较弱 | 无统一审批层，靠 Developer 自己实现 | 装饰器注解声明权限，中等粒度 |
| **多 Agent 协作** | 父-子委托 + 持久化 mailbox + 崩溃恢复（乐观锁 revision） | LangGraph checkpoint，图遍历 | 多 Agent 消息队列，基于 asyncio | Planner-Delegator 模式，相对静态 |
| **异常恢复** | consecutive guard + overflow retry + stalled turn fallback | 重试装饰器，有限 | 靠外层 orchestration | 简单 retry |
| **实时事件** | EventBus 支持 20+ 种事件类型，全链路 SSE 推送 | SDK 层面支持，但粒度和丰富程度不如 WeKnora | 类似，靠 Event 对象 | 有限 |
| **渐进式披露** | skills.Manager 动态注入，按需加载工具定义 | langchain.tools 固定列表 | 手动 filter tools | 手动 filter tools |
| **实现语言** | Go（单二进制，部署简单） | Python（生态丰富但部署重） | Python | C# / .NET |
| **企业适配** | DataSource connector + MCP + Embed Channel + RBAC | 需大量定制开发 | 研究导向，生产就绪度低 | 中等，偏微软生态 |

**WeKnora 的核心优势**在于：**所有治理逻辑（权限、审批、预算、上下文保护）都是内生在设计里的**，不是靠 prompt engineering 或外部 middleware 拼出来的。这使得它在企业级场景下比通用框架更可靠。

---

*文档生成时间: 2026-11-23*
