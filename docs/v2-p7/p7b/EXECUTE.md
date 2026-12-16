# P7b 数据清理正式执行记录（方案 B）

- 日期：2026-12-16（UTC 执行窗口 `2026-12-16T05:45:29Z`–`2026-12-16T05:45:31Z`）
- 工作区：`gemine3d-phase2-delivery`（分支 `xinao-seven/gemine3d-phase2-delivery`，执行前基线 `ada4ab6`）
- 依据：`docs/v2-p7/p7b/PLAN.md`、`docs/v2-p7/p7b-handoff.md`、`FRONTEND_V2_BREAKDOWN.md` §6、业主确认的**方案 B**
- 结论：**已按方案 B 完成交付库 `geomine3d` 清理（含 DB 阶段孤儿 `file_blobs` 回收）并新建正式书签「B—B′ 主剖面」（id=91）**。最终交付库为 1 个项目、2 个 READY 版本（正式版 7 活动；资源源版本 8 保留）、1 条正式书签；数据库检查 28/28、API 58/58、前端 5185 UI 19/19 全部通过；服务 5185/18080 保持可用。清理执行时 MinIO 未删除对象（39 对象）；**业主最终走查通过后的收尾已删除清单内 8 个孤儿 `sha256/` 对象，MinIO 剩余 31 对象 / 58,882,425 字节**（详见 §6.5、§8 与 §11）。

> **2026-12-16 收尾记录（业主最终走查通过后）**：按本文件 §6.5 / `minio-objects-after.json` 清单重新列举并核对（39 对象 / 58,967,446 字节，与清单逐项一致），随后仅删除清单内 8 个孤儿 `sha256/` 对象（85,021 字节），保留其余 31 对象（24 个 `sha256/` + 7 个 `modeling-tasks/1/` 输入，58,882,425 字节）；删除前后索引与抽验保留对象内容哈希见 `minio-objects-before-purge.json`、`minio-purge-result.json`、`minio-objects-final.json`。收尾复核：DB 只读 28/28（`verify-after-final.json`）、API 58/58（`api-verify-final.json`）；MinIO 容器 healthy；18080/5185 保持 200。业主走查期间前端产生了合法的 v7 剖面缓存新增与视觉配置 revision 推进（见 §6.5 收尾说明），不影响清理不变量。

## 0. 最终状态摘要（方案 B）

| 项 | 最终值 |
|---|---|
| 项目 | 仅 `7`「锦界煤矿三维地质模型」（未归档，`active_version_id=7`，revision 6） |
| 版本 | 2 个 READY：`7` 正式版 `hybrid_five_unit_gpr_engineering_20261204`（**活动版本**）与 `8` 资源源版本「模型生成示例」 |
| 身份哈希 | v7：catalog `0f335cc8…c7aa` / manifest `ebb32e1c…9a53` / snapshot `6dbdabd6…4d69`；v8：catalog `e28d93c4…2339` / manifest `59f6922b…f496c` / snapshot `929eeda8…43d2`（均与备份前一致） |
| 资产 | 16（v7 8 + v8 8，16 条资产记录哈希逐项匹配） |
| 钻孔 / 层段 | v7 快照 12 孔 / 268 段；v8 快照 182 孔 / 765 段；合计 194 / 1033 |
| P5 资源树 | `borehole_resource_sources` 1 条（project 7 / version 7 → source_version 8）；`borehole_log_segments` 3268 条（182 孔）；`/boreholes?scope=RESOURCE` 返回 182 孔 / 3268 段 |
| 附属资产 / 沉陷场 | 2（roadway、workingFace，绑定 v7）/ 1（`formal_8obj_pim_v1`，绑定 v7） |
| 书签 | 1：id `91`「B—B′ 主剖面」（project 7 / version 7，owner admin=1，几何沿用原书签 84） |
| 发布 / 导入 / 审计 / 建模任务 | 发布 1（id 9，`from=8→to=7`，未置 NULL）/ 导入 2（id 7、9）/ 审计 11（id 13,14,16,17,18,19,20,21,22,24,25）/ 建模任务 1（id 1，v8，import 9，SUCCEEDED） |
| 视觉配置 | 2（id 1 → v7；id 2 → v8，均 user 1；执行时为 rev 299 / 70，业主走查后为 rev 331 / 74） |
| 剖面缓存 | `section_results` 执行时 2499（v7 2439 + v8 60）；业主走查后 v7 新增 14 条合法缓存 → 2513（v7 2453 + v8 60），无已移除版本缓存；`section_jobs` 0 |
| `file_blobs` | 24（已删除 8 条无引用测试 blob 记录，孤儿清零） |
| MinIO | **最终 31 对象 / 58,882,425 字节**（保留 24 个 `sha256/` + 7 个 `modeling-tasks/1/` 输入）；清理执行时为 39 对象 / 58,967,446 字节，收尾已按清单删除 8 个孤儿 `sha256/` 对象 / 85,021 字节 |
| 外键检查 | 16 组外键违例全部为 0 |
| 服务 | `18080` readiness=200；`5185` 前端=200；MySQL / Redis / MinIO 容器均 healthy（清理未停服务、未重启后端） |

## 1. 脚本调整（方案 B）与临时库演练

`backend-java/scripts/p7b_cleanup.py` 已从方案 A 更新为方案 B：

- 保留版本集合 `[7, 8]`；移除项目 `1–6, 8` 与版本 `1–6, 9`、测试书签 `6/8/9/84`、测试导入 id 8、测试审计 `15/23`（保留 v8 建模链审计 `16/17/18/19`）、测试发布 7 条；发布 id 9 保持 `from_version_id=8`、不再置 NULL；建模任务 1、导入 9、v8 视觉配置、资源源行（7→8）与 3268 条日志段全部保留。
- 孤儿 blob 回收只删除无引用的 8 条测试 blob；保留 v7 17 个 + v8 7 个（catalog/manifest/snapshot 与 4 个 v8 资产）共 24 个引用 blob。
- 新增 `--verify-only` 只读复核模式（期望正式书签存在、孤儿 blob 为 0）；校验项更新为方案 B 的 27/28 项检查。
- 新增只读复核脚本：`backend-java/scripts/p7b_verify_api.py`（API 58 项）与 `backend-java/scripts/p7b_verify_ui.mjs`（前端 CDP 19 项）。

隔离临时库演练（使用准备阶段备份 `p7b-20261216-005021`，临时库 `geomine3d_p7_dryrun` 导入 20 张表耗时 57s）：

| 步骤 | 结果 | 证据 |
|---|---|---|
| `--dry-run --db geomine3d_p7_dryrun` | 27/27 检查通过；事务回滚后 20 张表计数与备份前一致（`rollbackVerifiedCountsUnchanged=true`） | `dryrun-planb-result.json` |
| `--execute --db geomine3d_p7_dryrun --purge-orphan-blobs` | 27/27 通过；删除 8 条孤儿 `file_blobs` 后孤儿 0，保留 24 blobs | `dryrun-planb-execute-result.json` |
| 演练后 | `DROP DATABASE geomine3d_p7_dryrun`；交付库与 MinIO 未触碰 | 已复核 `SHOW DATABASES` |

> 演练最终计数：1 项目 / 2 版本 / 16 资产 / 194 孔 / 1033 段 / 3268 日志段 / 1 资源源 / 2 视觉配置 / 2 附属 / 1 沉陷场 / 11 审计 / 2 导入 / 1 发布 / 1 建模任务 / 2499 剖面缓存 / 24 blobs（书签待正式执行后新建）。

## 2. 执行前全新备份

- 备份目录（仓库外）：`E:/orca_work/GeoMine3D/backups/p7b-exec-20261216-134500/`
- 方式：`docker exec ... mysqldump --single-transaction --routines --triggers --hex-blob --set-gtid-purged=OFF --default-character-set=utf8mb4 geomine3d`（凭据仅运行时通过环境变量注入，未写入文档/日志）；备份耗时 14.5s。
- 行数一致性：备份前后 20 张表 `COUNT(*)` 逐项一致（两份计数文件 SHA-256 相同）；MinIO 索引 39 对象 / 58,967,446 字节（32 `sha256/` + 7 `modeling-tasks/1/`），key/size/etag 与准备阶段备份完全一致。

| 文件 | 字节 | SHA-256 |
|---|---:|---|
| `geomine3d-full.sql` | 585,078,713 | `07cb77e089cb8d3bccd6bae801101e2c247834a8804f5fa438263faec2afb819` |
| `manifest.json` | 1,332 | `30084fbfabc01c485da911c2f4b370b069a9290b26bbc752f160320a7300911c` |
| `counts-before.json` | 519 | `709c2bdbae08208af7ceacd669541c80ae7b83d79aaf047afdbb204e0d7685be` |
| `counts-after-backup.json` | 519 | `709c2bdbae08208af7ceacd669541c80ae7b83d79aaf047afdbb204e0d7685be` |
| `minio-objects.json` | 10,361 | `a7342eb876b71b14670057cf4411d210b91d84370aa3d40eb94707374e00fcd8` |
| `sha256sums.txt` | 431 | 记录上述哈希与 manifest 哈希 |
| `docs/v2-p7/p7b/exec-backup-manifest.json` | 1,332 | 仓库内副本，内容与 manifest 相同 |

- 两个备份均复核存在且 manifest 校验通过（`backup-verification.json`）：
  - 第 1 步准备备份：`E:/orca_work/GeoMine3D/backups/p7b-20261216-005021/`，`geomine3d-full.sql` 585,078,713 字节 / SHA-256 `9bc801eb9e3bf209ac5c6350c34f5007209b861419a7e9aad6620c70200db142`，manifest SHA-256 `8f1d2e9cd128b5f7412b0e07b1d3528a2686d61acd7246ef792f78f7636e1149`。
  - 执行前备份（本表）已验证 SQL 末尾 `-- Dump completed on 2026-12-16 5:45:14`；并将该 SQL 恢复到临时库 `geomine3d_p7_restorecheck` 复核 20 张表行数与 `counts-before.json` 完全一致后 DROP（演练恢复通过，未触碰交付库）。

## 3. 正式执行（交付库 `geomine3d`）

执行命令（密码未记录在文档/命令日志中，通过运行时环境变量注入；脚本会先校验 manifest 中全部文件大小与 SHA-256 才执行）：

```bash
cd C:/Users/xinao/orca/workspaces/GeoMine3D/gemine3d-phase2-delivery
MYSQL_PWD=<root password> python backend-java/scripts/p7b_cleanup.py \
  --execute --confirm-delivery \
  --backup-dir E:/orca_work/GeoMine3D/backups/p7b-exec-20261216-134500 \
  --purge-orphan-blobs \
  --json-out docs/v2-p7/p7b/execute-result.json
```

- 结果：`ok=true`，事务内 + 提交后校验 27/27 通过；耗时约 2 秒（05:45:29Z–05:45:31Z）；18080/5185 始终保持 200，未重启后端。
- 清理影响行数（`execute-result.json` 的 `affected`）：

| 操作 | 影响行数 |
|---|---:|
| 删除书签（6/8/9/84） | 4 |
| 删除 `section_jobs` | 0 |
| 删除 `section_results`（仅移除 v9 的 2 条） | 2 |
| 删除 `borehole_log_segments`（资源树保留） | 0 |
| 删除 `borehole_resource_sources`（7→8 保留） | 0 |
| 删除 `visual_preferences`（v7/v8 保留） | 0 |
| 删除 `auxiliary_models` / `settlement_fields` | 0 / 0 |
| 删除 `modeling_tasks`（任务 1 保留） | 0 |
| 删除 `import_runs`（保留 7、9） | 8 |
| 删除 `version_publications`（保留 id 9） | 7 |
| 删除 `audit_events`（保留 11 条） | 16 |
| 删除 `model_assets`（保留 v7/v8 各 8） | 42 |
| 删除 `borehole_segments` | 1072 |
| 删除 `boreholes` | 48 |
| 清除待删项目活动指针（项目 4/5/6/8） | 4 |
| 删除 `model_versions`（1–6、9） | 7 |
| 删除 `projects`（1–6、8） | 7 |
| 第二阶段删除孤儿 `file_blobs` | 8 |

- MinIO 孤儿清单（写回 `execute-result.json` 的 `minioOrphans`，未执行删除）：`sha256Keys` 8 个（见 §6.5），`modelingTaskPrefixes=[]`（建模任务 1 保留，输入对象保留）。

## 4. 新建正式书签

- 方式：**通过现有 Java API 以管理员（admin，user 1）身份创建**，未直接写 SQL。原因：`POST /api/v1/projects/{p}/section-bookmarks` 会按服务端认证主体固定 `owner_id`，并校验目标版本必须是该项目 READY 版本、相机 `up` 单位向量/非共线、图层编码属于版本 7、端点距离与半宽等 schema 约束；满足「所有者创建」的现有 API 约束，且创建后立即经 API 回读验证。
- 来源几何：清理前从数据库捕获原书签 84（`W7 实机 B—B′`，项目 8 / 版本 9）完整字段到 `formal-bookmark-source.json`，按字段原样复制到项目 7 / 版本 7：
  - `name`: `B—B′ 主剖面`；`modelVersionId`: `7`；`corridorHalfWidthM`: `300.0`；`retainedSide`: `LEFT`；`displayZScale`: `20.0`
  - `a`: (37421672.485, 4300144.085)；`b`: (37434472.485, 4300144.085)（长 12800.00 m）
  - `camera`: `positionM`(37428072.485, 4300144.085, 1500)、`targetM`(37428072.485, 4300344.085, 1100)、`up`(0,0,1)、`zoom` 1.5
  - `layerStates`: `L01` visible=false opacity=0.4；`L02` visible=true opacity=0.65
- 结果：`POST /api/v1/projects/7/section-bookmarks` 返回 **201**，`id=91`、`ownerId=1`、`modelVersionId=7`；`GET` 单条与 `GET` 列表（total=1）回读全部字段与来源几何一致（`formal-bookmark.json` 中 15 项检查全部 true）。旧测试书签 id 6/8/9/84 均已删除，API 访问返回 404。

## 5. 清理前后计数

（清理后为 `verify-after.json` 最终值；书签在清理提交时为 0，新建正式书签后为 1。）

| 表 | 清理前 | 清理后（最终） | 差值 |
|---|---:|---:|---:|
| `projects` | 8 | 1 | -7 |
| `model_versions` | 9 | 2 | -7 |
| `model_assets` | 58 | 16 | -42 |
| `boreholes` | 242 | 194 | -48 |
| `borehole_segments` | 2105 | 1033 | -1072 |
| `borehole_log_segments` | 3268 | 3268 | 0 |
| `borehole_resource_sources` | 1 | 1 | 0 |
| `section_bookmarks` | 4 | 1（清理后 0 + 新建 1） | -3 |
| `section_results` | 2501 | 2499 | -2 |
| `section_jobs` | 0 | 0 | 0 |
| `visual_preferences` | 2 | 2 | 0 |
| `auxiliary_models` | 2 | 2 | 0 |
| `settlement_fields` | 1 | 1 | 0 |
| `version_publications` | 8 | 1 | -7 |
| `import_runs` | 10 | 2 | -8 |
| `audit_events` | 27 | 11 | -16 |
| `modeling_tasks` | 1 | 1 | 0 |
| `file_blobs` | 32 | 24 | -8 |
| `app_users` | 4 | 4 | 0（未删除测试账号） |
| `flyway_schema_history` | 11 | 11 | 0 |

## 6. 验证结果

### 6.1 数据层只读复核（`--verify-only`，`verify-after.json`）

- **28/28 检查通过**，`ok=true`。要点：仅 1 个项目（id 7，未归档，活动指针 v7）；恰 2 个 READY 版本（7、8）且三项身份哈希匹配；v7/v8 各 8 资产、哈希匹配；v7 12 孔/268 段、v8 182 孔/765 段；2 附属资产、1 沉陷场哈希匹配；正式书签 91 存在且与书签 84 几何一致（owner 1、v7、名称、端点、半宽、保留侧、倍率、相机、图层）；发布仅 id 9（from=8→to=7）；导入仅 7/9；审计恰为 11 条保留记录；建模任务 1 保留（v8/import 9/SUCCEEDED）；视觉配置 id1(v7)/id2(v8)；资源源 1 条（7→8）+ 3268 日志段；剖面缓存 v7 2439 + v8 60、jobs 0；16 组外键违例 0；孤儿 `file_blobs` 0。

### 6.2 Java API 复核（`api-verify-planb-result.json`，`p7b_verify_api.py`）

- **58/58 检查通过**，`ok=true`。要点：
  - `GET /projects` 仅 1 个项目 id 7，`activeVersionId=7`；`GET /projects/7/versions` 为 2 个 READY（7、8），哈希一致；`GET` 单版本 200。
  - v7/v8 资产各 8，metadata 哈希逐项匹配；实际下载 v7 L01 `variant=render`（337,340 字节）与 v8 U04F1（4,880,860 字节）内容 SHA-256 与正式/资源源哈希一致。
  - `/versions/7/boreholes` 12/268；`/versions/8/boreholes` 182/765；`/versions/7/boreholes?scope=RESOURCE` **182 孔 / 3268 段**（资源树完整）。
  - 分析接口（v7）：`analysis/section` B—B′ → **8 对象 / 27 环**、长 12800 m、z 1041–1293.34、`skipped=[]`，inline 走廊 12/268；`section-boreholes` 12/268；`useResourceBoreholes=true` 走廊 16/305；`virtual-borehole` 中点 usedNeighbors=8、最近 J707 186.95 m、煤3-1 顶/底/厚 **104.80 / 108.04 / 3.23 m**（资源源模式亦 200，17 层）。
  - 附属资产 2（roadway/workingFace）metadata 与文件内容哈希匹配（8,446,600 / 639,800 字节）；沉陷场 1（`formal_8obj_pim_v1`，4 阶段）metadata、manifest（34,062 字节）与 data（16,514,256 字节）内容 SHA-256 全部匹配。
  - 书签列表 total=1（id 91，名称/坐标/半宽/保留侧/倍率/图层一致），单条回读一致；旧测试书签 6/8/9/84 在项目 7 下均 404。
  - 发布仅 id 9（from 8→to 7）；导入 7（v7）、9（v8）200 SUCCESS，已删导入 8 为 404；审计恰 11 条保留记录；建模任务列表 total=1（id 1，label 模型生成示例，version 8，importRun 9，SUCCEEDED），详情 200，审计链 4 条（16/17/18/19）；视觉配置 v7 rev 299、v8 rev 70，v9 404。
  - 已删项目 1–6、8 全部 404；项目 7 已删版本 1–6、9 全部 404；项目 8/版本 9 404。

### 6.3 前端 5185 复核（`ui-verify-result.json`，`p7b_verify_ui.mjs`，无头 Chrome/CDP）

- **19/19 检查通过**（1920×1080；含全程 Java-only 网络与页面异常检查：零 `/api`/`/static`/`/data`/fixture/v2-mock 旧请求、零页面异常、零 console error）：
  - **冷启动** `/` → `/workspace/7?version=7`：显示「锦界煤矿三维地质模型」、`8 层已载`；单项目（无 `.project-switch` 项目选择器），旧测试项目名均不出现；默认版本触发器显示 `v1 · READY · 活动`（UI 以 versionNo 显示 v1=版本 id 7），rail 为 `v1`。
  - **版本选择器**：下拉仅 2 个 READY 版本项 —— `v1 活动 hybrid_five_unit_gpr_engineering_20261204` 与 `v2 历史版本 模型生成示例`，外加「回到活动版本」；旧测试版本（v3–v9）不出现。
  - **资源树**：地层 `8/8`；展开钻孔显示 `0/182`，来源行「展示快照 · 版本 ID 8 · 3268 层段 · 剖面/虚拟孔分析使用当前展示的 182 孔全量实测层段」。
  - **切换版本 8**：经版本下拉切到 `?version=8`，rail `v2`、触发器 `v2 · READY · 历史版本`、contextKey 由 `java|7|7|7` 变为 `java|7|8|7`；点「回到活动版本」回到 `?version=7`（v1 · READY · 活动）。
  - **统计四个视图**（`mode=statistics`、`scope=RESOURCE`）：mine / holes / strata / engineering 均加载完成，`data-project-id=7`、`data-version-id=7`、`data-source=RESOURCE`、`data-source-version=8`、`data-boreholes-count=182`、`data-segments-count=3268`、`data-assets-count=8`、`data-roadways-count=1`、`data-workingfaces-count=1`、`data-settlement-count=1`，无错误面板；钻孔视图 KPI 显示「钻孔数 182孔」「层段数 3268段」与「全量实测来自版本 8」。
  - **剖面与书签**：`mode=section` 剖面图 canvas 就绪、走廊 `16 孔 / 305 段`；书签列表仅 1 条「B—B′ 主剖面 12800.00 m · 左侧 · 20×」；点击后列表项激活、无告警/错误，选层随书签图层状态切至 L02（书签 L01 隐藏）；**刷新后**仍为 `/workspace/7?version=7`、v1、单项目、书签可读、剖面就绪。
  - **沉陷场**：`mode=settlement` 面板可用，阶段最大 `|dz| 3.906 m`、阶段 12 个月、对象 8 / 顶点 344,047、数据哈希 `413309872f…f13418`，模拟数据标识与导出/播放控件可见。
  - **虚拟孔**：`mode=virtual` 面板完成取样（`data-result=1`），选中煤3-1 顶/底/厚 `104.83 / 108.08 / 3.24 m`（资源树 182 孔口径），最近 8 邻孔、最近 J707 186.95 m，无错误。（API 的快照口径为 104.80/108.04/3.23 m；UI 默认使用全量实测资源树，两口径各自自洽。）

### 6.4 完整性与服务

- 16 组外键检查全部为 0；`verify-after.json` 的 `orphanBlobs=[]`。
- 交付前端 5185 冷启动、刷新与版本切换正常；18080 readiness=200；MySQL / Redis / MinIO 容器均 healthy。清理未修改前后端功能代码，未停 5185、未重启后端。

### 6.5 MinIO 对象与可选孤儿清理

`minio-objects-after.json`：执行后桶仍为 **39 对象 / 58,967,446 字节**（未删除任何对象）：

- 保留 31 对象 / 58,882,425 字节 = 24 个 `sha256/`（对应保留 24 个 `file_blobs`）+ 7 个 `modeling-tasks/1/`（建模任务 1 输入：`engine/{borehole-snapshot.json,location.csv,params.json,strata.csv}`、`normalized/{location.csv,strata.csv,summary.json}`）。
- 孤儿 8 对象 / 85,021 字节（仅 `sha256/`，对应项目 1–6 测试 blob）：

| 对象 key | 字节 |
|---|---:|
| `sha256/16/16cfa60f90a6bd600026acea00e1743e194b93d7f17e21f564b6b0c69c0e6a13` | 21 |
| `sha256/5c/5c5abdf0768519eb0dd27d125b7243fedaca8c0a357395dd8b691fbc7609c229` | 31 |
| `sha256/6c/6c5e4d7566a0c4f30e6960075018a2404a7461f6b63031c70cf69c8d660a83bc` | 14 |
| `sha256/a6/a67acb2f18ba216480cbdfa97e29a792aba679258702672b0636fb979fc7f2c7` | 4473 |
| `sha256/b9/b9d78dc1bfa9bdf42a7a1af8949523a65d60cc082d0ea8a7523599f0bede009c` | 13 |
| `sha256/d7/d77eba15bbc3ac22a1641afbb8b7d8bde1acf8e766dbb95b93b4ffd06bcfd0bc` | 4473 |
| `sha256/da/dafb5334baa2886e3776fd868d8e5d1fdd87fca174d0a8597a90df78a8bc5585` | 75976 |
| `sha256/f5/f5173b15d92cccf72567dc0bf5c27346e4fbbba7af9d5d19e9aa6fabdad68de8` | 20 |

#### 6.5.1 收尾：孤儿对象已删除（2026-12-16 业主最终走查通过后）

- **删除前复核**：通过 MinIO S3 `ListObjectsV2` 重新列举，当前 39 对象 / 58,967,446 字节，key/size/etag 与 `minio-objects-after.json` 逐项一致（`minio-objects-before-purge.json`）；确认孤儿恰为上表 8 个 `sha256/` 对象 / 85,021 字节，保留集 31 对象 / 58,882,425 字节。
- **删除**：**仅对清单内 8 个 key 执行 S3 DELETE**，未触碰任何保留对象（过程记录见 `minio-purge-result.json` 的 `deleted` 数组，含逐 key 字节数）。
- **删除后复核**：
  - 剩余 **31 对象 / 58,882,425 字节** = 24 个 `sha256/` + 7 个 `modeling-tasks/1/`，key 集合与期望保留清单完全一致；孤儿剩余 0、无多余对象、无缺失保留对象（`minio-objects-final.json`、`minio-purge-result.json`）。
  - 抽验保留对象内容哈希可读且一致（4/4 通过）：
    | 对象 | 状态 / 字节 | 内容 SHA-256 | 校验 |
    |---|---|---|---|
    | `sha256/6c/6c42b476829c19d7d030a6b83c833e4e1b874f1792b4cbf557e7ac8cdba17583`（v7 L01） | 200 / 337,340 | `6c42b476829c19d7d030a6b83c833e4e1b874f1792b4cbf557e7ac8cdba17583` | 与 key 及 v7 资产哈希一致 |
    | `sha256/0f/0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa`（v7 catalog） | 200 / 10,628 | `0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa` | 与 key 及 v7 catalog 哈希一致 |
    | `modeling-tasks/1/engine/borehole-snapshot.json` | 200 / 201,238 | `929eeda8dd5861b806564f408f348c316d95a06f42209cec93e213ab0c2843d2` | 与 v8 boreholeSnapshot 哈希一致 |
    | `modeling-tasks/1/engine/params.json` | 200 / 103 | `a7c50f10dd59c595fdfeaa5077350b00724406189c53f3116c928c626f6f58ae` | 可读且字节数匹配 |
  - `geomine3d-java-minio` 容器状态 `healthy`；MySQL / Redis 仍 `healthy`。
- **收尾 DB/API 复核**（只读）：
  - `p7b_cleanup.py --verify-only` → **28/28**（`verify-after-final.json`）：1 项目 / 2 READY 版本 / 16 资产 / 194 孔 / 1033 段 / 3268 日志段 / 24 blobs / 1 书签 / 孤儿 `file_blobs` 0 / 16 组外键违例 0。
  - `p7b_verify_api.py` → **58/58**（`api-verify-final.json`）：含 1 项目、版本 7 活动 + 版本 8 资源源、v7/v8 资产哈希与文件、`12/268` 冻结与 `182/3268` 资源树、剖面 8/27、走廊 12/268、虚拟孔、附属 2、沉陷场 1、正式书签 id=91 可读、导入/审计/发布/建模任务/视觉配置正常、已删项目/版本/书签 404。
  - 业主走查产生的合法实时变化：`section_results` v7 由 2439 增至 2453（新增 14 条剖面缓存，v8 仍 60，总 2513；无已移除版本缓存，`section_jobs=0`）；admin 视觉配置 revision v7 299→331、v8 70→74。已调整复核脚本对这两类「只增/推进」状态采用基线不变量断言（`section_results` 仅含 v7/v8 且不低于基线、视觉配置 revision ≥ 执行时基线）；未删除或回退业主走查数据。
  - 服务：`18080` readiness=200、`5185` 前端=200。

## 7. 回滚说明

两个备份均在且已验证（`backup-verification.json`）：

1. **第 1 步准备备份**：`E:/orca_work/GeoMine3D/backups/p7b-20261216-005021/`（SQL SHA-256 `9bc801eb…0db142`，manifest `8f1d2e9c…6e1149`）。
2. **执行前全新备份（推荐回滚源）**：`E:/orca_work/GeoMine3D/backups/p7b-exec-20261216-134500/`（SQL 585,078,713 字节，SHA-256 `07cb77e0…b819`，manifest `30084fbf…911c`）。

回滚步骤（仅在需要恢复清理前状态时执行；备份恢复会还原清理前状态，包括旧测试项目/版本/书签 6/8/9/84，且不含新建书签 91）：

1. **停止写入**：按 `docs/v2-p7/RUNBOOK.md` 暂停守护并停止 Java（例如 `powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/uninstall-guard.ps1 -StopBackend`；前端 5185 可保留）。
2. **校验备份**（恢复前复核哈希）：
   ```bash
   sha256sum E:/orca_work/GeoMine3D/backups/p7b-exec-20261216-134500/geomine3d-full.sql
   # 期望 07cb77e089cb8d3bccd6bae801101e2c247834a8804f5fa438263faec2afb819
   sha256sum E:/orca_work/GeoMine3D/backups/p7b-exec-20261216-134500/manifest.json
   # 期望 30084fbfabc01c485da911c2f4b370b069a9290b26bbc752f160320a7300911c
   ```
3. **恢复数据库**（凭据只通过运行时环境变量传入，勿写入脚本/文档）：
   ```bash
   docker exec -e MYSQL_PWD="$MYSQL_PWD" geomine3d-java-mysql mysql -uroot \
     -e "DROP DATABASE IF EXISTS geomine3d; CREATE DATABASE geomine3d CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
   docker exec -i -e MYSQL_PWD="$MYSQL_PWD" geomine3d-java-mysql mysql -uroot \
     --default-character-set=utf8mb4 geomine3d \
     < E:/orca_work/GeoMine3D/backups/p7b-exec-20261216-134500/geomine3d-full.sql
   ```
   （该 SQL 已在临时库 `geomine3d_p7_restorecheck` 实际恢复并通过 20 张表行数比对。）
4. **清理缓存**：清空 Redis 分析缓存（仅缓存数据），例如 `docker exec geomine3d-java-redis redis-cli FLUSHALL`（或重启 `geomine3d-java-redis`）。
5. **MinIO**：清理执行时未删除任何 MinIO 对象；**收尾已删除 8 个孤儿 `sha256/` 对象**，保留的 31 个对象（24 个 `sha256/` 对应正式/资源源 24 个 `file_blobs` + 7 个 `modeling-tasks/1/` 输入）仍完整在桶内。若恢复到清理前备份（8 项目 / 32 blobs），正式项目 7 的全部对象仍可读，但已回收的 8 个测试孤儿 `sha256/` 对象需从执行前 MinIO 卷备份或源文件恢复（可对照 `minio-objects-before-purge.json` / `minio-objects-final.json` 核对）。
6. **重启并复核**：运行 `powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/start-backend.ps1`，需要时再 `install-guard.ps1` 恢复守护；确认 readiness=200、5185 可访问；只读核对 20 张表行数与 `docs/v2-p7/p7b/counts-before.json` 一致（8 项目 / 9 版本 / 4 书签 / 32 blobs 等），并复核 v7 身份哈希。
7. 若回滚后仍需交付方案 B，则重新执行 §3 的清理命令并按 `formal-bookmark-source.json` 重新创建书签（或直接使用清理后状态的新备份——本次未额外做清理后备份，如需可另行 `mysqldump`）。

## 8. MinIO 孤儿清理（已于 2026-12-16 收尾执行）

业主最终走查通过并确认后，已按 §6.5 清单完成 MinIO 孤儿清理：

- **实际执行方式**：先重新列举并与 `minio-objects-after.json` 逐项比对，确认桶内 39 对象 / 58,967,446 字节及 8 个孤儿清单（85,021 字节）完全一致，然后**仅对清单内 8 个 `sha256/` key 执行 S3 DELETE**（不扩大匹配范围，确保「仅删清单内对象，保留其余对象」）；删除后重新列举核对 31 对象 / 58,882,425 字节，并抽验 4 个保留对象内容哈希可读（`minio-purge-result.json`、`minio-objects-final.json`）。
- **删除清单**（8 对象 / 85,021 字节，与 §6.5 表格一致）：`sha256/16/16cfa60f…a13`（21 B）、`sha256/5c/5c5abdf0…229`（31 B）、`sha256/6c/6c5e4d75…3bc`（14 B）、`sha256/a6/a67acb2f…2c7`（4473 B）、`sha256/b9/b9d78dc1…09c`（13 B）、`sha256/d7/d77eba15…8ba`（4473 B）、`sha256/da/dafb5334…585`（75,976 B）、`sha256/f5/f5173b15…8de8`（20 B）。
- **保留**：31 对象 / 58,882,425 字节 = 24 个 `sha256/`（对应保留 24 个 `file_blobs`）+ 7 个 `modeling-tasks/1/` 输入；`modeling-tasks/1/` 未删除任何对象。`geomine3d-java-minio` 容器 healthy。

（以下为执行前的等价脚本方案，留作参考；本次实际使用精确清单删除，未运行该命令，`execute-purge-minio.json` 不存在。）

```bash
cd C:/Users/xinao/orca/workspaces/GeoMine3D/gemine3d-phase2-delivery
MYSQL_PWD=<root password> python backend-java/scripts/p7b_cleanup.py \
  --execute --confirm-delivery \
  --backup-dir E:/orca_work/GeoMine3D/backups/p7b-exec-20261216-134500 \
  --purge-orphan-blobs --purge-minio \
  --json-out docs/v2-p7/p7b/execute-purge-minio.json
```

脚本方案的幂等性预检：曾对当时清理后交付库的临时克隆库执行 `--dry-run`（使用同一 `--backup-dir`），结果 `ok=true`、清理语句影响全部为 0、27/27 检查通过、回滚后计数不变（`idempotent-dryrun-result.json`；临时库已 DROP）。

## 9. 证据文件

均位于 `docs/v2-p7/p7b/`：

- `EXECUTE.md`（本文件）
- `execute-result.json`（正式执行结果，27/27 校验、影响行数、MinIO 孤儿清单）
- `verify-after.json`（清理+建书签后只读复核 28/28）
- `formal-bookmark-source.json`、`formal-bookmark.json`（原书签 84 几何与新建书签 91 回读结果）
- `api-verify-planb-result.json`（API 58/58）
- `ui-verify-result.json`（前端 5185 CDP 19/19）
- `dryrun-planb-result.json`、`dryrun-planb-execute-result.json`（临时库演练）
- `idempotent-dryrun-result.json`（清理后克隆库幂等预检）
- `exec-backup-manifest.json`、`backup-verification.json`、`minio-objects-after.json`
- 收尾证据：`minio-objects-before-purge.json`（删除前 39 对象索引与孤儿清单）、`minio-purge-result.json`（删除清单、删除后核对、4 个保留对象哈希抽验、MinIO healthy）、`minio-objects-final.json`（最终 31 对象索引）、`verify-after-final.json`（收尾 DB 只读复核 28/28）、`api-verify-final.json`（收尾 API 复核 58/58）
- 准备阶段证据（保留）：`PLAN.md`、`inventory-before.json`、`keep-list.json`、`remove-list.json`、`bookmark-review.json`、`counts-before.json`、`counts-diff.json`、`backup-manifest.json`、`minio-objects-before.json`、`minio-verify.json`、`dryrun-result.json`、`api-verify-result.json`
- 备份（仓库外）：`E:/orca_work/GeoMine3D/backups/p7b-20261216-005021/`、`E:/orca_work/GeoMine3D/backups/p7b-exec-20261216-134500/`
- 脚本：`backend-java/scripts/p7b_cleanup.py`（方案 B）、`backend-java/scripts/p7b_verify_api.py`、`backend-java/scripts/p7b_verify_ui.mjs`

## 10. 未处理/后续

- ~~MinIO 8 个孤儿 `sha256/` 对象仍在，演示后按 §8 可选清理~~ → **已完成**：2026-12-16 收尾已删除 8 个清单内孤儿对象（85,021 字节），剩余 31 对象 / 58,882,425 字节；`modeling-tasks/1/` 7 个对象按方案 B 保留。
- `app_users` 保留 4 个账号（`admin`、`viewer-e2e`、`editor-e2e`、`editor2-e2e`），业主未要求删除，且不影响项目/版本/统计/书签列表；如需交付仅留 `admin` 需另行确认。
- 同容器旧 Python 库 `geomine3d_py` 不在本次 Java 交付库清理范围，未改动。
- Redis 运行期分析缓存未清空（旧版本缓存键不可从前端访问，无功能影响）；如需强一致可按 §7 步骤 4 清空。
- 业主走查期间产生合法的 v7 剖面缓存增量与视觉配置 revision 推进（见 §6.5.1），均属正常使用数据，未作清理。

## 11. 收尾执行记录（2026-12-16 业主最终走查通过后）

| 项 | 结果 |
|---|---|
| 授权 | 业主最终走查通过，明确要求清理 MinIO 剩余 8 个孤儿对象并仅删清单内对象 |
| 删除前 | 39 对象 / 58,967,446 字节（与 `minio-objects-after.json` 逐项一致）；孤儿 8 个 `sha256/` / 85,021 字节；保留 31 对象 / 58,882,425 字节 |
| 已删除 | 8 个 `sha256/` 对象 / 85,021 字节（仅清单内 key，S3 DELETE 逐 key 成功） |
| 删除后 | **31 对象 / 58,882,425 字节**（24 个 `sha256/` + 7 个 `modeling-tasks/1/`）；与期望保留清单完全一致，无孤儿、无缺失/多余 key；MinIO 容器 `healthy` |
| 保留对象抽验 | 4/4 可读且内容 SHA-256 校验通过（v7 L01、v7 catalog、v8 borehole-snapshot 输入、params 输入） |
| DB 复核 | `p7b_cleanup.py --verify-only`：28/28 通过；1 项目 / 2 READY 版本 / 1 书签 id=91 / 孤儿 `file_blobs` 0 / 外键违例 0 |
| API 复核 | `p7b_verify_api.py`：58/58 通过（含 182/3268 资源树、12/268 冻结、书签 id=91、已删对象 404） |
| 服务 | 18080 readiness=200、5185 前端=200、MinIO/MySQL/Redis 容器 healthy |
| 最终提交 | 见本轮收尾提交（本地提交，未 push） |
