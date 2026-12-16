# GeoMine3D 前端页面与功能重规划

调查基线为 `gemine3d-phase2-delivery` 的 `9199235`，同步对照后续文案提交 `536f05f` 与待合并沉陷提交 `5a158a1`。本文是实施方案。产品以锦界正式 8 对象项目为首个验收样本。**Java 是唯一业务后端**，负责项目、版本、资产和分析的业务入口，以及权限、持久化和溯源。Python 保留建模、模拟场生成等计算职责，由 Java 编排或接收可追溯产物。

## 1. 现有页面与功能入口

| 时期 / 页面 | 路由与当前状态 | 组件及主要入口 |
|---|---|---|
| 首版项目中心 | 原 `/ → /projects`，使用 FastAPI。二期加了 Java 项目、版本及总览入口。二期.5 将 `/`、`/projects` 和未知路由重定向到工作台 | `ProjectCenterView` 仍有项目卡和旧导入/建模/新建弹窗。当前项目与版本选择在工作台头部。[二期路由设计](java-backend/UI_DESIGN_PHASE2.md#L46-L60) · [项目中心源码](../GeoMine3D/src/views/ProjectCenterView.vue#L18-L84) · [现行路由](../GeoMine3D/src/router/index.ts#L19-L57) |
| 首版工作台 | `/workspace/:projectId`。旧工具箱「分析」内选两点，第二点落定弹出勘探线剖面图，亦可手动重开和导出 PNG | `SceneCanvas`、`ResourceExplorer`、`PropertyPanel`、`AnalysisDock`。资源树加载、场景切换、钻孔柱、轴剖切、测距/标注；旧统计、储量、等值线调用 FastAPI。参见首版提交 `9dbac63`、`2c504f8`。[旧对话框与导出](../GeoMine3D/src/views/GeoWorkspaceView.vue#L135-L145) · [工具箱旧定义](../GeoMine3D/src/components/three/SceneCanvas.vue#L2290-L2317) · [旧分析 API](../backend/app/api/v1/analysis.py#L49-L161) |
| F1/F3、二期工作台 | 同一工作台路由并支持 `?version=&mode=`。现行顶栏「浏览 / 剖面 / 虚拟孔 / 测量」，底部仍有「场景概览 / 钻孔柱状图 / 剖面填充 / 虚拟钻孔 / 测量与标注 / 体积与储量 / 属性表 / 性能」 | `SceneCanvas` 保留显示/视角/竖向倍率/轴剖切/模拟沉陷等工具。底部挂 `SectionProfileChart`、`VirtualBoreholePanel`、`BoreholeChart` 等。右侧 `InspectorPanel` 展示对象和分析参数。Java 底部统计提示去大屏，钻孔资源树仍受源门控。[U03](java-backend/U03_OVERVIEW_THESIS.md#L75-L82) · [页签](../GeoMine3D/src/components/workspace/AnalysisDock.vue#L179-L192) · [Java 钻孔门控](../GeoMine3D/src/components/workspace/ResourceExplorer.vue#L191-L235) |
| 二期总览大屏 | `/overview/:projectId?version=`，当前从工作台「大屏」进入 | `OverviewView` + `ModelStage` + ECharts。项目/版本、KPI、可旋转模型、厚度及孔口高程分布、版本动态、全屏和进入工作台。[U03 数据流](java-backend/U03_OVERVIEW_THESIS.md#L61-L71) · [现行路由](../GeoMine3D/src/router/index.ts#L48-L53) |
| 二期白底出图 | `/thesis/:projectId/:figureId?version=&clean=`。兼容 `?capture=fig5-6` 和 `/thesis/:projectId?fig=`；图号 5-4 至 5-8 | `ThesisCaptureView` 复用 `ModelStage` 和 `PaperSectionChart`，按图号导出 PNG 与 provenance。图 5-6 是固定剖线论文视图。[路由](../GeoMine3D/src/router/index.ts#L59-L97) · [图号配置](../GeoMine3D/src/capture/presets.ts#L50-L128) · [导出契约](java-backend/PHASE2_DELIVERY.md#L342-L349) |
| 二期建模任务 | `/projects/:projectId/modeling?job=`，`VITE_MODELING_ENABLED` 默认关闭，深链回工作台并提示 | `ModelingTaskView` 保留双表上传、进度、诊断、重试、READY 版本入口。[任务页](../GeoMine3D/src/views/ModelingTaskView.vue#L158-L227) · [路由开关](../GeoMine3D/src/router/index.ts#L118-L127) |
| 本地演示与历史兼容 | `/workspace/local` 用于开发验收，数据源取环境或显式配置。历史 `?source=python` 现解析为 fixture。调试桥默认关闭 | fixture 剖面冻结在 B—B′，旧 FastAPI 页面和请求代码仍在仓库。Java 上下文切换时释放旧会话。[数据源规则](../GeoMine3D/src/api/workContext.ts#L57-L109) · [收整记录](phase2-ui5-captures/README.md#L20-L29) |

## 2. “勘探线剖面图打不开”的调查结论

**确认有两处回归。旧弹窗在常规 UI 中失去入口，新版底部图可打开，但缺少沿线实测钻孔叠画和任意端点编辑入口。** 两条路径的状态、数据源与出图组件不同。

1. **旧弹窗。** `SceneCanvas.toggleSectionTool()` 启动两点模式，拾取时写入 `sceneStore.sectionState.pointA/pointB`。工作台 watch 第二点，打开 `workspace.sectionDialogVisible`。老工具箱亦可触发 `section-chart → openSectionDialog()`。弹窗把 `boreholeStore.list` 中有孔位和层段的钻孔投影到里程轴，按 ±300 m 筛选并允许线端外 50 m，再请求 FastAPI `POST /projects/{p}/analysis/section`，输入为 `ax/ay/bx/by`，渲染分层闭合壳结果及投影孔。Java 接入后该弹窗明确跳过 FastAPI 请求，同时 Java 资源树不装载首版钻孔列表，强制打开也缺少相应数据。[点选链路](../GeoMine3D/src/components/three/SceneCanvas.vue#L1410-L1461) · [投影与源判断](../GeoMine3D/src/views/GeoWorkspaceView.vue#L469-L515) · [自动打开及渲染](../GeoMine3D/src/views/GeoWorkspaceView.vue#L681-L721) · [FastAPI 客户端](../GeoMine3D/src/api/workspace.ts#L333-L341)
2. **F1/F3 新版同屏图。** `?mode=section` 和顶栏模式打开 `AnalysisDock` 的「剖面填充」，由 `sectionStore.line` 持有 A/B、走廊半宽、保留侧，`sectionStore.result` 同时供 ECharts `SectionProfileChart` 与 Three.js `SectionFillManager` 使用。Java 请求体是 `modelVersionId/a/b/corridorHalfWidthM`。fixture 只认精确 B—B′；Java 可算任意工程坐标线。图表只画环和轮廓并联动对象，没有沿线孔序列。Java 已有 `POST /analysis/section-boreholes`，设计稿明确要求同屏请求，但当前工作台未接；资源树的“按走廊返回”文案不能作为前端已消费该接口的证据。白底 `PaperSectionChart` 已有从版本快照投影孔的独立实现，可用作叠画视觉参考。[模式](../GeoMine3D/src/views/GeoWorkspaceView.vue#L817-L829) · [新版图](../GeoMine3D/src/components/workspace/AnalysisDock.vue#L48-L53) · [环序列](../GeoMine3D/src/components/workspace/SectionProfileChart.vue#L94-L151) · [Java/fixture 适配](../GeoMine3D/src/api/section.ts#L126-L167) · [Java 走廊 API](../backend-java/src/main/java/com/geomine3d/api/analysis/AnalysisController.java#L22-L50) · [二期约定](java-backend/BREAKDOWN_PHASE2.md#L176-L186) · [白底投影](../GeoMine3D/src/components/capture/PaperSectionChart.vue#L45-L74)
3. **收整与场景整合的影响。** 对照 `git diff e849829^ e849829`，`e849829` 将 `section`、`measure`、`analysis` 三组从工具箱渲染名单排除，也忽略这些 `?toolbox=` 值。旧两点开关、旧「打开剖面图（沿线钻孔）」和 F3「剖面线端点拖拽」因此一并隐藏；事件处理、旧弹窗和新版环图均保留。顶栏模式段在宽度 ≤1000 px 时还会隐藏。合并 `9199235` 引入轴切封口与互斥逻辑，开启轴切会退出勘探线裁剪，开启填充会释放轴切封口，旧入口仍未恢复。后续 `536f05f` 对 `SceneCanvas` 和 `ResourceExplorer` 仅改说明文字。在需要排查“轴切后填充面消失”时，按互斥状态复核；旧弹窗入口丢失可追溯到 `e849829`。[过滤与旧控件](../GeoMine3D/src/components/three/SceneCanvas.vue#L2051-L2061) · [F3 端点开关](../GeoMine3D/src/components/three/SceneCanvas.vue#L2164-L2180) · [事件处理保留](../GeoMine3D/src/components/three/SceneCanvas.vue#L2450-L2505) · [窄屏样式](../GeoMine3D/src/views/GeoWorkspaceView.vue#L1446-L1466) · [互斥记录](scene-integration/README.md#L80-L85)
4. **本轮只读实测。** 复用相邻交付工作区的 Java/Vite 服务，在 Orca 浏览器以 1440×900 打开 `/workspace/7?version=7&mode=section&toolbox=analysis`。底部剖面图 canvas 存在，右侧显示 **8 对象 / 27 环**，性能记录中 Java `analysis/section` 为 200，没有 `section-boreholes` 请求，画面没有旧弹窗按钮和端点拖拽入口。相邻工作区对该链路的源码差异为说明文案。本轮未在任务工作区另启整套服务，未获取业主报障时的具体 URL、版本或报错。其他版本环数以该版本参考为准，V02 真机曾返回 31 环。[W6 图表证据](java-backend/W6_ASSETS_BINDING.md#L109-L134) · [V02 验收](java-backend/PHASE2_DELIVERY.md#L331-L341)

**修复建议（优先交付）**。工作台统一入口「分析 → 勘探线剖面」。保留同屏图，补齐两点选线、拖端点、工程坐标输入、走廊半宽、保留侧、全屏展开和 PNG。以 `sectionStore.line` 生成一个不可变请求快照，同时请求两条现有 Java API。按版本、请求序号、端点及走廊宽度校验回包，3D 填充与 2D 环共用结果，2D 再叠画同快照钻孔。环图成功而走廊失败时仍展示环图，标出孔资料请求失败并可同源重试。拖动时本地预览，沿用 F3 请求合并/取消，松手必须提交最终端点；旧线结果保留时显示其端点和“计算中”状态。新入口验证后，把旧工具和对话框收敛到统一分析入口，历史 `mode=section|bookmarks` 保留可达。 [F3 请求时序](F3_LINKAGE_BOOKMARK.md#L21-L45)

验收兼顾图表和裁剪两个状态。现有底部页签挂载时会自行加载环图，顶栏模式或深链还会启用 3D 填充。合并入口后，提供明确的「显示 3D 填充」开关，让用户可以保留 2D 结果并切换到轴切。保留旧弹窗的沿线孔、里程读数和 PNG 行为，沿线入选口径统一到 Java 服务的线段范围与横向偏距。 [底部图加载](../GeoMine3D/src/components/workspace/SectionProfileChart.vue#L203-L217) · [顶栏模式](../GeoMine3D/src/views/GeoWorkspaceView.vue#L252-L267) · [Java 走廊判断](../backend-java/src/main/java/com/geomine3d/domain/analysis/AnalysisService.java#L219-L239)

## 3. 推荐信息架构

| 区域 | 页面与操作 |
|---|---|
| 顶栏 | 项目、明确版本、活动/历史状态。版本选择、分享深链、「大屏」「白底出图」位于二级菜单，已加载版本始终可辨认。 |
| 左侧模块导航 | **模型 / 分析 / 统计**。模型打开资源树，分析列五个任务，统计进入同版本仪表板。窄屏用始终可见的模块菜单与抽屉。 |
| 中央 | 工作台常驻一个 3D 场景。模型与分析共用相机、资源实例、选择、图例。视角、回正、坐标读数是场景快捷控件。统计可扩到全宽，返回场景恢复视角。 |
| 右侧 | 模型模块呈现当前对象/类别的可视参数，分析模块呈现当前工具参数；切换目标时显示其名称、类型和版本。 |
| 底部结果区 | 勘探线剖面、虚拟孔、沉陷剖线曲线、测距记录按任务显示，支持拖高和全屏查看。保留一个当前拾取工具，Esc 可退出，轴切与勘探线裁切互斥并显示切换反馈。 |

日常流程从默认工作台开始。加载资产后可直接调整对象属性或进入分析，统计与当前版本共享数据，用户无需在页面之间反复载入模型。保留 `/workspace/:projectId?version=&mode=` 及既有 `mode` 链接，新增模块深链可用 `mode=statistics` 和稳定的分析工具值。默认版本解析完成后写回 URL。当前 `deriveWorkContext` 在缺少显式 `source=java` 时可能优先取环境项目 ID，重构时让真实业务路由项目优先，环境项目只服务默认入口与旧本地脚本。 [现有解析](../GeoMine3D/src/api/workContext.ts#L77-L109)

大屏继续承担现场展示。将统计组件、口径和数据请求与工作台共用，大屏自身负责全屏编排、只读视图与回到同版本工作台。白底出图保留独立渲染和固定图号预设，复用剖面制图、工程坐标及资产适配器，出图前明确当前版本与分析参数。项目中心继续兼容跳转，项目选择由顶栏承担。建模页保留为版本生产入口，由既有开关及业务权限决定可达性。首版和夹具可保留为隔离验收入口，交付页按 Java 数据与权限显示每项能力的可用状态。 [收整后的路由](../GeoMine3D/src/router/index.ts#L38-L126)

## 4. 功能规格与验收

### 4.1 模型加载

资源树固定四组，支持搜索、组/单项加载、移除、显隐、定位和失败重试。每项区分未加载、排队、加载中、已加载、失败与本版本无数据。隐藏保留实例，移除释放几何/材质/纹理并允许重载。默认建议首屏加载正式 8 对象，钻孔和辅助模型由用户选择，并提供「一键加载」配置。按资源键合并重复请求，批量加载支持部分失败后重试。现有 `loadRequest` 是单槽位，移植初期沿用串行消费，稳定后再按容量做受控并发。切版本中止旧请求并释放旧场景，按新版本重新装载。[现有批处理](../GeoMine3D/src/components/workspace/ResourceExplorer.vue#L511-L543) · [加载状态](../GeoMine3D/src/stores/sceneStore.ts#L235-L262)

| 资源 | 来源与操作 | 验收 |
|---|---|---|
| 地层模型 | Java 版本资产清单与鉴权 render GLB。以对象 code 和层序绘制树及图例，默认材质色来自 catalog。支持单对象和全组加载。正式测算使用闭合壳分析轨，场景树按需提供闭合壳切换作为高级功能。 | 正式样本得到 L01、L02、U04F1、U04F2、U04F3、C22、L06、L07，顺序和名称与版本目录逐项一致。单项隐藏恢复及卸载重载生效；切换渲染轨后样式沿用同对象键。 [资产链路](java-backend/W6_ASSETS_BINDING.md#L15-L27) |
| 实测钻孔 | 复用 Java `GET /versions/{v}/boreholes` 快照，适配为 `BoreholeItem`，经 `BoreholeModelLoader` 显示分层实例。孔号查找、组/单孔加载、选中显示孔口/层段柱，走廊筛选只改变查询范围。 | 孔口坐标和竖向倍率与地层一致，深度沿孔向下；场景选孔和行/柱状图联动，重复加载同孔只保留一个实例。快照缺层段、零厚层或空项目呈现对应状态。 [快照客户端](../GeoMine3D/src/api/overview.ts#L25-L76) · [现有单孔/全孔加载](../GeoMine3D/src/components/workspace/ResourceExplorer.vue#L637-L669) |
| 巷道 | Java 版本资产新增辅助类型和配准元数据，沿用独立 GLB 加载器。支持整组显隐、单资产定位、独立加载或移除。 | 验证文件哈希、CRS、原点、GLB 轴向与真实米偏移，配准只应用一次；巷道与正式地层能同场显示。 |
| 工作面 | 与巷道同属版本辅助资产，来源锁定经确认的 QA 工程文件；显示工作面清单的细粒度取决于是否有稳定子对象编码。 | 工作面能与地层、巷道叠加，独立显隐和配色。缺个体编码时按 GLB 资产控制，具备编码后逐工作面控制。正式样本以批准的对齐文件和视图为准。 [QA 数据与配准](scene-integration/README.md#L42-L50) · [当前辅助注册](scene-integration/README.md#L86-L110) |

### 4.2 可视参数

右侧属性面板按「类别默认 / 对象覆盖」编辑，字段如下。列表眼睛与场景选中共用状态。属性修改即时预览，重置可恢复目录原色、原始透明度和该类别默认值。当前已有组透明度、地层颜色和对象显隐，巷道、工作面、钻孔与持久化需要补全。 [现有字段与编辑](../GeoMine3D/src/components/workspace/ResourceExplorer.vue#L25-L72) · [材质处理](../GeoMine3D/src/three/managers/LayerManager.ts#L15-L58)

| 字段 | 范围与交互 |
|---|---|
| 显隐、透明度 | 类别开关控制整个类别，对象保留自己的开关。透明度输入 0–100%，有效不透明度由基准材质、类别和对象因子相乘；0% 时退出拾取。批量透明度可预览、重置。 |
| 颜色 | 地层用目录原色或对象自定义色，钻孔默认保留分层色并可选统一色覆盖，巷道/工作面支持原材质色或统一色。明确“自定义显示色”。沉陷着色临时覆盖材质色，退出恢复用户配置。统计与论文默认目录配色。 |
| 线框、边缘、剖切参与 | “边缘线”和“三角网格线框”分别控制。按类别和有意义的对象配置，钻孔实例默认只提供柱体显示选项。对象是否参与裁切应用至已加载材质，工程分析对象集仍由版本及工具输入确定。 |
| 保存 | 即时修改进入会话草稿，显式保存为当前版本的个人视图配置；服务端按已登录用户及版本隔离。用稳定 `kind + code` 或孔快照标识管理覆写，同一资产的 render/shell/LOD 共用状态。共享默认配置待裁决。 |

验收覆盖类别显隐后恢复对象覆写、两对象独立改色/透明度、线框和裁切状态跨卸载/LOD 恢复、清除覆盖、保存后刷新及跨设备同账号恢复、并发编辑冲突提示、版本之间隔离。材质实例隔离，地层改色时钻孔原始岩性颜色和地质统计仍可追溯。分析高亮与 GPU 沉陷应可撤销恢复。

### 4.3 分析

| 功能和入口 | 参数与数据 | 验收 |
|---|---|---|
| 沉陷对比 | 「分析 → 沉陷对比」。同一机位的基线/当前阶段切换，0/3/6/12 月、夸大倍数、原色/竖向位移着色、单位 m、当前阶段最大值，明确“模拟数据 · 非实测”。`5a158a1` 的正式场和 GPU 实现待并入，Java 提供版本绑定 manifest、位移数据和可选采样曲线。处理 WebGL 能力不足、场缺失和哈希失配。 | 同一基线下各阶段能区分，阶段 0 和退出回到基线，原始 `position` 校验和恒定，切换项目或卸载释放 GPU 纹理。正式样本位移与 manifest 一致（末期最大约 3.906 m），场绑定校验逐对象 GLB/POSITION 哈希及顶点序。提示拾取和剖切基于基线几何；本批模拟场水平位移为 0。 [候选场证据，提交 5a158a1 的 docs/formal-settlement-field.md:19–39、67–101] |
| 虚拟钻孔 | 「分析 → 虚拟钻孔」。从剖线中点、地图点选或输入工程坐标，右侧显示采样位置、方法及参数、邻孔与距离、来源；下方显示估计层柱及煤3-1 顶/底埋深和厚度。调用同版本 Java `POST /analysis/virtual-borehole`，默认沿用服务端 IDW 最大 8 邻孔。 | 固定中点与实际点选分别发出对应坐标，请求回包带目标版本并可追溯邻孔。显示估计标识，邻孔或层段不足有空状态，快速换点只落最新结果。 [客户端](../GeoMine3D/src/api/virtualBorehole.ts#L85-L121) · [现有取样与取消](../GeoMine3D/src/stores/virtualBoreholeStore.ts#L66-L150) |
| 勘探线剖面 | 「分析 → 勘探线剖面」。B—B′、重新选两点、端点拖动/输入、半宽、保留侧、钻孔及分层显隐、高亮、缩放、展开、PNG、书签。两条 Java 分析 API 同线、同版本。里程 `s` 从 A 增大至 B，标高用真实米；投影孔按服务端 `sM`、偏距和层段标高绘制。 | 正式 Golden 用精确 A(37421672.485, 4300144.085) → B(37434472.485, 4300144.085)，12800 m、半宽 300 m，对照 8 对象 / 27 环及走廊 12 孔 / 268 段；保留内环和独立体，2D/3D 可双向定位。同一条新线拖动/手输可重算，结果与松手末帧一致，左右切换准确。测空走廊、无交集、401/403、版本切换和单接口失败。 [精确线](../GeoMine3D/src/api/section.ts#L50-L59) · [W4 走廊实测](java-backend/W4-ACCEPTANCE.md#L105-L120) · [F3 联动](F3_LINKAGE_BOOKMARK.md#L7-L17) |
| 实时三轴剖切 | 「分析 → 轴向剖切」。首版范围为沿 X/Y/Z 三轴任选一个活动平面，滑块、工程坐标输入、保留侧、封口、重置。UI 明确工程 X、工程 Y、高程 Z 与场景轴之间的映射。拖动即时更新 clipping plane，节流重建 cap，沿用 `ClipTool`、`AxialCapManager`，本操作在客户端执行。 | 三个轴均按工程方向及实际标高切开，翻转保留侧、退出释放封口。正式 8 对象现场记录拖动响应、封口重建与模型加载后重建。增加带洞和 LOD 样本的验收，现有封口按环独立三角化，带洞数据需要正确分组和验证。 [当前控件](../GeoMine3D/src/components/three/SceneCanvas.vue#L2137-L2161) · [封口证据及局限](scene-integration/README.md#L139-L179) |
| 测距 | 「分析 → 测距」。两点拾取、取消尚未完成的记录、单条/批量清除、记录列表和 CSV。展示 P1/P2 三维工程坐标及工程距离，显示距离可展开查看。沿用 `MeasureTool`、BVH 和现有记录功能，纯客户端。 | 固定点例独立核算工程距离，改变显示倍率时工程距离保持一致；无工程原点时标为局部坐标。测距工具退出后恢复普通拾取；若沉陷已启用，标出几何基准。 [工程距离实现](../GeoMine3D/src/three/tools/MeasureTool.ts#L215-L229) · [U01 交互设计](java-backend/UI_DESIGN_PHASE2.md#L220-L233) |

### 4.4 统计

「统计」模块提供版本级 KPI（地质对象数、地层单元数、实测钻孔数、钻孔层段数）及层段厚度、孔口高程两张直方图。对象数量过滤地层类资产，地层单元按版本目录层位编码或已定义的层位标识去重，巷道/工作面/位移场单列，当前已加载对象数明确标为场景状态。钻孔计快照中的实测孔，层段计纳入快照的全部层段；直方图标注单位 m、分箱区间及有效/缺失样本数。图表可回到同版本对象/钻孔清单。数据与大屏共用 `overview.ts`，首期在前端从版本清单及快照聚合，按版本显示来源和范围。旧储量、工况等统计待确定 Java 版本化数据与方法后再纳入。 [现有聚合及图表](../GeoMine3D/src/views/OverviewView.vue#L334-L365) · [厚度与高程](../GeoMine3D/src/views/OverviewView.vue#L480-L557) · [旧统计分工](java-backend/BREAKDOWN_PHASE2.md#L176-L186)

验收要求 KPI 与同版本 API 可独立复算，两图分箱计数之和等于有效样本数。测试真实零、空快照、局部接口失败后重试、切版本慢响应、加入辅助资产后地质 KPI 稳定，以及程序显示端与大屏的一致性。发布动态按 Java 发布记录展示，不用资产更新时间推断。

## 5. 组件与代码处置

| 处置 | 组件 / 模块 | 规划 |
|---|---|---|
| 保留 | `src/three/core`、`ModelManager`、`LayerManager`、`SelectionManager`、GLB/钻孔/工作面加载器、`ClipTool`、`AxialCapManager`、`MeasureTool`、`SectionLineManager`、`SectionFillManager`、LOD、BVH | 保持坐标和资源释放的工程能力，补类别与稳定对象键的样式适配。把模式、选点和重算交给工具编排，场景继续处理绘制和拾取。[场景封口调度](../GeoMine3D/src/components/three/SceneCanvas.vue#L1024-L1097) |
| 改造 | `GeoWorkspaceView`、`SceneCanvas`、`ResourceExplorer`、`InspectorPanel`、`PropertyPanel`、`AnalysisDock` | 搭新页面骨架，资源树和分析各有主入口。将三维工具控件迁到分析任务或场景快捷区。现有图例、记录、对象属性用于新 panel。完成入口、深链与脚本迁移以后清理旧剖面弹窗的重复逻辑。 |
| 改造 | `SectionProfileChart`、`PaperSectionChart`、`BoreholeChart`、`VirtualBoreholePanel`、`SectionBookmarkPanel` | 提取共享剖面环、钻孔投影和标高/里程图表构造，ECharts 保留交互主题和白底主题。钻孔/虚拟孔柱保留各自数据口径。书签仍走 Java CRUD，视图风格状态由样式配置管理。 [书签口径](F3_LINKAGE_BOOKMARK.md#L47-L75) |
| 改造 | `OverviewView`、`ThesisCaptureView`、`ModelStage`、`api/overview.ts` | 共用统计口径、图表组件、已鉴权的资产加载和剖面构造。屏幕展示使用现有轻量舞台，白底保留图号、导出与 provenance。 |
| 保留并扩展 | `workContextStore` / `api/workContext.ts`、`sceneStore`、`boreholeStore`、`sectionStore`、`virtualBoreholeStore`、`bookmarkStore`、`settlementStore`，及 `javaClient/javaAssets/section/virtualBorehole/bookmarks` | 同一工作上下文贯穿资产与分析。剖面扩展走廊结果与两路状态；Scene store 负责已加载对象和工具状态；`workspace.ts` 的历史 FastAPI 业务调用退出交付工作流。 |
| 新建或并入 | 模块导航和工具入口、对象样式编辑与配置 store、共享统计卡片/图表、Java 辅助和沉陷资产适配、候选 `SettlementFieldManager` / `SettlementProfilePanel` | 一次建立样式覆盖与能力判断，由统一资产类型、版本和权限驱动页面。正式场并入时保留视觉对比算法和释放行为，迁移数据读取。 |

## 6. 数据接口与迁移

下表路径以 Java 业务前缀 `/api/v1` 表示，前端经 `javaClient` 与 Vite 代理访问。建议 `{p}`、`{v}` 分别固定为项目/版本 ID，显式传入分析请求。版本变动清除旧上下文缓存，读取错误给出可追溯的原因及重试入口。

| 状态 | 接口或数据 | 所需工作 |
|---|---|---|
| Java 已有 | `GET /projects`、`/projects/{p}`、`/projects/{p}/versions[/{v}]`、`/version-publications`（项目下） | 保留。统一项目和版本深链、活动解析、权限状态；统计和大屏共用版本元数据。 [项目](../backend-java/src/main/java/com/geomine3d/api/project/ProjectController.java#L33-L68) · [版本](../backend-java/src/main/java/com/geomine3d/api/version/VersionController.java#L26-L54) · [发布记录](../backend-java/src/main/java/com/geomine3d/api/version/PublicationController.java#L56-L62) |
| Java 已有 | `GET /projects/{p}/versions/{v}/assets`、`/assets/{id}/file?variant=render\|shell\|vtu`、`GET /projects/{p}/versions/{v}/boreholes` | 前端打通实测孔适配。资产下载维持鉴权与 variant 语义，保留渲染轨和分析轨。 [资产契约](../GeoMine3D/src/api/javaAssets.ts#L23-L93) · [钻孔路由](../backend-java/src/main/java/com/geomine3d/api/borehole/BoreholeController.java#L16-L32) |
| Java 已有 | `POST /projects/{p}/analysis/{section,section-boreholes,virtual-borehole}`，以及 `/projects/{p}/section-bookmarks` CRUD | 剖面两请求共享 `modelVersionId/a/b/corridorHalfWidthM`，前端新增走廊 DTO 与渲染。保留书签对象 `visible/opacity`，通用配色、线框和类别状态另存视图配置。 [分析路由](../backend-java/src/main/java/com/geomine3d/api/analysis/AnalysisController.java#L22-L50) · [走廊 DTO](../backend-java/src/main/java/com/geomine3d/domain/analysis/AnalysisModels.java#L26-L40) · [书签字段](../backend-java/src/main/java/com/geomine3d/api/bookmark/dto/LayerStateView.java#L7-L13) |
| Python 已有，迁移到 Java | FastAPI `POST /projects/{p}/auxiliary-models` 已实现显式导入，列表由旧 models 接口提供。当前 Java 前端专用辅助条被 `!javaMode` 门控 | Java 提供版本维度注册和读取。建议沿用版本资产列表及下载，新增版本级 `POST /projects/{p}/versions/{v}/auxiliary-models` 批量注册或新版本导入入口。稳定种类 `roadway/workingFace/combined`、alignment、偏移、轴向/倍率口径、哈希、来源和绑定版本写入 Java 资产元数据。复用鉴权文件存储，重复内容幂等，正式封存版本的补录策略须先确定。Python 交付资产迁移至 Java 后，由 Java 向前端供数。 [Python 现有入口](../backend/app/api/v1/models.py#L71-L93) · [Java 当前资产写入字段](../backend-java/src/main/java/com/geomine3d/api/asset/dto/AssetWriteRequest.java#L13-L22) · [Java 界面门控](../GeoMine3D/src/components/workspace/ResourceExplorer.vue#L113-L125) |
| Python 分支已有，迁移到 Java | `5a158a1` 的 `settlement-fields` 实现列表、注册、详情、manifest、data、profile，Java 模式当前在该分支尝试 `/static/models/settlement/formal_8obj` 回退 | Java 引入业务资产种类 `settlementField` 和版本级 `GET/POST /projects/{p}/versions/{v}/settlement-fields`、按场 ID 获取 manifest/data、按该版本及 A/B、阶段取 profile。校验 `dataKind`、对象码、GLB/POSITION 哈希、顶点数、数组布局、单位与生成来源；下载支持 ETag/304，文件带鉴权，内容寻址及登记幂等。Python 继续生成位移场，可作为 Java 编排下的计算服务计算剖线采样。交付 Java 页面通过资产清单判断能力，静态回退退出业务工作流。 [候选实现，提交 5a158a1 的 backend/app/api/v1/settlement_fields.py:59–195、docs/formal-settlement-field.md:41–101] |
| 建议新增 Java | `GET/PUT /projects/{p}/versions/{v}/visual-preferences/me` | 个人记录含 `schemaVersion/revision/categoryDefaults/objectOverrides`，服务端校验项目版本权限、稳定对象键、颜色和透明度；空配置返回默认，PUT 原子更新、用 revision 或 ETag 防覆盖，旧字段缺失可按默认回读。共享发布模板可经独立权限实现。 |
| 复用优先 | 统计聚合、轴切、测距 | Java 已有快照支撑初期 KPI/分布聚合，数据体量超过前端承载后再议版本级统计端点。轴剖与测距复用客户端几何和坐标转换。 |

辅助模型和位移场迁移验收采用同一 Java 项目与版本核查 API 目录、实际鉴权下载、资源哈希及运行页面。验收环境可关闭面向浏览器的 Python 业务代理。若 Python 计算服务由 Java 调用，测试计算失败、超时、重试与 Java 错误码映射，并验证浏览器仅依赖 Java 业务接口。

Java 辅助资产接入时需同步修正前端分类。当前 `toJavaAssetRecord` 将所有 Java 资产适配为 `model_type: 'stratum'`，即使后端提供新 `kind`，也要显式映射到巷道和工作面组，并将位移场分发到分析模块。分类规则由资源树、大屏、统计和出图共用。 [现有 Java 资源适配](../GeoMine3D/src/components/workspace/ResourceExplorer.vue#L588-L629)

## 7. 任务分解与依赖

| 任务 | 交付与验收 | 依赖与并行 |
|---|---|---|
| P0 · 版本与契约 | 固定正式基准版本和 QA 辅助文件、精确剖线、快照参考、稳定对象键。确认路由、样式持久化和 Java 迁移契约。 | 先定可联调契约。 |
| P1 · 剖面回归修复 | 统一剖面入口、端点编辑、Java 双请求、2D 叠孔、3D 联动、错误状态及兼容深链。用既有 Java 接口先恢复，验收需能通过常规 UI 完整打开。 | 依赖 P0 基准；可与 P2/P3/P4/P6 并行，和 P2 共享入口契约。 |
| P2 · 工作台骨架 | 新导航与布局、上下文隔离、窄屏入口、场景保活、轴切/剖面互斥、虚拟孔与测距流程。大屏/出图/建模旧深链回归。 | 依赖 P0；工具面板可分别开发，共享单一工具状态。 |
| P3 · Java 辅助资产 | 配准和资产登记、迁移工具、版本授权与下载，导入正式 QA 巷道和工作面。 | 依赖 P0；可与 P4 并行，二者共用版本资产契约及 blob 存储。 |
| P4 · 正式沉陷迁移 | 并入 `5a158a1` 的 GPU 与计算产物链，落 Java manifest/data/profile、注册和验证。复测阶段、纹理释放和版本失配。 | 依赖 P0；GPU 接口可先按合同并行开发，正式联调需要 Java 已登记目标版本及批准的工作面来源。 |
| P5 · 资源与属性 | 钻孔快照适配、四类资源树、加载调度、视觉参数与 Java 保存。 | 地层/钻孔、样式前后端可与 P2/P3/P4 并行；辅助加载里程碑依赖 P3。 |
| P6 · 统计与出图 | 工作台统计面板、大屏共用图表与口径、固定出图预设。补齐真实零、空值、双版本及 provenance 验收。 | 可先基于现有快照并行，完整联调依赖 P1/P2，正式图 5-8 依赖 P4 和业主定稿。 |
| P7 · 集成验收 | 用正式版本完成全任务用户路径、异常与跨版本矩阵，复查 Java 唯一业务入口、窄屏和旧深链、性能及资源释放。沿用 `verify-section-fill`、F3、W6、U02/U03、正式沉陷和场景整合脚本的有效断言。 | P1–P6 完成后合验。早期从 P1 开始积累单项证据。 [既有回归清单](java-backend/U03_OVERVIEW_THESIS.md#L113-L146) |

## 8. OPEN QUESTIONS

1. **用户与入口**。是否采用工作台默认加载 8 对象，钻孔/巷道/工作面按需加载？是否需要多人多项目的专门入口、建模任务开放给哪些角色？
2. **剖面交付习惯**。是否接受“同屏剖面 + 一键全屏”接替旧弹窗？是否需要正式勘探线列表、既有沿线 PNG 的一致样式、项目既有书签/视角迁移？主验收屏幕尺寸和窄屏范围由谁确认？
3. **三轴剖切语义**。“实时三轴”是否指任选一轴的一张平面，还是同时保留三个相交平面？后者需要单独定义角部封口、合成规则与负载预算。
4. **辅助资产治理**。确认正式 QA 巷道/工作面文件、配准文件及目标版本。封存版本的资产补录是制作新版本，还是开通管理员专用补录审计？工作面是否需要逐个显示控制及业务状态字段？
5. **显示配置**。是否需要跨用户共享的版本默认样式、管理员发布和样式历史？书签是引用该配置，还是随书签完整保存相机、倍率、裁切和对象状态？
6. **沉陷对比**。是否需要同步双视窗或沿剖线曲线？现有基线几何拾取和竖向模拟场是否满足工作台验收？正式图 5-8 采用何种阶段并保留何种溯源文字？
7. **统计口径**。确认首期 KPI 和两张分布图是否充分，工作面工况、储量或导出报表是否纳入。若纳入，须明确版本化数据源、计算方法与验收参考。
