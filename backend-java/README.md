# GeoMine3D Java 后端（W1）

本模块是 `backend-java/`，按 `docs/java-backend/BREAKDOWN.md` 与《方案》第五章实现。
W1 交付范围：**骨架与启动、Flyway 基础迁移、JWT + RBAC、项目/版本/资产 CRUD 与文件读取**。
现有 Python 后端与前端代码未改动，Python 后端继续作为核验参照。

> 数据库只保存真实工程坐标；`display_z_scale`（正式包 20）仅是显示属性，
> 不参与几何计算、分析 DTO 或缓存键。这一约定在 W3/W4 的几何实现中同样适用。

---

## 1. 技术栈

| 层 | 选型 |
|---|---|
| 语言 / 框架 | Java 21、Spring Boot 3.3.5 |
| 持久化 | MyBatis-Plus 3.5.7、MySQL 8、Flyway 10（`flyway-mysql`） |
| 认证 | Spring Security + JJWT 0.12.6（HS256，24h，不续期） |
| 对象存储 | MinIO 8.5.12，内容寻址 `sha256/<前两位>/<64位十六进制>` |
| 可观测 | Actuator liveness/readiness、traceId（Filter + MDC）、springdoc OpenAPI |
| 测试 | JUnit 5、Testcontainers 1.21.4（MySQL 8）、MockMvc |

---

## 2. 快速开始

### 2.1 一键启动依赖

```bash
cd backend-java
docker compose up -d          # MySQL 8 :3306 / Redis 7 :6379 / MinIO :9000（控制台 :9001）
docker compose ps             # 三个容器应为 healthy
```

> 说明：正式环境请使用官方 `minio/minio` 镜像；本机 Docker Hub 已无法拉取该仓库，
> Compose 改用同源 MinIO 发行版的社区镜像 `elestio/minio`（MinIO RELEASE 2025-09-07），
> 应用使用标准 MinIO Java SDK，镜像替换不影响代码。

需要全栈容器化时：

```bash
docker compose --profile app up -d --build
```

### 2.2 启动应用

```bash
export JWT_SECRET='please-change-me-at-least-32-bytes-long-secret'
export ADMIN_PASSWORD='ChangeMe@123'
mvn spring-boot:run
```

默认地址 `http://localhost:8080`：

- Swagger UI：`http://localhost:8080/swagger-ui.html`
- OpenAPI JSON：`http://localhost:8080/v3/api-docs`
- 存活探针：`GET /actuator/health/liveness`
- 就绪探针：`GET /actuator/health/readiness`（MySQL + Redis + Flyway + MinIO 桶）

首次启动会由 `AdminBootstrapRunner` 按 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 创建 ADMIN；
同名账户已存在时不会重置密码或提权。

### 2.3 测试

```bash
mvn test
```

- 单元测试无需 Docker。
- Testcontainers 测试需要 Docker。Windows + Docker Desktop 若报
  “Could not find a valid Docker environment”，请把当前 Docker context 的 npipe 传给 Maven：

  ```bash
  DOCKER_HOST='npipe:////./pipe/dockerDesktopLinuxEngine' mvn test
  ```

- 契约测试使用内存对象存储（`app.object-store.type=memory`），不依赖 MinIO 容器；
  MySQL 始终使用 Testcontainers，符合 W1 验收要求。

---

## 3. 配置项

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `SERVER_PORT` | `8080` | 应用 HTTP 端口（本地可用 `SERVER_PORT=18080` 避开占用） |
| `APP_PORT` | `8080` | `docker compose --profile app` 时映射到宿主机的端口 |
| `DB_URL` | `jdbc:mysql://localhost:3306/geomine3d?...serverTimezone=UTC` | MySQL 连接 |
| `DB_USERNAME` / `DB_PASSWORD` | `geomine3d` / `geomine3d` | 数据库账号 |
| `REDIS_HOST` / `REDIS_PORT` | `localhost` / `6379` | Redis（W1 仅健康探针） |
| `MINIO_ENDPOINT` | `http://localhost:9000` | MinIO 地址 |
| `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` | `minioadmin` / `minioadmin` | MinIO 凭据 |
| `MINIO_BUCKET` | `geomine3d` | 桶名，首次使用时惰性创建 |
| `JWT_SECRET` | 开发默认值 | **生产必须覆盖**，至少 32 字节 |
| `ADMIN_BOOTSTRAP_ENABLED` | `true` | 是否创建初始 ADMIN |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / `Admin@12345` | 初始 ADMIN；密码至少 8 位 |
| `OBJECT_STORE_TYPE` | `minio` | `minio` 或 `memory`（测试） |

> 生产环境请务必替换 `JWT_SECRET` 与 `ADMIN_PASSWORD`，并通过密钥管理系统注入。

---

## 4. 包结构（BREAKDOWN §4）

```text
backend-java/
  src/main/java/com/geomine3d/
    api/
      auth/ project/ version/ asset/          # Controller + HTTP DTO
      common/                                 # 响应包装、错误映射、traceId、OpenAPI、If-Match
    domain/
      common/                                 # 错误码、领域异常、校验、分页
      identity/                               # AppUser/Role/Permission、登录与账户用例
      project/ model/                         # 项目、版本、资产领域对象与用例
      port/                                   # 仓储、对象存储、事务、JWT 签发端口
    geometry/                                 # W3/W4 几何算法（W1 仅建立坐标约定说明）
    infra/
      persistence/                            # MyBatis-Plus DO、Mapper、仓储适配、UTC 时间
      objectstore/                            # MinIO 与内存实现
      security/                               # JWT 过滤器、Security 配置、权限判定、ADMIN 初始化
      config/                                 # 配置属性、时钟、MyBatis-Plus、健康指标
  src/main/resources/db/migration/            # Flyway 迁移
  src/test/                                   # 单元 + Testcontainers + HTTP 契约测试
```

依赖方向：`api → domain`，`infra → domain`（实现端口），`domain → geometry`（后续里程碑）。
HTTP DTO 与持久化 DO 相互独立。

---

## 5. Flyway 迁移清单

| 版本 | 文件 | 内容 |
|---|---|---|
| V1 | `V1__core_schema.sql` | `app_users`、`file_blobs`、`projects`、`model_versions`、`model_assets`、`boreholes`、`borehole_segments`、`version_publications`、`section_bookmarks` |
| V2 | `V2__phase1_tables.sql` | `import_runs`（W2-01）、`section_results` / `section_jobs`（W7-02）、`audit_events`（W2-04） |

- 空库启动自动迁移；重启只校验，不重复应用（`flyway_schema_history`）。
- V1 中的 `projects.active_version_id` 复合外键在 `model_versions` 建表后通过 `ALTER TABLE` 添加。
- 已提交的迁移文件不可修改；后续字段变更追加新版本（P1 表在对应工作项启动时按需演进）。

---

## 6. 接口清单

成功实体统一为 `{data}`，列表为 `{data, meta:{page,pageSize,total}}`；`204` 无响应体。
错误统一为：

```json
{"code":"NOT_FOUND","message":"项目不存在","details":[],"traceId":"46d62f43ca5b4c73a497e2067a809f38"}
```

响应头同时返回 `X-Trace-Id`，日志 pattern 使用同一 `%X{traceId}`。

### 6.1 认证与账户

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/v1/auth/login` | 公开 | `{username,password}` → `{data:{accessToken,tokenType,expiresInSeconds,user}}` |
| GET | `/api/v1/auth/me` | 登录 | 当前账户 |
| GET | `/api/v1/users` | ADMIN | 账户列表 |
| POST | `/api/v1/users` | ADMIN | 新建账户（VIEWER/EDITOR/ADMIN） |
| PATCH | `/api/v1/users/{id}` | ADMIN | 改角色/启停用/重置密码 |

### 6.2 项目与版本

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/v1/projects` | 登录 | 分页；`includeArchived` 默认 false |
| POST | `/api/v1/projects` | EDITOR/ADMIN | `{name,description?,crsKey}` → 201 |
| GET | `/api/v1/projects/{p}` | 登录 | 项目详情（归档项目仍可读） |
| PATCH | `/api/v1/projects/{p}` | EDITOR/ADMIN | `{name?,description?,expectedRevision}` |
| DELETE | `/api/v1/projects/{p}` | EDITOR/ADMIN | 归档；`If-Match: "修订号"` → 204 |
| GET | `/api/v1/projects/{p}/versions` | 登录 | 版本列表（版本号倒序） |
| GET | `/api/v1/projects/{p}/versions/{v}` | 登录 | 版本详情 |
| POST | `/api/v1/projects/{p}/versions` | EDITOR/ADMIN | 创建草稿 `{label}` → 201 |

### 6.3 资产与文件

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/v1/projects/{p}/versions/{v}/assets` | 登录 | 按 `layerIndex` 升序 |
| GET | `.../assets/{a}` | 登录 | 资产详情 |
| POST | `.../assets` | EDITOR/ADMIN | multipart：`metadata` + `renderGlb` + `shellGlb` + `vtu?` |
| PATCH | `.../assets/{a}` | EDITOR/ADMIN | multipart；metadata/文件均可选 |
| DELETE | `.../assets/{a}` | EDITOR/ADMIN | 204；按引用回收 blob |
| GET | `.../assets/{a}/file?variant=render\|shell\|vtu` | 登录 | 二进制流；`ETag` 为内容 SHA-256 |

上传示例：

```bash
curl -X POST "http://localhost:8080/api/v1/projects/1/versions/1/assets" \
  -H "Authorization: Bearer $TOKEN" \
  -F 'metadata={"code":"L01","layerIndex":1,"name":"风积砂层","kind":"layer","colorHex":"#aabbcc"};type=application/json' \
  -F 'renderGlb=@L01.glb;type=model/gltf-binary' \
  -F 'shellGlb=@L01_shell.glb;type=model/gltf-binary' \
  -F 'vtu=@L01.vtu;type=application/octet-stream'
```

> Windows Git Bash 的 curl 对 `;type=` 与盘符路径的组合存在兼容问题；以上示例在 Linux/macOS/WSL
> 可直接执行，Windows 下可用 Python `requests` 或 WSL 复现。同一链路已由 MockMvc 契约测试覆盖。

下载示例：

```bash
curl -i "http://localhost:8080/api/v1/projects/1/versions/1/assets/1/file?variant=render" \
  -H "Authorization: Bearer $TOKEN"
# HTTP/1.1 200
# ETag: "c3ab8f..."
# Content-Type: model/gltf-binary
```

### 6.4 健康与文档

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/actuator/health/liveness` | 进程存活，200 UP |
| GET | `/actuator/health/readiness` | MySQL、Redis、Flyway 无待应用迁移、MinIO 桶可用；任一不满足返回 503 DOWN |
| GET | `/v3/api-docs` / `/swagger-ui.html` | OpenAPI / Swagger UI |

---

## 7. RBAC（Q08 决策）

| 权限点 | ADMIN | EDITOR | VIEWER |
|---|:---:|:---:|:---:|
| 读项目/版本/资产/文件 | ✓ | ✓ | ✓ |
| 项目与草稿编辑、资产写 | ✓ | ✓ | — |
| 导入 / 发布 / 回滚 / 书签（W2/W6 接口） | ✓ | ✓ | — |
| 账户管理 | ✓ | — | — |

- 角色到权限的映射集中在 `domain/identity/Role`；接口用
  `@PreAuthorize("@authz.has('ASSET_WRITE')")` 声明所需权限点。
- JWT 每次请求都会回查账户状态，禁用账号后旧令牌立即失效。
- 过期、错误签名、禁用账号、权限不足、跨项目 ID 均有测试覆盖。

---

## 8. 关键实现说明

1. **traceId 贯穿**：`TraceIdFilter`（最高优先级）接收或生成 `X-Trace-Id`，写入 MDC 与响应头；
   日志、错误响应、401/403 都由同一 ID 定位。
2. **内容寻址**：文件先流式落临时文件并计算 SHA-256，再写 MinIO 与 `file_blobs`；
   同一份字节在多个资产间共享同一对象。12-04 正式包的 render/shell 逐字节相同，
   `Asset.sharedGeometry=true` 会如实返回。
3. **草稿可写、READY 不可变**：资产写操作只允许 DRAFT 版本；READY 返回 `409 VERSION_IMMUTABLE`。
4. **删除按引用回收**：删除草稿资产时统计 `model_assets` 三轨与 `model_versions` 三个快照哈希的引用，
   仅当引用为 0 时删除 `file_blobs` 与 MinIO 对象；共享对象保留。
5. **乐观并发**：项目 PATCH 必须带 `expectedRevision`，归档用 `If-Match`；
   创建版本也会自增项目 revision。
6. **跨项目/跨版本**：所有嵌套路由都按 `(project_id, version_id)`、`(version_id, asset_id)` 查询，
   不匹配统一返回 `404 NOT_FOUND`，不泄露资源是否存在。
7. **坐标**：数据库/接口只用真实工程坐标；`displayZScale` 只是显示属性。

### 8.1 与 BREAKDOWN 契约的补充说明

- 登录成功响应按 §2.1 的统一约定包在 `{data}` 中。
- `Project` 额外返回 `archivedAt`；归档项目 `GET` 仍可读，列表默认排除，`includeArchived=true` 包含。
- 新增两个 409 错误码：`ASSET_CONFLICT`（资产编码/层序冲突）、`PROJECT_ARCHIVED`（归档项目写操作）。
- 资产 PATCH 不支持清空已登记 VTU；若后续需要，请在 W2 资产契约中确认。
- “跨项目”指嵌套资源归属校验（project → version → asset 必须同链）；DDL 没有用户级项目 owner 字段，
  因此不是按用户隔离项目。
- `colorHex` 统一归一化为小写。

---

## 9. 测试覆盖摘要

| 测试类 | 覆盖 |
|---|---|
| `JwtServiceTest` | 签发/解析、24h、过期、错误签名、弱密钥 |
| `RolePermissionTest` | ADMIN/EDITOR/VIEWER 权限矩阵 |
| `SchemaHealthIndicatorTest` | Flyway 无迁移/待迁移 → DOWN；正常 → UP |
| `FlywayMigrationTest` | 空库迁移 2 个版本、重启不重复、validate、13 张表齐全 |
| `SchemaConstraintTest` | 用户名唯一、项目归属复合外键、版本/资产唯一、READY CHECK、钻孔 CHECK/FK |
| `AuthApiTest` | 登录、`/me`、错误密码、过期/错误签名、禁用账号、VIEWER 只读、ADMIN 账户管理、traceId 透传 |
| `ProjectApiTest` | 项目 CRUD、修订号冲突、归档、草稿版本编号、跨项目 404 |
| `AssetApiTest` | 资产 CRUD、multipart 校验、文件下载/ETag、内容寻址共享、删除回收、READY 不可变、跨项目 404、VIEWER 权限 |
| `HealthApiTest` | liveness/readiness 及 db/schema/objectStore 组件 |

---

## 10. 已知限制与后续衔接

- W1 不包含导入、发布/回滚、剖面、钻孔、书签接口；对应表已建，权限点已就位。
- 资产上传暂未做 GLB 结构校验，W2-01 会复用最小 GLB 解析器补齐。
- 未实现首登强制改密、最后一个 ADMIN 保护、账户删除（仅启停用）。
- 上传大小限制目前为 512MB/2GB（`spring.servlet.multipart`），W2 按 BREAKDOWN §2.4 收紧并改为流式暂存。
- MinIO 孤儿对象在主流程中不产生（先写对象后写 DB 的顺序下，DB 失败会留下孤儿）；
  W2 的引用检查/在途上传保护与回收任务会统一处理。
