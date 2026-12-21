# GeoMine3D Java 后端（W1–W7）

本模块是 `backend-java/`，按 `docs/java-backend/BREAKDOWN.md` 与《方案》第五章实现。
W1–W6 已交付：**骨架/启动、Flyway、JWT + RBAC、项目/版本/资产 CRUD、交付包导入与契约校验、
版本发布/回滚、钻孔快照、审计、GLB/剖面几何、剖面/走廊/虚拟孔分析、剖面书签**。
W7 交付工程化收口：**Docker 全栈一键启动与实机验证、E2E 主链（JUnit IT + 实机脚本）、
OpenAPI 完整性、性能实测、README/已知限制**。

二期 M03 并入建模任务编排：`/api/v1/projects/{p}/modeling-tasks` 提交双表与参数、
`PENDING→RUNNING→SUCCEEDED/FAILED` 状态机、Docker 引擎执行、SSE 进度、失败重试与
engineProfile 追溯；详见 [M03_MODELING_TASKS.md](../docs/java-backend/M03_MODELING_TASKS.md)。

二期 M05 补齐结果回收与发布衔接：成功终态后同输入允许重跑、详情返回“已有同输入成功任务”
链接；同产物哈希按内容寻址复用 READY 版本（`versionReused`）；详情给出
版本/发布/回滚链接与 `projectRevision`；新增 `GET /modeling-tasks/{id}/audit`
串联提交→导入→终态→发布/回滚。首版**只做整任务重试，不支持取消**；
详见 [M05_RECOVERY_AND_RELEASE.md](../docs/java-backend/M05_RECOVERY_AND_RELEASE.md)。

Python 后端仍是数据核验参照；两套后端的项目 ID 相互独立，映射方式见 §10.1。
数据库只保存真实工程坐标；`display_z_scale`（正式包 20）只是显示属性，
不参与几何计算、分析 DTO 或缓存键。这一约定在 W3/W4 的几何实现中同样适用。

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

### 2.1 一键启动全栈（推荐）

```bash
cd backend-java
# 构建应用镜像并启动 db/redis/minio/app；--wait 会等 app readiness 变 healthy 才返回
docker compose --profile app up -d --build --wait

curl -fsS http://localhost:8080/actuator/health/readiness   # 200 {"status":"UP"}
curl -fsS http://localhost:8080/v3/api-docs > /dev/null     # OpenAPI 200
curl -fsS http://localhost:8080/actuator/health/liveness    # 200
```

首次启动会自动完成：MySQL 空库 Flyway 迁移（V1/V2）、MinIO 桶惰性创建、
初始 ADMIN（`admin` / `Admin@12345`，可用 `.env` 覆盖）。停止并清空：

```bash
docker compose --profile app down          # 保留数据卷
docker compose --profile app down -v       # 连数据卷一起删除
```

> 与其它工作区并行验证时，用独立的 Compose 项目和端口前缀，避免共享容器名/数据卷：
>
> ```bash
> GEOMINE_PREFIX=geomine3d-w7 MYSQL_PORT=13306 REDIS_PORT=16379 \
> MINIO_PORT=19000 MINIO_CONSOLE_PORT=19001 APP_PORT=18080 \
> docker compose -p w7-verify --profile app up -d --build --wait
> ```

仅启动依赖（本地 `mvn spring-boot:run` 时）：

```bash
docker compose up -d          # MySQL 8 :3306 / Redis 7 :6379 / MinIO :9000（控制台 :9001）
docker compose ps             # 三个容器应为 healthy
```

> 说明：正式环境请使用官方 `minio/minio` 镜像；本机 Docker Hub 已无法拉取该仓库，
> Compose 改用同源 MinIO 发行版的社区镜像 `elestio/minio`（MinIO RELEASE 2025-09-07），
> 应用使用标准 MinIO Java SDK，镜像替换不影响代码。

### 2.2 本地启动应用

```bash
export JWT_SECRET='please-change-me-at-least-32-bytes-long-secret'
export ADMIN_PASSWORD='ChangeMe@123'
mvn spring-boot:run
```

默认地址 `http://localhost:8080`：

- Swagger UI：`http://localhost:8080/swagger-ui.html`
- OpenAPI JSON：`http://localhost:8080/v3/api-docs`（`info.version=W7`）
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
- `MainChainE2EIT` 会导入真实 12-04 包；包不存在时自动跳过（不属于失败）。
  用 `-Dgeomine3d.package=...` 指向其它包目录。
- 当前共 **104** 个用例：OpenAPI 完整性 1、E2E 主链 1，其余为 W1–W6 单元/契约/真实包测试。

### 2.4 E2E 主链与性能实测脚本

```bash
# 对已启动的全栈（默认 http://localhost:8080）跑主链并做论文硬指标断言
python tools/e2e/main_chain.py \
  --base-url http://localhost:8080 \
  --package src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid \
  --bench --iterations 30

# 输出：stdout 的 PASS 摘要 + target/w7-live-report.json（含 P50/P95/P99）
```

脚本依次验证：ADMIN 登录 → 建项目 → 导入 12-04 包（8 资产/12 孔/268 段）→ 发布 →
剖面（8 对象/27 环/12800.00 m/1041.00–1293.34 m）→ 走廊（±300 m，12 孔/268 段，
绝对偏距 113.96–293.57 m）→ 虚拟孔（最近 J707 186.95 m，煤3-1 104.80/108.04/3.23 m）→
书签保存/读取。`--bench` 只输出延迟数字，不作发布闸门（Q07）。

W7 实机证据与性能表见 `docs/java-backend/W7-ACCEPTANCE.md`、`docs/java-backend/W7-PERFORMANCE.md`。

### 2.5 部署数据与一键登记

部署所需的完整数据随仓库保存在 `deploy-data/`，后端不依赖论文机路径：

- `deploy-data/deliveries/hybrid_five_unit_gpr_engineering_20261204/`：12-04 正式交付目录（其中 `hybrid/` 与 `src/test/resources/packages/.../hybrid/` 逐字节一致）；
- `deploy-data/deliveries/ch34_delivery_20261220/`：12-20 ch34 两套交付包 `hybrid_V2.zip`、`hybrid_safe.zip` 原件、`attachments/snapshot.json`（12 孔 / 268 段，sha256 `6dbdabd6…`）与原始 `导入说明.md` / `验收记录.md`（不含 explicit 包与日志）；
- `deploy-data/packages/modeling-demo-v8/`：资源源包（`catalog.json`、8 个渲染 GLB、`shells/`、`borehole_snapshot.json` 182 孔 / 765 段）；
- `deploy-data/qa/`：`engineering_layers/roadways.glb`、`working_faces.glb`、`engineering_alignment.json`（+0.321506 m）、`raw_records.csv`、`geomine3d_capture.sqlite`；
- `deploy-data/settlement/formal_8obj/`：`manifest.json`、`settlement_field.bin`、`settlement_field.npz`（模拟数据，4 阶段 / 8 对象 / 344047 顶点）；
- `deploy-data/settlement/ch34_hybrid_V2/`、`deploy-data/settlement/ch34_hybrid_safe/`：12-20 两套包的版本专属沉陷场生成物（同三件套，4 阶段 / 8 对象 / 634529 与 616981 顶点，`formal_8obj_pim_v1`）；
- `deploy-data/deliveries/ch34_C182_delivery_20261221/`：12-21 C182 核对版交付包 `hybrid_V2.zip`（73,042,646 B，catalog sha256 `68a0e547…`，package manifest `d7678290…`）、`attachments/snapshot.json`（12 孔 / 268 段，sha256 `6dbdabd6…`）、`README.md`、`交付说明.md`、`SHA256SUMS.txt`、`java.log`、`virtual.json`；
- `deploy-data/settlement/ch34_C182_hybrid_V2/`：C182 核对版专属模拟沉陷场生成物（同三件套，4 阶段 / 8 对象 / 1013770 顶点，`formal_8obj_pim_v1`；manifest `264ae115…`、bin `70c11e8d…`、npz `dcaaabe1…`）；
- `deploy-data/sql/borehole_log_segments_3268.sql`：与 `scripts/register-p5b-boreholes.sql` 配套的 3268 条层段 SQL 种子；
- `deploy-data/demo/bookmark-bb-prime.json`：示例书签「B—B′ 主剖面」（`modelVersionId` 占位由种子脚本替换）。

部署机在全 Docker 启动后执行一次（幂等，可重复执行）：

```powershell
# 仓库根目录；Python 3 + requests，且本机能 docker exec 访问 MySQL 容器
start-docker.bat seed
# 或直接调用种子脚本：
python tools/deploy/seed_demo_data.py --base-url http://127.0.0.1:18080/api/v1
```

脚本依次完成：ADMIN 登录 → 探测/创建项目「锦界煤矿三维地质模型」→ 探测/导入 12-04 正式包作为目标版本并在项目无活动版本时发布 → 探测/导入 v8 资源源版本（不改活动版本）→ 通过 `docker exec <container> mysql` 执行 `SET @project_id/@target_id/@source_id` + `register-p5b-boreholes.sql` + `borehole_log_segments_3268.sql` → `POST .../auxiliary-models`（`roadway` / `workingFace` / `alignment`）→ `POST .../settlement-fields`（`formal_8obj_pim_v1`）→ `POST .../section-bookmarks` → 最终断言并输出摘要 JSON。

- 已有项目 `7` / 版本 `7`（12 孔 / 268 段）时直接复用并补齐，不改已有数据；
- 全新空库时脚本自动建项目、导入两套包并完成全部登记，摘要输出实际 `projectId` / `targetVersionId` 与 `nextSteps`；如 ID 不是 `7/7`，把 `backend-java/.env` 的 `VITE_JAVA_PROJECT_ID` / `VITE_JAVA_VERSION_ID` 改成输出值后执行 `start-docker.bat rebuild`；
- `--mysql-container` 默认 `geomine3d-java-mysql`（可用 `--mysql-user` / `--mysql-password` / `--mysql-db` 覆盖）；`--mysql-container none` 打印完整 SQL 到 stdout 后非零退出，`--sql-only` 只生成/打印 SQL 不执行数据库与后续登记；`--skip-bookmark` 跳过示例书签；`--project-id` / `--version-id` 可显式指定；
- 验收口径：目标版本 12 孔 / 268 段，资源源版本 182 孔 / 765 段，`scope=RESOURCE` 182 孔 / 3268 段，附属模型 2 条（`shiftM=0.321506`、`shiftApplied=true`），沉陷场 4 阶段 / 8 对象 / 344047 顶点（`dataKind=simulated`），示例书签 1 条。

12-20 ch34 两套包（`hybrid_V2.zip` → label `ch34_20261220_hybrid_V2`，`hybrid_safe.zip` → label `ch34_20261220_hybrid_safe`）在已有项目内各建一个新的 READY 版本、默认**不发布**（`activeVersionId` 保持不变，可重复执行且全程幂等）：

```powershell
# 仓库根目录；Java 后端运行在 18080，Python 3 + requests，且可 docker exec 访问 MySQL 容器
python tools/deploy/import_ch34_packages.py --base-url http://127.0.0.1:18080/api/v1
# 密码默认取 DEMO_ADMIN_PASSWORD / ADMIN_PASSWORD 或 Admin@12345，也可显式 --password
```

脚本默认 `--project-id 7`（必须已存在，不新建；省略时按项目名「锦界煤矿三维地质模型」或唯一项目探测）、`--data-dir deploy-data`、MySQL `geomine3d-java-mysql / geomine3d / geomine3d / geomine3d`；对每个包按 `catalogSha256` + `boreholeSnapshotSha256=6dbd…` 复用或上传 ZIP 原件 + `attachments/snapshot.json`，断言 8 个资产、导入 `status=SUCCESS`、`state=READY`（`hybrid_V2` 0 条 shared 警告，`hybrid_safe` 8 条 `shared_geometry=true` 警告），再幂等补齐 182 孔 / 3268 层段资源（绑定资源源版本 8、基线层段版本 7）、2 条附属模型（`roadway` / `workingFace`，`shiftM=0.321506`）与版本专属模拟沉陷场 `formal_8obj_pim_v1`（4 阶段 / 8 对象，顶点数 `hybrid_V2` 634529、`hybrid_safe` 616981；manifest/data 强 ETag 与 304）。脚本只读/只加不删，`--skip-resource` / `--skip-aux` / `--skip-settlement` 可跳过对应步骤；`--publish` 仅显式启用，本次不使用。`QaEngineeringSource.requireTarget` 的允许清单同时包含 12-04 与 12-20 两套包的 `catalogSha256 + packageManifestSha256`，配准与 QA 文件指纹不变。

12-21 C182 核对版（`hybrid_V2.zip` → label `ch34_C182_20261221_hybrid_V2`）在已有项目内新建 READY 版本（默认**不发布**，全程幂等）：

```powershell
python tools/deploy/import_ch34_c182.py --base-url http://127.0.0.1:18080/api/v1
# 显式发布并更新前端 env（可选）：
# python tools/deploy/import_ch34_c182.py --publish --write-env backend-java/.env
```

- 脚本按 `catalogSha256=68a0e547…` + `boreholeSnapshotSha256=6dbdabd6…` 复用或导入（`archive` + `boreholeSnapshot`），断言 `status=SUCCESS`、`state=READY`、8 个资产（`L01,L02,U04F1,U04F2,U04F3,C22,L06,L07`）。
- 动态探测资源源版本（READY、182 孔 / 765 段、快照 `929eeda8…`）与 3268 条日志基线版本（部署机通常是 7，也兼容 9/10 等已绑定资源源的 3268 版本）；幂等插入 `borehole_resource_sources` 绑定并复制 3268 条 `borehole_log_segments`。
- **J613 仅新版本按候选孔口高程 `1259.34 m` 处理**：新版本 J613 日志 `surface_z_m=1259.34`、`collar_override_z_m=1259.34`，保持原深度（煤3-1 顶 / 底标高 `1101.57` / `1098.67 m`）；旧版本与资源源版本 8 的钻孔/日志逐项断言未变（旧版本 `collar_override_z_m` 保持 NULL）。
- **J1303、JB15、JB16** 零厚原始层段不重写、数量一致（零厚行计数新旧相等），煤厚为模型外推，仅供研究展示。
- 另登记附属模型 2 条（`shiftM=0.321506`、`shiftApplied=true`）与 C182 版本专属沉陷场 `formal_8obj_pim_v1`（`deploy-data/settlement/ch34_C182_hybrid_V2/`，4 阶段 / 8 对象 / 1013770 顶点；manifest/bin/npz 哈希固定，强 ETag 与 304）。
- `--publish` 时若项目 `activeVersionId` 已是新版本则跳过发布，否则带 `expectedRevision` 调用发布接口并断言 `activeVersionId`；既有发布履历与旧版本数据保留。`--write-env <path>` 仅在发布成功后原子更新 `VITE_JAVA_PROJECT_ID` / `VITE_JAVA_VERSION_ID` 行（保留其它行与编码）。`QaEngineeringSource.ALLOWED_PACKAGES` 已加入 C182 包组合，部署前需重建后端镜像。

相关工具默认路径同样指向 `deploy-data/`：`scripts/export_borehole_snapshot.py`（`--sqlite` 默认 `deploy-data/qa/geomine3d_capture.sqlite`）、`scripts/verify-p3-auxiliary.mjs`（QA 目录默认 `deploy-data/qa`，可用 `P3_QA` 覆盖）、`tools/settlement/{generate,validate,register}_settlement_field.py`（输入/输出默认 `deploy-data/qa`、`deploy-data/deliveries/.../hybrid`、`deploy-data/settlement/formal_8obj`）。层段 SQL 重新生成：`python backend-java/scripts/prepare-p5b-logs.py deploy-data/qa/raw_records.csv deploy-data/deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid deploy-data/sql/borehole_log_segments_3268.sql`。

---

## 3. 配置项

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `SERVER_PORT` | `8080` | 应用 HTTP 端口（本地可用 `SERVER_PORT=18080` 避开占用） |
| `APP_PORT` | `8080` | `docker compose --profile app` 时映射到宿主机的端口 |
| `GEOMINE_PREFIX` | `geomine3d-java` | Compose 容器名前缀（app 为 `<prefix>-app`）；并行验证时改掉可避免冲突 |
| `MYSQL_PORT` / `REDIS_PORT` | `3306` / `6379` | Compose 依赖的宿主机端口 |
| `MINIO_PORT` / `MINIO_CONSOLE_PORT` | `9000` / `9001` | MinIO API / 控制台宿主机端口 |
| `DB_URL` | `jdbc:mysql://localhost:3306/geomine3d?...serverTimezone=UTC` | MySQL 连接 |
| `DB_USERNAME` / `DB_PASSWORD` | `geomine3d` / `geomine3d` | 数据库账号 |
| `REDIS_HOST` / `REDIS_PORT` | `localhost` / `6379` | Redis（W4-04 分析缓存、W7-02 任务状态查询与健康探针） |
| `ANALYSIS_CACHE_ENABLED` / `ANALYSIS_CACHE_DB_ENABLED` | `true` / `true` | 分析结果 Redis 热层 / `section_results` 冷层开关；关闭后直算 |
| `ANALYSIS_CACHE_TTL` / `ANALYSIS_CACHE_FAILURE_BACKOFF` | `1h` / `10s` | Redis 结果 TTL；Redis 故障后的重试抑制窗口 |
| `ANALYSIS_CACHE_ALGORITHM_REVISION` | Maven 项目版本（如 `0.1.0-W1`） | 参与分析缓存指纹的实现版本；算法/几何实现或常量变化时改值即可整体换键 |
| `IMPORT_JOB_THREADS` / `IMPORT_JOB_QUEUE` | `2` / `16` | W7-02 异步导入执行线程与等待队列；队列满返回 503 |
| `IMPORT_SSE_TIMEOUT` / `IMPORT_SSE_POLL` | `3m` / `300ms` | SSE 连接最长存活时间与数据库轮询间隔 |
| `IMPORT_JOB_STALE_TIMEOUT` | `10m` | 启动补偿阈值：超时仍 PENDING/RUNNING 的任务标记 FAILED |
| `MINIO_ENDPOINT` | `http://localhost:9000` | MinIO 地址 |
| `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` | `minioadmin` / `minioadmin` | MinIO 凭据 |
| `MINIO_BUCKET` | `geomine3d` | 桶名，首次使用时惰性创建 |
| `JWT_SECRET` | 开发默认值 | **生产必须覆盖**，至少 32 字节 |
| `ADMIN_BOOTSTRAP_ENABLED` | `true` | 是否创建初始 ADMIN |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / `Admin@12345` | 初始 ADMIN；密码至少 8 位 |
| `OBJECT_STORE_TYPE` | `minio` | `minio` 或 `memory`（测试） |
| `JAVA_TOOL_OPTIONS` | `-XX:MaxRAMPercentage=75` | 容器内 JVM 堆上限按容器内存自适应 |

> 生产环境请务必替换 `JWT_SECRET` 与 `ADMIN_PASSWORD`，并通过密钥管理系统注入。

---

## 4. 包结构（BREAKDOWN §4）

```text
backend-java/
  src/main/java/com/geomine3d/
    GeoMine3DApplication.java               # 启动类（@MapperScan("com.geomine3d.mapper")）
    controller/
      analysis/ asset/ audit/ auth/         # Controller + SSE + HTTP DTO（dto/）
      bookmark/ borehole/ modeling/         # W2/W4/W6 HTTP 入口与事件流
      packageimport/ preference/            # 交付包导入、视觉偏好 HTTP 入口
      project/ settlement/ version/         # 项目/版本/发布/回滚、结算场 HTTP 入口
    service/
      identity/                             # AppUser/Role/Permission、登录与账户用例
      project/ model/                       # 项目、版本、资产、发布/回滚用例
      packageimport/ borehole/ audit/       # W2 领域值对象与用例
      analysis/                             # W4 分析用例与 DTO
      bookmark/                             # W6-01 书签值对象与归属/版本引用规则
      preference/                           # 视觉偏好校验与用例
      modeling/                             # 建模任务编排；engine/ 为引擎抽象
      task/                                 # 导入/建模任务状态用例
    port/                                   # 仓储、对象存储、事务、JWT、traceId 端口接口
    mapper/                                 # MyBatis-Plus Mapper 接口
    entity/                                 # MyBatis-Plus 数据库实体 DO
    repository/                             # MyBatis 仓储适配、分析结果存储、事务与 UTC 时间辅助
    common/
      web/                                  # 统一响应、错误映射、traceId、OpenAPI、If-Match
      domain/                               # 错误码、领域异常、校验、分页
    config/                                 # 配置属性、时钟、线程池、MyBatis-Plus、健康指标、MDC
    security/                               # JWT 过滤器、Security 配置、权限判定、ADMIN 初始化
    cache/                                  # Redis 分析缓存与编解码
    storage/                                # MinIO 与内存对象存储
    engine/                                 # Docker 建模引擎执行器、命令构建、进度解析
    importer/                               # catalog/快照 Jackson 读取、流式暂存、包清单
    task/                                   # 启动补偿任务
    geometry/
      glb/                                  # W2 最小 GLB 解析器（W3 复用）
      section/                              # W3 交线、拼环、孔洞与双精度环
      vtu/                                  # W3-04 VTU 离线 QA（不参与生产导入）
      package-info.java                     # W3/W4 坐标约定
  src/main/resources/db/migration/          # Flyway 迁移
  src/test/                                 # 单元 + Testcontainers + HTTP 契约 + E2E 主链
  tools/e2e/main_chain.py                   # 实机 E2E + 延迟实测脚本
  tools/golden/                             # W3 Golden 生成/核验脚本
  scripts/                                  # W2 实机导入、钻孔快照导出
```

依赖方向：`controller → service → port ← repository / security / storage / engine / importer / cache`，
`service → geometry`（GLB 解析）。HTTP DTO 与持久化 DO 相互独立；catalog/快照的 Jackson 方言留在
`importer`，`service` 只接收已校验值对象。

### 4.1 组件与主链

```text
                       ┌─────────────────────────────┐
 浏览器 / 脚本 ──HTTP──▶│ controller/ Controller + DTO│
                       │  auth project version asset  │
                       │  packageimport borehole      │
                       │  audit analysis bookmark     │
                       └──────────────┬──────────────┘
                                      │ 领域用例（事务边界）
                       ┌──────────────▼──────────────┐
                       │ service/  Service + 值对象   │
                       │  identity/project/package…   │
                       │  analysis/bookmark           │
                       └───────┬──────────────┬──────┘
                               │              │
                 ┌─────────────▼───┐   ┌──────▼─────────────┐
                 │ repository/     │   │ geometry/ GLB+剖面  │
                 │  mapper/ entity/│   │ 交线、拼环、IDW     │
                 │  MySQL / Flyway │   └────────────────────┘
                 │ storage/ MinIO  │
                 │ cache/ Redis    │
                 └─────────────────┘

主链：登录 ADMIN → POST package-imports（catalog 校验/内容寻址/钻孔快照）
     → POST versions/{v}/publish → POST analysis/section | section-boreholes | virtual-borehole
     → POST section-bookmarks（固定 modelVersionId）→ GET 书签恢复
```

- 对象存储只存内容寻址对象（`sha256/xx/<sha256>`）；数据库存业务元数据与工程坐标。
- 分析请求显式带 `modelVersionId`，只接受该项目的 READY 版本（含历史版本）；
  显示倍率 `displayZScale` 不参与坐标/面积/IDW 计算。

---

## 5. Flyway 迁移清单

| 版本 | 文件 | 内容 |
|---|---|---|
| V1 | `V1__core_schema.sql` | `app_users`、`file_blobs`、`projects`、`model_versions`、`model_assets`、`boreholes`、`borehole_segments`、`version_publications`、`section_bookmarks` |
| V2 | `V2__phase1_tables.sql` | `import_runs`（W2-01）、`section_results` / `section_jobs`（W7-02）、`audit_events`（W2-04） |
| V12 | `V12__borehole_collar_override.sql` | `borehole_log_segments` 增加可空 `collar_override_z_m`（仅用于目标版本资源覆盖孔口高程；NULL 走 `boreholes.collar_z_m` 原值，不回写源版本；旧版本行为不变） |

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
| DELETE | `/api/v1/projects/{p}/versions/{v}` | `VERSION_WRITE`（EDITOR/ADMIN） | 删除非活动历史版本 → `204`；活动/资源源/最后版本等冲突 `409`（详见 §6.5） |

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
| POST | `/api/v1/projects/{p}/package-imports` | `VERSION_WRITE` | 同步 multipart；新建 `201`，已登记内容复用 `200` |
| POST | `/api/v1/projects/{p}/package-imports/async` | `VERSION_WRITE` | W7-02 异步 multipart；`202` 返回 `PENDING` 任务 |
| GET | `/api/v1/projects/{p}/package-imports/{id}` | `PROJECT_READ` | 导入记录/任务详情（含 `status`、`progress`、`stage`、可定位 `errors[]`） |
| GET | `/api/v1/projects/{p}/package-imports/{id}/events` | `PROJECT_READ` | SSE：`progress`/`done`/`failed` 事件；断线重连重发当前状态 |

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

异步导入与进度（W7-02）：

```bash
# 提交：上传成功后立即返回 202 与 PENDING 任务
curl -X POST "http://localhost:8080/api/v1/projects/1/package-imports/async" \
  -H "Authorization: Bearer $TOKEN" \
  -F 'files=@catalog.json;filename=catalog.json' \
  -F 'files=@L01.glb;filename=L01.glb' \
  -F 'files=@L01_shell.glb;filename=shells/L01_shell.glb'

# 详情（断线后也能查）：status/progress/stage/errors/version
curl -s "http://localhost:8080/api/v1/projects/1/package-imports/12" \
  -H "Authorization: Bearer $TOKEN"

# SSE：先发当前快照，终态发 done/failed 后关闭；断线重连同一 URL 即可
curl -N "http://localhost:8080/api/v1/projects/1/package-imports/12/events" \
  -H "Authorization: Bearer $TOKEN"
```

任务在 `import_runs` 上走 `PENDING → RUNNING → SUCCESS/FAILED`，认领使用
`UPDATE ... WHERE status='PENDING'` CAS；进度写入 `diagnostics.progress/stage`。
重启时超过 `IMPORT_JOB_STALE_TIMEOUT` 仍为 PENDING/RUNNING 的任务标记 FAILED
（临时上传目录不跨进程，重新上传即可）。完整契约与取舍见
`docs/java-backend/W7-02_ASYNC_SSE.md`。

### 6.5 版本发布、回滚与历史版本删除（W2-02 / 版本管理）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/v1/projects/{p}/versions/{v}/publish` | `PUBLISH` | `{expectedRevision}` → `200 Publication` |
| POST | `/api/v1/projects/{p}/versions/{v}/rollback` | `ROLLBACK` | `{expectedRevision}` → `200 Publication` |
| DELETE | `/api/v1/projects/{p}/versions/{v}` | `VERSION_WRITE`（EDITOR/ADMIN） | 删除非活动历史版本 → `204`；失败沿用统一错误信封 + traceId |
| GET | `/api/v1/projects/{p}/version-publications` | `PROJECT_READ` | 发布/回滚履历，按时间倒序 |

- 目标版本必须属于项目且为 `READY`；回滚目标还必须在既往发布履历中出现过。
- `expectedRevision` 是项目级乐观锁；指针移动、履历与审计在同一事务提交。
- 重复设置当前生效版本、修订号过期、目标非 READY 均返回 `409`
  （`CONFLICT` / `REVISION_CONFLICT` / `VERSION_NOT_READY` / `ROLLBACK_TARGET_INVALID`）。
- READY 版本数据不可变：对 READY 版本写资产返回 `409 VERSION_IMMUTABLE`。
- 归档项目停止发布/回滚（`409 PROJECT_ARCHIVED`）。

**历史版本删除语义（`DELETE /api/v1/projects/{p}/versions/{v}`）**

前端入口：工作台版本下拉中非活动版本的「删除」（红色危险样式，确认后调用）；活动版本不提供可点击的删除。
权限：`VERSION_WRITE`（ADMIN/EDITOR；VIEWER 返回 `403 FORBIDDEN`）；成功返回 `204` 无响应体。

拒绝规则（均在事务内、锁定项目行后校验，返回统一错误信封与 traceId）：

| 条件 | 状态码 / code |
|---|---|
| 项目不存在，或版本不存在/不属于 URL 项目（跨项目不泄露存在性） | `404 NOT_FOUND` |
| 项目已归档 | `409 PROJECT_ARCHIVED` |
| 版本是项目当前活动版本（`projects.active_version_id = v`） | `409 CONFLICT`（“活动版本不能删除，请先设为其他版本/切换活动版本”） |
| 被其他版本的 `borehole_resource_sources.source_version_id` 引用（资源源版本） | `409 CONFLICT` |
| 删除后项目无任何版本（最后一个 READY/DRAFT） | `409 CONFLICT`（“至少需要保留一个版本”） |
| 该版本钻孔被其他版本的 `borehole_log_segments` 引用（异常数据保护） | `409 CONFLICT` |
| 关联的建模任务仍处于 `PENDING/RUNNING`，或被删除范围外的建模任务通过 `retry_of/input_ref_task_id` 引用 | `409 CONFLICT` |

清理顺序（单个事务，子表先删、父表后删）：

1. `section_jobs`（引用 `section_results` 复合外键，必须先删）→ `section_results`；
2. `modeling_tasks`（先清空删除范围内的 `retry_of`/`input_ref_task_id` 自引用，再删引用该版本或其 `import_runs` 的任务）→ `import_runs`（仅 `model_version_id = v` 的行；与版本无关的失败导入记录保留）；
3. `version_publications`：`to_version_id = v` 的履历行删除；`from_version_id = v` 的行保留并把 `from_version_id` 置 `NULL`（不留下孤儿，也不丢失其他版本的发布履历）；
4. `section_bookmarks`、`visual_preferences`、`auxiliary_models`、`settlement_fields`（按 `project_id + model_version_id`）；
5. `borehole_log_segments`（`model_version_id = v`）→ `borehole_resource_sources`（`model_version_id = v` 的目标行）→ `borehole_segments`（该版本钻孔的层段）→ `boreholes`；
6. `audit_events`：保留历史审计记录，仅把 `model_version_id = v` 的外键列置 `NULL`；
7. `model_assets` → `model_versions`；
8. **blob 回收**：删除前收集被删版本（`catalog/package_manifest/borehole_snapshot`）、`model_assets`（`render/shell/vtu`）、`auxiliary_models`（`file/alignment`）、`settlement_fields`（`data/manifest/npz`）引用的全部 SHA-256；删除 DB 行后按 `file_blobs.countReferences` 统计剩余引用，**仅无任何剩余引用时**删除 `file_blobs` 行并记录待删对象键；事务提交后再调用 `ObjectStore.delete` 删除 MinIO 对象（删除失败只记日志，不影响已提交的删除）。共享对象保留；
9. 项目 `revision` 自增（不要求 If-Match）；写入 `VERSION_DELETE` 审计事件（`model_version_id = NULL`，detail 记录被删版本 id/label/versionNo/state、各依赖清理计数与回收 blob 数）。

> 无需新增 Flyway 迁移（复用 V1–V12 的可空外键/约束；`audit_events.model_version_id` 与 `version_publications.from_version_id` 均可空）。
> 前端「设为活动」复用 `POST .../publish`：读取项目最新 `revision` 作为 `expectedRevision`，成功后刷新项目/版本列表；当前查看的版本保持不变。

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
# --sqlite 默认指向仓库内 deploy-data/qa/geomine3d_capture.sqlite，可显式覆盖
python scripts/export_borehole_snapshot.py \
  --out src/test/resources/boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json \
  --expect-holes 12 --expect-segments 268
```

### 6.7 审计（W2-04）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/v1/projects/{p}/audit-events?action=&limit=` | `PROJECT_READ` | 按项目查询导入/发布/回滚/版本删除审计 |

- 动作：`PACKAGE_IMPORT`、`VERSION_PUBLISH`、`VERSION_ROLLBACK`、`VERSION_DELETE`（以及 `AUXILIARY_REGISTER`、`SETTLEMENT_FIELD_REGISTER` 与建模任务动作）；结果 `SUCCESS` / `FAILED`。
- 成功审计与业务变更同事务；失败审计在回滚后单独写入，且不得覆盖原始错误（Q07：不作闸门）。
- `traceId` 与响应头 `X-Trace-Id`、日志 MDC 使用同一个 ID；可按项目核验。

### 6.8 健康与文档

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/actuator/health/liveness` | 进程存活，200 UP |
| GET | `/actuator/health/readiness` | MySQL、Redis、Flyway 无待应用迁移、MinIO 桶可用；任一不满足返回 503 DOWN |
| GET | `/v3/api-docs` / `/swagger-ui.html` | OpenAPI / Swagger UI |

OpenAPI 由 springdoc 自动收录全部控制器；W7 起 `info.version=W7`，并在
`OpenApiConfig` 中为**每个业务操作**统一声明 `400/401/403/404/409/422/500` 错误响应、
`ApiError`/`ErrorDetail` Schema 与 `X-Trace-Id` 响应头。`OpenApiDocumentationTest`
会断言 25 条业务路径（含书签、W7-02 异步与 SSE）全部在文档中，新增接口漏文档会直接失败。

### 6.9 分析接口（W4-01/02/03）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/v1/projects/{p}/analysis/section` | `PROJECT_READ` | 剖面：B—B′ 或任意线，返回对象、环、全精度顶点与面积 |
| POST | `/api/v1/projects/{p}/analysis/section-boreholes` | `PROJECT_READ` | 走廊：`|t|≤半宽` 的钻孔与层段（剖面响应同时内嵌 `corridor`） |
| POST | `/api/v1/projects/{p}/analysis/virtual-borehole` | `PROJECT_READ` | 虚拟孔：最近 8 孔、IDW power=2，保留来源追溯 |

```bash
curl -s -X POST "http://localhost:8080/api/v1/projects/1/analysis/section" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"modelVersionId":"1",
       "a":{"x":37421672.485,"y":4300144.085},
       "b":{"x":37434472.485,"y":4300144.085},
       "corridorHalfWidthM":300.0}'
# 虚拟孔请求：{"modelVersionId":"1","point":{"x":37428072.485,"y":4300144.085}}
```

- 请求体字段：剖面/走廊共用 `SectionRequest`（`modelVersionId`、`a`、`b`、
  可选 `corridorHalfWidthM` 默认 300）；虚拟孔为 `modelVersionId` + `point`。
- **W4-04 缓存**：三个接口按 `模型版本 + 有序端点 + 走廊半宽 + 算法名 + 实现版本` 指纹缓存。
  Redis 热层 → `section_results` 冷层（剖面/走廊）→ 直算；同键在单 JVM 内单飞。
  Redis 不可用时静默降级为直算，不返回错误。版本发布不清缓存（键含版本）。
  实现版本默认取应用版本号（`ANALYSIS_CACHE_ALGORITHM_REVISION` 可覆盖），
  代码/常量变化后旧键自然失效，避免跨版本复用旧结果。
  键规则、降级与 n=30 性能对比见 `docs/java-backend/W4-04_CACHE.md`。
- `modelVersionId` 必须是 URL 项目的 READY 版本；草稿返回 `409 VERSION_NOT_READY`，
  跨项目/不存在返回 `404 NOT_FOUND`。不提供项目默认版本的隐式选择。
- 剖面响应：`objectCount/ringCount`、逐对象 `rings`（`vertices` 全精度 `[s,z]`、
  `verticesRounded` 两位小数论文口径）、`bounds`、`netAreaM2`、`zRangeM`、
  `plane`（含 1 mm 求交偏移）与内嵌 `corridor`。
- 走廊响应：`holeCount/segmentCount`，逐孔 `sM` 与带符号 `offsetM`（A→B 左正右负）；
  论文硬指标为 ±300 m、12 孔、268 段、绝对偏距 113.96–293.57 m。
- 虚拟孔响应：`usedNeighbors`、`nearestDistanceM`、`neighbors[]`、`layers[]`
  （煤3-1 顶/底/厚 104.80/108.04/3.23 m）。距离与层深按冻结参照输出两位小数。

### 6.10 剖面书签（W6-01）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/v1/projects/{p}/section-bookmarks?page=&pageSize=` | `PROJECT_READ` | 普通账户仅自己的；ADMIN 返回全部（审计）；按 `updatedAt` 倒序 |
| GET | `/api/v1/projects/{p}/section-bookmarks/{b}` | `PROJECT_READ` | 所有者或 ADMIN；他人书签 404 |
| POST | `/api/v1/projects/{p}/section-bookmarks` | `BOOKMARK_WRITE` | 保存自己的书签 → `201 Bookmark` |
| PUT | `/api/v1/projects/{p}/section-bookmarks/{b}` | `BOOKMARK_WRITE` | 全量替换自己的书签 → `200 Bookmark` |
| DELETE | `/api/v1/projects/{p}/section-bookmarks/{b}` | `BOOKMARK_WRITE` | 删除自己的书签 → `204` |

**权限矩阵（Q08 业主裁决）**：ADMIN、EDITOR 可保存并管理**自己的**书签；
VIEWER 只读，不能新增、修改或删除书签（写操作在鉴权入口返回 `403 FORBIDDEN`），
但可读取自己名下的书签。ADMIN 可读取全部账户的书签以便审计，但 PUT/DELETE
仍只作用于自己的书签；读取他人书签返回 `404 NOT_FOUND`（不泄露存在性）。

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
| 导入（`VERSION_WRITE`）/ 发布 / 回滚 / 删除历史版本 | ✓ | ✓ | — |
| 书签（仅自己的；ADMIN 可读全部） | ✓ | ✓ | — |
| 归档项目（`PROJECT_ARCHIVE`） | ✓ | — | — |
| 账户管理 | ✓ | — | — |

> W2 业主裁决：EDITOR 归档权限收紧为仅 ADMIN（`Permission.PROJECT_ARCHIVE`），
> 权限矩阵测试与 HTTP 403 用例同步覆盖。
>
> W6-01 复核：按 Q08 业主裁决，VIEWER 保持只读，`BOOKMARK_WRITE` 仅 ADMIN/EDITOR；
> VIEWER 仍可读取自己名下的既有书签，写操作返回 403。书签另按 `owner_id` 隔离。

- 角色到权限的映射集中在 `service/identity/Role`；接口用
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
  这是对 §2.2 “固定到已有版本”的具体化，已获业主确认；读取时会再次复核引用。
- 书签缺省值：`corridorHalfWidthM=300`、`displayZScale=目标版本显示倍率`。
- Q08 业主裁决：书签写操作仅 ADMIN/EDITOR；VIEWER 只读，但可读取自己名下的既有书签。
  ADMIN 可读全部但不可改删他人书签。

### 8.2 W2 实现要点（业主裁决 Q03–Q09）

1. **导入默认同步，另有异步任务入口**：`POST package-imports` 一次完成暂存、校验、
   内容寻址与登记；W7-02 新增 `POST package-imports/async`（`202` + CAS 认领 +
   SSE 进度），同步入口语义不变。详见 `docs/java-backend/W7-02_ASYNC_SSE.md`。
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
10. **历史版本删除**：`VersionDeletionService` 在单事务内锁项目行后按外键顺序清理版本级依赖，
   保留历史审计（外键置空）与共享 blob，仅回收无引用 blob/对象；活动版本、资源源版本、
    最后一个版本与进行中/被外部引用的建模任务返回 `409`，不产生 `500`。详见 §6.5。

---

## 9. 测试覆盖摘要

当前 `mvn test` 共 **267** 个用例（3 个 Golden/实机用例在未提供冻结输入或外部条件时自动跳过），
含 Testcontainers MySQL、真实 12-04 包导入、OpenAPI 完整性与 W7 主链 E2E。
本分支新增 `VersionDeletionApiTest`（7 项，全部通过）；dev 基线既有
`BoreholeSnapshotApiTest.collarOverrideOnlyAffectsTargetVersionResourceView` 因快照中无 `J109` 失败，与本功能无关。

| 测试类 | 覆盖 |
|---|---|
| `JwtServiceTest` | 签发/解析、24h、过期、错误签名、弱密钥 |
| `RolePermissionTest` | ADMIN/EDITOR/VIEWER 权限矩阵（含归档仅 ADMIN） |
| `SchemaHealthIndicatorTest` | Flyway 无迁移/待迁移 → DOWN；正常 → UP |
| `FlywayMigrationTest` | 空库迁移 12 个版本、重启不重复、validate、19 张表齐全 |
| `SchemaConstraintTest` | 用户名唯一、项目归属复合外键、版本/资产唯一、READY CHECK、钻孔 CHECK/FK |
| `QaEngineeringSourceTest` | QA 文件指纹单比特/截断拒绝、允许包清单（含 12-21 C182 包）与未知组合拒绝 |
| `AuthApiTest` | 登录、`/me`、错误密码、过期/错误签名、禁用账号、VIEWER 只读、ADMIN 账户管理、traceId 透传 |
| `ProjectApiTest` | 项目 CRUD、修订号冲突、归档、草稿版本编号、跨项目 404、EDITOR 归档 403 |
| `AssetApiTest` | 资产 CRUD、multipart 校验、文件下载/ETag、内容寻址共享、删除回收、READY 不可变、跨项目 404、VIEWER 权限 |
| `GlbReaderTest` | 正式 accessor 组合、截断/坏魔数、索引越界、未支持 accessor/属性/sparse、节点变换、非索引、Draco、外部 buffer；真实 L01 壳 8403 顶点/16828 三角形 |
| `PackageImportApiTest` | 文件夹/ZIP/包装目录导入、8 对象登记（合成包）、shared_geometry 提示、未消费 VTU/z20 提示、同包复用、缺文件/坏 GLB/颜色/层序/z20/旧方言/VTU/路径穿越的可定位 422、失败不留版本、VIEWER/EDITOR 权限 |
| `PackageImportConcurrencyTest` | 两线程并发同包 → 唯一版本 + 一方复用（真实事务提交/回滚，无 `@Transactional`） |
| `PackageLimitApiTest` | 文件数超限/总体积超限 → `413 PACKAGE_TOO_LARGE` |
| `RealPackageImportIT` | 12-04 正式 hybrid 包（35 文件）实机导入：8 对象、八对 shared_geometry、12 孔 268 段、发布、审计 |
| `PublicationApiTest` | 两个 READY 版本交替发布/回滚、指针与履历、修订冲突、回滚目标校验、READY 不可变、归档停止发布、VIEWER 403、跨项目 404 |
| `VersionDeletionApiTest` | 历史版本删除：活动版本 409、资源源版本 409、最后版本 409、跨项目 404、VIEWER 403/EDITOR/ADMIN 204；清理资产/钻孔/日志/附属/沉陷/书签/偏好/剖面缓存/导入记录与建模任务；发布履历与审计保留（`VERSION_DELETE`）；共享 blob 保留、唯一 blob 与对象回收；发布切换后删除旧版本 |
| `BoreholeSnapshotApiTest` | 12 孔 268 段、版本绑定、来源标识、顶底深度/标高、同快照复用、无钻孔 READY（Q03）、CRS/深度校验、`collar_override_z_m` 仅作用于目标版本且不改旧版本 |
| `AuditApiTest` | 导入/发布/回滚审计、action 过滤、traceId 与响应头一致、失败导入 FAILED 记录 |
| `AnalysisGoldenApiIT` | 12-04 真实包 HTTP Golden：8 对象/27 环、逐对象面积与全精度顶点、走廊 12/268、虚拟孔三项数值 |
| `BookmarkApiTest` | 书签 CRUD 往返、默认半宽/倍率、分页排序、按所有者隔离、ADMIN 审计读取、VIEWER 写操作 403 且可读自己的书签、跨项目/跨版本 404、草稿版本拒绝、失效版本引用可定位错误、归档项目停止新增/修改、发布新版本后旧书签仍读原版本、相机/图层/端点字段校验 |
| `OpenApiDocumentationTest` | `/v3/api-docs` 含全部 23 条业务路径（含书签），每个操作声明统一 4xx/5xx 错误响应、`ApiError`/`ErrorDetail` Schema 与 `X-Trace-Id` 头 |
| `MainChainE2EIT` | W7 主链：ADMIN 登录 → 12-04 导入 → 发布 → 剖面 8/27 → 走廊 12/268 → 虚拟孔三项 → 书签保存/读取往返；输出可核验摘要与 JSON 报告 |
| `HealthApiTest` | liveness/readiness 及 db/schema/objectStore 组件 |

---

## 10. 已知限制与后续衔接

### 10.1 Python 项目与 Java 项目/版本的身份映射

- Python 后端项目使用 UUID，Java 后端项目/版本使用自增数值 ID，两套库相互独立，
  **没有自动映射表**。跨文档引用 12-04 数据时使用不随导入变化的哈希
  （catalog `0f335cc8…`、包清单 `ebb32e1c…`、钻孔快照 `6dbdabd6…`/`dafb5334…`）
  与版本原点，而不是数据库自增 ID。
- 前端项目中心是否切换到 Java 项目、或保留 Python 项目并维护
  `projectId → Java project/version` 映射，仍是产品层待决事项（承接 Q-W405-4）。
  在决定前，工作台需显式配置 `VITE_JAVA_PROJECT_ID` / `VITE_JAVA_VERSION_ID`。
- 重新导入同一包会得到新的 Java 项目/版本 ID，但上述哈希、原点与 12 孔/268 段计数不变。

### 10.2 功能边界（按 BREAKDOWN 优先级）

- **W4-04 分析缓存已交付**：剖面/走廊/虚拟孔按“版本 + 有序端点 + 走廊半宽 + 算法名 + 实现版本”
  指纹走 Redis 热层 → `section_results` 冷层 → 直算；Redis 不可用时静默降级直算。
  键与性能对比见 `docs/java-backend/W4-04_CACHE.md`。
- **W7-02 异步导入与 SSE 已交付**：`POST package-imports/async` 返回 `202`，
  `import_runs` 走 `PENDING → RUNNING → SUCCESS/FAILED`，`UPDATE ... WHERE status='PENDING'`
  CAS 认领，SSE 推送进度与终态；重启时超时任务标记 FAILED（需重新上传）。
  剖面任务入口仍未提供（V2 预留 `section_jobs`）。详见 `docs/java-backend/W7-02_ASYNC_SSE.md`。
- **M05 建模回收的首版边界**：支持“失败任务整任务重试”，不支持“仅重试导入阶段”；
  不支持用户主动取消建模任务（单次约 60–80 秒，超时由启动补偿标 FAILED）。
  成功终态后同输入可再次提交并真实重跑；只有产物字节一致时才复用既有 READY 版本。
  详见 `docs/java-backend/M05_RECOVERY_AND_RELEASE.md` §6。
- **W6-02 坐标服务未实现（P1）**：只提供真实工程坐标；局部米制与 CGCS2000 3° 37 带
  的互逆平移未做接口。
- **VTU 仅离线 QA**：生产导入只登记渲染轨与闭合壳；包内 `vtu/`、`z20/`、
  `model_combined.glb` 只计入包清单并给 warning。W3-04 的 VTU 切片对照走
  `geometry/vtu` + `VtuSliceGoldenTest`，不进入运行时接口。
- **显示倍率语义**：`displayZScale` 只是显示属性（catalog 基准 20），不进入几何/IDW/
  面积/缓存键。书签保存的是用户当前倍率（例如 40），恢复时原样返回；是否应只记录
  基准 20 仍需业主确认。

### 10.3 运行与运维

- MinIO 先写对象后写 DB：DB 事务回滚可能留下孤儿对象；导入失败不会产生可见版本，
  但在途上传保护/对象回收未做。
- 交付包限额在应用层执行（10 GB / 500 文件），单文件没有独立上限；生产反向代理/网关
  还需配置等价的请求体上限。
- 未实现首登强制改密、最后一个 ADMIN 保护、账户删除（仅启停用）。
- 旧资产单文件上传接口（`POST/PATCH .../assets`）尚未接 GLB 结构校验；
  最小解析器目前只用于交付包导入。
- 书签引用的版本可通过 `DELETE /api/v1/projects/{p}/versions/{v}` 删除（仅非活动、非资源源、非最后版本）；
  删除版本会同步清理该版本书签。数据库维护/历史清理遗留的失效引用仍由
  `VERSION_REFERENCE_MISSING` 防御性错误路径覆盖，读取时返回 `404` + `details[field=modelVersionId]`。
- 书签列表默认 `pageSize=50`、上限 100；前端若不做分页，超过 50 条只能看到第一页。
- `viewState` 等前端视图偏好保存在浏览器 localStorage（按项目+书签 ID），
  跨设备只能恢复书签契约内的字段。
- 性能数字（`W7-PERFORMANCE.md`）来自单机顺序请求，只作简历/验收参考；
  按 Q07 不设发布闸门，也不代表并发吞吐上限。

### 10.4 已裁决行为（不是缺陷）

- **Q08**：VIEWER 只读。书签写操作仅 ADMIN/EDITOR；VIEWER 可读取自己名下的既有书签，
  但 POST/PUT/DELETE 返回 `403 FORBIDDEN`；书签按 `owner_id` 严格隔离。
- 发布/回滚使用项目级 `expectedRevision` 乐观锁；`READY` 版本不可变。
- 同一包并发导入由唯一键收敛，失败方回滚后复用；`GET package-imports/{id}` 的
  `reused` 固定为 `false`（未持久化）。
- 发布履历列表的 `projectRevision` 为 `null`（表不保存历史修订号）；发布/回滚响应返回
  操作后修订号。

---

## 11. W7 交付证据

| 文档 | 内容 |
|---|---|
| `docs/java-backend/W7-ACCEPTANCE.md` | Docker 实机验证、E2E 主链输出、测试与 OpenAPI 证据、清理清单 |
| `docs/java-backend/W7-PERFORMANCE.md` | 剖面/走廊/虚拟孔 P50/P95/P99、环境与方法、口径限制 |
| `docs/java-backend/W2-ACCEPTANCE.md` | 导入/发布/钻孔/审计实机证据 |
| `docs/java-backend/W4-ACCEPTANCE.md` | 三个分析接口与 Golden 逐项对照 |
| `backend-java/target/w7-e2e-main-chain-report.json` | JUnit E2E 机器可读报告（运行后生成） |
| `backend-java/target/w7-live-report.json` | 实机脚本报告（含延迟，运行后生成） |

复跑顺序建议：

```bash
# 1) 全栈
docker compose --profile app up -d --build --wait
# 2) 全量测试（含 Testcontainers + E2E 主链）
mvn test
# 3) 实机 E2E + 性能
python tools/e2e/main_chain.py --bench --iterations 30
```
