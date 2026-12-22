# WeKnora Docker Compose 全量说明

> 对 `docker-compose.yml` 的完整解析，覆盖所有服务、依赖关系、环境变量及部署配置。

---

## 一、文件结构概览

```yaml
services:
  # 核心服务（默认启动）
  frontend        # Vue3 SPA + Nginx
  app            # Go 主应用
  docreader      # Python 文档解析服务
  postgres       # ParadeDB (PostgreSQL + pgvector + BM25)
  redis          # 任务队列 + 缓存
  minio          # 对象存储（可选）
  neo4j          # 知识图谱（可选）

  # 向量检索引擎（按 profile 选择）
  qdrant         # Rust 向量库
  milvus         # 分布式向量搜索
  weaviate       # GraphQL over vector
  doris-fe / doris-be  # Apache Doris OLAP

  # 辅助服务
  searxng        # 网页搜索聚合器
  odl-hybrid     # Docling PDF 解析
  dex            # OIDC 身份提供商
  sandbox        # 代码执行沙箱
  mcp            # MCP 协议服务端

  # Langfuse 可观测栈
  langfuse-db-init / langfuse-web / langfuse-worker / langfuse-clickhouse / langfuse-minio

networks:
  WeKnora-network  # bridge 网络，所有服务共享

volumes:           # 19 个持久化卷
```

---

## 二、核心服务详解

### 2.1 frontend — 前端界面

| 属性 | 值 |
|------|-----|
| 镜像 | `wechatopenai/weknora-ui:${WEKNORA_VERSION:-latest}` |
| 容器名 | `WeKnora-frontend` |
| 端口 | `${FRONTEND_PORT:-80}:80` → 宿主机 80 映射到容器 80 |
| 构建上下文 | `./frontend` |

**功能**: Vue3 SPA + Nginx 反代，静态资源服务器。

**环境变量**:
| 变量 | 默认值 | 作用 |
|------|--------|------|
| `MAX_FILE_SIZE_MB` | 50 | 文件上传大小限制 (MB) |
| `MAX_SKILL_BUNDLE_SIZE_MB` | 256 | Skill 包下载上限 |
| `DEFAULT_LOCALE` | 空 | 默认语言（zh-CN/en-US） |
| `APP_HOST` | app | 后端服务名（Docker 内网 DNS） |
| `APP_PORT` | 8080 | 后端监听端口 |
| `APP_SCHEME` | http | 后端协议 |

**依赖关系**:
```yaml
depends_on:
  app:
    condition: service_healthy  # 等待 app 健康检查通过才启动
```

**关键设计**: 多阶段构建，Host 无需安装 npm；`NPM_REGISTRY` 可指定国内镜像源。

---

### 2.2 app — Go 主应用服务

| 属性 | 值 |
|------|-----|
| 镜像 | `wechatopenai/weknora-app:${WEKNORA_VERSION:-latest}` |
| 容器名 | `WeKnora-app` |
| 端口 | `${APP_PORT:-8080}:8080` → HTTP API |
| 构建上下文 | `.` (项目根目录) |
| 健康检查 | `curl -f http://localhost:8080/health` |

**挂载卷**:
| 宿主机路径 | 容器路径 | 用途 |
|-----------|---------|------|
| `data-files` | `/data/files` | 本地文件存储 |
| `docreader-tmp` | `/tmp/docreader:ro` | DocReader 临时目录（只读） |
| `./config/config.yaml` | `/app/config/config.yaml` | 主配置文件 |
| `./config/builtin_models.yaml` | `/app/config/builtin_models.yaml:ro` | 内置模型配置（可选） |
| `./config/models.json` | `/app/config/models.json:ro` | 模型目录覆盖（可选） |

**关键环境变量分类**:

#### 日志配置
| 变量 | 默认值 | 说明 |
|------|--------|------|
| `LOG_LEVEL` | debug | 日志级别 (debug/info/warn/error) |
| `LOG_PATH` | 空 | 日志文件路径，留空仅 stdout |
| `LLM_DEBUG_LOG` | false | 是否输出 LLM 调试日志 |

#### 运行时基础
| 变量 | 默认值 | 说明 |
|------|--------|------|
| `GIN_MODE` | release | Gin 框架模式 (debug/release) |
| `TZ` | Asia/Shanghai | 时区 |
| `WEKNORA_LANGUAGE` | 空 | 文档处理语言 (zh-CN/en-US) |
| `AUTO_MIGRATE` | true | 启动时自动执行 DB 迁移 |
| `JWT_SECRET` | 空 | **必须设置**，用于签发 JWT |

#### 数据库连接
| 变量 | 默认值 | 说明 |
|------|--------|------|
| `DB_DRIVER` | postgres | 数据库驱动 (postgres/sqlite) |
| `DB_HOST` | postgres | 数据库主机名 |
| `DB_PORT` | 5432 | 数据库端口 |
| `DB_USER` | 空 | 数据库用户 |
| `DB_PASSWORD` | 空 | 数据库密码 |
| `DB_NAME` | 空 | 数据库名 |

#### 向量检索引擎
| 变量 | 默认值 | 说明 |
|------|--------|------|
| `RETRIEVE_DRIVER` | postgres | 主检索引擎 (postgres/qdrant/milvus/weaviate/doris/...) |
| `QDRANT_HOST` | qdrant | Qdrant 主机 |
| `QDRANT_PORT` | 6334 | Qdrant REST 端口 |
| `MILVUS_ADDRESS` | milvus:19530 | Milvus 地址 |
| `ELASTICSEARCH_ADDR` | 空 | Elasticsearch 地址 |
| `OPENSEARCH_ADDR` | 空 | OpenSearch 地址 |

#### 对象存储
支持多种 S3 兼容存储，通过 `STORAGE_TYPE` 切换：
| 变量前缀 | 适用场景 |
|---------|---------|
| `MINIO_*` | 本地 MinIO |
| `COS_*` | 腾讯云 COS |
| `TOS_*` | 火山引擎 TOS |
| `S3_*` | AWS S3 |
| `OBS_*` | 华为云 OBS |
| `OSS_*` | 阿里云 OSS |

#### 异步任务并发
| 变量 | 默认值 | 说明 |
|------|--------|------|
| `WEKNORA_ASYNQ_CORE_CONCURRENCY` | 8 | 核心任务并发数 |
| `WEKNORA_ASYNQ_ENRICHMENT_CONCURRENCY` | 12 | 增强任务并发数 |
| `WEKNORA_ASYNQ_MAINTENANCE_CONCURRENCY` | 4 | 维护任务并发数 |
| `WEKNORA_MODEL_MAX_CONCURRENCY` | 32 | LLM 调用最大并发 |

**依赖关系**:
```yaml
depends_on:
  redis:
    condition: service_started
  postgres:
    condition: service_healthy
  docreader:
    condition: service_healthy
```

**特殊配置**:
```yaml
extra_hosts:
  - "host.docker.internal:host-gateway"  # 允许访问宿主机（Ollama 等）
```

---

### 2.3 docreader — Python 文档解析服务

| 属性 | 值 |
|------|-----|
| 镜像 | `wechatopenai/weknora-docreader:${WEKNORA_VERSION:-latest}` |
| 容器名 | `WeKnora-docreader` |
| 暴露端口 | `50051` (gRPC, 不对外映射) |
| 健康检查 | `grpc_health_probe -addr=localhost:50051` |

**功能**: 将 PDF/Word/PPT/图片等转换为 Markdown，通过 gRPC 提供给 app 调用。

**支持的解析引擎**:
- `simpleEngine`: md/txt/csv/json/图片/音频（Go 原生，零依赖）
- `anydocEngine`: docx/pptx/xlsx（CGO 进程内转换）
- `builtinEngine`: pdf/全部 Office 格式（Python DocReader，功能最全）
- `mineruEngine`: pdf/图片/doc（自托管 MinerU 服务）
- `paddleocr_vl`: pdf/图片（自托管 PaddleOCR-VL）

**关键参数**:
| 变量 | 默认值 | 说明 |
|------|--------|------|
| `DOCREADER_GRPC_MAX_WORKERS` | 4 | gRPC 最大工作线程 |
| `DOCREADER_GRPC_PORT` | 50051 | gRPC 监听端口 |
| `GRPC_TLS_ENABLED` | false | 是否启用 TLS |
| `DOCREADER_ODL_HYBRID` | off | 是否启用 Docling hybrid |
| `DOCREADER_PDF_RENDER_DPI` | 200 | PDF 渲染 DPI |

**OpenDataLoader 集成**:
```bash
DOCREADER_ODL_HYBRID=docling-fast  # 启用 Docling
DOCREADER_ODL_HYBRID_URL=http://odl-hybrid:5002  # hybrid 服务地址
```

---

### 2.4 postgres — 主数据库

| 属性 | 值 |
|------|-----|
| 镜像 | `paradedb/paradedb:v0.25.11-pg17` |
| 容器名 | `WeKnora-postgres` |
| 数据卷 | `postgres-data:/var/lib/postgresql/data` |
| 健康检查 | `pg_isready -U ${DB_USER} -d ${DB_NAME}` |

**ParadeDB 是什么?**
ParadeDB 是基于 PostgreSQL 17 的企业级搜索引擎发行版，预装以下扩展：
- `vector` (pgvector): HNSW/IVFFlat 向量索引
- `pg_search` (ParadeDB): BM25 全文搜索
- `pg_trgm`: 模糊匹配

**为什么选 ParadeDB?**
一个数据库同时满足：
1. 结构化数据存储（业务表）
2. 向量相似度检索（pgvector HNSW）
3. 关键词全文检索（BM25/ParadeDB）
4. 地理空间查询（postgis，可选）

**初始化迁移**: 启动时自动执行 SQL migrations，创建表结构和索引。

---

### 2.5 redis — 任务队列与缓存

| 属性 | 值 |
|------|-----|
| 镜像 | `redis:7.0-alpine` |
| 容器名 | `WeKnora-redis` |
| 命令 | `redis-server --appendonly yes --requirepass ${REDIS_PASSWORD}` |

**用途**:
1. **Asynq 任务队列**: 异步文档处理、定时同步
2. **缓存**: 会话、RBAC 权限缓存
3. **Pub/Sub**: HITL 审批通知、IM 消息推送
4. **分布式锁**: 多副本协调

**关键配置**:
| 变量 | 默认值 | 说明 |
|------|--------|------|
| `REDIS_PASSWORD` | 空 | Redis 认证密码 |
| `REDIS_DB` | 0 | 逻辑数据库编号 |
| `WEKNORA_REDIS_NAMESPACE` | 空 | 多租户命名空间隔离 |

---

### 2.6 minio — 对象存储

| 属性 | 值 |
|------|-----|
| 镜像 | `pgsty/minio:RELEASE.2026-08-04T00-00-00Z` |
| 容器名 | `WeKnora-minio` |
| 端口 | `9000` (API) / `9001` (Console) |
| Profile | `minio` / `full` |

**功能**: 存储用户上传的文件、图片资产、文档解析中间产物。

**访问方式**:
- API: `http://minio:9000` (容器间)
- Console: `http://localhost:9001` (浏览器管理界面)

**凭证**:
| 变量 | 默认值 |
|------|--------|
| `MINIO_ROOT_USER` | minioadmin |
| `MINIO_ROOT_PASSWORD` | minioadmin |

---

### 2.7 neo4j — 知识图谱

| 属性 | 值 |
|------|-----|
| 镜像 | `neo4j:2025.10.1` |
| 容器名 | `WeKnora-neo4j` |
| 端口 | `7474` (HTTP) / `7687` (Bolt) |
| Profile | `neo4j` / `full` |

**功能**: 存储从文档中提取的实体和关系三元组，支持图谱搜索。

**APOC 插件**: 启用文件读写和图算法能力。

---

## 三、向量检索引擎（备选）

所有向量引擎实现统一接口 `RetrieveEngine`，上层无感知切换。

### 3.1 qdrant

| 属性 | 值 |
|------|-----|
| 镜像 | `qdrant/qdrant:v1.16.2` |
| 端口 | `6333` (REST) / `6334` (gRPC) |
| Profile | `qdrant` / `full` |

**特点**: Rust 编写，高性能，支持 filter 过滤、payload 存储。

### 3.2 milvus

| 属性 | 值 |
|------|-----|
| 镜像 | `milvusdb/milvus:v2.6.11` |
| 端口 | `19530` (gRPC) / `9091` (Health) |
| Profile | `milvus` |

**特点**: 分布式架构，支持 GPU 加速、多种索引类型（HNSW/IVF/PQ）。

**注意**: 需要设置 `security_opt: [seccomp:unconfined]`。

### 3.3 weaviate

| 属性 | 值 |
|------|-----|
| 镜像 | `semitechnologies/weaviate:1.28.4` |
| 端口 | `9035` (HTTP) / `50052` (gRPC) |
| Profile | `weaviate` |

**特点**: GraphQL API，模块化架构，支持向量+元数据联合查询。

### 3.4 doris (FE + BE)

| 服务 | 镜像 | 端口 |
|------|------|------|
| `doris-fe` | `apache/doris:fe-4.1.0` | `8030` (HTTP) / `9030` (MySQL) |
| `doris-be` | `apache/doris:be-4.1.0` | `8040` |
| Profile | `doris` |

**特点**: Apache Doris 是 MPP 分析型数据库，支持 HNSW ANN 索引和 Stream Load 增量更新。

---

## 四、辅助服务

### 4.1 searxng — 网页搜索聚合

| 属性 | 值 |
|------|-----|
| 镜像 | `searxng/searxng:latest` |
| 端口 | `${SEARXNG_PORT:-8888}:8080` |
| Profile | `searxng` / `full` |

**功能**: 自建搜索引擎聚合器，提供联网搜索能力给 Agent 使用。

**安全提示**: 默认绑定 `127.0.0.1`，公网暴露需轮换 `SEARXNG_SECRET`。

### 4.2 odl-hybrid — Docling PDF 解析

| 属性 | 值 |
|------|-----|
| 镜像 | `weknora-odl-hybrid:local` (本地构建) |
| 端口 | `5002` (内部) |
| Profile | `odl-hybrid` |

**功能**: IBM Docling 引擎，专门处理复杂排版 PDF（表格、公式、图表）。

**构建要求**: 需要从源码构建，不发布到 Docker Hub。

### 4.3 dex — OIDC 身份提供商

| 属性 | 值 |
|------|-----|
| 镜像 | `dexidp/dex:latest` |
| 端口 | `5556` |
| Profile | `dex` / `full` |

**功能**: 本地开发用 OIDC provider，模拟企业微信/Okta/Azure AD 等外部身份源。

**配置**: 挂载 `./misc/dex-config.yaml`，内存存储，重启清空。

### 4.4 sandbox — 代码执行沙箱

| 属性 | 值 |
|------|-----|
| 镜像 | `wechatopenai/weknora-sandbox:${WEKNORA_VERSION:-latest}` |
| Profile | `full` |

**功能**: 为 Agent 提供安全的代码执行环境（Python/Node.js）。

**注意**: 非常驻服务，按需创建容器，默认关闭。

### 4.5 mcp — MCP 协议服务端

| 属性 | 值 |
|------|-----|
| 镜像 | 本地构建 `./mcp-server` |
| 端口 | `${MCP_PORT:-8082}:8000` |
| Profile | `full` |

**功能**: 对外暴露 MCP 协议端点，让外部 Agent 可以调用 WeKnora 能力。

---

## 五、Langfuse 可观测栈

通过 `--profile langfuse` 启用，复用已有 postgres 和 redis。

| 服务 | 镜像 | 端口 | 功能 |
|------|------|------|------|
| `langfuse-db-init` | `paradedb/paradedb:v0.25.11-pg17` | - | 一次性初始化脚本 |
| `langfuse-web` | `langfuse/langfuse:3` | `3000` | Web UI |
| `langfuse-worker` | `langfuse/langfuse-worker:3` | - | 异步 worker |
| `langfuse-clickhouse` | `clickhouse/clickhouse-server:24.8` | `8123` | OLAP 指标存储 |
| `langfuse-minio` | `pgsty/minio` | `9100` / `9101` | 媒体文件存储 |

**启动后步骤**:
1. 访问 `http://localhost:3000` 注册管理员
2. 在 Settings → API Keys 生成密钥
3. 配置 `.env`:
   ```bash
   LANGFUSE_HOST=http://langfuse-web:3000
   LANGFUSE_PUBLIC_KEY=pk-lf-xxx
   LANGFUSE_SECRET_KEY=sk-lf-xxx
   ```
4. 重启 app 容器生效

---

## 六、网络与存储

### 6.1 网络

```yaml
networks:
  WeKnora-network:
    driver: bridge
```

所有服务加入同一 bridge 网络，支持 DNS 服务发现（如 `postgres`、`redis`）。

### 6.2 数据卷

| 卷名 | 用途 |
|------|------|
| `postgres-data` | ParadeDB 数据 |
| `data-files` | 用户上传文件 |
| `docreader-tmp` | DocReader 临时目录 |
| `minio_data` | MinIO 对象存储 |
| `neo4j-data` | Neo4j 图数据 |
| `qdrant_data` | Qdrant 向量数据 |
| `milvus_data` | Milvus 向量数据 |
| `weaviate_data` | Weaviate 向量数据 |
| `doris_fe_meta/log` | Doris FE 元数据 |
| `doris_be_storage/log` | Doris BE 数据 |
| `langfuse_clickhouse_data/logs` | ClickHouse 数据 |
| `langfuse_minio_data` | Langfuse 媒体文件 |
| `searxng_config` | SearXNG 配置 |

---

## 七、Profile 组合推荐

| 场景 | 命令 |
|------|------|
| 最小化开发 | `docker compose up -d` |
| 完整功能（含可选组件） | `docker compose --profile full up -d` |
| 使用 Qdrant | `docker compose --profile qdrant up -d` |
| 使用 Doris | `docker compose --profile doris up -d` |
| 启用 Langfuse | `docker compose --profile langfuse up -d` |
| 本地调试 OIDC | `docker compose --profile dex up -d` |
| 全部组件 | `docker compose --profile full --profile langfuse up -d` |

---

## 八、关键配置流程

```
1. 复制 .env.example → .env
2. 修改必要参数:
   - DB_USER / DB_PASSWORD
   - JWT_SECRET (必须随机生成)
   - SYSTEM_AES_KEY (32字节 AES 密钥)
   - REDIS_PASSWORD
   
3. 按需选择向量引擎:
   - 默认 ParadeDB (不用额外服务)
   - Qdrant: docker compose --profile qdrant up -d
   - Milvus: docker compose --profile milvus up -d

4. 按需选择存储后端:
   - 默认 local (挂载 data-files)
   - MinIO: docker compose --profile minio up -d

5. 启动:
   docker compose up -d
```

---

## 九、架构依赖图

```
┌─────────────────────────────────────────────────────────────┐
│                        frontend                              │
│                    (port 80/443)                            │
└───────────────────────────┬─────────────────────────────────┘
                            │ HTTP
┌───────────────────────────▼─────────────────────────────────┐
│                           app                                 │
│  ┌─────────────┐  ┌──────────┐  ┌─────────────────────┐    │
│  │  ParadeDB   │  │  Redis   │  │  Object Storage     │    │
│  │ (PG+HNSW)   │  │(Asynq)   │  │  (MinIO/S3/COS...)  │    │
│  └─────────────┘  └──────────┘  └─────────────────────┘    │
│         │              │                     │               │
│         │    ┌─────────┴──────────────────────┤               │
│         │    │                                 │               │
│    ┌────▼────┐  ┌──────────┐  ┌──────────┐  ┌─▼─────────┐    │
│    │ docreader│  │ qdrant   │  │ milvus   │  │ neo4j     │    │
│    │ (gRPC)  │  │ (可选)   │  │ (可选)   │  │ (可选)    │    │
│    └─────────┘  └──────────┘  └──────────┘  └──────────┘    │
└─────────────────────────────────────────────────────────────┘
```

---

## 十、故障排查要点

| 问题 | 可能原因 | 解决 |
|------|---------|------|
| app 启动失败 | DB 未就绪 | `docker compose logs postgres` |
| 文档解析超时 | DocReader 负载高 | 调大 `DOCREADER_GRPC_MAX_WORKERS` |
| 向量搜索慢 | HNSW ef_search 太小 | 调大 `hnsw.ef_search` GUC |
| 文件上传失败 | MinIO 未启动 | `docker compose --profile minio up -d` |
| OIDC 登录报错 | Dex 未运行 | `docker compose --profile dex up -d` |

---

*文档生成时间: 2026-11-19*
