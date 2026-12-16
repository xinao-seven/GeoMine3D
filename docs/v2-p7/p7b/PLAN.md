# P7b 数据清理准备：盘点、备份、副本演练与执行方案

- 日期：2026-12-16（UTC 备份时间 2026-12-15T16:50:21Z）
- 工作区：`gemine3d-phase2-delivery`（分支 `xinao-seven/gemine3d-phase2-delivery`，基线 `1b6144d`）
- 依据：`FRONTEND_V2_BREAKDOWN.md` §6、§P7；`docs/v2-p7/p7b-handoff.md`
- 本阶段纪律：**未修改/删除交付库 `geomine3d` 任何行、未删除 MinIO 任何对象、未修改活动指针、未停止 5185/18080 服务**。交付库与 MinIO 盘点、备份、隔离副本演练均已完成；临时库 `geomine3d_p7_dryrun` 演练结束后已 DROP。
- 证据目录：`docs/v2-p7/p7b/`（`inventory-before.json`、`keep-list.json`、`remove-list.json`、`bookmark-review.json`、`backup-manifest.json`、`minio-objects-before.json`、`minio-verify.json`、`counts-diff.json`、`dryrun-result.json`、`api-verify-result.json`）
- 清理脚本：`backend-java/scripts/p7b_cleanup.py`（`--dry-run` 默认；`--execute` 强制校验备份；生产库 `--execute` 需 `--confirm-delivery`）

> **2026-12-16 执行更新（最终口径：方案 B）**：业主已确认采用**方案 B** —— 交付库保留项目 7 与 2 个 READY 版本（正式版 7 为活动版本；版本 8 作为 P5 钻孔资源源版本保留，连同 182 孔 / 3268 段资源树、建模任务 1、发布记录 9（from=8→to=7）、v8 视觉配置与审计及 MinIO `modeling-tasks/1/` 输入）。本文档以下 §0/§2/§5/§8 中按方案 A（移除版本 8）的演练计数与预期仅作为准备阶段记录；**实际已按方案 B 执行**，清理脚本 `backend-java/scripts/p7b_cleanup.py` 已更新支持方案 B（含 `--verify-only` 只读复核），实际执行结果、前后计数、备份路径与 SHA-256、验证与回滚见 `docs/v2-p7/p7b/EXECUTE.md`。

## 0. 结论摘要

| 项 | 结果 |
|---|---|
| 正式版身份 | 项目 `7`「锦界煤矿三维地质模型」/ 版本 `7`（`READY`，活动版本）：`catalog=0f335cc8…`、`packageManifest=ebb32e1c…`、`boreholeSnapshot=6dbdabd6…`，8 资产 / 12 孔 / 268 段，另有 P3 附属资产 2、P4 沉陷场 1 |
| 保留集 | 项目 1 个、版本 1 个（READY）、资产 8、孔 12 / 段 268、附属 2、沉陷场 1、个人视觉配置 1、发布 1、导入 1、审计 7、`file_blobs` 17、书签 **0**（现有 4 条书签均为测试书签） |
| 待移除 | 项目 `1,2,3,4,5,6,8`；版本 `1,2,3,4,5,6,8,9`（含 `v8` 模型生成示例）；书签 `6,8,9,84`；建模任务 `1`；测试/示例发布、导入、审计、剖面缓存、资源树记录；孤儿 `file_blobs` 15 |
| 书签冲突 | **无正式/保留书签引用待移除版本**；4 条书签均为测试记录（详见 §5） |
| 备份 | `E:/orca_work/GeoMine3D/backups/p7b-20261216-005021/`；`geomine3d-full.sql` 585,078,713 字节 / SHA-256 `9bc801eb…0db142`；`manifest.json` SHA-256 `8f1d2e9c…6e1149`；备份前后 20 张表计数逐项一致 |
| MinIO | 39 对象 / 58,967,446 字节（`sha256/` 32 + `modeling-tasks/` 7）；32 个内容寻址对象内容 SHA-256 全部与 key 一致；本阶段未删除任何对象 |
| 演练 | `geomine3d_p7_dryrun` 导入备份；`--dry-run` 事务回滚计数不变；`--execute --purge-orphan-blobs` 后验证 22/22 检查通过、16 组外键检查全部为 0、`CHECK TABLE` 全 OK；临时 Java 18082 读接口 19/19 通过；临时库已 DROP |
| 需业主确认 | **版本 8 是 P5 全量钻孔资源树（182 孔 / 3268 段）的源版本**，移除版本 8 必须连带删除 `borehole_resource_sources` 与 3268 条 `borehole_log_segments`；执行前必须确认采用方案 A 还是保留版本 8（详见 §5） |

---

## 1. 只读盘点（交付库 `geomine3d` + MinIO 桶 `geomine3d`）

盘点方式：`docker exec` 只读 SQL（`SELECT`/`information_schema`）+ MinIO S3 `ListObjectsV2`/`GET`（凭据取自 `backend-java/docker-compose.yml` 与 `application.yml` 的本地默认值，不写入本报告/日志）。完整原始数据见 `inventory-before.json` 与 `minio-objects-before.json`。

### 1.1 库表行数（备份前 = 备份后；演练前基准）

| 表 | 行数 | 表 | 行数 |
|---|---:|---|---:|
| `projects` | 8 | `model_versions` | 9 |
| `model_assets` | 58 | `boreholes` | 242 |
| `borehole_segments` | 2105 | `borehole_log_segments` | 3268 |
| `borehole_resource_sources` | 1 | `auxiliary_models` | 2 |
| `settlement_fields` | 1 | `section_bookmarks` | 4 |
| `section_results` | 2501 | `section_jobs` | 0 |
| `version_publications` | 8 | `import_runs` | 10 |
| `audit_events` | 27 | `modeling_tasks` | 1 |
| `visual_preferences` | 2 | `file_blobs` | 32 |
| `app_users` | 4 | `flyway_schema_history` | 11 |

> 同容器另有旧 Python 库 `geomine3d_py`（12 张表、4 个项目），属已退役的旧 Python 服务数据，不在本次 Java 交付库清理范围，未读写其业务数据（仅 `SHOW TABLES`）。

### 1.2 项目（含归档）

| ID | 名称 | 活动版本 | 归档时间 | 版本 / 子记录 | 判定 |
|---:|---|---:|---|---|---|
| 1 | `ascii-project` | — | 2026-12-10 08:49:07 | 无版本 | 移除（W1 测试项目） |
| 2 | `W1-E2E-renamed` | — | 2026-12-10 08:49:07 | v1(DRAFT)、2 资产 | 移除（W1 测试项目） |
| 3 | `W1-E2E-second` | — | 2026-12-09 13:13:49 | v2(DRAFT) | 移除（W1 测试项目） |
| 4 | `1204-实机-24472` | 3 | 2026-12-10 08:49:07 | v3、8 资产/12 孔/268 段、1 导入、2 审计、1 发布 | 移除（W2 实机测试） |
| 5 | `1204-实机-28708` | 5 | 2026-12-10 08:49:07 | v4/v5、16 资产/12 孔/268 段、3 导入、7 审计、4 发布 | 移除（W2 实机测试） |
| 6 | `1204-实机-25132` | 6 | 2026-12-10 08:49:07 | v6、8 资产/12 孔/268 段、2 导入、3 审计、1 发布 | 移除（W2 实机测试） |
| 7 | **锦界煤矿三维地质模型** | **7** | 未归档 | v7（正式）、v8（示例）、3 书签、13 审计、3 导入、1 发布、2 附属、1 沉陷场、2 视觉配置、1 建模任务、2439 剖面缓存、3268 日志段 + 1 资源源 | **保留项目 7 + 版本 7**；清理项目内 v8 及测试子记录 |
| 8 | `w7-e2e-15452` | 9 | 未归档 | v9、1 书签(84)、1 导入、2 审计、1 发布、2 剖面缓存 | 移除（P7a `main_chain` 新建测试项目） |

### 1.3 版本与身份哈希

| ID | 项目 | vNo | 标签 | 状态 | catalog | packageManifest | boreholeSnapshot | 资产/孔/段 | 判定 |
|---:|---:|---:|---|---|---|---|---|---|---|
| 1 | 2 | 1 | W1 草稿版本（中文标签） | DRAFT | — | — | — | 2/0/0 | 移除 |
| 2 | 3 | 1 | second-draft | DRAFT | — | — | — | 0/0/0 | 移除 |
| 3 | 4 | 1 | hybrid_five_unit_gpr_engineering_20261204 | READY | `0f335cc8…` | `d77eba15…` | `dafb5334…` | 8/12/268 | 移除（测试项目；manifest/snapshot 非正式） |
| 4 | 5 | 1 | 同上 | READY | `0f335cc8…` | `d77eba15…` | `dafb5334…` | 8/12/268 | 移除（测试项目） |
| 5 | 5 | 2 | 第二版本-无钻孔 | READY | `0f335cc8…` | `a67acb2f…` | `5c5abdf0…` | 8/0/0 | 移除（测试项目） |
| 6 | 6 | 1 | hybrid_five_unit_gpr_engineering_20261204 | READY | `0f335cc8…` | `ebb32e1c…` | `6dbdabd6…` | 8/12/268 | 移除（测试项目） |
| **7** | **7** | **1** | **hybrid_five_unit_gpr_engineering_20261204** | **READY** | **`0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa`** | **`ebb32e1c6e93472fd48b576e2d1a967ce5ca67f2fbda43108683f7e1d8b39a53`** | **`6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69`** | **8/12/268** | **保留（正式版）** |
| 8 | 7 | 2 | 模型生成示例 | READY | `e28d93c4…` | `59f6922b…` | `929eeda8…` | 8/182/765 | **移除（示例/非正式包；但为 P5 资源树源版本，见 §5）** |
| 9 | 8 | 1 | hybrid_five_unit_gpr_engineering_20261204 | READY | `0f335cc8…` | `ebb32e1c…` | `6dbdabd6…` | 8/12/268 | 移除（测试项目 8 的验收副本） |

正式版判定依据：与 `backend-java/src/test/resources/golden/README.md` 记录的 12-04 正式融合包 catalog SHA-256 一致（`0f335cc8…`），且 `packageManifest=ebb32e1c…`、`boreholeSnapshot=6dbdabd6…` 与 `docs/java-backend/P3_AUXILIARY_MODELS.md` / `W4-05_BROWSER_EVIDENCE.md` / `W7-ACCEPTANCE.md` 中的正式 12-04 快照一致；P3 附属资产（2）与 P4 沉陷场（1）均绑定版本 7。版本 3/4（`d77eba15…`/`dafb5334…`）是 W1/W2 早期快照变体；版本 8 的 catalog/manifest/snapshot 全部不同且钻孔为 182/765 建模控制输入。

正式版 8 个资产（`render_sha256 = shell_sha256`，`vtu_sha256` 均为空）：

| code | layer | 名称 | render/shell SHA-256 |
|---|---:|---|---|
| L01 | 1 | 风积砂层 | `6c42b476829c19d7d030a6b83c833e4e1b874f1792b4cbf557e7ac8cdba17583` |
| L02 | 2 | 土层 | `02c7be684645062f0c1f637dab92bfd6c34b935659daa629dc13dd7d9677953a` |
| U04F1 | 3 | 砂岩 | `e033ba4688fce65fca2dabdabf616e020db7ded817e072df2404778db8a37e70` |
| U04F2 | 4 | 粉砂岩 | `f48bbabbce3c0412295d60f652811f13384298cbc92542aa3672f90649425799` |
| U04F3 | 5 | 泥岩 | `cd397ba1277f1ff74972a99f4ef9a6d585d6ee8e3b7ea0e56c94c1520f41ac83` |
| C22 | 6 | 局部煤2-2 | `7980cab2274e0df96f0783392ab4975005290a6399e3ae0e594d11bb2605e836` |
| L06 | 7 | 煤3-1 | `ddff4c53b1dcba1cd452521e95b0508a5d121c02b5cc9b5581f915e13e8bc924` |
| L07 | 8 | 下伏岩层（理论层） | `5bd24bb5b77c226bac3954cd3835fa5da56ce337ecb900c84e6425bb8b670ed6` |

P3/P4 正式追加（保留，均绑定 project 7 / version 7）：

| 类型 | ID | 字段 | 哈希 |
|---|---:|---|---|
| `auxiliary_models` | 1 | `roadway`（`chapter05_geomine3d_20261204`，shift=0.321506，shiftApplied=1，metersPerUnit=1） | file `f5cd2701f0bf3c43b23e39e3b9f2b90811267b7cdd19fd73d4554e772c86ecab`；alignment `eac2566fc069c173ffdfee091e5312f07d0b96895977f9733b41c660326524ce` |
| `auxiliary_models` | 2 | `workingFace`（同源同配准） | file `e07684004648cc79b66dfdccb5f145d5588702b558ed8295e1d77babb96caca8`；alignment `eac2566f…24ce` |
| `settlement_fields` | 1 | `formal_8obj_pim_v1`（`simulated`，4 阶段 / 8 层 / 344,047 顶点 / max 3.905972 m） | data `413309872fdd10ff1cc3c2f03ebd51179bac29d7b4e6eb481cbf20753af13418`；manifest `9fb7c856c69328fa72e0f5a82c9ecd10b8631695e35e0692a28cacd91590080f`；npz `beed41e0ae854a38e08a7753eae45d4f1138a225069f8922d2dfd65cbaf6715d` |

### 1.4 书签（4 条，均为测试/验收记录）

| ID | 项目/版本 | owner | 名称 | 关键参数 | 判定 |
|---:|---|---:|---|---|---|
| 6 | 7 / 7 | 3 (`editor-e2e`) | `W6 E2E 书签 2026-12-09T18:24:01` | A=(37421672.485,4300144.085) B=(37431862.66488696,4300417.391813767) hw=300 RIGHT z=40 | 移除（E2E 测试） |
| 8 | 7 / 7 | 3 (`editor-e2e`) | `W6 E2E 书签 2026-12-10T05:26:36` | B=(37430818.43104501,4295179.111242514) hw=300 RIGHT z=40 | 移除（E2E 测试） |
| 9 | 7 / 7 | 3 (`editor-e2e`) | `W6 E2E 书签 2026-12-10T05:27:46` | B=(37431411.27186477,4299179.809868112) hw=300 RIGHT z=40 | 移除（E2E 测试） |
| 84 | 8 / 9 | 1 (`admin`) | `W7 实机 B—B′` | A=(37421672.485,4300144.085) B=(37434472.485,4300144.085) hw=300 LEFT z=20，与正式 B—B′ 端点一致 | 移除（P7a `main_chain` 在测试项目新建的验收书签；备份保留，见 §5） |

**正式书签冲突检查结果：无正式/保留书签引用待移除版本；当前库内不存在正式非测试书签（保留集书签数 = 0）。** 详细见 `bookmark-review.json`。

### 1.5 其他记录与引用链

- **个人视觉配置 `visual_preferences`**：id=1（project 7 / version 7 / user 1 / revision 299 / format 4）保留；id=2（project 7 / version 8 / user 1 / revision 70）随版本 8 移除。两者仅通过 `(project_id, model_version_id)` 外键引用版本，不引用 blob。
- **发布 `version_publications`**：共 8 条。项目 4/5/6/8 的 7 条随项目移除（id 1–6、10）。项目 7 仅 id=9（`PUBLISH`，from=8，to=7）——为保留正式发布记录并解除对版本 8 的外键依赖，执行时把 `from_version_id` 置 `NULL`（schema 允许，`PublicationView` 已支持 null）。
- **导入 `import_runs`**：共 10 条。保留 id=7（project 7 / version 7，SUCCESS）；移除其余 9 条：测试项目 4/5/6/8 的 7 条 + project 7 的 id=8（FAILED MISSING_FILE 测试）+ id=9（version 8 建模导入）。`modeling_tasks.id=1` 通过 `import_run_id=9` 引用 id=9，因此先删任务再删导入。
- **建模任务 `modeling_tasks`**：仅 id=1（label「模型生成示例」，project 7，actor 1，SUCCEEDED，`import_run_id=9`，`model_version_id=8`，`input_sha256=6d55db63…`，trace `85bdfe79…`）——随版本 8 移除；其 MinIO 输入对象 `modeling-tasks/1/…`（7 个）列为孤儿对象（未删除）。
- **审计 `audit_events`**：共 27 条。保留 project 7 的 7 条正式/登记/发布记录：id 13（正式包导入）、14（首次发布）、20（从 v8 发布回 v7）、21（P3 附属首次注册）、22（P4 沉陷场注册）、24/25（P3 幂等复核注册）；移除 20 条：测试项目 1–6/8 的 14 条（id 1–12、26、27）+ project 7 的测试记录 6 条（id 15 失败导入、16 建模提交（version null）、17/18/19 版本 8 导入/建模/发布、23 失败附属注册）。`audit_events` 外键 `project_id→projects` 与 `(project_id, model_version_id)→model_versions` 要求先删审计再删版本/项目。
- **剖面缓存**：`section_results` 2501 条 = v7 2439（保留缓存）+ v8 60 + v9 2（移除 62）；`section_jobs` 0。
- **P5 钻孔资源树**：`borehole_resource_sources` 唯一 1 行 `(project 7, model_version 7 → source_version 8)`；`borehole_log_segments` 3268 条（182 孔，3264 正厚 + 4 零厚）全部挂在 model_version 7 上，但 `borehole_id` 引用的是**版本 8 的 182 个孔**。外键链：`borehole_log_segments.model_version_id → borehole_resource_sources.model_version_id`、`borehole_log_segments.borehole_id → boreholes.id`、`borehole_resource_sources.source_version_id → model_versions(project_id,id)`。删除版本 8 前必须先删 3268 条日志段，再删资源源行；详见 §5 业主确认。
- **孔/段共享与拆分**：版本 3/4/6/7/9 各 12 孔/268 段（共 60 孔/1340 段）；版本 8 为 182 孔/765 段；版本 1/2/5 无孔。移除后仅保留版本 7 的 12 孔/268 段。
- **外键汇总（脚本内 16 组检查）**：`projects.active_version_id → model_versions`、`model_versions → projects/file_blobs`、`model_assets → versions/file_blobs`、`boreholes → versions`、`borehole_segments → boreholes`、`borehole_resource_sources → versions(×2)`、`borehole_log_segments → resource_sources/boreholes`、`visual_preferences/section_bookmarks/section_results/section_jobs → versions`、`import_runs → projects/versions`、`modeling_tasks → projects/versions/import_runs`、`version_publications → versions(×2)`、`audit_events → projects/versions`、`auxiliary_models/settlement_fields → versions/file_blobs`。演练后 16 组违例计数全部为 0。

### 1.6 `file_blobs` 共享依赖与孤儿清单（32 → 17）

当前 32 个 blob 中，正式保留集（版本 7 身份 3 + 8 资产 + 3 附属 + 3 沉陷场）引用 17 个；其余 15 个在清理后无引用：

保留 17 个：`0f335cc8…`(catalog v7)、`ebb32e1c…`(manifest v7)、`6dbdabd6…`(snapshot v7)、`6c42b476…`(L01)、`02c7be68…`(L02)、`e033ba46…`(U04F1)、`f48bbabb…`(U04F2)、`cd397ba1…`(U04F3)、`7980cab2…`(C22)、`ddff4c53…`(L06)、`5bd24bb5…`(L07)、`f5cd2701…`(roadway)、`e0768400…`(workingFace)、`eac2566f…`(alignment)、`41330987…`(settlement data)、`9fb7c856…`(manifest)、`beed41e0…`(npz)。

孤儿 15 个（合计 12,950,196 字节）：

| SHA-256 | 字节 | 原引用 |
|---|---:|---|
| `16cfa60f90a6bd600026acea00e1743e194b93d7f17e21f564b6b0c69c0e6a13` | 21 | 版本 1（project 2 DRAFT）资产 |
| `6c5e4d7566a0c4f30e6960075018a2404a7461f6b63031c70cf69c8d660a83bc` | 14 | 版本 1 资产 |
| `f5173b15d92cccf72567dc0bf5c27346e4fbbba7af9d5d19e9aa6fabdad68de8` | 20 | 版本 1 资产 |
| `b9d78dc1bfa9bdf42a7a1af8949523a65d60cc082d0ea8a7523599f0bede009c` | 13 | 版本 1 资产 |
| `d77eba15bbc3ac22a1641afbb8b7d8bde1acf8e766dbb95b93b4ffd06bcfd0bc` | 4473 | 版本 3/4 manifest |
| `dafb5334baa2886e3776fd868d8e5d1fdd87fca174d0a8597a90df78a8bc5585` | 75976 | 版本 3/4 钻孔快照 |
| `5c5abdf0768519eb0dd27d125b7243fedaca8c0a357395dd8b691fbc7609c229` | 31 | 版本 5 钻孔快照 |
| `a67acb2f18ba216480cbdfa97e29a792aba679258702672b0636fb979fc7f2c7` | 4473 | 版本 5 manifest |
| `e28d93c49cc2338a8d0acda4feca96e33a4ec21028dcada6636d76584d642339` | 10556 | 版本 8 catalog（模型生成示例） |
| `59f6922b580eff65bcd1af0d269ea4000e1a9ebdad8bebc1d651b7cc349f496c` | 4473 | 版本 8 manifest |
| `929eeda8dd5861b806564f408f348c316d95a06f42209cec93e213ab0c2843d2` | 201238 | 版本 8 钻孔快照（182 孔） |
| `2a1d475f009f0a4140390663ce5bbe306d3ef21422280aeb6bf16b99568eb6df` | 4880860 | 版本 8 U04F1 |
| `b243d14f22056c94975b46005212cd1f6492c9b746da871f90c7efe31dc2d44d` | 4244172 | 版本 8 U04F2 |
| `c83bbcfafba6a8d143fedf7b8c2ec8e9a03250efcaaebb12fa94e4c1ba930c86` | 3205176 | 版本 8 U04F3 |
| `bf5cdf6d8c5eeee31a189f88bb682de73990551be5b8705847e9ab08f6afb2a3` | 318700 | 版本 8 L06 |

### 1.7 MinIO 对象索引

- 桶 `geomine3d`：39 对象 / 58,967,446 字节
  - `sha256/`：32 对象 / 58,488,070 字节（与 `file_blobs` 32 行一一对应，无缺失/多余）
  - `modeling-tasks/1/`：7 对象 / 479,376 字节（`engine/{borehole-snapshot.json,location.csv,params.json,strata.csv}`、`normalized/{location.csv,strata.csv,summary.json}`）
- 内容校验：`minio-verify.json` 下载全部 39 个对象计算 SHA-256；32 个 `sha256/<aa>/<hash>` 对象内容哈希与 key basename 全部一致，大小与索引一致（`mismatches=[]`、`allSha256KeysMatchContent=true`）。
- 清理后 MinIO 孤儿（本阶段**未删除**）：15 个 `sha256/` 对象（12,950,196 字节）+ `modeling-tasks/1/` 前缀 7 对象（479,376 字节）= 22 对象 / 13,429,572 字节；保留 17 对象 / 45,537,874 字节。清单见 `remove-list.json` 的 `minioOrphans`。

---

## 2. 保留 / 移除清单

完整结构化清单见 `docs/v2-p7/p7b/keep-list.json` 与 `remove-list.json`。

### 2.1 保留集（最终交付库仅此）

- **项目**：`7` 锦界煤矿三维地质模型（`crsKey=Gauss-Kruger`，`active_version_id=7`，未归档，revision 6）
- **版本**：`7`（versionNo 1，label `hybrid_five_unit_gpr_engineering_20261204`，READY，sealed_at 2026-12-09 16:53:37；原点 37428072.485 / 4300144.085 / 1149.6585127，`display_z_scale=20`；三项哈希见 §1.3）
- **资产**：8（§1.3 表，8 个 code 与哈希）
- **钻孔/层段**：12 孔 / 268 段（version 7 钻孔快照 `6dbdabd6…`）
- **附属资产**：2（roadway、workingFace）
- **沉陷场**：1（formal_8obj_pim_v1）
- **视觉配置**：1（id=1，version 7，user 1）
- **发布/导入/审计**：发布 id=9（from NULL→7）、导入 id=7、审计 id 13/14/20/21/22/24/25
- **剖面缓存**：2439 条（version 7）
- **书签**：0 条（库内无正式非测试书签；现有 4 条均为测试书签）
- **`file_blobs`**：17 个（§1.6）

### 2.2 移除集

- **项目**：1、2、3、4、5、6、8（名称/理由见 §1.2 与 `remove-list.json`）
- **版本**：1、2、3、4、5、6、8、9（理由见 §1.3；其中 **8** 是 project 7 的「模型生成示例」版本，catalog/manifest/snapshot 均与正式 12-04 包不同，且仅含建模示例资产与 182 建模孔，不满足保留集身份与哈希；详见 §5 关于 P5 资源树的确认项）
- **书签**：6、8、9、84
- **建模任务**：1；**导入**：除 7 外 9 条；**审计**：除 13/14/20/21/22/24/25 外 20 条；**发布**：除 9 外 7 条（id 9 的 `from_version_id` 置 NULL）
- **视觉配置**：id=2（version 8）
- **附属/沉陷场**：均已在 project 7/version 7，无移除（0）
- **剖面缓存/任务**：`section_results` 非 version 7 的 62 条；`section_jobs` 0
- **资产/孔/段**：`model_assets` 50、`boreholes` 230、`borehole_segments` 1837
- **P5 资源树**：`borehole_resource_sources` 1、`borehole_log_segments` 3268（因源版本 8 移除而连带移除，需业主确认）
- **未引用 blob**：`file_blobs` 15 行（第二阶段 `--purge-orphan-blobs` 回收）；MinIO 22 对象（仅 `--purge-minio` 时回收，本阶段不执行）

---

## 3. 备份（对交付库只读）

- 备份目录（不在仓库内）：`E:/orca_work/GeoMine3D/backups/p7b-20261216-005021/`
- 方式：容器内 `mysqldump --single-transaction --routines --triggers --hex-blob --set-gtid-purged=OFF --default-character-set=utf8mb4 geomine3d`；备份前后逐表 `COUNT(*)` 完全一致（`counts-before.json` 与 `counts-after-backup.json` SHA-256 同为 `709c2bdb…0d7685be`）。

| 文件 | 字节 | SHA-256 |
|---|---:|---|
| `geomine3d-full.sql` | 585,078,713 | `9bc801eb9e3bf209ac5c6350c34f5007209b861419a7e9aad6620c70200db142` |
| `manifest.json` | 1,521 | `8f1d2e9cd128b5f7412b0e07b1d3528a2686d61acd7246ef792f78f7636e1149` |
| `counts-before.json` | 519 | `709c2bdbae08208af7ceacd669541c80ae7b83d79aaf047afdbb204e0d7685be` |
| `counts-after-backup.json` | 519 | `709c2bdbae08208af7ceacd669541c80ae7b83d79aaf047afdbb204e0d7685be` |
| `minio-objects.json` | 10,531 | `7a85923a4347017a3ff1c766a435d77c9da5a2523da989ab52601f24838386be` |
| `minio-verify.json` | 9,328 | `f62bfa312fa8339992e27398f1eeb3a5bdcd1c4459e6bb556f8affa2a9f76b5c` |
| `inventory-before.json` | 83,122 | `346e0e19bebb52e83478fe788602b276229368e4f24324dcf0947de570f86cb9` |

- `manifest.json` 记录上述文件哈希与 MinIO 计数（39 对象 / 58,967,446 字节）；`sha256sums.txt` 同步生成；`docs/v2-p7/p7b/backup-manifest.json` 为副本。
- 备份目录另有演练临时计数文件 `counts-dryrun-import.json`、`counts-dryrun-clean-raw.json`（未写入 manifest）。
- 备份范围说明：MinIO 仅导出对象索引与内容哈希校验（未复制对象二进制）；本阶段及推荐的阶段 1 执行不删除 MinIO 对象，回滚时 blob 仍完整存在。若执行 `--purge-minio`，应先另行备份 `geomine3d-java_minio-data` 卷或保持源文件可用。
- 备份后复核：交付库 20 张表计数仍与 `counts-before.json` 一致；MinIO 39 对象 key/size/etag 与 `minio-objects.json` 一致（P7b 结束前复核）。

---

## 4. 隔离副本演练（未触碰交付库）

### 4.1 环境与步骤

1. 在现有容器 `geomine3d-java-mysql` 新建临时库 `geomine3d_p7_dryrun`（utf8mb4），导入 `geomine3d-full.sql`（耗时 57s）；导入后 20 张表计数与 `counts-before.json` 完全一致。
2. 运行 `p7b_cleanup.py --dry-run --db geomine3d_p7_dryrun --backup-dir <backup>`：事务内执行全部清理与 22 项校验，随后 `ROLLBACK`；回报 `rollbackVerifiedCountsUnchanged=true`，回滚后计数与备份前一致。
3. 运行 `p7b_cleanup.py --execute --db geomine3d_p7_dryrun --backup-dir <backup> --purge-orphan-blobs`（仅临时库）：提交清理 + 第二阶段删除 15 条孤儿 `file_blobs`。
4. 复核：`mysqlcheck --check` 全部表 OK；脚本 22/22 检查通过；16 组外键违例全部 0；临时启动 Java 后端 `:18082` 指向临时库（`ANALYSIS_CACHE_ENABLED=false`、Redis DB 1），`api-verify-result.json` 19/19 通过；随后停止临时后端。
5. `DROP DATABASE geomine3d_p7_dryrun`；确认 `SHOW DATABASES` 仅余交付库等原库；交付库计数与 MinIO 索引复核未变；交付 18080 readiness=200。

### 4.2 各步影响行数（演练实测）

| 语句 | 影响行数 |
|---|---:|
| 删除书签 | 4 |
| 删除 `section_jobs` | 0 |
| 删除 `section_results`（非 v7） | 62 |
| 删除 `borehole_log_segments` | 3268 |
| 删除 `borehole_resource_sources` | 1 |
| 删除 `visual_preferences`（v8） | 1 |
| 删除 `auxiliary_models` / `settlement_fields` | 0 / 0 |
| 删除 `modeling_tasks` | 1 |
| 删除 `import_runs` | 9 |
| 删除发布（非保留） | 7 |
| 发布 id=9 `from_version_id` 置 NULL | 1 |
| 删除 `audit_events` | 20 |
| 删除 `model_assets` | 50 |
| 删除 `borehole_segments` | 1837 |
| 删除 `boreholes` | 230 |
| 清除待删项目活动指针 | 4 |
| 删除 `model_versions` | 8 |
| 删除 `projects` | 7 |
| 第二阶段删除孤儿 `file_blobs` | 15 |

### 4.3 清理前后计数差异（演练最终值）

| 表 | 清理前 | 清理后 | 差值 |
|---|---:|---:|---:|
| `projects` | 8 | 1 | -7 |
| `model_versions` | 9 | 1 | -8 |
| `model_assets` | 58 | 8 | -50 |
| `boreholes` | 242 | 12 | -230 |
| `borehole_segments` | 2105 | 268 | -1837 |
| `borehole_log_segments` | 3268 | 0 | -3268 |
| `borehole_resource_sources` | 1 | 0 | -1 |
| `section_bookmarks` | 4 | 0 | -4 |
| `section_results` | 2501 | 2439 | -62 |
| `section_jobs` | 0 | 0 | 0 |
| `visual_preferences` | 2 | 1 | -1 |
| `auxiliary_models` | 2 | 2 | 0 |
| `settlement_fields` | 1 | 1 | 0 |
| `version_publications` | 8 | 1 | -7 |
| `import_runs` | 10 | 1 | -9 |
| `audit_events` | 27 | 7 | -20 |
| `modeling_tasks` | 1 | 0 | -1 |
| `file_blobs` | 32 | 17 | -15 |
| `app_users` | 4 | 4 | 0 |
| `flyway_schema_history` | 11 | 11 | 0 |

`file_blobs` 17、MinIO 仍为 39 对象（本阶段未清理 MinIO；可选 `--purge-minio` 将删除 22 个孤儿对象，保留 17 个）。

### 4.4 演练验证（`dryrun-result.json`）

- 22/22 自动检查通过：仅 1 个项目 `7`（名称、未归档、activeVersionId=7）；仅 1 个版本 `7`（READY，三项哈希匹配）；8 资产（code + render/shell 哈希匹配）；12 孔 / 268 段；2 附属资产（哈希匹配）；1 沉陷场（哈希匹配）；无测试书签/无引用待删版本；发布/导入/审计/视觉配置仅引用保留版本；建模任务清空；P5 资源树记录清零；16 组外键检查全部 0；孤儿 blob 清单存在后第二阶段清空。
- `CHECK TABLE`：15 张保留表全部 `OK`。
- 临时 Java `:18082` 只读接口 19/19（`api-verify-result.json`）：`GET /projects` 1 个；`/projects/7/versions` 1 个 READY；资产 8；`/boreholes` 12 孔/268 段；`/boreholes?scope=RESOURCE` 回退为 12/268 且 200；书签列表 200 空；附属 2；沉陷场 1 且 manifest 200；发布 1（fromVersionId=null）；审计 7；建模任务空；视觉配置 200；已删项目 8 / 版本 8 返回 404；首个资产文件 `variant=render` 200 且非空。
- 证据：`docs/v2-p7/p7b/dryrun-result.json`、`api-verify-result.json`、`counts-diff.json`。

---

## 5. 需业主确认事项（执行前）

1. **【必须确认】版本 8（模型生成示例）与 P5 全量钻孔资源树的依赖冲突。**
   - 按 §6 保留集（正式包身份与快照哈希）版本 8 不属于保留集：其 catalog `e28d93c4…`、manifest `59f6922b…`、snapshot `929eeda8…` 与正式 12-04 包不同，标签为「模型生成示例」，是 V02 建模示例任务（`modeling_tasks.id=1`）的产物。**演练按移除版本 8 执行（方案 A）**。
   - 但版本 8 同时是 P5 正式功能的资源树数据源：`borehole_resource_sources(project 7, version 7 → source_version 8)` 与 `borehole_log_segments`（3268 条、182 孔实测岩性日志，挂在版本 7 上但引用版本 8 的 182 个孔）。删除版本 8 必须连带删除这 1 条资源源与 3268 条日志段（演练已按此执行）；前端资源/统计页中的「全量 182 孔 / 3268 段」「全量实测来自版本 8」及 P6 `4+2` 中依赖 RESOURCE 的统计将退回版本 7 的 12 孔 / 268 段。相关文档（`docs/v2-p5b-fix/README.md`、`docs/v2-borehole-fix/README.md`、`docs/v2-p6-redesign/README.md`、`docs/phase2-ui5-captures/README.md`）曾将版本 8 作为历史 READY 版本保留。
   - 请业主在以下两项中裁定：
     - **方案 A（当前演练/脚本实现）**：严格按 §6/P7 最终状态，移除版本 8 及其资源树依赖，交付库仅 1 项目 1 READY 正式版本；接受 182 孔/3268 段资源树与依赖它的统计口径下线。
     - **方案 B**：保留版本 8 作为正式资源源版本（交付库保留 2 个 READY 版本：正式版 7 + 版本 8），保留 182 孔/3268 段资源树；此方案与 §6「只有演示项目和正式版留在交付库」冲突，需修订验收口径，且不能直接运行当前脚本（当前脚本按方案 A 移除版本 8）。
2. **书签 84 与「正式书签」**：当前库内 4 条书签（6/8/9/84）均为测试/验收记录，保留集正式非测试书签为 0 条，未发现正式/保留书签引用待移除版本。书签 84「W7 实机 B—B′」虽引用待移除的版本 9，但由 P7a `main_chain` 在测试项目 8 新建，按任务清单归为测试书签移除（备份保留）；其坐标与正式 B—B′ 一致。若业主希望在交付演示中保留该 B—B′ 书签，请确认在清理前/后在项目 7 版本 7 上通过 UI 新建（脚本只删除 id 6/8/9/84，不删除其他书签）。
3. **MinIO 孤儿对象回收时机**：本阶段未删除任何 MinIO 对象；建议执行阶段先只做 DB 清理并保留 15 个孤儿 blob 行/22 个 MinIO 对象观察，确认演示通过后再执行第二阶段回收（`--purge-orphan-blobs --purge-minio`）。如执行 `--purge-minio`，请先备份 `geomine3d-java_minio-data` 卷或确认源文件可用于恢复，否则回滚仅能恢复 DB，MinIO 孤儿对象无法还原（保留集 17 个对象不受影响）。
4. **测试账号**：`app_users` 保留 4 个账号（`admin`、`viewer-e2e`、`editor-e2e`、`editor2-e2e`）。它们是 W6/权限回归使用的账号，不属于项目/版本选择器可见数据；本方案不删除。如需交付仅留 `admin`，请另行确认（删除前需确认无外键引用，当前正式记录均由 user 1 创建）。
5. **备份刷新**：P7b 备份时间 2026-12-16 00:50（本地）。若从本报告到执行之间发生新写入（例如业主走查新建正式书签/配置），执行前请重新 mysqldump 并校验新备份，再重跑脚本 `--dry-run`（脚本会拒绝清理不在审计清单内的新项目/版本，并保留不在测试清单内的新书签）。

> **业主裁定记录（2026-12-16）**：业主选择**方案 B**（保留版本 8 作为资源源版本），并授权执行清理与在项目 7 / 版本 7 新建正式 B—B′ 书签。已按方案 B 执行完成，执行前重新做了全新备份（`E:/orca_work/GeoMine3D/backups/p7b-exec-20261216-134500/`），详情见 `docs/v2-p7/p7b/EXECUTE.md`。以上 §5 中方案 A 的演练结论仅作历史记录。

---

## 6. 执行命令（待业主确认后，在低写入窗口执行）

> 本阶段未对交付库运行 `--execute`。执行时数据库凭据从环境变量读取（`MYSQL_ROOT_PASSWORD` / `MYSQL_PWD` / `DB_PASSWORD`），不要写入命令历史或报告；脚本不会打印密码。

```bash
cd C:/Users/xinao/orca/workspaces/GeoMine3D/gemine3d-phase2-delivery   # 或其他检出的交付仓库根目录
export MYSQL_ROOT_PASSWORD=<从 backend-java 配置/环境读取>

# 0) 脚本会自动校验 project 7 activeVersionId=7 且版本 7 READY 及三项正式哈希。
#    若活动指针不是 7，先用管理员在低写入窗口调用：
#    POST /api/v1/projects/7/versions/7/publish

# 1) 第一阶段：仅清理 DB 测试/示例记录（不删 blob 行、不删 MinIO 对象）
python backend-java/scripts/p7b_cleanup.py --execute --confirm-delivery \
  --backup-dir E:/orca_work/GeoMine3D/backups/p7b-20261216-005021 \
  --json-out docs/v2-p7/p7b/execute-phase1.json

# 2) 复核 phase1 结果及孤儿 blob 清单；确认后第二阶段：回收 15 条孤儿 file_blobs 行
#    （--purge-minio 可选；执行前请先备份 MinIO 卷或确认源文件可恢复）
python backend-java/scripts/p7b_cleanup.py --execute --confirm-delivery \
  --backup-dir E:/orca_work/GeoMine3D/backups/p7b-20261216-005021 \
  --purge-orphan-blobs --json-out docs/v2-p7/p7b/execute-phase2-db.json

# 3) 可选：确认演示通过后再回收 MinIO 22 个孤儿对象（仅允许交付库 + --confirm-delivery）
python backend-java/scripts/p7b_cleanup.py --execute --confirm-delivery \
  --backup-dir E:/orca_work/GeoMine3D/backups/p7b-20261216-005021 \
  --purge-orphan-blobs --purge-minio \
  --json-out docs/v2-p7/p7b/execute-phase2-minio.json

# 临时库演练（任何阶段都可先跑；不要对交付库使用 --dry-run 以免产生锁/undo 干扰）
# python backend-java/scripts/p7b_cleanup.py --dry-run --db <临时库> --backup-dir <备份目录>
```

脚本安全约束：
- `--dry-run` 默认模式：`START TRANSACTION … ROLLBACK`，不落库；
- `--execute` 必须提供 `--backup-dir` 且 `manifest.json` 内全部文件存在、大小与 SHA-256 逐一校验通过；对接生产库名 `geomine3d` 额外要求 `--confirm-delivery`；
- 清理前预检：项目 7 必须存在且 `activeVersionId=7`，版本 7 READY 且三项哈希匹配；出现审计清单（项目 1–6/8、版本 1–6/8/9）之外的新项目/新版本立即中止；
- 全部删除在单事务内执行，事务内即做 22 项校验（含外键/保留集/哈希），失败即退出（dry-run 不提交；execute 会在结果中显式 `ok:false`）；
- 仅第二阶段且 `--purge-minio` 时才访问 MinIO 执行删除；`--purge-minio` 禁止用于非 `geomine3d` 库。

---

## 7. 回滚步骤

演练阶段未触碰交付库，无需回滚。若未来执行清理后需要回滚：

1. **停止写入/后端**：按 `docs/v2-p7/RUNBOOK.md` 停止守护任务或 Java 进程（避免恢复期间连接/写入；Redis 仅缓存，可留待后面清理缓存键）。
2. **校验备份**（恢复前再次核对）：
   ```bash
   sha256sum E:/orca_work/GeoMine3D/backups/p7b-20261216-005021/geomine3d-full.sql
   # 期望 9bc801eb9e3bf209ac5c6350c34f5007209b861419a7e9aad6620c70200db142
   # manifest.json 期望 8f1d2e9cd128b5f7412b0e07b1d3528a2686d61acd7246ef792f78f7636e1149
   ```
3. **恢复数据库**（使用与清理时相同的 MySQL 容器；凭据只通过 `MYSQL_PWD` 传入）：
   ```bash
   docker exec -e MYSQL_PWD=<root密码> geomine3d-java-mysql mysql -uroot \
     -e "DROP DATABASE IF EXISTS geomine3d; CREATE DATABASE geomine3d CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
   docker exec -i -e MYSQL_PWD=<root密码> geomine3d-java-mysql mysql -uroot \
     --default-character-set=utf8mb4 geomine3d \
     < E:/orca_work/GeoMine3D/backups/p7b-20261216-005021/geomine3d-full.sql
   ```
4. **清理缓存**：清空或删除 Redis 分析缓存键（前缀 `geomine3d`，或重启 `geomine3d-java-redis`），避免旧版本缓存命中。
5. **MinIO**：
   - 若执行阶段**未**运行 `--purge-minio`（推荐阶段 1/2-db）：MinIO 对象全部保留，DB 恢复后即可读到全部 32 个 blob；无需恢复对象。
   - 若已运行 `--purge-minio`：保留集 17 个对象未删除，但 15 个被回收的 `sha256` 对象与 `modeling-tasks/1/*` 需从预执行 MinIO 卷备份或源文件恢复；恢复后可用 `minio-verify.json` 核对对象与内容哈希。
6. **重启并复核**：重新启动 Java 后端（`backend-java/scripts/delivery/start-backend.ps1` 或等待守护拉起），确认 readiness 200；用只读 SQL/API 核对 20 张表行数与 `counts-before.json` 一致（8 项目、9 版本、8 书签、32 blobs 等），并复核 `geomine3d-full.sql` 恢复后的正式哈希。保留 `docs/v2-p7/p7b/execute-*.json` 记录回滚事实。

---

## 8. 预期最终状态（方案 A，按演练结果）

| 项 | 预期值 |
|---|---|
| 项目 | 仅 `7` 锦界煤矿三维地质模型，未归档，`active_version_id=7` |
| 版本 | 仅 `7` `hybrid_five_unit_gpr_engineering_20261204`，READY；catalog/manifest/snapshot 同 §1.3 |
| 资产 / 孔 / 段 | 8 资产（27 环由前端几何计算）/ 12 孔 / 268 段 |
| 附属资产 / 沉陷场 | 2（roadway、workingFace）/ 1（formal_8obj_pim_v1） |
| 书签 | 0（现有 4 条测试书签全部移除；无正式书签） |
| 发布 / 导入 / 审计 / 建模任务 | 1（id 9，from NULL→7）/ 1（id 7）/ 7（id 13,14,20,21,22,24,25）/ 0 |
| 视觉配置 | 1（id 1，user 1，version 7） |
| 剖面缓存 | 2439（version 7） |
| `borehole_resource_sources` / `borehole_log_segments` | 0 / 0（随版本 8 移除；若业主选方案 B 则不同） |
| `file_blobs` | 第二阶段后 17 个（若未执行 blob purge 则为 32 个含 15 孤儿） |
| MinIO 对象 | 未 `--purge-minio` 时 39 对象；执行后 17 对象 / 45,537,874 字节 |
| API 检查 | `/projects` 1；版本 1；资产 8；默认孔 12/268；书签 `[]`；附属 2；沉陷场 1；已删项目 8/版本 8 返回 404（演练 19/19） |

---

## 9. 交付文件与复现

- 脚本：`backend-java/scripts/p7b_cleanup.py`
- 报告：`docs/v2-p7/p7b/PLAN.md`
- 证据（均在 `docs/v2-p7/p7b/`）：`inventory-before.json`、`keep-list.json`、`remove-list.json`、`bookmark-review.json`、`counts-before.json`、`counts-diff.json`、`backup-manifest.json`、`minio-objects-before.json`、`minio-verify.json`、`dryrun-result.json`、`api-verify-result.json`
- 备份（仓库外）：`E:/orca_work/GeoMine3D/backups/p7b-20261216-005021/`
- 复现演练（需临时库）：见 §6 `--dry-run` / `--execute --db <临时库>`；本报告演练命令为：
  `python backend-java/scripts/p7b_cleanup.py --dry-run --db geomine3d_p7_dryrun --backup-dir <backup>`
  与 `python backend-java/scripts/p7b_cleanup.py --execute --db geomine3d_p7_dryrun --backup-dir <backup> --purge-orphan-blobs`。
- 本阶段未对交付库 `geomine3d` 或 MinIO 执行任何写操作；未修改 `5185`/`18080` 服务。
