# WeKnora 部署方案与实施指导

> 本文档面向想在 Windows 上私有化部署 WeKnora 的技术人员，涵盖整体架构认知、最小化部署步骤、以及功能扩展路径。

---

## 一、项目整体架构图

WeKnora 采用 **三进程核心 + 可插拔基础设施** 的架构。以下是系统的顶层框图：
```mermaid
graph TB
    subgraph 客户端层
        U[浏览器 Web UI]
        IM[企业微信/飞书/Slack...]
        CLI[CLI 工具]
        MCP_EXT[MCP 客户端 Cursor/Claude...]
    end

    subgraph 接入层
        NGINX[NGINX 反向代理 frontend 内置]
        CH[IM Handler 多渠道接入]
        API[REST + SSE API]
    end

    subgraph 核心服务层
        APP[Go 主服务 app 端口 8080]
        DOCSRV[Python 文档解析 docreader 端口 50051 gRPC]
    end

    subgraph 业务引擎层
        RAG[RAG 检索引擎 向量 + BM25 + Rerank]
        AGENT[Agent 引擎 ReAct 多轮推理]
        WIKI[Wiki 知识组织]
        SQ[Asynq 异步任务队列]
    end

    subgraph 数据持久层
        PG[(PostgreSQL ParadeDB 业务数据 + BM25 + pgvector)]
        REDIS[(Redis 任务队列 + SSE 流 + 缓存)]
        OBJ[(对象存储 local MinIO COS S3...)]
    end

    subgraph 可选基础设施层
        QDRANT[(Qdrant 向量库)]
        MILVUS[(Milvus 向量库)]
        NEO4J[(Neo4j 知识图谱)]
        ES[(Elasticsearch 全文检索)]
        SEARXNG[SearXNG 元搜索引擎]
        LANG[Langfuse 可观测性]
    end

    subgraph LLM 层
        OLLAMA[Ollama 本地模型]
        OPENAI[OpenAI 兼容 API DeepSeek 通义 智谱...]
    end

    U --> NGINX
    IM --> CH
    CLI --> API
    MCP_EXT --> API
    NGINX --> APP
    CH --> APP
    API --> APP
    APP -->|gRPC| DOCSRV
    APP -->|HTTP| OLLAMA
    APP -->|HTTP| OPENAI
    APP --> PG
    APP --> REDIS
    APP --> OBJ
    APP --> RAG
    APP --> AGENT
    APP --> WIKI
    APP --> SQ
    RAG --> PG
    RAG --> QDRANT
    RAG --> MILVUS
    RAG --> ES
    AGENT --> RAG
    AGENT --> NEO4J
    AGENT --> SEARXNG
    AGENT --> LANG
    SQ --> REDIS
```


---

## 二、部署架构图（Windows Docker Desktop）


以下是各服务在 Windows Docker Desktop 上的部署形态与依赖关系：

```mermaid
graph LR
    subgraph 宿主机 Windows
        subgraph Docker Desktop
            subgraph 核心容器 [核心容器必须]
                FE[frontend :80]
                APP[app :8080]
                DC[docreader :50051]
                PG[(postgres :5432)]
                RD[(redis :6379)]
            end
            subgraph 可选容器 [可选容器按需启用]
                MINIO[minio :9000]
                QD[qdrant :6333]
                ML[milvus :19530]
                N4[neo4j :7474]
                SX[searxng :8888]
                LF[langfuse :3000]
            end
            subgraph 本地服务 [宿主机本地服务]
                OLL[Ollama localhost:11434]
            end
        end
    end
    FE -->|HTTP :8080| APP
    APP -->|gRPC :50051| DC
    APP -->|PostgreSQL| PG
    APP -->|Redis| RD
    APP -->|本地存储| HOSTFS[(Windows 目录卷)]
    APP -.->|按需启用| MINIO
    APP -.->|按需启用| QD
    APP -.->|按需启用| ML
    APP -.->|按需启用| N4
    APP -.->|按需启用| SX
    APP -.->|按需启用| LF
    APP -->|HTTP| OLL
```

### 3.2 克隆项目

```bash
git clone https://github.com/Tencent/WeKnora.git
cd WeKnora
```

### 3.3 准备配置文件

```bash
# 复制环境变量模板
cp .env.example .env
# 复制配置目录
mkdir -p config
```

### 3.4 修改 .env 关键配置

用编辑器打开 `.env`，确保以下关键配置正确：

```ini
# ====== 必填：数据库 ======
DB_DRIVER=postgres
DB_HOST=postgres
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=WeKnora123!@#
DB_NAME=WeKnora

# ====== 必填：Redis ======
REDIS_ADDR=redis:6379
REDIS_PASSWORD=redis123!@#
STREAM_MANAGER_TYPE=redis

# ====== 必填：存储 ======
STORAGE_TYPE=local
LOCAL_STORAGE_BASE_DIR=/data/files

# ====== 必填：检索引擎（默认使用 ParadeDB/pgvector，无需额外向量库）======
RETRIEVE_DRIVER=postgres

# ====== 密钥（生产环境务必修改）======
JWT_SECRET=<openssl rand -hex 32>
SYSTEM_AES_KEY=<openssl rand -hex 16>

# ====== 端口（按需修改）======
APP_PORT=8080
FRONTEND_PORT=80

# ====== 模型配置（见 3.5 节）======
OLLAMA_BASE_URL=http://host.docker.internal:11434
```

> **Windows 注意**：`host.docker.internal` 是 Docker Desktop 提供的特殊 DNS，让容器访问宿主机服务。

### 3.5 配置 LLM（两个方案选一）

#### 方案 A：使用 Ollama 本地模型（推荐入门）

1. 安装 Ollama：https://ollama.com/download/windows
2. 启动 Ollama 并拉取模型：

```bash
# 拉取一个轻量对话模型
ollama pull qwen2.5:7b
# 拉取一个 embedding 模型
ollama pull nomic-embed-text
```

3. 确认 Ollama 在监听 `127.0.0.1:11434`（默认），`.env` 中 `OLLAMA_BASE_URL=http://host.docker.internal:11434` 即可。

#### 方案 B：使用云端 API（DeepSeek / 通义千问 / OpenAI 等）

在 `.env` 中配置：

```ini
# 示例：DeepSeek（OpenAI 兼容）
OPENAI_API_KEY=sk-your-key-here
LLM_BASE_URL=https://api.deepseek.com/v1
```

或在 WeKnora Web UI 的「设置 → 模型」页面手动添加模型供应商。

---

## 四、功能扩展路径

当最小化部署跑通后，可按以下优先级逐步添加功能：

### 4.1 扩展对象存储（替代本地存储）

本地存储适合测试，生产环境建议切换到对象存储：

```bash
# 启用 MinIO（内置对象存储）
docker compose --profile minio up -d

# 修改 .env
STORAGE_TYPE=minio
MINIO_ENDPOINT=minio:9000
MINIO_ACCESS_KEY_ID=minioadmin
MINIO_SECRET_ACCESS_KEY=minioadmin
MINIO_BUCKET_NAME=weknora
```

### 4.2 切换向量库（提升检索性能）

PostgreSQL + pgvector 适合小规模；大规模场景建议切换到专用向量库：

```bash
# 启用 Qdrant（推荐，轻量高效）
docker compose --profile qdrant up -d

# 修改 .env
RETRIEVE_DRIVER=qdrant
QDRANT_HOST=qdrant
QDRANT_PORT=6334
QDRANT_COLLECTION=weknora_embeddings
```

> 其他可选向量库：Milvus（`--profile milvus`）、Weaviate（`--profile weaviate`）、Apache Doris（`--profile doris`）。切换后**已有数据需重新索引**。

### 4.3 启用知识图谱（GraphRAG）

```bash
# 启用 Neo4j
docker compose --profile neo4j up -d

# 修改 .env
NEO4J_ENABLE=true
NEO4J_URI=bolt://neo4j:7687
NEO4J_USERNAME=neo4j
NEO4J_PASSWORD=password
```

### 4.4 启用联网搜索

```bash
# 启用 SearXNG（自托管元搜索引擎）
docker compose --profile searxng up -d

# 修改 .env
WEB_SEARCH_PROVIDER=searxng
SEARXNG_BASE_URL=http://searxng:8080
```

### 4.5 启用可观测性（Langfuse）

```bash
# 启用 Langfuse（复用已有的 postgres 和 redis）
docker compose --profile langfuse up -d

# 修改 .env
LANGFUSE_ENABLED=true
LANGFUSE_HOST=http://langfuse-web:3000
LANGFUSE_PUBLIC_KEY=pk-lf-xxx
LANGFUSE_SECRET_KEY=sk-lf-xxx
```

### 4.6 启用沙箱（Agent Skills）

```bash
# Docker 沙箱需要宿主机 docker.sock（注意安全风险）
# 修改 .env
WEKNORA_SANDBOX_DOCKER_ENABLED=true

# 取消注释 docker-compose.yml 中的 volume 挂载：
# - /var/run/docker.sock:/var/run/docker.sock
```

> **安全警告**：挂载 docker.sock 等同于赋予容器宿主机 root 权限，仅建议在隔离的测试环境中使用。

---

## 五、部署拓扑总结

### 5.1 最小化部署（必选组件）

```mermaid
graph TB
    WUI[Web UI :80] --> APP[Go App :8080]
    APP --> PG[(PostgreSQL ParadeDB)]
    APP --> RD[(Redis)]
    APP --> DOC[Docreader :50051 gRPC]
    APP --> OLL[Ollama localhost:11434]
    APP --> FS[本地文件系统 /data/files]

    style APP fill:#2196F3,color:#fff
    style PG fill:#9C27B0,color:#fff
    style RD fill:#F44336,color:#fff
```

**容器数**：5 个（frontend、app、docreader、postgres、redis）
**资源估算**：CPU 2核 + 内存 4GB（不含 Ollama）

### 5.2 完整部署（全功能）

```mermaid
graph TB
    subgraph 客户端
        WEB[Web]
        IM[IM]
        CLI[CLI]
        MCP[MCP工具]
    end

    subgraph 核心
        FE[frontend :80]
        APP[app :8080]
        DOC[docreader :50051]
    end

    subgraph 数据
        PG[(PostgreSQL)]
        RD[(Redis)]
        MINIO[(MinIO :9000)]
    end

    subgraph 可选
        QD[(Qdrant)]
        N4[(Neo4j)]
        SX[SearXNG]
        LF[Langfuse]
    end

    subgraph LLM
        OLL[Ollama]
        API[云端API]
    end

    WEB --> FE
    IM --> APP
    CLI --> APP
    MCP --> APP
    FE --> APP
    APP --> DOC
    APP --> PG
    APP --> RD
    APP --> MINIO
    APP --> QD
    APP --> N4
    APP --> SX
    APP --> LF
    APP --> OLL
    APP --> API
```

**容器数**：15+ 个
**资源估算**：CPU 4核 + 内存 8GB+

### 5.3 组件依赖关系表

| 组件 | 被谁依赖 | 依赖谁 | 是否必选 | Profile |
|------|---------|--------|---------|---------|
| frontend | 浏览器 | app | **是** | — |
| app | frontend, IM, CLI, MCP | postgres, redis, docreader, 存储 | **是** | — |
| docreader | app | — | **是** | — |
| postgres | app | — | **是** | — |
| redis | app, Asynq, Langfuse | — | **是** | — |
| minio | app（可选存储后端） | — | 否 | minio |
| qdrant | app（可选向量库） | — | 否 | qdrant |
| milvus | app（可选向量库） | — | 否 | milvus |
| neo4j | app（可选图谱） | — | 否 | neo4j |
| searxng | app（可选联网搜索） | — | 否 | searxng |
| langfuse | app（可选可观测） | postgres, redis, clickhouse, minio | 否 | langfuse |

---

## 七、附录：关键配置速查

### A. .env 必改项清单

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `DB_PASSWORD` | postgres123!@# | PostgreSQL 密码，生产务必改 |
| `REDIS_PASSWORD` | redis123!@# | Redis 密码，生产务必改 |
| `JWT_SECRET` | （空） | 随机生成，启动时自动创建 |
| `SYSTEM_AES_KEY` | （空） | 32字节，加密敏感字段 |
| `OLLAMA_BASE_URL` | http://host.docker.internal:11434 | Ollama 地址 |

### B. docker-compose profile 速查

```bash
# 启动最小化（默认，不含 profile）
docker compose up -d

# 启用对象存储
docker compose --profile minio up -d

# 启用 Qdrant 向量库
docker compose --profile qdrant up -d

# 启用全部可选组件
docker compose --profile full up -d

# 启用 Langfuse 可观测
docker compose --profile langfuse up -d

# 组合多个 profile
docker compose --profile minio --profile qdrant --profile langfuse up -d
```

---

*文档生成时间：2026-10-21*
*对应版本：v0.8.3*
