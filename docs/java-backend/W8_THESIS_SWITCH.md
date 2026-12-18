# W8-01 论文切换材料：第五章 Java 版改写清单与证据

- 日期：2026-12-10（本机 UTC+8）
- 后端基线：`xinao-seven/java-backend-integration` @ `f9c02b8`（W1–W7 收口 + W4-04 缓存 + W7-02 异步/SSE）
- 前端基线：`xinao-seven/gemine3d-integration`（F1 填充面、F2 BVH、F3 联动书签、W4-05、W6 资产绑定与 E2E）；F5 GPU 沉陷在 `xinao-seven/gemine3d-f5-settlement-gpu`
- 论文现稿：`E:/thesis/thesis_writing/pi_revision_20261208_ch1_4/chapter05.md`（与《方案》§6.2 的 5.2.1 / 5.2.3 / 5.4.1 / 5.5 / 图 5-3 编号一致）
- 方案依据：`E:/code/简历/项目拆解/05_方案_第五章系统_Java后端与简历.md` §6.2、§6.4、§8、§9
- 结论：**证据层面已具备切换条件**。W4-05 的 G0–G6 均有通过证据，硬指标在 Java 侧复现；本文按“可切换”给出逐条改写文本、证据路径与复跑命令。正式签收仍由业主按《方案》§6.3 完成。

**W4 切换闸门状态（引用 `docs/java-backend/W4-05_BROWSER_EVIDENCE.md` §0）**：

| 闸门 | 状态 | 关键证据 |
|---|---|---|
| G0 工程前置 | 通过 | Compose 三容器 healthy；liveness/readiness 200；JWT 登录 200 |
| G1 导入与版本 | 通过 | project 7 / version 7；8 资产 / 12 孔 268 段；三哈希一致；发布记录 7 |
| G2 剖面 | 通过（全精度） | 12800.00 m / 8 对象 / 27 环 / 1041.00–1293.34 m；逐对象相对差 ≤1.72e-8 |
| G3 走廊 | 通过 | ±300 m；冻结默认 `SNAPSHOT` 12 孔 / 268 段；P5B 工作台全量口径 16 孔 / 305 段；绝对偏距 113.96–293.57 m |
| G4 虚拟孔 | 通过 | 8 邻孔；J707 186.95 m；煤3-1 104.80 / 108.04 / 3.23 m |
| G5 独立几何证据 | 通过（引用 W3） | VTU 2,262,887.35 vs 壳 2,262,880.18；−3.167×10⁻⁶ |
| G6 浏览器同线 | 通过 | 同一版本、同一端点、同一响应；38/38 断言；4 张截图 |


> 纪律说明
> 1. 本文主体只写文档；2026-12-10 的 F5 分支追加了 GPU 沉陷实现（`SettlementManager.ts`）与图 5-8 证据，所有数字均来自仓库内证据文件，未伪造实验。
> 2. 测试口径：交付线最新 HEAD 实测 **220 tests / 0 failures / 0 errors / 3 skipped（以最新 `mvn test` 为准）**（含 W4-04 缓存、W7-02 异步、书签与 E2E 全套；`W4-04_CACHE.md` §6、`W7-02_ASYNC_SSE.md` §6 记 220 tests / 0 failures（二期总集成口径）；3 个 skip 为需外部冻结输入的 Golden 用例按 `Assumptions` 跳过）。W7 收口时的 104 为旧基线，简历与论文统一写 **220（以最新 `mvn test` 为准）**；后续若新增用例以最新 `mvn test` 输出为准。
> 3. 前端证据文档与截图位于前端分支；本工作区是 Java worktree，合并后路径才完整。文中路径按“合并后仓库路径”书写，并在 §6 标注归属。为简洁，`captures/...` 均指 `docs/java-backend/captures/...`；`W4-05_BROWSER_EVIDENCE.md`、`W6_*` 等均指 `docs/java-backend/` 下的同名文件。
> 4. 无法从现有证据确认的读数标为 **待核**，并写出依据；不把规划项写成已实现。

---

## 1. §6.2 逐条改写清单

**覆盖核对（6/6）**：

| §6.2 条目 | 本文位置 | 交付形态 |
|---|---|---|
| 1. 5.2.1 技术栈表 | §1.1 | 替换段落 + 替换表 5-2 + 证据/复跑 |
| 2. 5.2.3 数据流 | §1.2 | 替换段落 + 证据/复跑 |
| 3. 5.4.1 表 5-3 | §1.3 | 替换开头段 + 替换表 5-3 + 逐行说明 |
| 4. 5.5 小结 | §1.4 | 替换段落 + 证据/复跑 |
| 5. 图 5-3、摘要、绪论、第六章 | §1.5 + §2 | Mermaid 架构图 + 替换句；图待出 |
| 6. 5.2.2 渲染轨修正 | §1.6 | 替换段落 + 证据/复跑 |

### 1.1 5.2.1 技术栈表（表 5-2）

**现稿位置**：`pi_revision_20261208_ch1_4/chapter05.md` 第 45 行、表 5-2（第 49–58 行）。

**现稿关键句**：

> 后端以FastAPI提供REST接口，SQLAlchemy完成关系数据访问，NumPy与trimesh承担网格求交、切片与面积统计，openpyxl解析钻孔分层表，pyproj与pyshp处理坐标与工作面边界。

**改成什么**：把“接口服务层 / 数据资源层”拆成 Java 服务层、领域与几何层、数据资源层，前端与二维分析层保持不变；缓存（W4-04）与异步导入/SSE（W7-02）按已交付状态写清，坐标服务（W6-02）仍为 P1 未做。

替换段落（可直接粘入 5.2.1 第一段）：

> GeoMine3D 采用浏览器/服务器架构，浏览器端、服务端和数据资源之间的关系见图 5-3，各组件的技术分工见表 5-2。前端以 Vue 3 组织页面，TypeScript 约束对象与分析结果的数据结构，Pinia 承载跨页面的选择、剖面与图层状态，Axios 完成接口通信。三维场景由 Three.js 驱动，负责 GLB 加载、剖面线、裁剪平面、BVH 拾取与相机控制；二维剖面与柱状图由 ECharts 绘制。后端以 Java 21 与 Spring Boot 3 提供 REST 接口，Spring Security + JJWT 完成 JWT 与 RBAC，MyBatis-Plus 完成关系数据访问，Flyway 管理 MySQL 8 库结构，MinIO 按 SHA-256 内容寻址保存 GLB、包清单与钻孔快照。剖面几何由 Java 原生完成：自写最小 GLB 解析器读取逐层闭合壳，竖直平面求交后按 1e-4 m 端点键合拼环，按嵌套深度交替定向并扣除孔洞；走廊投影与虚拟钻孔 IDW 由分析用例实现。JTS 仅用于二维包含判定与备用结点化，不承担三维求交。Redis 用于 W4-04 分析结果指纹缓存与 readiness 健康探针；W7-02 任务状态由 `import_runs` 持久化，SSE 从数据库读快照。缓存键含模型版本、有序端点、走廊半宽与算法版本，版本发布不失效旧键，Redis 不可用时静默降级直算；异步导入与 SSE 已交付，剖面异步任务入口仍未提供。VTU 切片只用于离线 QA，不进入生产导入。

替换表 5-2：

| 层次 | 技术或组件 | 主要职责 |
|---|---|---|
| 表现层 | Vue 3、Element Plus | 页面布局、资源树、工具面板与属性检查器 |
| 前端业务层 | TypeScript、Vue Router、Pinia、Axios | 类型约束、路由、选择/剖面/书签状态、接口通信 |
| 三维场景层 | Three.js、GLTFLoader、three-mesh-bvh | 场景、模型加载、剖面填充面、裁剪平面、BVH 拾取与相机控制 |
| 二维分析层 | ECharts | 勘探线剖面、钻孔柱状图、模板化图表导出 |
| 接口与安全层 | Spring Boot 3.3.5（Java 21）、Spring Security + JJWT 0.12.6、springdoc OpenAPI | REST 接口、JWT/RBAC、统一错误信封、OpenAPI 文档 |
| 领域服务层 | MyBatis-Plus 3.5.7 | 项目、版本、资产、导入、分析、书签用例与持久化 |
| 几何计算层 | 自写 GLB 解析器、JTS | 平面求交、拼环、孔洞扣除、走廊投影、IDW、VTU 离线 QA |
| 数据资源层 | MySQL 8、Flyway 10、MinIO（Java SDK 8.5.12）；Redis 7（W4-04 缓存 / 健康探针） | 元数据、版本、钻孔与书签；内容寻址模型文件；分析结果热缓存 |
| 测试与交付 | JUnit 5、Testcontainers 1.21.4（MySQL 8）、Docker Compose | 单元/契约/集成回归；一键启动与健康检查 |

**证据路径**：

| 内容 | 证据 |
|---|---|
| 技术栈、目录、接口清单、已知限制 | `backend-java/README.md` §1、§4、§6、§10 |
| Docker、Flyway、readiness、OpenAPI 25 paths | `backend-java/README.md` §6.8/§9；`OpenApiDocumentationTest` |
| 几何实现与 Golden 口径 | `docs/java-backend/W3_GEOMETRY_SEMANTICS.md`；`docs/java-backend/W4-ACCEPTANCE.md` §3.1、§5 |
| JTS 实际角色 | `backend-java/src/main/java/com/geomine3d/geometry/section/SectionGeometry.java`（`contains` 使用 JTS；`snapAndNode`/`polygonize` 为备用实现） |
| Redis 缓存/健康探针；任务状态在 MySQL；缓存与异步导入已交付 | `W4-04_CACHE.md` §1–§3；`W7-02_ASYNC_SSE.md` §1–§3；`backend-java/README.md` §10.2 |

**复跑命令**：

```bash
# 技术栈行为由测试与实机共同证明
cd backend-java && mvn test

# 干净环境一条命令起全栈（readiness 200 即依赖+Flyway 全部可用）
cd backend-java && docker compose --profile app up -d --build --wait

# OpenAPI 路径数
curl -fsS http://localhost:8080/v3/api-docs | python -c "import json,sys;print(len(json.load(sys.stdin)['paths']))"
```

> 注意：若论文只改 5.2.1 而不改 5.2.3，5.2.3 仍会保留 FastAPI 的表述，出现前后矛盾；请与 §1.2 一起替换。

---

### 1.2 5.2.3 数据流

**现稿位置**：第 87–91 行。

**现稿关键句**：

> 勘探线剖面和虚拟钻孔查询调用后端分析接口。……分析结果以输入内容为缓存键，端点、钻孔记录或模型版本变化时键随之改变，避免旧结果被新数据误用。

**改成什么**：数据流主体改为 Java 接口；保留“真实工程坐标”和“缓存键”两条约定，并按 W4-04 已交付状态描述命中、降级与版本隔离，不再写“尚未启用”。

替换段落：

> 浏览数据流以项目与模型版本为起点。前端先读取 `GET /api/v1/projects/{p}/versions/{v}/assets` 取得 8 个对象的编码、层序、颜色与文件哈希，再按 `GET /api/v1/projects/{p}/versions/{v}/assets/{a}/file?variant=render` 携带 JWT 下载逐层渲染 GLB；`StratumModelLoader` 用 `GLTFLoader.parse` 解析后建立独立材质、边缘线与业务元数据，并按版本 `displayZScale=20` 在场景根节点做竖向显示放大。合并模型用于整体浏览，逐层模型用于单层显隐、透明度调整与对象级属性查询。图层状态、竖向倍率与相机位姿保存在剖面书签中，重新打开项目时可恢复到同一视图。
>
> 三维裁剪、两点测距与顶点位移显示由浏览器端完成。勘探线剖面、走廊钻孔与虚拟钻孔调用 Java 分析接口：前端提交工程坐标与 `modelVersionId`，服务端从 MinIO 读取该版本的逐层闭合壳或钻孔快照，返回剖面轮廓环、走廊投影或 IDW 层段。剖面响应同时给出 `vertices`（全精度 `[s,z]`，供计算与绘制）与 `verticesRounded`（两位小数，供论文核验），并内嵌同一平面的走廊结果；前端用同一份环数据绘制三维填充面与二维 ECharts 剖面。走廊与虚拟孔接口分别返回 `CorridorResult` 与 `VirtualBoreholeResult`，每口孔、每条层段都带 `sourceRef`，可以追溯到原钻孔记录。两条数据流共用同一坐标约定与同一份对象目录，剖面的里程零点、钻孔的投影位置与三维拾取点因此可以相互核对。
>
> 坐标约定保持不变：数据库与接口只使用项目 CRS 下的真实工程坐标，`displayZScale` 只是显示属性，不进入求交、面积、IDW 或缓存键。分析结果的缓存键为 `model_version_id + 有序(A,B) + corridorHalfWidthM + algorithmVersion`；任一输入或算法版本变化，键随之改变，版本发布/回滚不清缓存（键含版本，旧版本天然隔离）。W4-04 已交付：读取顺序为 Redis 热层 → `section_results` 冷层（仅剖面/走廊）→ 真实计算；Redis 不可用时静默降级直算；同键并发在单 JVM 内单飞；虚拟孔只走 Redis（无 `section_results` 对应列）。

**证据路径**：

| 内容 | 证据 |
|---|---|
| 资产清单与 GLB 下载、`GLTFLoader.parse`、20× | `docs/java-backend/W6_ASSETS_BINDING.md` §1–§3 |
| 剖面/走廊/虚拟孔 DTO 与真实坐标 | `docs/java-backend/W4-ACCEPTANCE.md` §3；`backend-java/README.md` §6.9 |
| 全精度 + 两位小数双口径 | `docs/java-backend/W4-ACCEPTANCE.md` §8；`W4-05_BROWSER_EVIDENCE.md` §4 |
| 缓存键、命中/降级/版本隔离 | `docs/java-backend/W4-04_CACHE.md` §1–§3；`W7-02_ASYNC_SSE.md` §1–§3 |
| 三维/二维共用同一份环 | `docs/java-backend/W4-05_BROWSER_EVIDENCE.md` §8.2；`W6_ASSETS_BINDING.md` §2 |

**复跑命令**：

```bash
# 剖面：8 对象 / 27 环 / 12800.00 m / 1041.00–1293.34 m
curl -s -X POST http://localhost:8080/api/v1/projects/7/analysis/section \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"modelVersionId":"7","a":{"x":37421672.485,"y":4300144.085},"b":{"x":37434472.485,"y":4300144.085},"corridorHalfWidthM":300}'

# 资产与三维加载（前端 java 模式）
cd GeoMine3D && npm run dev:java -- --port 5178 --strictPort
node tools/verify-java-assets.mjs
```

---

### 1.3 5.4.1 表 5-3（模型接入与功能运行记录）

**现稿位置**：第 182–200 行。现稿写“项目库使用SQLite承载项目、资产、钻孔与场景书签（后端默认配置为MySQL 8，两者共用同一SQLAlchemy模型与接口层）”，表 5-3 的第 1、3、4、7 行证据来自 Python 版。

**改成什么**：

1. 运行环境句改为 MySQL 8 + Flyway（Docker Compose），不再写 SQLite；
2. 第 1、3、4、7 行换成 Java 导入/分析/浏览器证据；
3. 第 2 行“工程对象同场集成”**保留旧包证据**：Java 首版只导入 8 个地质对象，未导入 `roadways.glb` / `working_faces.glb`，不能写成 Java 已验证；
4. 第 5、6、8 行保留源码核对或旧包证据，并标注边界；
5. 新增“用户认证/权限/审计”“剖面书签”“OpenAPI/交付”三行，体现 Java 版的工程化证据。

替换开头段：

> 本次核验在 Windows 桌面环境完成，前后端服务在本机启动；项目库使用 MySQL 8（Docker Compose，Flyway V1/V2 建库），模型文件写入 MinIO 内容寻址桶，Redis 用于 W4-04 分析缓存与健康探针；W7-02 任务状态在 MySQL 的 `import_runs`。系统截图按 1920 × 1080 导出。正式交付包通过 Java 导入接口注册 8 个对象并发布为 READY 版本，工程对象按既有配准记录叠加，B—B′ 剖面由 Java 原生求交与钻孔投影生成。表 5-3 汇总各核验项的输入、方式与结果；标注“旧包证据”的行只对应 2026 年 10 月旧标签基线包，不随 Java 版切换。

替换表 5-3：

| 核验项 | 模型版本与输入 | 核验方式 | 核验结果或实现输出 | 证据来源 |
|---|---|---|---|---|
| 融合模型接入与分层显示 | 12-04 正式包 35 文件 / 104,316,645 bytes；8 个对象 | Java `POST package-imports` → `POST publish`；浏览器读取资产并下载 8 个 render GLB | 8 个对象按目录层序与配色显示，`displayZScale=20`；8/8 GLB 解析成功，合计 114,683 三角形 | `W2-ACCEPTANCE.md` §4；`W6_ASSETS_BINDING.md` §2；`captures/w6-assets-*` |
| 工程对象同场集成（旧包证据） | `roadways.glb`、`working_faces.glb`；垂向平移 0.3215 m | 旧包与煤3-1同场叠置 | 巷道 901.00～1175.53 m、工作面 1048.35～1172.38 m 与煤层同场可辨 | 论文现稿 5.1.1；`engineering_alignment.json`；**Java 首版未导入这两类资产，待核** |
| B—B′三维剖切 | 端点 A、B，局部 `Y=0`，`modelVersionId` 固定 | 浏览器剖面工具 + 单平面裁剪（8 层模型已加载） | 切面位于 `Y=0`，保留侧与二维图一致；填充面嵌入 8 层模型 | `W4-05_BROWSER_EVIDENCE.md` §8；`W6_ASSETS_BINDING.md` §3（`w6-assets-fill-embedded.png`） |
| B—B′二维剖面 | 同一端点，走廊半宽 300 m | Java 剖面接口 + ECharts | 8 个对象、27 个环、12 口实测孔；里程 0～12800.00 m，标高 1041.00～1293.34 m；净面积 2,262,880.18 m² | `W4-ACCEPTANCE.md` §3.1、§5；`W4-05_BROWSER_EVIDENCE.md` §4；`captures/w7-live-e2e-run.txt` |
| 轴向剖切 | 场景包围盒与裁剪平面 | 源码核对（前端仍是 TS） | 沿 X、Y、Z 单侧裁剪，辅助面随位置更新 | `ClipTool.ts`；Java 服务不参与 |
| 两点空间测距 | 场景对象表面拾取两点 | 源码核对 + BVH 性能实测 + 浏览器工程坐标读数 | 按两点工程坐标计算欧氏距离并标注；BVH 后单次拾取 P50 0.835 ms，命中点零差；视口读数面板显示端点 X/Y/Z 与工程距离（式 5-2），java/fixture 两种模式可用 | `MeasureTool.ts`；`docs/F2_BVH拾取加速实测.md` §4.2；`FIG5_MEASURE_VIRTUAL_BOREHOLE.md`；`captures/fig5-5-*` |
| 虚拟钻孔查询 | B—B′中点，12 口孔，邻孔上限 8 | Java 接口（真实 HTTP）+ 浏览器面板/ECharts | 选中 8 孔，最近 J707 186.95 m；煤3-1 顶/底/厚 104.80 / 108.04 / 3.23 m；20 层段厚度柱状图与逐段 `sourceRef` 可追溯 | `W4-ACCEPTANCE.md` §3.3；`W4-05_BROWSER_EVIDENCE.md` §6；`FIG5_MEASURE_VIRTUAL_BOREHOLE.md`；`captures/fig5-7-*` |
| 沉陷位移对比（旧包证据） | 旧 14 层基线包及配套模拟位移场 | 旧版浏览器记录 | 14 个 GLB 与位移索引匹配，共 369,775 个顶点；最大竖向沉降 3.199 m、最大水平位移 0.896 m | 论文现稿 5.3.5；`settlement_assets_check.json`；**正式包未绑定，GPU 着色未实现** |
| 运行环境与持久化 | MySQL 8 + Flyway V1/V2 + MinIO + Redis | Docker 干净环境 | 24 s 起全栈，应用 5.226 s 启动，readiness 200，schema v2 | `W7-ACCEPTANCE.md` §1 |
| 用户认证、权限与审计 | JWT 24 h；ADMIN/EDITOR/VIEWER | API 契约测试 + 浏览器 E2E | VIEWER 写书签 403、读他人 404；ADMIN 可审计读取；导入/发布/回滚有审计 | `W2-ACCEPTANCE.md` §3；`W6_E2E_EVIDENCE.md` §3.4；`backend-java/README.md` §7 |
| 剖面书签 | Java 书签 CRUD，固定 `modelVersionId` | 浏览器保存/恢复/整页重载 | 相机最大差 1.69e-9；端点/保留侧/倍率/图层一致；跨用户隔离 | `W6_E2E_EVIDENCE.md` §2–§3；`captures/w6-*.png` |
| OpenAPI 与交付 | 25 条业务路径 | `/v3/api-docs` + 文档测试 | 25 paths；每个操作声明 4xx/5xx、`ApiError`/`ErrorDetail`、`X-Trace-Id` | `backend-java/README.md` §6.8/§9；`OpenApiDocumentationTest` |

**逐行改动说明**：

| 原行 | 处理 |
|---|---|
| 融合模型接入与分层显示 | 证据从 Python 导入换成 Java 导入 + 资产 API；数字用 35 文件 / 104 MB / 8 对象 / 20× |
| 工程对象同场集成 | 不改数字，标注“旧包证据、Java 未导入”，避免把旧包图说成 Java 版 |
| B—B′三维剖切 | 证据换成 Java 浏览器同线 + 8 层模型嵌入填充面 |
| B—B′二维剖面 | 证据换成 Java 响应；保留 8/27/12800.00/1041.00–1293.34 |
| 轴向剖切 | 保留 `ClipTool.ts` 源码核对；说明前端仍是 TS |
| 两点空间测距 | 保留 `MeasureTool.ts`，补 BVH 实测；明确工程坐标读数未做 |
| 虚拟钻孔查询 | 证据换成 `W4-ACCEPTANCE.md` §3.3 / `W4-05` §6 + 浏览器面板；数字不变 |
| 沉陷位移对比 | 保留旧包证据；标注正式包未绑定、GPU 着色未实现 |
| 运行环境与持久化 | SQLite → MySQL 8 / Flyway；证据换 `W7-ACCEPTANCE.md` §1 |
| 新增三行 | 认证/权限/审计、书签、OpenAPI；对应 W6/W7 证据 |

> 与 §6.2 原建议的差异：§6.2 写“SQLite 改为‘核验环境 SQLite，正式配置 MySQL 8’”。Java 版的核验环境本身即 MySQL 8（W2 实机、W4 实机、W7 Docker 均为 MySQL 8；测试用 Testcontainers MySQL），SQLite 只属于 Python 版。为避免把 Python 运行环境写进 Java 版，本文按证据写 **MySQL 8 + Flyway**，不再保留 SQLite 句。

**复跑命令**：

```bash
# Java 全量测试（220 用例，3 个需外部冻结输入的 Golden 用例按假设跳过；以最新 `mvn test` 为准）
cd backend-java && mvn test

# 实机主链：导入→发布→剖面→走廊→虚拟孔→书签
python backend-java/tools/e2e/main_chain.py --base-url http://localhost:8080 --bench --iterations 30

# 书签 E2E（前端 java 模式 + Java 后端）
node tools/verify-w6-e2e.mjs
```

---

### 1.4 5.5 本章小结

**现稿位置**：第 222–228 行。

**现稿关键句**：

> 系统以Vue 3与Three.js构建场景，以FastAPI与trimesh完成后端计算，浏览与分析共用同一份对象目录与坐标约定。

**改成什么**：只替换技术栈句，保留 5.5 已有的硬指标与钻孔对照；煤3-1 顶板读数要标注“按论文现稿取点口径保留，未纳入 Java Golden”。

替换第一段：

> 本章把第 4 章的融合模型接入 GeoMine3D，完成了地质对象与井巷、工作面、钻孔的统一配准和浏览器端集成。正式包以 `catalog.json` 组织 8 个对象，按渲染、闭合壳与体网格三条几何轨分别服务于显示、求交与离线复核；工程坐标经一次平移、轴向映射与竖向倍率变换进入场景，井巷与工作面按 0.3215 m 的垂向平移记录与煤层对齐。系统以 Vue 3 与 Three.js 构建场景，以 Java 21 / Spring Boot 3 与 Java 原生几何计算完成后端服务，浏览与分析共用同一份对象目录与坐标约定；Python/trimesh 仅作为离线 Golden 参照，不再作为运行系统的技术栈。剖面书签可在重新打开项目时恢复端点、保留侧、倍率、图层与相机位姿。

替换第二段（保留原有功能描述，补 Java 侧能力）：

> 三维剖切显示指定平面一侧的地质对象，两点测距可在真实比例下读取空间直线距离。勘探线剖切平面与 8 个对象的闭合壳求交得到 27 个轮廓环，按沿线里程与真实标高绘制，并叠加走廊内 12 口实测钻孔的投影；Java 服务同时返回全精度环与两位小数环，三维填充面与二维剖面使用同一份数据。B—B′ 中点的虚拟钻孔由 Java IDW 计算得到煤3-1 的顶底埋深估计，结果可追溯到具体钻孔层段。旧 14 层基线包上的模拟位移场演示了按顶点变形和位移量着色。

替换第三段中的技术口径：

> B—B′ 剖面作为主案例给出了可复核的结果。剖面长 12800.00 m，煤3-1 顶板自西向东由 1078.70 m 升至 1171.06 m（该读数按论文现稿取点口径保留，未纳入 Java Golden，见 Q09），剖面处截面积合计 2,262,880.18 m²，与同平面 VTU 切片的相对差值为 $-3.17\times10^{-6}$。……

**证据路径**：

| 内容 | 证据 |
|---|---|
| Java 技术栈与主链 | `backend-java/README.md` §1、§4.1 |
| 8/27/12800.00/2,262,880.18/−3.167e-6 | `W4-ACCEPTANCE.md` §5；`W3_ACCEPTANCE_REPORT.md`；`captures/w7-live-e2e-run.txt` |
| 书签恢复 | `W6_E2E_EVIDENCE.md` §2.5、§2.6 |
| 煤3-1 顶板读数未入 Golden | `W4-05_BROWSER_EVIDENCE.md` §7（G5 说明）；`BREAKDOWN.md` §3.5（Q09） |

**复跑命令**：

```bash
cd backend-java && mvn test
python backend-java/tools/e2e/main_chain.py --base-url http://localhost:8080 --bench --iterations 30
```

---

### 1.5 图 5-3、摘要、绪论与第六章

#### 1.5.1 图 5-3

**现稿位置**：第 47 行，`figures/chapter05_geomine3d_architecture_20261204/fig5_03_geomine3d_architecture.png`。

**改成什么**：按本文 §2 的 Mermaid 重画，导出 SVG + 600 dpi PNG；图注改为“GeoMine3D Java 服务版总体架构及主要数据流”。图中必须体现：

- 浏览器端复用 Three.js 引擎，新增剖面填充面、BVH 拾取、剖面线/书签；
- 后端为 Spring Boot 3 / Java 21，分 `api / domain / geometry / infra` 四层；
- MySQL 8 存元数据与任务状态，MinIO 存内容寻址 GLB，Redis 承担 W4-04 分析缓存与健康探针；
- 分析接口返回的 `(s,z)` 环同时供三维填充面与二维 ECharts 使用；
- Python/FastAPI 不再出现在运行架构中，只在图外注“离线 Golden 参照”。

**证据路径**：本文 §2；`backend-java/README.md` §4.1；`W4-05_BROWSER_EVIDENCE.md` §8；`W6_ASSETS_BINDING.md` §1。

**出图建议**：Mermaid CLI `mmdc -i fig5_03.mmd -o fig5_03.svg -t neutral -b white`，再用 Inkscape/Illustrator 导出 600 dpi PNG；或按同一结构在 draw.io 重绘。目标路径建议 `E:/thesis/thesis_writing/figures/chapter05_geomine3d_architecture_java_20261210/fig5_03_java_architecture.svg`。**当前状态：待出图**（仓库内只有旧 FastAPI 架构 PNG）。

#### 1.5.2 摘要

**现状**：`E:/thesis/thesis_writing` 下没有独立的摘要 Markdown 文件（`chapter01.md`–`chapter06.md`、`exports/` 中均未检索到“摘要”正文）。因此无法逐字引用原句，以下给“按语义替换”的建议句；原摘要若只写“B/S 原型”而不含 FastAPI/trimesh，可不改。

**若摘要含“FastAPI/trimesh/Python 后端”**，替换为：

> 系统采用 Vue 3 + Three.js 构建浏览器端三维场景，后端采用 Java 21 + Spring Boot 3，以 Java 原生实现闭合壳与竖直平面求交、拼环、孔洞扣除、走廊钻孔投影与 IDW 虚拟钻孔；模型文件按 SHA-256 内容寻址存入 MinIO，业务元数据由 MySQL 8 持久化，Flyway 管理库结构。

**若摘要只写“设计了基于 B/S 架构的三维地质可视化原型”**，建议补一句：

> 其中剖面与钻孔分析由 Java 服务原生计算，浏览器端与二维图表共用同一份剖面环数据。

**证据路径**：`backend-java/README.md` §1；`W4-ACCEPTANCE.md` §3；`W3_ACCEPTANCE_REPORT.md`。**状态：原文位置待核**（仓库内无摘要文件）。

#### 1.5.3 绪论

**现状**：检索 `chapter01.md` 未出现 `FastAPI`、`trimesh`、`SQLAlchemy` 或 `NumPy`，因此绪论**没有必须修改的技术栈句**。若投稿版绪论另有“原型采用 Python 后端”一类表述，按 1.5.2 的同一口径替换。

**证据路径**：`E:/thesis/thesis_writing/chapter01.md`（全文检索无上述关键词）。**状态：无需改（待核投稿版是否另有段落）**。

#### 1.5.4 第六章

**现稿位置**：`chapter06.md` 第 13 行、第 32 行。

第 13 行现稿：

> GeoMine3D原型在统一坐标框架下组织地层模型、钻孔、井巷和工作面，既有旧标签基线包的系统核验支持模型加载、层级控制、剖切与炸开、对象选择和钻孔柱状图联动。第5章的浏览器截图和89～120帧/秒等历史性能只归属该旧包；第4章五单元三类岩性正式包已完成离线导出、体积、读回和分析壳检查，尚未在该浏览器原型中完成逐项运行核验。

替换为：

> GeoMine3D 的 Java 服务版在统一坐标框架下组织 8 个融合对象、走廊钻孔与剖面书签；正式包经 Java 导入、发布后，B—B′ 剖面由 Java 原生求交返回 8 个对象、27 个环，浏览器端完成三维填充面与二维剖面同线显示（W4-05、W6）。旧 14 层基线包的 89～120 帧/秒等历史性能仍只归属旧包；第 4 章正式包的离线导出、体积、读回与分析壳检查结果继续有效，分析壳的非流形边仍按第 3、4 章口径保留。

第 32 行现稿（结论第 4 条）：

> （4）GeoMine3D原型实现了煤矿地质成果与工程对象的场景集成。旧标签基线包的历史浏览器证据支持分层显隐、三轴剖切、炸开、钻孔属性与柱状图联动以及模拟沉陷对比（表5-3）。182孔加载及89～120帧/秒属于该旧包的运行记录。五单元三类岩性正式包已通过离线导出、体积、读回和分析壳检查；分析壳仍存在非流形边，浏览器部署与运行性能仍需在目标环境验证。

替换为：

> （4）GeoMine3D 的 Java 服务版实现了正式融合包的导入、版本发布与浏览器场景集成。正式包 8 个对象按目录层序加载，B—B′ 剖面返回 8 个对象、27 个环，走廊 ±300 m 内 12 口孔、268 条层段可追溯，虚拟钻孔在中点给出煤3-1 顶/底/厚 104.80 / 108.04 / 3.23 m；剖面书签可恢复端点、保留侧、倍率、图层与相机位姿（表5-3）。旧 14 层基线包的 182 孔加载与 89～120 帧/秒仍属旧包记录；分析壳的非流形边仍按第 3、4 章口径保留，并发吞吐与目标环境性能仍需专项测试。

**证据路径**：`W4-ACCEPTANCE.md` §3；`W4-05_BROWSER_EVIDENCE.md` §4–§8；`W6_E2E_EVIDENCE.md` §2；`W7-PERFORMANCE.md` §5（性能边界）。**复跑命令**：同 §1.3。

---

### 1.6 5.2.2 “渲染轨保留内部棱柱壁”按包修正

**现稿位置**：第 64 行。

**现稿关键句**：

> 逐层渲染GLB与合并渲染GLB保留相邻广义三棱柱之间的内部棱柱壁，剖切后呈连续柱状结构，用于场景显示；逐层闭合分析壳GLB只含各对象的外表面，用于与剖切平面求交；逐层VTU保存真实比例的体网格……

**改成什么**：12-04 正式包的逐层渲染 GLB 与逐层闭合壳 GLB **逐字节相同**，导入时 8/8 返回 `shared_geometry=true`，两种用途共用同一 MinIO 对象；因此不能再用“渲染轨保留内部棱柱壁、壳轨只含外表面”描述该包。该描述只适用于早期旧包（如 2026-10 的 14 层基线包）。

替换段落：

> 交付包对同一批对象登记渲染与闭合壳两种用途。对 12-04 正式包，逐层渲染 GLB 与逐层闭合壳 GLB 逐字节相同：导入时 8 个对象全部返回 `shared_geometry=true`，系统按同一 SHA-256 登记为 render/shell 两种用途并共用同一 MinIO 内容寻址对象。因此本包不存在“渲染轨保留内部棱柱壁、壳轨只含外表面”的差异；该差异只适用于早期旧包（如 2026 年 10 月的 14 层基线包）。正式包的显示与求交使用同一份逐层 GLB，区别仅在用途登记，不在字节内容。逐层 VTU 保存真实比例的体网格，只用于离线切片、面积与体积复核，不进入生产导入。

**证据路径**：

| 内容 | 证据 |
|---|---|
| 8/8 `sharedGeometry=true` | `W2-ACCEPTANCE.md` §4.2；`W4-ACCEPTANCE.md` §2（9 条 warning：8 条 shared_geometry + 1 条 VTU/z20/合并场景） |
| 资产清单逐项 `sharedGeometry=true` | `W4-05_BROWSER_EVIDENCE.md` §3.2 |
| 导入代码的 shared_geometry 提示 | `backend-java/src/main/java/com/geomine3d/domain/packageimport/PackageImportService.java`（`shared_geometry=true` 警告） |
| 旧包双轨差异描述 | 论文现稿 5.2.2；旧 14 层基线包记录 |

**复跑命令**：

```bash
python backend-java/scripts/demo_w2_1204_import.py \
  --base-url http://localhost:8080 \
  --package backend-java/src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid \
  --snapshot backend-java/src/test/resources/boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json
# 期望：assets: 8（全部 sharedGeometry=True）；warnings: 8 条 shared_geometry + 1 条未消费辅助文件
```

---

## 2. 图 5-3 新架构图（Mermaid 可渲染 + 文字说明）

### 2.1 Mermaid 源

```mermaid
flowchart TB
  subgraph B["浏览器端（Vue 3 + TypeScript）"]
    UI["页面 / 资源树 / 工具面板"]
    PINIA["Pinia：选择、剖面、图层、书签状态"]
    ECHARTS["ECharts：二维剖面 / 钻孔柱状图"]
    subgraph T["Three.js 场景引擎（复用 GeoMine3D/src/three）"]
      SCENE["SceneManager / CameraManager / RenderManager"]
      LOADER["GLTFLoader + StratumModelLoader"]
      FILL["SectionFillManager（新增：剖面填充面）"]
      LINE["SectionLineManager（新增：剖面线 / 裁剪）"]
      BVH["BVH 拾取（新增：three-mesh-bvh）"]
      BOOK["书签恢复 / 3D-2D 联动（新增）"]
    end
  end

  subgraph J["Spring Boot 3（backend-java，Java 21）"]
    API["api：Controller / DTO 校验 / OpenAPI / JWT"]
    DOM["domain：项目、版本、资产、导入、分析、书签、审计"]
    GEO["geometry：GLB 解析、平面求交、拼环、孔洞、走廊投影、IDW、VTU 离线 QA"]
    INFRA["infra：MyBatis-Plus、MinIO、Flyway、traceId、健康检查"]
  end

  DB[("MySQL 8：项目 / 版本 / 资产 / 钻孔 / 书签 / 审计")]
  OBJ[("MinIO：sha256 内容寻址 GLB / 包清单 / 快照")]
  REDIS[("Redis 7：W4-04 分析缓存 / 健康探针")]

  B -->|"REST / JSON（JWT，X-Trace-Id）"| API
  API --> DOM
  DOM --> GEO
  DOM --> INFRA
  INFRA --> DB
  INFRA --> OBJ
  INFRA -->|"缓存 / 健康探针"| REDIS
  GEO -->|"SectionResult：8 对象 / 27 环 / 全精度 + 两位小数"| FILL
  GEO -->|"CorridorResult / VirtualBoreholeResult"| ECHARTS
  FILL --> ECHARTS
```

### 2.2 文字说明（可作 5.2.1 图后说明）

> 图 5-3 按“浏览器端—Java 服务端—数据资源”三层组织。浏览器端复用 GeoMine3D 既有 Three.js 引擎（场景、相机、渲染、GLTF 加载、图层与选择框架），新增剖面填充面、剖面线/裁剪、BVH 拾取与书签联动；二维剖面与柱状图由 ECharts 绘制。服务端为 Spring Boot 3（Java 21），按依赖方向分为 `api → domain → geometry` 与 `infra → domain`：`api` 只做鉴权、DTO 校验与响应映射；`domain` 编排项目、版本、资产、导入、分析与书签用例；`geometry` 自写最小 GLB 解析器并完成竖直平面求交、1e-4 m 端点键合、拼环、嵌套定向与孔洞扣除，走廊投影与 IDW 在分析用例中实现；`infra` 提供 MyBatis-Plus、MinIO、Flyway、JWT、traceId 与健康检查。MySQL 8 保存业务元数据与真实工程坐标，MinIO 按 SHA-256 内容寻址保存 GLB、包清单与钻孔快照，Redis 承担 W4-04 分析缓存与 readiness 健康探针；W7-02 任务状态由 MySQL 的 `import_runs` 持久化。剖面接口返回的 `(s,z)` 环同时供三维填充面与二维 ECharts 使用，保证两种视图看到的是同一组数字。Python/FastAPI 不在运行架构中，只作为离线 Golden 参照。

### 2.3 与旧图 5-3 的差异

| 项 | 旧图（FastAPI 版） | 新图（Java 版） |
|---|---|---|
| 接口服务 | FastAPI + SQLAlchemy | Spring Boot 3 + Spring Security/JJWT + MyBatis-Plus |
| 几何计算 | NumPy + trimesh（Python） | Java 原生 `geometry/section` + `domain/analysis`；JTS 只做二维包含判定 |
| 存储 | 关系库 + 文件目录 | MySQL 8 + Flyway + MinIO 内容寻址 |
| 缓存 | 未画/未实现 | W4-04 已交付：Redis 热层 + `section_results` 冷层 |
| 前端新增 | 无 | 剖面填充面、BVH、剖面线/书签、3D-2D 联动 |
| 证据 | Python 运行记录 | Java 导入/分析/浏览器同线（W2/W4/W6/W7） |

---

## 3. §6.4 截图清单与现状

> 说明：`docs/java-backend/captures/` 在 Java 分支当前只有 W7 证据；`w405-*`、`w6-assets-*`、`w6-*` 与 `docs/f3-captures/`、`docs/section-fill-captures/` 位于前端分支。合并后按下列路径引用；未合并前请在前端分支查看。
>
> **2026-12-10 前端回填**：图 5-5、图 5-7 已在前端分支 `xinao-seven/gemine3d-fig-ui` 完成读数 UI / 虚拟孔面板并重截；图 5-8 已在前端分支 `xinao-seven/gemine3d-f5-settlement-gpu` 完成 GPU 位移着色（F5）并重截。本节图片与 `FIG5_MEASURE_VIRTUAL_BOREHOLE.md`、`captures/fig5-browser-evidence.json`、`captures/fig5-8-browser-evidence.json` 均由 CDP 脚本 `tools/verify-fig5-measure-virtual.mjs` / `tools/verify-fig5-8-settlement-gpu.mjs` 产出。本文件是 `java-backend-integration` 同名文档的同步副本，仅追加本节与 §6/§7 的对应状态。

| 论文图 | §6.4 要求 | 现有 captures / 图 | 数据源 | 状态 |
|---|---|---|---|---|
| 图 5-5 两点测距 | BVH 改造后重截，标注端点与工程距离 | `docs/java-backend/captures/fig5-5-measure-engineering.png`（整页：测线、端点标记、工程坐标读数面板）、`fig5-5-measure-readout.png`（读数面板放大） | 前端 `MeasureTool.ts` + BVH；Java project 7 / version 7，8 层 GLB 已加载 | **已有**。读数面板逐端点给出 X/Y/Z 工程坐标与工程距离 D（式 5-2 口径，显示倍率不进入距离）；同一屏幕点用普通 `THREE.Raycaster` 复拾取，与 BVH 路径命中点零差（本轮 48/48 断言通过）。距离随点击点变化，本轮实测 8242.05 m |
| 图 5-7 虚拟钻孔 | Java 接口结果 + 柱状图 | `docs/java-backend/captures/fig5-7-virtual-borehole-java.png`（整页）、`fig5-7-virtual-borehole-panel.png`（面板放大） | Java `virtual-borehole` 接口（W4-03），project 7 / version 7 | **已有**。取样点默认取剖面线中点（37428072.485, 4300144.085）；面板列出最近 8 邻孔及距离（J707 186.95 m）、煤3-1 顶/底/厚 104.80 / 108.04 / 3.23 m、`sqlite:`/`algorithm:` 追溯字段，并以 ECharts 绘制 20 个层段的厚度柱状图。浏览器真实 POST 已在 Network 域取证（HTTP 200） |
| 图 5-8 沉陷 | 旧 14 层包，GPU 着色前后对比 | `docs/java-backend/captures/fig5-8-settlement-cpu-before.png`（CPU 路径）、`fig5-8-settlement-gpu-after.png`（GPU 路径，同视角）、`fig5-8-settlement-gpu-panel.png`（沉陷工具箱面板放大）；旧图 `E:/thesis/thesis_writing/figures/six_chapter_v1/chapter05/fig5_07_settlement_comparison.png` | 旧 14 层基线包（Python 交付包 project `c4450ed7-1bec-4ad9-a91a-9ae597870fd1`）+ `server/static/models/settlement/vertex_offsets.bin` | **已实现（历史演示）**。`SettlementManager.ts` 新增 GPU 路径：位移存 `DataTexture`（RGBA32F，2048 列折行），顶点着色器 `texture2D` 采样后加到 `transformed`，片元着色器按 \|dz\| 或 \|offset\| 映射色带；基线 `position` 完全不动，切换 t/夸大/着色模式只改 uniform。浏览器 37/37 断言通过，CPU/GPU 画布逐像素平均差 0.005 灰阶。**图注必须写“旧 14 层基线包历史演示”**；正式 12-04 融合包没有配套位移数组 |
| 新增：剖面填充面 | 与二维图并排，可作 5-6 补充/替换 | Java：`docs/java-backend/captures/w405-3d-section-fill-java.png`、`w405-3d-and-2d-java.png`、`w405-2d-profile-java.png`、`w6-assets-fill-embedded.png`、`w6-assets-fill-plane.png`、`w6-assets-2d-profile.png`、`w6-assets-models-3d.png`；夹具：`docs/section-fill-captures/section-fill-3d-bbprime.png`、`section-2d-profile-page.png`、`section-fill-3d-highlight-visibility.png` | Java 数据源（project 7 / version 7）或夹具 | **已有，可直接用**。推荐 `w6-assets-fill-embedded.png`（填充面嵌在 8 层模型中）或 `w405-3d-and-2d-java.png`（3D+2D 并排）；图注注明数据源与版本 |

补充说明：

- `w405-3d-section-fill-java.png` 是 `/workspace/local` 下“只有填充面、未叠加地层 GLB”的截图；`w6-assets-fill-embedded.png` 才是 8 层模型加载后的嵌入图。论文优先用后者。
- `w6-assets-fill-embedded.png` 的保留侧裁剪、8 对象/27 环/5,084 三角形与逐对象面积差 <0.3% 均有断言记录（`W6_ASSETS_BINDING.md` §2）。
- 图 5-5 的读数面板位于视口左上角，显示 `ENGINEERING READOUT`、P1/P2 的 X/Y/Z、`工程距离 D` 与基准（项目原点 / JAVA 版本原点 / 夹具原点）。无原点时会明确标注“场景局部坐标”，不会把 scene 距离冒充工程距离。
- 图 5-7 的前端实现为底部「虚拟钻孔」页签（`VirtualBoreholePanel.vue`）；fixture 模式没有 Java 虚拟孔数据源，面板显示说明而非伪造数据。复跑：`node tools/verify-fig5-measure-virtual.mjs`（前置 Java 18080 + `npm run dev:java -- --port 5178 --strictPort`）。详细断言见 `FIG5_MEASURE_VIRTUAL_BOREHOLE.md`。

### 3.1 图 5-8：GPU 沉陷位移着色（F5，2026-12-10）

**一句话**：同一份旧 14 层包、同一机位，`fig5-8-settlement-cpu-before.png` 是原来的 CPU 逐顶点改写，`fig5-8-settlement-gpu-after.png` 是 F5 的 GPU 路径；两张图的画布逐像素平均差仅 **0.005 灰阶**（最大 12，来自边缘抗锯齿），证明 GPU 路径复现了 CPU 路径的位移与色带。

**实现（`GeoMine3D/src/three/managers/SettlementManager.ts`）**

| 环节 | CPU 路径（保留，默认） | GPU 路径（F5） |
|---|---|---|
| 位移存储 | JS `Float32Array`（`offset`），每次 apply 写回 `geometry.position` | 每 mesh 一张 `THREE.DataTexture`（RGBA32F，`(dx,dy,dz,1)`，2048 列折行），常驻显存 |
| 顶点位移 | 逐顶点 `pos = base + k·offset`，然后 `needsUpdate` + 重算包围球 + refit BVH | 顶点着色器 `texture2D(uSettleOffsetMap, aSettleUv)`，`transformed += offset·(t·夸大)` |
| 着色 | 逐顶点写 `color` 属性，材质开 `vertexColors` | 片元着色器按 `vSettleDz` / `vSettleMagnitude` 归一化后映射 HSL 色带（0.62→0 色相，0.72 饱和，0.30→0.62 亮度） |
| 参数切换 | 遍历全部 369,775 个顶点重算 position/color | 只改 7 个 float uniform，不遍历顶点、不重传纹理 |
| 基线几何 | 被改写（离开时 `restoreBase` 还原） | **完全不动**；拾取/剖切/BVH 仍按基线表面 |
| 材质 | 直接改原材质 | `onBeforeCompile` 注入内建 Lambert；高亮临时替换材质后由 `syncGpuMaterials()` 补注入 |

**为什么用 `aSettleUv` 而不是 `gl_VertexID`**：three 的内建材质仍按 GLSL1 语法注入（`texture2D`），`gl_VertexID` 需要 GLSL3；为保证在 WebGL2/SwiftShader 与工程既有 `onBeforeCompile`（剖切等）上都能工作，给几何额外挂一个 `vec2` 采样坐标属性。顶点位置不变，只是多一个只读属性。

**uniform 口径（业主读代码时对照）**：`uSettleOffsetMap` 位移纹理；`uSettleTime` = t（0 沉陷前 / 1 沉陷后）；`uSettleExaggeration` 纯显示夸大；`uSettleDisplaceActive` 位移开关；`uSettleColorMode` 1=竖向位移、2=位移模长；`uSettleColorActive` 颜色开关；`uSettleMaxDz` / `uSettleMaxMag` 色带归一化参考（真实米制，夸大在分子分母抵消）。

**证据（`captures/fig5-8-browser-evidence.json`，37/37 断言通过）**

- 绑定：14 层 / 369,775 顶点；位移场最大沉降 3.1985573155389795 m（旧 14 层包）。
- GPU 资源：14 张位移纹理、387,072 像素、6,193,152 字节；14 个材质注入；纹理计数 5 → 19。
- 基线不动：t=0 基线 position 校验和 `-37518964.125`，切到 GPU 后仍为 `-37518964.125`（差 0.000e+0）；CPU t=1 时为 `-38428187.999`。
- 只改 uniform：位移模长着色（colorMode=2）切换不重传纹理。
- 着色器：无编译错误；CPU/GPU 画布逐像素 `meanAbs=0.005`、`changedPixelRatio=0.091%`。

**限制（论文/答辩要主动说明）**

1. GPU 路径的位移只存在于着色器，CPU 侧几何仍是基线，因此**拾取、测距、剖切、BVH 命中按未变形表面**；需要拾取一致时切回 CPU 路径（工具箱「渲染路径」）。
2. `DataTexture` 每顶点 16 字节，14 层约 6.2 MB；CPU 路径的 `offset` + `base` 仍是 2×12 字节/顶点。GPU 省的是**主线程逐帧写入**，不是全部内存。
3. 正式 12-04 融合包无配套位移数组，**不能**把这组截图写成正式包结果；图注统一写“旧 14 层基线包历史演示”。

**复跑**：见 §5 的 `node ../tools/verify-fig5-8-settlement-gpu.mjs`；前置为 Python 交付包后端（8000）+ `npm run dev -- --port 5173 --strictPort`，并已导入 `server/data`（脚本会自动找“锦界矿区三维地质项目”）。

---

## 4. 硬指标总表（数字—来源—复跑）

> 坐标均为项目 CRS 真实米制；`displayZScale=20` 只是显示属性。`P50/P95` 为单机顺序请求，按 Q07 不作发布闸门。

| # | 指标 | 证据值 | 来源文件（§） | 复跑命令 / 入口 | 状态 |
|---:|---|---|---|---|---|
| 1 | B—B′ 长度 | 12800.00 m（响应 `12800.0`） | `W4-ACCEPTANCE.md` §3.1；`captures/w7-live-e2e-run.txt` | `python backend-java/tools/e2e/main_chain.py --bench --iterations 30` | Java 已复现 |
| 2 | 对象数 / 环数 | 8 / 27；逐对象 1/2/8/7/5/2/1/1 | `W4-ACCEPTANCE.md` §3.1、§5；`W7-ACCEPTANCE.md` §2.1 | 同上；或 `AnalysisGoldenApiIT` | Java 已复现 |
| 3 | 标高范围 | 1041.00～1293.34 m | `W4-ACCEPTANCE.md` §3.1；`w7-live-report.json` | 同上 | Java 已复现 |
| 4 | 剖面净面积 | 2,262,880.18 m²（Java 全精度 2262880.1877499926） | `W4-ACCEPTANCE.md` §3.1、§5；`W3_ACCEPTANCE_REPORT.md` | 同上 | Java 已复现 |
| 5 | 逐对象面积相对差 | 最大 1.72e-8（阈值 ≤1e-6） | `W4-ACCEPTANCE.md` §5；`W4-05_BROWSER_EVIDENCE.md` §4 | `mvn -Dtest=AnalysisGoldenApiIT test`（真实包存在时） | Java 已复现 |
| 6 | 壳 / VTU 总面积 | 2,262,880.18 / 2,262,887.35 m² | `W3_ACCEPTANCE_REPORT.md`；`W4-05` §7 | `mvn -Dtest=VtuSliceGoldenTest test` | Java 已复现 |
| 7 | 壳 / VTU 相对差 | −3.167×10⁻⁶（论文写 −3.17×10⁻⁶） | `W3_ACCEPTANCE_REPORT.md`；`W4-05` §7 | 同上 | Java 已复现 |
| 8 | 走廊半宽 | ±300 m | `W4-ACCEPTANCE.md` §3.2 请求体 | `main_chain.py` | Java 已复现 |
| 9 | 走廊孔数 / 层段数 | 12 孔 / 268 段 | `W4-ACCEPTANCE.md` §3.2；`W7-ACCEPTANCE.md` §2.1 | 同上 | Java 已复现 |
| 10 | 绝对偏距范围 | 113.96～293.57 m（J807 最小、J1307 最大） | `W4-ACCEPTANCE.md` §3.2；`W4-05` §5 | 同上 | Java 已复现 |
| 11 | 虚拟孔邻孔数 | 8（`usedNeighbors=8`） | `W4-ACCEPTANCE.md` §3.3；`W4-05` §6 | `main_chain.py` | Java 已复现 |
| 12 | 最近孔 | J707，186.95 m | 同上 | 同上 | Java 已复现 |
| 13 | 煤3-1 顶/底/厚 | 104.80 / 108.04 / 3.23 m | 同上 | 同上 | Java 已复现 |
| 14 | 煤3-1 顶板西→东 | 1078.70 → 1171.06 m，增幅 92.36 m | 论文现稿 5.3.3、5.5；`BREAKDOWN.md` §3.5（Q09） | 无 Java Golden 复跑入口 | **待核**：按论文现稿取点口径保留，未纳入 Java Golden（`W4-05` §7） |
| 15 | 正式包规模 | 35 文件 / 104,316,645 bytes；8 对象 | `W7-PERFORMANCE.md` §2；`W4-05` §3.3 | `demo_w2_1204_import.py` | Java 已复现 |
| 16 | 导入耗时 | 3.50 s（另一次热环境 1.81 s） | `W7-PERFORMANCE.md` §4；`w7-live-report.json` | `main_chain.py` | Java 实测（单次，非分布） |
| 17 | 剖面 P50 / P95 | 142.1 / 205.6 ms（P99 243.6；payload 393,468 B） | `W7-PERFORMANCE.md` §4；`w7-live-e2e-run.txt` | `main_chain.py --bench --warmup 5 --iterations 30` | Java 实测（单机顺序） |
| 18 | 走廊 P50 / P95 | 48.1 / 50.8 ms（P99 51.6；payload 79,905 B） | 同上 | 同上 | Java 实测 |
| 19 | 虚拟孔 P50 / P95 | 48.1 / 51.7 ms（P99 51.9；payload 22,561 B） | 同上 | 同上 | Java 实测 |
| 20 | 顺序吞吐 | 剖面 6.55 req/s；走廊 20.69；虚拟孔 21.01 | `W7-PERFORMANCE.md` §4 | 同上 | Java 实测 |
| 21 | 测试总数 | 220 tests / 0 failures / 0 errors / 3 skipped（以最新 `mvn test` 为准） | `W4-04_CACHE.md` §6；`W7-02_ASYNC_SSE.md` §6；交付线 `mvn test` | `cd backend-java && mvn test` | 交付线实测；3 个 Golden 用例按假设跳过 |
| 22 | OpenAPI | 25 条业务路径；统一错误信封 | `backend-java/README.md` §6.8/§9；`OpenApiDocumentationTest` | `curl /v3/api-docs` | 交付线已复现 |
| 23 | Docker 启动 | 干净环境 24 s；应用启动 5.226 s；readiness 200 | `W7-ACCEPTANCE.md` §1.2 | `docker compose --profile app up -d --build --wait` | Java 实测（镜像层已缓存） |
| 24 | Flyway / 表 | V1/V2，13 张表，schema v2 | `W7-ACCEPTANCE.md` §1.2；`README.md` §5 | `mvn -Dtest=FlywayMigrationTest test` | Java 已复现 |
| 25 | 显示倍率 | `displayZScale=20`；不进入计算 | `W2-ACCEPTANCE.md` §4.2；`W4-ACCEPTANCE.md` §3.1 | `GET /versions/{v}` | Java 已复现 |
| 26 | 剖面响应体积 | 393,658 B（全精度修复后；修复前 179,696 B） | `W4-05` §4 | `curl` 剖面 | Java 已复现 |
| 27 | 前端 BVH 拾取 P50 | 57.82 → 0.84 ms（68.8×，约 69×） | `docs/F2_BVH拾取加速实测.md` §0、§3.1 | `node tools/bvh-benchmark/run.mjs --label uncapped` | 前端实测（1,104,036 三角形） |
| 28 | 前端 BVH P95 | 60.50 → 0.99 ms（61.1×） | 同上 | 同上 | 前端实测 |
| 29 | 测距一次完整测量 | 122.92 → 1.69 ms（72.9×） | `F2` §3.2 | 同上 | 前端实测 |
| 30 | 4× CPU 降频拾取 | 264.52 → 4.29 ms（61.7×） | `F2` §3.5 | `node tools/bvh-benchmark/run.mjs --rounds=1 --cpu-slowdown=4` | 前端实测（模拟，非真实低端机） |
| 31 | BVH 建树 / 内存 | 263.6 ms；库估算 37.26 MiB，显式 GC 后约 +9 MB | `F2` §3.4 | 同上 | 前端实测（口径见原文） |
| 32 | 填充面 | 8 对象 / 27 环 / 5,084 三角形；U04F3 孔洞面积误差 +0.02 m² | `W4-05` §4、§8；`W6_ASSETS_BINDING.md` §2 | `node tools/verify-java-assets.mjs` | 前端实测（Java 数据源） |
| 33 | 书签恢复相机差 | 最大 1.69e-9（W6 E2E）；1.54e-9（F3 夹具） | `W6_E2E_EVIDENCE.md` §2.5；`F3_LINKAGE_BOOKMARK.md` §3.2 | `node tools/verify-w6-e2e.mjs` | 前端实测 |
| 34 | 拖拽重算 | B 位移 2,624.09 m；issued=6 / applied=4 / aborted=2 / dropped=0 | `W6_E2E_EVIDENCE.md` §2.3 | 同上 | 前端实测（Java 后端） |
| 35 | 断言总数 | W4-05 38/38；W6 资产 44/44；W6 E2E 68/68；F1 夹具 33/33 | `W4-05_BROWSER_EVIDENCE.md` §0/§8.2；`W6_ASSETS_BINDING.md` §0/§2/§4；`W6_E2E_EVIDENCE.md` §0 | 对应 `tools/verify-*.mjs` | 前端实测 |
| 36 | 资产加载 | 8/8 render GLB，200，`model/gltf-binary`；合计 114,683 三角形 | `W6_ASSETS_BINDING.md` §2 | `node tools/verify-java-assets.mjs` | 前端实测 |

---

## 5. 复跑总清单

```bash
# ---------- 后端 ----------
cd backend-java

# 1) 全量测试（Testcontainers 需要 Docker；220 用例，3 个 Golden 按假设跳过；以最新 `mvn test` 为准）
mvn test

# 2) 干净环境一键起全栈（MySQL/Redis/MinIO/app，--wait 等 readiness）
docker compose --profile app up -d --build --wait

# 3) OpenAPI 25 路径
curl -fsS http://localhost:8080/v3/api-docs > /tmp/api-docs.json
python -c "import json;d=json.load(open('/tmp/api-docs.json'));print(d['info']['version'],len(d['paths']))"

# 4) 正式包导入 + 发布（新项目会得到新的 project/version ID）
python scripts/demo_w2_1204_import.py \
  --base-url http://localhost:8080 \
  --package backend-java/src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid \
  --snapshot src/test/resources/boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json

# 5) 实机主链 + 性能
python tools/e2e/main_chain.py \
  --base-url http://localhost:8080 \
  --bench --warmup 5 --iterations 30 \
  --out target/w7-live-report.json

# 6) Golden（真实包存在时才执行，否则 Assumptions 跳过）
mvn -q -Dtest=SectionGoldenTest \
  -Dgeomine3d.package=backend-java/src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid test
mvn -q -Dtest=VtuSliceGoldenTest test

# ---------- 前端（仓库根目录） ----------
# 构建与 dev server 分终端执行；dev server 需保持运行，验证脚本另开终端。
cd GeoMine3D && npm ci && npm run build

# Java 数据源模式（端口按现场避让；保持运行）
npm run dev:java -- --port 5178 --strictPort

# W4-05 浏览器同线 38 项
node ../tools/verify-w405-java-section.mjs

# W6 资产绑定 44 项
node ../tools/verify-java-assets.mjs

# W6 联动/书签 E2E 68 项（需 Java 后端与 EDITOR 账号）
node ../tools/verify-w6-e2e.mjs

# F1 夹具回归 33 项 / F3 联动书签
node ../tools/verify-section-fill.mjs
node ../tools/verify-f3-linkage-bookmark.mjs

# F2 BVH 实测
node ../tools/bvh-benchmark/run.mjs --label uncapped
node ../tools/bvh-benchmark/run.mjs --rounds=1 --cpu-slowdown=4 --label cpu4x

# F5 GPU 沉陷位移（图 5-8，37 项断言 + 前后截图）
# 前置：Python 交付包后端 8000（DATABASE_URL 指向已导入 server/data 的库）
#       + GeoMine3D `npm run dev -- --port 5173 --strictPort`
node ../tools/verify-fig5-8-settlement-gpu.mjs
```

> 说明：W4-05 / W6 脚本依赖 `VITE_JAVA_PROJECT_ID` / `VITE_JAVA_VERSION_ID` 与运行中的 Java 后端；重新导入后 ID 会变，需同步 `.env.java.local`。F2/F3 的夹具路径与 Java 模式不同，数字口径见各自文档。

---

## 6. 证据缺口与待核清单

| # | 缺口 / 待核项 | 影响 | 依据 | 建议 |
|---:|---|---|---|---|
| 1 | 测试口径曾出现 108/104/106 多个数 | 简历/论文数字口径 | 交付线实测 220（以最新 `mvn test` 为准）（`W4-04_CACHE.md` §6、`W7-02_ASYNC_SSE.md` §6）；W7 的 104、W6 的 106 均为旧基线 | 统一写 220（以最新 `mvn test` 为准）；3 个需外部冻结输入的 Golden 用例按假设跳过；后续以最新 `mvn test` 为准 |
| 2 | 图 5-5 测距截图缺失（**2026-12-10 已解决**） | 已补齐工程坐标读数 UI 与 BVH 后测距截图 | 前端分支 `xinao-seven/gemine3d-fig-ui`；`FIG5_MEASURE_VIRTUAL_BOREHOLE.md` | 用 `captures/fig5-5-measure-engineering.png`；复跑 `node tools/verify-fig5-measure-virtual.mjs` |
| 3 | 图 5-7 虚拟钻孔无前端 UI / 截图（**2026-12-10 已解决**） | 已新增 java 模式「虚拟钻孔」面板（8 邻孔 + 煤3-1 三项 + ECharts） | 前端分支 `xinao-seven/gemine3d-fig-ui`；`FIG5_MEASURE_VIRTUAL_BOREHOLE.md` | 用 `captures/fig5-7-virtual-borehole-*.png`；fixture 模式面板显示说明，不伪造 Java 数据 |
| 4 | 图 5-8 沉陷为旧 14 层包（**2026-12-10 GPU 版已实现**） | 图注仍须写“旧 14 层基线包历史演示”，不能写成正式 12-04 融合包结果 | 前端分支 `xinao-seven/gemine3d-f5-settlement-gpu`；`SettlementManager.ts` GPU 路径；`captures/fig5-8-*`、`fig5-8-browser-evidence.json` | 用 `fig5-8-settlement-cpu-before.png` / `fig5-8-settlement-gpu-after.png` 作前后对比；图注注明“旧 14 层基线包历史演示（GPU 着色）”；GPU 模式下拾取按基线几何，需在正文说明 |
| 5 | 图 5-3 新架构图尚未出图 | 论文仍用旧 FastAPI 图 | 本文 §2；`figures/chapter05_geomine3d_architecture_20261204/` | 用 Mermaid/draw.io 导出 SVG + 600 dpi PNG |
| 6 | Java 首版未导入 `roadways.glb` / `working_faces.glb` | 表 5-3 第 2 行不能写 Java 验证 | `W6_ASSETS_BINDING.md` §2（仅 8 个地质对象） | 保留旧包证据并标注；或后续补 Java 导入 |
| 7 | 煤3-1 顶板 1078.70→1171.06 未纳入 Java Golden | 5.5/第六章的数字归属 | `W4-05` §7；`BREAKDOWN.md` §3.5（Q09） | 保留“论文现稿取点口径”注；若要 Java 复现，需补取点规则与 Golden |
| 8 | JTS 角色表述需收敛 | README/BREAKDOWN 写“JTS 结点化+多边形构建”，实际 B—B′ 主路径为 `SectionChainLiteralPort`，JTS 主要用于 `contains`；`snapAndNode`/`polygonize` 当前未被调用 | `SectionGeometry.java`；`W3_GEOMETRY_SEMANTICS.md` | 论文/简历写“JTS 用于二维包含判定，三维求交自写，Golden 路径用 Python 直译拼链”，不要笼统写“JTS 完成全部拓扑” |
| 9 | 前端证据在独立分支 | 本 worktree 无 `docs/f3-captures`、`w405-*`、`w6-*` | 前端分支 `xinao-seven/gemine3d-integration` / `-w6-e2e` | 合并后复核路径；论文附图从合并后的 captures 取 |
| 10 | 摘要原文不在仓库 | 无法逐字引用/核对 | `E:/thesis/thesis_writing` 无摘要 Markdown | 找到投稿版摘要后按 §1.5.2 替换；仅“B/S 原型”句可不改 |
| 11 | `U04F2_MIN_REPRO.md` 与 `W3_GEOMETRY_SEMANTICS.md` 的“当前诊断”是中间态 | 若被误引会得出“Golden 未通过” | `U04F2_MIN_REPRO.md` 明写“尚未宣称 Golden 通过”；`W3_GEOMETRY_SEMANTICS.md` 的“当前实测诊断”记 L01 0 环；`W3_ACCEPTANCE_REPORT.md` 已 27 环通过 | 论文只引 `W3_ACCEPTANCE_REPORT.md` / `W4-ACCEPTANCE.md`，不引中间诊断 |
| 12 | 坐标服务（W6-02）未实现；W4-04 缓存与 W7-02 异步已交付 | 5.2.3/简历口径 | `README.md` §10.2；`W4-04_CACHE.md`；`W7-02_ASYNC_SSE.md` | 论文写 W4-04/W7-02 已交付、W6-02 未做；简历标清边界 |
| 13 | Python UUID 与 Java 数值 ID 无自动映射 | 论文跨文档引用只能靠哈希 | `README.md` §10.1；`W4-05` §3.3 | 论文用 catalog/包清单/快照哈希与版本原点引用，不写自增 ID |
| 14 | 性能为单机顺序请求 | 不能当并发上限 | `W7-PERFORMANCE.md` §5；Q07 | 图注/正文注明“单机顺序、非并发吞吐” |

---

## 7. 切换签收检查表

- [ ] 5.2.1 段落与表 5-2 已替换为 Java 技术栈（§1.1）
- [ ] 5.2.3 数据流已替换，缓存按 W4-04 已交付、异步导入/SSE 按 W7-02 已交付（§1.2）
- [ ] 5.4.1 开头段改为 MySQL 8 + Flyway；表 5-3 已按 §1.3 替换并标注旧包行
- [ ] 5.5 小结已去掉 FastAPI/trimesh；煤3-1 顶板读数已加“未入 Java Golden”注（§1.4）
- [ ] 图 5-3 已按 §2 重画并导出 SVG/600 dpi PNG
- [ ] 摘要/绪论/第六章按 §1.5 替换（摘要原文位置待核）
- [ ] 5.2.2 “渲染轨保留内部棱柱壁”已按 12-04 包修正（§1.6）
- [x] 图 5-5、5-7 已按 §3 补充（工程坐标读数 / 虚拟孔面板+柱状图）；图 5-8 已按 §3.1 补 GPU 前后对比截图（旧 14 层包历史演示）；新增填充面图已选定
- [ ] 硬指标表（§4）逐项与论文数字核对，220 测试口径统一（以最新 `mvn test` 为准）
- [ ] 证据缺口（§6）逐项有处理结论，未决项在正文标注“待核/未实现”
- [ ] 业主按《方案》§6.3 完成正式签收后，再锁定 Java 版正文
