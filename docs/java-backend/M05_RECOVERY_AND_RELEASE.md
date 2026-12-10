# M05 建模结果回收与版本发布衔接

- 任务：二期 M05（建模结果回收、版本/发布衔接、审计链补全），P0 收尾件
- 基线：`xinao-seven/gemine3d-delivery` @ `78143ae`，并入 M01/M02/M03（`xinao-seven/gemine3d-m03-orchestrator`）
- 依据：`docs/java-backend/BREAKDOWN_PHASE2.md` §2.5、`docs/java-backend/M03_MODELING_TASKS.md`
- 代码位置：`backend-java/src/main/java/com/geomine3d/{domain/modeling,api/modeling,domain/audit,infra/persistence}`
- 迁移：**无新增迁移**（复用 `V3__modeling_tasks.sql` 的 `model_version_id/import_run_id/engine_profile`）

> M03 已完成“提交 → 校验 → 状态机 → Docker 引擎 → 产物导入 → READY 版本”。
> M05 只补“结果如何被找回、版本如何进入既有发布/回滚、审计链如何完整可查”，
> 不改变 M03 的执行器、状态机与导入契约。

---

## 1. 行为裁决落地

| 议题 | 裁决 | 落地 |
|---|---|---|
| 进行中同输入 | 去重，返回同一任务 | 沿用 M03 `dedupe_key` 唯一索引，未改动 |
| 成功终态后同输入 | **允许重跑** | 终态清空 `dedupe_key`；再次提交创建新任务并真实执行引擎 |
| 已有同输入成功结果 | 详情返回链接 | 详情/提交响应新增 `sameInputSuccess{taskId,versionId,importRunId,...}` |
| 同产物哈希重复导入 | 提示并复用已有版本 | W2 `(package_manifest_sha256, borehole_snapshot_sha256)` 去重；任务 profile 写 `packageReused`，视图暴露 `versionReused` |
| 发布/回滚 | 沿用既有接口与权限 | `POST /versions/{id}/publish|rollback`，权限点 `PUBLISH/ROLLBACK`（ADMIN/EDITOR）不变 |
| 重试粒度 | **首版只做整任务重试** | 既有 `POST /modeling-tasks/{id}/retry`；详情给出 `retryUrl`。不做“仅重试导入” |
| 取消 | **首版不做** | 无 `cancel` 接口；仅保留启动补偿把超时任务标 FAILED（见 §6） |

---

## 2. 接口与字段变更

以下相对 `/api/v1/projects/{projectId}`。成功仍为 `{data}`，错误仍为
`{code,message,details,traceId}`。

### 2.1 `GET /modeling-tasks/{taskId}` 新增字段

| 字段 | 类型 | 含义 |
|---|---|---|
| `sameInputSuccess` | object \| null | 同项目、同输入哈希的**最近一次成功任务**（排除自身） |
| `sameInputSuccess.taskId` / `.versionId` / `.importRunId` | string | 定位字段 |
| `sameInputSuccess.finishedAt` | ISO-8601 | 成功时间 |
| `sameInputSuccess.taskUrl` / `.versionUrl` | string | 可跳转链接 |
| `versionReused` | boolean | 本次导入是否命中内容寻址、复用了既有 READY 版本 |
| `versionActive` | boolean \| null | 产出版本是否为项目当前生效版本 |
| `versionPublished` | boolean \| null | 产出版本是否进入过发布履历（可作为回滚目标） |
| `projectRevision` | number | 发布/回滚需要的项目乐观锁修订号 |
| `retryUrl` | string \| null | 整任务重试入口；仅 `retryable=true` 时出现 |
| `versionUrl` | string \| null | `GET /versions/{versionId}` |
| `publishUrl` / `rollbackUrl` | string \| null | `POST /versions/{versionId}/publish|rollback` |
| `taskUrl` / `auditUrl` | string | 任务自身与审计链入口 |

- 没有绑定版本（未成功或历史数据）时，`versionUrl/publishUrl/rollbackUrl` 省略，
  `versionActive/versionPublished` 为 `null`（Jackson `non_null` 时不输出）。
- 列表接口与 SSE 事件不额外查询上面这些关联信息，避免 N+1。

### 2.2 `POST /modeling-tasks`（提交）响应

`202` 的任务快照同样带 `sameInputSuccess`，前端无需再发一次详情请求即可提示
“该输入已有成功结果”。进行中同输入复用（`reused` 分支）也会带上该链接。

### 2.3 `GET /modeling-tasks/{taskId}/audit`（新增）

- 权限：`PROJECT_READ`（VIEWER 可读）。
- 返回 `{data:[AuditEventView...]}`，按事件 `id` **升序**（发生顺序）。
- 动作集合固定为：
  `MODELING_TASK_SUBMIT`、`MODELING_TASK_RETRY`、`MODELING_TASK_FINISHED`、
  `PACKAGE_IMPORT`、`VERSION_PUBLISH`、`VERSION_ROLLBACK`。

关联口径：

| 事件 | 关联方式 |
|---|---|
| 提交 / 重试 / 终态 | `audit_events.trace_id = modeling_tasks.trace_id` |
| 导入 | 建模执行器把任务 `traceId` 传给 `PackageImportService`，因此同样按 traceId 关联 |
| 发布 / 回滚 | `audit_events.model_version_id = modeling_tasks.model_version_id` |

> 实际发生顺序是“提交 → 导入 → 终态 → 发布/回滚”：导入在任务成功事务之前完成，
> 终态审计随后写入。接口返回真实顺序，不按概念顺序重排。

### 2.4 无变更的接口

- `POST /modeling-tasks/{taskId}/retry`：整任务重试，规则沿用 M03。
- `POST /versions/{versionId}/publish|rollback`：权限、`expectedRevision`、
  回滚目标校验均不变；建模产出的 READY 版本与手工导入版本完全同权。

---

## 3. 内容寻址复用：关键修正

M03 生成的钻孔快照 `sourceRef` 曾包含任务 ID（`modeling-task:<taskId>`）。同一输入重跑时
快照字节不同，导致 W2 的 `(package_manifest_sha256, borehole_snapshot_sha256)` 去重失效，
每次都新建版本。

M05 将快照来源标识改为**输入哈希**：

```text
modeling-input:<inputSha256>
modeling-input:<inputSha256>:location:<boreholeId>
modeling-input:<inputSha256>:strata:<boreholeId>:<sequenceNo>
```

- 同一输入（双表 + 支持表 + 参数）在任何任务、任何重试下生成逐字节相同的快照；
- 版本去重恢复为真正的内容寻址：包内容与输入快照一致 → 复用既有 READY 版本；
- 任务本体仍保留自己的 `traceId / input_profile / engineProfile`，追溯不受影响；
- 复用版本时**不覆盖** `model_versions.engine_profile`：版本 provenance 保留首次
  产出它的那次执行，本次执行信息完整记录在任务行与审计中。

---

## 4. 审计链示例

一次成功建模并发布后，`GET /modeling-tasks/{id}/audit` 返回类似：

```json
{
  "data": [
    {"action": "MODELING_TASK_SUBMIT",   "result": "SUCCESS", "detail": {"taskId": "42", "inputSha256": "..."}},
    {"action": "PACKAGE_IMPORT",         "result": "SUCCESS", "modelVersionId": "17", "detail": {"reused": false, "...": "..."}},
    {"action": "MODELING_TASK_FINISHED", "result": "SUCCESS", "modelVersionId": "17", "detail": {"versionId": "17", "importRunId": "9"}},
    {"action": "VERSION_PUBLISH",        "result": "SUCCESS", "modelVersionId": "17", "detail": {"action": "PUBLISH", "fromVersionId": null, "toVersionId": 17}}
  ]
}
```

失败任务没有导入/版本事件，链为 `SUBMIT → FINISHED(FAILED, errorCode=...)`；
重试会另起一条链，并在 `MODELING_TASK_RETRY.detail.retryOf` 指回原任务。

---

## 5. 测试摘要

| 测试 | 覆盖 |
|---|---|
| `ModelingTaskApiTest.sameInputAfterSuccessRunsAgainAndReusesContentAddressedVersion` | 成功后同输入重跑、new taskId、`sameInputSuccess`、`versionReused=true`、只保留 1 个版本、引擎执行 2 次 |
| `ModelingTaskApiTest.readyVersionFromModelingCanBePublishedAndRolledBackAndAuditChainIsComplete` | 详情链接字段、EDITOR 发布、发布/回滚状态回显、审计链含导入/发布/回滚且按序 |
| `ModelingTaskApiTest.retryEntryIsExposedOnlyForRetryableTasks` | `retryUrl` 仅对可重试失败出现；失败任务审计链可读 |
| `ModelingTaskStateTest.latestSucceededByInputIgnoresFailedTasksAndSelf` | 仓储查询只认成功任务、排除自身、忽略失败任务 |
| 既有 M03 用例 | 进行中同输入去重、整任务重试、422 不落任务、成功导入 READY 等全部保持 |

`mvn test`：二期总集成 + V02 修复实测 **220 个用例通过，0 失败，3 跳过**（M05 分支交付时为
195 = M03 基线 191 + M05 新增 4；并入 M01/M02 全量后为 220；跳过的仍是依赖本机
`E:/thesis` 的实机用例，按既有约定）。

---

## 6. 已知限制（首版明确不做）

1. **不支持用户取消任务。** 单次执行约 60–80 秒，首版不提供
   `POST /modeling-tasks/{id}/cancel`；只有启动补偿会把超时任务标记 FAILED
   （`MODELING_TASK_INTERRUPTED`），可人工重试。
2. **重试是整任务重跑。** 不支持“仅重试导入阶段”；引擎产物目录在任务结束后清理，
   导入失败只能重新执行引擎。
3. **同输入成功任务只是链接，不自动复用任务。** 再次提交会真实重跑引擎；
   只有产物字节一致时才由 W2 复用版本。若业主希望“同输入直接返回上次任务”，
   需要产品确认。
4. **发布仍为显式动作。** 建模成功只登记 READY 版本，不自动移动项目活动版本；
   发布/回滚必须由 ADMIN/EDITOR 调用既有接口。
5. **审计链按 traceId + 版本关联，不持久化 taskId 到导入/发布事件。**
   `trace_id` 由请求/任务贯穿，若外部手工伪造相同 traceId，理论上会混入同项目事件；
   正常调用路径不会发生。
6. **DooD 部署语义未变**：应用容器内调用 docker 仍需挂载 socket 与同路径工作卷，
   见 M03 文档 §8.1。
