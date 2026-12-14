# W7-01 工程化收口验收记录

- 分支：`xinao-seven/java-backend-w7-closeout`（基线 `xinao-seven/java-backend-integration` @ `f2f9a2f`）
- 日期：2026-12-10（本机 UTC+8）
- 范围：Docker 交付、E2E 主链、OpenAPI 完整性、性能实测、README/已知限制、清理
- 结论：**通过**。干净环境一条命令启动 db/redis/minio/app，readiness 200；
  JUnit 与实机脚本的导入→发布→剖面→走廊→虚拟孔→书签主链均通过论文硬指标。

## 1. Docker 交付与干净环境验证

### 1.1 交付形态

| 文件 | 变化 |
|---|---|
| `Dockerfile` | 多阶段构建（Maven 3.9/Temurin 21 → Temurin 21 JRE）；非 root UID 10001；`-XX:MaxRAMPercentage=75`；内置 readiness `HEALTHCHECK` |
| `docker-compose.yml` | `app` profile 增加 `healthcheck`（readiness）、`stop_grace_period`；依赖 `service_healthy`；容器名与宿主机端口可用 `GEOMINE_PREFIX` / `*_PORT` 覆盖，便于并行验证 |
| `.dockerignore` | 排除 `target/`、`.git/`、日志、IDE 文件，构建上下文约 2 MB |
| `scripts`/README | 一键命令、隔离验证命令、健康检查与 OpenAPI 地址 |

### 1.2 干净环境一条命令

为避免影响其它工作区正在使用的 `geomine3d-java-*` 容器，本次用独立 Compose 项目
`w7-verify`、独立数据卷和端口（应用 `18081`）验证；删除环境后从零启动：

```bash
docker compose -p w7-verify --profile app down -v

GEOMINE_PREFIX=geomine3d-w7 MYSQL_PORT=13306 REDIS_PORT=16379 \
MINIO_PORT=19000 MINIO_CONSOLE_PORT=19001 APP_PORT=18081 \
docker compose -p w7-verify --profile app up -d --build --wait
```

实测：

| 项 | 结果 |
|---|---|
| 命令退出码 | `0`（`--wait` 等到全部 healthy） |
| 耗时 | **24 s**（镜像层已缓存；首次全量构建约数分钟，取决于 Maven 依赖下载） |
| 容器 | `geomine3d-w7-app` / `-mysql` / `-redis` / `-minio` 全部 `healthy` |
| 应用镜像 | `w7-verify-app`，`sha256:b7a483f4…`，596,296,810 bytes |
| Flyway | 空库自动应用 V1/V2：`Successfully applied 2 migrations … now at version v2` |
| 初始 ADMIN | `AdminBootstrapRunner` 创建 `admin` |
| MinIO | 首次 readiness 时惰性创建桶 `geomine3d` |
| 应用启动 | `Started GeoMine3DApplication in 5.226 seconds` |

### 1.3 健康检查与 OpenAPI

```text
GET /actuator/health/liveness   → 200
GET /actuator/health/readiness  → 200
{"status":"UP","components":{
  "db":{"status":"UP","details":{"database":"MySQL","validationQuery":"isValid()"}},
  "objectStore":{"status":"UP"},
  "readinessState":{"status":"UP"},
  "redis":{"status":"UP","details":{"version":"7.4.12"}},
  "schema":{"status":"UP","details":{"version":"2","description":"phase1 tables"}}}}

GET /v3/api-docs → 200，120,685 bytes，info.version=W7，23 条业务路径
```

`docker compose --profile app up -d --build --wait` 的 `--wait` 以 app 的 readiness
为准，因此“命令返回”即代表 MySQL/Redis/MinIO/Flyway 全部可用，修复了 W1 只验证依赖
容器、未验证 app 容器的遗留问题。

## 2. E2E 主链

原始输出已归档（`docs/java-backend/captures/`）：`w7-live-e2e-run.txt`、
`w7-live-report.json`、`w7-docker-clean-up.log`、`w7-final-test-summary.txt`、
`w7-openapi-summary.json`。

### 2.1 JUnit + Testcontainers（可复跑、可移植）

`src/test/java/com/geomine3d/e2e/MainChainE2EIT.java` 使用 Testcontainers MySQL 8 +
内存对象存储，真实导入 12-04 包（35 文件）+ 冻结钻孔快照，随后发布、调用三个分析接口并
保存/读取书签。12-04 包不存在时通过 `Assumptions` 跳过；`-Dgeomine3d.package=...`
可指向其它包目录。实测输出：

```text
================ W7 E2E MAIN CHAIN ================
  PASS  login ADMIN  |  userId=1 role=ADMIN
  PASS  create project  |  id=1 revision=0
  PASS  import 12-04 package  |  version=1 assets=8 holes=12 segments=268
  PASS  publish version  |  action=PUBLISH to=1
  PASS  section B-B'  |  objects=8 rings=27 lengthM=12800.0 zRange=1041.0..1293.34
  PASS  corridor +/-300m  |  holes=12 segments=268 absOffset=113.96..293.57 m
  PASS  virtual borehole midpoint  |  nearest=J707 186.95 m 煤3-1=104.80/108.04/3.23 m
  PASS  bookmark save/read  |  id=1 version=1 retainedSide=LEFT listTotal=1
  report: backend-java/target/w7-e2e-main-chain-report.json
===================================================
Tests run: 1, Failures: 0, Errors: 0, Skipped: 0
```

> 自增 ID 随测试库中已执行的用例数变化（全量 `mvn test` 时可能是 project/version=32），
> 断言只依赖哈希、计数与论文数值，不依赖具体 ID。

断言内容：

- 导入 `SUCCESS`、`READY`、`displayZScale=20`、8 资产、12 孔/268 段；
- 剖面 `objectCount=8`、`ringCount=27`、`lengthM=12800.0`、`zRange=[1041.0,1293.34]`、
  `skipped=[]`，逐对象环数 `1/2/8/7/5/2/1/1`；
- 走廊 `holeCount=12`、`segmentCount=268`、绝对偏距最小/最大 `113.96/293.57 m`（冻结默认 `SNAPSHOT`；P5B 工作台全量口径 16 孔/305 段）；
- 虚拟孔 `usedNeighbors=8`、最近孔 `J707=186.95 m`、煤3-1 `104.80/108.04/3.23 m`；
- 书签 `POST 201` → `GET` 往返端点、保留侧、半宽、倍率、相机 zoom、图层可见性/透明度、
  `ownerId` 全部一致，列表包含该书签。

### 2.2 实机脚本（干净 Docker 全栈）

```bash
python tools/e2e/main_chain.py --base-url http://localhost:18081 \
  --bench --iterations 30 --out target/w7-live-report.json
```

实测 `target/w7-live-e2e-run.txt`：

```text
PASS  login ADMIN  |  userId=1 role=ADMIN
PASS  create project  |  id=1 revision=0
PASS  import 12-04 package  |  version=1 assets=8 holes=12 segments=268 reused=False took=3.50s
PASS  publish version  |  action=PUBLISH to=1 revision=2
PASS  section B-B'  |  objects=8 rings=27 length=12800.0m z=1041.00..1293.34 netArea=2262880.19m2
PASS  corridor +/-300m  |  holes=12 segments=268 absOffset=113.96..293.57m
PASS  virtual borehole midpoint  |  nearest=J707 186.95m  煤3-1=104.80/108.04/3.23m
PASS  bookmark save/read  |  id=1 version=1 retainedSide=LEFT listTotal=1
BENCH section          |  n=30  p50=142.1ms p95=205.6ms p99=243.6ms mean=152.6ms payload=393468B errors=0
BENCH corridor         |  n=30  p50=48.1ms p95=50.8ms p99=51.6ms mean=48.3ms payload=79905B errors=0
BENCH virtual-borehole |  n=30  p50=48.1ms p95=51.7ms p99=51.9ms mean=47.6ms payload=22561B errors=0
```

输入哈希与 W2/W4 记录一致：

| 项 | 值 |
|---|---|
| catalog SHA-256 | `0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa` |
| 包清单 SHA-256 | `ebb32e1c6e93472fd48b576e2d1a967ce5ca67f2fbda43108683f7e1d8b39a53` |
| 钻孔快照 SHA-256 | `6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69` |
| 导入资产 / 钻孔 | 8 / 12 孔 268 段 |

## 3. OpenAPI 完整性

- `OpenApiConfig` 增加统一错误契约：每个业务操作声明
  `400/401/403/404/409/422/500`，引用 `#/components/schemas/ApiError`，
  并声明 `X-Trace-Id` 响应头；`ApiError`（`code/message/details/traceId`）与
  `ErrorDetail`（`objectCode/field/path/expected/actual/reason`）在
  `components.schemas` 中可查。
- `info.version=W7`，描述覆盖导入、发布、分析、书签与统一错误信封。
- `OpenApiDocumentationTest` 断言 23 条业务路径全部存在（含
  `/section-bookmarks`、`/{bookmarkId}` 与三个分析接口），且每个操作具备统一错误响应；
  新增接口漏文档会直接失败。
- 实机 `/v3/api-docs` 返回 200、23 paths，与测试预期一致。

## 4. 测试结果

`mvn test`（全量，含 Testcontainers、真实 12-04 包、OpenAPI、E2E）：

```text
Tests run: 104, Failures: 0, Errors: 0, Skipped: 2
BUILD SUCCESS
```

2 个 skip 为未传冻结输入时自动跳过的 W3 Golden 诊断用例，不是失败。

## 5. README 与清理

- README 已收口为 W1–W7：一键启动（全栈/依赖）、架构与目录、完整接口清单（含 W4 分析、
  W6 书签）、测试与脚本、性能证据入口、已知限制（§10）。
- 移除 `SectionGeometry` 中 3 处 `System.out.println` 调试输出。
- 修复错误响应重复 `X-Trace-Id` 头：过滤器统一 `setHeader`，异常处理器不再二次 append；
  实机 404 响应只返回一个 `X-Trace-Id`。
- 新增 `.dockerignore`；Compose 容器名/端口参数化，支持并行工作区。
- 未发现未使用的编译期依赖；`mvn dependency:analyze` 另行记录（见 §7）。

## 6. 已知限制（摘要，完整见 README §10）

1. Python 项目 UUID 与 Java 项目数值 ID 两套库独立，无自动映射；
   跨文档请使用包/快照哈希，前端需显式配置 Java 项目/版本。
2. VTU 仅离线 QA：生产导入不消费 `vtu/`、`z20/`、`model_combined.glb`。
3. W4-04 指纹与缓存未实现：每次分析重新读取 GLB 求交，Redis 仅健康探针。
4. W7-02 异步任务与 SSE 未实现（P1）；导入与剖面均为同步。
5. 显示倍率 `displayZScale` 仅显示属性；书签保存用户当前倍率，是否只记基准 20 待确认。
6. W6-02 坐标服务（P1）未实现。
7. MinIO 先写对象后写 DB，DB 回滚可能留下孤儿对象；无在途上传保护。
8. 包级限额 10 GB / 500 文件，无单文件上限；账户安全加固（首登改密、最后 ADMIN 保护、
   删除账户）未做。
9. 性能数字为单机顺序请求，不作发布闸门（Q07），不代表并发吞吐上限。

## 7. 遗留与后续

- `mvn dependency:analyze` 可能把运行期反射/驱动依赖报为“未使用”（如 MySQL 驱动、
  Flyway、JWT runtime），需人工判断，不作为删除依据。
- 首次 Docker 构建需联网下载 Maven 依赖；离线环境需预热构建缓存或使用私有镜像仓库。
- 官方 `minio/minio` 镜像在本机不可拉取，Compose 使用兼容的 `elestio/minio`；
  生产可替换为官方镜像，应用无需改动。
- 性能仅覆盖 W4 三个分析接口；GLB 文件下载、导入吞吐未纳入本轮表。

## 8. 后续交付：W7-02 异步导入与 SSE（缓存/异步分支）

> 本节记录 W7-01 收口之后补入的 P1 工作，不改变上文 W7-01 结论。

- 新增 `POST /projects/{p}/package-imports/async`（202）与
  `GET /projects/{p}/package-imports/{id}/events`（SSE）。
- `import_runs` 复用为任务表：`PENDING → RUNNING → SUCCESS/FAILED`，
  `UPDATE ... WHERE status='PENDING'` CAS 认领；`GET .../{id}` 返回 `progress/stage`。
- 重启补偿：超过 `IMPORT_JOB_STALE_TIMEOUT`（默认 10 分钟）仍为 PENDING/RUNNING
  的任务标记 FAILED，用户重新上传即可；不做自动重跑（暂存目录不跨进程）。
- 本文 §6 第 3、4 条中“W4-04 / W7-02 未实现”的状态已由本节与
  [`W4-04_CACHE.md`](W4-04_CACHE.md)、[`W7-02_ASYNC_SSE.md`](W7-02_ASYNC_SSE.md) 更新。
- 回归：`mvn test` 142 tests / 0 failures。
