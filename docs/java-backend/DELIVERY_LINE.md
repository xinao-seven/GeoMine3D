# GeoMine3D 交付线（DELIVERY LINE）

> 本文记录前端集成线与后端集成线交汇后的唯一交付分支、后续并入的 W8 文档线与
> F5 GPU 沉陷线、合并提交、冲突解法、全量验证结果、启动方式与已知限制。
> 验证日期：2026-12-10（本机时区 UTC+8）。
> 本文档与当次验证证据在合并提交之后单独提交，最终 HEAD 以
> `git log -1 --oneline xinao-seven/gemine3d-delivery` 为准。

---

## 1. 分支与提交

| 项目 | 值 |
|---|---|
| 交付分支 | `xinao-seven/gemine3d-delivery`（本地分支，未 push） |
| 交付线起点（前端线 HEAD） | `d549f8f` feat(fig5): 测距工程坐标读数与虚拟钻孔面板（图 5-5/5-7） |
| 被合并分支（后端线 HEAD） | `f9c02b8` Merge branch 'xinao-seven/java-backend-cache-async' into xinao-seven/java-backend-integration |
| 合并基点 | `8d8a6fbe`（main：远程控制桥 + 沉陷图例） |
| **合并提交** | **`f0f92ab`** merge: 合并 java-backend-integration，形成 GeoMine3D 交付线 |
| 合并方式 | `git merge --no-ff xinao-seven/java-backend-integration`（保留两条线的历史） |
| 后续并入：W8 文档线 | `47167dd`（W8 测试口径 104→143、Redis/MySQL 任务状态、OpenAPI 25 paths）→ 合并提交 `1f97524` |
| 后续并入：F5 沉陷 GPU | `e3d1ef4`（GPU 位移着色、CPU/GPU 双路径、图 5-8）→ 合并提交 `4749bc7`（父 `1b746f1` + `e3d1ef4`） |
| 最终 HEAD | 本文档提交（`git log -1`），代码状态 = `4749bc7` |

合并范围：相对前端线 HEAD 共 **518 个文件、+94,837 / −5,982**；其中
`backend-java/` 273 个文件、`docs/java-backend/` 35 个文件，另有后端线带来的
`backend/`（Python）、`server/static` 模型包更新、根目录启动脚本与 CI 配置。
前端侧同时带入后端线已完成的 P0/P1/P2 工作台能力（统计概览、边界/等高线/底图、
地层 LOD、双轨几何、项目中心导入交付包等）。

---

## 2. 冲突清单与解法

`git merge` 报告 6 个内容冲突 + 1 个 add/add 冲突，其余 11 个双方都改过的文件
由 Git 自动合并（`SceneToolbox.vue`、`api/workspace.ts`、`sceneStore.ts`、
`SceneManager.ts`、`remoteControl.ts`、`DropLoader.ts`、`SelectionManager.ts`、
`ClipTool.ts`、`MeasureTool.ts`、`types/scene.ts`、`ProjectCenterView.vue`、
`vite.config.ts` 等），自动合并结果以 `npm run build`（vue-tsc）复核。

| # | 文件 | 冲突性质 | 解法 |
|---:|---|---|---|
| 1 | `GeoMine3D/src/stores/workspaceStore.ts` | 同一行 `WorkspaceDock` 联合类型 | 取并集：`overview \| borehole \| section \| virtual \| records \| volume \| table \| performance`。前端线的剖面填充/虚拟钻孔与后端线的测量标注/体积储量页签都要保留 |
| 2 | `GeoMine3D/src/components/workspace/AnalysisDock.vue` | 顶部 import / store 解构 / tabs 行 | 合并两侧依赖（`SectionProfileChart`、`VirtualBoreholePanel`、`echarts`、`useRoute`、`workspaceApi`、`annotations/coordinateOrigin/verticalScale/stratumVolumes/volumeComputing`）；页签按“概览→钻孔→剖面填充→虚拟钻孔→测量与标注→体积与储量→属性表→性能”排列；模板区（概览统计、records/volume 面板、section/virtual 面板）由 Git 自动合并，构建通过 |
| 3 | `GeoMine3D/src/components/workspace/ResourceExplorer.vue` | ① `subtitle()` 分支；② 文件尾部函数定义 | ① Java 资产副标题（code/层序/文件名）与双轨几何注释并存；② 保留前端线的 `loadJavaResources()`/`toJavaAssetRecord()`，删除被双轨模板取代的 `loadModel/modelStatus/removeModel`；把后端线的 `loadModelVariant()` 改为 Java 感知：java 模式走 `javaAssetFileUrl()` + `model.javaAsset`（Bearer 下载），Python 交付包仍走 `workspaceApi.modelFileUrl(id, variant)`。这样“含壁/空心壳”双轨 UI 与 Java 资产面板共用一条加载入口 |
| 4 | `GeoMine3D/src/three/loaders/StratumModelLoader.ts` | 前端线已把 `load()` 重构为 `load()/loadFromArrayBuffer()/decorate()`，后端线仍在旧的单体 `load()` 内加空心壳逻辑 | 保留重构结构（Java 资产 `GLTFLoader.parse` 路径必需），把后端线的空心壳命名（`geometry_variant === 'shell'` → 图层名追加“（空心壳）”）并入 `decorate()`；材质不透明度采用后端线的 `1` |
| 5 | `GeoMine3D/src/components/three/SceneCanvas.vue` | ① import/store 块；② `loadStratumModel()` catch 分支；③ 样式 `.measure-readout`（前端线）与 `.measure-chip`（后端线）错位 | ① 两侧 import（section/virtual/bookmark store + `SCENE_BACKGROUND_DEFAULT`/`SceneSnapshot`）与 store 共存；② 保留后端线 `lodController?.register(model, object)`，同时保留前端线“Java 资产失败不得用占位盒冒充”的 `throw`；③ 保留图 5-5 的 `.measure-readout` 样式，删除已无模板引用的 `.measure-chip` 规则 |
| 6 | `GeoMine3D/src/views/GeoWorkspaceView.vue` | import / store 解构行 | 合并两侧依赖：`SceneRecord`、`SectionProfileResponse`、`useBoreholeStore`、`SceneSnapshot`、`boreholeLayerColor`、`BoreholeLayer`、`cursorCoordinate` 与 `useBookmarkStore()` 并存 |
| 7 | `docs/java-backend/W8_THESIS_SWITCH.md` | add/add（两条线各自新增同名文档） | **按任务约定取前端 fig-ui 副本**（`git checkout --ours`）。该副本含 2026-12-10 更新的图 5-5/5-7 段落与证据路径；后端线旧副本中“工程坐标读数未实现 / 虚拟钻孔无 UI”的表述已被前端实现取代，不再保留 |

> 说明：除 W8 外其余文档没有冲突；`docs/java-backend/FIG5_MEASURE_VIRTUAL_BOREHOLE.md`、
> `W4-05_BROWSER_EVIDENCE.md`、`W6_ASSETS_BINDING.md` 只存在于前端线，
> `W1–W8_*`、`W4-04_CACHE.md`、`W7-02_ASYNC_SSE.md` 等只存在于后端线，均原样合入。

### 2.1 F5 沉陷 GPU 合并（`4749bc7`）

F5 分支基于交付线 `5e024d5`，代码（`SettlementManager.ts`、`SceneCanvas.vue`、
`settlementStore.ts`、`remoteControl.ts`、新增 `tools/verify-fig5-8-settlement-gpu.mjs`）
全部由 Git 自动合并（10 文件、+1,152 / −19）；唯一冲突在
`docs/java-backend/W8_THESIS_SWITCH.md`，共 3 处，按“两侧功能并存”解决：

| # | 冲突位置 | 解法 |
|---:|---|---|
| 1 | 文档头“后端/前端基线” | 后端基线保留交付线的 `f9c02b8`（含缓存/异步）；前端基线保留 fig-ui 内容并追加“F5 GPU 沉陷在 `xinao-seven/gemine3d-f5-settlement-gpu`” |
| 2 | “纪律说明”第 1–2 条 | 第 1 条取 F5 版（说明 F5 分支追加 GPU 实现与图 5-8 证据）；第 2 条保留交付线的 **143 tests / 3 skipped** 口径，不退回 F5 分支携带的旧 104 |
| 3 | §6 缺口清单复选行 | 取 F5 版“图 5-8 已按 §3.1 补 GPU 前后对比截图（旧 14 层包历史演示）”，测试口径行保留 143 |

> 缺口表第 4 行（图 5-8）由 F5 的“GPU 着色未实现”自动更新为“GPU 版已实现”，
> 与自动合并的代码一致；`docs/java-backend/captures/fig5-8-*` 与
> `fig5-8-browser-evidence.json` 随分支带入。

---

## 3. 全量验证结果

### 3.1 后端单元 / 契约测试（实跑）

```bash
cd backend-java && mvn -B test
```

| 指标 | 结果 |
|---|---|
| 用例总数 | **220（二期总集成 + V02 修复实测，2026-12-10；首版交付线时为 143）** |
| Failures | **0** |
| Errors | **0** |
| Skipped | **3**（真实 12-04 包缺失时的条件跳过，属预期） |
| 构建 | BUILD SUCCESS，01:02 min |
| 环境 | Java 21.0.12 / Maven 3.9.9 / Docker Desktop（Testcontainers MySQL 8） |

### 3.2 后端全栈 Compose 干净起（独立项目与端口）

```bash
cd backend-java
GEOMINE_PREFIX=geomine3d-delivery MYSQL_PORT=13307 REDIS_PORT=16380 \
MINIO_PORT=19010 MINIO_CONSOLE_PORT=19011 APP_PORT=18081 \
docker compose -p delivery-verify --profile app up -d --build --wait
```

| 检查项 | 结果 |
|---|---|
| 容器 | `geomine3d-delivery-{mysql,redis,minio,app}` 全部 healthy |
| 数据卷 | 使用独立项目卷，MySQL 为空库；Flyway 从 `<< Empty Schema >>` 迁移 V1→V2 |
| 应用启动 | `Started GeoMine3DApplication in 6.738 seconds` |
| `GET /actuator/health/readiness` | **200**，`db/redis/objectStore/schema` 均 UP，schema `version=2` |
| `GET /actuator/health/liveness` | **200** |
| `GET /v3/api-docs` | **200**（`info.version=W7`） |
| 清理 | `docker compose -p delivery-verify down -v`，容器/网络/卷全部移除 |

> 说明：18081 的干净实例只用于“能起、能就绪”的交付验证，未导入 12-04 包；
> 前端 java 模式验收使用本线从 `backend-java/` 启动的 `127.0.0.1:18080`
> （复用既有 MySQL/Redis/MinIO 容器，project 7 / version 7 READY），
> 验收完成后进程已关闭。

### 3.3 前端构建（实跑）

```bash
cd GeoMine3D && npm ci && npm run build
```

| 检查项 | 结果 |
|---|---|
| `npm ci` | 成功（Node 24.18.0 / npm 12.0.2） |
| `vue-tsc -b` | 通过（F5 合并后类型检查无错误） |
| `vite build` | 成功，2386 modules，built in 1.07 s；仅保留既有的 chunk > 500 kB 提示 |

### 3.4 前端验收脚本（全部实跑）

| 脚本 | 前置 | 结果 | 关键断言 |
|---|---|---|---|
| `tools/verify-section-fill.mjs` | dev server `:5176`（fixture，`F1_BASE`） | **33/33 通过** | 8 对象 / 27 环；三角化 5,084、净面积 2,262,880.18 m²、标高 1041.00–1293.34 m、长 12800.00 m；逐对象面积与夹具一致；开关 3 轮无 GPU 几何泄漏（20→20）；项目原点优先 |
| `tools/verify-f3-linkage-bookmark.mjs` | dev server `:5176`（fixture，`F3_BASE`） | **53/53 通过** | 拖动端点 B 后三维填充面/裁剪侧/二维横轴同步；8 次请求中 6 次中止、0 次过期丢弃；三维↔二维高亮双向一致；书签保存/恢复（端点、保留侧、40× 倍率、图层、相机 maxDiff 1.54e-9）；重开项目自动恢复 |
| `tools/verify-java-assets.mjs` | `:5178` java 模式 + Java `:18080` | **44/44 通过** | 8 个 Java 资产（L01…L07）按层序展示；8 个 render GLB 经 Bearer 接口下载（HTTP 200，model/gltf-binary）；20× 竖向显示、±6400 m 平面范围；填充面与模型同原点；卸载后几何回到基线 4 |
| `tools/verify-fig5-measure-virtual.mjs` | `:5178` java 模式 + Java `:18080` | **48/48 通过** | 图 5-5：BVH 拾取两点、工程坐标反算零差、工程距离 8422.837 m 与显示距离 8427.089 m 分离、普通 Raycaster 复拾取零差；图 5-7：8 邻孔（J707 186.95 m）、煤3-1 顶/底/厚 104.80/108.04/3.23 m、20 层柱状图、Java 接口 HTTP 200 |
| `tools/verify-fig5-8-settlement-gpu.mjs` | `:5176`（Python 后端 `:8000` + 旧 14 层包） | **37/37 通过** | 14 层 / 369,775 顶点；最大沉降 3.1986 m；CPU 路径改写 position 且不建纹理；GPU 路径 14 张位移纹理（387,072 texel / 6,193,152 B）、14 个材质注入、uniform t=1/夸大 10/着色=沉降；GPU 不改写基线 position；着色器无编译错误；CPU/GPU 画面平均差 0.005 灰阶；CPU↔GPU 往返纹理释放（19→5）；图 5-8 前后对比与面板截图 |

> 端口使用：F5 验收时 5173 已被 F5 工作区的 dev server 占用、8000 为既有 Python 后端，
> 因此本线在 **5176**（fixture）与 **5178**（java 模式）临时起自己的 dev server，
> 并为 `verify-section-fill.mjs` 增加 `F1_BASE` 覆盖（默认仍为 5173）；
> 验收完成后 5176/5178/18080 均已关闭，未杀 5173、8000 或其它既有服务。

### 3.5 交付线最终验证汇总（代码状态 `4749bc7`；二期总集成后代码状态见 `PHASE2_DELIVERY.md`）

| 检查 | 结果 |
|---|---|
| 后端 `mvn test` | 220 / 0 / 0 / 3（二期总集成 + V02 修复实测；本表阶段为 143，BUILD SUCCESS） |
| 后端 Compose 干净起 | readiness / OpenAPI / liveness 均 200（独立项目 `delivery-verify`，已清理） |
| 前端 `npm run build` | 通过（vue-tsc + vite） |
| F1 剖面填充 | 33/33 |
| F3 联动与书签 | 53/53 |
| F5 GPU 沉陷（图 5-8） | 37/37 |
| W6 Java 资产 | 44/44 |
| 图 5-5/5-7 | 48/48 |

---

## 4. 从交付线启动全套

### 4.1 后端（Java，交付实现）

```bash
cd backend-java

# 方式 A：本地进程（依赖容器）
docker compose up -d                      # MySQL 3306 / Redis 6379 / MinIO 9000-9001
mvn spring-boot:run                       # http://localhost:8080

# 方式 B：全栈容器（推荐交付演示）
docker compose --profile app up -d --build --wait
curl -fsS http://localhost:8080/actuator/health/readiness   # 200
curl -fsS http://localhost:8080/v3/api-docs > /dev/null     # 200

# 并行验证时使用独立项目/端口（示例）
GEOMINE_PREFIX=geomine3d-delivery MYSQL_PORT=13307 REDIS_PORT=16380 \
MINIO_PORT=19010 MINIO_CONSOLE_PORT=19011 APP_PORT=18081 \
docker compose -p delivery-verify --profile app up -d --build --wait
```

首次启动自动完成 Flyway V1/V2 迁移、MinIO 桶创建与 ADMIN 初始化
（`admin` / `Admin@12345`，可用 `.env` 覆盖）。

### 4.2 前端（Vue3 + Vite）

```bash
cd GeoMine3D
npm ci
npm run build                             # 交付构建
npm run dev                               # fixture 模式，http://localhost:5173

# Java 数据源模式（图 5-5/5-7、W4 剖面、W6 资产验收）
cp .env.java.example .env.java.local      # 本地覆盖，已被 .gitignore 的 *.local 忽略
#   VITE_JAVA_PROJECT_ID=7
#   VITE_JAVA_VERSION_ID=7
#   VITE_JAVA_PASSWORD=<ADMIN 密码>
npm run dev:java -- --port 5178 --strictPort
```

`vite.config.ts` 把 `/java-api` 代理到 `VITE_JAVA_BACKEND_URL`（默认
`http://127.0.0.1:18080`）；Python 业务接口仍走 `/api` → `127.0.0.1:8000`。

### 4.3 验收脚本复跑

```bash
cd <repo>
F1_BASE=http://localhost:5176 node tools/verify-section-fill.mjs        # 默认 5173
F3_BASE=http://localhost:5176 node tools/verify-f3-linkage-bookmark.mjs
W6_BASE=http://localhost:5178 node tools/verify-java-assets.mjs         # 需 Java 18080
FIG5_BASE=http://localhost:5178 node tools/verify-fig5-measure-virtual.mjs
FIG58_BASE=http://localhost:5176 node tools/verify-fig5-8-settlement-gpu.mjs
#   ↑ 需 Python 后端 :8000（已导入旧 14 层包）与 fixture dev server
```

验收脚本依赖本机 Chrome（`C:/Program Files/Google/Chrome/Application/chrome.exe`）
与固定 CDP 端口 9341/9343/9344/9348；同一时间只跑一个脚本，避免 CDP 端口冲突。

---

## 5. 端口占用快照（2026-12-10 交付验证后，未杀任何进程）

| 端口 | 状态 | PID / 进程 | 说明 |
|---:|---|---|---|
| 5173 | 占用 | **31124 / node.exe** | F5 工作区（`gemine3d-f5-settlement-gpu`）的 Vite dev server；本线未使用、未关闭 |
| 5174 | **空闲** | — | — |
| 5175–5179 | **空闲** | — | 本线验证期间仅 5176、5178 短暂使用，验收后已关闭 |
| 8000 | 占用 | **5076 / python.exe** | 既有 Python 后端（uvicorn，含旧 14 层包），F5 图 5-8 验收使用；本线未关闭 |
| 18080 | 已释放 | — | 本线临时启动的 Java 后端（验证后关闭） |
| 18081 | 已释放 | — | 本线 Compose 验证栈，已 `down -v` |
| 8080 | 占用 | **14328 / steamwebhelper.exe** | Steam 客户端，与项目无关 |
| 3306 / 6379 / 9000 / 9001 | 占用 | **15204 / com.docker.backend.exe**（另 6544 / wslrelay.exe 监听 localhost） | 既有 `geomine3d-java-*` 容器发布端口 |

---

## 6. 已知限制汇总

以下沿用后端线 W7/README §10 清单，并补充交付线合并后新增/确认项。

### 6.1 沿用 W7 清单

1. **Python UUID 项目与 Java 数值 ID 无自动映射**：两套库独立；跨文档用包清单/
   catalog/钻孔快照哈希与版本原点，不用自增 ID。前端需显式配置
   `VITE_JAVA_PROJECT_ID` / `VITE_JAVA_VERSION_ID`。
2. **W6-02 坐标服务未实现**：只提供真实工程坐标，局部米制 ↔ CGCS2000 3° 37 带
   的互逆平移未做接口。
3. **VTU 仅离线 QA**：生产导入只登记 render 轨与闭合壳；`vtu/`、`z20/`、
   `model_combined.glb` 只计入包清单并告警，运行时不使用。
4. **显示倍率语义**：`displayZScale`（基准 20）只是显示属性，不进入几何/IDW/
   面积/缓存键；书签保存用户当前倍率（如 40），恢复时原样返回。
5. **MinIO 先写对象后写 DB**：事务回滚可能留下孤儿对象；在途上传保护/对象回收未做。
6. **交付包限额仅在应用层**：10 GB / 500 文件，单文件无独立上限；生产网关需配置
   等价请求体上限。
7. **账户能力**：未实现首登强制改密、最后一个 ADMIN 保护、账户删除（仅启停用）。
8. **旧资产单文件上传接口未做 GLB 结构校验**；GLB 最小解析器只用于交付包导入。
9. **书签**：版本无删除接口；列表默认 50/上限 100；`viewState` 存浏览器 localStorage。
10. **性能数字**为单机顺序请求参考，不设发布闸门，不代表并发吞吐上限。
11. **MinIO 镜像**：Docker Hub 官方 `minio/minio` 在本环境不可拉取，Compose 使用
    同源社区镜像 `elestio/minio`；应用侧使用标准 MinIO SDK，不影响代码。
12. **测试环境**：`mvn test` 的 Testcontainers 用例需要 Docker；Windows +
    Docker Desktop 若报找不到 Docker，需传
    `DOCKER_HOST='npipe:////./pipe/dockerDesktopLinuxEngine'`。

### 6.2 交付线新增/确认项

13. **Java 模式下资源面板不单独列钻孔**：钻孔由剖面/虚拟孔接口按走廊返回
    （`ResourceExplorer` 在 java 模式显式留空并给出说明），Python/fixture 模式不受影响。
14. **双轨几何（含壁/空心壳）在 Java 资产模式不可用**：Java `AssetView` 只暴露
    render 资产，前端转换时不写 `shell_file`，因此 `hasShell()` 为 false，只显示
    含壁主轨；空心壳 UI 仅对带 `shell_file` 的 catalog/Python 交付包生效。
15. **P0/P1/P2 叠加层未被本次 CDP 脚本覆盖**：边界、等高线、底图、地层 LOD 由后端线
    带入并随合并编译通过，但现有验收脚本聚焦 F1/F3/F5/W6/图 5-5/5-7；这些叠加层与
    F1/F2 同屏组合只做了构建级验证，未做人眼/截图级回归。
16. **前端无 lint/单测工具链**：验收依赖 Chrome CDP 脚本与人工截图；脚本硬编码
    Chrome 路径与 CDP 端口。
17. **W8_THESIS_SWITCH.md 的版本演进**：`f0f92ab` 取 fig-ui 副本（含图 5-5/5-7），
    其后并入 `47167dd`（143 口径/Redis 任务状态）与 F5 的图 5-8 更新；
    引用论文图 5-5/5-7/5-8 状态时分别以 `FIG5_MEASURE_VIRTUAL_BOREHOLE.md`、
    `captures/fig5-*` 与 `captures/fig5-8-*` 为准。
18. **`.env.java.local` 不入库**：本地需自行填写 Java 项目/版本与 ADMIN 密码，
    否则 java 模式登录/project 选择会失败（脚本默认 project 7 / version 7）。
19. **README 测试口径仍为历史值**：`backend-java/README.md` §2.3 仍写 104 用例 /
    2 skipped（W7 时点证据）；`W8_THESIS_SWITCH.md` 已随 w8-evidence 线更新为
    **220 用例 / 3 skipped（二期总集成 + V02 修复实测，以最新 `mvn test` 为准）**（OpenAPI 25 paths、Redis 缓存/健康探针与 MySQL
    `import_runs` 任务状态口径同步修正），本交付线首版实测 143、二期总集成实测见 §3.1 与
    `PHASE2_DELIVERY.md`，后续论文数字统一采用 220。
20. **F5 GPU 路径不回写几何**：沉陷位移只在顶点着色器中施加，`geometry.position`
    保持基线；因此拾取、剖切、BVH 与包围盒仍按基线几何计算，GPU 模式下点击位置与
    视觉变形最多相差一个位移量。CPU 路径仍是默认路径，需要精确交互时用 CPU。
21. **F5 位移数组只对应旧 14 层基线包**：12-04 正式融合包没有配套沉陷数组；
    图 5-8 与图注必须标注“旧 14 层基线包历史演示（GPU 着色）”，不能写成正式包成果。
22. **GPU 位移纹理容量**：位移按 RGBA32F、2048 列折行存 2D 纹理，顶点数上限受
    `2048 × 最大纹理边长（通常 16384）` 约束；超过时需分块或退 CPU 路径，
    当前 14 层包（369,775 顶点）远低于上限。

---

## 7. 本次验证环境

| 项 | 值 |
|---|---|
| OS | Windows 10 Pro 10.0.19045 |
| Node / npm | 24.18.0 / 12.0.2 |
| Java / Maven | Temurin 21.0.12.1 / 3.9.9 |
| Docker | 29.9.2（desktop-linux context） |
| Chrome | `C:/Program Files/Google/Chrome/Application/chrome.exe`（headless=new） |
| 仓库 | `C:\Users\xinao\orca\workspaces\GeoMine3D\gemine3d-delivery`（git worktree） |

验证证据（本次重新生成）：`docs/f3-captures/`、`docs/section-fill-captures/`、
`docs/java-backend/captures/`（含 `fig5-browser-evidence.json`、
`w6-assets-browser-evidence.json`、`fig5-8-browser-evidence.json` 与
`fig5-8-settlement-{cpu-before,gpu-after,gpu-panel}.png`）。后端原始输出见
`mvn test` 控制台与 `backend-java/target/`（不入库）。
