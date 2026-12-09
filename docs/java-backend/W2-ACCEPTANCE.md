# W2 验收记录：导入与契约校验、发布/回滚、钻孔快照、审计

> 分支 `xinao-seven/java-backend-w1`；仅本地提交，未 push。
> 基线：W1（45 测试）→ W2 完成后的 `mvn test`：**80 tests, 0 failures, 0 errors**。

## 1. 交付范围

| 工作项 | 状态 | 落点 |
|---|---|---|
| W2-01 导入校验与内容寻址 | 完成 | `domain/packageimport`、`geometry/glb`、`infra/packageimport`、`api/packageimport` |
| W2-02 版本发布与回滚 | 完成 | `domain/project/PublicationService`、`api/version/PublicationController` |
| W2-03 钻孔快照 | 完成 | `domain/borehole`、`infra/persistence/MybatisBoreholeRepository`、`api/borehole` |
| W2-04 审计 | 完成（P1） | `domain/audit`、`infra/persistence/MybatisAuditRepository`、`api/audit` |
| 附带裁决：EDITOR 归档收紧 | 完成 | `Permission.PROJECT_ARCHIVE`，`ProjectController#archive` 仅 ADMIN |

## 2. 新增 OpenAPI 路径

```text
POST /api/v1/projects/{p}/package-imports              # 同步导入（文件夹/ZIP），201 新建 / 200 复用
GET  /api/v1/projects/{p}/package-imports/{id}         # 导入记录（失败含 errors[]）
POST /api/v1/projects/{p}/versions/{v}/publish         # {expectedRevision} → Publication
POST /api/v1/projects/{p}/versions/{v}/rollback        # {expectedRevision} → Publication
GET  /api/v1/projects/{p}/version-publications         # 发布/回滚履历
GET  /api/v1/projects/{p}/versions/{v}/boreholes       # 版本绑定的钻孔与层段
GET  /api/v1/projects/{p}/audit-events?action=&limit=  # 按项目查询审计
```

`DELETE /api/v1/projects/{p}` 权限由 `PROJECT_WRITE` 收紧为 `PROJECT_ARCHIVE`（仅 ADMIN）。

## 3. 测试摘要

| 测试类 | 数量 | 关键覆盖 |
|---|---:|---|
| `GlbReaderTest` | 7 | 正式 accessor 组合、截断/坏魔数、索引越界、未支持 accessor/属性/sparse、节点变换、非索引、Draco、外部 buffer；真实 L01 壳 8403 顶点/16828 三角形 |
| `PackageImportApiTest` | 9 | 文件夹/ZIP/包装目录、shared_geometry、未消费 VTU/z20/合并场景、同包复用、缺壳/坏 GLB/颜色/层序/z20/旧方言/VTU/路径穿越的可定位 422、失败不留版本、VIEWER/EDITOR 权限 |
| `PackageImportConcurrencyTest` | 1 | 两线程并发同包 → 唯一版本 + 一方复用（真实提交/回滚） |
| `PackageLimitApiTest` | 2 | 10 GB / 500 文件的 413 分支（测试属性调小） |
| `RealPackageImportIT` | 1 | 12-04 正式 hybrid 包 35 文件实机导入 + 发布 + 审计 |
| `PublicationApiTest` | 7 | 两版本交替发布/回滚、修订冲突、回滚目标、READY 不可变、归档停止发布、VIEWER 403、跨项目 404 |
| `BoreholeSnapshotApiTest` | 5 | 12 孔 268 段、来源/顶底深度/标高、同快照复用、无钻孔 READY（Q03）、CRS/深度校验 |
| `AuditApiTest` | 2 | 导入/发布/回滚审计、action 过滤、traceId 与响应头一致、失败导入 FAILED |
| W1 既有测试 | 46 | 迁移/约束/JWT/RBAC/项目/资产/健康 |

`mvn test` 需要 Docker（Testcontainers MySQL）。Windows + Docker Desktop 若报
“Could not find a valid Docker environment”，使用
`DOCKER_HOST='npipe:////./pipe/dockerDesktopLinuxEngine' mvn test`。

## 4. 12-04 正式包实机证据

### 4.1 输入

| 项 | 值 |
|---|---|
| 包目录 | `E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid/` |
| 文件数 / 体积 | 35 文件 / 约 100 MB（含首版不消费的 VTU、z20、model_combined） |
| catalog SHA-256 | `0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa` |
| 钻孔快照 SHA-256 | `dafb5334baa2886e3776fd868d8e5d1fdd87fca174d0a8597a90df78a8bc5585` |
| 冻结 SQLite SHA-256 | `5f8649f9a594f31ab28c12f8f7f0bcfd0f0f3c73e1551200cc19e8c1af27aabf` |
| 端点 | A(37421672.485, 4300144.085) / B(37434472.485, 4300144.085)（W3 使用） |

### 4.2 实机运行（MySQL + Redis + MinIO + 应用）

```bash
docker compose up -d
SERVER_PORT=18080 java -jar target/geomine3d-backend-0.1.0-W1.jar
python scripts/demo_w2_1204_import.py \
  --base-url http://localhost:18080 \
  --package E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid \
  --snapshot src/test/resources/boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json
```

观测结果（`/tmp/w2-demo2.log`，应用连真实 MinIO）：

| 观测 | 值 |
|---|---|
| 导入 HTTP | `201`，traceId `9092e5e226bf4e0eb54046a780706f33` |
| 导入状态 | `SUCCESS`，`reused=false`，`versionNo=1`，`state=READY` |
| 版本原点 | `(37428072.48500001, 4300144.084999999, 1149.6585127075148)`，`displayZScale=20` |
| 资产 | 8 个：L01/L02/U04F1/U04F2/U04F3/C22/L06/L07，层序 1..8，全部 `sharedGeometry=true` |
| 钻孔 | 12 孔 / 268 段 |
| warnings | 9 条：8 条 shared_geometry + 1 条未消费辅助文件（17 个 VTU/z20/合并场景只入包清单） |
| MinIO | 内容寻址对象存在：`sha256/6c/6c42b476...17583`（L01 渲染轨/壳） |
| 发布 HTTP | `200`，traceId `6e8153ef0ed348d7af41e3ab5ab51fe5`，`PUBLISH null → 4`，`projectRevision=2` |
| 审计 | 2 条：`VERSION_PUBLISH` / `PACKAGE_IMPORT`，traceId 与响应头一致，detail 含 8/12/268 与三个哈希 |
| 错误注入 HTTP | `422`，traceId `6e1756540590460fb2975adc6c510ece` |

错误注入响应（缺少 `shells/L01_shell.glb`）：

```json
{"code":"PACKAGE_INVALID","message":"交付包缺少文件：shells/L01_shell.glb",
 "details":[{"objectCode":"L01","field":"layers[0].shell_glb.path",
   "path":"shells/L01_shell.glb","expected":"存在且可解析的 GLB","actual":null,
   "reason":"MISSING_FILE"}],
 "traceId":"6e1756540590460fb2975adc6c510ece"}
```

### 4.3 两版本交替发布/回滚（同一实机项目）

在同一个项目（project 5）里再导入同一交付包但**不带钻孔快照**，得到第二个 READY 版本
（`v5`，0 孔，Q03）；`v4` 为带 12 孔版本。实机交替操作：

| 操作 | 结果 |
|---|---|
| `publish v5`（expectedRevision=3） | `200`，PUBLISH `v4 → v5`，active=`v5` |
| `rollback v4`（expectedRevision=4） | `200`，ROLLBACK `v5 → v4`，active=`v4` |
| `rollback v5`（expectedRevision=5） | `200`，ROLLBACK `v4 → v5`，active=`v5` |
| 履历 | 4 条：`PUBLISH None→4`、`PUBLISH 4→5`、`ROLLBACK 5→4`、`ROLLBACK 4→5` |
| 最终 | `activeVersionId=5`，项目 `revision=6` |

这说明两个 READY 版本可以在同一项目内反复交替，指针与履历始终一致。

### 4.4 自动化对照

`RealPackageImportIT` 用同一份 12-04 包（35 文件）走 MockMvc + Testcontainers MySQL，
断言 8 对象、八对 shared_geometry、12/268、发布与审计；文件不存在时自动跳过，保持可移植。

## 5. 需要业主拍板的 OPEN QUESTIONS

1. **“首版不接收 VTU/z20/合并场景”的判定口径。** 12-04 正式 hybrid 目录本身就含有
   `vtu/`、`z20/`、`model_combined.glb`。当前实现是：catalog **引用**这些文件作为层几何时
   返回可定位 422；**未被引用**时只计入包清单并给 warning，不登记为资产，因此正式包可以整体导入。
   若口径是“包内出现即拒绝”，则 12-04 包无法整体上传，需要另行约定上传前剥离或单独入口。
2. **包清单是否纳入未消费辅助文件？** 当前实现把 `vtu/`、`z20/`、`model_combined.glb`
   也计入 `package_manifest_sha256`（并给 warning），因此“同一核心包多/少一个 VTU”
   会产生新版本。若希望 VTU 差异不影响去重，需要改为“核心包清单”作为去重键。
3. **`GET package-imports/{id}` 的 `reused` 是否要持久化？** 当前 `import_runs` 没有该列，
   详情固定返回 `false`；如需可追溯，需要 V3 加列。
4. **发布履历列表的 `projectRevision` 是否必须返回？** 当前表不保存历史修订号，
   列表返回 `null`，发布/回滚响应返回操作后修订号；如需列表也返回，需要 V3 加列。
5. **`z_scale` 合理区间** 当前取 `[0.01, 1000]`；请确认正式包之外的通用包是否允许更大的显示夸张。
6. **工程原点范围校验** 当前只做“有限 + |x|,|y|≤1e9 + |z|≤1e7”的宽松检查；
   若 Q02/Q06 给出 CRS 具体边界，可收紧为 CRS 相关范围。
7. **单文件大小上限** 当前只执行包级 10 GB / 500 文件；如需单文件上限（例如单个 GLB ≤ 2 GB），
   请给值，我会加到 `app.package-import` 配置与暂存器。

## 6. 已知遗留（不阻塞 W2 验收）

- 异步导入/SSE、孤儿对象回收、在途上传保护属于 W7-02 / W7-01。
- VTU 轨迹列首版为 `null`；W3-04 的 VTU 对照走离线 QA（Q09）。
- 账户安全加固（首登改密、最后 ADMIN 保护、禁自我禁用）按 Q 裁决留到 W7。
- 旧资产单文件上传接口尚未接 GLB 结构校验；W3-02 会把 `GlbReader` 抽为共用解析核心。
