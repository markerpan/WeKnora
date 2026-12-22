# WeKnora 逻辑整理 — 代码对照版

本文档将 `weknora逻辑整理.md` 中的逻辑描述与具体代码实现位置对应，方便对照阅读。

---

## 0. 架构分层概览

| 层次 | 目录/文件 | 职责 |
|------|----------|------|
| HTTP Handler | [internal/handler/](internal/handler/) | 接收 DTO，鉴权，调 Service |
| Application Service | [internal/application/service/](internal/application/service/) | 业务编排核心 |
| Repository | [internal/application/repository/](internal/application/repository/) | 数据持久化 |
| Agent 引擎 | [internal/agent/](internal/agent/) | ReAct 循环、工具执行、上下文管理 |
| Chat Pipeline | [internal/application/service/chat_pipeline/](internal/application/service/chat_pipeline/) | 快速模式 RAG 插件链 |
| DI 容器 | [internal/container/container.go](internal/container/container.go) | Uber dig 依赖注入 |
| 接口契约 | [internal/types/interfaces/](internal/types/interfaces/) | 服务间抽象 |

---

## 1. Agent 提问流程

### 1.1 入口路由

| 逻辑 | 代码位置 |
|------|---------|
| 路由注册 | [internal/router/routes_chat.go](internal/router/routes_chat.go) |
| Session Handler | [internal/handler/session/qa.go](internal/handler/session/qa.go) |
| 快速/推理模式分叉 | [internal/application/service/session_knowledge_qa.go](internal/application/service/session_knowledge_qa.go) |
| Agent QA 入口 | [internal/application/service/session_agent_qa.go](internal/application/service/session_agent_qa.go) |

### 1.2 快速模式（quick-answer）

**流程：`LOAD_HISTORY → MEMORY_RECALL → QUERY_UNDERSTAND → CHUNK_SEARCH_PARALLEL → RERANK → MERGE → FILTER_TOP_K → DATA_ANALYSIS → INTO_CHAT_MESSAGE → CHAT_COMPLETION_STREAM`**

| 步骤 | 代码文件 | 关键函数 |
|------|---------|---------|
| 事件类型定义 | [internal/types/chat_manage.go:364-377](internal/types/chat_manage.go#L364-L377) | `EventType` 常量 |
| 管道链定义 | [internal/types/chat_manage.go:413-440](internal/types/chat_manage.go#L413-L440) | `Pipeline["rag_stream"]` |
| 加载历史 | [internal/application/service/chat_pipeline/load_history.go](internal/application/service/chat_pipeline/load_history.go) | `PluginLoadHistory.OnEvent` |
| 记忆召回 | [internal/application/service/chat_pipeline/memory_recall.go](internal/application/service/chat_pipeline/memory_recall.go) | `PluginMemoryRecall.OnEvent` |
| 查询理解 | [internal/application/service/chat_pipeline/query_understand.go](internal/application/service/chat_pipeline/query_understand.go) | `PluginQueryUnderstand.OnEvent`（JSON 结构化输出解析） |
| 并行检索 | [internal/application/service/chat_pipeline/search_parallel.go](internal/application/service/chat_pipeline/search_parallel.go) | `PluginSearchParallel.OnEvent`（向量+关键词+图谱实体并行） |
| 重排序 | [internal/application/service/chat_pipeline/rerank.go](internal/application/service/chat_pipeline/rerank.go) | `PluginRerank.OnEvent`（含 Wiki 加权、记忆亲和） |
| 合并去重 | [internal/application/service/chat_pipeline/merge.go](internal/application/service/chat_pipeline/merge.go) | `PluginMerge.OnEvent` |
| 过滤 Top-K | [internal/application/service/chat_pipeline/filter_top_k.go](internal/application/service/chat_pipeline/filter_top_k.go) | `PluginFilterTopK.OnEvent` |
| 组装消息 | [internal/application/service/chat_pipeline/into_chat_message.go](internal/application/service/chat_pipeline/into_chat_message.go) | `PluginIntoChatMessage.OnEvent` |
| 流式生成 | [internal/application/service/chat_pipeline/chat_completion_stream.go](internal/application/service/chat_pipeline/chat_completion_stream.go) | 单次流式 LLM 调用 |
| 数据分析 | [internal/application/service/chat_pipeline/data_analysis.go](internal/application/service/chat_pipeline/data_analysis.go) | DuckDB SQL 子步骤 |

### 1.3 推理模式（smart-reasoning）

**核心：ReAct 循环 `Observe → Think → Act → Observe`**

| 步骤 | 代码文件 | 关键函数 |
|------|---------|---------|
| 引擎入口 | [internal/agent/engine.go:365](internal/agent/engine.go#L365) | `AgentEngine.Execute()` |
| ReAct 主循环 | [internal/agent/engine.go:649](internal/agent/engine.go#L649) | `executeLoop()` |
| 单轮迭代 | [internal/agent/engine.go:802](internal/agent/engine.go#L802) | `runReActIteration()` |
| **Observe** | [internal/agent/observe.go](internal/agent/observe.go) | 上下文窗口管理 + 响应分析 |
| 上下文压缩 | [internal/agent/observe.go:39](internal/agent/observe.go#L39) | `manageContextWindow()` |
| 响应分析 | [internal/agent/observe.go:376](internal/agent/observe.go#L376) | `analyzeResponse()` |
| 工具结果追加 | [internal/agent/observe.go:1058](internal/agent/observe.go#L1058) | `appendToolResults()` |
| 消息构建 | [internal/agent/observe.go:1181](internal/agent/observe.go#L1181) | `buildMessagesWithLLMContext()` |
| **Think** | [internal/agent/think.go](internal/agent/think.go) | LLM 调用 + 思考流式处理 |
| **Act** | [internal/agent/act.go](internal/agent/act.go) | 工具执行 |
| 顺序执行工具 | [internal/agent/act.go:230](internal/agent/act.go#L230) | `executeToolCalls()` |
| 并行执行工具 | [internal/agent/act.go:299](internal/agent/act.go#L299) | `executeToolCallsParallel()` |
| 工具结果写入 | [internal/agent/act.go:361](internal/agent/act.go#L361) | `appendToolOutcomes()` |
| 最终答案生成 | [internal/agent/finalize.go](internal/agent/finalize.go) | `streamFinalAnswerToEventBus()`, `handleMaxIterations()` |
| 挂起/恢复 | [internal/agent/suspend.go](internal/agent/suspend.go), [internal/agent/resume.go](internal/agent/resume.go) | HITL 人机协同 |

### 1.4 系统提示词组装（9 段）

**唯一入口：** [internal/agent/prompts.go:562](internal/agent/prompts.go#L562) `BuildSystemPromptSections()`

| 顺序 | 段名 | 内容 | 代码位置 |
|------|------|------|---------|
| 1 | `base` | 基础提示词模板（pure/rag） | [internal/agent/prompts.go:593](internal/agent/prompts.go#L593) |
| 2 | `steering` | 追加指令处理规则 | [internal/agent/prompts.go:633](internal/agent/prompts.go#L633) `steerGuidance` |
| 3 | `runtime_contract` | 数据边界、完成条件 | [internal/agent/prompts.go:595](internal/agent/prompts.go#L595) `runtimePromptContract` |
| 4 | `sources` | 来源规则（按工具集动态选） | [internal/agent/prompts.go:618](internal/agent/prompts.go#L618) `formatGroundingGuidance()` |
| 5 | `tools` | 工具执行约定 | [internal/agent/prompts.go:619](internal/agent/prompts.go#L619) `formatToolGuidanceForMode()` |
| 6 | `output` | 输出格式、配图条件 | [internal/agent/prompts.go:620](internal/agent/prompts.go#L620) `types.SourcedAnswerOutputPrompt` |
| 7 | `skills` | 技能元数据（Level 1） | [internal/agent/prompts.go:623-626](internal/agent/prompts.go#L623-L626) `formatSkillsMetadata()` |
| 8 | `memory` | 长期记忆信封 | [internal/agent/prompts.go:627](internal/agent/prompts.go#L627) `options.MemoryPrompt` |
| 9 | `protocol` | 引用句柄协议 | [internal/agent/prompts.go:628](internal/agent/prompts.go#L628) `options.ProtocolPrompt` |

### 1.5 工具注册

| 工具 | 代码文件 |
|------|---------|
| 知识检索 | [internal/agent/tools/definitions.go](internal/agent/tools/definitions.go) |
| 文档读取 | [internal/agent/tools/read_document.go](internal/agent/tools/read_document.go) |
| 文档列表 | [internal/agent/tools/list_documents.go](internal/agent/tools/list_documents.go) |
| Wiki 搜索 | [internal/agent/tools/definitions.go](internal/agent/tools/definitions.go) |
| Wiki 阅读 | [internal/agent/tools/definitions.go](internal/agent/tools/definitions.go) |
| 图谱查询 | [internal/agent/tools/query_knowledge_graph.go](internal/agent/tools/query_knowledge_graph.go) |
| 联网搜索 | [internal/agent/tools/web_search.go](internal/agent/tools/web_search.go) |
| 记忆检索 | [internal/agent/tools/definitions.go](internal/agent/tools/definitions.go) |
| 沙箱文件读 | [internal/agent/tools/read_file.go](internal/agent/tools/read_file.go) |
| 沙箱 Shell | [internal/agent/tools/definitions.go](internal/agent/tools/definitions.go) |
| MCP 发现 | [internal/agent/tools/mcp_catalog.go](internal/agent/tools/mcp_catalog.go) |
| MCP 调用 | [internal/agent/tools/mcp_catalog.go](internal/agent/tools/mcp_catalog.go) |
| MCP 审批 | [internal/agent/tools/mcp_tool.go](internal/agent/tools/mcp_tool.go) |
| 工具参数校验 | [internal/agent/tools/json_repair.go](internal/agent/tools/json_repair.go) |

---

## 2. 文档上传与知识库处理流程

### 2.1 入口与校验

| 逻辑 | 代码位置 |
|------|---------|
| 路由 | [internal/router/routes_knowledge.go](internal/router/routes_knowledge.go) |
| Handler | [internal/handler/knowledge.go](internal/handler/knowledge.go) |
| 服务层 | [internal/application/service/knowledge.go](internal/application/service/knowledge.go) |
| 扩展名闸门 | [internal/application/service/knowledge_create.go](internal/application/service/knowledge_create.go) |
| SSRF 校验 | [internal/application/service/parser_url_security.go](internal/application/service/parser_url_security.go) |
| MD5 去重 | [internal/application/service/knowledge_process.go](internal/application/service/knowledge_process.go) |

### 2.2 异步任务队列

| 任务类型 | 常量定义 | 队列 | Worker 处理 |
|---------|---------|------|------------|
| 文档处理 | `TypeDocumentProcess` | `QueueDefault` | [internal/application/service/knowledge_process.go:3639](internal/application/service/knowledge_process.go#L3639) `ProcessDocument()` |
| 摘要生成 | `TypeSummaryGeneration` | `QueueSummary` | [internal/application/service/knowledge_process.go:1368](internal/application/service/knowledge_process.go#L1368) `ProcessSummaryGeneration()` |
| 问题生成 | `TypeQuestionGeneration` | `QueueQuestion` | [internal/application/service/knowledge_process.go:1761](internal/application/service/knowledge_process.go#L1761) `ProcessQuestionGeneration()` |
| 图谱抽取 | `TypeChunkExtract` | `QueueGraph` | [internal/application/service/extract.go](internal/application/service/extract.go) |
| Wiki 同步 | `TypeWikiIngest` | `QueueWiki` | [internal/application/service/wiki_ingest_batch.go:260](internal/application/service/wiki_ingest_batch.go#L260) `ProcessWikiIngest()` |
| 自动标签 | `TypeKnowledgeAutoTag` | `QueueSummary` | [internal/application/service/knowledge_post_process.go](internal/application/service/knowledge_post_process.go) `enqueueAutoTagTask()` |
| KB 画像 | `TypeKnowledgeBaseProfile` | `QueueSummary` | [internal/application/service/knowledge_post_process.go](internal/application/service/knowledge_post_process.go) |
| 表摘要 | `TypeDataTableSummary` | `QueueSummary` | [internal/application/service/extract.go](internal/application/service/extract.go) |
| 后处理编排 | `TypeKnowledgePostProcess` | `QueuePostProcess` | [internal/application/service/knowledge_post_process.go:83](internal/application/service/knowledge_post_process.go#L83) `Handle()` |

**队列定义：** [internal/types/task.go](internal/types/task.go)

### 2.3 文档处理流水线

```
ProcessDocument (入口)
  ├── 解析 docreader gRPC
  ├── 图片落存储
  ├── processChunks (分块)           ← [knowledge_process.go:355](internal/application/service/knowledge_process.go#L355)
  │     ├── 父子分块配置            ← buildParentChildConfigs()
  │     ├── BatchIndex 向量化       ← retrieveEngine.BatchIndex()
  │     └── enable_status=enabled  ← 此时即可被检索
  └── 入队后处理任务 TypeKnowledgePostProcess
        └── Handle()               ← [knowledge_post_process.go:83](internal/application/service/knowledge_post_process.go#L83)
              ├── 计算子任务数
              ├── 进入 finalizing 状态
              ├── 分发摘要/问题/图谱/Wiki/标签任务
              └── pending_subtasks_count=0 → completed
```

### 2.4 分块与索引

| 逻辑 | 代码位置 |
|------|---------|
| 分块配置 | [internal/application/service/knowledge_process.go:323](internal/application/service/knowledge_process.go#L323) `buildSplitterConfigFromChunking()` |
| 父子分块 | [internal/application/service/knowledge_process.go:340](internal/application/service/knowledge_process.go#L340) `buildParentChildConfigs()` |
| 分块执行 | [internal/application/service/knowledge_process.go:355](internal/application/service/knowledge_process.go#L355) `processChunks()` |
| 向量化索引 | [internal/application/service/knowledge_process.go:739](internal/application/service/knowledge_process.go#L739) `retrieveEngine.BatchIndex()` |
| 索引失败清理 | [internal/application/service/knowledge_process.go:348](internal/application/service/knowledge_process.go#L348) `deleteUnindexedChunks()` |

### 2.5 后处理子任务

| 子任务 | 代码位置 | 触发条件 |
|--------|---------|---------|
| 摘要生成 | [knowledge_process.go:1368](internal/application/service/knowledge_process.go#L1368) | `eff.SummaryEnabled && len(textChunks) > 0` |
| 问题生成 | [knowledge_process.go:1761](internal/application/service/knowledge_process.go#L1761) | `kb.NeedsEmbeddingModel() && QuestionGenerationConfig.Enabled` |
| Wiki 同步 | [wiki_ingest_batch.go:260](internal/application/service/wiki_ingest_batch.go#L260) | `kb.IndexingStrategy.WikiEnabled` |
| 图谱抽取 | [extract.go](internal/application/service/extract.go) | `eff.GraphEnabled` |
| 自动标签 | [knowledge_post_process.go:536](internal/application/service/knowledge_post_process.go#L536) | `kb.AutoTagConfig.Enabled` |
| 表摘要 | [extract.go](internal/application/service/extract.go) | CSV/Excel 文件类型 |
| KB 画像 | [knowledge_post_process.go](internal/application/service/knowledge_post_process.go) | 所有文本块处理完后 |

---

## 3. 长期记忆系统

| 逻辑 | 代码位置 |
|------|---------|
| 记忆服务 | [internal/application/service/memory/](internal/application/service/memory/) |
| 记忆写入 | [internal/application/service/memory/lifecycle.go](internal/application/service/memory/lifecycle.go) |
| 记忆抽取 | [internal/application/service/memory/extraction.go](internal/application/service/memory/extraction.go) |
| 记忆向量存储 | [internal/application/service/memory/vector.go](internal/application/service/memory/vector.go) |
| Agent 引擎记忆字段 | [internal/agent/engine.go:55](internal/agent/engine.go#L55) `memoryPrompt` |
| 记忆注入系统提示 | [internal/agent/engine.go:246](internal/agent/engine.go#L246) `SetMemoryPrompt()` |
| 快速模式记忆召回 | [chat_pipeline/memory_recall.go](internal/application/service/chat_pipeline/memory_recall.go) |
| 快速模式记忆亲和 | [chat_pipeline/memory_affinity.go](internal/application/service/chat_pipeline/memory_affinity.go) |

---

## 4. 引用协议（cN/dN/bN/wN）

| 逻辑 | 代码位置 |
|------|---------|
| UUID 编码 | [internal/agent/tools/protocol_artifact_test.go](internal/agent/tools/protocol_artifact_test.go) |
| 引用解码 | [internal/agent/tools/sanitize_messages.go](internal/agent/tools/sanitize_messages.go) |
| 协议提示词 | [internal/agent/prompts.go:628](internal/agent/prompts.go#L628) `ProtocolPrompt` |
| 工具结果别名化 | [internal/agent/observe.go:1058](internal/agent/observe.go#L1058) `appendToolResults()` |

---

## 5. 会话历史管理

| 逻辑 | 代码位置 |
|------|---------|
| 历史加载（快速模式） | [chat_pipeline/load_history.go](internal/application/service/chat_pipeline/load_history.go) |
| 历史加载（Agent 模式） | [internal/application/service/agent_history.go](internal/application/service/agent_history.go) |
| 历史压缩点 | [internal/agent/compaction/](internal/agent/compaction/) |
| 历史脱敏（KB 结果） | [internal/agent/observe.go](internal/agent/observe.go) |

---

## 6. 人机协同（HITL）

| 逻辑 | 代码位置 |
|------|---------|
| 挂起机制 | [internal/agent/suspend.go](internal/agent/suspend.go) |
| 恢复机制 | [internal/agent/resume.go](internal/agent/resume.go) |
| Hitl 审批 | [internal/agent/hitl/](internal/agent/hitl/) |
| MCP 工具审批 | [internal/application/service/mcp_tool_approval_service.go](internal/application/service/mcp_tool_approval_service.go) |

---

## 7. 沙箱系统

| 逻辑 | 代码位置 |
|------|---------|
| 沙箱管理器 | [internal/sandbox/manager.go](internal/sandbox/manager.go) |
| Docker 后端 | [internal/sandbox/docker_engine.go](internal/sandbox/docker_engine.go) |
| E2B 后端 | [internal/sandbox/e2b_remote_client.go](internal/sandbox/e2b_remote_client.go) |
| Cube 后端 | [internal/sandbox/cube_remote_client.go](internal/sandbox/cube_remote_client.go) |
| 本地沙箱（Lite） | [internal/localsandbox/](internal/localsandbox/) |
| 会话绑定 | [internal/sandbox/session_binding.go](internal/sandbox/session_binding.go) |
| 终端 PTY | [internal/sandbox/terminal.go](internal/sandbox/terminal.go) |
| 快照管理 | [internal/sandbox/docker_snapshot.go](internal/sandbox/docker_snapshot.go) |

---

## 8. MCP 双向支持

| 角色 | 代码位置 |
|------|---------|
| MCP Server（对外暴露） | [internal/mcpserver/](internal/mcpserver/) |
| MCP Client（接入外部） | [internal/mcp/](internal/mcp/) |
| 工具目录同步 | [internal/agent/tools/mcp_catalog.go](internal/agent/tools/mcp_catalog.go) |
| OAuth 授权 | [internal/agent/tools/mcp_oauth.go](internal/agent/tools/mcp_oauth.go) |
| 端点管理 | [internal/application/service/mcp_endpoint.go](internal/application/service/mcp_endpoint.go) |

---

## 9. IM 消息接入

| 平台 | 代码位置 |
|------|---------|
| 统一入口 | [internal/im/service.go](internal/im/service.go) |
| 企业微信 | [internal/im/wecom/](internal/im/wecom/) |
| 飞书/Lark | [internal/im/feishu/](internal/im/feishu/) |
| 钉钉 | [internal/im/dingtalk/](internal/im/dingtalk/) |
| Slack | [internal/im/slack/](internal/im/slack/) |
| Telegram | [internal/im/telegram/](internal/im/telegram/) |
| 微信 | [internal/im/wechat/](internal/im/wechat/) |
| QQ | [internal/im/qqbot/](internal/im/qqbot/) |
| Mattermost | [internal/im/mattermost/](internal/im/mattermost/) |
| 云之家 | [internal/im/yunzhijia/](internal/im/yunzhijia/) |

---

## 10. 关键数据模型

| 实体 | 文件位置 |
|------|---------|
| Knowledge | [internal/types/knowledge.go](internal/types/knowledge.go) |
| Chunk | [internal/types/chunk.go](internal/types/chunk.go) |
| KnowledgeBase | [internal/types/knowledgebase.go](internal/types/knowledgebase.go) |
| Session | [internal/types/session.go](internal/types/session.go) |
| Message | [internal/types/message.go](internal/types/message.go) |
| Task 类型 | [internal/types/task.go](internal/types/task.go) |
| ChatManage（管道状态） | [internal/types/chat_manage.go](internal/types/chat_manage.go) |

---

## 11. 测试文件（最佳设计文档）

项目中测试覆盖率极高，测试文件本身就是最好的设计文档：

| 学习重点 | 测试文件 |
|---------|---------|
| Agent 引擎核心 | [internal/agent/engine_test.go](internal/agent/engine_test.go) |
| 系统提示词组装 | [internal/agent/prompt_composition_test.go](internal/agent/prompt_composition_test.go) |
| 上下文压缩 | [internal/agent/compaction/](internal/agent/compaction/) |
| RAG 管道 | [internal/application/service/chat_pipeline/chat_pipeline_test.go](internal/application/service/chat_pipeline/chat_pipeline_test.go) |
| 检索预算控制 | [internal/application/service/knowledgebase_search_budget_test.go](internal/application/service/knowledgebase_search_budget_test.go) |
| 知识库处理状态机 | [internal/application/service/knowledge_process_status_test.go](internal/application/service/knowledge_process_status_test.go) |
| 后处理编排 | [internal/application/service/knowledge_post_process_summary_test.go](internal/application/service/knowledge_post_process_summary_test.go) |
| Wiki 同步 | [internal/application/service/wiki_ingest_test.go](internal/application/service/wiki_ingest_test.go) |
| 沙箱会话绑定 | [internal/sandbox/session_binding_test.go](internal/sandbox/session_binding_test.go) |

---

## 12. 学习建议路径

1. **先跑起来**：`docker compose -f docker-compose.dev.yml up -d`，访问 `/swagger/index.html`
2. **追踪一个请求**：从 [internal/handler/session/qa.go](internal/handler/session/qa.go) 开始，跟踪到 Service → Repository
3. **理解 Agent 循环**：读 [internal/agent/engine.go:365](internal/agent/engine.go#L365) `Execute()` → [internal/agent/engine.go:649](internal/agent/engine.go#L649) `executeLoop()` → [internal/agent/engine.go:802](internal/agent/engine.go#L802) `runReActIteration()`
4. **理解 RAG 管道**：读 [internal/types/chat_manage.go:413](internal/types/chat_manage.go#L413) `Pipeline` 定义，再看各 Plugin 实现
5. **理解文档处理**：读 [internal/application/service/knowledge_process.go:3639](internal/application/service/knowledge_process.go#L3639) `ProcessDocument()` → [internal/application/service/knowledge_post_process.go:83](internal/application/service/knowledge_post_process.go#L83) `Handle()`

---

*文档生成时间：2026-10-21*
*对应版本：v0.8.3*
