# WeKnora 逻辑整理（含代码对照）
---
docs/ 目录本身已基本迁空：产品说明在 website-docs/（docs/README.md 写明了这一点）。下面先按**文档命名**做全量功能地图，再只依据这些文档推断两条业务流，不读业务代码。

## 0. 文档从哪里来

| 位置 | 文档命名在说什么 |
| --- | --- |
| `docs/README.md` | 产品文档已迁到 `website-docs` |
| `docs/LITE.md` | Lite 与标准版差异（单空间、Simple 解析、零依赖） |
| `docs/design/agent-*.md` | 进行中的 Agent 能力：权限模型、HITL 挂起恢复、多 Agent 协作、定时自动化 |
| `docs/poc/docker-sandbox/` | 沙箱可行性实验，不是产品指南 |
| `website-docs/03-features/*.md` | **当前全量功能清单的主来源** |
| `website-docs/02-architecture/{03-document-pipeline,04-rag-pipeline}.md` | 入库与问答两条主链路

`03-features` 的文件名已经把产品切成 25 个能力域：租户权限、知识库、解析、分块、检索引擎、模型、Agent、MCP、图谱、数据源、联网搜索、IM、嵌入渠道、Wiki、评测、可观测、FAQ、会话体验、存储、平台管理、文件访问、技能沙箱、长期记忆、飞书云盘、Seafile。

---

## 1. 全量功能汇总（按业务域）

### 1.1 知识与 RAG

- **接入**：文件上传（PDF/Office/Markdown/HTML/EPUB/XMind/图片/音频等）、URL 抓取、手写 Markdown、整目录上传；数据源定时同步（飞书/Lark、Notion、Confluence、语雀、钉钉、IMA、GitLab、RSS）；飞书云盘、Seafile。
- **理解**：版式分析、OCR、表格抽取、VLM 图片描述、ASR 转写；解析引擎可配（builtin / simple / anydoc / MinerU / OpenDataLoader / PaddleOCR-VL 等）。
- **索引**：可配置分块（含父子分块）、向量 + BM25、FAQ 索引、预生成问题、摘要、自动标签、知识库画像。
- **关联知识**：Wiki 页面生成与维护；Neo4j 知识图谱（GraphRAG）；跨文档实体/关系检索。
- **检索问答**：向量 + 关键词混合、RRF、Rerank、查询改写/扩展、意图识别、引用溯源、原文定位。

**代码定位**：

| 功能 | 代码位置 |
|------|---------|
| 文档解析入口 | [internal/handler/knowledge.go](internal/handler/knowledge.go) |
| 路由注册 | [internal/router/routes_knowledge.go](internal/router/routes_knowledge.go) |
| 扩展名闸门 | [internal/application/service/knowledge_create.go](internal/application/service/knowledge_create.go) |
| SSRF 校验 | [internal/application/service/parser_url_security.go](internal/application/service/parser_url_security.go) |
| 解析引擎配置 | [internal/infrastructure/docparser/](internal/infrastructure/docparser/) |
| 分块器 | [internal/infrastructure/chunker/](internal/infrastructure/chunker/) |
| 向量检索引擎 | [internal/application/service/retriever/](internal/application/service/retriever/) |
| 重排序 | [internal/reranking/](internal/reranking/) |
| 查询改写 | [internal/application/service/chat_pipeline/query_expansion.go](internal/application/service/chat_pipeline/query_expansion.go) |
| 原文定位 | [internal/sourceloc/](internal/sourceloc/) |
| 图谱查询工具 | [internal/agent/tools/query_knowledge_graph.go](internal/agent/tools/query_knowledge_graph.go) |

### 1.2 Agent 与工具

- **两种运行模式**：`quick-answer`（快速问答）与 `smart-reasoning`（智能推理 / ReAct）。
- **内置智能体**：快速问答、智能推理、数据分析师、维基问答；后台还有维基修订、技能安装器。
- **内置工具**：`search_knowledge`、`read_document`、`list_documents`、Wiki 系列、图谱查询、数据分析（DuckDB）、联网搜索/抓取、记忆检索、沙箱 `read_file` / `shell_exec` 等。
- **MCP 双向**：作为客户端接入外部系统（SSE / Streamable HTTP，API Key / Bearer / OAuth）；作为 Server 把检索/问答/Wiki/写入暴露给 Cursor 等。
- **Skill + 沙箱**：技能包（`SKILL.md` + 脚本）安装到 Docker / Cube / E2B；Lite macOS 可用本机 Seatbelt 沙箱。产物写入 `/workspace/output`，每轮打 git 检查点。
- **人机协同**：MCP 工具审批、会话内 OAuth；设计文档还规划了 HITL 长挂起、多 Agent 六工具协作、定时自动化。

**代码定位**：

| 功能 | 代码位置 |
|------|---------|
| 引擎入口 | [internal/agent/engine.go:365](internal/agent/engine.go#L365) `Execute()` |
| ReAct 主循环 | [internal/agent/engine.go:649](internal/agent/engine.go#L649) `executeLoop()` |
| Observe | [internal/agent/observe.go](internal/agent/observe.go) |
| Think | [internal/agent/think.go](internal/agent/think.go) |
| Act | [internal/agent/act.go](internal/agent/act.go) |
| 系统提示词组装 | [internal/agent/prompts.go:562](internal/agent/prompts.go#L562) `BuildSystemPromptSections()` |
| 知识检索工具 | [internal/agent/tools/definitions.go](internal/agent/tools/definitions.go) |
| 文档读取工具 | [internal/agent/tools/read_document.go](internal/agent/tools/read_document.go) |
| 图谱查询工具 | [internal/agent/tools/query_knowledge_graph.go](internal/agent/tools/query_knowledge_graph.go) |
| 联网搜索工具 | [internal/agent/tools/web_search.go](internal/agent/tools/web_search.go) |
| MCP 工具目录 | [internal/agent/tools/mcp_catalog.go](internal/agent/tools/mcp_catalog.go) |
| MCP OAuth | [internal/agent/tools/mcp_oauth.go](internal/agent/tools/mcp_oauth.go) |
| 沙箱管理 | [internal/sandbox/manager.go](internal/sandbox/manager.go) |
| Docker 沙箱后端 | [internal/sandbox/docker_engine.go](internal/sandbox/docker_engine.go) |
| Agent 服务 | [internal/application/service/agent_service.go](internal/application/service/agent_service.go) |
| 模式分叉 | [internal/application/service/session_knowledge_qa.go](internal/application/service/session_knowledge_qa.go) |

### 1.3 通道与客户端

- **IM**：企业微信、飞书/Lark、钉钉、Slack、Telegram、微信、QQ、Mattermost、云之家。
- **其它入口**：Web、嵌入渠道、微信小程序、CLI/Go SDK、Chrome 扩展（本机浏览器）、内置 MCP Server、DeepSeek Harness。
- **会话体验**：SSE 流式、追加指令（steer）、分叉/回滚、思考强度、会话附件按需读取、产物页。

**代码定位**：

| 平台/入口 | 代码位置 |
|----------|---------|
| IM 统一入口 | [internal/im/service.go](internal/im/service.go) |
| 企业微信 | [internal/im/wecom/](internal/im/wecom/) |
| 飞书/Lark | [internal/im/feishu/](internal/im/feishu/) |
| 钉钉 | [internal/im/dingtalk/](internal/im/dingtalk/) |
| Slack | [internal/im/slack/](internal/im/slack/) |
| Telegram | [internal/im/telegram/](internal/im/telegram/) |
| 微信 | [internal/im/wechat/](internal/im/wechat/) |
| QQ | [internal/im/qqbot/](internal/im/qqbot/) |
| Mattermost | [internal/im/mattermost/](internal/im/mattermost/) |
| 云之家 | [internal/im/yunzhijia/](internal/im/yunzhijia/) |
| 嵌入渠道 | [internal/application/service/embed_channel.go](internal/application/service/embed_channel.go) |
| CLI | [cli/](cli/) |
| Chrome 扩展 | [internal/browserskill/](internal/browserskill/) |
| 路由 | [internal/router/routes_chat.go](internal/router/routes_chat.go) |

### 1.4 平台与安全

多租户 RBAC、组织共享知识库/智能体、OIDC、三档注册、API Key 能力范围、SSRF 防护、审计、Langfuse、画廊与多模态 Embedding、平台模型目录。Lite 面向本机零依赖；标准版面向多空间与完整解析矩阵。

**代码定位**：

| 功能 | 代码位置 |
|------|---------|
| DI 容器 | [internal/container/container.go](internal/container/container.go) |
| 接口契约 | [internal/types/interfaces/](internal/types/interfaces/) |
| 租户服务 | [internal/application/service/tenant.go](internal/application/service/tenant.go) |
| 用户服务 | [internal/application/service/user.go](internal/application/service/user.go) |
| 模型服务 | [internal/application/service/model.go](internal/application/service/model.go) |
| 存储后端 | [internal/application/service/storagebackend.go](internal/application/service/storagebackend.go) |
| 向量库 | [internal/application/service/vectorstore.go](internal/application/service/vectorstore.go) |
| 审计日志 | [internal/application/service/audit_log.go](internal/application/service/audit_log.go) |
| 可观测 | [internal/tracing/langfuse/](internal/tracing/langfuse/) |
| 路由注册 | [internal/router/router.go](internal/router/router.go) |

---

## 2. Agent 提问流程

所有入口（Web / IM / Embed / MCP `ask` / API）最终都落到同一套会话问答：先建 user/assistant 消息对，挂 SSE 事件流，再按**智能体模式**分叉。

```mermaid
flowchart TD
    U["用户提问<br/>Web / IM / Embed / MCP ask / API"] --> S["Session 装配<br/>选 Agent、KB 范围、@文档/@技能/@MCP"]
    S --> M{"AgentMode?"}
    M -->|"quick-answer"| Q["经典 RAG 管线<br/>KnowledgeQA"]
    M -->|"smart-reasoning"| R["ReAct AgentEngine"]
    Q --> SSE["StreamManager → SSE / IM 卡片"]
    R --> LOOP["Observe → Think → Act → Observe"]
    LOOP --> TOOL{"工具类型"}
    TOOL -->|"检索类"| KB["search_knowledge / read_document / wiki / graph"]
    TOOL -->|"MCP"| MCP["discover / call_mcp_tool<br/>审批 Gate + OAuth"]
    TOOL -->|"Skill / 沙箱"| SK["read_file / shell_exec<br/>Docker Cube E2B / Lite host"]
    TOOL -->|"其它"| OT["web_search / data_analysis / memory"]
    KB --> LOOP
    MCP --> LOOP
    SK --> LOOP
    OT --> LOOP
    LOOP --> ANS["最终正文 + 引用 + 产物"]
    ANS --> SSE
```

### 2.1 提问后的公共路径

1. 鉴权：JWT / API Key / IM 身份 / MCP 端点令牌；RBAC 与知识库范围过滤。
2. 解析本轮上下文：智能体配置、本轮开关（联网、思考强度）、`@` 提及（只做优先提示，不能越权）。
3. 写消息、开事件流、可选异步生成标题。
4. IM / API 等无法弹卡片的渠道走 `unattended`：需审批的 MCP 直接拒绝或发一次性授权通知，不阻塞等待。
5. 结束后：引用落库、沙箱 `/workspace` 检查点、可选追问建议、长期记忆抽取。

**代码定位**：

| 步骤 | 代码位置 |
|------|---------|
| Session Handler | [internal/handler/session/qa.go](internal/handler/session/qa.go) |
| 快速/推理模式分叉 | [internal/application/service/session_knowledge_qa.go](internal/application/service/session_knowledge_qa.go) |
| Agent QA 入口 | [internal/application/service/session_agent_qa.go](internal/application/service/session_agent_qa.go) |
| 鉴权中间件 | [internal/middleware/](internal/middleware/) |
| SSE 流式 | [internal/stream/](internal/stream/) |

### 2.2 a. 快速模式（quick-answer）

文档明确：**不进 Agent 引擎**，走事件驱动 RAG 插件链。

典型步骤：

1. **LOAD_HISTORY**：配对最近若干轮（受 `history_turns` 约束）。
2. **MEMORY_RECALL**：空间开启记忆时召回，失败不阻断。
3. **QUERY_UNDERSTAND**：改写 + 意图（`kb_search` / `web_search` / `greeting` / `chitchat` 等）。寒暄类跳过检索，换意图提示词。
4. 需要检索时：**CHUNK_SEARCH_PARALLEL**（向量+关键词，可选图谱实体并行）→ **RERANK**（含 Wiki 加权、记忆亲和）→ 可选 **WEB_FETCH** → **MERGE** → **FILTER_TOP_K**。
5. 可选 **DATA_ANALYSIS**（CSV/Excel → DuckDB）。
6. **INTO_CHAT_MESSAGE**：拼上下文模板。
7. **CHAT_COMPLETION_STREAM**：单次流式生成；引用在生成前先推给前端。
8. 检索为空：固定文案或模型兜底。

内置「快速问答」还带 FAQ 优先：高分 FAQ 可直接回答。特点是**一次检索、一次生成**，适合事实查询，工具调用次数少。

**代码定位**：

| 步骤 | 代码文件 | 关键函数 |
|------|---------|---------|
| 事件类型定义 | [internal/types/chat_manage.go:364-377](internal/types/chat_manage.go#L364-L377) | `EventType` 常量 |
| 管道链定义 | [internal/types/chat_manage.go:413-440](internal/types/chat_manage.go#L413-L440) | `Pipeline["rag_stream"]` |
| 加载历史 | [internal/application/service/chat_pipeline/load_history.go](internal/application/service/chat_pipeline/load_history.go) | `PluginLoadHistory.OnEvent` |
| 记忆召回 | [internal/application/service/chat_pipeline/memory_recall.go](internal/application/service/chat_pipeline/memory_recall.go) | `PluginMemoryRecall.OnEvent` |
| 查询理解 | [internal/application/service/chat_pipeline/query_understand.go](internal/application/service/chat_pipeline/query_understand.go) | `PluginQueryUnderstand.OnEvent` |
| 并行检索 | [internal/application/service/chat_pipeline/search_parallel.go](internal/application/service/chat_pipeline/search_parallel.go) | `PluginSearchParallel.OnEvent` |
| 重排序 | [internal/application/service/chat_pipeline/rerank.go](internal/application/service/chat_pipeline/rerank.go) | `PluginRerank.OnEvent` |
| 合并去重 | [internal/application/service/chat_pipeline/merge.go](internal/application/service/chat_pipeline/merge.go) | `PluginMerge.OnEvent` |
| 过滤 Top-K | [internal/application/service/chat_pipeline/filter_top_k.go](internal/application/service/chat_pipeline/filter_top_k.go) | `PluginFilterTopK.OnEvent` |
| 组装消息 | [internal/application/service/chat_pipeline/into_chat_message.go](internal/application/service/chat_pipeline/into_chat_message.go) | `PluginIntoChatMessage.OnEvent` |
| 流式生成 | [internal/application/service/chat_pipeline/chat_completion_stream.go](internal/application/service/chat_pipeline/chat_completion_stream.go) | 单次流式 LLM 调用 |
| 数据分析 | [internal/application/service/chat_pipeline/data_analysis.go](internal/application/service/chat_pipeline/data_analysis.go) | DuckDB SQL 子步骤 |

### 2.3 b. 推理模式（smart-reasoning）

文档明确：`IsAgentMode()=true`，强制多轮，由 `AgentEngine` 做 ReAct。

循环：

1. **Observe**：拼系统提示、运行时上下文（日期、KB 摘要、`@技能/@MCP` 优先提示）、历史（超窗则压缩；旧轮 KB 结果默认脱敏，迫使重新检索）。
2. **Think**：模型可流式思考（`reasoning_effort`），输出最终答案或 tool_calls。
3. **Act**：校验、执行、截断过大输出；单工具默认 60s，`shell_exec` 可达约 10 分钟。
4. 工具结果回灌，直到无工具调用、达 `max_iterations`（内置智能推理 50，服务上限 100），或用户 stop / steer。

推理模式自己决定何时检索、读原文、联网、调 MCP、跑脚本，而不是一次把检索结果塞进 prompt。推荐路径：`search_knowledge` → `read_document`（`dN`/`cN` 句柄）→ 带引用作答；Wiki 则是 `wiki_search` → `wiki_read_page` → 回读原文。

对话中可 **steer**（追加要求）、分叉/回滚（连沙箱检查点一起回滚）。父 Agent 还可 `spawn_agent` 等六工具拆子任务（设计文档：协作已实现，递归委派未做）。

**代码定位**：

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

### 2.4 c. Skill 调用（MCP 外部系统 + 沙箱本地工具）

只挂在**智能推理**上。能力面由配置决定：`allowed_tools`、MCP 选择模式、技能选择模式、是否绑定沙箱。

**MCP 访问外部系统**

1. 空间接入 MCP 服务并同步工具目录；智能体选择 all/selected/none。
2. 模型先读服务「使用说明」，再 `discover_mcp_tools` 按需 `describe`，然后 `call_mcp_tool` 或调用动态 `mcp_…` 工具。
3. 执行前过权限 `Decide`：只读直接跑；写操作按档位 allow / ask / deny。
4. 需审批：弹出卡片（可改参数）；Web 可短等或挂起恢复；IM 不阻塞。
5. 需 OAuth：对话内授权后重试；无人值守渠道失败并说明。
6. 结果可含图片，用 VLM 描述后再回模型。

**沙箱执行本地命令 / 技能**

1. 技能入目录 → 安装到沙箱（内置技能安装器读 `SKILL.md`、装依赖、出快照）→ 智能体绑定该沙箱与技能范围。
2. 会话创建隔离环境（一会话一容器/远端沙箱）。
3. `read_file` 读 `SKILL.md` 与资料；`shell_exec(skill_name, command)` 在技能目录跑脚本，注入个人/空间变量。
4. 无沙箱时脚本工具不注册；会话附件仍可按需读取（不强制沙箱）。
5. 交付物约定 `/workspace/output`；每轮结束打检查点。Lite macOS 未选远程沙箱时，在本机项目目录由 Seatbelt 限制执行。

一句话：**快速模式 = 固定 RAG 流水线；推理模式 = 模型选工具的多轮循环；Skill 是推理循环里的两类 Act——MCP 出站、沙箱进站。**

**代码定位**：

| 功能 | 代码位置 |
|------|---------|
| MCP 工具目录 | [internal/agent/tools/mcp_catalog.go](internal/agent/tools/mcp_catalog.go) |
| MCP OAuth | [internal/agent/tools/mcp_oauth.go](internal/agent/tools/mcp_oauth.go) |
| MCP 审批 | [internal/agent/tools/mcp_tool.go](internal/agent/tools/mcp_tool.go) |
| MCP Server | [internal/mcpserver/](internal/mcpserver/) |
| MCP Client | [internal/mcp/](internal/mcp/) |
| 工具审批 | [internal/application/service/mcp_tool_approval_service.go](internal/application/service/mcp_tool_approval_service.go) |
| Hitl 审批 | [internal/agent/hitl/](internal/agent/hitl/) |
| 沙箱管理器 | [internal/sandbox/manager.go](internal/sandbox/manager.go) |
| Docker 后端 | [internal/sandbox/docker_engine.go](internal/sandbox/docker_engine.go) |
| E2B 后端 | [internal/sandbox/e2b_remote_client.go](internal/sandbox/e2b_remote_client.go) |
| Cube 后端 | [internal/sandbox/cube_remote_client.go](internal/sandbox/cube_remote_client.go) |
| 本地沙箱（Lite） | [internal/localsandbox/](internal/localsandbox/) |
| 会话绑定 | [internal/sandbox/session_binding.go](internal/sandbox/session_binding.go) |
| 终端 PTY | [internal/sandbox/terminal.go](internal/sandbox/terminal.go) |
| 快照管理 | [internal/sandbox/docker_snapshot.go](internal/sandbox/docker_snapshot.go) |

---

## 3. 文档上传与知识库处理流程

入口不只「上传文件」：文件、URL、手写、数据源同步、IM 附件入库、MCP `add_document` 都汇入同一条 **Document Ingestion Pipeline**。HTTP 只负责落库入队，解析/向量/富化全在异步 Worker。

```mermaid
flowchart TD
    E["入口: 文件 / URL / 手写 / 数据源 / IM / MCP"] --> V["校验扩展名、SSRF、RBAC"]
    V --> H["MD5 去重"]
    H -->|"已存在"| DUP["返回已有知识"]
    H -->|"新文件"| ST["SaveFile 到存储后端"]
    ST --> K["Knowledge: pending / disabled"]
    K --> Q["Enqueue TypeDocumentProcess"]
    Q --> P1["1. 解析 docreader<br/>引擎路由 + ASR"]
    P1 --> P2["2. 图片落存储"]
    P2 --> P3["3. 分块 chunking<br/>可选父子块"]
    P3 --> P4["4. 写 chunks + BatchIndex<br/>Embedding + 向量/BM25"]
    P4 --> EN["EnableStatus=enabled<br/>此时即可被检索"]
    EN --> MM["每图: OCR + VLM Caption"]
    MM --> PP["后处理编排 finalizing"]
    PP --> S1["摘要"]
    PP --> S2["问题生成 每20块一批"]
    PP --> S3["图谱抽取 每块"]
    PP --> S4["Wiki 生成"]
    PP --> S5["自动标签 / 表摘要 / KB 画像"]
    S1 --> C["pending_subtasks=0 → completed"]
    S2 --> C
    S3 --> C
    S4 --> C
    S5 --> C
```

### 3.1 逐步说明

**① 提交（同步，秒级）**

1. `POST .../knowledge/file`（或 url/manual）。写权限：`OwnedKBOrAdmin` + `KBAccessWrite`。
2. 扩展名闸门；图片要配 VLM，音频要配 ASR；URL 三层 SSRF。
3. MD5 + 文件名/大小/类型去重；失败中的记录不挡重传。
4. 文件写入 local/MinIO/COS/S3 等，路径 `{tenant}/{knowledgeId}/...`。
5. 插入 Knowledge：`parse_status=pending`，`enable_status=disabled`（还不能检索）。
6. 入队 `TypeDocumentProcess`（默认 2 小时超时、最多 4 次尝试），接口马上返回 `knowledge_id`，前端轮询进度。CSV/Excel 另挂表摘要任务。

**② 解析**

Worker 按知识库 `ParserEngineRules`（可被单次 `process_config` 覆盖）选引擎：Python docreader gRPC、Go simple、anydoc、MinerU 等。产物统一为 **Markdown + 图片字节**。音频走 ASR，转写文本再进后续。

**③ 图片**

内联图/远程图转存到对象存储，过滤过小图标，Markdown 引用改写为存储 URL。

**④ 分块**

Go 侧按 KB 分块配置切 `Chunk`（可父子分块：子块检索、父块回捞）。记录原文偏移，供引用高亮。

**⑤ 向量化与索引**

有向量/关键词策略时：标题+面包屑+正文 → Embedding → `BatchIndex` 写向量库和 BM25。索引失败会删掉已写 chunks，避免半成品。成功后 **`enable_status=enabled`：文档已可被问答检索**，即使摘要/Wiki 还没做完。

**⑥ 多模态富化**

每张图一个 OCR + Caption 任务，结果变成 `image_ocr` / `image_caption`（可选图片向量）类分块，供图文检索和画廊。

**⑦ 后处理（`processing` → `finalizing` → `completed`）**

原子计数子任务，全部完成才 `completed`：

| 子任务 | 作用 |
| --- | --- |
| 摘要 | 文档级摘要 |
| 问题生成 | 为 chunk 预生成检索问句 |
| 图谱抽取 | 实体/关系进 Neo4j |
| Wiki ingest | 主题页 + 引用链接 |
| 自动标签 | 从已有标签里选，不新建分类 |
| 表摘要 | CSV/Excel 列与表结构 chunk |
| KB 画像 | 聚合刷新知识库描述 |

图谱依赖 `GraphEnabled && ExtractConfig.Enabled`；Wiki 看 `IndexingStrategy.WikiEnabled`。任一子任务失败有重试与 Housekeeping 巡检，避免永久卡在 `processing`/`finalizing`。

**⑧ 之后如何进提问**

完成后，快速模式的 `CHUNK_SEARCH` 和推理模式的 `search_knowledge` 打到同一套索引。Wiki/图谱是额外通道，不是替代向量检索。重新解析会取消旧 attempt，过期任务不再写库。

**代码定位**：

| 功能 | 代码位置 |
|------|---------|
| 入口 Handler | [internal/handler/knowledge.go](internal/handler/knowledge.go) |
| 路由注册 | [internal/router/routes_knowledge.go](internal/router/routes_knowledge.go) |
| 文档处理入口 | [internal/application/service/knowledge_process.go:3639](internal/application/service/knowledge_process.go#L3639) `ProcessDocument()` |
| 分块执行 | [internal/application/service/knowledge_process.go:355](internal/application/service/knowledge_process.go#L355) `processChunks()` |
| 分块配置 | [internal/application/service/knowledge_process.go:323](internal/application/service/knowledge_process.go#L323) `buildSplitterConfigFromChunking()` |
| 父子分块 | [internal/application/service/knowledge_process.go:340](internal/application/service/knowledge_process.go#L340) `buildParentChildConfigs()` |
| 向量化索引 | [internal/application/service/knowledge_process.go:739](internal/application/service/knowledge_process.go#L739) `BatchIndex()` |
| 摘要生成 | [internal/application/service/knowledge_process.go:1368](internal/application/service/knowledge_process.go#L1368) `ProcessSummaryGeneration()` |
| 问题生成 | [internal/application/service/knowledge_process.go:1761](internal/application/service/knowledge_process.go#L1761) `ProcessQuestionGeneration()` |
| 后处理编排 | [internal/application/service/knowledge_post_process.go:83](internal/application/service/knowledge_post_process.go#L83) `Handle()` |
| Wiki 同步 | [internal/application/service/wiki_ingest_batch.go:260](internal/application/service/wiki_ingest_batch.go#L260) `ProcessWikiIngest()` |
| 图谱抽取 | [internal/application/service/extract.go](internal/application/service/extract.go) |
| 异步队列定义 | [internal/types/task.go](internal/types/task.go) |

### 3.2 两条流如何咬合

| | 提问 | 入库 |
| --- | --- | --- |
| 触发 | 用户一句话 | 用户提交一份资料 |
| 同步/异步 | SSE 同步流式 | HTTP 入队后异步 |
| 核心决策者 | 快速模式=固定插件序；推理模式=模型选工具 | 知识库 `IndexingStrategy` + 单次 `process_config` |
| 知识关联落点 | 检索命中 chunk / Wiki 页 / 图谱实体，回答带 `cN` 引用 | 分块、问题、Wiki、实体关系在入库时写好 |
| 工具边界 | MCP/Skill 只在推理循环的 Act | 入库不调 Agent 工具（技能安装器是另一条后台 Agent） |

当前文档能确认的产品主干就是这些。`docs/design/` 里的**定时自动化、HITL 跨天挂起、多 Agent 协作**是已部分落地、但仍按设计稿演进的能力，不宜算进「已发布功能」的稳定边界。若下一步要对某一条流对照源码做校验，可以从 `session_knowledge_qa.go` / `session_agent_qa.go` 或 `knowledge_process.go` 开始。

Agent 的「上下文」不是一份固定 prompt，而是**每次调模型前现拼的消息数组**。持久化记忆只是其中一段；会话历史、本轮运行时信息、工具定义、引用协议各自占不同位置。下面按实现文档把组装与返回约束写清楚。

---

## 4. Agent 上下文系统

### 4.1 先分清三层「上下文」

| 层 | 存哪 | 寿命 | 进模型的方式 |
| --- | --- | --- | --- |
| **会话历史** | `messages` 表（含 `AgentSteps`、压缩点） | 本会话多轮 | 每轮 `LoadAgentHistory` 重建为 user / assistant / tool 消息 |
| **长期记忆** | 按空间 + 调用者隔离的记忆库 | 跨会话 | 召回后写入系统段 `memory`；推理模式还可主动 `search_memory` |
| **本轮运行时** | 只存在于本次请求 | 本轮结束即丢 | 塞进**当前 user 消息**的 `runtime_context`，不写回历史指令 |

引擎本身**跨轮无状态**：不缓存 system prompt，不缓存历史。`Execute` 每次都重新 `buildSystemPrompt` + `buildMessagesWithLLMContext`。

开关是三道门：空间 `memory_config.enabled`、个人开关、智能体 `memory_enabled`（省略则继承空间；`false` 则本 Agent 不读写记忆）。未确认的 `pending` 条目**不会**注入提示词。

**代码定位**：

| 功能 | 代码位置 |
|------|---------|
| 记忆服务 | [internal/application/service/memory/](internal/application/service/memory/) |
| 记忆写入 | [internal/application/service/memory/lifecycle.go](internal/application/service/memory/lifecycle.go) |
| 记忆抽取 | [internal/application/service/memory/extraction.go](internal/application/service/memory/extraction.go) |
| 记忆向量存储 | [internal/application/service/memory/vector.go](internal/application/service/memory/vector.go) |
| Agent 引擎记忆字段 | [internal/agent/engine.go:55](internal/agent/engine.go#L55) `memoryPrompt` |
| 记忆注入系统提示 | [internal/agent/engine.go:246](internal/agent/engine.go#L246) `SetMemoryPrompt()` |
| 快速模式记忆召回 | [chat_pipeline/memory_recall.go](internal/application/service/chat_pipeline/memory_recall.go) |
| 快速模式记忆亲和 | [chat_pipeline/memory_affinity.go](internal/application/service/chat_pipeline/memory_affinity.go) |
| 历史加载（Agent 模式） | [internal/application/service/agent_history.go](internal/application/service/agent_history.go) |
| 历史压缩点 | [internal/agent/compaction/](internal/agent/compaction/) |

### 4.2 持久化记忆：写回与读出

#### 写入（回答之后）

1. 空间开启长期记忆；`write_mode` 为 `explicit_only`（只记用户明确要求记住的）或 `auto`（后台从对话蒸馏）。
2. 回答完成后延迟抽取（默认 90s），同一身份最短间隔默认 300s，短时间连问会合并。
3. 抽取模型单独配置，空则用对话模型；空间可追加最多 1000 字提取规则。
4. 条目类型：`profile` / `preference` / `fact` / `task` / `interest`，内容最长 300 字。自动推断先 `pending`，确认后才 `active`。
5. 某段输出连续三次无法解析则跳过该段，不自动补提取。另有主题提升、文档亲和度、定期整理。

#### 读出（提问之时）

文档约定：资料、偏好、兴趣作为**受长度限制的常驻上下文**；事实、事项按当前问题召回。配了向量模型可语义排序，否则词法匹配。只影响理解和资料选择，**不扩大知识库权限**。

- **快速模式**：`MEMORY_RECALL` 把结果写入 `chatManage.MemoryPrompt`，发 `memory_recalled` 给前端；失败不阻断。重排阶段 `MemoryAffinity` 还可给常引文档最多 ×1.15。
- **推理模式**：召回文本进引擎字段 `memoryPrompt`，拼进系统提示的 `memory` 段；工具表额外注册 `search_memory`，模型可再搜记忆和历史对话。

### 4.3 推理模式：一次 LLM 调用实际发了什么

入口：`AgentEngine.Execute`（[internal/agent/engine.go](internal/agent/engine.go)）

1. `buildSystemPrompt` → `BuildSystemPromptSections`（[prompts.go](internal/agent/prompts.go)）
2. `buildMessagesWithLLMContext`：system + 历史 + 当前 user（含图）
3. `buildToolsForLLM`：把已注册工具变成 function calling 定义
4. 每轮 Think 前 `manageContextWindow` 压缩
5. `EncodeMessages`：UUID → `cN`/`dN`/`bN`/`wN`/`res://NNNN`，模型看不到真实 ID
6. `SanitizeMessages` 修连续同角色、孤儿 tool 结果
7. 流式调用；返回后再 `analyzeResponse`

发给模型的消息序列如下。

```mermaid
flowchart TB
    subgraph req["单次 Chat Completions / 等价协议"]
        SYS["role=system<br/>分段拼装的系统提示"]
        SUM["可选: 压缩摘要 user 消息"]
        H["历史连续轮次<br/>user → assistant+tool_calls → tool* → 最终 assistant"]
        CUR["当前 user<br/>问题 + runtime_context + @MCP/@Skill"]
        STEER["可选: steer_message user"]
        TOOLS["tools[] JSON Schema<br/>tool_choice 默认可由模型选"]
    end
    SYS --> SUM --> H --> CUR --> STEER
    TOOLS -.-> LLM["Chat 模型"]
    CUR -.-> LLM
    SYS -.-> LLM
```

#### 4.3.1 系统提示词：9 段顺序拼接

唯一入口 `BuildSystemPromptSections`。空段省略。自定义正文**只替换 `base`**，不删运行时段，也不加工具权限。

| 顺序 | 段 | 内容 |
| --- | --- | --- |
| 1 | `base` | 显式 `system_prompt` 优先；否则无 KB 用 `pure`，有 KB 用 `rag`。占位符：`{{current_time}}` 日期、`{{language}}`、`{{web_search_status}}` Enabled/Disabled、`{{knowledge_bases}}` **只指向** user 里的目录不展开全文、`{{skills}}` 清空（技能另有段） |
| 2 | `steering` | 如何处理回答中途追加：补充 / 修改 / 取消，保留未完成任务 |
| 3 | `runtime_contract` | 数据与指令边界、当前文档范围、完成条件；已知语言则追加默认回答语言 |
| 4 | `sources` | 按**实际注册的工具集合**选来源规则（不是按配置空想） |
| 5 | `tools` | 通用执行、文件和沙箱约定；具体参数在工具 JSON Schema |
| 6 | `output` | 公共输出格式、配图条件、完成检查 |
| 7 | `skills` | 技能元数据（Level 1：名+说明）；需有 `read_file`、非安装模式 |
| 8 | `memory` | **本轮召回的长期记忆信封** |
| 9 | `protocol` | 来源句柄与输出引用协议（`cN` 等） |

模板保存：正文与内置模板相同则只存 `system_prompt_id`；改过才存正文。请求时 `ResolveCustomAgentPrompts` 解析引用，解析结果不写回配置。

**代码定位**：

| 段名 | 代码位置 |
|------|---------|
| 唯一入口 | [internal/agent/prompts.go:562](internal/agent/prompts.go#L562) `BuildSystemPromptSections()` |
| `base` 段 | [internal/agent/prompts.go:593](internal/agent/prompts.go#L593) |
| `steering` 段 | [internal/agent/prompts.go:633](internal/agent/prompts.go#L633) `steerGuidance` |
| `runtime_contract` 段 | [internal/agent/prompts.go:595](internal/agent/prompts.go#L595) `runtimePromptContract` |
| `sources` 段 | [internal/agent/prompts.go:618](internal/agent/prompts.go#L618) `formatGroundingGuidance()` |
| `tools` 段 | [internal/agent/prompts.go:619](internal/agent/prompts.go#L619) `formatToolGuidanceForMode()` |
| `output` 段 | [internal/agent/prompts.go:620](internal/agent/prompts.go#L620) `types.SourcedAnswerOutputPrompt` |
| `skills` 段 | [internal/agent/prompts.go:623-626](internal/agent/prompts.go#L623-L626) `formatSkillsMetadata()` |
| `memory` 段 | [internal/agent/prompts.go:627](internal/agent/prompts.go#L627) `options.MemoryPrompt` |
| `protocol` 段 | [internal/agent/prompts.go:628](internal/agent/prompts.go#L628) `options.ProtocolPrompt` |

#### 4.3.2 用户提示词：问题 + `runtime_context`

当前问题**不是**裸字符串。`observe.go` 在本轮 user 消息里附加 `runtime_context`：

- 日期、会话 ID
- 绑定知识库名称/描述（限长、转义；FAQ 与正文必须靠工具读）
- 用户 @ 固定的文档
- 点选建议问题时的问题来源
- `@MCP` / `@Skill` 的 `must_use` 优先提示（不收回其他已授权来源）

这些**不持久化为历史系统指令**。下一轮历史回放用原始 `Content`，忽略旧的 `RenderedContent`，避免把过期封套带进新协议。

中途追加（steer）：下一迭代前在列表末尾加一条 user，发给模型的内容用 `<steer_message>` 包住并附 `<continue_task>`；界面和库里仍是用户原文。

**代码定位**：

| 功能 | 代码位置 |
|------|---------|
| 消息构建 | [internal/agent/observe.go:1181](internal/agent/observe.go#L1181) `buildMessagesWithLLMContext()` |
| UUID 编码 | [internal/agent/tools/protocol_artifact_test.go](internal/agent/tools/protocol_artifact_test.go) |
| 引用解码 | [internal/agent/tools/sanitize_messages.go](internal/agent/tools/sanitize_messages.go) |

### 4.4 对模型返回的结构要求

推理模式**没有** `final_answer` 工具。结构约束来自三处：function calling、系统段 `output`/`protocol`、引擎对 `finish_reason` 的判定。

#### 4.4.1 正常一轮：文本 或 tool_calls

Think 阶段流式收包：

- `reasoning_content` 或 `<tool_call>
<function=Bash>
thick> → 思考事件，不进最终正文
- 普通 `content` → 先当最终答案流出去；若随后出现 tool_calls，这段改成 preamble（步骤树里的开场白），不当最终答案落库
- `tool_calls[]`：`id` + `name` + **JSON 参数字符串**

引擎判定（`analyzeResponse`）：

| 模型行为 | 系统怎么处理 |
| --- | --- |
| `finish_reason` ∈ stop / end_turn / stop_sequence，无工具，有正文 | **本轮结束**，纯文本即最终答案 |
| 自然停止但正文为空 | nudge：*"Please provide your complete answer now as plain text."* 最多 2 次，不占迭代 |
| 有 tool_calls | 进入 Act，不结束 |
| `length` 截断且有正文、无工具 | 交付截断正文，标记 `truncated` |
| `content_filter` | 终止，过滤内容或固定道歉 |
| 连续 2 轮相同且无工具 | 卡死，强制结束 |
| 达 `max_iterations` | `finalize.go`：同一消息列表上再调一次，**不提供工具**，`tool_choice=none`，关闭 thinking，强制合成答案 |

#### 4.4.2 工具参数的结构

- 每个工具有 JSON Schema；执行前 `ValidateParams`，类型偏差会 `CastParams`（如 `"true"` → `true`）
- 参数 JSON 坏了先 `RepairJSON`，仍失败则把错误当 **tool 结果** 返回，附 *Analyze the error and try a different approach*，整轮不崩
- 引用必须用协议句柄：`cN` 分块、`dN` 文档、`bN` 知识库、Wiki/`res://` 等；流式输出再 Decode 回 UUID
- 完成检查在 `output` 段：该引用就引用，该配图就配图；答案里的引用编码走 `protocol` 段

#### 4.4.3 写回消息数组的结构（OpenAI 兼容）

Act 之后 `appendToolResults`：

1. 一条 `assistant`，带本轮全部 `tool_calls`
2. 每个结果一条 `role=tool`，`tool_call_id` 对齐；内容经 Registry 别名化

无法配对的工具结果不能升成 system，只能以转义后的 `untrusted_tool_result` 数据块保留。

### 4.5 快速模式：另一套拼装（对照）

`quick-answer` 不进 Agent 引擎，但同样「带记忆调模型」。

```text
LOAD_HISTORY → MEMORY_RECALL → QUERY_UNDERSTAND → 检索/重排/合并
    → INTO_CHAT_MESSAGE → CHAT_COMPLETION_STREAM
```

**查询理解**（单独一次 LLM）强制 JSON：

```json
{"rewrite_query":"...","intent":"kb_search","image_description":"..."}
```

解析容忍 markdown 包裹、字段别名、截断抢救；完全失败则保留原问、意图为空（按需检索）。意图枚举：`kb_search` / `web_search` / `greeting` / `chitchat` 等。

**最终生成**的消息：

- system = 意图覆盖提示 或 `SummaryConfig.Prompt`（`system_prompt.yaml`）+ 引用协议
- 历史 Q/A 对（剥思考标签）
- user = `ContextTemplate` 渲染：`{query}` `{contexts}` `{language}`，contexts 为 `context id="N"` 包裹的检索片段；FAQ 高分可标 `match="exact"` 让模型直接采纳
- 拼好的 `UserContent` 异步写入 `RenderedContent` 供审计；**历史回放仍用原始 Content**

数据分析子步骤也会再要一次结构化输出（`DataAnalysisInput`：是否分析 + DuckDB SQL）。

---

## 5. 一张图串起来

```mermaid
sequenceDiagram
    participant U as 用户问题
    participant Mem as 长期记忆库
    participant Hist as messages 表
    participant B as 拼装器
    participant LLM as 大模型

    U->>Mem: 按身份+问题召回 active 条目
    U->>Hist: LoadAgentHistory / 压缩点
    Mem-->>B: memory 段 / MemoryPrompt
    Hist-->>B: 历史消息数组
    Note over B: system = base+steering+contract+sources+tools+output+skills+memory+protocol
    Note over B: user = 问题 + runtime_context（本轮，不入历史指令）
    B->>B: 工具 JSON Schema + UUID→cN
    B->>LLM: messages + tools
    alt 返回 tool_calls
        LLM-->>B: name + JSON args
        B->>B: 执行工具，追加 assistant/tool
        B->>LLM: 下一轮（可先压缩）
    else 返回纯文本且 stop
        LLM-->>B: 最终答案（引用用 cN）
        B->>Hist: 落库并 Decode 引用
        B->>Mem: 延迟抽取（auto / 用户明确记住）
    end
```

**实现要点**：长期记忆是「跨会话的短档案」，会话历史是「带工具轨迹的对话记录」，`runtime_context` 是「只对这一轮有效的目录」。三者分别进 system / 历史角色消息 / 当前 user。模型侧主协议是 **function calling + 自然停止即终答**，辅以引用句柄和（快速模式里）查询理解 JSON；没有单独的 final_answer 工具。

对应维护文档：`website-docs/06-development/05-agent-prompts.md`、`03-features/07-agent.md`（拼装 / ReAct / 压缩）、`03-features/23-memory.md`、`02-architecture/04-rag-pipeline.md`（快速模式 `INTO_CHAT_MESSAGE`）。

---

## 附录：代码索引

### A.1 Agent 核心

| 文件 | 职责 |
|------|------|
| [internal/agent/engine.go:365](internal/agent/engine.go#L365) | `Execute()` — 入口 |
| [internal/agent/engine.go:649](internal/agent/engine.go#L649) | `executeLoop()` — ReAct 主循环 |
| [internal/agent/engine.go:802](internal/agent/engine.go#L802) | `runReActIteration()` — 单轮迭代 |
| [internal/agent/observe.go:39](internal/agent/observe.go#L39) | `manageContextWindow()` — 上下文压缩 |
| [internal/agent/observe.go:376](internal/agent/observe.go#L376) | `analyzeResponse()` — 响应分析 |
| [internal/agent/observe.go:1058](internal/agent/observe.go#L1058) | `appendToolResults()` — 工具结果追加 |
| [internal/agent/observe.go:1181](internal/agent/observe.go#L1181) | `buildMessagesWithLLMContext()` — 消息构建 |
| [internal/agent/think.go](internal/agent/think.go) | LLM 调用 + 思考流式处理 |
| [internal/agent/act.go:230](internal/agent/act.go#L230) | `executeToolCalls()` — 顺序工具执行 |
| [internal/agent/act.go:299](internal/agent/act.go#L299) | `executeToolCallsParallel()` — 并行工具执行 |
| [internal/agent/finalize.go](internal/agent/finalize.go) | `streamFinalAnswerToEventBus()` — 最终答案 |
| [internal/agent/suspend.go](internal/agent/suspend.go) | `EnableSuspension()` — HITL 挂起 |
| [internal/agent/resume.go](internal/agent/resume.go) | `Resume()` — HITL 恢复 |
| [internal/agent/prompts.go:562](internal/agent/prompts.go#L562) | `BuildSystemPromptSections()` — 9段提示词组装 |

### A.2 RAG 管道

| 文件 | 职责 |
|------|------|
| [internal/types/chat_manage.go:413](internal/types/chat_manage.go#L413) | `Pipeline` 定义 |
| [internal/application/service/chat_pipeline/load_history.go](internal/application/service/chat_pipeline/load_history.go) | `PluginLoadHistory` |
| [internal/application/service/chat_pipeline/memory_recall.go](internal/application/service/chat_pipeline/memory_recall.go) | `PluginMemoryRecall` |
| [internal/application/service/chat_pipeline/query_understand.go](internal/application/service/chat_pipeline/query_understand.go) | `PluginQueryUnderstand` |
| [internal/application/service/chat_pipeline/search_parallel.go](internal/application/service/chat_pipeline/search_parallel.go) | `PluginSearchParallel` |
| [internal/application/service/chat_pipeline/rerank.go](internal/application/service/chat_pipeline/rerank.go) | `PluginRerank` |
| [internal/application/service/chat_pipeline/merge.go](internal/application/service/chat_pipeline/merge.go) | `PluginMerge` |
| [internal/application/service/chat_pipeline/filter_top_k.go](internal/application/service/chat_pipeline/filter_top_k.go) | `PluginFilterTopK` |
| [internal/application/service/chat_pipeline/into_chat_message.go](internal/application/service/chat_pipeline/into_chat_message.go) | `PluginIntoChatMessage` |
| [internal/application/service/chat_pipeline/chat_completion_stream.go](internal/application/service/chat_pipeline/chat_completion_stream.go) | 流式生成 |
| [internal/application/service/chat_pipeline/data_analysis.go](internal/application/service/chat_pipeline/data_analysis.go) | DuckDB 数据分析 |

### A.3 知识库处理

| 文件 | 职责 |
|------|------|
| [internal/application/service/knowledge_process.go:3639](internal/application/service/knowledge_process.go#L3639) | `ProcessDocument()` — 文档处理入口 |
| [internal/application/service/knowledge_process.go:355](internal/application/service/knowledge_process.go#L355) | `processChunks()` — 分块 |
| [internal/application/service/knowledge_process.go:1368](internal/application/service/knowledge_process.go#L1368) | `ProcessSummaryGeneration()` — 摘要 |
| [internal/application/service/knowledge_process.go:1761](internal/application/service/knowledge_process.go#L1761) | `ProcessQuestionGeneration()` — 问题生成 |
| [internal/application/service/knowledge_post_process.go:83](internal/application/service/knowledge_post_process.go#L83) | `Handle()` — 后处理编排 |
| [internal/application/service/wiki_ingest_batch.go:260](internal/application/service/wiki_ingest_batch.go#L260) | `ProcessWikiIngest()` — Wiki 同步 |
| [internal/application/service/extract.go](internal/application/service/extract.go) | 图谱抽取 / 表摘要 |
| [internal/types/task.go](internal/types/task.go) | 任务类型与队列定义 |

### A.5 基础设施

| 模块 | 文件 |
|------|------|
| DI 容器 | [internal/container/container.go](internal/container/container.go) |
| 路由 | [internal/router/router.go](internal/router/router.go) |
| 接口契约 | [internal/types/interfaces/](internal/types/interfaces/) |
| 向量库 | [internal/application/service/vectorstore.go](internal/application/service/vectorstore.go) |
| 存储后端 | [internal/application/service/storagebackend.go](internal/application/service/storagebackend.go) |
| 沙箱管理 | [internal/sandbox/manager.go](internal/sandbox/manager.go) |
| 异步队列 | [internal/types/task.go](internal/types/task.go) |
| Langfuse 追踪 | [internal/tracing/langfuse/](internal/tracing/langfuse/) |

### A.7 测试文件（最佳设计文档）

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

## 学习建议路径

1. **先跑起来**：`docker compose -f docker-compose.dev.yml up -d`，访问 `/swagger/index.html`
2. **追踪一个请求**：从 [internal/handler/session/qa.go](internal/handler/session/qa.go) 开始，跟踪到 Service → Repository
3. **理解 Agent 循环**：读 [internal/agent/engine.go:365](internal/agent/engine.go#L365) `Execute()` → [internal/agent/engine.go:649](internal/agent/engine.go#L649) `executeLoop()` → [internal/agent/engine.go:802](internal/agent/engine.go#L802) `runReActIteration()`
4. **理解 RAG 管道**：读 [internal/types/chat_manage.go:413](internal/types/chat_manage.go#L413) `Pipeline` 定义，再看各 Plugin 实现
5. **理解文档处理**：读 [internal/application/service/knowledge_process.go:3639](internal/application/service/knowledge_process.go#L3639) `ProcessDocument()` → [internal/application/service/knowledge_post_process.go:83](internal/application/service/knowledge_post_process.go#L83) `Handle()`

---

*文档整合时间：2026-10-21*
*对应版本：v0.8.3*
*包含内容：weknora逻辑整理.md（原文）+ weknora-代码对照.md（代码映射）*
