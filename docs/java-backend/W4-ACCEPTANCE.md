# W4 分析接口验收取证（W4-01 剖面 / W4-02 走廊 / W4-03 虚拟孔）

本文件记录 W4 三个分析接口在 12-04 正式融合包上的实机取证、HTTP Golden 测试与
与冻结 Python Golden 的逐项对照。所有坐标均为项目 CRS 真实米制坐标；显示倍率 20
不进入任何计算。

- 分支：`xinao-seven/java-backend-w4-interfaces`
- 正式包：`backend-java/src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid`
- 钻孔快照：`backend-java/src/test/resources/boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json`
- Golden：`backend-java/src/test/resources/golden/`（W3 冻结基准，唯一合同）

## 1. 合并 W1/W2 服务的冲突与解法

| 文件 | 冲突性质 | 解法 |
|---|---|---|
| `backend-java/pom.xml` | 自动合并 | 保留 W3 的 JTS 依赖与 W2 的 Testcontainers 版本覆盖 |
| `domain/packageimport/PackagePaths.java` | add/add | 保留 W2 的 `./` 前缀剥离（仅开头），其余路径安全规则不变 |
| `geometry/glb/GlbReader.java` | add/add | 保留 W3 的 little-endian GLB 头/chunk 解析与默认 `readBytesBuffer` 小端序，避免正式包被误判魔数 |
| `infra/config/MdcTraceContext.java` | add/add | 保留 W2 的“无 HTTP 过滤器时生成 32 位 traceId”，满足审计/导入 NOT NULL |

合并提交 `8fa17d3`。其后 W4 接口提交 `193ff11`、版本策略修正 `10628ba`、
HTTP Golden 与几何修正 `5222d6c`。

## 2. 实机环境与导入/发布

依赖由 `docker compose up -d mysql redis minio` 启动（MySQL 8 / Redis 7 / MinIO），
应用以 jar 在 **18080** 端口启动（避开 8080），连接本机容器：

```bash
SERVER_PORT=18080 \
DB_URL='jdbc:mysql://localhost:3306/geomine3d?...' DB_USERNAME=geomine3d DB_PASSWORD=geomine3d \
REDIS_HOST=localhost MINIO_ENDPOINT=http://localhost:9000 MINIO_BUCKET=geomine3d \
java -jar target/geomine3d-backend-0.1.0-W1.jar
```

导入与发布使用 W2 验收脚本 `scripts/demo_w2_1204_import.py`：

```
project: id=6 revision=0
import HTTP 201 traceId=ead15b8a8fa84dbb8e76151d8ab8a868
import: status=SUCCESS reused=False versionId=6 versionNo=1 state=READY
hashes: catalog=0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa
        manifest=ebb32e1c6e93472fd48b576e2d1a967ce5ca67f2fbda43108683f7e1d8b39a53
        snapshot=6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69
warnings(9): 8 条 shared_geometry=true 提示 + 1 条 VTU/z20/合并场景“未消费”
assets: 8（L01 L02 U04F1 U04F2 U04F3 C22 L06 L07，sharedGeometry=True）
boreholes: 12 holes / 268 segments
publish HTTP 200 traceId=0080690f63e74fa58056b6a9e7b3d388
publication: action=PUBLISH from=None to=6 projectRevision=2
```

分析接口要求显式 `modelVersionId`，接受任意 READY（含历史）版本；草稿返回
`409 VERSION_NOT_READY`，不提供项目默认版本的隐式选择。

## 3. curl 取证（project=6，version=6）

登录取得 JWT 后依次调用三个接口。

### 3.1 剖面 `POST /api/v1/projects/6/analysis/section`

```bash
curl -s -X POST http://localhost:18080/api/v1/projects/6/analysis/section \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"modelVersionId":"6",
       "a":{"x":37421672.485,"y":4300144.085},
       "b":{"x":37434472.485,"y":4300144.085},
       "corridorHalfWidthM":300.0}'
```

响应 HTTP 200，179,623 字节，摘录：

```json
{"data":{
  "modelVersionId":"6","crsKey":"Gauss-Kruger",
  "algorithmVersion":"frozen-python-section-v1",
  "lengthM":12800.0,"corridorHalfWidthM":300.0,
  "plane":{"anchor":{"x":37421672.485,"y":4300144.085},
           "normal":{"x":-0.0,"y":1.0,"z":0.0},"intersectionOffsetM":0.001},
  "objectCount":8,"ringCount":27,
  "zRangeM":[1041.0,1293.34],"netAreaM2":2262880.1877499926,
  "skipped":[]}}
```

各对象 `(layerIndex, rings, netAreaM2, bounds)`：

| 对象 | 环数 | 面积 m² | s 范围 | z 范围 |
|---|---:|---:|---|---|
| L01 | 1 | 326772.9999999995 | 0–12800.0 | 1114.69–1293.34 |
| L02 | 2 | 219798.99999999756 | 0–12800.0 | 1114.69–1282.14 |
| U04F1 | 8 | 391213.8048500044 | 0–12800.0 | 1074.78–1214.79 |
| U04F2 | 7 | 170961.47975000297 | 0–12800.0 | 1091.63–1199.64 |
| U04F3 | 5 | 182877.90314998903 | 0–12159.41 | 1083.88–1193.68 |
| C22 | 2 | 8108.999999999782 | 0–10800.0 | 1112.93–1160.38 |
| L06 | 1 | 42697.999999999534 | 0–12800.0 | 1073.18–1172.77 |
| L07 | 1 | 920448.0 | 0–12800.0 | 1041.0–1170.84 |

每个环同时返回两个口径（见 §8）：`vertices` 为求交得到的全精度 `[sM,zM]`，供计算与绘制；
`verticesRounded` 为同一批点按 ties-to-even 逐点舍入到两位小数的论文核验副本。
面积按 `verticesRounded` 计算，与 Golden 的 `round(.,2)` 口径一致（见 §5）。

### 3.2 走廊 `POST /api/v1/projects/6/analysis/section-boreholes`

```bash
curl -s -X POST http://localhost:18080/api/v1/projects/6/analysis/section-boreholes \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"modelVersionId":"6","a":{"x":37421672.485,"y":4300144.085},
       "b":{"x":37434472.485,"y":4300144.085},"corridorHalfWidthM":300.0}'
```

响应 HTTP 200，80,022 字节：`holeCount=12`、`segmentCount=268`，`algorithmVersion=corridor-projection-v1`。

> 口径说明（P5B，2026-12-14）：以上为冻结接口默认 `SNAPSHOT` 口径，Golden 断言不变。工作台自 P5B 起在请求中显式传 `useResourceBoreholes=true`，分析改用当前展示的 182 孔全量实测日志，精确 B—B′ 走廊为 **16 孔 / 305 层段**；对应回归与证据见 `docs/v2-borehole-fix/README.md`。
`offsetM` 按 A→B 左法向带符号（左正右负），与 Golden 逐位一致：

| 孔 | sM | offsetM | 层段数 |
|---|---:|---:|---:|
| J1307 | 333.67499999701977 | 293.5650000004098 | 21 |
| JB57 | 1566.164999999106 | -145.56500000040978 | 12 |
| J1107 | 2321.015000000596 | -139.214999999851 | 17 |
| J907 | 4347.384999997914 | -173.22499999962747 | 31 |
| J807 | 5319.594999998808 | -113.96499999985099 | 29 |
| J707 | 6268.054999999702 | -132.44500000029802 | 13 |
| J607 | 7324.454999998211 | -155.67499999981374 | 11 |
| J507 | 8327.035000003874 | -130.7050000000745 | 17 |
| J407 | 9243.285000003874 | -193.34499999973923 | 21 |
| J307 | 10329.375 | -143.98500000033528 | 18 |
| J207 | 11326.765000000596 | -148.19500000029802 | 42 |
| J107 | 12326.344999998808 | -149.59499999973923 | 36 |

绝对偏距范围 113.96–293.57 m（J807 最小、J1307 最大），与论文硬指标一致。
剖面响应中的 `corridor` 字段为同一结果。

### 3.3 虚拟孔 `POST /api/v1/projects/6/analysis/virtual-borehole`

```bash
curl -s -X POST http://localhost:18080/api/v1/projects/6/analysis/virtual-borehole \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"modelVersionId":"6","point":{"x":37428072.485,"y":4300144.085}}'
```

响应 HTTP 200，22,681 字节：

```json
{"data":{
  "algorithmVersion":"analysis_service.virtual_borehole@9bbdca6d",
  "point":{"x":37428072.485,"y":4300144.085},
  "maxNeighbors":8,"power":2.0,"usedNeighbors":8,"nearestDistanceM":186.95,
  "neighbors":[{"code":"J707","distanceM":186.95,"sourceRef":"sqlite:boreholes/badf1f13-...xlsx"}, ...],
  "layers":[... 20 层 ...]}}
```

煤3-1 结果：`topDepthM=104.8`、`bottomDepthM=108.04`、`thicknessM=3.23`、
`sampleCount=8`、`contributingNeighborCount=8`，与 Golden 完全一致。
距离与层深按冻结参照的 `round(.,2)` 两位小数输出；IDW 权重仍使用全精度距离。

## 4. HTTP Golden 测试

`backend-java/src/test/java/com/geomine3d/analysis/AnalysisGoldenApiIT.java`：

- Testcontainers MySQL + 内存对象存储；
- 通过 `POST /package-imports` 导入 12-04 包（35 个文件 + 钻孔快照），再 `POST /publish`；
- 通过 MockMvc 调用三个分析路由，逐项断言 Golden；
- 包路径默认与 `tools/golden/generate_golden.py --package` 一致，
  可用 `-Dgeomine3d.package=...` 覆盖；包不存在时 `Assumptions` 跳过（不 error）。

真实包在本机实跑（非跳过）：

```
Tests run: 1, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 18.52 s
-- in com.geomine3d.analysis.AnalysisGoldenApiIT
```

完整 `mvn test`（含 W1/W2 全部 80+ 测试）：

```
tests=84  failures=0  errors=0  skipped=1
```

唯一 skip 为 `SectionGoldenTest`（未设置 `-Dgeomine3d.package` 时的 W3 诊断测试）；
`SectionChainLiteralPortTest` 已改为默认路径解析并在本机真实执行（U04F2 直译 11 链）。

## 5. SectionResult 与 Golden 对照结论

| 项目 | Golden | 接口实测 | 结论 |
|---|---|---|---|
| 对象数 | 8 | 8 | 一致 |
| 环数 | 27 | 27 | 一致 |
| 净面积 m² | 2262880.18 | 2262880.1877499926 | 相对差 3.42e-9 |
| zRangeM | [1041.00, 1293.34] | [1041.0, 1293.34] | 一致 |
| skipped | [] | [] | 一致 |

逐对象面积相对差（全精度顶点、两位小数面积口径）：

| 对象 | golden m² | Java m² | 相对差 |
|---|---:|---:|---:|
| L01 | 326773.0 | 326772.9999999995 | 1.60e-15 |
| L02 | 219799.0 | 219798.99999999756 | 1.11e-14 |
| U04F1 | 391213.8 | 391213.8048500044 | 1.24e-08 |
| U04F2 | 170961.48 | 170961.47975000297 | 1.46e-09 |
| U04F3 | 182877.9 | 182877.90314998903 | 1.72e-08 |
| C22 | 8109.0 | 8108.999999999782 | 2.69e-14 |
| L06 | 42698.0 | 42697.999999999534 | 1.09e-14 |
| L07 | 920448.0 | 920448.0 | 0 |

全部对象相对差 ≤ 1.7e-8，满足 ≤1e-6 验收目标（远优于 1e-4 上限）。

为保证接口层（Q05：任意线按 0≤s≤L 截取）在 B—B′ 全量上与 Golden 同位，
本次修正了 `SectionGeometry`：

1. 拼链在“尾点键回到首点键”时结束，但环此前缺少显式闭合顶点，JTS
   `LinearRing` 报 “does not form a closed linestring”，导致全部对象被 skipped。
   现于 `ringsFromLoops` 补首点（面积不变）。
2. `clip()` 对完全落在 `[0,L]` 内的线段原样返回，不做 lerp 重算；对端点因
   double 求交溢出约 1e-8 m 的 B—B′ 末端段给 1e-6 m 闭区间容差。否则端点键
   被改写，地形环会拆成自交链（L01 从 1 环裂成 2 环、面积翻倍）。
3. 裁剪插值同时携带 x/y/localZ，保证任意线在边界处的相邻三角形共享同一端点键。

## 6. OpenAPI

`GET /v3/api-docs` 中 W4 相关路径（均为 `POST`）：

```
/api/v1/projects/{projectId}/analysis/section
/api/v1/projects/{projectId}/analysis/section-boreholes
/api/v1/projects/{projectId}/analysis/virtual-borehole
/api/v1/projects/{projectId}/package-imports
/api/v1/projects/{projectId}/package-imports/{importRunId}
/api/v1/projects/{projectId}/versions/{versionId}/publish
```

OpenAPI 版本标记已更新为 `W4`，描述明确“分析要求显式 modelVersionId，
接受任意 READY 版本（含历史），草稿拒绝并返回可定位错误”。

## 7. 遗留问题

1. **W4-04 指纹与缓存未实现**：当前每次请求重新读取 GLB 求交，没有 Redis/DB 缓存与同键单飞。
2. **VTU/z20/合并场景未消费**：导入只登记 8 对渲染/壳轨道，VTU 留待 W3-04/后续。
3. **虚拟孔精度口径**：冻结参照对距离与层深做 `round(.,2)`，接口照此输出；若业主希望保留全精度，
   需同时更新 Golden（属 Q04 类裁决）。
4. **走廊 offsetM 符号**：现按 A→B 左法向带符号（左正右负），与 Golden 一致；
   若前端只消费绝对值需另行约定。
5. **SectionGoldenTest** 仍要求显式 `-Dgeomine3d.package`，未加默认路径；不影响 `mvn test` 全绿。
6. **P1 范围**：剖面书签（W6-01）、剖面任务/SSE（W7-02）未在本次实现。

## 8. 顶点精度口径修复（W4-05 浏览器取证反馈）

### 8.1 根因

剖面 DTO 的 `ring.vertices` 直接复用了 `SectionGeometry` 内部用于论文核验的
**两位小数序列**：`ringsFromLoops` 在面积过滤前把每个 `(s,z)` 先 `round(.,2)`，
随后 `AnalysisService` 又把这条舍入序列原样映射进 DTO。结果 HTTP 响应里
`vertices` 逐点等于两位小数，违反 Q04“全精度 vertices 用于计算与绘制，
两位小数仅供论文核验展示”的契约；浏览器端到端因此只看到 0.01 m 精度。

### 8.2 修复点

| 文件 | 改动 |
|---|---|
| `geometry/section/SectionRing.java` | 记录同时携带 `vertices`（全精度）与 `roundedVertices`（两位小数）两条同序列表 |
| `geometry/section/SectionGeometry.java` | 拼链结果原样保留全精度点，另生成 `round(.,2)` 副本；面积/碎环过滤仍按舍入副本；绕向归一化同时反转两条列表；JTS `contains` 使用临时闭合副本；鞋带面积改为按 count 取模闭合（与 Python 一致，不再强制追加首点） |
| `domain/analysis/AnalysisModels.java` | `Ring` 增加 `verticesRounded` 字段并注明双精度语义 |
| `domain/analysis/AnalysisService.java` | DTO 映射 `vertices=全精度`、`verticesRounded=两位小数`；`bounds` 与 `zRangeM` 仍按两位小数口径统计，保持与 Golden 一致 |

### 8.3 测试补强

`AnalysisGoldenApiIT` 在原有 8 对象 / 27 环 / 面积相对差断言之外新增：

- 逐环逐点比对响应 `vertices` 与 Golden `vertices`（s、z 相对差 ≤1e-9，实测逐位一致）；
- 断言 `verticesRounded` 等于全精度点的 ties-to-even 两位小数，并等于 Golden 的 `verticesRounded`；
- 断言存在大量“全精度 ≠ 两位小数”的点（实测 L01 单环 261/261 点均不同），
  防止 `vertices` 再次被悄悄舍入。

### 8.4 实机证据

对 project=6/version=6 重新 curl 剖面，L01 首环前四点：

```json
"vertices":[[7.450580596923828e-09,1182.6389491257985],
            [7.450580596923828e-09,1133.7906158695237],
            [7.450580596923828e-09,1133.7903751658218],
            [199.99900000651905,1126.27825147178]],
"verticesRounded":[[0.0,1182.64],[0.0,1133.79],[0.0,1133.79],[200.0,1126.28]]
```

### 8.5 回归

```
mvn test: tests=84  failures=0  errors=0  skipped=1
AnalysisGoldenApiIT: 1/1 passed（真实 12-04 包，18.67 s）
```

唯一 skip 仍为未传 `-Dgeomine3d.package` 的 `SectionGoldenTest`。

## 9. 后续交付：W4-04 指纹缓存（缓存/异步分支）

> 本节记录 W4 验收之后补入的 P1 工作，不改变上文 W4 主链结论。

- 剖面/走廊/虚拟孔已接入指纹缓存：`模型版本 + 有序端点 + 走廊半宽 + 算法版本` →
  Redis 热层 → `section_results` 冷层 → 直算；同键在单 JVM 内单飞。
- Redis 不可用时静默降级直算；版本发布不清缓存（键含版本）。
- 实测（同进程 MockMvc，n=30）：剖面 P50 234 ms → 20 ms，走廊 69 ms → 8 ms，
  虚拟孔 53 ms → 5 ms。键规则、降级与完整数字见
  [`W4-04_CACHE.md`](W4-04_CACHE.md)。
- 上文 §7 第 1 条“W4-04 未实现”已被本节取代；§7 第 6 条中的剖面任务/SSE
  由 W7-02 异步导入 + SSE 覆盖（导入任务，非剖面任务），见
  [`W7-02_ASYNC_SSE.md`](W7-02_ASYNC_SSE.md)。
