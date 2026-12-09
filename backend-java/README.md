# GeoMine3D Java 后端（W1 + W2）

本模块是 `backend-java/`，按 `docs/java-backend/BREAKDOWN.md` 与《方案》第五章实现。
W1 交付范围：**骨架与启动、Flyway 基础迁移、JWT + RBAC、项目/版本/资产 CRUD 与文件读取**。
W2 交付范围：**交付包导入与契约校验（W2-01）、版本发布/回滚（W2-02）、
钻孔快照（W2-03）、审计（W2-04）**，并把归档权限收紧为仅 ADMIN。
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
      packageimport/ borehole/ audit/         # W2 导入、钻孔、审计 HTTP 入口
      bookmark/                               # W6-01 剖面书签 CRUD
      common/                                 # 响应包装、错误映射、traceId、OpenAPI、If-Match
    domain/
      common/                                 # 错误码、领域异常、校验、分页
      identity/                               # AppUser/Role/Permission、登录与账户用例
      project/ model/                         # 项目、版本、资产、发布/回滚用例
      packageimport/ borehole/ audit/         # W2 领域值对象与用例
      bookmark/                               # W6-01 书签值对象与归属/版本引用规则
      port/                                   # 仓储、对象存储、事务、JWT、traceId 端口
    geometry/
      glb/                                    # W2 最小 GLB 解析器（W3 复用）
      package-info.java                       # W3/W4 坐标约定
    infra/
      persistence/                            # MyBatis-Plus DO、Mapper、仓储适配、UTC 时间
      objectstore/                            # MinIO 与内存实现
      packageimport/                          # catalog/快照 Jackson 读取、流式暂存、包清单
      security/                               # JWT 过滤器、Security 配置、权限判定、ADMIN 初始化
      config/                                 # 配置属性、时钟、MyBatis-Plus、健康指标、traceId
  src/main/resources/db/migration/            # Flyway 迁移
  src/test/                                   # 单元 + Testcontainers + HTTP 契约测试
```

依赖方向：`api → domain`，`infra → domain`（实现端口），`domain → geometry`（GLB 解析）。
HTTP DTO 与持久化 DO 相互独立；catalog/快照的 Jackson 方言留在 infra，domain 只接收已校验值对象。

---

## 5. Flyway 迁移清单

| 版本 | 文件 | 内容 |
|---|---|---|
| V1 | `V1__core_schema.sql` | `app_users`、`file_blobs`、`projects`、`model_versions`、`model_assets`、`boreholes`、`borehole_segments`、`version_publications`、`section_bookmarks` |
| V2 | `V2__phase1_tables.sql` | `import_runs`（W2-01）、`section_results` / `section_jobs`（W7-02）、`audit_events`（W2-04） |

- 空库启动自动迁移；重启只校验，不重复应用（`flyway_schema_history`）。
- V1 中的 `projects.active_version_id` 复合外键在 `model_versions` 建表后通过 `ALTER TABLE` 添加。
- 已提交的迁移文件不可修改；后续字段变更追加新版本（P1 表在对应工作项启动时按需演进）。
- **W2 未新增迁移**：导入（`import_runs`）、审计（`audit_events`）与发布履历
  （`version_publications`）均复用 V1/V2 已建表；钻孔复用 `boreholes` / `borehole_segments`。
- **W6-01 未新增迁移**：`section_bookmarks` 已由 V1 建表，字段（端点、保留侧、倍率、
  `camera_state` / `layer_state` JSON、`model_version_id`、`owner_id`）满足书签契约，直接复用。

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

### 6.4 交付包导入（W2-01 / W2-03）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/v1/projects/{p}/package-imports` | `VERSION_WRITE` | multipart；新建 `201`，已登记内容复用 `200` |
| GET | `/api/v1/projects/{p}/package-imports/{id}` | `PROJECT_READ` | 导入记录（失败记录含可定位 `errors[]`） |

请求形式（二选一）：

- **文件夹 multipart**：重复的 `files` 部分，每个部分的 filename 是包内相对路径
  （浏览器 `webkitdirectory` 天然满足）；包根目录必须有 `catalog.json`。
- **ZIP**：`archive` 部分（`application/zip`），或 `files` 中唯一的 `*.zip`。
- 可选 `boreholeSnapshot`：W2-03 的钻孔快照 JSON，未提供时按 Q03 裁决密封
  “真正无钻孔”的 READY 版本（固定空集合摘要）。
- 可选 `label`：版本标签，缺省用 catalog 的 `variant`。

```bash
curl -X POST "http://localhost:8080/api/v1/projects/1/package-imports" \
  -H "Authorization: Bearer $TOKEN" \
  -F 'label=12-04 正式融合包' \
  -F 'files=@catalog.json;filename=catalog.json' \
  -F 'files=@L01.glb;filename=L01.glb' \
  -F 'files=@L01_shell.glb;filename=shells/L01_shell.glb' \
  -F 'boreholeSnapshot=@snapshot.json;type=application/json'
```

成功响应：

```json
{"data":{"id":"1","projectId":"1","status":"SUCCESS",
  "version":{"id":"3","state":"READY","versionNo":1,"displayZScale":20,
    "originM":{"x":37428072.485,"y":4300144.085,"z":1149.6585127075148},
    "catalogSha256":"0f335cc8...","packageManifestSha256":"d77eba15...",
    "boreholeSnapshotSha256":"dafb5334..."},
  "reused":false,
  "warnings":["L01: 渲染轨与闭合壳逐字节相同，shared_geometry=true（共用同一内容寻址对象）"],
  "errors":[],"createdAt":"...","completedAt":"...","traceId":"..."}}
```

包契约与限额（BREAKDOWN §2.4、Q02 裁决）：

| 项 | 规则 |
|---|---|
| 入口 | 包根 `catalog.json`；允许唯一的包装目录（如 `hybrid/`）并自动剥前缀 |
| catalog | `schema_version=1.x`；`code` 唯一、层序从 1 连续、`color_hex=#RRGGBB`；`origin_restore` 三原点齐全有限；`z_scale∈[0.01,1000]` |
| 渲染轨 | `glb.path` 存在、扩展名 `.glb`、可被最小解析器读取 |
| 闭合壳 | 必须遵循 `shells/<code>_shell.glb`，存在且可解析 |
| accessor | 仅 `POSITION float32 VEC3`、`COLOR_0 normalized ubyte4 VEC4`、`indices uint32 SCALAR`；节点不得有变换；仅 indexed TRIANGLES |
| 首版不接收 | catalog 引用 VTU、`z20/`、`model_combined.glb` 或旧目录方言时返回可定位 422；未引用的同名辅助文件只计入包清单并给出提示 |
| 内容寻址 | catalog、渲染轨、壳、包清单、钻孔快照均按 SHA-256 写 MinIO；渲染轨与壳同哈希时共用对象并提示 `shared_geometry=true` |
| 限额 | 总 10 GB / 500 文件；流式暂存（64 KB 缓冲），路径穿越/绝对路径/盘符/UNC/重复路径拒绝 |
| 去重 | 版本唯一键 `(project_id, package_manifest_sha256, borehole_snapshot_sha256)`；同包并发由唯一约束收敛，失败方回滚后复用 |
| 失败 | 不产生可见版本/资产；回滚后单独持久化 FAILED 导入记录与审计 |

错误码：`422 PACKAGE_INVALID`（目录/字段/文件）、`422 GLB_UNSUPPORTED`（超出最小解析器）、
`413 PACKAGE_TOO_LARGE`（包量限）。`details[]` 带 `objectCode/field/path/expected/actual/reason`。

### 6.5 版本发布与回滚（W2-02）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/v1/projects/{p}/versions/{v}/publish` | `PUBLISH` | `{expectedRevision}` → `200 Publication` |
| POST | `/api/v1/projects/{p}/versions/{v}/rollback` | `ROLLBACK` | `{expectedRevision}` → `200 Publication` |
| GET | `/api/v1/projects/{p}/version-publications` | `PROJECT_READ` | 发布/回滚履历，按时间倒序 |

- 目标版本必须属于项目且为 `READY`；回滚目标还必须在既往发布履历中出现过。
- `expectedRevision` 是项目级乐观锁；指针移动、履历与审计在同一事务提交。
- 重复设置当前生效版本、修订号过期、目标非 READY 均返回 `409`
  （`CONFLICT` / `REVISION_CONFLICT` / `VERSION_NOT_READY` / `ROLLBACK_TARGET_INVALID`）。
- READY 版本数据不可变：对 READY 版本写资产返回 `409 VERSION_IMMUTABLE`。
- 归档项目停止发布/回滚（`409 PROJECT_ARCHIVED`）。

### 6.6 钻孔快照（W2-03）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/v1/projects/{p}/versions/{v}/boreholes` | `PROJECT_READ` | 返回孔口、孔深、逐层段深度/标高/来源 |

快照契约（`BoreholeSnapshot`）：

```json
{"sourceRef":"sqlite:geomine3d_capture.sqlite","crsKey":"Gauss-Kruger",
 "holes":[{"code":"J107","name":"J107","collar":{"x":37433998.83,"y":4299994.49,"z":1276.46},
   "totalDepthM":242.8,"sourceRef":"sqlite:boreholes/...",
   "segments":[{"sequenceNo":1,"layerName":"风积砂","topDepthM":0.0,
     "bottomDepthM":7.88,"colorHex":"#ead4aa","sourceRef":"sqlite:borehole_segments/..."}]}]}
```

- 深度为自孔口向下的正米；标高由 `collar.z - depth` 派生，数据库只存真实工程坐标与深度。
- 孔编码快照内唯一，层段序号孔内唯一；同名层可重复、允许零厚层段。
- 12-04 冻结快照由 `scripts/export_borehole_snapshot.py` 只读导出（12 孔 / 268 段，
  SQLite 原始摘要 `5f8649f9...`）；同一份快照重复导入复用既有版本。

导出命令：

```bash
python scripts/export_borehole_snapshot.py \
  --sqlite E:/thesis/thesis_writing/qa/chapter05_geomine3d_20261204/runtime/geomine3d_capture.sqlite \
  --out src/test/resources/boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json \
  --expect-holes 12 --expect-segments 268
```

### 6.7 审计（W2-04）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/v1/projects/{p}/audit-events?action=&limit=` | `PROJECT_READ` | 按项目查询导入/发布/回滚审计 |

- 动作：`PACKAGE_IMPORT`、`VERSION_PUBLISH`、`VERSION_ROLLBACK`；结果 `SUCCESS` / `FAILED`。
- 成功审计与业务变更同事务；失败审计在回滚后单独写入，且不得覆盖原始错误（Q07：不作闸门）。
- `traceId` 与响应头 `X-Trace-Id`、日志 MDC 使用同一个 ID；可按项目核验。

### 6.8 健康与文档

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/actuator/health/liveness` | 进程存活，200 UP |
| GET | `/actuator/health/readiness` | MySQL、Redis、Flyway 无待应用迁移、MinIO 桶可用；任一不满足返回 503 DOWN |
| GET | `/v3/api-docs` / `/swagger-ui.html` | OpenAPI / Swagger UI |

### 6.9 剖面书签（W6-01）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/v1/projects/{p}/section-bookmarks?page=&pageSize=` | `PROJECT_READ` | 普通账户仅自己的；ADMIN 返回全部（审计）；按 `updatedAt` 倒序 |
| GET | `/api/v1/projects/{p}/section-bookmarks/{b}` | `PROJECT_READ` | 所有者或 ADMIN；他人书签 404 |
| POST | `/api/v1/projects/{p}/section-bookmarks` | `BOOKMARK_WRITE` | 保存自己的书签 → `201 Bookmark` |
| PUT | `/api/v1/projects/{p}/section-bookmarks/{b}` | `BOOKMARK_WRITE` | 全量替换自己的书签 → `200 Bookmark` |
| DELETE | `/api/v1/projects/{p}/section-bookmarks/{b}` | `BOOKMARK_WRITE` | 删除自己的书签 → `204` |

**权限矩阵（W6-01）**：ADMIN、EDITOR、VIEWER 均可保存并管理**自己的**书签
（书签是个人视图状态，不修改项目数据）。ADMIN 可读取全部账户的书签以便审计，
但 PUT/DELETE 仍只作用于自己的书签；读写他人书签统一返回 `404 NOT_FOUND`。

请求与响应（`BookmarkWrite` / `Bookmark`，BREAKDOWN §2.2 P0-6、§2.3）：

```json
{"modelVersionId":"3","name":"B—B′ 主剖面",
 "a":{"x":37428000.0,"y":4300000.0},"b":{"x":37428100.0,"y":4300040.0},
 "corridorHalfWidthM":300.0,"retainedSide":"LEFT","displayZScale":20.0,
 "camera":{"positionM":{"x":37428000.0,"y":4300000.0,"z":1500.0},
           "targetM":{"x":37428200.0,"y":4300000.0,"z":1400.0},
           "up":{"x":0.0,"y":0.0,"z":1.0},"zoom":1.5},
 "layerStates":[{"objectCode":"L01","visible":true,"opacity":0.65}]}
```

```json
{"data":{"id":"1","modelVersionId":"3","name":"B—B′ 主剖面",
  "a":{"x":37428000.0,"y":4300000.0},"b":{"x":37428100.0,"y":4300040.0},
  "corridorHalfWidthM":300.0,"retainedSide":"LEFT","displayZScale":20.0,
  "camera":{"positionM":{"x":37428000.0,"y":4300000.0,"z":1500.0},
            "targetM":{"x":37428200.0,"y":4300000.0,"z":1400.0},
            "up":{"x":0.0,"y":0.0,"z":1.0},"zoom":1.5},
  "layerStates":[{"objectCode":"L01","visible":true,"opacity":0.65}],
  "ownerId":"2","updatedAt":"2026-12-10T01:48:00Z"}}
```

```bash
curl -X POST "http://localhost:8080/api/v1/projects/1/section-bookmarks" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"modelVersionId":"3","name":"B—B′ 主剖面",
       "a":{"x":37428000.0,"y":4300000.0},"b":{"x":37428100.0,"y":4300040.0},
       "retainedSide":"LEFT",
       "camera":{"positionM":{"x":37428000.0,"y":4300000.0,"z":1500.0},
                 "targetM":{"x":37428200.0,"y":4300000.0,"z":1400.0},
                 "up":{"x":0.0,"y":0.0,"z":1.0},"zoom":1.5},
       "layerStates":[{"objectCode":"L01","visible":true,"opacity":0.65}]}'
```

规则：

- `modelVersionId` 必填，必须是 URL 项目的 **READY** 版本；草稿返回
  `409 VERSION_NOT_READY`。书签保存时固定该版本，之后发布新版本**不会**改变旧书签，
  恢复时按原历史版本读取资产与分析结果。
- 端点为项目 CRS 下的真实工程坐标，`|A−B| > 1e-6 m`；`retainedSide=LEFT/RIGHT`
  沿 A→B 定义；`corridorHalfWidthM` 缺省 `300`；`displayZScale` 缺省取目标版本显示倍率。
  显示倍率只影响显示，不进入几何计算。
- `camera.positionM` 与 `targetM` 不重合，`up` 为单位向量且不与视线共线，`zoom>0`。
- `layerStates[].objectCode` 必须在该版本资产中存在且列表内唯一，`opacity∈[0,1]`；
  空列表表示恢复时不改图层。
- 读取时复核版本引用：版本被删除或不再属于该项目返回 `404 NOT_FOUND`，
  `details[0]={field:"modelVersionId",reason:"VERSION_REFERENCE_MISSING"}`，不静默返回失效书签。
- 归档项目保留历史引用：旧书签仍可读、自己的书签仍可删，但新增/修改返回
  `409 PROJECT_ARCHIVED`。
- 字段校验失败统一 `400 INVALID_REQUEST`，`details[]` 定位到 `name`、`a/b`、
  `camera.up`、`layerStates[i].opacity` 等字段。

---

## 7. RBAC（Q08 决策）

| 权限点 | ADMIN | EDITOR | VIEWER |
|---|:---:|:---:|:---:|
| 读项目/版本/资产/文件/钻孔/审计 | ✓ | ✓ | ✓ |
| 项目与草稿编辑、资产写 | ✓ | ✓ | — |
| 导入（`VERSION_WRITE`）/ 发布 / 回滚 | ✓ | ✓ | — |
| 书签（仅自己的，W6-01；ADMIN 可读全部） | ✓ | ✓ | ✓ |
| 归档项目（`PROJECT_ARCHIVE`） | ✓ | — | — |
| 账户管理 | ✓ | — | — |

> W2 业主裁决：EDITOR 归档权限收紧为仅 ADMIN（`Permission.PROJECT_ARCHIVE`），
> 权限矩阵测试与 HTTP 403 用例同步覆盖。
>
> W6-01 任务裁决：剖面书签是个人视图状态，ADMIN/EDITOR/VIEWER 均可保存并管理自己的书签；
> 服务层再按 `owner_id` 隔离，VIEWER 不能借此读写项目、版本或他人数据。
> 该口径比 BREAKDOWN §2.1/Q08 的“VIEWER 只读”更具体，见 §10 的待业主确认项。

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
- 书签列表按 §2.1 返回 `{data, meta:{page,pageSize,total}}`，默认 `pageSize=50`、上限 100，
  按 `updatedAt` 倒序；ADMIN 列表不按 owner 过滤（审计）。
- 书签只接受属于 URL 项目的 **READY** 版本（草稿 `409 VERSION_NOT_READY`），
  这是对 §2.2 “固定到已有版本”的具体化；读取时会再次复核引用。
- 书签缺省值：`corridorHalfWidthM=300`、`displayZScale=目标版本显示倍率`。
- W6-01 任务裁决：ADMIN/EDITOR/VIEWER 均可保存自己的书签；ADMIN 可读全部但不可改删他人书签。
  该口径比 BREAKDOWN Q08 的“VIEWER 只读”更具体，待业主确认（见 §10）。

### 8.2 W2 实现要点（业主裁决 Q03–Q09）

1. **导入是同步的**：`POST package-imports` 一次完成暂存、校验、内容寻址与登记；
   异步导入/SSE 留给 W7-02（Q07）。
2. **首版不消费 VTU/z20/合并场景**：catalog *引用*它们时返回可定位 422；
   *未引用*的同名辅助文件只计入包清单并给出 warning，因此 12-04 正式 hybrid 目录
   （含 `vtu/`、`z20/`、`model_combined.glb`）可以整体导入，但只登记渲染轨与闭合壳。
   VTU 轨迹列保持 `null`，W3/W4 的 VTU 对照走独立 QA 路径（Q09）。
3. **最小解析器边界**：只支持正式包 accessor 组合与无变换 indexed TRIANGLES；
   其它组合报 `GLB_UNSUPPORTED`。`GlbReader.validate()` 流式校验供导入，
   `read()` 物化三角形供 W3 求交，避免大包把堆打满。
4. **空/无钻孔快照**：未提供 `boreholeSnapshot` 时使用固定空集合摘要
   `{"sourceRef":"none","holes":[]}`，接受真正无钻孔的 READY 版本（Q03）；
   非空快照要求 `crsKey` 与项目一致。
5. **同包并发**：版本唯一键收敛；失败方事务回滚后重新查询并复用，另记一条 SUCCESS 导入记录。
   `PackageImportConcurrencyTest` 用真实并发事务验证。
6. **发布/回滚**：`expectedRevision` + 条件 UPDATE 是并发闸门；指针、履历、审计同事务；
   版本/资产行在 READY 后不再修改。
7. **审计不作闸门**：成功审计与业务同事务；失败审计单独事务、异常吞掉，不覆盖原始错误（Q07）。
8. **归档权限**：`PROJECT_ARCHIVE` 仅 ADMIN；EDITOR 归档返回 403。
9. **数据库只存真实工程坐标**：版本原点、钻孔孔口/深度都是工程值；
   `display_z_scale`（正式包 20）只写版本显示属性，不进入任何几何计算。

---

## 9. 测试覆盖摘要

当前 `mvn test` 共 **101** 个用例（2 个 Golden 用例在未提供冻结输入时自动跳过，
99 个执行），全部通过；含 Testcontainers MySQL 与真实 12-04 包导入。

| 测试类 | 覆盖 |
|---|---|
| `JwtServiceTest` | 签发/解析、24h、过期、错误签名、弱密钥 |
| `RolePermissionTest` | ADMIN/EDITOR/VIEWER 权限矩阵（含归档仅 ADMIN） |
| `SchemaHealthIndicatorTest` | Flyway 无迁移/待迁移 → DOWN；正常 → UP |
| `FlywayMigrationTest` | 空库迁移 2 个版本、重启不重复、validate、13 张表齐全 |
| `SchemaConstraintTest` | 用户名唯一、项目归属复合外键、版本/资产唯一、READY CHECK、钻孔 CHECK/FK |
| `AuthApiTest` | 登录、`/me`、错误密码、过期/错误签名、禁用账号、VIEWER 只读、ADMIN 账户管理、traceId 透传 |
| `ProjectApiTest` | 项目 CRUD、修订号冲突、归档、草稿版本编号、跨项目 404、EDITOR 归档 403 |
| `AssetApiTest` | 资产 CRUD、multipart 校验、文件下载/ETag、内容寻址共享、删除回收、READY 不可变、跨项目 404、VIEWER 权限 |
| `GlbReaderTest` | 正式 accessor 组合、截断/坏魔数、索引越界、未支持 accessor/属性/sparse、节点变换、非索引、Draco、外部 buffer；真实 L01 壳 8403 顶点/16828 三角形 |
| `PackageImportApiTest` | 文件夹/ZIP/包装目录导入、8 对象登记（合成包）、shared_geometry 提示、未消费 VTU/z20 提示、同包复用、缺文件/坏 GLB/颜色/层序/z20/旧方言/VTU/路径穿越的可定位 422、失败不留版本、VIEWER/EDITOR 权限 |
| `PackageImportConcurrencyTest` | 两线程并发同包 → 唯一版本 + 一方复用（真实事务提交/回滚，无 `@Transactional`） |
| `PackageLimitApiTest` | 文件数超限/总体积超限 → `413 PACKAGE_TOO_LARGE` |
| `RealPackageImportIT` | 12-04 正式 hybrid 包（35 文件）实机导入：8 对象、八对 shared_geometry、12 孔 268 段、发布、审计 |
| `PublicationApiTest` | 两个 READY 版本交替发布/回滚、指针与履历、修订冲突、回滚目标校验、READY 不可变、归档停止发布、VIEWER 403、跨项目 404 |
| `BoreholeSnapshotApiTest` | 12 孔 268 段、版本绑定、来源标识、顶底深度/标高、同快照复用、无钻孔 READY（Q03）、CRS/深度校验 |
| `AuditApiTest` | 导入/发布/回滚审计、action 过滤、traceId 与响应头一致、失败导入 FAILED 记录 |
| `BookmarkApiTest` | W6-01 书签 CRUD 往返、默认半宽/倍率、分页排序、按所有者隔离、ADMIN 审计读取、VIEWER 保存自己的书签、跨项目/跨版本 404、草稿版本拒绝、失效版本引用可定位错误、归档项目停止新增/修改、发布新版本后旧书签仍读原版本、相机/图层/端点字段校验 |
| `HealthApiTest` | liveness/readiness 及 db/schema/objectStore 组件 |

---

## 10. 已知限制与后续衔接

- 异步任务/SSE（W7-02）与坐标变换接口（W6-02，P1）仍未实现；剖面、走廊、虚拟孔与书签
  （W3/W4/W6）已交付。
- 旧资产单文件上传接口（`POST/PATCH .../assets`）仍未接 GLB 结构校验；
  W2-01 的最小解析器目前只用于交付包导入，W3-02 会抽取为共用解析核心。
- VTU 首版不登记；包内 `vtu/` 只计入包清单并提示，W3-04 的 VTU 对照走离线 QA。
- 包清单包含全部包内文件（含未消费辅助文件），因此“同一目录多/少一个 VTU”会得到不同版本；
  这是“包清单哈希”的预期语义，需要复用时请保持包内容一致。
- 发布履历列表的 `projectRevision` 为 `null`（表不保存历史修订号）；发布/回滚响应会返回操作后修订号。
- MinIO 先写对象后写 DB：DB 回滚会留下孤儿对象；W2 的导入失败不会产生可见版本，
  但对象回收/在途上传保护仍留给 W7 工程化收口（W1 README 已记录同一限制）。
- 未实现首登强制改密、最后一个 ADMIN 保护、账户删除（仅启停用），列入 W7 收口清单。
- 交付包限额在应用层（10 GB / 500 文件）执行；单文件没有独立上限，只有包级总量。
  生产反向代理/网关还需配置等价的请求体上限。
- 书签引用的版本当前没有删除接口；`VERSION_REFERENCE_MISSING` 是数据库维护/历史清理后的
  防御性错误路径，读取时返回 `404` + `details[field=modelVersionId]`，不会静默失效。
- **待业主确认**：W6-01 任务要求 ADMIN/EDITOR/VIEWER 均可保存自己的书签，
  与 BREAKDOWN §2.1/Q08 的“VIEWER 只读”字面存在差异。本实现按任务裁决放开
  `BOOKMARK_WRITE` 给 VIEWER，并用 `owner_id` 严格隔离；若业主维持“VIEWER 只读”，
  只需从 `Role.VIEWER` 移除该权限，接口与测试其余部分不变。
