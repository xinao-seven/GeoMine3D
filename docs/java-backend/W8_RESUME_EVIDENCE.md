# W8-02 简历与面试证据：GeoMine3D Java 服务版

- 日期：2026-12-10（本机 UTC+8）
- 后端基线：`xinao-seven/java-backend-integration` @ `f9c02b8`（W1–W7 收口 + W4-04 缓存 + W7-02 异步/SSE）
- 前端基线：`xinao-seven/gemine3d-integration`（F1/F2/F3/W4-05/W6）
- 方案依据：《05_方案_第五章系统_Java后端与简历》§8（简历条目）、§9（面试题）、§5（复用边界）
- 用途：把仓库内已有证据翻译成可核验的简历条目与面试答题要点；**只写证据支持的实现，不认领未做项**。

> 三条写法纪律（沿用《方案》§8）
> 1. 没跑出来的数字不编；本文所有【实测】都附证据路径与复跑入口。
> 2. 复用模块写“在既有引擎上”，新增模块写“实现”；边界见 §3。
> 3. “进行中/未做”如实写；面试官更认边界清楚的人。

> 数字口径提醒：交付线最新 HEAD 实测 **210 tests / 0 failures / 0 errors / 3 skipped（以最新 `mvn test` 为准）**（含 W4-04 缓存、W7-02 异步、书签与 E2E 全套；`W4-04_CACHE.md` §6、`W7-02_ASYNC_SSE.md` §6 记 210 tests / 0 failures（二期总集成口径）；3 个 skip 为需外部冻结输入的 Golden 用例按 `Assumptions` 跳过）。W7 的 104 为旧基线，简历统一写 **210（以最新 `mvn test` 为准）**；若后续新增用例，以最新 `mvn test` 输出为准。

---

## 1. 项目一句话与技术栈

**项目名**：锦界煤矿三维地质模型可视化平台（GeoMine3D）

**一句话**：把论文第四章产出的 GTP 融合模型做成一个可导入、可版本化、可剖面查询、可钻孔对照的 Java 服务 + Three.js 工作台。

**技术栈一行**：

> Java 21 / Spring Boot 3.3.5 / MyBatis-Plus 3.5.7 / MySQL 8 / Flyway 10 / MinIO / JTS / JUnit 5 / Testcontainers / Docker Compose / Vue 3 / TypeScript / Three.js / ECharts / three-mesh-bvh

**边界一句话**：前端复用 GeoMine3D 既有 Three.js 引擎，新增剖面填充面、BVH、3D/2D 联动与书签；后端 `backend-java` 与 Java 几何算法为新增；Python/FastAPI 冻结为离线 Golden 参照，不作为运行系统。

---

## 2. §8 三条故事线：简历要点 + 【实测】 + 证据

### 2.1 数据工程：交付包契约、版本登记、回滚、审计

**简历条目（可直接用）**：

> 设计并实现 GTP 融合模型交付包的导入与版本管理：解析 `catalog.json` 校验 8 个对象、三原点与显示倍率，支持文件夹/ZIP 两种入口、SHA-256 内容寻址存 MinIO、同包去重、版本发布/回滚与审计；校验失败返回对象/字段级可定位 422，不产生可见版本。12-04 正式包 35 文件 / 104,316,645 bytes 导入耗时 3.50 s，登记 8 个资产、12 孔 / 268 层段。

**【实测】数字**：

| 指标 | 值 | 证据 |
|---|---|---|
| 正式包规模 | 35 文件 / 104,316,645 bytes | `W7-PERFORMANCE.md` §2；`W4-05_BROWSER_EVIDENCE.md` §3.3 |
| 导入耗时 | 3.50 s（热环境另一次 1.81 s） | `W7-PERFORMANCE.md` §4；`captures/w7-live-report.json` |
| 登记结果 | 8 资产 / 12 孔 / 268 段；`displayZScale=20` | `W2-ACCEPTANCE.md` §4.2；`W7-ACCEPTANCE.md` §2.1 |
| 渲染/壳同哈希 | 8/8 `sharedGeometry=true` | `W2-ACCEPTANCE.md` §4.2；`W4-ACCEPTANCE.md` §2 |
| 可定位错误 | 缺 `shells/L01_shell.glb` → 422 `PACKAGE_INVALID`，`details[objectCode=L01]` | `W2-ACCEPTANCE.md` §4.2；`W4-05` §3.2 |
| 发布/回滚 | 两个 READY 版本交替 PUBLISH/ROLLBACK，指针与履历一致 | `W2-ACCEPTANCE.md` §4.3 |
| 审计 | 导入/发布/回滚审计，`traceId` 与响应头一致 | `W2-ACCEPTANCE.md` §3 |
| 并发同包 | 两线程并发 → 唯一版本 + 一方复用 | `PackageImportConcurrencyTest`（`W2-ACCEPTANCE.md` §3） |
| 包限额 | 10 GB / 500 文件；超限 413 | `W2-ACCEPTANCE.md` §3；`PackageLimitApiTest` |

**实现位置**：

- `backend-java/src/main/java/com/geomine3d/domain/packageimport/PackageImportService.java`（校验、内容寻址、事务登记、失败记录）
- `backend-java/src/main/java/com/geomine3d/infra/packageimport/PackageStagerImpl.java`（流式暂存、路径规范化）
- `backend-java/src/main/java/com/geomine3d/infra/objectstore/MinioObjectStore.java`（`sha256/xx/<sha256>` 内容寻址）
- `backend-java/src/main/java/com/geomine3d/domain/project/PublicationService.java`（发布/回滚、修订号）
- `backend-java/src/main/java/com/geomine3d/domain/audit/AuditService.java`

**复跑**：

```bash
cd backend-java && mvn test
python scripts/demo_w2_1204_import.py --base-url http://localhost:8080 \
  --package E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid \
  --snapshot src/test/resources/boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json
```

**边界**：导入默认同步，另有 W7-02 异步入口（`POST package-imports/async` + CAS 认领 + SSE）；孤儿对象回收、在途上传保护仍未实现（`README.md` §10.3）。简历可写“异步导入/SSE 已交付”，但不要写“跨实例任务队列”。

---

### 2.2 几何算法：闭合壳求交、拼环、孔洞、走廊投影、IDW

**简历条目（可直接用）**：

> 用 Java 原生实现勘探线剖面生成：自写最小 GLB 解析器读取逐层闭合壳，竖直平面按 1 mm 法向偏移求交，交点按 1e-4 m 端点键合拼环，按嵌套深度交替定向并扣除孔洞；B—B′ 输出 12800.00 m、8 个对象、27 个环、标高 1041.00–1293.34 m，净面积 2,262,880.18 m²。逐对象面积与冻结 Python Golden 相对差 ≤1.72e-8；与同平面 VTU 切片互校总量相对差 −3.167×10⁻⁶。

> 实现 ±300 m 走廊钻孔投影与虚拟钻孔 IDW：12 口孔按里程/带符号偏距投影，268 条层段可追溯；虚拟孔取最近 8 口孔，按 `w=d⁻²` 对顶深、底深分别加权，B—B′ 中点最近孔 J707 186.95 m，煤3-1 顶/底/厚 104.80 / 108.04 / 3.23 m。

**【实测】数字**：

| 指标 | 值 | 证据 |
|---|---|---|
| B—B′ 长度 | 12800.00 m | `W4-ACCEPTANCE.md` §3.1；`captures/w7-live-e2e-run.txt` |
| 对象 / 环 | 8 / 27；逐对象 1/2/8/7/5/2/1/1 | `W4-ACCEPTANCE.md` §5；`W7-ACCEPTANCE.md` §2.1 |
| 标高范围 | 1041.00–1293.34 m | 同上 |
| 净面积 | 2,262,880.18 m²（Java 全精度 2262880.1877499926） | `W4-ACCEPTANCE.md` §3.1、§5 |
| 逐对象最大相对差 | 1.72e-8（U04F3），阈值 ≤1e-6 | `W4-ACCEPTANCE.md` §5 |
| 全精度顶点一致性 | 5,474/5,474 点与 Golden 逐位一致；L01 单环 261/261 | `W4-05_BROWSER_EVIDENCE.md` §4 |
| 壳/VTU 总面积 | 2,262,880.18 / 2,262,887.35 m² | `W3_ACCEPTANCE_REPORT.md` |
| 壳/VTU 相对差 | −3.167×10⁻⁶ | 同上；`VtuSliceGoldenTest` |
| 走廊 | ±300 m，12 孔 / 268 段，绝对偏距 113.96–293.57 m | `W4-ACCEPTANCE.md` §3.2 |
| 虚拟孔 | 8 邻孔；J707 186.95 m；煤3-1 104.80/108.04/3.23 m | `W4-ACCEPTANCE.md` §3.3 |
| 虚拟孔可追溯 | 每层 `sampleCount`、`contributingNeighborCount`、`sources[{boreholeId,segmentId,sourceRef}]` | `W4-ACCEPTANCE.md` §3.3；`BREAKDOWN.md` §2.3 |

**实现位置**：

- `backend-java/src/main/java/com/geomine3d/geometry/glb/GlbReader.java`（最小 GLB 解析器）
- `backend-java/src/main/java/com/geomine3d/geometry/section/SectionGeometry.java`（1 mm 偏移、1e-4 键合、拼环、嵌套/孔洞、JTS `contains`）
- `backend-java/src/main/java/com/geomine3d/geometry/section/SectionChainLiteralPort.java`（Python 拼链逐行直译，保证 Golden 位级一致）
- `backend-java/src/main/java/com/geomine3d/domain/analysis/AnalysisService.java`（剖面 DTO、走廊投影、虚拟孔 IDW、两位小数口径）
- `backend-java/src/main/java/com/geomine3d/geometry/vtu/VtuReader.java` / `VtuSliceArea.java`（离线 VTU 切片）

**复跑**：

```bash
cd backend-java && mvn test
mvn -q -Dtest=SectionGoldenTest \
  -Dgeomine3d.package=E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid test
mvn -q -Dtest=VtuSliceGoldenTest test
python tools/e2e/main_chain.py --base-url http://localhost:8080 --bench --iterations 30
```

**面试可讲的“硬骨头”**：

- 正式包存在非流形边（方案 J2 记为 5 个对象，`BREAKDOWN.md` §3.1 只记“存在非流形边”，未逐对象列数）；拼环不能简单用 JTS Polygonizer，否则 cut-edge 会被整体丢弃。当前 B—B′ 主路径用 Python 直译的 `SectionChainLiteralPort`，按原始线段插入顺序取分支，保证 U04F2 的 11 条链中恰好 7 条业务环与 Python 一致。
- 1 mm 偏移只影响退化相交采样，不改变里程/标高；响应 `plane.intersectionOffsetM=0.001`。
- 面积按两位小数 `(s,z)` 的鞋带公式计算，`<1 m²` 碎环过滤，与 Python `round(.,2)` ties-to-even 对齐（`Math.rint`）。

**边界**：JTS 在正式 B—B′ 路径主要用于二维包含判定；`snapAndNode`/`polygonize` 是备用实现，当前未被调用。简历不要写“JTS 完成全部拓扑构建”（详见 §6 缺口 8）。

---

### 2.3 可视化：剖面填充面、拾取加速、3D/2D 联动

#### 2.3.1 F1 剖面填充面

**简历条目**：

> 在既有 Three.js 引擎上实现剖面填充面：把后端返回的 `(s,z)` 环按剖面平面重建为 `THREE.Shape`（外环 + 洞），用 earcut 三角化并贴对象材质色，放在与裁剪平面完全相同的平面上；三维切面与二维 ECharts 共用同一份环数据。B—B′ 输出 8 个对象 / 27 环 / 5,084 三角形，U04F3 孔洞面积误差 +0.02 m²。

**【实测】数字**：

| 指标 | 值 | 证据 |
|---|---|---|
| 填充面 | 8 对象 / 27 环 / 5,084 三角形 | `W4-05_BROWSER_EVIDENCE.md` §8.2；`W6_ASSETS_BINDING.md` §2 |
| 孔洞保留 | U04F3 HOLE 环 2,330.215 m²；三角化面积差 +0.02 m² | `W4-05` §4、§8.2 |
| 逐对象面积差 | L01 +6.16、L02 −16.13、U04F1 +110.41、U04F2 +33.15、U04F3 +0.02、C22 +10.67、L06 −6.53、L07 +10.36 m²（均 <0.3%） | `W4-05` §8.2；`W6_ASSETS` §2 |
| 夹具回归 | 33/33 | `W6_ASSETS_BINDING.md` §4 |
| 截图 | `w405-3d-section-fill-java.png`、`w405-3d-and-2d-java.png`、`w6-assets-fill-embedded.png`、`w6-assets-fill-plane.png` | 各自证据文档 §3/§8.3 |

**实现位置**：`GeoMine3D/src/three/managers/SectionFillManager.ts`；二维 `GeoMine3D/src/components/workspace/SectionProfileChart.vue`；宿主 `GeoMine3D/src/components/three/SceneCanvas.vue`。

**复跑**：`node tools/verify-java-assets.mjs`；夹具 `node tools/verify-section-fill.mjs`。

#### 2.3.2 F2 BVH 拾取加速

**简历条目**：

> 接入 `three-mesh-bvh`：对每个可拾取网格 `computeBoundsTree()`，拾取用 `firstHitOnly`；1,104,036 三角形场景下，选择/悬停单次拾取 P50 从 57.82 ms 降到 0.84 ms（68.8×，约 69×），P95 从 60.50 ms 降到 0.99 ms（61.1×）；测距一次完整测量 P50 从 122.92 ms 降到 1.69 ms（72.9×）；4× CPU 降频下拾取从 264.52 ms 降到 4.29 ms（61.7×）。建树 263.6 ms，额外内存约 10 MB 量级（库估算上界 37.26 MiB），卸载后 BVH 全部释放。

**【实测】数字**：

| 指标 | 改造前 | 改造后 | 提升 | 证据 |
|---|---:|---:|---:|---|
| 选择/悬停 P50 | 57.82 ms | 0.84 ms | 68.8× | `F2_BVH拾取加速实测.md` §0、§3.1 |
| 选择/悬停 P95 | 60.50 ms | 0.99 ms | 61.1× | 同上 |
| 测距单次拾取 P50 | 61.42 ms | 0.835 ms | 73.6× | `F2` §3.2 |
| 一次测距（两点）P50 | 122.92 ms | 1.69 ms | 72.9× | 同上 |
| 交互帧率（无 rAF 上限） | 16.22 FPS | 953.62 FPS | 58.8× | `F2` §3.3 |
| 4× CPU 降频拾取 P50 | 264.52 ms | 4.29 ms | 61.7× | `F2` §3.5 |
| 建树 | — | 263.6 ms（16 网格 / 1,104,036 三角形） | — | `F2` §3.4 |
| 额外内存 | — | 库估算 37.26 MiB；显式 GC 后约 +9 MB | — | `F2` §3.4 |
| 语义一致性 | 命中业务对象不一致 0；命中点最大差 0 m；工程坐标反算最大差 0 m | — | — | `F2` §4.1、§4.2 |
| 资源释放 | 3 轮加载/销毁后 BVH 存活 0；geometry 回到基线 | — | — | `F2` §4.4 |

**实现位置**：

- `GeoMine3D/src/three/core/bvh.ts`（新增：原型扩展、`PickRaycaster`、建树/释放/refit）
- `GeoMine3D/src/three/managers/ModelManager.ts`（注册时建树）
- `GeoMine3D/src/three/managers/SelectionManager.ts`、`tools/MeasureTool.ts`、`tools/AnnotationTool.ts`（统一 `firstHitOnly`）
- `GeoMine3D/src/three/core/ResourceTracker.ts`（dispose 前释放 BVH）
- `GeoMine3D/src/three/managers/SettlementManager.ts`（位移后 `refit`）

**复跑**：`node tools/bvh-benchmark/run.mjs --label uncapped`；低端机模拟 `node tools/bvh-benchmark/run.mjs --rounds=1 --cpu-slowdown=4 --label cpu4x`。

#### 2.3.3 F3 3D/2D 联动与书签

**简历条目**：

> 实现 3D/2D 同线联动与剖面书签：拖动剖面线端点实时更新三维裁剪与二维剖面，用 `AbortController` 取消过期请求并按序号丢弃晚到响应；点击三维对象与二维环双向高亮；书签保存端点、保留侧、竖向倍率、相机位姿与图层状态，重开项目自动恢复。浏览器实测拖动 B 位移 2,624.09 m，请求流水 `issued=6 / applied=4 / aborted=2 / dropped=0`；Java 书签保存/恢复/整页重载后相机最大差 1.69e-9；VIEWER 写书签 403、读他人 404、ADMIN 可审计读取。

**【实测】数字**：

| 指标 | 值 | 证据 |
|---|---|---|
| 拖动位移 | B 位移 2,624.09 m；最终响应端点 = 松手端点（1e-6 m 内） | `W6_E2E_EVIDENCE.md` §2.3 |
| 请求流水 | `issued=6, applied=4, aborted=2, dropped=0`；末次 `reason=drag-end`；Java 延迟约 184 ms | 同上 |
| 拖后重算 | 任意线 10,193.84 m；8 对象 / 44 环 | 同上 |
| 书签保存 | `POST` 201，id=6，owner=3（EDITOR），`RIGHT` / 40× | `W6_E2E` §2.4 |
| 恢复 | 端点/保留侧/倍率/图层一致；相机最大差 1.69e-9 | `W6_E2E` §2.5 |
| 整页重载自动恢复 | `autoRestoredId=6`；相机最大差 1.69e-9 | `W6_E2E` §2.6 |
| 跨用户隔离 | VIEWER 列表 0、读他人 404、写 403；EDITOR2 读/改他人 404；ADMIN 列表含 id 6 | `W6_E2E` §3.4 |
| CRUD | 201 / 200 / 200 / 204 / 404 | `W6_E2E` §3.3 |
| 夹具联动 | 拖动 `issued=8/applied=2/aborted=6/dropped=0`；相机最大差 1.54e-9 | `F3_LINKAGE_BOOKMARK.md` §3.2 |

**实现位置**：

- `GeoMine3D/src/three/managers/SectionLineManager.ts`（A/B 手柄、剖面片、保留侧裁剪）
- `GeoMine3D/src/stores/sectionStore.ts`（AbortController、序号丢弃、流水账）
- `GeoMine3D/src/components/three/SceneCanvas.vue`（同步、双向高亮、恢复）
- `GeoMine3D/src/components/workspace/SectionProfileChart.vue`（二维高亮叠层）
- `GeoMine3D/src/api/bookmarks.ts`、`src/stores/bookmarkStore.ts`、`src/components/workspace/SectionBookmarkPanel.vue`
- `GeoMine3D/src/three/core/coordinateTransform.ts`（工程坐标 ↔ 世界坐标、相机）

**复跑**：`node tools/verify-w6-e2e.mjs`；夹具 `node tools/verify-f3-linkage-bookmark.mjs`。

**边界**：`viewState`（地层/钻孔/井巷显隐、边缘线、填充面开关）保存在 localStorage，不在 Java 契约内，跨设备只能恢复 `layerStates`；书签列表默认 `pageSize=50`，无分页控件（`W6_E2E` §6、`F3` §4–§5）。

---

### 2.4 工程化条目

**简历条目（可直接用）**：

> 工程化：JWT + RBAC（ADMIN/EDITOR/VIEWER）、Flyway 版本化建库、traceId（Filter + MDC，响应头单值）、统一错误信封、springdoc OpenAPI 25 条业务路径、Docker Compose 一键启动（干净环境 24 s、镜像层已缓存，readiness 200）、JUnit 5 + Testcontainers（MySQL 8）与真实 12-04 包 E2E 主链；全量 210 tests（含缓存/异步/书签/E2E，以最新 `mvn test` 为准）/ 0 failures / 3 skipped（3 个需外部冻结输入的 Golden 用例按假设跳过）。书签按 `owner_id` 隔离，VIEWER 只读。

**【实测】数字**：

| 项 | 值 | 证据 |
|---|---|---|
| 测试 | 210 tests / 0 failures / 0 errors / 3 skipped（以最新 `mvn test` 为准） | `W4-04_CACHE.md` §6；`W7-02_ASYNC_SSE.md` §6；交付线 `mvn test` |
| E2E 主链 | 登录→建项目→导入→发布→剖面→走廊→虚拟孔→书签全 PASS | `W7-ACCEPTANCE.md` §2.1、§2.2；`w7-live-e2e-run.txt` |
| Docker | 干净环境 24 s（镜像层已缓存）；应用 5.226 s 启动；四容器 healthy；schema v2 | `W7-ACCEPTANCE.md` §1.2 |
| OpenAPI | 25 paths；统一 4xx/5xx、`ApiError`/`ErrorDetail`、`X-Trace-Id` | `backend-java/README.md` §6.8/§9；`OpenApiDocumentationTest` |
| traceId | 响应头单值；日志 MDC 同一 ID；修复重复 `X-Trace-Id` | `W7-ACCEPTANCE.md` §5 |
| 书签隔离 | VIEWER 403 / 他人 404 / ADMIN 审计可见 | `W6_E2E` §3.4；`README.md` §7 |
| 前端断言 | W4-05 38/38；W6 资产 44/44；W6 E2E 68/68；F1 33/33 | 各证据文档 |
| 性能 | 剖面 142.1/205.6 ms；走廊 48.1/50.8；虚拟孔 48.1/51.7（P50/P95，n=30） | `W7-PERFORMANCE.md` §4 |

**实现位置**：

- `backend-java/src/main/java/com/geomine3d/api/common/TraceIdFilter.java`
- `backend-java/src/main/java/com/geomine3d/api/common/GlobalExceptionHandler.java`
- `backend-java/src/main/java/com/geomine3d/api/common/OpenApiConfig.java`
- `backend-java/src/main/java/com/geomine3d/infra/security/SecurityConfig.java`、`JwtService.java`
- `backend-java/src/main/resources/db/migration/V1__core_schema.sql`、`V2__phase1_tables.sql`
- `backend-java/Dockerfile`、`docker-compose.yml`
- 测试：`src/test/java/com/geomine3d/**`（含 `MainChainE2EIT`、`AnalysisGoldenApiIT`、`OpenApiDocumentationTest`、`BookmarkApiTest`）

**复跑**：

```bash
cd backend-java && mvn test
docker compose --profile app up -d --build --wait
curl -fsS http://localhost:8080/actuator/health/readiness
curl -fsS http://localhost:8080/v3/api-docs | python -c "import json,sys;print(len(json.load(sys.stdin)['paths']))"
```

---

## 3. 复用边界（面试“哪些是你写的”照此回答）

| 模块 | 归属 | 简历措辞 | 依据 |
|---|---|---|---|
| 场景、相机、渲染、OrbitControls、GLTF 加载、图层、拾取框架 | 复用 GeoMine3D 既有 Three.js 引擎 | “在既有 Three.js 引擎上” | `F2` §2.1；`F3` §1 |
| 剖面填充面 | 新增 | “实现” | `SectionFillManager.ts` |
| BVH 拾取 | 新增 | “接入/实现” | `bvh.ts` + `ModelManager`/`SelectionManager`/`MeasureTool`/`AnnotationTool`/`ResourceTracker`/`SettlementManager` 接入 |
| 剖面线、3D/2D 联动、书签 | 新增 | “实现” | `SectionLineManager.ts`、`sectionStore.ts`、`bookmarkStore.ts` |
| 沉陷位移 | 复用既有 CPU 顶点变形；**GPU 位移/着色（F5）未做** | “复用既有实现，未改 GPU 路径” | `SettlementManager.ts`（注释明确不在 shader 中做位移） |
| stencil 轴向封口（F4） | **未实现** | “未做，列为 P1” | 前端代码无 `stencil`；`F3` §1 仅填充面 |
| Java 后端与几何算法 | 新增 | “设计并实现” | `backend-java` |
| Python/FastAPI/trimesh | 冻结参照，不认领 | “Python 仅作离线 Golden 参照” | `README.md` 开头；`W3_GEOMETRY_SEMANTICS.md` |
| 旧 14 层包 / 沉陷资产 | 历史资产，不认领 | “使用旧包历史演示” | 论文现稿 5.3.5 |

**一句话边界**：

> 场景与交互框架是既有引擎；我新增的是剖面填充面、BVH、3D/2D 联动与书签，以及整套 Java 服务层和 Java 原生几何算法。Python 版是 Golden 参照，不是我这次交付的运行系统。

### 3.1 §8 条目覆盖与状态

| §8 预演条目 | 状态 | 本文位置 |
|---|---|---|
| 后端 1：交付包导入与版本管理 | 已实现 | §2.1 |
| 后端 2：Java 原生勘探线剖面 | 已实现 | §2.2 |
| 后端 3：走廊投影与虚拟孔 IDW | 已实现 | §2.2 |
| 后端 4：任务状态机 + 指纹缓存 | 已实现（W4-04 缓存 + W7-02 异步导入；剖面异步入口未提供） | §5；Q6、Q7 |
| 前端 1：剖面填充面 | 已实现 | §2.3.1 |
| 前端 2：BVH 拾取 | 已实现 | §2.3.2 |
| 前端 2：stencil 轴向封口 | **未实现**（P1） | §5；Q9 |
| 前端 3：3D/2D 联动与书签 | 已实现 | §2.3.3 |
| 工程化：JWT/RBAC、审计、Flyway、traceId、Docker、测试、OpenAPI | 已实现 | §2.4 |

> 因此 §8 的 8 条预演里，**7 条可写“已实现”**（后端 1–4、前端 1、前端 3、工程化）；**前端 2 只可写 BVH 部分**，stencil 不能写。简历不要为了凑数把未做项写成已做。

---

## 4. §9 十二道面试题：答题要点 + 本项目实现位置

**覆盖核对（12/12）**：Q1–Q8 为几何/后端，Q9–Q12 为前端/3D；每题给出答题要点、实现文件路径与“已实现/未实现”状态。Q6（缓存）与 Q7（异步导入/CAS）已在 W4-04/W7-02 交付；未做项集中在 Q9（stencil）、Q12（坐标服务/读数 UI）与剖面异步任务。

### Q1 为什么剖面计算放后端，不放前端？

**要点**：

- 数据一致性：三维填充面与二维剖面必须用同一份环，后端一次计算、两处消费，避免两套几何逻辑漂移。
- 可追溯：每次响应带 `modelVersionId`、`algorithmVersion`、精确端点、`plane`（含 1 mm 偏移），结果可复现。
- 前端不背几何库：浏览器只做 `Shape` 重建与三角化，不承担求交/拼环/孔洞分类。
- 可缓存是设计动机之一，W4-04 已交付 Redis + `section_results` 双层缓存；Redis 不可用时仍降级直算，因此一致性不依赖缓存。

**实现位置**：`api/analysis/AnalysisController.java`、`domain/analysis/AnalysisService.java`、`geometry/section/SectionGeometry.java`；前端 `SectionFillManager.ts`、`SectionProfileChart.vue`。

**状态**：已实现；W4-04 缓存已交付。

---

### Q2 非流形网格怎么求交？

**要点**：

- 3D 求交自写：三角形顶点到平面的有符号距离，严格异号（`>1e-9` / `<-1e-9`）才生成穿越点；点触/共面/零长单独计数。
- 端点按 `round(coord × 1e4)` 的 1e-4 m 网格键合（`Math.rint`，ties-to-even），保留代表点与来源。
- 拼环按 Python `_chain_segments` 的邻接花序逐条消费；分支点取第一条未访问段，不按角度排序、不去重，保证 U04F2 的 11 条链中 7 条业务环与 Python 一致。
- 嵌套用包含关系找最小严格父环；深度偶数外环、奇数孔洞，深度 2 的洞中岛重新计入；面积 <1 m² 碎环过滤。
- JTS 在正式路径用于二维 `contains` 判定；`snapAndNode`/`polygonize` 是备用实现，当前未调用。

**实现位置**：`geometry/section/SectionGeometry.java`、`geometry/section/SectionChainLiteralPort.java`；测试 `SectionGeometryTest`、`SectionGoldenTest`。

**状态**：已实现；非流形边保留诊断，不强行修复。

---

### Q3 容差 1 mm 怎么来的？会不会改变读数？

**要点**：

- 论文口径：竖直平面沿 A→B 左法向偏移 1 mm，避免剖线恰好落在网格顶点/共面三角形上产生退化相交。
- 只影响求交采样，不改变 `(s,z)` 的定义；里程仍从 A 起算，标高仍加回局部原点 `z0`。
- 响应 `plane.intersectionOffsetM=0.001` 明示该参数；端点仍是请求的精确工程坐标。
- 端点键合另用 1e-4 m 网格，与 1 mm 偏移是两件事，不要混为一谈。

**实现位置**：`SectionGeometry.INTERSECTION_OFFSET_M=0.001`、`Plane.anchorOffset()`；`AnalysisService` 响应 `Plane`。

**状态**：已实现。

---

### Q4 怎么保证 Java 和 Python 结果一致？

**要点**：

- 同一输入、同一算法、Golden 文件逐对象比对：先冻结 Python 输出（`src/test/resources/golden/`），Java 读同一包、同端点重算。
- 环数必须逐对象精确一致（1/2/8/7/5/2/1/1），不一致即失败；面积相对差 ≤1e-6 自动达标，最大实测 1.72e-8。
- 顶点双口径：`vertices` 全精度与 Golden 逐位一致（5,474/5,474），`verticesRounded` 两位小数逐点一致（ties-to-even）。
- VTU 独立第二条路径：Java 读冻结 VTU、局部 `Y=0` 切片，八对象与 QA JSON 逐行一致，总量 −3.167e-6。
- 拼链不保留第二套“看起来等价”的实现：正式路径用 `SectionChainLiteralPort` 逐行直译，避免 Map 顺序/分支选择改变 U04F2 的链拆分。

**实现位置**：`SectionGoldenTest`、`AnalysisGoldenApiIT`、`VtuSliceGoldenTest`；`SectionChainLiteralPort.java`。

**状态**：已实现。

---

### Q5 4 GB 包导入失败怎么回滚？

**要点**：

- 实际限额是 **10 GB / 500 文件**，不是 4 GB；流式暂存、累计文件数与容量，超限 413。
- 流程：流式暂存 → catalog/GLB/路径校验 → 逐文件 SHA-256 → MinIO 内容寻址写对象 → 单 DB 事务登记版本/资产/钻孔/导入记录。
- 失败：业务事务回滚，不产生可见版本/资产；回滚后单独持久化 FAILED 导入记录与审计，`details[]` 定位对象/字段/文件。
- 已知边界：MinIO 先写对象后写 DB，DB 回滚可能留下孤儿对象；在途上传保护/对象回收未做（`README.md` §10.3）。面试要主动说这个边界。

**实现位置**：`PackageImportService.java`、`PackageStagerImpl.java`、`MinioObjectStore.java`、`ImportRun`/`audit_events`。

**状态**：主流程已实现；孤儿回收未实现。

---

### Q6 缓存键怎么设计？版本发布后旧缓存怎么办？

**要点**：

- 键：`model_version_id + 有序(A.x,A.y,B.x,B.y) + corridorHalfWidthM + algorithmVersion`，UTF-8 规范化后 SHA-256；端点顺序、坐标精度、`-0`/尾零统一序列化。
- 版本号进键：切换到新版本自然换键；回滚到同一不可变版本可复用原结果；发布/回滚**不清缓存**。
- W4-04 已交付：Redis 热层 → `section_results` 冷层（仅剖面/走廊）→ 真实计算；同键并发在单 JVM 内单飞；Redis 不可用时静默降级直算；虚拟孔只走 Redis。
- `section_results` 已在 V2 建表并接入运行时；`section_jobs` 仍只用于任务预留。

**实现位置**：`domain/analysis/AnalysisCacheKey.java`、`AnalysisCacheService.java`、`infra/cache/RedisAnalysisCache.java`、`infra/persistence/MybatisAnalysisResultStore.java`；`docs/java-backend/W4-04_CACHE.md`。

**状态**：已交付（W4-04）。

---

### Q7 两个任务同时认领怎么办？

**要点**：

- W7-02 已交付异步导入：`POST /projects/{p}/package-imports/async` 返回 `202`，`import_runs` 走 `PENDING → RUNNING → SUCCESS/FAILED`。
- CAS 认领：`UPDATE import_runs SET status='RUNNING' WHERE id=? AND status='PENDING'`；影响行数为 0 就退出。进度/成功/失败更新都带状态条件，终态不可回退。
- SSE：`GET /projects/{p}/package-imports/{id}/events` 推 `progress`/`done`/`failed`；断线重连先发当前快照；重启时超时任务标 `FAILED`，不做自动补偿重跑。
- 边界：只有导入走异步；**剖面异步任务入口未提供**（`section_jobs` 预留）。跨实例抢占未做（暂存包在本机，节点亲和）。
- 同包并发导入另有唯一键收敛：`(project_id, package_manifest_sha256, borehole_snapshot_sha256)`，失败方回滚后复用。

**实现位置**：`domain/task/ImportJobService.java`、`api/packageimport/ImportJobEventStreamer.java`、`infra/persistence/mapper/ImportRunMapper.java`（`claimPending`）、`infra/task/ImportJobRecovery.java`；`docs/java-backend/W7-02_ASYNC_SSE.md`。

**状态**：异步导入/SSE 已交付；剖面异步任务未做。

---

### Q8 为什么用 JTS 不自己写？

**要点**：

- 3D 求交自写：平面与三角形、端点键合、拼链是本题的核心，必须可控、可复现。
- 2D 拓扑交给成熟库：点在多边形内判定（`contains`）用 JTS，避免手写射线法的边界错误。
- 但 B—B′ Golden 主路径没有直接用 JTS 的 `Polygonizer` 重建环：正式壳有非流形 cut-edge，`Polygonizer` 会整张丢弃；当前用 Python 直译的 `SectionChainLiteralPort`，JTS 只做包含判定。`snapAndNode`/`polygonize` 是保留的备用实现，当前未被调用。
- 面试不要笼统说“JTS 完成全部拓扑”；准确说法是“3D 求交自写，2D 包含判定用 JTS，Golden 拼链按 Python 合同直译”。

**实现位置**：`SectionGeometry.java`（`contains` 使用 JTS；备用方法 `snapAndNode`/`polygonize`）、`SectionChainLiteralPort.java`。

**状态**：已实现；角色需按上述口径表述。

---

### Q9 stencil 封口原理？

**要点**：

- 原理：轴向裁剪时，先画封闭体背面并 `stencil +1`，再画正面 `stencil -1`，最后在切面处画填充；正反面计数抵消后只在“被切开的内部”留下面片。注意深度测试与渲染顺序。
- 本项目状态：**stencil 封口（F4）未实现**。任意剖面线用 F1 填充面直接把 `(s,z)` 环画在裁剪平面上，已经解决“切开看见空壳”；stencil 只作为轴向裁剪的兜底，仍是 P1。
- 面试回答顺序：先讲原理，再讲本项目用 F1 解决了任意线封口，最后明确 stencil 未做、计划用于轴向。

**实现位置（F1）**：`SectionFillManager.ts`；stencil 无代码。

**状态**：F1 已实现；F4 未实现。

---

### Q10 BVH 为什么快？

**要点**：

- 把“逐三角形 raycast”变成“BVH 树裁剪”：射线先与包围盒相交，快速排除整棵子树；复杂度从 O(n) 降到接近 O(log n)。
- `firstHitOnly=true`：每个网格命中最近三角形就停，不再收集全部交点；`intersectObjects` 再做全局排序。
- 本项目场景 1,104,036 三角形（model_combined 739,548 + roadways 332,712 + working_faces 31,776），P50 57.82→0.84 ms（68.8×）。
- 建树一次 263.6 ms，卸载时 `disposeBoundsTree`；沉陷位移后 `refit`，避免包围盒过期漏拾取。
- 语义一致：命中业务对象 0 不一致、命中点 0 m 差、工程坐标反算 0 m 差；`faceIndex` 差异来自建树重排 index，代码不读 `faceIndex`。

**实现位置**：`GeoMine3D/src/three/core/bvh.ts`、`ModelManager.ts`、`SelectionManager.ts`、`MeasureTool.ts`、`AnnotationTool.ts`、`SettlementManager.ts`。

**状态**：已实现。

---

### Q11 剖面填充面的洞怎么处理？

**要点**：

- 后端环带 `depth`、`parentRingId`、`role=EXTERIOR/HOLE`、`netSign=+1/-1`；嵌套深度偶数外环、奇数洞，深度 2 的洞中岛重新计入。
- 前端把外环与洞分别转成 `THREE.Path`，外环 `Shape` + `shape.holes.push(path)`，再用 `ShapeUtils.triangulateShape`（earcut）三角化；材质色取对象 `colorHex`。
- 绕向交替：外环逆时针、洞顺时针；后端已经归一化，前端直接消费。
- 实测：U04F3 唯一 HOLE 环 2,330.215 m²，三角化后对象面积差 +0.02 m²，证明洞没有被填平；总三角形 5,084。
- 二维 ECharts 用同一份环，按非零环绕规则填充；三维与二维看到的是同一组数字。

**实现位置**：`SectionFillManager.ts`；DTO `SectionRing`（`AnalysisModels.java`）；二维 `SectionProfileChart.vue`。

**状态**：已实现。

---

### Q12 20× 显示倍率怎么不污染计算？

**要点**：

- 数据库与接口只存真实工程坐标；`displayZScale` 是版本显示属性，不进入求交、面积、IDW 或缓存键。
- 前端在场景根节点统一乘 20（`group.scale.z=20` / `geoRoot` 变换），几何本身按真实 z 建；拾取回读时用 `coordinateTransform.ts` 反算工程坐标。
- 测距按式(5-2)：`d = sqrt(Δx² + Δz² + (Δy_display/γ)²)`；F2 已验证反算路径最大差 0 m。
- 当前 UI 只显示距离，**工程坐标读数尚未实现**（F2 §4.2、F3 §4.5）；面试要如实说“反算路径已通，读数 UI 未做”。
- 坐标换算服务（W6-02，局部米制 ↔ CGCS2000 3° 37 带正反算）**未实现**，当前只有显示变换与工程坐标反算；不要把它说成已上线的坐标服务。

**实现位置**：后端 `ModelVersion.displayZScale`、`AnalysisService`（计算不使用倍率）；前端 `coordinateTransform.ts`、`MeasureTool.ts`、`SceneCanvas.vue`。

**状态**：坐标隔离已实现；读数 UI 未实现。

---

## 5. 未做 / 进行中清单（简历与面试如实标注）

| 项 | 状态 | 证据 | 简历写法 |
|---|---|---|---|
| 剖面指纹缓存（W4-04） | 已交付 | `W4-04_CACHE.md` §1–§3 | “Redis + section_results 双层缓存” |
| 异步导入与 SSE（W7-02） | 已交付（剖面异步入口未做） | `W7-02_ASYNC_SSE.md` §1–§5 | “异步导入 + CAS + SSE” |
| 坐标换算服务（W6-02） | 未实现 | `README.md` §10.2 | “P1，未做” |
| stencil 轴向封口（F4） | 未实现 | 前端无 `stencil`；`F3` §1 | “未做，P1” |
| GPU 沉陷位移/着色（F5） | 未实现 | `SettlementManager.ts` 为 CPU 顶点位移 | “复用 CPU 顶点路径，GPU 未做” |
| 虚拟钻孔前端 UI | 未实现 | `W6_ASSETS_BINDING.md` §5 | “接口已通，前端图待补” |
| 测距工程坐标读数 UI | 未实现 | `F2` §4.2；`F3` §4.5 | “反算零差，读数 UI 未做” |
| Java 侧井巷/工作面导入 | 未实现 | `W6_ASSETS_BINDING.md` §2 仅 8 地质对象 | “首版只导入 8 个地质对象” |
| Python UUID ↔ Java ID 映射 | 未实现 | `README.md` §10.1；`W4-05` §3.3 | “两套 ID 独立，跨文档用哈希” |
| 孤儿对象回收 / 在途上传保护 | 未实现 | `README.md` §10.3 | “已知限制” |
| 单文件上限 | 未实现 | `README.md` §10.3；`W2` §5 | “仅包级 10 GB / 500 文件” |
| 账户安全加固（首登改密、最后 ADMIN 保护、删除账户） | 未实现 | `README.md` §10.3 | “未做” |
| 书签列表分页 UI | 未实现 | `W6_E2E` §6；`F3` §4 | “默认 50 条，无分页控件” |
| `viewState` 跨设备恢复 | 未实现 | `F3` §4；`W6_E2E` §6 | “本地旁路，跨设备只恢复契约字段” |

---

## 6. 简历成稿（把【实测】填满后的版本）

### 6.1 后端

- 设计并实现 GTP 融合模型交付包导入与版本管理：解析 `catalog.json` 校验 8 个对象、三原点与显示倍率，支持文件夹/ZIP、SHA-256 内容寻址存 MinIO、同包去重、发布/回滚与审计；12-04 正式包 **35 文件 / 104,316,645 bytes** 导入 **3.50 s**，登记 **8 资产 / 12 孔 / 268 段**；缺壳返回对象/字段级 **422**，不产生可见版本。
- 用 Java 原生实现勘探线剖面：自写最小 GLB 解析器、竖直平面 **1 mm** 偏移求交、**1e-4 m** 端点键合拼环、嵌套定向与孔洞扣除；B—B′ 输出 **12800.00 m / 8 对象 / 27 环 / 1041.00–1293.34 m**，净面积 **2,262,880.18 m²**；逐对象与 Python Golden 相对差 **≤1.72e-8**，与 VTU 切片互校 **−3.167×10⁻⁶**。
- 实现 **±300 m** 走廊钻孔投影与虚拟钻孔 IDW：**12 孔 / 268 段**，绝对偏距 **113.96–293.57 m**；中点取最近 **8** 孔，J707 **186.95 m**，煤3-1 顶/底/厚 **104.80 / 108.04 / 3.23 m**，结果可追溯到具体钻孔层段。
- 工程化：JWT + RBAC、Flyway、traceId、OpenAPI **25 paths**、Docker Compose 一键启动（**24 s**，镜像层已缓存；readiness 200）、JUnit 5 + Testcontainers 与真实包 E2E；全量 **210 tests（含缓存/异步/书签/E2E，以最新 `mvn test` 为准）/ 0 failures / 3 skipped**（3 个需外部冻结输入的 Golden 用例按假设跳过）；三接口 P50/P95 为 **142.1/205.6、48.1/50.8、48.1/51.7 ms**（单机顺序，非并发上限）。

### 6.2 前端

- 在既有 Three.js 引擎上实现剖面填充面：后端 `(s,z)` 环重建 `Shape` + earcut 三角化，保留孔洞与离散体；B—B′ **8 对象 / 27 环 / 5,084 三角形**，U04F3 孔洞面积误差 **+0.02 m²**，三维切面与二维 ECharts 共用同一份环。
- 接入 `three-mesh-bvh` 加速拾取：**1,104,036** 三角形场景，选择/悬停 P50 **57.82→0.84 ms（68.8×，约 69×）**、P95 **60.50→0.99 ms（61.1×）**；测距一次完整测量 **122.92→1.69 ms（72.9×）**；4× CPU 降频拾取 **264.52→4.29 ms（61.7×）**；建树 **263.6 ms**，额外内存约 **10 MB 量级**（库估算上界 37.26 MiB），卸载后 BVH 全部释放。
- 实现 3D/2D 联动与剖面书签：拖动端点真实重算（B 位移 **2,624.09 m**，`issued=6/applied=4/aborted=2/dropped=0`）；点击双向高亮；Java 书签保存/恢复/整页重载后相机最大差 **1.69e-9**；VIEWER 写 **403**、读他人 **404**、ADMIN 可审计读取。

### 6.3 工程化

- Docker Compose 一键交付（**24 s** 起全栈，镜像层已缓存；四容器 healthy、Flyway schema v2、readiness 200）；traceId 贯穿日志/错误/响应头（修复重复 `X-Trace-Id`）；OpenAPI **25** 条业务路径 + 统一 `ApiError/ErrorDetail` 错误信封；书签按 `owner_id` 隔离；W4-05 **38/38**、W6 资产 **44/44**、W6 E2E **68/68**、F1 **33/33** 浏览器断言全部通过。

---

## 7. 证据索引与复跑入口

| 主题 | 主证据 | 复跑 |
|---|---|---|
| 导入/版本/审计 | `docs/java-backend/W2-ACCEPTANCE.md` | `python backend-java/scripts/demo_w2_1204_import.py ...` |
| 剖面几何/Golden | `docs/java-backend/W3_ACCEPTANCE_REPORT.md`、`W4-ACCEPTANCE.md` | `cd backend-java && mvn test`；`-Dtest=SectionGoldenTest` |
| VTU 独立核验 | `W3_ACCEPTANCE_REPORT.md`、`W4-05` §7 | `mvn -Dtest=VtuSliceGoldenTest test` |
| 走廊/虚拟孔 | `W4-ACCEPTANCE.md` §3.2–§3.3、`W4-05` §5–§6 | `python backend-java/tools/e2e/main_chain.py --bench` |
| 工程化/性能 | `W7-ACCEPTANCE.md`、`W7-PERFORMANCE.md`、`captures/w7-*` | `mvn test`；`docker compose ...`；`main_chain.py --bench` |
| 浏览器同线 | `W4-05_BROWSER_EVIDENCE.md`、`captures/w405-*` | `node tools/verify-w405-java-section.mjs` |
| 资产绑定 | `W6_ASSETS_BINDING.md`、`captures/w6-assets-*` | `node tools/verify-java-assets.mjs` |
| 联动/书签 | `W6_E2E_EVIDENCE.md`、`captures/w6-*`、`docs/f3-captures/*` | `node tools/verify-w6-e2e.mjs`；`verify-f3-linkage-bookmark.mjs` |
| BVH | `docs/F2_BVH拾取加速实测.md`、`docs/bvh-benchmark/raw/*.json` | `node tools/bvh-benchmark/run.mjs --label uncapped` |
| 填充面夹具 | `docs/section-fill-captures/*` | `node tools/verify-section-fill.mjs` |

> 前端证据文档与截图位于前端分支；本工作区是 Java worktree，合并后路径才完整。为简洁，`captures/...` 均指 `docs/java-backend/captures/...`，`W*_*.md` 均指 `docs/java-backend/` 下的同名文件。跨文档引用请用哈希/版本原点，不要用数据库自增 ID（`README.md` §10.1）。

---

## 8. 证据缺口（简历使用前必读）

1. **测试口径 210（以最新 `mvn test` 为准）**：交付线实测 210 tests / 0 failures / 3 skipped（以最新 `mvn test` 为准）；W7 的 104 为旧基线。若面试被问“为什么 skip”，答“3 个需外部冻结输入的 Golden 用例按 `Assumptions` 跳过，不是失败”。
2. **F2 的 69×**：精确值是 68.8×（P50），写“约 69×”或“68.8×”都可以；不要写“70×”。
3. **BVH 内存**：库估算 37.26 MiB，浏览器显式 GC 后约 +9 MB；写“约 10 MB 量级（库估算上界 37.26 MiB）”最稳，不要只引一个数。
4. **性能不是并发上限**：单机顺序、单客户端、Docker 共享宿主 CPU；不要写“支撑 XX 并发”。
5. **缓存/异步/坐标服务**：W4-04 缓存与 W7-02 异步导入/SSE 已交付；W6-02 坐标服务仍未实现，面试主动说边界。
6. **JTS 角色**：不要写“JTS 完成全部拓扑”；准确说法见 Q8。
7. **沉陷**：旧 14 层包历史演示，正式包未绑定；GPU 未做。
8. **虚拟孔前端**：接口通，UI 未做；图 5-7 待补。
9. **测距读数**：反算零差，UI 读数未做；图 5-5 待补。
10. **Java 未导入井巷/工作面**：表 5-3 第 2 行保留旧包证据，简历不要写“Java 版集成井巷/工作面”。
