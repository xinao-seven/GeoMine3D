# M03 建模任务 API 与执行器

- 任务：二期 M03（建模任务 REST、状态机、Docker 执行器、成功衔接导入），P0
- 基线：`xinao-seven/gemine3d-delivery` @ `78143ae`，并入 M01 契约与 M02 引擎
- 依据：`docs/java-backend/BREAKDOWN_PHASE2.md` §2.2–2.5、`docs/java-backend/M01_MODELING_INPUT_CONTRACT.md`、`modeling-engine/README.md`
- 代码位置：`backend-java/src/main/java/com/geomine3d/{domain/modeling,api/modeling,infra/modeling}`
- 迁移：`backend-java/src/main/resources/db/migration/V3__modeling_tasks.sql`（新增 `modeling_tasks` 与 `model_versions.engine_profile`，未修改 V1/V2）

> M03 负责“提交 → 校验 → 任务状态机 → docker 执行引擎 → 产物导入 → READY 版本”的编排。
> 双表解析/逐行诊断/规范化由 M01 提供；容器内算法与冻结资产由 M02 提供；包导入、版本登记与审计复用 W2/W7 现有服务。

---

## 1. REST 接口

以下相对 `/api/v1/projects/{projectId}`。成功响应沿用 `{data}`（列表附加 `meta`），失败沿用 `{code,message,details,traceId}` 与 `X-Trace-Id`。

| 方法与路径 | 权限 | 请求 | 回应 |
|---|---|---|---|
| `POST /modeling-tasks` | `VERSION_WRITE`（ADMIN/EDITOR） | multipart：`locationFile`、`strataFile`、可选 `terrainSupportFile`/`roadSupportFile`（或通用 `supportFile`）、可选 `params`（JSON 文件）或 `paramsJson`（表单字段）、`label`、`contractVersion`、`depthConvention` | `202` + `Location` 头 + 任务快照。双表校验失败直接 `422 MODELING_INPUT_INVALID`，不创建任务行 |
| `GET /modeling-tasks` | `PROJECT_READ` | `status`、`page`、`pageSize` | 任务列表（新→旧）+ `meta{page,pageSize,total}` |
| `GET /modeling-tasks/{taskId}` | `PROJECT_READ` | — | 任务详情（状态、阶段、进度、逐行诊断、日志摘要、engineProfile、版本/导入引用） |
| `GET /modeling-tasks/{taskId}/events` | `PROJECT_READ` | `Accept: text/event-stream` | SSE：先发当前快照，状态变化推 `progress`，终态 `done`/`failed` 后关闭；未知任务发 `event:error` |
| `POST /modeling-tasks/{taskId}/retry` | `VERSION_WRITE` | — | `202` + 新任务（`attemptNo+1`、`retryOf` 指向原任务、沿用同一输入）。非失败/输入校验失败/已有同输入进行中任务 → `409` |

### 1.1 提交字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `locationFile` | 是 | 位置表 CSV（`borehole_id,x,y,z`，UTF-8） |
| `strataFile` | 是 | 层段表 CSV（`borehole_id,layer_name,top_depth,bottom_depth`） |
| `terrainSupportFile` / `roadSupportFile` | 否 | 外部修正支持表（`x,y,z`）。未提供时引擎使用镜像内置冻结资产 |
| `supportFile` | 否 | 通用支持表别名，等价于 `terrainSupportFile`；二者只能出现一个 |
| `params` / `paramsJson` | 否 | 引擎参数 JSON；缺省 200/200/0.15/20/on。二者只能出现一个 |
| `label` | 否 | 任务/版本标签，默认“建模任务”，长度 ≤120 |
| `contractVersion` | 否 | 默认 `borehole-csv/v1`；不支持时 422 |
| `depthConvention` | 否 | 默认 `top_bottom`；不支持时 422 |

单文件上限由 `app.modeling.input-max-bytes` 控制（默认 64 MB）。项目 `crsKey` 由 `ModelingCrsMapping` 映射到契约 `CGCS2000_GK_37`；当前接受 `Gauss-Kruger`、`CGCS2000`、`GK37` 等写法，其它值 422 `CRS_UNSUPPORTED`。

### 1.2 任务快照字段

`id`、`projectId`、`label`、`status`、`stage`、`progress`、`message`、`attemptNo`、`retryOf`、`retryable`、`inputSha256`、`contractVersion`、`crsKey`、`depthConvention`、`parameters`、`diagnostics`、`logSummary`、`engineProfile`、`errorCode`、`errorMessage`、`versionId`、`importRunId`、`traceId`、时间戳。

`diagnostics` 结构：

```json
{
  "validation": [ { "severity": "WARNING", "code": "TOTAL_DEPTH_DERIVED", "file": "locationFile", "row": 2, "column": "total_depth", "holeCode": "J001", "message": "..." } ],
  "engineCode": "INPUT_COLUMNS",
  "engineMessage": "strata.csv 缺少 top_depth 列",
  "engineDetails": [ { "objectCode": null, "field": "top_depth", "path": "engine", "expected": null, "actual": null, "reason": "ENGINE_INPUT_INVALID" } ],
  "stderrTail": "引擎 stderr 尾部"
}
```

---

## 2. 状态机与持久化

```text
PENDING --CAS(UPDATE ... WHERE status='PENDING')--> RUNNING --> SUCCEEDED
                                                   \--------> FAILED
PENDING -------------------------------------------> FAILED（队列满 / 启动补偿）
```

- **状态权威在 MySQL**（`modeling_tasks`）。执行线程只通过条件 UPDATE 推进状态，迟到的进度/终态写入不会覆盖已终态。
- **认领**：`claimPending` 把 `PENDING` 改为 `RUNNING`，并发只有一个调用者成功。
- **进度单调**：`progress = GREATEST(progress, ?)`；`stage/message` 只有新百分比不小于旧值时才推进，避免乱序回退。
- **进行中幂等**：`dedupe_key = projectId + ':' + inputSha256` 带唯一索引，只在 PENDING/RUNNING 非空；进入终态清空，允许同输入重新提交。输入哈希覆盖位置表、层段表、可选支持表与规范化 params JSON。
- **重试**：仅 `FAILED` 且 `errorCode != MODELING_INPUT_INVALID` 可重试；新行 `attemptNo+1`、`retryOf=原任务`、`input_ref_task_id=原输入任务`，不重新解析上传。
- **启动补偿**：`ModelingTaskRecovery` 在 `ApplicationReadyEvent` 把 `updated_at` 超过 `stale-timeout`（默认 35 分钟）的 PENDING/RUNNING 标记 FAILED（`MODELING_TASK_INTERRUPTED`），可人工重试。
- **失败不动活动版本**：失败只写任务终态；版本仅在导入成功后登记为 READY，发布仍由既有发布接口显式触发。

### 2.1 进度区段

| 阶段 | 进度 | 来源 |
|---|---:|---|
| `QUEUED` | 0 | 任务登记 |
| `VALIDATING_INPUT` | 1 | CAS 认领 |
| `PREPARING_INPUT` | 5 | 执行器准备任务目录 |
| 引擎阶段（`PREPARING_INPUT`/`MODELING`/`EXPORTING`/`VERIFYING`/`FINALIZING`） | 10–89 | `[progress]` 行按 `10 + percent×0.79` 映射 |
| `PREPARING_PACKAGE` | 90 | 引擎退出码 0 且产物存在 |
| `IMPORTING` | 90–99 | W2 导入进度按 `90 + percent×0.09` 映射 |
| `SUCCEEDED` | 100 | 版本登记成功 |

---

## 3. 执行器与 docker 调用

`ModelingTaskRunner` 是应用编排；`ModelingEngineRunner` 是执行端口。生产实现 `DockerModelingEngineRunner` 用 `ProcessBuilder` 调用 docker CLI（不经过 shell）：

```text
docker run --rm --name geomine3d-modeling-<taskId>
  --label geomine3d.task=<taskId>
  --cpus 2 --memory 4g --pids-limit 256 --network none
  -v <workRoot>/<taskId>/task:/task:ro
  -v <workRoot>/<taskId>/out:/out
  geomine3d/modeling-engine:0.1.0
  --input /task --params /task/params.json --out /out --result-json /out/engine/result.json
```

- 镜像名、docker 可执行文件、CPU/内存/PID/网络、超时（默认 30 分钟）、工作根目录均来自 `app.modeling.engine.*`。
- **超时**：先 `docker rm -f geomine3d-modeling-<taskId>`，再 destroy CLI 进程，避免留下孤儿容器；任务记 `MODELING_ENGINE_FAILED` / `ENGINE_TIMEOUT`。
- **输出解析**：stdout 只消费 `[progress] {stage,percent,message}`；stderr 与 stdout 分别落盘 `logs/engine-*.log`，并保留 64 KB 尾部写入任务详情。
- **退出码映射**：`2/3 → MODELING_INPUT_INVALID`（带引擎 `result.json.code/message/details` 与 stderr）；`4/5/6/7/其它非零/超时 → MODELING_ENGINE_FAILED`。
- **镜像身份**：`docker image inspect --format '{{.Id}}|{{json .RepoDigests}}'` 写入 engineProfile；inspect 失败不阻断执行，`imageId` 允许为空。
- **输入目录**：从对象存储复制 M01 规范化结果，并转换为引擎方言表头 `name,x,y,z` / `hole,layer,top_depth,bottom_depth`（Python 不识别 `borehole_id`）；params 由任务参数重新生成。
- **成功衔接**：验证退出码 0、`result.json.ok=true` 与 `hybrid/` 目录存在后，把 `hybrid/` 逐文件交给现有 `PackageStager`/`PackageImportService`，登记 READY 版本（不自动发布）。钻孔快照由实际纳入建模的孔在提交时生成，保证 CRS 与项目一致。
- **测试抽象**：`ProcessStarter`/`DockerImageInspector`/`ContainerKiller` 均可注入；契约测试用 `FakeModelingEngineRunner` 直接写合成包，不依赖本机 Docker。

---

## 4. engineProfile 字段

写入 `modeling_tasks.engine_profile`，并回写 `model_versions.engine_profile`：

| 字段 | 含义 |
|---|---|
| `image` | 镜像名（repository:tag） |
| `imageId` | `docker image inspect` 的镜像 ID（`sha256:...`） |
| `repoDigests` | 镜像 repo digest 列表（本地构建可为空） |
| `engineVersion` / `engineContractVersion` | 引擎 `result.json` 的版本与契约 |
| `parameters` | 4 个几何参数 + `externalCorrections`（`gridSpacing/margin/pinchThreshold/displayScale/externalCorrections`） |
| `externalCorrections` | 规范化后的 `on`/`off` |
| `supportSha256.terrain/road` | 支持表字节 SHA-256；未提供为 null（JSON 中省略） |
| `normalizedInputSha256.location/strata` | M01 规范化双表 SHA-256 |
| `snapshotSha256` | 钻孔快照 SHA-256（参与 W2 版本去重） |
| `inputSha256` | 任务输入总哈希（去重键组成部分） |
| `thesisProfile` | 论文管线 provenance 标志：`vendored`、`verified`、`commit`、`files` |
| `mesh` | 引擎清单中的网格信息（节点数、间距等） |
| `durationSeconds` / `packageMode` | 引擎耗时与导入的产物子目录（`hybrid`） |
| `versionId` / `importRunId` | 成功衔接后的版本与导入运行 ID |

---

## 5. 审计

新增动作（沿用 `audit_events`）：

| 动作 | 时机 | detail |
|---|---|---|
| `MODELING_TASK_SUBMIT` | 提交登记 PENDING 后 | taskId、attemptNo、inputSha256、契约/CRS、参数 |
| `MODELING_TASK_RETRY` | 创建新 attempt 后 | 同上 + `retryOf` |
| `MODELING_TASK_FINISHED` | 成功/失败终态 | 成功带 versionId/importRunId/镜像；失败带 errorCode |

成功导入还会写既有的 `PACKAGE_IMPORT`，发布仍写 `VERSION_PUBLISH`，形成“提交 → 终态 → 导入 → 发布”的完整链路。

---

## 6. 配置

```yaml
app:
  modeling:
    executor-threads: 1        # 长任务默认单并发
    queue-capacity: 8
    sse-timeout: 3m
    sse-poll-interval: 300ms
    stale-timeout: 35m
    input-max-bytes: 67108864
    engine:
      enabled: true            # 测试设 false 并注入假实现
      docker-executable: docker
      image: geomine3d/modeling-engine:0.1.0
      cpus: "2"
      memory: 4g
      pids-limit: 256
      timeout: 30m
      work-root: ""            # 空 = <java.io.tmpdir>/geomine3d-modeling
      keep-work: false
      network: none
```

---

## 7. 测试摘要

| 测试 | 覆盖 |
|---|---|
| `DockerCommandBuilderTest` | 命令形状、挂载、固定入口参数、空字段拒绝 |
| `EngineProgressParserTest` | 协议行、中文消息、坏 JSON、百分比夹紧 |
| `EngineExitCodesTest` | 2/3 输入错误，4/5/6/7/其它/超时映射 |
| `DockerModelingEngineRunnerTest` | 假进程成功/非零/超时杀容器/启动失败，日志落盘 |
| `EngineInputFilesTest` / `ModelingInputHashTest` | 引擎方言表头、参数校验、输入哈希稳定性 |
| `ModelingTaskStateTest` | 并发 CAS、进度单调、终态不可覆盖、去重键、启动补偿 |
| `ModelingTaskApiTest` | 提交/列表/详情/SSE/重试/权限/去重、422 不落任务、引擎失败诊断、成功导入 READY + engineProfile + 审计 |

`mvn test`：M03 交付时 191 个用例通过（3 个依赖本机 `E:/thesis` 的实机用例按既有约定跳过）；
并入 M05 后全量 195 个用例通过，见 [`M05_RECOVERY_AND_RELEASE.md`](M05_RECOVERY_AND_RELEASE.md) §5。

### 7.1 实机引擎核对（2026-12-10）

本机 Docker 29.9.2、镜像 `geomine3d/modeling-engine:0.1.0`
（`sha256:d9cff42e…`）按本文命令形状实际执行：

- 默认冻结资产运行约 57 s，退出码 0，写出 72 个产物文件；
- `hybrid/catalog.json`：`schema_version=1.0`、8 层、`glb.path`/`shell_glb.path` 均为包内相对路径、
  `origin_restore.display_recommendation.z_scale=20`，`hybrid/` 共 35 个文件 —— 可直接被
  `JacksonDeliveryCatalogReader` 与 `PackageImportService` 接收；
- 用示例双表加 `--input` 运行时，因“局部煤2-2底”实测控制点不足退出码 3，stdout 最后一条
  `[progress]` 与 stderr 均给出 `CONTROLS_OBSERVED` 诊断 —— 与 M03 的
  `MODELING_INPUT_INVALID` 映射一致。

> B 管线要求 7 个界面各有 ≥2 个实测控制点。用户双表若缺少局部煤2-2等层位，
> 引擎会以退出码 3 拒绝；这是输入数据问题，不是编排错误。

---

## 8. 遗留与 OPEN QUESTIONS

> M05 已就下列条目作出裁决并落地，详见
> [`M05_RECOVERY_AND_RELEASE.md`](M05_RECOVERY_AND_RELEASE.md)：
> 终态成功同输入允许重跑且详情返回“已有同输入成功任务”链接（§8.2）；
> 重试仍为整任务、不做导入阶段单独重试（§8.5）；取消首版不做（§8.7）。
> 本节保留 M03 当时的原始记录。

1. **应用容器内调用 docker（DooD）的路径语义未在 Compose 中启用。** 当前执行器面向“Java 进程与 Docker daemon 同机”的部署。若用 `docker-compose` 的 app 容器，需要：
   - 镜像内提供 docker CLI；
   - 挂载 `/var/run/docker.sock`；
   - 把工作根目录放在**宿主机与 app 容器同路径**的共享卷（例如宿主 `./modeling-work` → 容器 `/modeling-work`），否则引擎容器的 bind mount 源路径在宿主机不存在；
   - 处理容器用户对共享目录与 socket 的权限。
   建议单列部署项确认，不宜默认打开。
2. **同输入终态任务不自动复用版本。** 进行中任务去重；终态后再次提交会新建任务，但 W2 的 `(project, package_manifest_sha256, snapshot_sha256)` 去重会复用 READY 版本。若业主希望“同输入直接返回上次任务”，需产品确认。
3. **输入校验在请求线程同步执行。** 大文件（接近 64 MB）会占用请求线程；若需要“秒回 202 + 后台校验”，要把 M01 校验移入执行器并调整 422 语义。
4. **支持表语义。** 当前 `terrainSupportFile`/`roadSupportFile` 直接写引擎任务目录；未提供时引擎回退镜像内置冻结资产（B 管线绑定锦界口径）。换矿支持表能否自动适配仍需建模方确认。
5. **重试的失败阶段粒度。** 首版统一重跑整个引擎；未实现“导入阶段失败时只重试导入”（需要持久化引擎产物目录，超出临时目录生命周期）。
6. **镜像 provenance 与 digest 的权威口径。** `docker image inspect` 在本地构建镜像上可能只有 imageId 没有 repo digest；验收若要求 digest，应改为从镜像仓库拉取固定 digest。
7. **取消语义未实现。** 任务可被启动补偿标 FAILED，但不支持用户主动取消/终止容器；如需，应增加 `POST /modeling-tasks/{id}/cancel` 与幂等 kill。
