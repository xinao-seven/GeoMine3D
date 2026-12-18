# GeoMine3D Java 后端需求拆解

实施范围以 `E:/code/简历/项目拆解/05_方案_第五章系统_Java后端与简历.md`（下称《方案》）为准。按每天 4 小时、8 周完整版安排。技术栈为 Java 21、Spring Boot 3、MyBatis-Plus、MySQL 8、Redis、MinIO、Flyway 和 JTS。Python 后端冻结为核验参照，生产分析由 Java 完成。前端继续复用现有引擎，本文交付后端契约与验收交接点。在线建模、储量签审、多租户和协同编辑均在范围外。坐标换算服务为 P1。

表名、路径和字段是供实现评审的契约草案。范围、排期与验收按 §6 的已确认决策执行。

## 1. 领域模型与 DDL

### 1.1 实体与一致性

| 实体 | 职责与关系 |
|---|---|
| 项目 `projects` | 管理项目元数据、工程 CRS、当前生效版本和并发修订号。一个项目可有多个版本。 |
| 模型版本 `model_versions` | 一次密封的输入快照。记录逐版本真实原点、显示倍率、目录哈希、包清单哈希和钻孔快照哈希。`DRAFT → READY` 后数据冻结。发布与回滚只移动项目指针，版本及分析结果继续可追溯。 |
| 资产 `model_assets` | 版本内按目录对象编码登记，保存名称、层序、材质以及渲染、壳两种用途的文件哈希。GLB 两轨相同则保留两种用途、共用同一哈希。VTU 由离线 QA 按正式输入哈希读取。 |
| 文件 `file_blobs` | 以原始字节 SHA-256 为主键。MinIO 对象键为 `sha256/<前两位十六进制>/<64位十六进制>`。目录、包清单与两轨 GLB 均按同一规则登记。 |
| 钻孔及层段 `boreholes` / `borehole_segments` | 以版本为数据读取边界。保存真实工程孔口坐标、孔深、原始孔编码及层段顺序。相同层名可重复出现，层段保留稳定来源标识。 |
| 发布记录 `version_publications` | P0 的版本履历，记录项目、前后版本、动作、操作者与时间，与生效指针同事务写入。 |
| 剖面书签 `section_bookmarks` | 按项目和版本保存剖面端点、走廊宽、保留侧及显示状态。恢复时按历史版本读取资产和分析结果。 |
| 导入、剖面任务与结果 `import_runs` / `section_jobs` / `section_results` | P0 支持同步导入和同步剖面。导入记录保留定位信息。W4 交付剖面双层缓存，W7 的异步任务采用 CAS 认领和简单 SSE。 |
| 用户与审计 `app_users` / `audit_events` | JWT 账户及角色用于 P0。P1 审计覆盖导入、发布、回滚，记录主体、目标、动作与 `traceId`。 |

工程坐标采用项目 CRS 下的 `(x,y,z)` 米制坐标，`z` 为真实标高。字段 `z_top_m/z_bottom_m` 如需返回，由孔口标高减正向孔深得到。数据库里的原点是工程坐标，目录原始 JSON 作为按哈希寻址文件留存。书签相机位置和观察目标保存为工程坐标，GLB 局部坐标与前端 Y-up 坐标仅由消费方恢复或临时换算。`display_z_scale` 仅供显示，正式包值为 20。用户改变显示倍率只更新书签显示状态，分析 DTO、几何运算与缓存键均无倍率字段。

### 1.2 MySQL 8 DDL 草案

以下是 Flyway 迁移的表结构规格。`*_sha256` 以 `BINARY(32)` 存储，REST 表示为小写十六进制。主键使用 `BIGINT`，REST ID 使用十进制字符串。时间以 UTC 写入和读取。带 JSON 的字段须经 DTO 校验。表中 P1 字段和表可随对应工作项单独迁移。

```sql
CREATE TABLE app_users (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(100) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('ADMIN','EDITOR','VIEWER') NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at DATETIME(6) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE file_blobs (
    sha256 BINARY(32) PRIMARY KEY,
    size_bytes BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(6) NOT NULL,
    CHECK (size_bytes > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE projects (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(160) NOT NULL,
    description TEXT,
    crs_key VARCHAR(100) NOT NULL,
    active_version_id BIGINT,
    revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
    archived_at DATETIME(6),
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE model_versions (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    version_no BIGINT UNSIGNED NOT NULL,
    label VARCHAR(120) NOT NULL,
    `state` ENUM('DRAFT','READY') NOT NULL,
    coord_x_origin_m DOUBLE,
    coord_y_origin_m DOUBLE,
    coord_z_origin_m DOUBLE,
    display_z_scale DOUBLE NOT NULL DEFAULT 1,
    catalog_sha256 BINARY(32),
    package_manifest_sha256 BINARY(32),
    borehole_snapshot_sha256 BINARY(32),
    created_by BIGINT NOT NULL,
    created_at DATETIME(6) NOT NULL,
    sealed_at DATETIME(6),
    UNIQUE (project_id, version_no),
    UNIQUE (project_id, id),
    UNIQUE (project_id, package_manifest_sha256, borehole_snapshot_sha256),
    FOREIGN KEY (project_id) REFERENCES projects(id),
    FOREIGN KEY (catalog_sha256) REFERENCES file_blobs(sha256),
    FOREIGN KEY (package_manifest_sha256) REFERENCES file_blobs(sha256),
    FOREIGN KEY (created_by) REFERENCES app_users(id),
    CHECK (display_z_scale > 0),
    CHECK (`state` <> 'READY' OR
        (sealed_at IS NOT NULL AND catalog_sha256 IS NOT NULL
         AND package_manifest_sha256 IS NOT NULL AND borehole_snapshot_sha256 IS NOT NULL
         AND coord_x_origin_m IS NOT NULL AND coord_y_origin_m IS NOT NULL
         AND coord_z_origin_m IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE projects ADD CONSTRAINT fk_project_active_version
    FOREIGN KEY (id, active_version_id) REFERENCES model_versions(project_id, id);

CREATE TABLE model_assets (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    model_version_id BIGINT NOT NULL,
    code VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
    layer_index INT UNSIGNED NOT NULL,
    name VARCHAR(160) NOT NULL,
    kind VARCHAR(40),
    color_hex CHAR(7) NOT NULL,
    render_sha256 BINARY(32) NOT NULL,
    shell_sha256 BINARY(32) NOT NULL,
    UNIQUE (model_version_id, code),
    UNIQUE (model_version_id, layer_index),
    FOREIGN KEY (model_version_id) REFERENCES model_versions(id),
    FOREIGN KEY (render_sha256) REFERENCES file_blobs(sha256),
    FOREIGN KEY (shell_sha256) REFERENCES file_blobs(sha256),
    CHECK (layer_index > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE boreholes (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    model_version_id BIGINT NOT NULL,
    code VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
    name VARCHAR(160),
    x_m DOUBLE NOT NULL,
    y_m DOUBLE NOT NULL,
    collar_z_m DOUBLE NOT NULL,
    total_depth_m DOUBLE NOT NULL,
    source_ref VARCHAR(255) NOT NULL,
    UNIQUE (model_version_id, code),
    FOREIGN KEY (model_version_id) REFERENCES model_versions(id),
    CHECK (total_depth_m >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE borehole_segments (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    borehole_id BIGINT NOT NULL,
    sequence_no INT UNSIGNED NOT NULL,
    layer_name VARCHAR(160) NOT NULL,
    top_depth_m DOUBLE NOT NULL,
    bottom_depth_m DOUBLE NOT NULL,
    color_hex CHAR(7),
    source_ref VARCHAR(255) NOT NULL,
    UNIQUE (borehole_id, sequence_no),
    FOREIGN KEY (borehole_id) REFERENCES boreholes(id),
    CHECK (top_depth_m >= 0 AND bottom_depth_m >= top_depth_m)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE version_publications (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    from_version_id BIGINT,
    to_version_id BIGINT NOT NULL,
    action ENUM('PUBLISH','ROLLBACK') NOT NULL,
    actor_id BIGINT NOT NULL,
    trace_id VARCHAR(64) NOT NULL,
    created_at DATETIME(6) NOT NULL,
    INDEX (project_id, created_at, id),
    FOREIGN KEY (project_id, from_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (project_id, to_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (actor_id) REFERENCES app_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE section_bookmarks (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    model_version_id BIGINT NOT NULL,
    owner_id BIGINT NOT NULL,
    name VARCHAR(160) NOT NULL,
    ax_m DOUBLE NOT NULL, ay_m DOUBLE NOT NULL,
    bx_m DOUBLE NOT NULL, by_m DOUBLE NOT NULL,
    corridor_half_width_m DOUBLE NOT NULL,
    retained_side ENUM('LEFT','RIGHT') NOT NULL,
    display_z_scale DOUBLE NOT NULL,
    camera_state JSON NOT NULL,
    layer_state JSON NOT NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    INDEX (project_id, owner_id, updated_at, id),
    FOREIGN KEY (project_id, model_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (owner_id) REFERENCES app_users(id),
    CHECK (corridor_half_width_m > 0 AND display_z_scale > 0),
    CHECK (ax_m <> bx_m OR ay_m <> by_m)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE import_runs (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    model_version_id BIGINT,
    actor_id BIGINT NOT NULL,
    `status` ENUM('PENDING','RUNNING','SUCCESS','FAILED') NOT NULL,
    trace_id VARCHAR(64) NOT NULL,
    diagnostics JSON,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    INDEX (`status`, updated_at, id),
    FOREIGN KEY (project_id) REFERENCES projects(id),
    FOREIGN KEY (project_id, model_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (actor_id) REFERENCES app_users(id),
    CHECK (`status` <> 'SUCCESS' OR model_version_id IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE section_results (
    fingerprint BINARY(32) PRIMARY KEY,
    model_version_id BIGINT NOT NULL,
    ax_m DOUBLE NOT NULL, ay_m DOUBLE NOT NULL,
    bx_m DOUBLE NOT NULL, by_m DOUBLE NOT NULL,
    corridor_half_width_m DOUBLE NOT NULL,
    algorithm_version VARCHAR(64) NOT NULL,
    result_payload JSON NOT NULL,
    created_at DATETIME(6) NOT NULL,
    UNIQUE (model_version_id, fingerprint),
    INDEX (model_version_id, created_at),
    FOREIGN KEY (model_version_id) REFERENCES model_versions(id),
    CHECK (corridor_half_width_m > 0),
    CHECK (ax_m <> bx_m OR ay_m <> by_m)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE section_jobs (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    model_version_id BIGINT NOT NULL,
    input_fingerprint BINARY(32) NOT NULL,
    request_payload JSON NOT NULL,
    result_fingerprint BINARY(32),
    actor_id BIGINT NOT NULL,
    `status` ENUM('PENDING','RUNNING','SUCCESS','FAILED') NOT NULL,
    error_detail JSON,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    INDEX (`status`, updated_at, id),
    INDEX (input_fingerprint, `status`),
    FOREIGN KEY (model_version_id) REFERENCES model_versions(id),
    FOREIGN KEY (model_version_id, result_fingerprint)
        REFERENCES section_results(model_version_id, fingerprint),
    FOREIGN KEY (actor_id) REFERENCES app_users(id),
    CHECK (`status` <> 'SUCCESS' OR
        (result_fingerprint IS NOT NULL AND result_fingerprint = input_fingerprint))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE audit_events (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    model_version_id BIGINT,
    actor_id BIGINT NOT NULL,
    action VARCHAR(48) NOT NULL,
    trace_id VARCHAR(64) NOT NULL,
    result VARCHAR(32) NOT NULL,
    detail JSON,
    created_at DATETIME(6) NOT NULL,
    INDEX (project_id, created_at, id),
    FOREIGN KEY (project_id) REFERENCES projects(id),
    FOREIGN KEY (project_id, model_version_id) REFERENCES model_versions(project_id, id),
    FOREIGN KEY (actor_id) REFERENCES app_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

### 1.3 导入、发布、重试与缓存

1. **导入。** 文件夹 multipart 与 ZIP 解包后进入同一校验链。流式暂存、限制展开量、规范化包内路径后校验目录和几何。每个文件以原始字节计算 SHA-256。同一哈希的 MinIO 对象不可变，既有对象复用前核对摘要与大小。生成包清单，按规范化相对路径排序记录各文件哈希，清单自身也按哈希留存。钻孔快照以来源编码、层段序号和工程数值稳定排序并计算摘要。没有钻孔时采用明确的空集合摘要，可生成 `READY` 版本。B—B′ 验收版本绑定冻结快照。
2. **登记。** 将目录、文件记录、版本、资产、钻孔层段与成功导入记录在同一 DB 事务提交。版本按 `project_id + package_manifest_sha256 + borehole_snapshot_sha256` 去重，同一导入并发时由唯一约束收敛。同一包绑定不同钻孔快照得到新版本。任何字段在密封后发生改变均创建新版本。存储完成而 DB 回滚时，孤儿对象凭引用检查和在途上传保护回收。成功审计与变更同事务提交，失败诊断在回滚后单独持久化。发布事件在事务提交后通知，不设置持久投递或重放机制。
3. **发布和回滚。** 校验目标版本属于项目且为 `READY`。回滚目标必须在当前项目的既往发布记录中。用项目修订号防止并发操作覆盖，指针与发布记录原子提交。归档项目保留历史引用。后续读取当前版本时重新解析指针，传了版本 ID 的分析、下载和书签继续按请求版本读取。
4. **剖面指纹。** 规范串只含 `model_version_id + 有序(A.x,A.y,B.x,B.y) + corridorHalfWidthM + algorithmVersion`，以 UTF-8 编码后求 SHA-256。保留输入坐标精度及端点顺序，统一数值序列化并消除 `-0`、尾零等表示差异。算法定义或结果语义变化须更改版本。切换到不同版本自然选取不同键，回滚到同一不可变版本可复用原结果。
5. **P1 剖面缓存与任务。** 鉴权及版本校验完成后读 Redis，未命中读 DB，再未命中按指纹取得带所有者的 Redis 租约。持锁者二次查缓存、计算、写 DB 后回填 Redis，等待方复查同键。租约需续期并按所有者释放，DB 主键确保一个有效结果。Redis 不可用时，剖面接口降级为直接计算并正常响应。W7 任务 `PENDING → RUNNING → SUCCESS/FAILED`，由 DB CAS 将 `PENDING` 改为 `RUNNING`，影响一行的执行者运行任务并提交终态。SSE 推送当前执行进度，详情接口读取已提交状态。失败诊断随 `traceId` 保留，失败结果不进入缓存。

## 2. REST 契约

### 2.1 共通约定

业务根路径 `/api/v1`。下表中的 `{p}`、`{v}`、`{a}`、`{b}` 分别是项目、版本、资产、书签 ID。成功实体为 `{data}`，列表为 `{data, meta:{page,pageSize,total}}`，`204` 无响应体。下载及健康探针各用自己的内容类型。所有业务路由校验项目与版本归属，跨项目引用返回 `404`。JWT 使用 `Authorization: Bearer <token>`，有效期 24 小时，到期重新登录。ADMIN 由配置或启动脚本初始化，有全部操作权限。EDITOR 可查询、导入、发布、回滚及保存和管理自己的书签。VIEWER 仅可读取，包括使用 `POST` 提交只读分析查询。项目归档、草稿管理及用户管理由 ADMIN 执行。

`Point2 = {x,y}` 保存项目 CRS 下的真实坐标，`Point3 = {x,y,z}` 中 `z` 是真实标高。坐标和距离用 JSON 数值，字段名带 `M`、`M2` 时分别表示米和平方米。坐标须有限，范围按项目 CRS 校验。剖面端点距离至少 `1e-6 m`，走廊参数是正的**半宽** `corridorHalfWidthM`，默认 `300`。分析响应返回 `crsKey`、解析后的 `modelVersionId` 与 `algorithmVersion`，保留双方端点原始请求精度。请求提交 `modelVersionId` 可固定历史版本。省略则解析项目当前版本一次并固定到本次操作，无可用版本时返 `409 VERSION_NOT_READY`。

```json
{
  "code": "PACKAGE_INVALID",
  "message": "交付包缺少闭合壳",
  "details": [
    {"objectCode":"L06","field":"shell_glb.path","path":"shells/L06_shell.glb",
     "expected":"存在并可解析的 GLB","actual":null,"reason":"MISSING_FILE"}
  ],
  "traceId": "46d62f43ca5b4c73a497e2067a809f38"
}
```

`details` 是可逐项定位的数组。统一返回 `X-Trace-Id`，日志使用同一 ID。`400 INVALID_REQUEST` 表示 JSON、枚举、数值格式或参数校验失败。`401 AUTH_REQUIRED` / `INVALID_CREDENTIALS` 处理鉴权或登录失败，`403 FORBIDDEN` 处理权限不足。`404 NOT_FOUND` 处理资源不存在或不属于 URL 指定项目、版本。`409 REVISION_CONFLICT`、`VERSION_NOT_READY`、`VERSION_IMMUTABLE`、`ROLLBACK_TARGET_INVALID` 表示状态冲突。`413 PACKAGE_TOO_LARGE` 和 `415 UNSUPPORTED_MEDIA_TYPE` 区分量限和传输格式。`422 PACKAGE_INVALID`、`GLB_UNSUPPORTED`、`SECTION_TOPOLOGY_INVALID` 包含字段、文件或对象诊断。依赖故障返回 `503 DEPENDENCY_UNAVAILABLE`。内部错误返回 `500 INTERNAL_ERROR`，响应只公开可定位的字段和 `traceId`。

### 2.2 P0 路由与 DTO

| 编号 | 方法与路径（相对 `/api/v1`） | 请求 → 响应 | 特有约束 |
|---|---|---|---|
| P0-1 | `POST /projects` · `GET /projects` · `GET /projects/{p}` · `PATCH /projects/{p}` · `DELETE /projects/{p}` | 创建 `ProjectWrite{name,description?,crsKey}` → `201 Project`。查询 → `200 Project` 或列表。修改 `{name?,description?,expectedRevision}` → `200 Project`。归档以 `If-Match` 传项目修订号 → `204`。`Project{id,name,description,crsKey,activeVersionId,revision,updatedAt}`。 | 项目有密封版本后 CRS 固定。归档项目停止新增和发布，历史归档规则适用于下载及书签恢复。 |
| P0-1 | `GET /projects/{p}/versions` · `GET /projects/{p}/versions/{v}` · `POST /projects/{p}/versions` | 查询版本列表或单条 `Version`。创建草稿 `{label}` → `201 Version`。`Version{id,projectId,versionNo,label,state,crsKey,originM:Point3?,displayZScale,catalogSha256?,packageManifestSha256?,boreholeSnapshotSha256?,sealedAt?}`。 | 单条读取以 URL 版本为准。草稿供 W1 资产管理及 W2 完整输入验证，密封由导入契约校验产生。 |
| P0-1 | `GET /projects/{p}/versions/{v}/assets` · `GET /projects/{p}/versions/{v}/assets/{a}` · `POST /projects/{p}/versions/{v}/assets` · `PATCH /projects/{p}/versions/{v}/assets/{a}` · `DELETE /projects/{p}/versions/{v}/assets/{a}` | 查询 `Asset` 或列表。草稿写请求为 multipart `metadata:AssetWrite{code,layerIndex,name,kind?,colorHex}` + `renderGlb` + `shellGlb`。修改可只传变更元数据或文件。成功创建 `201 Asset`、修改 `200 Asset`、删除 `204`。`Asset{id,modelVersionId,code,layerIndex,name,kind,colorHex,renderSha256,shellSha256,sharedGeometry}`。 | 只写草稿。编辑字段、层序冲突、哈希登记及文件完整性沿用导入校验。删除草稿资产按引用回收，不直接删除共享对象。 |
| P0-1 | `GET /projects/{p}/versions/{v}/assets/{a}/file?variant=render\|shell` | 下载二进制流，`ETag` 为内容哈希。 | 未登记的轨道 `404`。实体读取须经过项目与版本授权。 |
| P0-1 | `POST /projects/{p}/versions/{v}/publish` · `POST /projects/{p}/versions/{v}/rollback` · `GET /projects/{p}/version-publications` | 发布、回滚传 `{expectedRevision}` → `200 Publication{id,fromVersionId,toVersionId,action,actorId,publishedAt,projectRevision}`。列表返回该对象。 | 同项目 `READY` 版本可发布，已发布历史版本可回滚。修订不匹配或重复设置当前目标返 `409`。 |
| P0-2 | `POST /projects/{p}/package-imports` · `GET /projects/{p}/package-imports/{id}` | 同步 multipart `{label,files[]?,zip?}`，`files[]` 各带包内相对路径，与 ZIP 文件部件 `zip` 二选一。钻孔数据登记完成后可按 §2.4 预留字段关联。新版本 `201 ImportRun`，复用已登记内容 `200 ImportRun`。`ImportRun{id,status,version?,reused?,warnings[],createdAt,completedAt?,traceId}`。 | 两种上传形式共用校验。成功返回 `READY` 版本，另调发布接口。无钻孔数据也可通过。校验失败 `422`，`details` 带对象编码、文件路径、字段、期望和实际值。路径穿越和禁用内容必须拒绝。`shared_geometry=true` 属于可定位的提示。 |
| P0-3 | `POST /projects/{p}/analysis/section` | `SectionRequest{modelVersionId?,a:Point2,b:Point2,corridorHalfWidthM?}` → `200 SectionResult`。 | 单次固定一个版本，仅使用闭合壳轨；正式 B—B′ 验收要求 `skipped=[]`。 |
| P0-4 | `POST /projects/{p}/analysis/section-boreholes` | `SectionRequest` → `200 CorridorResult`，同时在 `SectionResult.corridor` 提供同一结果。 | 投影与剖面共享端点、法向和版本。独立接口不启动 GLB 求交，按原始层段返回追溯信息。 |
| P0-5 | `POST /projects/{p}/analysis/virtual-borehole` | `{modelVersionId?,point:Point2}` → `200 VirtualBoreholeResult`。 | 首版固定 `maxNeighbors=8`、`power=2`。按版本匹配有分层记录的钻孔。无可用孔返回空列表和明确计数。 |
| P0-6 | `GET /projects/{p}/section-bookmarks` · `GET /projects/{p}/section-bookmarks/{b}` · `POST /projects/{p}/section-bookmarks` · `PUT /projects/{p}/section-bookmarks/{b}` · `DELETE /projects/{p}/section-bookmarks/{b}` | `BookmarkWrite{modelVersionId,name,a,b,corridorHalfWidthM,retainedSide,displayZScale,camera,layerStates}` → `201/200 Bookmark{id,...BookmarkWrite,ownerId,updatedAt}`。列表 `200`，删除 `204`。 | 固定到已有版本，`retainedSide=LEFT/RIGHT` 随 A→B 定义。相机与图层状态校验见下。保存和恢复均按版本及所有者校验。 |
| P0-7 | `POST /projects/{p}/analysis/section`（复用 P0-3） | `SectionResult.objects[].rings[].vertices` 供填充面和二维绘制共用，`verticesRounded` 供论文核验。 | `objectCode` 稳定关联资产，`colorHex` 提供材质色，父环与深度明确区分孔洞、离散体及洞中岛。 |
| P0-8 | `POST /auth/login` · `GET /auth/me` | `{username,password}` → `200 {accessToken,tokenType,expiresInSeconds,user:{id,username,role}}`。`/me` 返回当前账户。 | 错误凭据统一 `401`。JWT 校验签名、有效期及账户状态，`expiresInSeconds=86400`。密钥和初始化密码通过运行环境注入。 |
| P0-8 | `GET /users` · `POST /users` · `PATCH /users/{id}` | 列表返回 `User{id,username,role,enabled,createdAt}`。创建 `{username,password,role}` → `201 User`，修改 `{role?,enabled?,password?}` → `200 User`。 | 仅 ADMIN 可操作。账户通过启停管理，响应中无密码或哈希。用户名冲突返 `409 USERNAME_CONFLICT`。 |
| P0-8 | `GET /actuator/health/liveness` · `GET /actuator/health/readiness`（应用根路径） | `200 {status:"UP"}` 或 readiness 不通过时 `503 {status:"DOWN"}`。 | liveness 反映进程状态，readiness 校验 Flyway 就绪及核心持久化依赖。Redis 不可用时按 §1.3 继续提供剖面直算。 |

### 2.3 分析和书签 DTO 细目

| DTO | 字段与语义 |
|---|---|
| `SectionResult` | `{modelVersionId,crsKey,algorithmVersion,a,b,lengthM,corridorHalfWidthM,plane,objects[],objectCount,ringCount,zRangeM,netAreaM2,skipped[],corridor}`。`plane={anchor:Point2,normal:{x,y,z},intersectionOffsetM}`，`anchor=a`、法向单位且 `z=0`。`intersectionOffsetM` 是数值求交参数。3D 裁剪面和 2D 环的世界坐标定位均使用 `anchor` 和法向，绘制位置见 §3.2。 |
| `SectionObject` | `{objectCode,layerIndex,name,colorHex,netAreaM2,bounds:{sMinM,sMaxM,zMinM,zMaxM}?,rings[]}`。按 `layerIndex` 排序。无交集的合法对象返回空环、面积 `0` 和空包围盒。读取错误或拓扑异常返回对象诊断，详见 §3.2。 |
| `SectionRing` | `{ringId,parentRingId?,depth,role,vertices,verticesRounded,netSign,areaM2}`。两套坐标均为有序 `[sM,zM][]` 闭合环，`vertices` 保留计算精度，`verticesRounded` 保留两位小数供论文核验。`role=EXTERIOR/HOLE`、`netSign=1/-1`。环 ID 在同一版本与分析指纹下稳定，供 2D/3D 高亮。 |
| `CorridorResult` | `{modelVersionId,crsKey,algorithmVersion,a,b,lengthM,corridorHalfWidthM,holeCount,segmentCount,holes[]}`。每孔 `{boreholeId,code,sourceRef,collar:Point3,totalDepthM,projected:Point2,sM,offsetM,segments[]}`。每层段 `{segmentId,sequenceNo,layerName,topDepthM,bottomDepthM,thicknessM,topElevationM,bottomElevationM,colorHex?,sourceRef}`。 |
| `VirtualBoreholeResult` | `{modelVersionId,crsKey,algorithmVersion,point,maxNeighbors,power,usedNeighbors,nearestDistanceM?,neighbors[],layers[]}`。邻孔为 `{boreholeId,code,distanceM,sourceRef}`。每层 `{layerName,topDepthM,bottomDepthM,thicknessM,colorHex,sampleCount,contributingNeighborCount,sources:[{boreholeId,segmentId,sourceRef}]}`。孔深都以正值米计。`sampleCount` 为层段条数，`contributingNeighborCount` 为去重孔数。 |
| `BookmarkWrite.camera` / `.layerStates` | `camera={positionM:Point3,targetM:Point3,up:{x,y,z},zoom}`。`positionM` 与 `targetM` 不重合，`up` 单位且与视线不共线，`zoom>0`。`layerStates=[{objectCode,visible,opacity}]`，不透明度在 `[0,1]`。`objectCode` 在指定版本内存在且唯一。 |
| `BoreholeSnapshot`（独立文件的数据契约） | `{sourceRef,crsKey,holes:[{code,name?,collar:Point3,totalDepthM,sourceRef,segments:[{sequenceNo,layerName,topDepthM,bottomDepthM,colorHex?,sourceRef}]}]}`。孔编码在快照内唯一，层段序号在孔内唯一，要求 `0 ≤ topDepthM ≤ bottomDepthM ≤ totalDepthM`。颜色为 `#RRGGBB`。重复层名和合法零厚保留。 |

### 2.4 包校验与 P1 接口边界

- 命名空间以 `catalog.json` 为入口。核对 `schema_version`、`layers[].code/index/name_cn/color_hex`、`glb.path`、`shell_glb.path`、`origin_restore.{x_origin_m,y_origin_m,z_origin_m}` 和 `origin_restore.display_recommendation.z_scale`。对象编码唯一，层序从 1 连续，颜色符合 `#RRGGBB`。坐标与倍率按《方案》§3 的工程约定校验，原点有限并与工程 CRS 和模型范围相容，倍率有限且转入显示属性。B—B′ 验收包覆盖 §3.5 所列八对象，新包按自身目录核验。渲染及壳文件均须通过 §3.1 校验。首版遇到 VTU、合并场景、`z20/` 或旧目录方言，返回带文件路径或字段的 `422 PACKAGE_INVALID`。正式 QA 输入按原始哈希在离线环境单独使用。
- 路径先统一并严格验证，再做存储解析。绝对路径、盘符、UNC 路径、`..`、越界、多次解码改义、规范化后重复路径及链接型文件均拒绝。包发生歧义时返回字段和规范化路径。校验失败时保留失败记录，不留下部分可见的模型版本。上限为 `10 GB / 500 文件`，通过流式读入累计文件数和容量。ZIP 上传及实际展开容量均受 `10 GB` 限制，文件数按展开内容计算。
- 通用钻孔采用独立文件，预留 `POST /projects/{p}/borehole-snapshots`，通过 multipart `{file}` 登记 §2.3 的 `BoreholeSnapshot`，返回 `201 {id,sha256,holeCount,segmentCount}`。导入可预留 `boreholeSnapshotId` 绑定同项目已登记快照，密封后更换快照生成新版本。W2 回归通过冻结的 12-04 SQLite 快照准备 QA 输入。
- P1 异步接口候选 `POST /projects/{p}/section-jobs`、`GET /projects/{p}/section-jobs/{id}`、`GET /projects/{p}/section-jobs/{id}/events`。提交复用 `SectionRequest`，返回 `202 Job{id,status,percent,traceId}`。详情含 `result?` 或定位错误。SSE 推送执行进度及终态，客户端断线后重新读取任务详情。异步导入可使用等价状态资源。W7 验收 CAS 认领与简单 SSE。
- P1 坐标接口候选 `POST /projects/{p}/coordinates/transform`，传 `{modelVersionId,direction,points:[Point3]}`，返回 `{sourceCrs,targetCrs,points:[Point3],traceId}`。工程 CRS 标识采用论文 CGCS2000 3° 37 带。局部米制与已投影工程坐标之间，按版本原点逐轴加减，往返差 `≤1 mm`。接口接受米制坐标，`displayZScale` 只用于场景显示。

## 3. 几何算法与 Golden Test

### 3.1 最小 GLB 解析器

1. 用户态解析 GLB 2.0 容器。按小端校验 `glTF` 魔数、版本、总长度、4 字节对齐和 JSON/BIN chunk，读取内嵌 BIN。拒绝外部 URI、Draco、未支持的必需扩展及 sparse accessor。校验所有整数偏移和元素计数，防止溢出和越界读。
2. 沿 `scene → nodes → mesh → primitives` 选择几何。正式八个壳均为无变换节点、单 indexed `TRIANGLES`（`mode=4`）。其它 primitive 类型及需应用节点变换的输入显式返回 `GLB_UNSUPPORTED`。
3. 对每个 primitive 按 `bufferView.byteOffset + accessor.byteOffset + i × stride` 解析。缺省偏移为 0，未指定 stride 时按紧密元素排列。核对元素对齐、stride、`componentType`、`type`、元素数量及 view/BIN 边界。只支持正式包组合 `POSITION=float32 VEC3`、`COLOR_0=normalized ubyte4`、`indices=uint32 SCALAR`。缺项、类型不同或其它 accessor 组合返回 `GLB_UNSUPPORTED`，诊断定位到 accessor 或属性。颜色数量须与顶点数量匹配。无符号索引先按非负宽整数读取，验证小于顶点数后才用于寻址。顶点有限，索引数大于零且是 3 的倍数。
4. 结果输出 Z-up 局部米制三角形，坐标读取后提升到 `double` 运算。核验八壳的三角形数、边界盒及资产关联。正式包存在非流形边，保留诊断计数并送求交环节。GLB 校验失败时报告文件、对象和 JSON 字段路径。

### 3.2 竖直剖面、结点化与环层级

1. 保留请求的有序工程端点 `A、B`。按同一版本原点 `O=(x0,y0,z0)` 向局部坐标平移。令 `L=|B-A|`、`u=(B-A)/L`，左法向 `n=(-u_y,u_x,0)`。未偏移的竖直面通过 `A` 与 `B`，对 B—B′ 对应局部 `y≈0`。求交用局部平面点 `(A.x-x0,A.y-y0,0) + 0.001 n`，偏移固定沿左法向 1 mm。
2. 对每个三角形顶点取有符号距离 `d=(P-A_offset)·n`。Python 参照只接受两顶点在 `±1e-9 m` 外且符号相反的边。用 `P=P_i+d_i/(d_i-d_j)·(P_j-P_i)` 求穿越点，恰有两个穿越点的面生成一条线段。点触、共面、零长以及未形成两点的面输出诊断计数。以壳体三角形为单位保留来源索引供核验。
3. 以 `1e-4 m` 的固定网格结点化交点。Python 端点键为 `round(coord × 1e4)` 的整数三元组，平局按偶数。合并相同端点键时保留代表点和来源，避免在工程坐标的大数上制造浮点抵消。将线段映射到 `(s,z)`，用 JTS 做二维交叉结点化和多边形构建。区分悬挂线、自交、重合边和多分支。JTS 的候选面边界要去除重复边界再恢复原始环集合，避免相邻面分别把同一边界计入。先用冻结 Python 对照 B—B′ 的环数、拓扑与面积，逐对象环数不一致即失败。
4. `s=(P.x-A.x)u_x+(P.y-A.y)u_y`、`z=P.z+z0`，其中 `P.xy` 与 `A.xy` 在同一局部坐标系。保持全精度做求交、结点化与几何计算，填充与绘制使用全精度环。论文核验按 Python 始终先将 `(s,z)` 各自舍入到 `0.01 m`，再用鞋带面积过滤 `<1 m²` 的碎环并计算净面积。W3 用该顺序重现 B—B′ 核验读数。API 同时提供同一环的全精度和两位小数坐标，论文面积与标高按两位小数坐标核验。
5. 用包围盒筛选潜在父环，以包含关系选择面积最小的严格父环。遇有边界接触或冲突时报告拓扑诊断。深度 0 为离散外轮廓，偶数深度统一逆时针并累加，奇数深度顺时针并扣除，深度 2 的洞中岛重新计入。净面积为各环 `netSign × areaM2` 之和。对方向、起始顶点及兄弟次序做稳定归一化后生成环 ID。闭合环首尾重复同一点，重复闭合点不重复计入面积或统计。
6. B—B′ 对齐冻结 Python 后，再把能力泛化到任意线。任意线将剖面多边形及其洞裁至闭区间 `0≤s≤L`，裁后重新确认闭合、层级和面积。无相交是可解释的空对象。壳缺失、解析失败或保留下来的线无法形成可信拓扑时记录对象诊断。正式 B—B′ 容许真实碎环过滤，要求对象齐全、`skipped=[]`。发布用数据与 Golden 报告均需保留对象级环数、标高范围、面积、过滤及异常计数。
7. 三维裁剪和二维图都以请求的未偏移剖面定位。前端按 `P(s,z)=(A.x+s·u_x,A.y+s·u_y,z)` 重建环，再应用工程原点平移、Z-up/Y-up 与显示缩放。1 mm 只影响后端求交采样。交换端点后重新按有序 A→B 确定 `s`、`t` 与 1 mm 偏移侧，并产生独立缓存键。

### 3.3 走廊钻孔投影

- 对版本快照中每口孔取 `D=(hole.x-A.x,hole.y-A.y)`、`s=D·u`、`t=D·(-u_y,u_x)`，投影点为 `(A.x+s·u_x,A.y+s·u_y)`。`t>0` 为 A→B 左侧。走廊仅按未舍入的 `|t|≤w` 入选，`w=corridorHalfWidthM`，含横向边界，允许 `s<0` 或 `s>L` 的孔入选。B—B′ 使用半宽 300 m。
- 按 `s`、孔编码排序，按孔中层段顺序返回。对每条层段计算 `topElevationM=collarZ-topDepthM`、`bottomElevationM=collarZ-bottomDepthM`、`thicknessM=bottomDepthM-topDepthM`。输出版本 ID、孔 ID、层段 ID 和 `sourceRef`。论文对照表中的模型煤3-1 顶底来自剖面环，在同一 `s` 上与孔内实测标高比较。投影孔是走廊对照，偏距进入报告。

### 3.4 虚拟钻孔 IDW

- 输入是工程平面点与版本。基于平面欧氏距离筛选有分层记录的孔，按距离再按孔编码排序，使用最近 8 口，可用孔不足时使用全部。复现冻结的 Python 函数，对计权距离取 `max(hypot(dx,dy),1e-6 m)`，`w=d^-2`，避免零距离除零。没有分层数据时返回 `usedNeighbors=0`、`nearestDistanceM=null`、空邻孔与层列表。
- 按去除首尾空白的同名地层归组，每条原始层段分别贡献其孔的权重。对 `topDepthM` 与 `bottomDepthM` 分别计算各自的 `Σ(w·depth)/Σw`，厚度按 `max(bottom-top,0)` 在舍入前计算。颜色沿用最靠近且提供颜色的同名记录，缺省 `#8d7358`，并保留孔 ID、层段 ID、记录数量和不同邻孔数。输出层按顶深稳定排序。核验读数单独取两位小数，B—B′ 中点的 `108.04 - 104.80` 与显示厚度 `3.23` 可因独立舍入而相差 `0.01 m`。

### 3.5 Golden 输入、逐对象指标与测试层次

W3 冻结基线清单。记录 `GeoMine3D` 与论文工程的 Git 修订、参照脚本与 Python 依赖版本、所有输入和预期输出的 SHA-256。固定 12-04 正式包及 `geometry`、`boreholes`、`virtual_borehole` 三组结果。复跑 Python 仅用于离线生产或审核 Golden，JUnit 与运行服务均读冻结输出或原始测试输入。比较失败输出对象、环、指标、期望、实测、差值与输入清单哈希。只在变更有单独评审和复跑证据时更新 Golden。

| 基线 | 来源与锁定内容 |
|---|---|
| 包与端点 | `backend-java/src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid/` 下 catalog、逐对象 render/shell/VTU。生产导入验收件只从原件取 catalog 及八对 render/shell，原件中的八个 VTU 单独用于离线 QA。现场核对 catalog SHA-256 为 `0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa`，对应八对 render/shell 哈希全部相同。端点 A `(37421672.485,4300144.085)`、B `(37434472.485,4300144.085)`，保留顺序。中点 `(37428072.485,4300144.085)`。 |
| 剖面与 VTU | `E:/thesis/thesis_writing/qa/chapter05_geomine3d_20261204/section_geometry_check/section_geometry_check.json`。脚本 `E:/thesis/experiments/scripts/chapter05/check_section_geometry_20261204.py`，服务参照 `backend/app/services/section_service.py`。QA JSON 固定逐对象环数、壳与 VTU 面积和标高。另按冻结的 Python 服务导出完整 `(s,z)` 环供拓扑比对，按同一包含规则补齐父环与方向。 |
| 钻孔及走廊 | 同 QA 目录的 `runtime/geomine3d_capture.sqlite`（SHA-256 `5f8649f9a594f31ab28c12f8f7f0bcfd0f0f3c73e1551200cc19e8c1af27aabf`）。只读导出一份版本化的 12 孔、268 层段快照。比对 `section_geometry_check/coal31_section_vs_borehole.json` 与 `_summary.json`，另导出所有参与投影的层段和来源 ID。参照 `check_section_boreholes_20261204.py`。 |
| 虚拟孔 | 同 QA 目录 `virtual_borehole_check.json`。脚本 `check_virtual_borehole_20261204.py` 调用 `backend/app/services/analysis_service.py::virtual_borehole`。当前服务源文件 SHA-256 与 QA 所记的 `9bbdca6d744bae46021f2565806c493e5779a0d78001053eebd56bca902bd7f8` 一致。基线包括邻孔顺序、距离、层结果及采样数量。 |

| 对象 | 环数 | Python 壳净面积（m²） | Python VTU 面积（m²） | 壳标高范围（m） |
|---|---:|---:|---:|---|
| L01 风积砂层 | 1 | 326773.00 | 326779.21 | 1114.69～1293.34 |
| L02 土层 | 2 | 219799.00 | 219782.81 | 1114.69～1282.14 |
| U04F1 砂岩 | 8 | 391213.80 | 391213.88 | 1074.78～1214.79 |
| U04F2 粉砂岩 | 7 | 170961.48 | 170959.91 | 1091.63～1199.64 |
| U04F3 泥岩 | 5 | 182877.90 | 182882.05 | 1083.88～1193.68 |
| C22 局部煤2-2 | 2 | 8109.00 | 8119.67 | 1112.93～1160.38 |
| L06 煤3-1 | 1 | 42698.00 | 42691.47 | 1073.18～1172.77 |
| L07 理论下伏层 | 1 | 920448.00 | 920458.35 | 1041.00～1170.84 |
| 合计 | 27 | 2262880.18 | 2262887.35 | 1041.00～1293.34 |

| 层次 | 验收 |
|---|---|
| JUnit 5 单元 | 八壳读取。截断 GLB、越界 accessor/索引、未支持扩展清楚报错。几何小样本覆盖斜线、同点、1 mm 偏移、非流形交汇、退化段、悬挂线、`<1 m²` 碎环、孔洞、洞中岛、离散轮廓。走廊覆盖正负偏距、边界、同点及逆序。IDW 覆盖同层多段、等距、零距、少于八孔和无孔。相同输入仅改变显示倍率，分析结果及缓存指纹一致。 |
| Java 对 Python 壳 Golden | 精确端点，长度 `12800.00 m`，8 对象、27 环、标高 `1041.00～1293.34 m`，无跳过层。逐对象编码和环数须精确一致，环数不一致即失败。孔洞和离散轮廓结构一致。对每对象及合计计算 `abs(Java壳面积 − Python壳面积) / abs(Python壳面积)`。`≤1e-6` 自动达标，`>1e-6` 且 `≤1e-4` 记录差异并交业主签收，该区间本身不阻断论文切换，`>1e-4` 判为失败。零面积对象另核对空环及零面积。 |
| 壳对 VTU 独立核验 | W4 用 Java 离线读取八个冻结 VTU 的四面体体网格，按论文参照的未偏移局部 `Y=0` 切片。对交多边形去重、排序、三角化，累加面片面积。逐对象计算 `abs(Java VTU切片面积 − 冻结Python VTU切片面积) / abs(冻结Python VTU切片面积)`，要求 `≤1e-4`。另计算 Java 壳与 Java VTU 的有符号总量差 `(shell-vtu)/vtu`，复现 `−3.17×10⁻⁶` 量级。报告留存两侧及基线的逐对象与总面积、标高及相对差。历史壳/VTU 总面积为 `2262880.18 / 2262887.35 m²`，其中 C22、L06 的跨轨差分别是 `−1.31427×10⁻³`、`1.5302×10⁻⁴`。 |
| 钻孔 Golden | 走廊 `±300 m` 12 孔、268 条层段，绝对偏距 `113.96～293.57 m`，逐孔核对里程、带符号偏距和层段来源。中点用 8 孔，第一邻孔 J707 `186.95 m`，煤3-1 顶深、底深、厚 `104.80 / 108.04 / 3.23 m`。同时比对冻结 JSON 中其他邻孔、样本数量和各层数值。煤3-1 剖面顶板沿用论文现稿取点和口径，西 `1078.70 m` → 东 `1171.06 m`，增幅 `92.36 m`。 |
| Testcontainers 与浏览器 | 分别验证 MySQL 迁移及事务、MinIO 去重、Redis 缓存与不可用降级、任务状态，以及接口和权限主链路。W4 复用工作台核验三维裁剪和二维剖面同线。W5/W6 分别验收材质填充、联动和书签恢复。截图与网络响应配对留存。 |

## 4. 包结构与依赖规则

```text
backend-java/
  src/main/java/<基础包>/
    api/
      auth/ project/ version/ asset/ packageimport/ analysis/ bookmark/ task/
      common/                 DTO 校验、错误映射、traceId、OpenAPI、安全入口
    domain/
      project/ model/ borehole/ section/ bookmark/ task/ audit/ identity/
      port/                   仓储、对象存储、缓存、时钟、事务及事件端口
    geometry/
      glb/                    GLB 容器、accessor、网格值对象
      section/                平面求交、JTS 结点化、环与面积
      borehole/               走廊投影、IDW
      coordinates/            工程坐标与局部坐标值对象、P1 变换
    infra/
      persistence/            MyBatis-Plus DO、Mapper、仓储适配、事务
      objectstore/            MinIO、流式暂存、哈希、回收
      cache/ task/            Redis、缓存租约、CAS 任务适配与简易 SSE
      security/ config/       JWT、依赖装配、健康指标
  src/main/resources/db/migration/
  src/test/                   几何、Golden、Testcontainers 与 HTTP 契约测试
```

- `api → domain`，Controller 只负责鉴权入口、DTO 校验与响应映射，用例的归属、状态和事务规则留在 `domain`。HTTP DTO、持久化 DO 彼此独立。
- `domain → geometry`，通过值对象、网格及计算结果调用。`domain` 定义访问仓储、字节流、事务、缓存和事件的端口，服务编排跨资源操作。核心域类型只依赖 Java 与必要的几何值对象。
- `geometry` 可单独执行单元与 Golden Test。JTS 仅在几何包内使用。GLB 读取接收受控字节输入和来源描述，MinIO 客户端、路径处理、Redis、MyBatis-Plus 和 Web 框架由外层提供。
- `infra → domain` 实现端口。Spring 配置作为装配入口，将实现注入用例。持久化实体、MinIO URL 和 Redis KV 结构保留在 `infra`。依赖图无环，测试从纯算法、领域用例到 HTTP 联调逐层验证。

### 4.1 截至 W4 的实际分包（as-built）

上文是目标规范树；本节登记当前代码实际落地的分包与差异理由，保证文档与代码一致，后续周项仍按上文补位。

```text
backend-java/src/main/java/com/geomine3d/
  api/        analysis/ asset/ audit/ auth/ borehole/ common/ packageimport/ project/ version/
  domain/     analysis/ audit/ borehole/ common/ identity/ model/ packageimport/ port/ project/
  geometry/   glb/ section/ vtu/（package-info）
  infra/      config/ objectstore/ packageimport/ persistence/ security/
```

- `domain/analysis`：W4 剖面、走廊钻孔与虚拟孔用例的编排入口（`AnalysisService`/`AnalysisModels`）。走廊投影与 IDW 目前以纯函数形式随该用例实现，未单建 `geometry/borehole`；原因是当前只有这一条调用链，提前拆包会留下无独立测试与第二消费方的空壳。若后续出现复用方或需要独立 Golden，再把纯几何部分迁入 `geometry/borehole`，用例只保留编排。
- `domain/packageimport` 与 `infra/packageimport`：交付目录、包清单、钻孔快照的契约值对象与解析/暂存端口放在 `domain`，Jackson 解析、路径规范化与清单生成实现放在 `infra`；这是按用例补充的分包，仍遵守 `api → domain → infra` 与端口倒置。`JacksonBoreholeSnapshotReader`、`JacksonDeliveryCatalogReader`、`JacksonPackageManifestBuilder` 是这三个端口的唯一实现。
- `domain/common`：跨用例共享的错误码、字段级诊断、分页与校验工具，避免各领域包重复定义异常语义。
- `api/audit` 与 `api/borehole`：审计追溯和钻孔快照查询各自按资源边界独立成包，与 `api/packageimport` 同级；二者只做鉴权、DTO 与响应映射。
- `geometry/vtu`：W3-04/G5 的离线 QA 独立路径，读取冻结 VTU 并复算切片面积，不进入任何服务请求链，只依赖 JDK 的 XML/zlib。
- 尚未落地的规范包：`api/bookmark`、`api/task`、`domain/section`、`domain/bookmark`、`domain/task`、`geometry/borehole`、`geometry/coordinates`、`infra/cache`、`infra/task`，按 W4-04～W7 周项补入；其中坐标变换为 P1。

## 5. 八周任务清单

### 5.1 实现纪律与可分派工作项

- 所有实现按 §4 的标准目录与分包开发。Java 源码、测试、迁移和配置放入各自的标准目录，按职责归入 `api/domain/geometry/infra`，并遵守依赖方向。
- 为业主的代码审阅编写适量中文注释。说明类和接口的职责，在关键业务逻辑及几何、坐标约定处解释原因，例如剖面法向与 1 mm 偏移、走廊与裁切范围、工程坐标与显示倍率。代码本身能直接表达的操作保持简洁。
- 8 周完整排期为 `2026-12-09` 至 `2027-02-03`。正文须在 2027 年 1 月下旬前收口，正式送审截稿为 `2027-01-31`。W8 的论文证据交接从 W4 闸门产生结论后前移办理，W7 工程化可后置或与 W8 并行，送审按正文节点推进。

`闸门` 列的 `G0–G6` 对应 §5.2。前端相关项只描述 Java 接口交接、依赖和可验收证据。

| 周 / 任务 | 优先级 | 输入与工作 | 验收标准 | 依赖 | 闸门 |
|---|---|---|---|---|---|
| W1-01 骨架和启动 | P0 | 《方案》§3、§7。搭 Java 21/Spring Boot 3，Compose 配 MySQL 8、Redis、MinIO。接健康探针和日志关联。 | 空环境 Compose 可启动，健康检查能反映可用性，错误响应与日志 `traceId` 可对应。 | — | G0 |
| W1-02 基础迁移 | P0 | §1 DDL。建项目、文件、模型、资产、钻孔与账户基础结构，梳理 P1 迁移顺序。 | Flyway 空库初始化成功，重启不重复应用。MySQL 测试覆盖项目归属、外键、唯一约束。 | W1-01 | G0 |
| W1-03 账户、登录和授权 | P0 | 按 §2 通过配置或启动脚本创建初始 ADMIN。交付登录、当前用户读取、基础用户管理和资源级 RBAC。 | 初始 ADMIN 可登录并管理账号。三角色权限测试通过。JWT 有效期 24 小时，到期重新登录，过期、无效签名、禁用账号和跨项目访问均按契约处理。 | W1-01、W1-02 | G0 |
| W1-04 项目与资产 CRUD | P0 | §1、§2、现有项目中心接入路径。实现草稿版本、项目 CRUD、资产 CRUD 和文件读取。 | HTTP 契约测试覆盖项目到版本到资产；跨项目读写受限；健康项目返回正确资产元数据与文件。 | W1-02、W1-03 | G0 |
| W2-01 导入校验与内容寻址 | P0 | §1.3、§2.4。用正式原包的目录和双轨 GLB 制作导入验收件，接文件夹 multipart 和 ZIP，共用流式读写及最小 GLB 校验。 | 两种入口成功导入同样的八对象，八对轨道共用哈希。超出 `10 GB / 500 文件`、VTU、合并场景、`z20/`、旧目录方言、不支持的 accessor、缺层、路径穿越及坐标倍率异常均有可定位错误。并发同包与失败回滚通过。 | W1-02～04 | G1 |
| W2-02 版本发布与回滚 | P0 | 同步导入产物、领域状态机和前台读取契约。 | 至少两个 READY 版本可交替发布和回滚。当前指针和履历原子提交，版本数据不可变，并发发布报告修订冲突。 | W1-04、W2-01 | G1 |
| W2-03 钻孔快照 | P0 | 12-04 冻结 QA SQLite、钻孔独立文件 DTO 和来源标识。准备只读 QA 快照、版本绑定和通用登记接口预留契约。 | B—B′ 的 12 孔、268 段可追溯到原孔和原层段。重导同快照复用版本，无钻孔也能形成 `READY`。 | W1-02、W2-01 | G1、G3、G4 |
| W2-04 审计 | P1（W2 交付） | 导入、发布和回滚用例，§1 审计表。 | 导入和版本更改可按项目追溯操作者、动作、版本或哈希、结果与 `traceId`。履历和审计均可查询核验。 | W1-03、W2-01、W2-02 | — |
| W3-01 冻结 Golden | P0 | 正式融合包、Python 脚本、QA JSON、钻孔快照。 | 可复跑的输入哈希清单和 Python 预期落定，逐对象面积、轮廓拓扑及逐孔数据可定位。 | W2-01、W2-03 | G2、G3、G4、G5 |
| W3-02 GLB 解析核心 | P0 | W2 导入校验、八壳、§3.1。实现可重复读取并与导入共用的三角形解析。 | 八壳单测通过，顶点、索引、三角形和边界与参照一致，错误定位清楚。 | W2-01、W3-01 | G2 |
| W3-03 交线、环与孔洞 | P0 | 解析网格、精确端点、§3.2、Golden。先对齐冻结 Python，随后实现任意线端点裁取。 | 纯 Java 几何模块通过 1 mm、端点逆序、拼环、孔洞扣除、非流形和面积对照。每个 B—B′ 对象的环数与 Python 一致，任意线裁后坐标在 `0≤s≤L`。 | W3-01、W3-02 | G2 |
| W3-04 VTU 对照原型 | P0 | 正式包中八个 VTU、冻结 Python 独立切片结果。建立 Java 离线 QA 路径。 | 可按对象输出 VTU 切片面积、标高和差值，定位偏差来源。 | W3-01、W3-03 | G5 |
| W4-01 剖面接口 | P0 | W3 核心、§2 `SectionResult`、项目与资产读取。 | 正式版本接口返回精确 B—B′、8 对象 27 环、两种精度的环坐标、完整拓扑和标高。HTTP Golden 按 §3.5 判定环数和面积，失败有定位错误。 | W2-02、W3-03 | G2 |
| W4-02 走廊接口 | P0 | 钻孔快照、端点、§3.3。接独立接口及合并响应。 | `±300 m` 得 12 孔、268 段，偏距 `113.96～293.57 m`，里程、标高及来源一致。额外验证端点外的孔按 `\|t\|≤w` 入选。 | W2-03、W3-01、W4-01 | G3 |
| W4-03 虚拟孔接口 | P0 | 钻孔快照、冻结的 Python IDW、§3.4。 | 中点邻孔、最近孔距和煤3-1 三项数值全部匹配。样本计数及来源可追溯。 | W2-03、W3-01 | G4 |
| W4-04 指纹与缓存 | P1（W4 交付） | §1.3、剖面与走廊合并 DTO。提供 Redis/DB 双层查询及同键单飞，覆盖版本更换。 | 同键复用，A/B 交换、任一端点或宽度变化、版本/算法变化均换键。验证并发、旧版本复用及 Redis 不可用时剖面直算。 | W1-01、W4-01、W4-02 | — |
| W4-05 浏览器接入与闸门取证 | P0 | 发布后的正式版本、W4 三个分析接口、W3 VTU 原型、复用工作台和 QA 模板。 | 浏览器证明精确 B—B′ 的三维裁剪与二维剖面同线，保留版本、端点、响应和截图。完成 §3.5 的 Java 独立 VTU 重算及 G5 报告，归档 G1～G6 证据与签收结论。 | W2-02、W3-04、W4-01～03 | G1～G6 |
| W5-01 填充面契约交接 | P0 | §2 `plane`、`SectionRing` 的全精度环、对象颜色与 B—B′ 样本。随 W5 验收。 | 消费方使用同一份 27 环数据完成三维和二维绘制，8 对象材质正确，保留孔洞和离散体。 | W4-01 | — |
| W6-01 书签和联动交接 | P0 | §2 书签 DTO、W4 同平面契约及角色权限。后端提供书签 CRUD 和历史版本恢复，随 W6 验收。 | ADMIN、EDITOR 可按授权保存。往返恢复精确端点、保留侧、倍率、相机和图层。保存后发布新版本，旧书签仍可读原版本。消费方能核对双向联动和过期请求处理。 | W1-03、W2-02、W4-01、W5-01 | — |
| W6-02 坐标服务 | P1 | 正式包原点及论文 CGCS2000 3° 37 带工程 CRS，按 W1–W6 余量安排。 | 局部米制与已投影工程坐标按原点平移，两方向往返差 `≤1 mm`，转换来源可追踪，显示倍率独立。 | W2-01 | — |
| W6-03 前端性能联测配合 | P1 | 固定版本与 GLB 响应、前端 W6 BVH 取证计划。提供不变的后台样本。 | 引擎负责方能在同输入上保存改造前后 P50/P95 与 FPS，测试记录含版本、样本和环境。 | W4-01、W5-01 | — |
| W7-01 工程化收口 | P0 | W1～W6 已实现后端接口与工作台联测链路。集成测试、OpenAPI、Docker、README、压测和已知限制。可与 W8 并行或排在论文交接之后。 | 干净环境运行 Compose，生成可用 OpenAPI。JUnit 5 / Testcontainers 和导入→发布→剖面→钻孔→书签 E2E 主链通过。压测记录环境、数据、吞吐、P50/P95 及错误率，供简历实测使用。 | W1-01、W2-02、W4-01～03、W6-01 | — |
| W7-02 异步任务与 SSE | P1 | §1.3、§2.4、导入和剖面用例。范围为 CAS 认领及简单 SSE。 | 同一任务并发 CAS 只有一个认领成功，浏览器可收到执行进度及终态。断线后可查询任务详情。 | W2-01、W4-01 | — |
| W8-01 论文 QA 证据交接（前移） | P0 | W4 签收后即交接逐对象对照、浏览器同线截图和图表来源。W5/W6 工程证据可随各自验收补入。 | 2027 年 1 月下旬前收口，`2027-01-31` 正式送审截稿。过闸门后按 Java 口径提供 5.2、5.4、图 5-3 与关联章节证据，图 5-6/5-7 可追溯到剖面和虚拟孔响应，图 5-5/5-8 由前端负责方补证。未过闸门按 FastAPI 口径定稿。 | W4-05；W7 工程交付独立推进 | — |
| W8-02 简历与面试证据交接 | P0 | 实现、测试、压测、契约、版本及 QA 记录。 | 能给出导入、几何、钻孔和工程化各项的可查证实现边界与实测结果。未实现项目据实标注状态。 | W7-01、W8-01；可纳入已完工 P1 证据 | — |

### 5.2 W4 末论文切换闸门

| ID | 必须留存的验收证据 |
|---|---|
| G0 工程前置 | Compose 启动、Flyway 迁移、JWT 业务主链可复跑。 |
| G1 导入与版本 | 浏览器实际访问的项目与版本 ID，按 12-04 正式包准备的导入件与冻结钻孔快照哈希，导入校验和发布履历。 |
| G2 剖面 | Java 响应含精确 A/B、`12800.00 m`、8 对象、27 环、`1041.00～1293.34 m`、无跳过层。每对象环数与 Python 精确一致，面积按 §3.5 判定并留存差值。 |
| G3 钻孔投影 | 走廊 `±300 m`、12 孔、268 段、绝对偏距 `113.96～293.57 m`。留存逐孔里程、偏距和层段追溯。 |
| G4 虚拟孔 | 精确中点，最近 8 孔，J707 为 `186.95 m`，煤3-1 顶/底/厚 `104.80 / 108.04 / 3.23 m`。 |
| G5 独立几何证据 | W4 完成 Java 独立 VTU 重算，逐对象与冻结 VTU 参照面积相对差 `≤1e-4`，Java 壳/VTU 的有符号总差复现 `−3.17×10⁻⁶` 量级。煤3-1 顶板沿用论文西 `1078.70 m`、东 `1171.06 m`。 |
| G6 浏览器同线 | 在复用工作台用同一组精确 B—B′ 端点调用 Java，证明三维裁剪与二维剖面在同一工程平面，同时记录版本、请求、响应与截图。W5 填充面和 W6 书签、联动按各自周验收。 |

W4 末由负责人按 G2–G6 的证据作论文切换决定。G0/G1 提供可复跑环境与正式输入。通过后立即按 Java 口径启动正文收口。W4 未通过则按已可复现的 FastAPI 核验版定稿，Java 项目按原计划继续。W2 审计、W4 缓存、W5 填充面、W6 书签与 W7 工程验收各按对应里程碑交付，论文按 W4 结论推进。

## 6. 已确认决策

| ID | 决策 | 落点 |
|---|---|---|
| Q01 | W4 浏览器闸门使用复用工作台证明三维裁剪与二维剖面同线。填充面和书签恢复分别在 W5、W6 验收。8 周从 `2026-12-09` 到 `2027-02-03`，正文须在 2027 年 1 月下旬前收口，`2027-01-31` 正式送审截稿。W7 工程化可后置或与 W8 并行，送审按正文节点推进。 | §5、G6、W4-05、W5-01、W6-01、W8-01。 |
| Q02 | 文件夹 multipart 和 ZIP 均支持。包上限 `10 GB / 500 文件`。VTU、合并场景、`z20/` 和旧目录方言在生产导入时返回可定位错误。GLB 最小解析器只支持正式包的 `POSITION float32`、`COLOR_0 ubyte4`、`indices uint32` 组合，其余返回 `GLB_UNSUPPORTED`。坐标和倍率按《方案》§3 合理区间校验。 | §1.3、§2.2、§2.4、§3.1、W2-01。 |
| Q03 | 论文回归使用冻结的 12-04 SQLite 快照。通用项目采用独立钻孔文件，预留登记和导入引用契约。接受真正无钻孔的 `READY` 版本。 | §1.3、§2.4、W2-03、W4-02、W4-03。 |
| Q04 | 环数必须逐对象与 Python 一致，任何不一致即失败。Java 对 Python 的壳净面积相对差 `≤1e-6` 自动达标，`>1e-6` 且 `≤1e-4` 交业主签收，该区间本身不阻断论文切换，超 `1e-4` 失败。DTO 同时提供论文两位小数环与供计算、绘制的全精度环。 | §2.3、§3.2、§3.5、W3-03、W4-01、G2。 |
| Q05 | 先对齐冻结 Python，再泛化任意线。任意线剖面裁至 `0≤s≤L`，走廊仅按 `\|t\|≤w` 入选。交换端点后按新的有序方向计算 1 mm 偏移。 | §3.2、§3.3、W3-03、W4-02。 |
| Q06 | P1 仅做局部米制与已投影工程坐标的互逆平移，往返差 `≤1 mm`。工程 CRS 采用论文 CGCS2000 3° 37 带，输入为米制坐标。 | §2.4、W6-02。 |
| Q07 | 审计与缓存分别按 W2、W4 交付，均在论文切换闸门之外。Redis 不可用时降级直算。W7 异步范围为 CAS 认领和简单 SSE，持久事件投递及补偿不在首版。压测产出实测报告，供简历使用，发布流程无压测阈值。 | §1.3、§2.4、W2-04、W4-04、W7-01、W7-02。 |
| Q08 | 配置或启动脚本创建初始 ADMIN，首版交付基础用户管理接口。ADMIN 全权，EDITOR 可导入、发布、回滚和保存书签，VIEWER 只读。JWT 有效期 24 小时，到期重新登录。 | §2.1、§2.2、W1-03、W2-02、W6-01。 |
| Q09 | 煤3-1 顶板沿用现稿，西 `1078.70 m`、东 `1171.06 m`。W4 完成 Java 独立 VTU 重算，逐对象面积相对差 `≤1e-4`，壳/VTU 总量有符号差复现 `−3.17×10⁻⁶` 量级即签收。比较对象按 §3.5。 | §3.5、W3-04、W4-05、G5。 |
