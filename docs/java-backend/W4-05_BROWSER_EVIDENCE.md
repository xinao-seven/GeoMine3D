# W4-05 浏览器接入与论文闸门取证（G0–G6）

本文件记录「前端剖面数据源从冻结夹具切换到 Java W4 正式分析接口」的浏览器实机联调
与 §5.2 闸门 G0–G6 的逐项证据。取证对象是 12-04 正式融合包在 Java 后端新导入并
发布的版本；所有坐标均为项目 CRS 真实米制坐标，20× 竖向倍率只作用于显示节点。

- 取证日期：2026-12-10（本机时区 UTC+8）
- 前端分支：`xinao-seven/gemine3d-w4-05-java-integration`（基于 F1 剖面填充分支）
- Java 分支：`xinao-seven/java-backend-w4-interfaces`，HEAD `416c18a`（未修改其代码）
- 浏览器：Chrome headless（CDP 真实驱动，不是静态截图伪造）
- 证据脚本：`tools/verify-w405-java-section.mjs`（38 项断言，本次全部通过）

## 0. 结论摘要

| 闸门 | 结论 | 关键证据 |
|---|---|---|
| G0 工程前置 | **通过** | Compose 三容器 healthy；liveness/readiness 均 UP（schema v2）；JWT 登录 200 |
| G1 导入与版本 | **通过** | project **7** / version **7**；import run 7 `SUCCESS`；三哈希与 W4 验收一致；8 资产 / 12 孔 268 段；发布记录 id 7 |
| G2 剖面 | **通过（全精度）** | 12800.00 m / 8 对象 / 27 环 / 1041.00–1293.34 m / `skipped=[]`；逐对象面积相对差 ≤ 1.72e-8；浏览器 `vertices` 与 Golden 全精度逐位一致、`verticesRounded` 两位小数逐点一致（后端修复后复验，见 §4） |
| G3 走廊 | **通过** | 冻结默认 `SNAPSHOT`：±300 m 内 12 孔 / 268 段；绝对偏距 113.96–293.57 m。P5B 工作台全量口径：16 孔 / 305 段（`useResourceBoreholes=true`，见 `docs/v2-borehole-fix/README.md`） |
| G4 虚拟孔 | **通过** | 中点最近 8 孔；J707 186.95 m；煤3-1 顶/底/厚 104.80 / 108.04 / 3.23 m |
| G5 独立几何证据 | **通过（引用 W3 报告）** | Java 独立 VTU 切片八对象与 QA JSON 逐行一致；合计 VTU 2 262 887.347 / 壳 2 262 880.188 m²，相对差 −3.167×10⁻⁶；见 `docs/java-backend/W3_ACCEPTANCE_REPORT.md` 与 `VtuSliceGoldenTest`（`xinao-seven/java-backend-w3-geometry`，087b02f） |
| G6 浏览器同线 | **通过** | 浏览器实际发出 POST，端点为 B—B′ 精确值；响应与 curl 在 JSON 归一后完全相等；三维与二维共用同一份 27 环；4 张截图 |

**总体判断**：浏览器接入与 G0–G6 的取证已完成，满足“同一版本、同一端点、同一响应”
的同线要求。G5 的 Java 独立重算已在 `xinao-seven/java-backend-w3-geometry` 交付
（本文件引用其验收报告）；Q01 已由业主确认 W4 闸门不要求书签恢复与填充面前置，
两项均不阻塞。§9.1 的顶点精度已由后端修复并在浏览器复验通过（`vertices` 全精度
逐位到达、`verticesRounded` 两位小数一致），不再构成阻塞；G0–G6 均有通过证据，
论文是否切换由业主最终签收。

---

## 1. 前端数据源切换（实现说明）

### 1.1 唯一开关

切换点仍是 `GeoMine3D/src/api/section.ts`，由 Vite 环境变量 `VITE_SECTION_SOURCE`
选择 `fixture`（默认）或 `java`。两种模式返回同一个 `SectionResult` DTO，
`SectionFillManager`（三维填充面）与 `SectionProfileChart.vue`（二维剖面）不感知数据源。

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `VITE_SECTION_SOURCE` | `fixture` | `java` 时调用正式分析接口 |
| `VITE_JAVA_API_BASE` | `/java-api/v1` | 浏览器侧接口前缀 |
| `VITE_JAVA_PROJECT_ID` | 空 | 必填；12-04 正式项目 ID |
| `VITE_JAVA_VERSION_ID` | 空 | 留空时取项目 `activeVersionId` |
| `VITE_JAVA_USERNAME` / `VITE_JAVA_PASSWORD` | `admin` / 空 | 登录换取 JWT |
| `VITE_JAVA_TOKEN` | 空 | 已有 JWT 时优先使用，不再登录 |

本机实际配置（`.env.java` + 不提交的 `.env.java.local`）：

```ini
VITE_SECTION_SOURCE=java
VITE_JAVA_API_BASE=/java-api/v1
VITE_JAVA_PROJECT_ID=7
VITE_JAVA_VERSION_ID=7
VITE_JAVA_USERNAME=admin
VITE_JAVA_PASSWORD=******        # 仅本机 .env.java.local
```

### 1.2 请求与鉴权

- 真实路由是 `POST /api/v1/projects/{p}/analysis/section`，版本放在请求体
  `modelVersionId` 中。任务描述里的 `/projects/{p}/versions/{v}/analysis/section`
  与 Java 实际契约不一致，本次按实际契约接入（见 Q-W405-2）。
- 请求体固定为 B—B′ 精确端点与 ±300 m：
  `{"modelVersionId":"7","a":{"x":37421672.485,"y":4300144.085},"b":{"x":37434472.485,"y":4300144.085},"corridorHalfWidthM":300}`。
- 鉴权：`POST /api/v1/auth/login` 取 `accessToken`，后续请求带
  `Authorization: Bearer <JWT>`；401 时用户名/密码模式自动重登一次。
- 开发环境用独立代理前缀 `/java-api` → `http://127.0.0.1:18080/api`，
  避免与既有 Python 业务接口 `/api` 抢同一目标（`vite.config.ts`）。
- Java 响应没有夹具的 `provenance`；`section.ts` 用版本 `originM` / `displayZScale`
  补一份原点回退信息，供 `/workspace/local`（无项目上下文）定位。
  真实项目页仍优先使用项目 `coordinateOrigin`。

### 1.3 代码落点

| 文件 | 改动 |
|---|---|
| `GeoMine3D/src/api/section.ts` | 数据源开关、JWT 登录、版本解析、正式请求、原点回退、错误信息 |
| `GeoMine3D/vite.config.ts` | 新增 `/java-api` 代理（`VITE_JAVA_BACKEND_URL`，默认 18080） |
| `GeoMine3D/src/types/section.ts` | `verticesRounded` 改为可选；补 `corridor` 与走廊 DTO 类型 |
| `GeoMine3D/src/stores/sectionStore.ts` | 暴露 `sourceInfo`（数据源/项目/版本/端点） |
| `GeoMine3D/src/three/core/remoteControl.ts` | `__geomine.section.info()` 增加数据源、版本、端点、算法版本 |
| `GeoMine3D/src/components/three/SceneCanvas.vue` | 工具箱“数据源”读数；local 演示原点来源标为 `java` |
| `GeoMine3D/src/three/managers/SectionFillManager.ts` | 原点来源类型增加 `java`；注释对齐 Java 顶点口径 |
| `GeoMine3D/.env.java` / `.env.java.example` | `npm run dev:java` 的非密配置模板 |
| `GeoMine3D/package.json` | 新增 `dev:java` 脚本 |
| `tools/verify-w405-java-section.mjs` | 浏览器断言 + 网络取证 + 截图脚本 |

`npm run build`（`vue-tsc -b && vite build`）通过。

---

## 2. G0 工程前置

| 项 | 实测 | 证据 |
|---|---|---|
| Compose 依赖 | MySQL 8.0、Redis 7-alpine（7.4.12）、MinIO（elestio RELEASE.2025-09-07）均 `healthy` | `docker compose ps` |
| 应用 | `java -jar target/geomine3d-backend-0.1.0-W1.jar`，端口 **18080** | 进程/端口 |
| 存活探针 | `GET /actuator/health/liveness` → `200 {"status":"UP"}` | curl 实测 |
| 就绪探针 | `GET /actuator/health/readiness` → `200`，db/redis/objectStore/schema 全 UP，Flyway `schema v2` | curl 实测 |
| 登录主链 | `POST /api/v1/auth/login`（admin）→ `200`，JWT 24h | 实测 |

说明：运行中的 jar 其 `GET /v3/api-docs` 的 `info.version` 仍显示 `W1`，而源码
`OpenApiConfig` 已是 `W4`——该 jar 在版本字符串提交前打包；W4 三个分析路由与行为
均已在位并通过 Golden。属发布构建标签问题，不影响本次数值证据（见 Q-W405-5）。

---

## 3. G1 导入与版本

### 3.1 正式输入

| 项 | 值 |
|---|---|
| 包目录 | `E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid` |
| 包内容 | 35 文件（8 渲染 GLB、8 闭合壳、8 VTU、9 个 `z20/`、`model_combined.glb`、`catalog.json`） |
| catalog SHA-256 | `0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa` |
| 包清单 SHA-256 | `ebb32e1c6e93472fd48b576e2d1a967ce5ca67f2fbda43108683f7e1d8b39a53` |
| 钻孔快照 SHA-256 | `6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69` |
| 钻孔快照来源 | `hybrid_five_unit_gpr_engineering_20261204.boreholes.json`（QA SQLite 只读导出） |

### 3.2 浏览器实际访问的项目与版本

| 项 | 值 |
|---|---|
| 项目 | **id=7**，`1204-实机-…`，`crsKey=Gauss-Kruger`，`revision=2`，`activeVersionId=7` |
| 版本 | **id=7**，`versionNo=1`，`label=hybrid_five_unit_gpr_engineering_20261204`，`state=READY` |
| 版本原点 | `(37428072.48500001, 4300144.084999999, 1149.6585127075148)`，`displayZScale=20` |
| 导入记录 | import run **7**：`SUCCESS`、`reused=false`、`traceId=fe14d3256da34ffab41ce3c474ab838a` |
| 发布记录 | publication **7**：`PUBLISH null → 7`，`projectRevision=2`，`traceId=cb4ce8a55ce945f7adbfa473283218a1` |
| 资产 | 8 个，层序 1..8，全部 `sharedGeometry=true` |
| 钻孔 | 12 孔 / 268 段 |
| 警告 | 9 条：8 条 `shared_geometry=true` + 1 条 VTU/z20/合并场景未消费（只入包清单） |

资产清单（与 catalog 一致）：

| 层序 | 编码 | 名称 | 颜色 | 壳 SHA-256 前缀 |
|---:|---|---|---|---|
| 1 | L01 | 风积砂层 | `#ead4aa` | `6c42b476829c19d7…` |
| 2 | L02 | 土层 | `#ad7954` | `02c7be684645062f…` |
| 3 | U04F1 | 砂岩 | `#e5b65a` | `e033ba4688fce65f…` |
| 4 | U04F2 | 粉砂岩 | `#59a8a0` | `f48bbabbce3c0412…` |
| 5 | U04F3 | 泥岩 | `#4a6f9c` | `cd397ba1277f1ff7…` |
| 6 | C22 | 局部煤2-2 | `#68516e` | `7980cab2274e0df9…` |
| 7 | L06 | 煤3-1 | `#30343b` | `ddff4c53b1dcba1c…` |
| 8 | L07 | 下伏岩层（理论层） | `#8492a1` | `5bd24bb5b77c226b…` |

校验失败路径也复测：缺 `shells/L01_shell.glb` 的错误包返回 **422
`PACKAGE_INVALID`**（`MISSING_FILE`，`traceId=15b1a229d66d45438ff21dfc28b95334`），
生成 FAILED 导入记录 8，不产生版本。审计共 3 条（导入成功、发布、导入失败）。

### 3.3 Java 项目/版本 ↔ 12-04 包与冻结快照的身份映射

本次浏览器访问的 project 7 / version 7 不是另造数据，而是 12-04 正式融合包
（`label=hybrid_five_unit_gpr_engineering_20261204`，`versionNo=1`）在 Java 侧的
一个新身份。逐项哈希对照如下（Java 版本记录 vs W2-ACCEPTANCE §4.1 导入记录 /
W3 Golden `input-manifest.json`）：

| 维度 | Java version 7 记录 | 冻结输入 / 参照 | 结论 |
|---|---|---|---|
| 包目录 | 导入自 `E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid` | W2-ACCEPTANCE §4.1 与 `input-manifest.json → package.root` 为同一目录 | 同一包 |
| catalog SHA-256 | `0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa` | `input-manifest.package.catalogSha256`、W2-ACCEPTANCE §4.1 | 一致 |
| 包清单 | `ebb32e1c6e93472fd48b576e2d1a967ce5ca67f2fbda43108683f7e1d8b39a53`（35 文件） | `input-manifest.package`：35 文件 / 104 316 645 字节 | 一致 |
| 原点 / 显示倍率 | `originM=(37428072.48500001, 4300144.084999999, 1149.6585127075148)`，`displayZScale=20` | `input-manifest.package.originRestore` 同值 | 一致 |
| 钻孔快照 | `6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69`，12 孔 / 268 段，`sourceRef=sqlite:geomine3d_capture.sqlite` | `input-manifest.boreholeSnapshot`：QA SQLite `5f8649f9a594f31ab28c12f8f7f0bcfd0f0f3c73e1551200cc19e8c1af27aabf`，12 孔 / 268 段 | 同一快照的只读导出 |
| 分析 Golden | 响应逐项对齐 | `section-bb-prime.json`（`c68a460a…2d07`）、`boreholes-corridor.json`（`0aa843f7…3380`）、`virtual-borehole-midpoint.json`（`2f0b564e…fadb`） | 同一基准 |

说明：

- `version.boreholeSnapshotSha256=6dbdabd6…` 是**导入的 JSON 快照文件**哈希；该文件由
  QA SQLite（`5f8649…`）只读导出，`sourceRef` 保留 `sqlite:geomine3d_capture.sqlite`，
  孔数/层段数 12/268 与 `input-manifest` 完全相同。
- W2-ACCEPTANCE §4.1 另记过一个快照哈希 `dafb5334…`，与本次版本记录的 `6dbdabd6…`
  不同；两者都对应同一 QA SQLite 的 12 孔 / 268 段口径。本文以**版本记录与本次实际
  导入文件**为准，跨文档引用请使用哈希而非数据库自增 ID。
- 因此可以把 project 7 / version 7 理解为“12-04 包 + 冻结钻孔快照”在 Java 侧的
  不可变版本；重新导入同一包会得到新的 Java ID，但上述哈希、原点与快照计数不变。

---

## 4. G2 剖面

请求（浏览器与 curl 完全相同）：

```http
POST /api/v1/projects/7/analysis/section
Authorization: Bearer <JWT>
Content-Type: application/json

{"modelVersionId":"7",
 "a":{"x":37421672.485,"y":4300144.085},
 "b":{"x":37434472.485,"y":4300144.085},
 "corridorHalfWidthM":300}
```

响应 HTTP 200，**393,658 字节**（全精度修复后；修复前为 179,696 字节。
`traceId=fbe9ddaf444140df9718897af3c8f839` 为浏览器复验那一次）：

```json
{"data":{
  "modelVersionId":"7","crsKey":"Gauss-Kruger",
  "algorithmVersion":"frozen-python-section-v1",
  "a":{"x":37421672.485,"y":4300144.085},
  "b":{"x":37434472.485,"y":4300144.085},
  "lengthM":12800.0,"corridorHalfWidthM":300.0,
  "objectCount":8,"ringCount":27,
  "zRangeM":[1041.0,1293.34],
  "netAreaM2":2262880.1877499926,
  "skipped":[]}}
```

逐对象（Java 实测与 Golden 对照，相对差 = |Java−Golden| / Golden）：

| 对象 | 环数 | Java 净面积 m² | Golden 壳面积 m² | 相对差 | 标高范围 m |
|---|---:|---:|---:|---:|---|
| L01 | 1 | 326772.9999999995 | 326773.00 | 1.60e-15 | 1114.69–1293.34 |
| L02 | 2 | 219798.99999999756 | 219799.00 | 1.11e-14 | 1114.69–1282.14 |
| U04F1 | 8 | 391213.8048500044 | 391213.80 | 1.24e-08 | 1074.78–1214.79 |
| U04F2 | 7 | 170961.47975000297 | 170961.48 | 1.46e-09 | 1091.63–1199.64 |
| U04F3 | 5 | 182877.90314998903 | 182877.90 | 1.72e-08 | 1083.88–1193.68 |
| C22 | 2 | 8108.999999999782 | 8109.00 | 2.69e-14 | 1112.93–1160.38 |
| L06 | 1 | 42697.999999999534 | 42698.00 | 1.09e-14 | 1073.18–1172.77 |
| L07 | 1 | 920448.0 | 920448.00 | 0 | 1041.00–1170.84 |

- 对象数 8、环数 27、`zRangeM [1041.0, 1293.34]`、`skipped=[]` 全部与 Golden 一致。
- 逐对象相对差最大 **1.72e-8**，优于 1e-6 目标（也远优于 1e-4 上限）。
- 孔洞结构保留：U04F3 唯一 HOLE 环 `U04F3-r0`（parent `U04F3-r2`，depth=1，netSign=−1，
  面积 2330.215 m²），浏览器全精度三角化后该对象面积为 182 877.92 m²，与 Java 净面积差
  +0.02 m²，证明洞没有被填平。
- 剖面响应内联 `corridor`：冻结默认 `SNAPSHOT` 为 12 孔 / 268 段，与独立走廊接口一致；P5B 工作台全量口径为 16 孔 / 305 段。

**顶点精度复验（2026-12-10，全精度修复后）**

Java 后端在 `fee2c1e`（返回全精度 + `verticesRounded`）与 `f485218`（逐环逐点测试）
之后，`SectionRing` 同时携带两套同序顶点；根因、修复点与 `mvn test` 84 绿见
`W4-ACCEPTANCE.md §8`。本次浏览器复验：

| 断言 | 实测 |
|---|---|
| 响应含 `vertices` 与 `verticesRounded` 两套同序顶点 | 27 环全部具备 |
| 浏览器 `vertices` vs Golden 全精度 `vertices` | 绝对差 **0（逐位一致）** |
| 浏览器 `verticesRounded` vs Golden `verticesRounded` | **0（逐点一致）** |
| `vertices` 与 `verticesRounded` 确为两套值 | 27 环 **5474/5474** 点不同；L01 单环 **261/261** |
| 全精度与两位小数的最大差 | **0.0049967989561992 m**（≈5 mm，符合 0.01 m 舍入上界） |

新旧对比：

| 项 | 修复前（上一次取证） | 修复后（本次复验） |
|---|---|---|
| `vertices` 精度 | 0.01 m 舍入值 | 全精度（与 Golden 逐位一致） |
| `verticesRounded` | 未返回 | 两位小数，与 ties-to-even 一致 |
| 浏览器三维三角形数 | 2 625 | **5 084**（与夹具全精度口径一致） |
| U04F3 洞的面积误差 | +4.99 m² | **+0.02 m²** |
| HTTP 响应体积 | 179,696 字节 | 393,658 字节 |

- `ringId` 仍为 Java `<code>-r<index>` 格式（与 Golden `<code>:<index>` 不同），
  同一版本内稳定，跨文档引用需转换（见 §9.8）。

---

## 5. G3 走廊钻孔

`POST /api/v1/projects/7/analysis/section-boreholes`，同一端点与 ±300 m，
响应 80,095 字节，`holeCount=12`、`segmentCount=268`。

| 孔 | sM（m） | offsetM（带符号，m） | 层段数 |
|---|---:|---:|---:|
| J1307 | 333.675 | +293.565 | 21 |
| JB57 | 1566.165 | −145.565 | 12 |
| J1107 | 2321.015 | −139.215 | 17 |
| J907 | 4347.385 | −173.225 | 31 |
| J807 | 5319.595 | −113.965 | 29 |
| J707 | 6268.055 | −132.445 | 13 |
| J607 | 7324.455 | −155.675 | 11 |
| J507 | 8327.035 | −130.705 | 17 |
| J407 | 9243.285 | −193.345 | 21 |
| J307 | 10329.375 | −143.985 | 18 |
| J207 | 11326.765 | −148.195 | 42 |
| J107 | 12326.345 | −149.595 | 36 |

绝对偏距范围 **113.965–293.565 m**（论文两位小数口径 113.96–293.57 m），
J807 最小、J1307 最大，与 G3 硬指标一致。每孔 `sourceRef`、顶底深度、标高与
层段 `sequenceNo` 均在响应中逐段可追溯。

---

## 6. G4 虚拟孔

`POST /api/v1/projects/7/analysis/virtual-borehole`，点取 B—B′ 中点
`(37428072.485, 4300144.085)`，响应 22,742 字节：

| 指标 | 实测 | 闸门要求 |
|---|---|---|
| `usedNeighbors` | 8 | 8 |
| 最近孔 | **J707，186.95 m** | J707 186.95 m |
| 煤3-1 顶深 | **104.80 m** | 104.80 m |
| 煤3-1 底深 | **108.04 m** | 108.04 m |
| 煤3-1 厚度 | **3.23 m** | 3.23 m |
| 煤3-1 `sampleCount` / `contributingNeighborCount` | 8 / 8 | 样本与来源可追溯 |

邻孔顺序为 J707 → J607 → J807 → J507 → J907 → J407 → J307 → J1107，
与 `virtual-borehole-midpoint.json` 一致；每层带 `sources[{boreholeId,segmentId,sourceRef}]`。

---

## 7. G5 独立几何证据

G5 的 **Java 独立重算已完成**，交付在分支 `xinao-seven/java-backend-w3-geometry`
（commit `087b02f`）。本节引用其验收报告 `docs/java-backend/W3_ACCEPTANCE_REPORT.md`
与测试 `backend-java/src/test/java/com/geomine3d/geometry/vtu/VtuSliceGoldenTest.java`；
W4-05 不重复实现，也不修改该分支代码。

Java `VtuReader` / `VtuSliceArea` 与壳求交是两条独立计算路径：

- VTU 与壳使用同一局部坐标，切片平面为局部 `Y=0`（VTU 侧不沿法向做 1 mm 偏移）；
- 按 VTK 隐函数约定 `f≥0` 为内，只保留跨平面单元贡献截面；
- 八对象按目录同名 `vtu/<code>.vtu` 直接对应；不使用
  `server/static/models/web_package/vtu/` 的十四层体系（与论文八对象不是 1:1）。

| 对象 | 环数 | Java VTU 切片 m² | QA VTU m² | Java 壳 m² | (壳−VTU)/VTU |
|---|---:|---:|---:|---:|---:|
| L01 | 1 | 326 779.2113 | 326 779.21 | 326 773.00 | −1.901e-05 |
| L02 | 2 | 219 782.8080 | 219 782.81 | 219 799.00 | +7.367e-05 |
| U04F1 | 8 | 391 213.8784 | 391 213.88 | 391 213.80485 | −2.004e-07 |
| U04F2 | 7 | 170 959.9091 | 170 959.91 | 170 961.47975 | +9.189e-06 |
| U04F3 | 5 | 182 882.0466 | 182 882.05 | 182 877.90315 | −2.267e-05 |
| C22 | 2 | 8 119.6714 | 8 119.67 | 8 109.00 | −1.3143e-03（跨轨差，已签收） |
| L06 | 1 | 42 691.4672 | 42 691.47 | 42 698.00 | +1.530e-04（跨轨差，已签收） |
| L07 | 1 | 920 458.3550 | 920 458.35 | 920 448.00 | −1.125e-05 |
| **合计** | **27** | **2 262 887.3470** | **2 262 887.35** | **2 262 880.1880** | **−3.167e-06** |

- Java 八对象切片面积与冻结 QA `section_geometry_check.json`（SHA-256
  `3756b6a4c15ffaa9d6438a1fcfbe68e65a670f2bdf4ed603ff62e0d515a828bd`）**逐行一致**：
  上表 Java VTU 列与 QA 列在两位小数内相同。
- 总量 `(壳−VTU)/VTU = −3.167×10⁻⁶`，与论文 `−3.17×10⁻⁶` 同量级同方向；
  `VtuSliceGoldenTest` 以 `assertEquals(2262887.35, vtuTotal, 1.0)` 和
  `assertEquals(-3.17e-6, (shellTotal - vtuTotal) / vtuTotal, 2e-8)` 固化该结论。
- C22（−1.3143e-3）与 L06（1.530e-4）超 1e-4，属壳/体网格跨轨离散差异，非实现错误；
  W3 报告按业主签收口径如实保留，不影响 Java/Python 同源壳 ≤1e-6 的指标。
- 煤3-1 顶板西 `1078.70 m` → 东 `1171.06 m`（增幅 92.36 m）的论文读数仍未纳入 Golden，
  精确取点/取样方法按 Q09 保留；本节不使用替代插值。

---

## 8. G6 浏览器同线

### 8.1 运行方式

```bash
# 依赖与 Java 后端（18080）已运行；前端以 java 模式启动
cd GeoMine3D
npm run dev:java -- --port 5178 --strictPort
# 另一个终端：真实驱动 Chrome 并取证
node tools/verify-w405-java-section.mjs
```

页面：`http://localhost:5178/workspace/local`。local 演示没有 Python 项目上下文，
填充面定位使用 Java 版本 `originM`（`originSource=java`）；真实项目页仍优先项目原点。

### 8.2 断言结果：38 / 38 通过

脚本同时读取页面 store、场景网格、ECharts 实例与 CDP 网络事件，关键断言：

| 断言 | 实测 |
|---|---|
| 数据源 | `java`，project 7 / version 7 |
| 浏览器实际请求 | `POST http://localhost:5178/java-api/v1/projects/7/analysis/section` |
| 请求端点 | A/B 为 B—B′ 精确值，`corridorHalfWidthM=300`，`modelVersionId=7` |
| HTTP | 200，`X-Trace-Id=fbe9ddaf444140df9718897af3c8f839` |
| 响应 | 8 对象 / 27 环 / `skipped=[]`，393,658 字节，与 curl 响应 JSON 归一后完全相等 |
| 三维填充面 | 8 对象、27 环全部重建，三角形 **5 084** 个 |
| 逐对象三角化面积 | 与 Java 净面积差：L01 +6.16、L02 −16.13、U04F1 +110.41、U04F2 +33.15、U04F3 +0.02、C22 +10.67、L06 −6.53、L07 +10.36 m²（均 < 0.3%） |
| 顶点精度 | 浏览器 `vertices` = Golden 全精度（绝对差 0）；`verticesRounded` = Golden 两位小数（差 0）；5474/5474 点两套值不同 |
| 定位原点 | 版本 `originM` + `displayZScale=20` |
| 二维剖面 | 8 个对象序列、名称与 Java 响应一致；27 条 path 子路径（1,2,8,7,5,2,1,1） |
| 二维/三维同源 | 每个对象二维首点 = store 中该对象首环首顶点 |
| 资源释放 | 关闭后 GPU geometry 20 → 4（基线 4） |

> 说明：三维截图中的模型对象是单独的剖面填充面，没有叠加 12-04 的地层 GLB。
> 这是 `/workspace/local` 的既有演示口径（工作台模型由 Python 项目接口加载，
> 见 Q-W405-4）；同线证明依赖的是“同一版本 + 同一精确端点 + 同一响应 + 同一原点”，
> 不依赖模型是否在场景中。若论文图需要“填充面嵌在地层模型里”的截图，应在 W5
> 用 Java 资产下载接口把同版本渲染 GLB 接入同一场景后再补拍。

### 8.3 截图

| 文件 | 内容 |
|---|---|
| `docs/java-backend/captures/w405-3d-section-fill-java.png` | 三维 B—B′ 填充面正视（8 对象 27 环） |
| `docs/java-backend/captures/w405-3d-highlight-u04f3.png` | 三维高亮 U04F3（对象级交互基于 Java 环数据） |
| `docs/java-backend/captures/w405-2d-profile-java.png` | 「剖面填充」二维页签，8 对象面积列表 + 27 环轮廓 |
| `docs/java-backend/captures/w405-3d-and-2d-java.png` | 三维 + 二维并排，U04F3 双向高亮 |
| `docs/java-backend/captures/w405-browser-evidence.json` | 38 项断言、顶点精度对比、网络请求/响应摘要、期望值 |

---

## 9. 与既有文档的偏差、遗留问题与 OPEN QUESTIONS

以下问题均不在本任务内自行决定；Java 后端代码未做任何修改。

### 9.1 Q-W405-1（已修复，关闭）Java 剖面顶点精度

- 背景：修复前 Java `SectionRing.vertices` 返回 0.01 m 舍入值、未返回
  `verticesRounded`，与 Golden README §4.1(5) 的全精度契约不符；浏览器只收到
  1 cm 量化几何。
- 修复：Java 后端 `fee2c1e`（`SectionRing` 同带 `vertices` 全精度与
  `roundedVertices`，DTO 双字段返回）与 `f485218`（`AnalysisGoldenApiIT` 逐环逐点断言
  全精度/舍入双口径）；根因与回归见 `W4-ACCEPTANCE.md §8`，`mvn test` 84 全绿。
- 复验（2026-12-10）：浏览器端到端 **38/38** 通过；`vertices` 与 Golden 全精度
  **绝对差 0（逐位一致）**，`verticesRounded` 与 Golden/tie-to-even **逐点一致**；
  L01 单环 261/261、全量 5474/5474 点两套值不同；三维三角形 2 625 → **5 084**，
  U04F3 洞面积误差 +4.99 → **+0.02 m²**。详见 §4 与 §8.2。
- 结论：**关闭**。G2 已更新为“通过（全精度）”，不再阻塞论文口径。

### 9.2 Q-W405-2 分析路由形态

任务书写的是 `POST /api/v1/projects/{p}/versions/{v}/analysis/section`，
Java 实际是 `POST /api/v1/projects/{p}/analysis/section` + 请求体 `modelVersionId`。
本次按实际契约实现；请确认后者为正式契约，避免 W5/W6 交接时再改。

### 9.3 Q-W405-3 鉴权方式

取证模式把开发 ADMIN 密码放在 `.env.java.local`（已被 `*.local` 忽略），
JWT 在前端内存中。生产/论文演示是否需要正式的登录页、会话续期或网关注入令牌？
若需要，W5 应改成“用户登录后由登录态提供 Bearer”，而不是打包开发凭据。

### 9.4 Q-W405-4 Python 项目与 Java 项目/版本的身份映射

现有工作台的项目 ID 是 Python 后端的 UUID，Java 项目/版本是数值 ID，两套库独立。
本次取证所用 project 7 / version 7 与 12-04 包、冻结快照的逐哈希映射已补在 **§3.3**，
可据此跨文档引用。但产品层面仍需明确：项目中心是否切换到 Java 项目？还是保留
Python 项目并维护 `projectId → Java project/version` 映射？这决定 W5/W6 的工作台
数据源改造范围。

### 9.5 Q-W405-5 运行 jar 的 OpenAPI 版本标签

运行中的 jar `/v3/api-docs` 返回 `info.version=W1`，源码 `OpenApiConfig` 已为 `W4`；
分析路由与数值行为已是 W4。发布前请重新打包并确认标签，避免验收材料与运行物不一致。

### 9.6 Q-W405-6 G5 的 Java 独立重算范围（已交付，关闭）

**已解决，不阻塞。** Java 独立 VTU 切片已在 `xinao-seven/java-backend-w3-geometry`
交付（commit `087b02f`）：`VtuReader` / `VtuSliceArea` 使用与壳同局部坐标、局部
`Y=0` 切片、`f≥0` 为内、只保留跨平面单元，八对象面积与 QA JSON 逐行一致，
总量 2 262 887.347 vs 壳 2 262 880.188 → −3.167×10⁻⁶。详见
`docs/java-backend/W3_ACCEPTANCE_REPORT.md` 与 `VtuSliceGoldenTest`；
C22/L06 跨轨差已在该报告按业主签收口径如实保留。W4-05 只需引用，无需补做。

### 9.7 Q-W405-7 W4 最小交互范围（承接 Q01，已确认）

**业主已确认，不阻塞。** Q01 的裁决是：W4 闸门**不要求**书签恢复与填充面前置，
维持原排期（填充面 W5-01、书签与联动 W6-01）。本次已提前具备 P0-7 填充面
（三维 + 二维同源）；书签保存/恢复（P0-6）按原计划留到 W6-01，不作为 W4 签收条件。

### 9.8 其他次要偏差

- `ringId` 格式：Java `<code>-r<index>`，Golden `<code>:<index>`；同一版本内稳定，
  但跨文档引用需转换。建议统一或明确“不跨文档比对 ringId”。
- Java 响应省略值为 `null` 的 `parentRingId`（Jackson 非空序列化）；前端按
  `undefined` 处理，洞环的父链正常。
- 剖面接口每次请求重新读取 GLB 求交（W4-04 缓存未实现），本次单次约 0.14 s（本机三次 0.136–0.152 s）。

---

## 10. 复跑清单

```bash
# 1) 依赖（Java 工作区，不改代码）
cd C:/Users/xinao/orca/workspaces/GeoMine3D/java-backend-w4-interfaces/backend-java
docker compose up -d
SERVER_PORT=18080 java -jar target/geomine3d-backend-0.1.0-W1.jar

# 2) 导入并发布 12-04 包（新项目会得到新的 project/version ID，需同步 .env.java.local）
python scripts/demo_w2_1204_import.py \
  --base-url http://localhost:18080 \
  --package E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid \
  --snapshot src/test/resources/boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json

# 3) 前端 java 模式
cd C:/Users/xinao/orca/workspaces/GeoMine3D/gemine3d-w4-05-java-integration/GeoMine3D
npm ci
npm run dev:java -- --port 5178 --strictPort

# 4) 取证（另开终端）
cd C:/Users/xinao/orca/workspaces/GeoMine3D/gemine3d-w4-05-java-integration
node tools/verify-w405-java-section.mjs
```

若 `VITE_JAVA_VERSION_ID` 留空，`section.ts` 会读取项目 `activeVersionId`，
因此重新导入/发布后只需更新 `VITE_JAVA_PROJECT_ID` 即可。
