# GeoMine3D Java 后端 W1 验收报告

日期：2026-12-09
分支：`xinao-seven/java-backend-w1`（9 个本地提交，未 push）
范围：W1-01 骨架与启动、W1-02 基础迁移、W1-03 登录与授权、W1-04 项目与资产 CRUD

---

## 0. 结论

W1-01～W1-04 全部实现并通过测试与实机验证。新增 `backend-java/` 模块，未改动现有
Python 后端与前端。`mvn test` 共 45 个测试全部通过（BUILD SUCCESS）。

---

## 1. Compose 一键启动验证

命令与结果：

```text
$ docker compose up -d --wait
 Container geomine3d-java-mysql Started
 Container geomine3d-java-redis Started
 Container geomine3d-java-minio Started
 Container geomine3d-java-redis Healthy
 Container geomine3d-java-minio Healthy
 Container geomine3d-java-mysql Healthy

$ docker compose ps
geomine3d-java-minio   elestio/minio:latest   Up (healthy)   9000-9001
geomine3d-java-mysql   mysql:8.0              Up (healthy)   3306
geomine3d-java-redis   redis:7-alpine         Up (healthy)   6379
```

说明：
- 官方 `minio/minio` Docker Hub 仓库在本机已不可拉取（pull access denied），
  Compose 改用同源 MinIO 发行版社区镜像 `elestio/minio`（MinIO RELEASE 2025-09-07）。
  应用使用标准 MinIO Java SDK，替换镜像不影响代码与接口。
- 容器名加了 `-java` 前缀，避免与旧 Python 后端的 4 周前遗留容器（`geomine3d-mysql` 等）冲突；
  未删除旧容器。
- 应用因本机 8080 被其它进程占用，验证时使用 `SERVER_PORT=18080` 启动。

健康检查实机结果（readiness）：

```json
{"status":"UP","components":{
  "db":{"status":"UP","details":{"database":"MySQL","validationQuery":"isValid()"}},
  "objectStore":{"status":"UP"},
  "readinessState":{"status":"UP"},
  "redis":{"status":"UP","details":{"version":"7.4.12"}},
  "schema":{"status":"UP","details":{"version":"2","description":"phase1 tables"}}}}
HTTP=200
```

负向验证：停止 Redis 后 readiness 返回 `503 DOWN`（redis DOWN），重启 Redis 后恢复 `200 UP`。
证明探针确实反映依赖可用性，而不是恒 UP。

traceId 实机结果：

```text
GET /api/v1/projects（无令牌，X-Trace-Id: e2e-trace-0001）
HTTP/1.1 401
X-Trace-Id: e2e-trace-0001
{"code":"AUTH_REQUIRED","message":"需要登录认证","details":[],"traceId":"e2e-trace-0001"}

日志：
2026-12-09T21:18:15.654+08:00 WARN [e2e-trace-0001] c.g.i.s.RestAuthenticationEntryPoint - [e2e-trace-0001] 401 GET /api/v1/projects - 需要登录认证

400 校验错误同样对应：
WARN [e2e-trace-0400] c.g.api.common.GlobalExceptionHandler - [e2e-trace-0400] 400 INVALID_REQUEST - 请求参数校验失败
```

---

## 2. Flyway 迁移清单

| 版本 | 文件 | 表 |
|---|---|---|
| V1 | `V1__core_schema.sql` | `app_users`、`file_blobs`、`projects`、`model_versions`、`model_assets`、`boreholes`、`borehole_segments`、`version_publications`、`section_bookmarks`（9 张） |
| V2 | `V2__phase1_tables.sql` | `import_runs`（W2-01）、`section_results` / `section_jobs`（W7-02）、`audit_events`（W2-04）（4 张） |

验证：
- 空库首次 `migrate()` 应用 2 个版本；再次 `migrate()` 的 `migrationsExecuted=0`；
  `validate()` 通过；`flyway_schema_history` 只保留 2 条。
- `FlywayMigrationTest` 断言 13 张业务表齐全。
- `SchemaConstraintTest` 覆盖：用户名唯一、`model_versions.project_id` 外键、
  `(project_id, version_no)` 唯一、`projects.active_version_id` 复合外键的项目归属、
  资产文件哈希外键、`(version, code)` / `(version, layer_index)` 唯一、
  READY 版本必须带原点与三个快照哈希、钻孔层段深度 CHECK 与外键。
- 迁移文件已提交，后续只允许追加新版本，不修改已应用文件。

---

## 3. 接口清单（OpenAPI 实机摘录）

`GET /v3/api-docs` 的 paths：

```text
/api/v1/auth/login
/api/v1/auth/me
/api/v1/projects
/api/v1/projects/{projectId}
/api/v1/projects/{projectId}/versions
/api/v1/projects/{projectId}/versions/{versionId}
/api/v1/projects/{projectId}/versions/{versionId}/assets
/api/v1/projects/{projectId}/versions/{versionId}/assets/{assetId}
/api/v1/projects/{projectId}/versions/{versionId}/assets/{assetId}/file
/api/v1/users
/api/v1/users/{id}
```

另有 `/actuator/health/liveness`、`/actuator/health/readiness`、`/v3/api-docs`、`/swagger-ui.html`。

权限：
- 读：ADMIN/EDITOR/VIEWER。
- 写项目/版本/资产：ADMIN/EDITOR；VIEWER 返回 403。
- 账户管理：仅 ADMIN。
- `PUBLISH`/`ROLLBACK`/`BOOKMARK_WRITE` 权限点已建模，接口在 W2-02/W6-01。

curl 示例：

```bash
# 登录
curl -X POST http://localhost:8080/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"Admin@12345"}'

# 创建项目
curl -X POST http://localhost:8080/api/v1/projects \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"P1","description":"demo","crsKey":"CGCS2000_3_DEGREE_GK_CM_111E"}'

# 创建草稿版本
curl -X POST http://localhost:8080/api/v1/projects/1/versions \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"label":"W1 draft"}'

# 上传资产（metadata 为 JSON part）
curl -X POST http://localhost:8080/api/v1/projects/1/versions/1/assets \
  -H "Authorization: Bearer $TOKEN" \
  -F 'metadata={"code":"L01","layerIndex":1,"name":"sand","kind":"layer","colorHex":"#aabbcc"};type=application/json' \
  -F 'renderGlb=@L01.glb;type=model/gltf-binary' \
  -F 'shellGlb=@L01_shell.glb;type=model/gltf-binary' \
  -F 'vtu=@L01.vtu;type=application/octet-stream'

# 下载（ETag = 内容 SHA-256）
curl -i "http://localhost:8080/api/v1/projects/1/versions/1/assets/1/file?variant=render" \
  -H "Authorization: Bearer $TOKEN"
```

> Windows Git Bash 的 curl 对 `;type=` + 盘符路径有兼容问题；本次实机上传改用 Python requests 验证，
> 同一链路在 MockMvc 契约测试中覆盖。Linux/macOS/WSL 下上述 curl 可直接使用。

实机 HTTP 链路证据：
- 项目→版本→资产创建成功；资产返回 `renderSha256`、`shellSha256`、`vtuSha256`、
  `sharedGeometry`。
- 下载 `variant=render`：`ETag="16cfa60f..."`，与 `sha256(下载内容)` 一致，body 与上传字节一致。
- 同一渲染字节被两个资产复用时，`file_blobs` 中该哈希只有 1 行；
  MinIO 实机目录 `/data/geomine3d/sha256/16/16cfa...` 只存一份对象。
- 跨项目访问资产 → 404；VIEWER 上传 → 403；归档项目缺 `If-Match` → 400，带正确修订号 → 204。
- 中文项目名/资产名在 MySQL 中为正确 UTF-8（`C6C6...` 实际为
  `风积砂层 = E9A38E E7A7AF E7A082 E5B182`）；接口读回一致。

---

## 4. 测试覆盖摘要

命令（Windows Docker Desktop 需指定 npipe）：

```bash
DOCKER_HOST='npipe:////./pipe/dockerDesktopLinuxEngine' mvn -B test
```

结果：`Tests run: 45, Failures: 0, Errors: 0, Skipped: 0`，BUILD SUCCESS。

| 测试类 | 数量 | 覆盖 |
|---|---:|---|
| `JwtServiceTest` | 4 | 签发/解析、24h、过期、错误签名、弱密钥 |
| `RolePermissionTest` | 3 | ADMIN/EDITOR/VIEWER 权限矩阵 |
| `SchemaHealthIndicatorTest` | 3 | 无迁移/待迁移 DOWN、正常 UP |
| `FlywayMigrationTest` | 2 | 空库迁移、重启不重复、validate、13 张表 |
| `SchemaConstraintTest` | 8 | 归属复合外键、外键、唯一、CHECK |
| `AuthApiTest` | 9 | 登录、/me、错误密码、过期/错签、禁用、VIEWER 只读、ADMIN 用户管理、traceId |
| `ProjectApiTest` | 6 | CRUD、修订冲突、归档、草稿版本、跨项目 404 |
| `AssetApiTest` | 8 | multipart 校验、下载/ETag、内容寻址共享、删除回收、READY 不可变、跨项目 404、VIEWER 403 |
| `HealthApiTest` | 2 | liveness/readiness 及 db/schema/objectStore 组件 |

测试基础设施：
- MySQL 8 使用 Testcontainers 单实例（`MySqlTestContainer`）。
- 迁移/约束测试各自建独立数据库，避免污染 Spring 契约测试。
- 契约测试使用内存对象存储（`app.object-store.type=memory`），MinIO 实现通过实机验证。
- 测试方法带 `@Transactional` 回滚，用例间数据隔离。

---

## 5. 实现要点与纪律

- 包结构严格按 BREAKDOWN §4：`api/`、`domain/`（含 `port/`）、`infra/`（persistence/objectstore/security/config）、
  `geometry/`；HTTP DTO 与持久化 DO 分离；JTS/几何留给 W3。
- 关键类/接口/几何坐标约定均有中文注释；`ASSET`、`VERSION`、`PROJECT` 的领域规则集中在 domain。
- 数据库只存真实工程坐标；`displayZScale` 仅显示属性，未进入任何计算/接口参数。
- 文件按 `sha256/<前两位>/<64位>` 内容寻址；先流式落临时文件算哈希，再写 MinIO 与 `file_blobs`。
- 草稿可写、READY 不可变；删除资产按引用计数回收 `file_blobs` 与对象，共享对象保留。
- 项目修订号乐观并发；归档是软删除；跨项目/跨版本统一 404。
- traceId 由最高优先级 Filter 写入 MDC 与 `X-Trace-Id`，4xx/5xx 均落日志。
- 未修改 Python 后端/前端；未 push 远端。

---

## 6. 本地提交

```text
e0fe599 docs(backend-java): 补充契约说明与 Compose 端口变量
70f9fa7 docs(backend-java): 补充 W1 运行说明与接口清单
cee2f30 test(backend-java): 补齐 Testcontainers MySQL 与 HTTP 契约测试
e799503 feat(backend-java): 接入 JWT 登录、RBAC 与账户初始化
fa60335 feat(backend-java): 实现 REST 契约与统一错误/traceId 响应
857be3d feat(backend-java): 实现 MyBatis-Plus 持久化与 MinIO 内容寻址
cc614cd feat(backend-java): 实现项目/版本/资产领域模型与用例端口
9100b7a feat(backend-java): 按 BREAKDOWN DDL 添加 Flyway 基础迁移
81b56b5 chore(backend-java): 搭建 Spring Boot 3 骨架与 Compose 依赖
```

117 files changed, 6632 insertions(+)。工作区干净。

---

## 7. 遗留问题与后续里程碑衔接

已实现但不在 W1 验收面的后续项：
- W2-01 导入：复用 `ObjectStore` / `PendingUpload` / `AssetService` 的流式暂存与内容寻址；
  增加最小 GLB 解析器与 catalog/package manifest 校验；写回 `model_versions` 的原点/哈希并密封 READY。
- W2-02 发布/回滚：`version_publications` 表、`PUBLISH`/`ROLLBACK` 权限点、项目修订号已就位；
  发布时同事务移动 `projects.active_version_id` 并写履历。
- W2-03 钻孔快照：`boreholes`/`borehole_segments` 表已在 V1；补仓储与快照摘要。
- W2-04 审计：`audit_events` 表已在 V2；建议用 AOP/领域事件写入，带 `traceId`。
- W3/W4：`geometry/` 已建立坐标约定说明；剖面/走廊/IDW 不依赖显示倍率。
- W7：`docker compose --profile app` 提供应用容器（未在本次验证中构建）；
  OpenAPI/Swagger 已可直接用于交付文档。

---

## 8. OPEN QUESTIONS（请业主拍板，不自行决定）

1. **登录成功响应外层**：§2.1 说成功实体统一为 `{data}`，但 P0-8 行写的是裸对象
   `{accessToken,...}`。当前实现为 `{data:{accessToken,...}}`；确认是否保持。
2. **`Project` 附加字段与归档语义**：当前响应额外返回 `archivedAt`；归档项目 `GET` 仍可读，
   列表默认排除、`includeArchived=true` 包含。确认是否符合项目中心预期。
3. **新增 409 错误码**：`ASSET_CONFLICT`（资产编码/层序冲突）与 `PROJECT_ARCHIVED`（归档项目写操作）
   不在 §2.1 枚举中。确认保留，还是映射到现有错误码。
4. **资产 PATCH 清空 VTU**：合同只要求“可只传变更元数据或文件”，当前不支持清空已登记 VTU。
   若需要清空语义，请确认请求形式（如 `clearVtu=true`）。
5. **跨项目语义**：当前“跨项目”指 project→version→asset 嵌套归属校验；DDL 没有项目 owner 字段，
   因此不是按用户隔离项目。确认 W1 只需资源链归属校验。
6. **EDITOR 的项目管理边界**：Q08 问及“角色能否归档项目”。当前按 §2.1“EDITOR 可编辑项目或草稿”
   允许 EDITOR 修改项目元数据与归档。确认是否收紧为仅 ADMIN 可归档。
7. **账户安全策略**：未实现“最后一个 ADMIN 保护”“禁止自我禁用”“首次登录强制改密”。
   确认 W1 是否需要其中任何一项。
8. **测试环境 Docker 配置**：Windows 下 Testcontainers 需要
   `DOCKER_HOST=npipe:////./pipe/dockerDesktopLinuxEngine`。当前只在 README 说明；
   是否需要仓库内加一个本地脚本/`.testcontainers.properties`（机器相关，默认不提交）。
