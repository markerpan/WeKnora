# WeKnora Handler 与 Service 层架构文档

> 本文档梳理 `internal/handler` 层（HTTP 接口）与 `internal/application/service` 层（应用业务逻辑）的对应关系，作为代码阅读索引。

---

## 目录结构总览

```
internal/
├── handler/                    # HTTP 请求处理层（Gin framework）
│   ├── dto/                    # 请求/响应 DTO 定义
│   └── session/                # 会话相关子处理器
└── application/
    ├── service/                # 应用服务层
    │   ├── chat_pipeline/      # 聊天管线（召回、记忆等）
    │   └── memory/             # 长期记忆子系统
    └── repository/             # 数据访问层
```

---

## 一、Handler 层概览

### 1.1 设计模式

所有 Handler 均基于 **Gin** Web 框架，采用依赖注入方式构造：每个 Handler struct 持有若干 `interfaces.XxxService` 接口引用，通过 `NewXxxHandler(...)` 函数注入依赖，而非直接 new 具体实现。这保证了可测试性（单测可注入 mock）。

统一请求处理模式：
1. 从 context 提取 tenant / user 身份（由中间件预填）
2. 解析并校验请求参数（gocql binding + 手写校验）
3. 调用 service 执行业务逻辑
4. 将错误分类返回（AppError → 对应 HTTP status code）

### 1.2 主要 Handler 及其依赖接口

| Handler | 文件 | 核心依赖接口 | 路由前缀 |
|---------|------|------------|----------|
| AuthHandler | auth.go | UserService, TenantService, SystemSettingService, TenantInvitationService | `/auth/*` |
| KnowledgeBaseHandler | knowledgebase.go | KnowledgeBaseService, KnowledgeService, KBShareService, AgentShareService, TaskEnqueuer, VectorStoreService | `/knowledge-bases/*` |
| KnowledgeHandler | knowledge.go | KnowledgeService, KnowledgeBaseService, ChunkService, SystemSettingService, TaskEnqueuer | `/knowledge/*`, `/knowledge-bases/{id}/knowledge/*` |
| CustomAgentHandler | custom_agent.go | CustomAgentService, TenantSkillService, WebSearchProviderRepository | `/agents/*` |
| MCPServiceHandler | mcp_service.go | MCPEndpointService, MCPToolApprovalService, hitl.Broker | `/mcp/*` |
| TenantHandler | tenant.go | TenantService, SystemSettingService | `/tenants/*` |
| ModelHandler | model.go | ModelService, ModelCatalogService | `/models/*` |
| EmbedChannelHandler | embed_channel.go | EmbedChannelService | `/embed/*` |
| SkillHandler | skill_handler.go | TenantSkillService | `/skills/*` |
| MemoryHandler | memory.go | MemoryService (memory/) | `/memory/*` |
| WikiPageHandler | wiki_page.go | WikiPageService | `/wiki/*` |
| IMHandler | im.go | im.Service | `/im/*` |
| SystemHandler | system.go | SystemSettingService, UserService, TenantService | `/system/*` |

---

## 二、Handler → Service 映射详表

### 2.1 认证模块（Auth）

**Handler**: [auth.go](../../internal/handler/auth.go) — `AuthHandler`

| 方法 | HTTP 端点 | 调用 Service 方法 |
|------|-----------|------------------|
| Register | POST /api/v1/auth/register | UserService.Register() |
| Login | POST /api/v1/auth/login | UserService.Login() |
| GetOIDCAuthorizationURL | GET /api/v1/auth/oidc/url | UserService.GetOIDCAuthorizationURL() |
| OIDCStart | GET /api/v1/auth/oidc/start | UserService.GetOIDCAuthorizationURL() |
| OIDCRedirectCallback | GET /api/v1/auth/oidc/callback | UserService.LoginWithOIDC() |
| Logout | POST /api/v1/auth/logout | UserService.Logout() |
| RefreshToken | POST /api/v1/auth/refresh | UserService.RefreshToken() |
| GetCurrentUser | GET /api/v1/auth/me | UserService.GetCurrentUser(), BuildLoginMemberships() |
| UpdateMyPreferences | PUT /api/v1/auth/me/preferences | UserService.UpdateUserPreferences() |
| ChangePassword | POST /api/v1/auth/change-password | UserService.ChangePassword() |
| SwitchTenant | POST /api/v1/auth/switch-tenant | UserService.SwitchTenant() |
| AutoSetup | POST /api/v1/auth/auto-setup | UserService.Register(), GenerateTokens() |
| ValidateToken | GET /api/v1/auth/validate | UserService.ValidateToken() |

---

### 2.2 知识库模块（Knowledge Base）

**Handler**: [knowledgebase.go](../../internal/handler/knowledgebase.go) — `KnowledgeBaseHandler`

| 方法 | HTTP 端点 | 调用 Service 方法 |
|------|-----------|------------------|
| HybridSearch | POST/GET /api/v1/knowledge-bases/{id}/hybrid-search | KnowledgeBaseService.HybridSearch() |
| CreateKnowledgeBase | POST /api/v1/knowledge-bases | KnowledgeBaseService.CreateKnowledgeBase() |
| GetKnowledgeBase | GET /api/v1/knowledge-bases/{id} | KnowledgeBaseService.GetKnowledgeBaseByID() |
| ListKnowledgeBases | GET /api/v1/knowledge-bases | KnowledgeBaseService.ListKnowledgeBases() |
| UpdateKnowledgeBase | PUT /api/v1/knowledge-bases/{id} | KnowledgeBaseService.UpdateKnowledgeBase() |
| PatchKnowledgeBase | PATCH /api/v1/knowledge-bases/{id} | KnowledgeBaseService.UpdateKnowledgeBase() |
| DeleteKnowledgeBase | DELETE /api/v1/knowledge-bases/{id} | KnowledgeBaseService.DeleteKnowledgeBase() |
| TogglePinKnowledgeBase | PUT /api/v1/knowledge-bases/{id}/pin | KnowledgeBaseService.TogglePinKnowledgeBase() |
| CopyKnowledgeBase | POST /api/v1/knowledge-bases/copy | (asynq 异步任务入队) |
| DuplicateKnowledgeBase | POST /api/v1/knowledge-bases/{id}/duplicate | KnowledgeBaseService.DuplicateKnowledgeBase() |
| GetKBCloneProgress | GET /api/v1/knowledge-bases/copy/progress/{task_id} | KnowledgeService.GetKBCloneProgress() |
| ListMoveTargets | GET /api/v1/knowledge-bases/{id}/move-targets | (handler 内直接查询) |
| GenerateKnowledgeBaseProfile | POST /api/v1/knowledge-bases/{id}/profile/generate | KnowledgeBaseProfileService.GenerateKnowledgeBaseProfile() |
| GetImageAttrsSchema | GET /api/v1/image-attrs/schema | types.ImageAttrRegistry |
| GetImagePipelines | GET /api/v1/image-pipelines | service.ListImagePipelines() |
| ValidateImagePipelines | POST /api/v1/image-pipelines/validate | service.BrokenImagePipelineRules() |

---

### 2.3 知识条目模块（Knowledge）

**Handler**: [knowledge.go](../../internal/handler/knowledge.go) — `KnowledgeHandler`

| 方法 | HTTP 端点 | 调用 Service 方法 |
|------|-----------|------------------|
| CreateKnowledgeFromFile | POST /api/v1/knowledge-bases/{id}/knowledge/file | KnowledgeService.CreateKnowledgeFromFile() |
| CreateKnowledgeFromURL | POST /api/v1/knowledge-bases/{id}/knowledge/url | KnowledgeService.CreateKnowledgeFromURL() |
| CreateManualKnowledge | POST /api/v1/knowledge-bases/{id}/knowledge/manual | KnowledgeService.CreateKnowledgeFromManual() |
| GetKnowledge | GET /api/v1/knowledge/{id} | KnowledgeService.GetKnowledgeByID() |
| ListKnowledge | GET /api/v1/knowledge-bases/{id}/knowledge | KnowledgeService.ListPagedKnowledgeByKnowledgeBaseID() |
| ListImages | GET/POST /api/v1/knowledge-bases/{id}/images | ChunkService.ListImagesByKnowledgeBaseID() |
| GetGalleryConfig | GET /api/v1/knowledge-bases/{id}/gallery/config | GalleryConfig 合并逻辑 |
| ListKnowledgeFolders | GET /api/v1/knowledge-bases/{id}/knowledge/folders | KnowledgeService.ListKnowledgeFolderTree() |
| MoveKnowledgeToFolder | POST /api/v1/knowledge/folder | KnowledgeService.MoveKnowledgeToFolder() |
| RenameKnowledgeFolder | PUT /api/v1/knowledge-bases/{id}/knowledge/folders | KnowledgeService.RenameKnowledgeFolder() |
| DeleteKnowledge | DELETE /api/v1/knowledge/{id} | asynq 异步删除任务 |
| BatchDeleteKnowledge | POST /api/v1/knowledge/batch-delete | asynq 批量删除任务 |
| ClearKnowledgeBaseContents | DELETE /api/v1/knowledge-bases/{id}/knowledge | asynq 清空任务 |
| DownloadKnowledgeFile | GET /api/v1/knowledge/{id}/download | KnowledgeService.GetKnowledgeFile() |
| PreviewKnowledgeFile | GET /api/v1/knowledge/{id}/preview | KnowledgeService.GetKnowledgeFile() |
| GetKnowledgeBatch | GET /api/v1/knowledge/batch | KnowledgeService.GetKnowledgeBatch() |
| GetKnowledgeSpans | GET /api/v1/knowledge/{id}/spans | KnowledgeSpanRepository |
| UpdateKnowledge | PATCH /api/v1/knowledge/{id} | KnowledgeService.UpdateKnowledge() |
| ReparseKnowledge | POST /api/v1/knowledge/{id}/reparse | KnowledgeService.ReparseKnowledge() |
| CancelKnowledgeParse | POST /api/v1/knowledge/{id}/cancel-parse | KnowledgeService.CancelKnowledgeParse() |
| SearchKnowledge | POST /api/v1/knowledge/search | KnowledgeService.SearchKnowledge() |

---

### 2.4 自定义智能体模块（Custom Agent）

**Handler**: [custom_agent.go](../../internal/handler/custom_agent.go) — `CustomAgentHandler`

| 方法 | HTTP 端点 | 调用 Service 方法 |
|------|-----------|------------------|
| CreateAgent | POST /api/v1/agents | CustomAgentService.CreateAgent() |
| GetAgent | GET /api/v1/agents/{id} | CustomAgentService.GetAgent() |
| ListAgents | GET /api/v1/agents | CustomAgentService.ListAgents() |
| UpdateAgent | PUT /api/v1/agents/{id} | CustomAgentService.UpdateAgent() |
| PatchAgent | PATCH /api/v1/agents/{id} | CustomAgentService.PatchAgent() |
| DeleteAgent | DELETE /api/v1/agents/{id} | CustomAgentService.DeleteAgent() |
| CopyAgent | POST /api/v1/agents/{id}/copy | CustomAgentService.CopyAgent() |
| GetAgentTools | GET /api/v1/agents/tools | tools.Registry 列表 |
| GetSuggestedQuestions | POST /api/v1/agents/{id}/questions/suggest | (service 调用) |

---

### 2.5 会话模块（Session）

**Handler 目录**: [session/](../../internal/handler/session/)

| 方法 | HTTP 端点 | 调用 Service 方法 |
|------|-----------|------------------|
| Stream Q&A | POST /api/v1/sessions/stream | AgentStreamHandler 消费 event.EventBus 事件流 |
| SubmitMessage | POST /api/v1/sessions/{id}/messages | SessionService.SendChatMessage() |
| GetSession | GET /api/v1/sessions/{id} | SessionService.GetSession() |
| ListSessions | GET /api/v1/sessions | SessionService.ListSessions() |
| ForkSession | POST /api/v1/sessions/{id}/fork | SessionForkService.Fork() |
| RewindSession | POST /api/v1/sessions/{id}/rewind | SessionRewindService.Rewind() |

关键 Stream 事件处理（[agent_stream_handler.go](../../internal/handler/session/agent_stream_handler.go)）：

| 事件类型 | 处理方法 | 含义 |
|----------|---------|------|
| agent_prompt | handleAgentPromptEvent | Agent 开始处理用户消息 |
| progress | handleProgress | 进度更新（token 用量等） |
| think | handleThought | Agent 思考过程输出 |
| tool_call | handleToolCall | 工具调用事件 |
| tool_result | handleToolResult | 工具执行结果 |
| tool_approval_required | handleToolApprovalRequired | 需要人工审批的工具调用 |
| tool_approval_resolved | handleToolApprovalResolved | 审批结果 |
| references | handleReferences | 引用来源 |
| memory_recalled | handleMemoryRecalled | 长期记忆召回 |
| context_compacted | handleContextCompacted | 上下文压缩完成 |
| final_answer | handleFinalAnswer | Agent 最终回答 |
| reflection | handleReflection | Agent 反思总结 |
| complete | handleComplete | 流式结束 |

---

### 2.6 MCP 服务模块

**Handler**: [mcp_service.go](../../internal/handler/mcp_service.go) — `MCPServiceHandler`

| 方法 | HTTP 端点 | 说明 |
|------|-----------|------|
| CreateMCPService | POST /api/v1/mcp-services | 创建 MCP 服务端点配置 |
| ListMCPServices | GET /api/v1/mcp-services | 列出当前租户的 MCP 服务 |
| GetMCPService | GET /api/v1/mcp-services/{id} | 获取详情 |
| UpdateMCPService | PUT /api/v1/mcp-services/{id} | 更新配置 |
| DeleteMCPService | DELETE /api/v1/mcp-services/{id} | 删除 |
| TestMCPService | POST /api/v1/mcp-services/{id}/test | 连通性测试 |
| ResolveToolApproval | POST /api/v1/mcp-services/{id}/approvals/{approval_id}/resolve | HITL 审批决策 |
| GetMCPServiceTools | GET /api/v1/mcp-services/{id}/tools | 列出可用工具 |

---

### 2.7 模型模块（Model）

**Handler**: [model.go](../../internal/handler/model.go) — `ModelHandler`

| 方法 | HTTP 端点 | 说明 |
|------|-----------|------|
| CreateModel | POST /api/v1/models | 注册新模型 |
| CopyModel | POST /api/v1/models/{id}/copy | 复制模型配置 |
| GetModel | GET /api/v1/models/{id} | 获取模型详情 |
| ListModels | GET /api/v1/models | 模型列表 |
| DebugModel | POST /api/v1/models/{id}/debug | 在线调试 |
| UpdateModel | PUT /api/v1/models/{id} | 更新模型配置 |
| PatchModel | PATCH /api/v1/models/{id} | 部分更新 |
| DeleteModel | DELETE /api/v1/models/{id} | 删除模型 |

---

### 2.8 租户模块（Tenant）

**Handler**: [tenant.go](../../internal/handler/tenant.go) — `TenantHandler`

| 方法 | HTTP 端点 | 说明 |
|------|-----------|------|
| CreateTenant | POST /api/v1/tenants | 创建租户 |
| GetTenant | GET /api/v1/tenants/{id} | 获取租户信息 |
| UpdateTenant | PUT /api/v1/tenants/{id} | 更新租户 |
| DeleteTenant | DELETE /api/v1/tenants/{id} | 删除租户 |
| ListTenants | GET /api/v1/tenants | 租户列表 |
| ListAPIKeys | GET /api/v1/tenants/{id}/api-keys | API Key 管理 |
| CreateAPIKey | POST /api/v1/tenants/{id}/api-keys | 创建 API Key |
| GetTenantKV | GET /api/v1/tenants/{id}/kv | KV 存储读取 |
| UpdateTenantKV | PUT /api/v1/tenants/{id}/kv | KV 存储写入 |

---

### 2.9 嵌入渠道模块（Embed Channel）

**Handler**: [embed_channel.go](../../internal/handler/embed_channel.go) — `EmbedChannelHandler`

| 方法 | HTTP 端点 | 说明 |
|------|-----------|------|
| CreateEmbedChannel | POST /api/v1/embed/channels | 创建嵌入渠道 |
| ListEmbedChannels | GET /api/v1/embed/channels | 渠道列表 |
| UpdateEmbedChannel | PUT /api/v1/embed/channels/{id} | 更新渠道 |
| DeleteEmbedChannel | DELETE /api/v1/embed/channels/{id} | 删除渠道 |
| RotateEmbedToken | POST /api/v1/embed/channels/{id}/rotate-token | 轮换 Token |
| GetEmbedChunk | GET /api/v1/embed/chunks/{id} | 获取分块内容（公开访问） |

---

### 2.10 其他重要 Handler

| Handler | 文件 | 功能 |
|---------|------|------|
| ChunkHandler | chunk.go | 知识分块 CRUD、预览、重分块 |
| FAQHandler | faq.go | FAQ 问答对管理 |
| TagHandler | tag.go | 标签 CRUD |
| DatasourceHandler | datasource.go | 数据源连接管理 |
| EvaluationHandler | evaluation.go | RAG 评估任务 |
| MemoryHandler | memory.go | 长期记忆读写、话题管理 |
| WikiPageHandler | wiki_page.go | Wiki 页面 CRUD、版本、图谱 |
| SkillHandler | skill_handler.go | Skill 安装/管理 |
| StorageBackendHandler | storagebackend.go | 向量存储后端配置 |
| SandboxCheckHandler | sandbox_check.go | 沙箱环境预检 |
| OrganizationHandler | organization.go | 组织成员管理 |
| WechatQROnlyHandler | wechat_qrcode.go | 微信扫码登录 |

---

## 三、Service 层概览

### 3.1 设计模式

Service 层是纯 Go 对象，不感知 HTTP。每个 Service struct 通过构造函数接收所有依赖（repository、外部客户端、配置），遵循"显式依赖注入"原则。

### 3.2 核心 Service 列表

#### 知识处理核心链路

| Service | 文件 | 职责 |
|---------|------|------|
| knowledgeBaseService | knowledgebase.go | KB 生命周期、向量库绑定、权限校验 |
| knowledgeService | knowledge_process.go | 文档解析管道、分块、向量化、问答对生成 |
| knowledgePostProcessService | knowledge_post_process.go | 摘要生成、问题生成、图提取、Wiki 同步 |
| knowledgeAutoTagService | knowledge_auto_tag.go | AI 自动打标签 |
| chunkService | chunk.go | 分块 CRUD、图片资产列表 |
| vectorStoreService | vectorstore.go | 向量数据库绑定与管理 |
| imageMultimodalService | image_multimodal.go | 图片 OCR/VLM 处理调度 |
| HousekeepingService | knowledge_housekeeping.go | 后台清理（stale documents、orphan chunks） |

#### 对话与 Agent

| Service | 文件 | 职责 |
|---------|------|------|
| agentService | agent_service.go | Agent 引擎构建、工具注册、MCP 接入 |
| sessionService | session.go | 会话生命周期、消息存取 |
| sessionQAService | session_agent_qa.go, session_knowledge_qa.go | 两种模式的问答入口 |
| chatPipeline | chat_pipeline/ | 检索流水线（recall → fusion → rerank → generation） |

#### 权限与多租户

| Service | 文件 | 职责 |
|---------|------|------|
| tenantService | tenant.go | 租户生命周期 |
| tenantMemberService | tenant_member.go | 成员管理 |
| tenantAPIKeyService | tenant_api_key.go | API Key 签发与验证 |
| userService | user.go | 用户生命周期、凭证管理 |
| kbShareService | kbshare.go | 知识库跨租户分享 |
| agentShareService | agent_share.go | 智能体共享授权 |

#### 扩展能力

| Service | 文件 | 职责 |
|---------|------|------|
| mcpServiceService | mcp_service.go | MCP 服务端点管理、工具发现 |
| mcpToolApprovalService | mcp_tool_approval_service.go | 工具调用人工审批 |
| TenantSkillService | tenant_skill_service.go | Skill 安装、编排、运行时验证 |
| DataSourceService | datasource_service.go | 外部数据源（Notion/Confluence 等）同步 |
| embedChannelService | embed_channel.go | 嵌入式渠道管理 |
| modelService | model.go | 模型注册与凭证管理 |
| graphSearchService | graph_search.go | 知识图谱搜索 |
| memoryService (memory/) | memory/service.go | 长期记忆检索、话题管理 |

---

## 四、关键领域模式

### 4.1 知识文档处理管道

```
用户上传文件
    ↓
KnowledgeHandler.CreateKnowledgeFromFile()
    ↓
KnowledgeService.processDocument() [asynq worker]
    ├─ docparser.NewReader() → engines: builtin/simple/anydoc/mineru/paddleocr_vl/weknoracloud
    ├─ chunker.Split() → ParsedChunk[]
    ├─ embedding model → 向量入库
    ├─ KnowledgePostProcessService (并行)
    │   ├─ ProcessSummaryGeneration() → 摘要
    │   ├─ ProcessQuestionGeneration() → 候选问答
    │   ├─ ChunkExtractService → 知识图谱节点
    │   └─ WikiIngestService → Wiki 页面同步
    └─ knowledge_span_tracker → Span 树记录每个阶段状态
```

### 4.2 对话调用链

```
前端 SSE 订阅 /sessions/stream
    ↓
SessionService.SendChatMessage()
    ↓
agentService.CreateAgentEngine()
    ├─ 组装 ReAct 循环 ([engine.go](../../internal/agent/engine.go))
    ├─ 注册工具（文件系统、沙箱 Shell、Wiki、RAG Search...）
    ├─ skills.Manager → Progressive Disclosure
    └─ MCP tools → 动态注入外部工具
    ↓
eventBus → AgentStreamHandler（实时推送 SSE 事件）
```

### 4.3 权限模型矩阵

| 角色 | 知识库操作 | 文档操作 | 设置修改 |
|------|-----------|---------|---------|
| Owner/Admin | 全部（含删除） | 全部 | 全部 |
| Editor | 读取+写入 | 增删改 | 仅内容配置 |
| Viewer | 只读 | 只读 | 无 |

知识库级 RBAC 由 [middleware/](../../internal/middleware/) 的 `KBAccessRequest()` 统一管理，Handler 只做二次确认。

### 4.4 异步任务模式

耗时操作统一走 Asynq 队列（非同步返回 task_id，前端轮询进度）：

| 任务类型 | 触发场景 | Worker |
|---------|---------|--------|
| KBClone | 知识库复制 | knowledge_base_service.ProcessKBClone |
| KnowledgeListDelete | 批量删除文档 | knowledge_service.ProcessKnowledgeListDelete |
| KnowledgeListReparse | 批量重新解析 | knowledge_service.ProcessKnowledgeListReparse |
| DocumentProcess | 单文档上传/URL导入 | knowledge_service.ProcessDocument |
| SummaryGeneration | 文档摘要 | knowledge_service.ProcessSummaryGeneration |
| QuestionGeneration | 问答对生成 | knowledge_service.ProcessQuestionGeneration |
| ManualUpdate | 手工修改内容 | knowledge_service.ProcessManualUpdate |

---

## 五、跨层接口契约

### 5.1 关键 Interface 定义位置

| Interface | 定义文件 | 被哪些 Handler 使用 |
|-----------|---------|-------------------|
| `UserService` | interfaces/user.go | AuthHandler, SystemHandler, KnowledgeHandler |
| `TenantService` | interfaces/tenant.go | AuthHandler, TenantHandler, SystemHandler |
| `KnowledgeBaseService` | interfaces/knowledgebase.go | KnowledgeBaseHandler, KnowledgeHandler |
| `KnowledgeService` | interfaces/knowledge.go | KnowledgeHandler, KnowledgeBaseHandler |
| `CustomAgentService` | interfaces/custom_agent.go | CustomAgentHandler |
| `ChunkService` | interfaces/chunk.go | KnowledgeHandler |
| `VectorStoreService` | interfaces/vectorstore.go | KnowledgeBaseHandler |
| `SystemSettingService` | interfaces/system_setting.go | AuthHandler, SystemHandler |
| `TaskEnqueuer` | interfaces/task_enqueuer.go | KnowledgeBaseHandler, KnowledgeHandler |

### 5.2 数据流转类型

| 类型 | 定义位置 | 用途 |
|------|---------|------|
| `types.KnowledgeBase` | types/knowledgebase.go | 知识库实体 |
| `types.Knowledge` | types/knowledge.go | 知识文档实体 |
| `types.SearchParams` | types/search.go | 混合搜索参数 |
| `types.RetrievalResult` | types/search.go | 搜索结果 |
| `types.ReadRequest/ReadResult` | types/docparser.go | 文档解析输入输出 |
| `types.AgentConfig` | types/agent.go | Agent 配置 |
| `types.Message` | types/message.go | 消息实体 |
| `types.Chunk` | types/chunk.go | 分块实体 |

---

## 六、注意事项

1. **Handler 不做业务计算** — 参数校验、日志、错误转换是唯一的业务逻辑；真正的算法在 Service 层。
2. **租户隔离** — 所有涉及数据的接口都通过 `TenantIDFromContext(ctx)` 读取租户 ID，不允许直接使用 header 值。
3. **RBAC 前置** — 写操作需同时满足：(a) 中间件 RBAC 检查 (b) 资源所有权校验 `EvaluateOwnershipOrRole()`。
4. **asynq 任务 payload** — 所有异步任务 payload 都调用 `langfuse.InjectTracing(ctx, &payload)` 注入 tracing 字段。
5. **Shared KB 语义** — 跨租户共享的知识库返回时屏蔽 `vector_store_id` 防止租户间元数据泄露（见 [knowledgebase.go:109-114](../../internal/handler/knowledgebase.go#L109-L114)）。
