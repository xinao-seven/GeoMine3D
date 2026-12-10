# W7-02 异步导入任务与 SSE

> 状态：已交付（P1）。范围按 Q07：**CAS 认领 + 简单 SSE**，不做持久事件投递、
> 消息队列、自动补偿重跑。
> 代码入口：`domain/task/ImportJobService.java`、`api/packageimport/PackageImportController.java`、
> `api/packageimport/ImportJobEventStreamer.java`、`infra/task/ImportJobRecovery.java`、
> `infra/persistence/mapper/ImportRunMapper.java`。

## 1. 交付内容

| 能力 | 落点 |
|---|---|
| 异步导入提交 | `POST /api/v1/projects/{p}/package-imports/async`（multipart，参数与同步导入一致）→ `202` |
| 任务状态机 | `import_runs.status`：`PENDING → RUNNING → SUCCESS/FAILED` |
| CAS 认领 | `UPDATE import_runs SET status='RUNNING' WHERE id=? AND status='PENDING'` |
| 进度查询 | `GET /api/v1/projects/{p}/package-imports/{id}` 新增 `progress`、`stage` 字段 |
| 进度推送 | `GET /api/v1/projects/{p}/package-imports/{id}/events`（`text/event-stream`） |
| 重启补偿 | 启动时把超时仍为 `PENDING/RUNNING` 的任务标记 `FAILED`（可重新上传） |

同步导入 `POST /api/v1/projects/{p}/package-imports` 完全保留原语义（201/200 + SUCCESS/FAILED），
异步是新增入口，不改变既有调用方。

## 2. 状态机与 CAS

```
POST /async
   │  请求线程：流式暂存上传 → 插入 PENDING（progress=0, stage=QUEUED）
   ▼
PENDING ──CAS claim──▶ RUNNING ──▶ SUCCESS（绑定 READY 版本，progress=100）
   │                      │
   │                      └──────▶ FAILED（可定位 errors 写入 diagnostics）
   └──队列满/取消──────────────▶ FAILED
```

认领语句（`ImportRunMapper.claimPending`）：

```sql
UPDATE import_runs
   SET `status` = 'RUNNING', updated_at = ?
 WHERE id = ? AND `status` = 'PENDING'
```

- 影响 1 行者执行任务，其余调用者返回 0 并直接退出；InnoDB 行锁保证原子性。
- 后续进度与终态都带状态条件：
  - 进度：`... WHERE id=? AND status='RUNNING'`，终态不会被进度覆盖；
  - 成功：`... WHERE id=? AND status='RUNNING'`，并写入 `model_version_id`；
  - 失败：`... WHERE id=? AND status IN ('PENDING','RUNNING')`。
- 成功状态与版本/资产/钻孔/审计在同一数据库事务提交（复用 W2 导入事务），
  所以“任务成功”与“版本可见”不会出现半提交。

### 进度阶段

| percent | stage | 说明 |
|---:|---|---|
| 0 | `QUEUED` | 已插入任务，等待认领 |
| 5 | `RUNNING` | CAS 认领成功 |
| 10 | `VALIDATING` | 开始 catalog/GLB 校验 |
| 45 | `VALIDATED` | 契约校验通过 |
| 55 / 70 | `STORING` / `STORED` | 内容寻址写入对象存储 |
| 85 | `REGISTERING` | 版本/资产/钻孔/审计事务 |
| 100 | `SUCCESS` | 终态；失败时为 `FAILED` |

进度写入 `import_runs.diagnostics` JSON（与 warnings/errors 同列），每次阶段推进
一次 UPDATE，同时刷新 `updated_at` 作为存活信号。

## 3. SSE 契约

```http
GET /api/v1/projects/{p}/package-imports/{id}/events
Accept: text/event-stream
Authorization: Bearer <JWT>
```

事件顺序（示例）：

```
event:progress
data:{"id":"12","projectId":"3","status":"RUNNING","progress":45,"stage":"VALIDATED",...}

event:done
data:{"id":"12","status":"SUCCESS","progress":100,"stage":"SUCCESS","versionId":"7",...}
```

- 事件名：`progress`（状态快照变化）、`done`（SUCCESS）、`failed`（FAILED/CANCELED）、
  `error`（任务不存在、不属于该项目或在流中被删除）。
- 为什么未知任务不是 404：EventSource 只接受 `text/event-stream`，若在建立连接前抛业务异常，
  统一 JSON 错误信封会因内容协商失败变成 500。因此 SSE 端点对未知/越权任务返回
  `200` + `event:error` 后关闭；JSON 详情接口 `GET .../{id}` 仍严格返回 404。
- **断线重连**：再次请求同一 URL 即可。服务端先发当前快照；若已终态，
  紧接着发终态事件并关闭。不需要 `Last-Event-ID`，也没有持久事件流。
- 连接最长 3 分钟（`app.jobs.sse-timeout`），到期正常关闭；客户端重连即可。
- 15 s 无状态变化发送 SSE 注释行保活。
- 实现方式是每 300 ms（可配置）读一次 `import_runs`。任意实例都能服务任意任务的 SSE
  （数据库是唯一权威状态），代价是每个打开连接周期性读一行。
- `GET .../{id}` 详情始终可查：断线后即使不重连 SSE，也能拿到当前/终态与错误明细。

## 4. 重启时遗留任务的处理

**策略：标记 FAILED（可重试），不做自动补偿重跑。**

`ImportJobRecovery` 在 `ApplicationReadyEvent` 执行：

```sql
UPDATE import_runs
   SET `status`='FAILED', diagnostics=..., updated_at=?
 WHERE `status` IN ('PENDING','RUNNING')
   AND updated_at < ?   -- now - app.jobs.stale-timeout（默认 10 分钟）
```

理由：

1. 异步导入的输入是上传时落在**本机临时目录**的交付包。进程重启后临时目录不可依赖，
   自动重跑要么找不到输入，要么必须先把 10 GB 级包持久化到共享存储——后者属于
   W7-01 孤儿回收 / 持久事件投递的后续范围，Q07 明确首版不做。
2. 标 FAILED 语义清晰：用户看到失败原因（`JOB_INTERRUPTED`）后重新上传即可；
   不会出现“后台在跑、永远跑不完”的僵尸任务。
3. 用**时间阈值**而不是“启动时把所有 RUNNING 置 FAILED”：多实例部署下，
   另一个实例可能正在正常执行长任务；进度写回会刷新 `updated_at`，
   只有超时未更新的行才会被收敛。

## 5. 部署边界（必须知道）

- **节点亲和**：暂存包在本机，只有提交请求的实例持有 `PreparedImport`；
  另一实例即使看到 PENDING 任务也没有输入文件。因此本版不实现跨实例任务抢占。
- CAS 仍然有意义：防止同一节点重复派发、重复执行（例如重复提交/重试/未来调度器）
  造成的重复计算与重复登记。
- 若未来要做真正的多实例任务队列，应把交付包先写入共享对象存储，任务行只存对象键；
  这需要与孤儿对象回收一起设计（W7-01）。

## 6. 测试证据

| 测试 | 覆盖 |
|---|---|
| `ImportJobCasTest`（4，真实 MySQL） | 8 线程并发认领只有 1 个成功；已认领不可再次认领；进度/成功/失败状态持久化；终态不可回退；超时补偿只影响旧任务、不误伤新任务 |
| `ImportJobApiTest`（3，真实 MySQL + MockMvc SSE） | 异步导入 202 → SUCCESS（version READY、progress=100）；坏包 → FAILED 且 errors 含 `MISSING_FILE`、无版本残留；SSE 收到 `event:done` / `event:failed`；未知任务 SSE 返回 404 |
| `OpenApiDocumentationTest` | 新增路径出现在 `/v3/api-docs`，错误信封与 `X-Trace-Id` 文档完整 |

回归：`mvn test` 全绿（191 tests，0 failures，以最新 `mvn test` 为准；其中性能取证默认跳过）。

## 7. 已知限制 / OPEN QUESTIONS

1. **浏览器 EventSource 不能自定义 Authorization 头**。本接口要求 Bearer JWT；
   前端应使用 `fetch` + `ReadableStream` 读取 `text/event-stream`（可带 Authorization），
   或由网关在 cookie/session 层处理。是否要为 SSE 增加短时效查询令牌，需要安全评审。
2. **导入任务节点亲和**（见 §5）；跨实例接管需要共享对象存储 + 补偿调度。
3. **SSE 轮询数据库**：任务量很大时可换成 Redis Pub/Sub 或本地事件总线，
   但会失去“任意实例可服务”的简单性。
4. **只有导入走异步**：剖面重算暂未提供任务入口；当前由 W4-04 缓存覆盖重复查询。
   如需长剖面异步任务，可复用同一状态机（`section_jobs` 表已在 V2 预留）。
5. **优雅停机**：正在执行的导入可能被中断并停留在 RUNNING，由下次启动的补偿扫描
   在阈值后标记 FAILED；未做 shutdown hook 主动收敛。
