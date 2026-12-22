<p align="center">
  <img src="./GeoMine3D/public/icon.svg" width="80" alt="GeoMine3D Logo" />
</p>

<h1 align="center">GeoMine3D</h1>
<p align="center"><strong>煤矿三维地质模型可视化分析平台</strong></p>

---

## 目录

- [项目简介](#项目简介)
- [核心功能](#核心功能)
- [技术栈与架构](#技术栈与架构)
- [工程结构](#工程结构)
- [快速开始](#快速开始)
- [配置与环境变量](#配置与环境变量)
- [数据与坐标约定](#数据与坐标约定)
- [API 概览](#api-概览)
- [测试与验证](#测试与验证)
- [文档索引](#文档索引)

---

## 项目简介

GeoMine3D 是面向煤矿地质建模与三维可视化分析的 Web 平台。平台以项目 / 版本为组织单位，管理地层模型、钻孔与层段、巷道、工作面、沉陷场和剖面书签等资源，提供三维场景交互、剖面分析、虚拟钻孔、三轴剖切、沉陷对比、测距、统计视图、白底出图与个人视觉偏好等完整能力。

当前系统由三部分组成：

- **前端**：`GeoMine3D/`，Vue 3 + TypeScript + Vite + Three.js + Element Plus + ECharts；
- **业务后端**：`backend-java/`，Java 21 + Spring Boot 3.3.5，是唯一的业务 API 服务，端口 `18080`；
- **计算引擎**：`modeling-engine/`，由 Java 建模任务按契约启动的 Docker 计算容器，负责建模计算与产物生成。

持久化依赖为 MySQL 8（业务元数据）、Redis 7（分析缓存与任务状态）、MinIO（模型与交付物对象存储）；浏览器只通过 Java `/api/v1` 访问业务数据与分析接口。

### 核心特性一览

| 模块 | 能力 |
|---|---|
| 模型与资源 | 8 个地层对象、全量 182 孔 / 3268 层段、巷道与工作面、合并地层、一键加载组合、拖拽 `.glb` 加载、LOD |
| 三维交互 | 轨道相机、六向预设视图、透视 / 正交投影、比例尺、指北针、工程坐标轴、地面网格、悬停信息卡、三维标签 |
| 视觉表达 | 逐模型 / 逐对象颜色、不透明度、显隐、六种表达方式、标量着色、透明度映射、色带图例、竖向 20× 显示 |
| 分析工具 | 勘探线剖面、虚拟钻孔、实时三轴剖切、沉陷对比（模拟数据）、测距 |
| 统计分析 | 矿区概况、钻孔与层段、地层模型、工程与沉陷四个互斥视图 |
| 白底出图 | 规范 URL 与 `window.geomineCapture` 脚本 API，输出 3840×2160 PNG 与 provenance JSON |
| 书签与偏好 | 剖面书签保存 / 恢复、逐账号逐版本的个人视觉设置、预设视图与动画设置 |
| 模型包导入与版本管理 | 顶栏「导入模型」手动导入 ZIP 模型包（异步进度、可选钻孔快照/标签/导入后设为活动版本）；版本选择器支持将非活动版本设为活动、删除历史版本（清理版本级依赖与无引用对象） |

---

## 核心功能

### 1. 模型与资源

**地层模型（8 个对象）**

| 对象编码 | 名称 |
|---|---|
| `L01` | 风积砂层 |
| `L02` | 土层 |
| `U04F1` | 砂岩 |
| `U04F2` | 粉砂岩 |
| `U04F3` | 泥岩 |
| `C22` | 局部煤2-2 |
| `L06` | 煤3-1 |
| `L07` | 下伏岩层（理论层） |

- 资源树支持按对象加载、重载、卸载、显隐、整组加载 / 卸载与“合并地层”组合浏览。
- 远景减面 LOD 可开关；几何与材质按需创建并在卸载时释放。
- 支持将本地 `.glb` 文件拖放到三维场景直接加载。
- “一键加载”组合可在设置中配置（地层 / 合并地层、钻孔、巷道、工作面），首屏默认加载分层地层。

**钻孔与层段**

- 全量实测资源：**182 孔 / 3268 层段**（含 4 个零厚层段），资源树按孔加载、整组批量加载；悬停信息卡展示孔号、地层层名、工程坐标、层顶 / 层底 / 厚度及当前沉陷 `|dz|`。
- 项目当前版本冻结快照：**12 孔 / 268 层段**，作为剖面、走廊钻孔与虚拟孔分析的默认数据范围。
- 演示项目详情：项目 `7`「锦界煤矿三维地质模型」；活动版本 `7` 为正式融合包（8 对象、12 孔 / 268 段），版本 `8` 提供全量实测资源源（`scope=RESOURCE` 返回 182 孔 / 3268 段，`sourceVersion=8`）。

**巷道与工作面**

- 每个演示版本包含 `roadways`（巷道）与 `working_faces`（工作面）各 1 份辅助模型。
- 垂向配准偏移 `+0.321506 m` 已写入模型节点矩阵，加载时不再重复平移；工作面可绑定沉陷位移场。

### 2. 三维场景与视觉表达

- **相机与视图**：轨道旋转 / 平移 / 缩放；初始位置 `(0, 2000, 6000)`，FOV `50`，近裁剪面 `1`，远裁剪面 `500000`，最大轨道距离 `200000`；支持六向预设视图（顶视、底视、前视、后视、左视、右视）并保留目标点与距离。
- **投影与参照**：透视 / 正交实时切换；可开关比例尺、指北针（工程 Y 为北）与工程坐标轴刻度（X 东 / Y 北 / Z 高程）。
- **逐对象视觉参数**：显隐、不透明度、表面颜色、边缘颜色、线宽、点大小、特征角（默认 30°）；按类别默认值设置，也可逐对象覆盖。
- **六种表达方式**：`Surface`、`Surface With Edges`、`Wireframe`、`Points`、`Feature Edges`、`Outline`。
- **标量着色**：高程 Z、层厚、`|dz|`（沉陷场）、埋深；色带支持 Turbo / Viridis / Plasma / 灰度；支持自动范围或锁定范围、连续色带或 2–16 档离散分级；色带图例可在场景中开关与调整位置 / 小数位。
- **透明度映射**：按上述标量属性设置一维透明度传递函数（线性 / 反向），与逐对象透明度相乘。
- **标签与悬停**：三维钻孔名 / 地层名标签按距离裁剪并限制数量；悬停信息卡可选名称、名称 + 类型、名称 + 类型 + 高程。
- **显示与背景**：背景开关 / 颜色、地面网格、竖向显示倍率（默认 `20×`，仅影响显示，几何计算与缓存使用真实米）。
- **统一设置**：顶栏设置对话框按“账号 + 版本”读取并保存到 Java `/visual-preferences/me`，支持乐观并发（`revision` / `If-Match`）与冲突提示；切换项目 / 版本时重新加载并释放已加载状态。

### 3. 分析工具

分析工具采用按需开关：进入分析模块不会自动开启任何工具；打开开关后才初始化并请求对应数据，关闭即释放资源。勘探线剖面与三轴剖切互斥；沉陷对比需显式启用 GPU 位移场。

| 工具 | 主要能力 |
|---|---|
| **勘探线剖面** | 支持 B—B′ 或任意两点选线、剖面半宽设置、保留侧切换；调用 Java 剖面与走廊钻孔接口，返回 8 对象 / 27 环（B—B′ 全长 12,800 m，标高 1041.00–1293.34 m，净面积 2,262,880.18 m²）与走廊孔层段；三维填充面与二维剖面图同屏展示，支持悬停 / 趋势点双向联动、厚度趋势与书签保存。 |
| **虚拟钻孔** | 在 B—B′ 中点 `(37428072.485, 4300144.085)` 或指定位置计算虚拟孔；IDW 使用最近 8 个邻孔（最近孔 J707 距 186.95 m），输出逐层顶深 / 底深 / 厚度、颜色、样本数与贡献孔；三维取样点与层段柱状图联动。 |
| **实时三轴剖切** | X / Y / Z 单活动平面实时剖切，支持封口显示、方向切换、步进 / 扫掠动画与剖切结果面板。 |
| **沉陷对比** | 读取 Java 沉陷场资产并按阶段驱动 GPU 顶点位移；支持 0 / 3 / 6 / 12 个月阶段切换、阶段动画播放 / 暂停、基线对比、竖向夸大、`|dz|` 着色与真实米色带、任意剖面曲线采样；支持阶段帧与扫掠帧序列导出（PNG + manifest，记录每帧参数、快照键与 SHA-256）。 |
| **测距** | 在场景中拾取两点，显示工程坐标、三维欧氏距离与记录列表，支持清除与重新选点；可与沉陷阶段、剖面联动。 |

### 4. 统计四视图

统计模块直接读取 Java 版本元数据，不下载模型 GLB，也不触发几何分析；地址栏同步 `mode=statistics`、`stat` 与 `scope` 状态，刷新与前进后退可恢复。

| 视图 | 内容 |
|---|---|
| **矿区概况** | 项目 / 版本 / 原点与 20× 显示、资源总数 KPI（8 对象 / 8 层位 / 182 孔 / 3268 段 / 1 巷道 / 1 工作面 / 1 沉陷场）、孔位散点与坐标范围、数据来源版本标识。 |
| **钻孔与层段** | 全量资源（182 孔 / 3268 段）与冻结快照（12 孔 / 268 段）来源切换；单位（m / cm）、分箱数配置；孔口高程与层厚双直方图、点击选箱筛选孔表、孔表检索与选中孔详情；零厚 / 缺测 / 负厚校验与总进尺、均值统计。 |
| **地层模型** | 模型构成、分层目录、对象编码 / 名称 / 层序、几何轨与闭合壳哈希、shared geometry 与辅助资产统计。 |
| **工程与沉陷** | 巷道 / 工作面资产与配准偏移；沉陷场名称、阶段、对象数、顶点数、峰值与模拟数据声明、阶段明细表与曲线。 |

### 5. 白底出图

白底出图只由规范 URL 或浏览器脚本调用，工作台界面不提供导出入口。

**规范地址**

```text
/thesis/{projectId}/{figureId}?version={versionId}&clean=1&mode={mode}
```

| 图号 | 内容 | 输出规格 |
|---|---|---|
| `fig5-4` | 三维剖切（B—B′ 剖面填充面，北半侧保留） | 1920×1080 预览，2× 超采样输出 3840×2160 PNG |
| `fig5-5` | 三维测距（固定测距点与工程距离，D ≈ 8,242.045 m） | 同上 |
| `fig5-6` | 二维 B—B′ 剖面与走廊实测钻孔（同一冻结快照口径） | 同上 |
| `fig5-7` | 取样点与预测层段柱状图（B—B′ 中点虚拟孔 + 邻孔读数） | 同上 |

- `version` 必须显式提供，项目 / 版本必须存在、为 READY 且当前账号可读；非法图号、缺版本、非法 `clean` / `mode` 会在白底页明确报错且不创建导出对象。
- `clean` 缺省为 `1`：纯白底、无工具条 / 按钮 / 图注控件；`clean=0` 仅显示只读图注与状态。
- `mode` 只决定 `Esc` 返回工作台后的任务模块，可取 `section`、`clip`、`virtual`、`measure`、`settlement`、`statistics`。

**脚本 API（仅白底路由挂载）**

```js
// 等待页面锁定 project/version/figure 与就绪 revision
const info = await window.geomineCapture.ready({ timeoutMs: 60000 })
// info: { projectId, versionId, figureId, revision }

// 按当前 revision 导出 PNG 与 provenance
const out = await window.geomineCapture.exportPng({ revision: info.revision })
// out: { blob, file, provenanceFile, sha256, revision, provenance }
```

- 输出不透明白底 PNG 与同名 `.provenance.json`，溯源包含项目 / 版本 / 图号、相机、原点、可见图层与对象、数据来源、请求记录、剖面 / 虚拟孔 / 测距参数、包与响应哈希等。
- 拒绝并发的出图请求（返回并发导出错误）；路由切换时先前 revision 失效并取消在途导出；离开白底路由自动注销 `window.geomineCapture`。

### 6. 书签与预设

- **剖面书签**：保存 / 更新 / 删除 / 查询；固定绑定 `modelVersionId`，保存端点、走廊半宽、保留侧、显示倍率、相机位姿与图层状态；列表默认每页 50 条、上限 100 条，按所有者隔离。
- **恢复**：从书签恢复会在同一版本重建剖面、相机与图层显隐 / 透明度；恢复入口覆盖版本切换与刷新场景。
- **演示示例**：项目 `7` / 版本 `7` 内置正式书签 `91`「B—B′ 主剖面」（ADMIN 所有，支持 GET / PUT / DELETE 往返）。
- **预设与显示**：六向预设视图、透视 / 正交、比例尺 / 指北针 / 工程坐标轴、显示倍率与动画速度（0.25×–4×）、预设视图过渡动画均可在个人设置中调整并保存。

### 7. 模型包导入与版本管理

- **手动导入模型包**：工作台顶栏 `VersionSelector` 旁的「导入模型」按钮（Java 上下文且非 `/workspace/local` 时显示）打开弹窗：
  - 选择单个模型包 ZIP（必选），可选钻孔快照 JSON（不传按无钻孔 READY 版本密封），可选版本标签（缺省取 `catalog.variant`，最多 120 字符）；勾选「导入后设为活动版本」时在导入成功后调用发布接口（带项目当前 revision）。
  - 走现有 `POST /api/v1/projects/{p}/package-imports/async` 创建任务并轮询 `GET .../package-imports/{id}` 显示上传/导入进度；成功后展示版本 ID / 版本号 / 标签 / warnings 与错误明细（含 code / message / details / traceId）。
  - 导入成功后刷新项目与版本列表，并自动将 URL `?version=` 与当前视图切到新导入版本（同内容复用版本也切到返回的 versionId）。导入只登记模型包版本，不自动登记 182 孔资源、巷道 / 工作面或沉陷场，仍按现有脚本流程处理。
- **设为活动版本**：版本下拉中非活动 READY 版本提供「设为活动」，调用 `POST /api/v1/projects/{p}/versions/{v}/publish`（body `{expectedRevision}`，使用最新项目 revision）；成功后刷新项目/版本列表并更新 `activeVersionId`，当前查看的版本不变。
- **删除历史版本**：版本下拉中非活动版本提供红色「删除」（确认框提示删除后资源/书签/设置等不可恢复），调用 `DELETE /api/v1/projects/{p}/versions/{v}`；成功后刷新版本列表，若当前正在查看被删版本则回到活动版本并同步 `?version=`。活动版本不提供可点击的删除（提示活动版本不可删）；最后一个版本、被其他版本引用为钻孔资源源的版本等由后端 `409 CONFLICT` 兜底并展示服务端 message。
- **后端删除语义**：`DELETE /api/v1/projects/{p}/versions/{v}` 需 `VERSION_WRITE`（ADMIN/EDITOR；VIEWER 403），成功 `204`；项目/版本不存在或跨项目返回 `404 NOT_FOUND`。同事务内清理版本级依赖（剖面任务/结果、建模任务与导入记录、发布履历、书签、视觉偏好、附属模型、沉陷场、钻孔资源源绑定与日志、钻孔与层段、审计外键置空等），仅回收无剩余引用的 `file_blobs` 与 MinIO 对象，并写入 `VERSION_DELETE` 审计事件、自增项目 revision；共享对象保留，清理规则详见 [`backend-java/README.md`](./backend-java/README.md)。

---

## 技术栈与架构

### 前端（`GeoMine3D/`）

| 技术 | 用途 |
|---|---|
| Vue 3 + TypeScript + Vite | 单页应用、类型检查与构建 |
| Three.js + `three-mesh-bvh` + `meshoptimizer` | 三维渲染、BVH 拾取加速、LOD / 减面 |
| ECharts 6 | 统计图表、剖面曲线、层段柱状图 |
| Element Plus | 工作台组件、设置对话框、表单与提示 |
| Pinia + Vue Router + Axios | 状态管理、路由、Java API 客户端 |

### 业务后端（`backend-java/`）

| 技术 | 用途 |
|---|---|
| Java 21 + Spring Boot 3.3.5 | 业务 API 服务（端口 `18080`） |
| Spring Security + JJWT 0.12.6 | JWT 登录、RBAC（ADMIN / EDITOR / VIEWER） |
| MyBatis-Plus 3.5.7 + Flyway | 数据访问与数据库结构变更 |
| MySQL 8 | 项目、版本、资产、钻孔、书签、偏好、审计等元数据 |
| Redis 7 | 分析结果缓存与任务状态 |
| MinIO 8.5.12 | 内容寻址对象存储（`sha256/<前两位>/<64位哈希>`，桶 `geomine3d`） |
| Spring Boot Actuator | readiness / liveness 健康探针 |
| springdoc OpenAPI | `/v3/api-docs` 与 Swagger UI |

### 计算引擎（`modeling-engine/`）

- Java 建模任务通过 Docker 启动 `geomine3d/modeling-engine:0.1.0` 计算容器，按固定“任务目录 + `params.json` + 产物目录”契约传入双表与参数。
- 引擎输出建模交付包（catalog、逐对象 GLB / VTU、manifest 等）与 `result.json`；Java 读取 stdout 进度行、校验退出码与结果清单，并支持任务状态机、SSE 进度推送、失败重试、结果回收与发布衔接。
- 详细契约、参数与示例见 [`modeling-engine/README.md`](./modeling-engine/README.md)。

### 架构要点

- **唯一业务入口**：浏览器只调用 Java `/api/v1`；开发模式经 Vite `/java-api` 代理到 `http://127.0.0.1:18080/api`，静态分发由 Nginx 等反向代理 `/java-api/`。
- **统一响应包**：成功返回 `{ data }`（列表附加 `meta`），错误返回 `{ code, message, details, requestId }`，响应头包含 `X-Trace-Id`。
- **鉴权**：`POST /api/v1/auth/login` 获取 24 小时有效 JWT，请求携带 `Authorization: Bearer <token>`；支持 ADMIN / EDITOR / VIEWER 角色。
- **分析缓存**：剖面 / 走廊 / 虚拟孔按“版本 + 有序端点 + 走廊半宽 + 算法名 + 实现版本”生成缓存键，依次查询 Redis 热层与 `section_results` 冷层；Redis 不可用时降级直算。
- **交付包导入**：支持同步与异步导入（`/package-imports`、`/package-imports/async` 与 SSE 事件），上限 10 GB / 500 文件；仅登记 8 个对象的渲染轨与闭合壳，VTU / `z20/` / 合并场景等辅助文件计入包清单并给出提示。
- **版本发布**：READY 版本不可变；发布 / 回滚使用 `expectedRevision` 乐观锁，保留发布履历与审计事件。
- **版本管理**：版本下拉支持「设为活动」与「删除历史版本」；删除仅允许非活动、非资源源、非最后一个版本，按外键顺序清理依赖并仅回收无引用 blob，审计保留（`VERSION_DELETE`）。
- **沉陷场**：按版本登记模拟沉陷场，服务端逐项校验 manifest、数组布局、SHA-256、对象哈希与顶点覆盖。

---

## 工程结构

```text
GeoMine3D/                              # 仓库根目录（主项目）
├── GeoMine3D/                          # 前端（Vue 3 + TS + Vite）
│   ├── src/
│   │   ├── api/                        # Java API 客户端、上下文、偏好与偏好读写
│   │   ├── analysis/                   # 统计口径、剖面采样、帧任务
│   │   ├── capture/                    # 白底出图预设、帧序列、溯源、请求日志
│   │   ├── components/                 # three/ 场景与 HUD；workspace/ 面板；capture/；common/；overview/
│   │   ├── config/                     # 功能开关
│   │   ├── constants/                  # 颜色等常量
│   │   ├── domain/                     # 地质域模型
│   │   ├── router/                     # 路由表、链接与参数归一化
│   │   ├── stores/                     # Pinia stores（场景、资源、钻孔、分析、统计等）
│   │   ├── three/                      # core/（相机、渲染、场景、坐标变换）
│   │   │                               # loaders/（地层/钻孔/工作面/拖放）
│   │   │                               # managers/（表示、标量着色、沉陷、剖面、高亮）
│   │   │                               # tools/（剖切、测距、坐标轴、包围盒、地层分解）
│   │   ├── types/                      # TypeScript 类型
│   │   └── views/                      # GeoWorkspaceView（工作台）、ThesisCaptureView（白底出图）
│   ├── public/                         # 图标、runtime-config.js、开发夹具
│   ├── vite.config.ts                  # /java-api 代理、交付路径拦截与构建清洁
│   └── package.json
│
├── backend-java/                       # Java 业务后端（Spring Boot）
│   ├── src/main/java/com/geomine3d/
│   │   ├── api/                        # REST 控制器与 DTO（auth/project/version/asset/borehole/analysis/...）
│   │   ├── domain/                     # 业务服务与领域规则（模型、版本、导入、分析、沉陷、建模任务）
│   │   ├── geometry/                   # GLB / VTU 读取、剖面求交与几何算法
│   │   └── infra/                      # 持久化、对象存储、缓存、安全、建模引擎适配
│   ├── src/main/resources/
│   │   ├── application.yml             # 服务、数据库、Redis、MinIO、任务与缓存配置
│   │   └── db/migration/               # Flyway 数据库结构变更脚本
│   ├── src/test/                       # JUnit 5 + Testcontainers + MockMvc 契约测试
│   │   └── resources/golden/           # 剖面/走廊/虚拟孔 Golden 基准与 VTU 测试夹具
│   ├── scripts/                        # 后端启动/守护脚本与数据核验工具
│   ├── tools/                          # 主链 E2E 与 Golden 校验脚本
│   ├── docker-compose.yml              # MySQL 8 / Redis 7 / MinIO 依赖
│   └── README.md                       # 接口、RBAC、配置与后端测试说明
│
├── modeling-engine/                    # 建模计算容器（引擎契约、资产、示例与测试）
├── docs/                               # 设计契约、验收记录、截图与专题文档
├── scripts/start.ps1                   # 统一启动脚本（PowerShell 5+ / 7+）
├── start.bat                           # Windows 入口
├── start.sh                            # Git Bash 包装
├── deploy-data/                         # 完整部署数据（12-04 / 12-20 / 12-21 C182 核对版交付包、v8 资源、QA 工程数据、沉陷场、SQL、示例书签）
├── tools/                               # 浏览器验收脚本、全量回归编排、沉陷/BVH 等辅助工具
│   └── deploy/
│       ├── seed_demo_data.py            # 部署侧一键登记脚本（幂等）
│       ├── import_ch34_packages.py      # 12-20 ch34 hybrid_V2 / hybrid_safe 新版本导入脚本（幂等、默认不发布）
│       └── import_ch34_c182.py          # 12-21 ch34 C182 核对版导入脚本（J613 仅新版本覆盖、幂等、默认不发布）
├── logs/                                # 启动脚本运行期前端日志（不入库）
├── README.md / AGENTS.md / CLAUDE.md   # 项目说明与协作约定
└── .gitignore
```

---

## 快速开始

### 前置条件

- **Windows 10/11** + PowerShell 5.1+（或 PowerShell 7+）；Git Bash 可使用 `./start.sh`；
- **Docker Desktop** 已启动并确认 `docker info` 可用；
- **JDK 21 + Maven**（`backend-java/target/geomine3d-backend-*.jar` 缺失时脚本会自动执行 `mvn -q -DskipTests package`）；
- **Node.js 18+ / npm**（`GeoMine3D/node_modules` 缺失时脚本会执行 `npm install`）。

### 全 Docker 一键启动（推荐：MySQL / Redis / MinIO / Java / 前端 Nginx 全套容器）

只需 Docker Desktop，无需本机 JDK/Maven/Node：

1. 准备未入库的本地配置 **`backend-java/.env`**（模板见 `backend-java/.env.docker.example`，已被 `.gitignore` 忽略，**不要提交**）：
   ```dotenv
   VITE_SECTION_SOURCE=java
   VITE_JAVA_API_BASE=/java-api/v1
   VITE_JAVA_PROJECT_ID=7
   VITE_JAVA_VERSION_ID=7
   VITE_JAVA_USERNAME=admin
   VITE_JAVA_PASSWORD=<本机演示账号密码>
   WEB_PORT=80
   APP_PORT=18080
   ```
   这些 `VITE_*` 通过 docker compose build args 在**构建镜像时**注入前端静态包；`ADMIN_PASSWORD` 等 Java 初始管理员配置也可写在同一文件。也可直接从本机 `GeoMine3D/.env.java.local` 复制并补上 `APP_PORT=18080`。
2. 在仓库根目录双击 `start-docker.bat`，或执行：
   ```bat
   start-docker.bat            :: 默认 up：启动全套容器并等待全部 healthy
   start-docker.bat rebuild    :: 强制重建前端/后端镜像后启动（改了前端代码或 VITE_* 配置后使用）
   start-docker.bat status     :: 查看容器状态 + 前端/后端探针
   start-docker.bat logs       :: 跟踪 web / app 日志
   start-docker.bat down       :: 停止并删除容器（保留 MySQL/MinIO 数据卷）
   start-docker.bat restart    :: 先 down 再 up（保留数据卷）
   ```
   Git Bash 可用 `./start-docker.sh [命令]`。
3. 等价的原始 Compose 命令（脚本内部就是执行这条，并显式带上未入库 env 文件）：
   ```bash
   docker compose -f backend-java/docker-compose.yml --env-file backend-java/.env --profile app up -d --wait
   # 或先 cd backend-java（会自动读取同目录 .env）：
   docker compose --profile app up -d --wait
   # 首次构建或更新镜像时加 --build
   ```
   如果仓库根目录也有 `.env`，连 `--env-file` 都可省略：`docker compose -f backend-java/docker-compose.yml --profile app up -d --wait`。

启动后访问 **`http://127.0.0.1/`**（前端 Nginx，80 端口，SPA history fallback，`/java-api/` 反代到同一网络内的 `app:8080/api/`，配置见 `GeoMine3D/nginx.conf`），Java 后端仍在 `http://127.0.0.1:18080`；局域网用 `http://<本机 IPv4>/`。容器名：`geomine3d-java-{mysql,redis,minio,app,web}`，数据卷在 `down` 后保留。

### 一键启动（旧：本机 Java jar + Vite 开发服 5185）

在仓库根目录双击 `start.bat` 或执行：

```bat
start.bat                  :: 默认 start：校验 Docker → 拉起依赖容器并等待 healthy → 启动 Java 18080 → 启动前端 5185 → 等待健康检查
start.bat status           :: 输出守护/后端/容器/前端状态 JSON；后端或前端异常时退出码为 1
start.bat stop             :: 停止前端 5185、守护运行实例与后端 18080（保留 Docker 容器）
start.bat stop-all         :: 在 stop 基础上额外停止 MySQL/Redis/MinIO 容器（保留数据卷）
start.bat restart          :: 先 stop 再 start（已安装的守护会恢复运行）
start.bat install-guard    :: 安装登录自启守护（Windows 计划任务，失败回退 HKCU Run）并立即启动
start.bat uninstall-guard  :: 卸载守护（默认保留正在运行的后端；加 -StopBackend 一并停止）
start.bat help             :: 显示帮助
```

`start` 的执行顺序（幂等，可重复运行）：

1. 校验 Docker 引擎，执行 `docker compose -f backend-java/docker-compose.yml up -d`，等待 `geomine3d-java-mysql`、`geomine3d-java-redis`、`geomine3d-java-minio` 全部 `healthy`；
2. 校验后端 jar，缺失时自动构建；
3. 以 `SERVER_PORT=18080` 启动 `java -jar`，同端口已有健康实例时复用；等待 `/actuator/health/readiness` 返回 200；
4. 在 `GeoMine3D/` 后台启动 `npm run dev:java -- --host 0.0.0.0 --port 5185 --strictPort`，日志写入 `logs/frontend-5185.log`；
5. 确认 `http://127.0.0.1:18080/actuator/health/readiness` 与 `http://127.0.0.1:5185/` 均返回 200，并恢复已安装的守护。

Git Bash 或 Windows 命令行也可使用：

```bash
./start.sh [命令]          # 参数与 start.bat 相同，内部调用 scripts/start.ps1
```

### 访问地址与演示数据

| 项 | 地址 / 值 |
|---|---|
| 前端工作台（生产 Nginx 容器） | `http://127.0.0.1/`（80 端口，默认进入 `/workspace/7?version=7`；局域网 `http://<本机 IPv4>/`） |
| 前端工作台（旧 Vite 开发服） | `http://127.0.0.1:5185/`（仅 `start.bat` / `npm run dev:java` 使用） |
| Java 业务后端 | `http://127.0.0.1:18080` |
| 健康探针 | `http://127.0.0.1:18080/actuator/health/readiness`、`/actuator/health/liveness` |
| 接口文档 | `http://127.0.0.1:18080/swagger-ui.html`、`/v3/api-docs` |
| 演示项目 | 项目 `7`「锦界煤矿三维地质模型」 |
| 演示版本 | 版本 `7`（活动版本，正式融合包：8 对象 / 12 孔 / 268 段）；版本 `8`（资源源：8 对象 / 182 孔 / 765 段快照）；工作台全量资源 `scope=RESOURCE` 为 182 孔 / 3268 层段（来源版本 `8`） |
| 示例书签 | 书签 `91`「B—B′ 主剖面」（项目 `7` / 版本 `7`） |
| 沉陷场 | `formal_8obj_pim_v1`（模拟数据，0 / 3 / 6 / 12 月四期，峰值约 3.906 m） |
| 前端代理 | 生产 Nginx `/java-api/*` → `http://app:8080/api/*`（容器内）；开发 Vite `/java-api/*` → `http://127.0.0.1:18080/api/*` |
| 静态预览（可选） | `http://127.0.0.1:5190`（`npm run build` 后 `npm run preview -- --host 127.0.0.1 --port 5190 --strictPort`） |

### 本地凭据配置（`.env.java.local`）

前端开发态登录 Java 使用 `GeoMine3D/` 下的 Vite 环境变量：

- 仓库跟踪的 `GeoMine3D/.env.java` 提供非敏感默认值：`VITE_SECTION_SOURCE=java`、`VITE_JAVA_API_BASE=/java-api/v1`、`VITE_JAVA_USERNAME=admin`，项目 / 版本与密码留空；
- 本机开发凭据放在 **`GeoMine3D/.env.java.local`**（已被 `*.local` 忽略，不入库），常用键：
  ```dotenv
  VITE_JAVA_USERNAME=admin
  VITE_JAVA_PASSWORD=<本机演示账号密码>
  # 或使用已签发的静态令牌
  # VITE_JAVA_TOKEN=<JWT>
  # 需要固定首屏项目 / 版本时填写；留空则由项目 activeVersionId 解析
  VITE_JAVA_PROJECT_ID=7
  VITE_JAVA_VERSION_ID=7
  ```
- 首次启动时 Java 会按 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 创建初始 ADMIN 账户；生产环境请通过环境变量或未入库的本地文件替换默认凭据，**不要把任何密码、密钥或令牌提交到仓库**。
- 静态分发时由部署方覆盖 `dist/runtime-config.js` 中的 `window.__GEOMINE_RUNTIME_CONFIG__`（构建期不烘焙口令），运行时配置优先于构建期 `VITE_*` 变量。

### 部署数据与一键登记

完整部署数据随仓库保存在 `deploy-data/`（单文件均 < 100 MB），部署机不再依赖论文机或 `E:/thesis` 路径：

| 路径 | 内容 |
|---|---|
| `deploy-data/deliveries/hybrid_five_unit_gpr_engineering_20261204/` | 12-04 正式交付包（`README.md`、`data/`、`explicit/`、`hybrid/`、`verification/`、`visual_smoothing/`）；`hybrid/` 与 `backend-java/src/test/resources/packages/.../hybrid/` 逐字节一致 |
| `deploy-data/deliveries/ch34_delivery_20261220/` | 12-20 ch34 两套交付包原件：`hybrid_V2.zip`（44,680,535 B）、`hybrid_safe.zip`（44,469,962 B）、`attachments/snapshot.json`（12 孔 / 268 段，sha256 `6dbdabd6…`）、`导入说明.md`、`验收记录.md`（不含 explicit 包与日志） |
| `deploy-data/deliveries/ch34_C182_delivery_20261221/` | 12-21 ch34 C182 核对版交付包：`hybrid_V2.zip`（73,042,646 B，catalog sha256 `68a0e547…`，variant `mesh_C182_review_anchor_V2_full`）、`attachments/snapshot.json`（12 孔 / 268 段，sha256 `6dbdabd6…`）、`README.md`、`交付说明.md`、`SHA256SUMS.txt`、`java.log`、`virtual.json` |
| `deploy-data/packages/modeling-demo-v8/` | 资源源包：`catalog.json`、8 个渲染 GLB、`shells/*_shell.glb`（与渲染轨同字节）、`borehole_snapshot.json`（182 孔 / 765 层段） |
| `deploy-data/qa/` | QA 工程数据：`engineering_layers/roadways.glb`、`working_faces.glb`、`engineering_alignment.json`（+0.321506 m）、`raw_records.csv`（182 孔 / 3268 段审计导出）、`geomine3d_capture.sqlite` |
| `deploy-data/settlement/formal_8obj/` | 12-04 版本沉陷场生成物：`manifest.json`、`settlement_field.bin`、`settlement_field.npz`（模拟数据，4 阶段 / 8 对象 / 344047 顶点） |
| `deploy-data/settlement/ch34_hybrid_V2/` | 12-20 `hybrid_V2` 版本沉陷场生成物：同三件套（模拟数据，4 阶段 / 8 对象 / 634529 顶点，场名 `formal_8obj_pim_v1`） |
| `deploy-data/settlement/ch34_hybrid_safe/` | 12-20 `hybrid_safe` 版本沉陷场生成物：同三件套（模拟数据，4 阶段 / 8 对象 / 616981 顶点，场名 `formal_8obj_pim_v1`） |
| `deploy-data/settlement/ch34_C182_hybrid_V2/` | 12-21 C182 核对版沉陷场生成物：同三件套（模拟数据，4 阶段 / 8 对象 / 1013770 顶点，场名 `formal_8obj_pim_v1`；manifest sha256 `264ae115…`、data `70c11e8d…`、npz `dcaaabe1…`） |
| `deploy-data/sql/borehole_log_segments_3268.sql` | 预生成 MySQL 层段种子（3268 条实测层段，配合 `backend-java/scripts/register-p5b-boreholes.sql`） |
| `deploy-data/demo/bookmark-bb-prime.json` | 示例剖面书签「B—B′ 主剖面」（`modelVersionId` 占位由种子脚本替换为目标版本 ID） |

部署机启动全 Docker 后执行一次即可登记/补齐全部数据（**幂等**，可重复执行）：

```bat
start-docker.bat up        :: 启动 mysql / redis / minio / app / web
start-docker.bat seed      :: 登记完整演示数据（等价于 python tools/deploy/seed_demo_data.py）
```

或直接运行脚本（需要 Python 3 + `requests`，并可通过 `docker exec` 访问 MySQL 容器）：

```bash
python tools/deploy/seed_demo_data.py --base-url http://127.0.0.1:18080/api/v1
```

- **已有项目 7 / 版本 7（12 孔 / 268 段）的部署机**：复用已有项目与版本，补齐资源源版本（182 孔 / 765 段）、层段绑定（`scope=RESOURCE` 182 孔 / 3268 段）、巷道 / 工作面 / 配准、沉陷场 `formal_8obj_pim_v1` 与示例书签。
- **全新空库**：脚本自动创建项目「锦界煤矿三维地质模型」，导入 12-04 正式包生成目标版本并在项目尚无活动版本时发布，再导入 v8 资源源版本并完成其余登记。空库下项目 / 版本 ID 通常不再是 `7`，摘要 JSON 的 `projectId` / `nextSteps` 会给出实际 ID：请把 `backend-java/.env` 的 `VITE_JAVA_PROJECT_ID` / `VITE_JAVA_VERSION_ID` 改为输出值后执行 `start-docker.bat rebuild`（`VITE_*` 为前端镜像构建期注入）。
- 常用参数：`--project-id` / `--version-id` 可显式指定项目或目标版本；`--username` / `--password`（默认环境变量 `DEMO_ADMIN_PASSWORD` / `ADMIN_PASSWORD` 或 `Admin@12345`，`start-docker.bat seed` 会自动读取 `.env`）；`--mysql-container`（默认 `geomine3d-java-mysql`，`none` 时把完整 SQL 打印到 stdout 并以非零退出，`--sql-only` 只生成/打印 SQL 不执行数据库和后续登记）；`--skip-bookmark` 跳过示例书签；`--data-dir` 覆盖 `deploy-data` 位置。
- 最终验收断言：目标版本 12 孔 / 268 段；资源源版本 182 孔 / 765 段；`scope=RESOURCE` 182 孔 / 3268 段；附属模型 2 条（`roadway` / `workingFace`，`shiftM=0.321506`、`shiftApplied=true`）；沉陷场 `formal_8obj_pim_v1`（4 阶段 / 8 对象 / 344047 顶点，`dataKind=simulated`）；示例书签存在。

### 12-20 ch34 两套 hybrid 包导入（新版本，暂不发布）

12-20 交付的 `hybrid_V2.zip`（V2 融合展示、原始壳剖切，导入 0 条 shared 警告）与
`hybrid_safe.zip`（原始融合壳显示与剖切，导入 8 条 `shared_geometry=true` 警告）各自
可在已有项目中新建一个 READY 版本，不改动 12-04 版本与项目活动版本。部署机启动 Java
后端后执行（幂等，可重复执行；第二次执行全部复用、SQL 插入 0 行）：

```bash
python tools/deploy/import_ch34_packages.py \
    --base-url http://127.0.0.1:18080/api/v1
# 必要时显式指定管理员密码（默认取 DEMO_ADMIN_PASSWORD / ADMIN_PASSWORD 或 Admin@12345）：
# python tools/deploy/import_ch34_packages.py --password '<管理员密码>'
```

- 默认目标项目 `--project-id 7` 必须已存在（不新建项目；省略时按项目名「锦界煤矿三维地质模型」或唯一项目自动探测）；`--data-dir` 默认仓库根 `deploy-data`；MySQL 默认 `--mysql-container geomine3d-java-mysql`、`--mysql-user geomine3d`、`--mysql-password geomine3d`、`--mysql-db geomine3d`（密码通过 `MYSQL_PWD` 传入 `docker exec`）。
- 每个包按 `catalogSha256` + `boreholeSnapshotSha256=6dbd…` 复用或上传 ZIP 原件（`archive`）与 `attachments/snapshot.json`；断言导入 `status=SUCCESS`、版本 `state=READY`、8 个资产（`L01,L02,U04F1,U04F2,U04F3,C22,L06,L07`）。
- 随后为该版本幂等补齐 182 孔 / 3268 层段资源（绑定资源源版本 8，新版本 `scope=RESOURCE` 为 182 孔 / 3268 段，快照仍 12 孔 / 268 段）、登记巷道 / 工作面 / 配准附属模型 2 条（`shiftM=0.321506`、`shiftApplied=true`），并登记该版本专属模拟沉陷场 `formal_8obj_pim_v1`（`deploy-data/settlement/ch34_hybrid_V2` / `ch34_hybrid_safe`，4 阶段 / 8 对象，顶点数分别为 634529 / 616981；回读 manifest/data 强 ETag 与 304）。
- 脚本默认**不调用 publish**，执行前后校验 `activeVersionId` 不变且无新增发布记录；仅在显式传入 `--publish` 时才发布（本次不启用）。可选 `--skip-resource` / `--skip-aux` / `--skip-settlement` 跳过对应步骤。
- 辅助模型登记接口允许 12-04 与 12-20 两套 ch34 包的 `catalogSha256 + packageManifestSha256` 组合（其余版本仍拒绝），配准与 QA 文件指纹不变。

### 12-21 ch34 C182 核对版导入（J613 候选高程仅新版本）

12-21 交付的 `hybrid_V2.zip` 为 182 孔核对版（variant `mesh_C182_review_anchor_V2_full`，catalog sha256
`68a0e547…`，package manifest `d7678290…`，17 文件 / 8 对象含 `C22`、`L07`），V2 展示无减面、未平滑分析壳、
真实米制、显示 20 倍；快照仍为原 12 孔 / 268 段。可在已有项目中新建一个 READY 版本（默认不发布，幂等）：

```bash
python tools/deploy/import_ch34_c182.py \
    --base-url http://127.0.0.1:18080/api/v1
# 发布并更新前端环境文件（仅显式传入时执行）：
# python tools/deploy/import_ch34_c182.py --publish --write-env backend-java/.env
```

- **J613 仅新版本按图件候选孔口高程 `1259.34 m` 处理（旧数据、旧版本不改）**：新迁移
  `V12__borehole_collar_override.sql` 给 `borehole_log_segments` 增加可空 `collar_override_z_m`；脚本仅在新版本
  日志行把 J613 的 `surface_z_m` 与 `collar_override_z_m` 设为 `1259.34`，保持原深度（煤3-1 顶 / 底标高
  `1101.57` / `1098.67 m`）。旧版本 `collar_override_z_m` 为 NULL 走 `boreholes.collar_z_m` 原值，行为不变；
  资源源版本 8 的 `boreholes` 与旧版本日志均不改写。
- **J1303、JB15、JB16** 三孔解除零厚煤层高程控制，煤厚为模型外推，零厚原始层段记录在新旧版本间逐行保留且计数一致；
  仅供研究展示，旧算法 B—B′ 43 环不作面积守恒依据。
- 脚本断言：版本 READY、8 资产、`scope=RESOURCE` 182 孔 / 3268 段、快照 12 孔 / 268 段；J613 数值与三孔零厚
  原始记录；附属模型 2 条（`shiftM=0.321506`、`shiftApplied=true`）；沉陷场 `formal_8obj_pim_v1`
  （`deploy-data/settlement/ch34_C182_hybrid_V2`，4 阶段 / 8 对象 / 1013770 顶点，manifest / bin / npz 哈希固定，
  强 ETag 与 304）。
- `--publish` 时若新版本已是 `activeVersionId` 则跳过发布；发布成功后可选 `--write-env <path>` 原子更新该文件中的
  `VITE_JAVA_PROJECT_ID` / `VITE_JAVA_VERSION_ID`（保留其它行与编码，不输出凭据）。默认不发布且不改 `activeVersionId`
  与发布履历。可选 `--skip-resource` / `--skip-aux` / `--skip-settlement`。
- `QaEngineeringSource.ALLOWED_PACKAGES` 增加 C182 包的 `catalogSha256:packageManifestSha256` 组合（其余版本仍拒绝）；
  部署机需重新构建后端镜像使 V12 与新允许清单生效。

### 常用开发命令

```powershell
# 前端类型检查与生产构建（产物 GeoMine3D/dist）
cd GeoMine3D
npm run build

# 前端开发服（交付模式，仅代理 Java 后端）
npm run dev:java -- --host 0.0.0.0 --port 5185 --strictPort

# 后端测试（需要 Docker；Windows + Docker Desktop 如报 Docker 环境错误可透传 npipe）
cd ..\backend-java
$env:DOCKER_HOST = 'npipe:////./pipe/dockerDesktopLinuxEngine'
mvn test

# 后端打包
mvn -q -DskipTests package
```

静态分发的 Nginx 反向代理参考（容器内使用 compose 服务名 `app`，完整配置见 `GeoMine3D/nginx.conf` / `GeoMine3D/Dockerfile`）：

```nginx
location /java-api/ { proxy_pass http://app:8080/api/; }
location / { try_files $uri $uri/ /index.html; }
```

> 交付模式（`--mode java`、`npm run build`、`npm run preview`）仅开放 `/java-api` 与正式静态资源；`/api`、`/static`、`/data` 以及开发夹具路径返回 404。

---

## 配置与环境变量

### Java 后端（`backend-java/`）

配置模板见 `backend-java/.env.example`；应用默认值见 `backend-java/src/main/resources/application.yml`。`.env`、`*.local` 均不入库。

| 分组 | 环境变量 | 默认值 / 说明 |
|---|---|---|
| 服务 | `SERVER_PORT` | 默认 `8080`；统一启动脚本设置为 `18080` |
| 数据库 | `DB_URL` | JDBC URL（默认本机 `geomine3d` 库） |
| | `DB_USERNAME` / `DB_PASSWORD` | MySQL 账号与密码（由部署环境提供） |
| | `DB_POOL_SIZE` | 连接池大小，默认 `10` |
| Redis | `REDIS_HOST` / `REDIS_PORT` | 默认 `localhost` / `6379` |
| 安全 | `JWT_SECRET` | HS256 密钥，至少 32 字节；生产必须覆盖 |
| | `ADMIN_BOOTSTRAP_ENABLED` | 默认 `true`，首次启动创建初始 ADMIN |
| | `ADMIN_USERNAME` / `ADMIN_PASSWORD` | 初始管理员账号与密码（生产必须覆盖） |
| 对象存储 | `OBJECT_STORE_TYPE` | `minio`（默认）或 `memory`（测试） |
| | `MINIO_ENDPOINT` | 默认 `http://localhost:9000` |
| | `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` | MinIO 凭据（生产必须覆盖） |
| | `MINIO_BUCKET` | 默认 `geomine3d` |
| 包导入 | `PACKAGE_MAX_BYTES` | 默认 `10737418240`（10 GB） |
| | `PACKAGE_MAX_FILES` | 默认 `500` |
| 分析缓存 | `ANALYSIS_CACHE_ENABLED` / `ANALYSIS_CACHE_DB_ENABLED` | 控制 Redis 热层与 `section_results` 冷层，默认 `true` |
| | `ANALYSIS_CACHE_TTL` / `ANALYSIS_CACHE_FAILURE_BACKOFF` | 热层 TTL（默认 `1h`）与 Redis 失败退避（默认 `10s`） |
| | `ANALYSIS_CACHE_KEY_PREFIX` | 默认 `geomine3d` |
| | `ANALYSIS_CACHE_ALGORITHM_REVISION` | 算法实现版本，默认取 Maven 项目版本 |
| 异步任务 | `IMPORT_JOB_THREADS` / `IMPORT_JOB_QUEUE` | 导入任务线程数与队列容量，默认 `2` / `16` |
| | `IMPORT_SSE_TIMEOUT` / `IMPORT_SSE_POLL` | SSE 超时与轮询间隔，默认 `3m` / `300ms` |
| | `IMPORT_JOB_STALE_TIMEOUT` | 超时未完成任务回收阈值，默认 `10m` |
| 建模任务 | `MODELING_TASK_THREADS` / `MODELING_TASK_QUEUE` | 默认 `1` / `8` |
| | `MODELING_SSE_TIMEOUT` / `MODELING_SSE_POLL` | 默认 `3m` / `300ms` |
| | `MODELING_STALE_TIMEOUT` | 默认 `35m` |
| | `MODELING_INPUT_MAX_BYTES` | 单次输入上限，默认 `67108864`（64 MB） |
| 建模引擎 | `MODELING_ENGINE_ENABLED` | 默认 `true` |
| | `MODELING_DOCKER` / `MODELING_IMAGE` | Docker 可执行文件与镜像，默认 `docker` / `geomine3d/modeling-engine:0.1.0` |
| | `MODELING_CPUS` / `MODELING_MEMORY` / `MODELING_PIDS` | 容器资源限制，默认 `2` / `4g` / `256` |
| | `MODELING_TIMEOUT` / `MODELING_WORK_ROOT` / `MODELING_KEEP_WORK` | 单任务超时 `30m`、工作目录（默认系统临时目录）、默认不保留工作目录 |
| | `MODELING_NETWORK` | 默认 `none` |

Docker Compose 还使用 `APP_PORT`（默认 `8080`）、`MYSQL_PORT`（`3306`）、`REDIS_PORT`（`6379`）、`MINIO_PORT`（`9000`）、`MINIO_CONSOLE_PORT`（`9001`）与 `GEOMINE_PREFIX`（容器名前缀）等变量。启动 / 守护脚本的本地覆盖放在未入库的 `backend-java/.env.guard.local`（`KEY=VALUE`）。

### 前端（`GeoMine3D/`）

| 变量 | 说明 |
|---|---|
| `VITE_JAVA_API_BASE` | 前端请求前缀，默认 `/java-api/v1` |
| `VITE_JAVA_BACKEND_URL` | Vite 代理目标，默认 `http://127.0.0.1:18080`（可在 shell 环境变量中覆盖） |
| `VITE_SECTION_SOURCE` | 默认 `java`；仅开发 / 验收集使用 `fixture` 切换到冻结剖面夹具 |
| `VITE_JAVA_PROJECT_ID` / `VITE_JAVA_VERSION_ID` | 首屏默认项目与固定版本；留空时由项目 `activeVersionId` 解析 |
| `VITE_JAVA_USERNAME` / `VITE_JAVA_PASSWORD` | 登录凭据（放 `.env.java.local`，不入库） |
| `VITE_JAVA_TOKEN` | 静态 JWT（优先于用户名 / 密码登录） |
| `VITE_DEBUG_UI` | 开启调试界面（默认关闭；静态构建不启用调试桥） |
| `window.__GEOMINE_RUNTIME_CONFIG__` | 静态分发运行期配置（`dist/runtime-config.js`），优先于构建期环境变量 |

> 说明：项目数据源默认且生产唯一为 Java；`fixture` 仅用于本地夹具调试与自动化验收。沉陷对比入口由 Java 沉陷场清单与设备能力动态决定，无需前端构建开关。

---

## 数据与坐标约定

### 坐标系与显示变换

- 位置坐标为**高斯-克吕格（Gauss-Kruger）**工程坐标（CGCS2000 3° 带，x 东 / y 北 / z 高程，单位米）。
- 演示项目原点来自交付包 `catalog.json` 的 `origin_restore`：`X 37428072.485`、`Y 4300144.085`、`Z 1149.659`（项目记录中持久化同一起点）。
- 显示竖向倍率基准为 `20×`（由 catalog 提供）；该倍率仅影响显示，几何求交、面积、IDW、沉陷采样与缓存键均使用真实工程米。
- 归一化到 Three.js 的映射关系：

  ```text
  three_x = geo_x - cx
  three_y = geo_z - cz   // 高程向上
  three_z = geo_y - cy
  ```

- 相机初始位置 `(0, 2000, 6000)`、FOV `50`、近裁剪面 `1`、远裁剪面 `500000`、轨道最大距离 `200000`。

### 钻孔与层段口径

- **全量实测资源**：182 孔 / 3268 层段（含 4 个零厚层段），来源版本 `8`；总进尺约 25,399.53 m，均值约 139.558 m，孔深范围 42.35–287.70 m。
- **冻结快照**：版本 `7` 为 12 孔 / 268 层段；版本 `8` 快照为 182 孔 / 765 层段。
- 建模双表输入约定：位置表 `name,x,y,z`（或中文别名），层段表规范字段 `hole/layer/top_depth/bottom_depth`；中文 `深度 / 厚度` 表按整表数据自动判定：
  - 若所有有效行 `厚度 >= 深度` → `top_bottom`（深度 = 层顶，厚度 = 层底）；
  - 否则 → `bottom_thickness`（深度 = 层底，厚度 = 层厚），转换 `top_depth = 深度 - 厚度` 并给出告警。
- 剖面 B—B′ 固定端点：`A = (37421672.485, 4300144.085)`、`B = (37434472.485, 4300144.085)`，长度 12,800 m；默认走廊半宽 300 m；默认结果 8 对象 / 27 环，净面积 2,262,880.18 m²，标高范围 1041.00–1293.34 m。
- 虚拟孔查询中点：`(37428072.485, 4300144.085)`；默认最近 8 孔 IDW，煤3-1 顶深 104.80 m / 底深 108.04 m / 厚度 3.23 m。

### 沉陷场（模拟数据）

- 演示版本 `7` 登记 1 场模拟沉陷场 `formal_8obj_pim_v1`：8 个对象、344,047 顶点、4 个阶段（0 / 3 / 6 / 12 个月），各阶段最大 `|dz|` 约为 `0 / 1.823 / 3.084 / 3.906 m`。
- 数据布局：`float32`，`layer-major → stage-major → vertex-major → xyz`，单位米；位移数组与 manifest / npz 均按 SHA-256 内容寻址存储。
- `dataKind=simulated`、`unit=m`，界面与溯源固定展示模拟声明：

  > 模拟数据：按概率积分法/高斯型下沉盆地生成的演示位移场，不是实测沉陷，不得作为矿山开采沉陷实测成果引用。

- 沉陷场由 `tools/settlement/` 的生成、核验与登记脚本准备，详见 [`tools/settlement/README.md`](./tools/settlement/README.md)。
- 工作面 / 巷道辅助模型垂向配准偏移 `+0.321506 m` 已包含在 GLB 节点矩阵中，浏览器不再重复偏移。

---

## API 概览

Java 后端统一前缀 `/api/v1`；前端经 `/java-api` 代理访问。成功响应为 `{ data }`（列表附加 `meta`），错误为 `{ code, message, details, requestId }`，响应头返回 `X-Trace-Id`。除登录外均需 `Authorization: Bearer <JWT>`。

### 认证与账户

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/v1/auth/login` | 登录获取 JWT（`username` / `password` → `data.accessToken`） |
| GET | `/api/v1/auth/me` | 当前登录账户 |
| GET / POST | `/api/v1/users` | 账户列表 / 创建 |
| PATCH | `/api/v1/users/{id}` | 启用、停用或调整角色（ADMIN） |

### 项目、版本与发布

| 方法 | 路径 | 说明 |
|---|---|---|
| GET / POST | `/api/v1/projects` | 项目列表 / 创建 |
| GET / PATCH / DELETE | `/api/v1/projects/{projectId}` | 项目详情 / 更新 / 归档 |
| GET / POST | `/api/v1/projects/{projectId}/versions` | 版本列表 / 创建草稿 |
| GET | `/api/v1/projects/{projectId}/versions/{versionId}` | 版本详情（标签、展示倍率、原点、资产等） |
| DELETE | `/api/v1/projects/{projectId}/versions/{versionId}` | 删除非活动历史版本（清理版本级依赖并回收无引用 blob；活动/资源源/最后版本 `409`；`VERSION_WRITE`） |
| POST | `/api/v1/projects/{projectId}/versions/{versionId}/publish` | 发布版本（READY，乐观锁） |
| POST | `/api/v1/projects/{projectId}/versions/{versionId}/rollback` | 回滚活动版本 |
| GET | `/api/v1/projects/{projectId}/version-publications` | 发布 / 回滚履历 |

### 资产、交付包与钻孔

| 方法 | 路径 | 说明 |
|---|---|---|
| GET / POST | `/api/v1/projects/{p}/versions/{v}/assets` | 版本资产列表 / 上传 |
| GET / PATCH / DELETE | `/api/v1/projects/{p}/versions/{v}/assets/{assetId}` | 资产详情 / 修改 / 删除 |
| GET | `/api/v1/projects/{p}/versions/{v}/assets/{assetId}/file?variant=render\|shell\|vtu` | 下载资产文件 |
| GET / POST | `/api/v1/projects/{p}/versions/{v}/auxiliary-models` | 巷道 / 工作面辅助模型列表 / 上传 |
| GET | `/api/v1/projects/{p}/versions/{v}/auxiliary-models/{id}/file` | 下载辅助模型 |
| GET | `/api/v1/projects/{p}/versions/{v}/boreholes?scope=SNAPSHOT\|RESOURCE` | 钻孔与层段（默认冻结快照；`RESOURCE` 返回全量 182 孔 / 3268 段） |
| POST | `/api/v1/projects/{p}/package-imports` | 同步导入交付包（multipart：包文件 + 可选钻孔快照） |
| POST | `/api/v1/projects/{p}/package-imports/async` | 异步导入，返回 `202` 与任务 ID |
| GET | `/api/v1/projects/{p}/package-imports/{importRunId}` | 导入任务状态与结果 |
| GET | `/api/v1/projects/{p}/package-imports/{importRunId}/events` | 导入进度 SSE |
| GET | `/api/v1/projects/{p}/audit-events` | 项目审计事件（导入、发布、回滚、建模等） |

### 分析、沉陷场与书签

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/v1/projects/{p}/analysis/section` | 剖面求交：任意线或 B—B′，返回对象、环、面积、走廊钻孔与算法版本 |
| POST | `/api/v1/projects/{p}/analysis/section-boreholes` | 剖面走廊钻孔（按半宽筛选、投影里程、偏距与层段） |
| POST | `/api/v1/projects/{p}/analysis/virtual-borehole` | 虚拟钻孔：指定点 IDW 邻孔与逐层顶底深 / 厚度 |
| GET / POST | `/api/v1/projects/{p}/versions/{v}/settlement-fields` | 沉陷场列表 / 登记（multipart：`fieldName`、`manifest`、`data`、可选 `npz`） |
| GET | `/api/v1/projects/{p}/versions/{v}/settlement-fields/{fieldId}/manifest` | 沉陷场 manifest（ETag） |
| GET | `/api/v1/projects/{p}/versions/{v}/settlement-fields/{fieldId}/data` | 沉陷场位移数组（ETag） |
| GET | `/api/v1/projects/{p}/versions/{v}/settlement-fields/{fieldId}/profile` | 任意剖面线沉陷采样（`ax/ay/bx/by/stage`，可选 `layer`、`samples`） |
| GET / POST | `/api/v1/projects/{p}/section-bookmarks` | 剖面书签列表 / 创建 |
| GET / PUT / DELETE | `/api/v1/projects/{p}/section-bookmarks/{bookmarkId}` | 书签详情 / 更新 / 删除 |
| GET / PUT | `/api/v1/projects/{p}/versions/{v}/visual-preferences/me` | 个人视觉偏好读取 / 保存（ETag / `If-Match` 乐观并发） |

### 建模任务与服务探针

| 方法 | 路径 | 说明 |
|---|---|---|
| POST / GET | `/api/v1/projects/{p}/modeling-tasks` | 提交建模任务（multipart 双表 + 参数）/ 任务列表 |
| GET | `/api/v1/projects/{p}/modeling-tasks/{taskId}` | 任务详情、阶段进度、结果与关联版本 |
| GET | `/api/v1/projects/{p}/modeling-tasks/{taskId}/audit` | 建模任务审计链 |
| POST | `/api/v1/projects/{p}/modeling-tasks/{taskId}/retry` | 失败任务重试（同输入可重跑） |
| GET | `/api/v1/projects/{p}/modeling-tasks/{taskId}/events` | 任务进度 SSE |
| GET | `/actuator/health/readiness` / `/actuator/health/liveness` | 就绪 / 存活探针（MySQL、Redis、MinIO、Flyway 校验） |
| GET | `/v3/api-docs`、`/swagger-ui.html` | OpenAPI 文档与 Swagger UI |

### 权限摘要

- `ADMIN`：全部接口（含用户管理、沉陷场登记、建模任务与审计）。
- `EDITOR`：项目 / 版本 / 资产 / 包导入 / 书签读写等业务操作。
- `VIEWER`：只读查询；书签仅可读自己名下记录，写操作返回 `403`。
- 未认证返回 `401`；跨项目 / 版本 / 对象访问返回 `404`；版本非 READY 或已密封返回 `409`。

完整字段、错误码与权限矩阵见 [`backend-java/README.md`](./backend-java/README.md)。

---

## 测试与验证

> 推送 `dev` 或提交 PR 时，GitHub Actions 会自动执行后端测试与前端构建；`dev` 通过后按需自动部署到部署机，详见 [`docs/CI_CD.md`](./docs/CI_CD.md)。

### 后端测试

```powershell
cd backend-java
$env:DOCKER_HOST = 'npipe:////./pipe/dockerDesktopLinuxEngine'   # Windows + Docker Desktop 必要时
mvn test
```

- 覆盖 JUnit 5 单元 / 契约测试、Testcontainers MySQL 与 Redis、MockMvc 接口契约、Golden 剖面对照、主链 E2E 与 OpenAPI 完整性。
- 当前基线（含本分支新增 `VersionDeletionApiTest` 7 项）：**267 项，264 通过、3 跳过、0 失败**（3 项跳过来自外部正式包 / 训练夹具不在本机时的按需跳过）。
- Golden 基准校验（纯标准库，不依赖建模引擎）：

  ```bash
  python backend-java/tools/golden/verify_golden.py
  ```

- 实机主链 E2E（需 Java 18080 与依赖服务运行）：

  ```bash
  python backend-java/tools/e2e/main_chain.py --base-url http://127.0.0.1:18080 \
    --package <12-04 正式融合包目录> --bench --iterations 30
  ```

### 前端构建

```powershell
cd GeoMine3D
npm run build          # vue-tsc -b && vite build，产物 dist/
npm run preview -- --host 127.0.0.1 --port 5190 --strictPort
```

交付构建会自动剔除 `fixtures`、`samples`、`templates` 等开发资源，且不打包调试桥与明文凭据。

### 浏览器验收脚本（`tools/`）

`tools/` 下提供 32 个 `verify-*.mjs` 浏览器验收脚本及配套工具（`capture-*.mjs`、`run-*.ps1`、沉陷生成/核验/登记脚本、BVH 基准等），基于本机 Chrome + CDP 运行，要求 Java `18080` 与对应前端服务（`5185` 开发服或 `5190` 静态预览）已就绪：

| 类别 | 覆盖内容 |
|---|---|
| 交付与网络验收 | 规范深链、禁用路径 404、静态 dist 洁净、网络请求审计、1920×1080 与 1280×800 两尺寸主流程、白底出图与脚本 API |
| 分析工具 | 勘探线剖面与填充、虚拟钻孔、三轴剖切、测距、沉陷场阶段动画与帧导出 |
| 资源与表达 | 资源树 182 孔 / 3268 段与冻结 12 / 268 切换、标量着色、透明度映射、标签、预设视图、正交投影、动画 |
| 统计与联动 | 统计四视图、双来源切换、分箱与筛选、剖面 / 三维联动、书签恢复 |
| 性能与数据 | BVH 拾取基准、Golden 数据对比、沉陷场 manifest / 数据核验 |

常用运行方式：

```powershell
# 开发服交付验收（5185）；脚本按 tools/ 目录内名称匹配
$delivery = (Get-ChildItem tools -Filter 'verify-*delivery*.mjs').FullName
node $delivery --mode=dev --base=http://localhost:5185 --out=docs/acceptance-dev.json

# 静态预览交付验收（5190）
node $delivery --mode=static --base=http://localhost:5190 --out=docs/acceptance-static.json

# 全量回归编排（依次运行各专项验收脚本并汇总结果）
$regression = (Get-ChildItem tools -Filter 'run-*regression*.ps1').FullName
powershell -NoProfile -ExecutionPolicy Bypass -File $regression
```

> 验收脚本输出默认写入 `docs/` 下对应主题目录；各专项脚本的具体前置、环境变量与证据位置以脚本头部注释及 `docs/` 内说明为准。

---

## 文档索引

| 文档 / 位置 | 内容 |
|---|---|
| [`backend-java/README.md`](./backend-java/README.md) | Java 后端接口清单、RBAC、配置项、Flyway 数据库结构变更与测试覆盖 |
| [`modeling-engine/README.md`](./modeling-engine/README.md) | 建模计算引擎输入输出契约、参数、镜像与验证 |
| [`docs/`](./docs/) | 设计契约、验收证据、截图与专题记录总目录 |
| [`docs/java-backend/`](./docs/java-backend/) | Java 后端拆解、建模输入契约、建模任务、沉陷场、Golden 与验收记录 |
| [`docs/可视化功能增强说明.md`](./docs/可视化功能增强说明.md) | 三维可视化、表达方式、标量着色与交互说明 |
| [`docs/沉陷对比功能开发全记录.md`](./docs/沉陷对比功能开发全记录.md) | 沉陷对比交互、阶段动画与验证过程 |
| [`docs/Redis任务队列与进度推送.md`](./docs/Redis任务队列与进度推送.md) | 异步任务、SSE 进度与缓存设计 |
| [`docs/F2_BVH拾取加速实测.md`](./docs/F2_BVH拾取加速实测.md) | BVH 拾取加速实测数据与结论 |
| [`docs/F3_LINKAGE_BOOKMARK.md`](./docs/F3_LINKAGE_BOOKMARK.md) | 剖面联动与书签恢复验证 |
| [`docs/远程调试MCP指南.md`](./docs/远程调试MCP指南.md) | 本机开发调试指南 |
| [`docs/CI_CD.md`](./docs/CI_CD.md) | GitHub Actions 持续集成（后端测试 + 前端构建）与部署机 self-hosted runner 自动部署说明 |
| [`tools/settlement/README.md`](./tools/settlement/README.md) | 模拟沉陷场生成、核验与登记脚本 |
| [`tools/bvh-benchmark/README.md`](./tools/bvh-benchmark/README.md) | BVH 性能基准工具使用说明 |
| [`GeoMine3D/public/fixtures/README.md`](./GeoMine3D/public/fixtures/README.md) | B—B′ 剖面开发夹具说明 |
| [`AGENTS.md`](./AGENTS.md) / [`CLAUDE.md`](./CLAUDE.md) | 仓库协作约定与代理说明 |
