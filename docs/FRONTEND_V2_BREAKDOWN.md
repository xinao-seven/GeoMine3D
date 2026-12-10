# 第五章系统 V2 实施拆解

2026-12-10 · 规划交付 · **P1 为第一优先级**

需求与验收以 item 24 的《需求确认备忘录》为准。本工作树的源码基线为 `b9adde0`。原 `docs/FRONTEND_PLAN_V2.md` 位于同仓本地提交 `3e90f26`，可用 `git show 3e90f26:docs/FRONTEND_PLAN_V2.md` 查阅。设计采用 [V2 静态原型](../GeoMine3D/public/v2-mock/index.html) 的布局及 [原型交互说明](FRONTEND_V2_MOCK.md)，其中“大屏”和“v2 模型生成示例”按备忘录删除。本文是实施及验收计划，以下断言均需在对应里程碑执行。

## 1. 与原重规划方案的差异

| 处置 | 原方案 | 签字口径与落点 |
|---|---|---|
| 定案 | §3 建议默认工作台，默认项目仍受本地/环境选择影响 | 交付首页直进「锦界煤矿三维地质模型」与「12-04 正式版」，顶栏轻量切项目/版本，同屏三模块。版本对比后置。P2、P7。 |
| 定案 | §4.1 建议先加载 8 对象 | 8 个地层对象为默认加载配置。钻孔、巷道、工作面按需。四组均有组/单项加载、显隐、失败重试及一键按配置加载。P2、P5。 |
| 删除 | §3、§7 P2/P6 保留独立大屏和共用图表 | 砍大屏组件、顶栏入口及独立页面，旧链接转工作台「统计」。工作台保留 4 KPI、2 张直方图。储量、工况、报表后置。P2、P6。 |
| 保留、缩范围 | §1、§7 P6 保留截图页并讨论正式 fig5-8 | 顶栏直达独立白底出图，交付预设限 fig5-4～5-7，2× PNG 加 provenance。沉陷功能在工作台验收。P6。 |
| 定案 | §2、§8 剖面入口、同屏/全屏及沿线孔有待确认 | 一处常规入口、底部同屏和全屏、两点选线/拖拽/工程坐标/半宽/保留侧、一份快照调两条 Java API、叠实测孔、PNG。P1 业主亲手打开并完成操作才过。 |
| 定案 | §4.3、§8 讨论正式剖线列表、书签展现与迁移 | 剖面面板内用既有书签管理多条线。沿用 schema，不增加剖线表及独立入口。保留正式用户书签，删除测试书签。P1、P7。 |
| 定案 | §4.3、§8 讨论三轴并开与沉陷双视窗/曲线 | 三轴任选单活动平面，与勘探线 3D 裁切互斥。沉陷保留同机位单视窗、0/3/6/12 月、基线/当前阶段、`|dz|` 色带和沿剖线曲线，标注「模拟数据·非实测」。P2、P4。 |
| 定案 | §4.1、§6、§8 辅助文件和封存版本补录待确认，类型候选含合并模型 | 巷道/工作面锁定 QA 运行时文件，真实米 +0.321506 m 配准只施一次，管理员向 12-04 版本补录并审计。合并地层退出四组业务入口。P3、P5。 |
| 定案 | §4.2、§6、§8 讨论共享配置、发布及历史 | 个人视觉配置按账号与版本保存，类别默认与对象覆盖即时生效。共享模板、协作或新权限体系后置。P5。 |
| 下线 | §3 保留建模入口及开关，历史业务页面可作隔离验收 | 建模暂停、交付构建连管理员也隐藏旧入口，旧路由跳回 V2。旧工作台/首版项目中心及 Python 业务路径从交付前端退出，夹具留在测试环境。P2、P7。 |
| 新增 | §7 以任务断言与版本切换为主，未纳入清库 | 每个 P 的完成条件含脚本和业主整体走查。部署库只留演示项目与 12-04 正式版，清掉示例版本及测试书签。恢复开发后 P1→P7 顺序验收，最多 2 个实施 worker。P7。 |

## 2. 任务清单

各 P 以真实 Java、正式包与正常网页入口验收。CDP 通过 DOM、网络、图表/场景观测点取证。夹具、注入延迟和模拟错误只补异常覆盖。每次保存源码提交、浏览器尺寸、项目/版本 ID、数据指纹、断言结果、必要截图及业主走查结论。1920×1080 为基准，另测 1280×800。当前开发暂停，以下工期为恢复后单人开发和自测估算，不含等待业主走查和准备环境。

**正式样本与共用契约。** 解析交付 Java 中的演示项目、当前 READY 版本、目录/包/孔快照哈希，禁止把样例数字 ID 当跨库主键。地层对象为 `L01、L02、U04F1、U04F2、U04F3、C22、L06、L07`，竖向显示基准 20×，工程计算统一用真实米。精确 B—B′ 为 A `(37421672.485, 4300144.085)`、B `(37434472.485, 4300144.085)`，局部工程 Y=0，线长 12800 m，走廊半宽 300 m。正式 Golden 为 8 对象 / 27 环、走廊 12 孔 / 268 层段。曾出现的 V02 31 环是另一版本的历史数字。后文接口相对 Java `/api/v1`，`{p}` 为项目、`{v}` 为版本，现有浏览器 `/java-api/v1` 代理可沿用。[W4 验收](java-backend/W4-ACCEPTANCE.md)、[W4 浏览器证据](java-backend/W4-05_BROWSER_EVIDENCE.md)、[二期交付](java-backend/PHASE2_DELIVERY.md)

### P1 · 勘探线回归修复

**范围与改动点**

1. `GeoMine3D/src/views/GeoWorkspaceView.vue` 的 `setMode`、`applyModeQuery` 合到同一个「分析 → 勘探线剖面」入口。当前 `AnalysisDock.vue` 的「剖面填充」只挂环图，`InspectorPanel.vue` 的 A/B、半宽仅显示。将结果区切到勘探线并显式打开底部面板，右侧提供「重新选两点」、拖拽、A/B X/Y、半宽、保留左/右和 3D 填充开关。同屏、全屏和返回共用一份状态。P2 原样接管这条已验收的路径。
2. `GeoMine3D/src/components/three/SceneCanvas.vue` 的 `toggleSectionTool` / `onSectionClick` 复用 `pickGroundPoint` 与工程坐标转换。第一点只预览，第二点把完整 A/B 一次写入 `stores/sectionStore.ts`。替换旧 `sceneStore.sectionState.pointB` watcher、`applySectionClip` 的相机侧裁切及 `section-chart` 事件。`syncSectionLineManager` 当前要求填充已构建，改为端点编辑时可用，裁切/填充另受 3D 开关控制。保留 `SectionLineManager.ts` 的真实拖拽、`SectionFillManager.ts` 的洞环三角化与选中联动。取消选点/拖拽还原指针和相机，轴切启用时释放勘探线 3D 面并保留 2D 结果。
3. `GeoMine3D/src/api/section.ts`、`types/section.ts`、`stores/sectionStore.ts` 增加走廊 DTO/适配器及独立请求状态。入口首次计算、手输确认、拖拽松手、书签恢复均冻结 `{projectId, modelVersionId, a, b, corridorHalfWidthM}`。两个 POST 从同一快照取参。去重同快照，拖动复用 F3 合并请求并保证末帧提交。`AbortController` 加上下文/序号校验，回包还要匹配版本、端点与半宽。保留侧只改本地平面。若新线只有环回包，显示新环与走廊状态。旧孔不混入，提供同快照重试。计算中留旧图时标出旧线，待新环到达原子替换。
4. `GeoMine3D/src/components/workspace/SectionProfileChart.vue` 按 `sM`、`offsetM`、`topElevationM/bottomElevationM` 绘制走廊柱及孔号，tooltip 显示里程、带符号偏距和来源。保持全精度环（含洞环）及 2D/3D 高亮。全屏时重算尺寸，PNG 包括环、孔和坐标轴。移除 `GeoWorkspaceView.vue` 的旧 `sectionDialogVisible` 弹窗、`computeSectionHoles` 本地投影、`loadSectionProfile` 旧 Python 路径与重复导出。`PaperSectionChart.vue` 在 P6 共用环/孔输入。
5. `GeoMine3D/src/components/workspace/SectionBookmarkPanel.vue` 已挂在 `SectionProfileChart.vue`，将其纳入统一剖面面板。复用 `stores/bookmarkStore.ts`、`api/bookmarks.ts` 的保存、恢复、更新、删除。恢复 A/B、半宽、保留侧、相机、竖向倍率及原有 `layerStates`。显式恢复跨版本书签时先让顶栏与场景切到书签版本，版本缺失则提示。自动恢复仅用当前版本的最后书签。书签 schema 保持原字段。

**接口 / 红线。** 已有 `POST /projects/{p}/analysis/section`、`POST /projects/{p}/analysis/section-boreholes`，两者请求体均为 `modelVersionId/a/b/corridorHalfWidthM`。已有 `/projects/{p}/section-bookmarks` GET/POST、详情 GET/PUT/DELETE。无 Java schema 迁移。对照 `backend-java/src/main/java/com/geomine3d/api/analysis/AnalysisController.java`、`domain/analysis/AnalysisModels.java`（同 Java 源根）及 `api/bookmark/BookmarkController.java`。浏览器 Java 鉴权网络日志为准，禁止旧 `/api/v1/projects/{p}/analysis/section` Python 代理及浏览器快照投影回退。

**依赖与复杂度。** 起点只需已导入的正式版本、可下载的地层、真实 Java 与 Golden。先交付 P1。联调期间另一 worker 可整理 P3 辅助资产合同与测试数据，P2 布局接入等 P1 的入口和状态完成。高，约 2–3 人日。

**脚本断言**

- [ ] 从 `/` 和现有 `/workspace/{p}?version={v}` 用可见控件进入。底部剖面 canvas 有尺寸、右侧控制可用，1920 与 1280 均可点击。脚本仅用 DOM/指针触发主流程。
- [ ] 截获两条 Java POST，断言项目、版本、精确端点、半宽相等。与 `backend-java/src/test/resources/golden/section-bb-prime.json` 及 `boreholes-corridor.json` 核对 12800 m、8/27、12/268、洞环及孔的里程/偏距，确认图表有实际孔序列和全精度环。
- [ ] 分别做真实两点、拖 A/B、工程坐标编辑和改变半宽。每次最终回包与当前线一致。相同端点、非有限数或半宽 ≤0 拦截。反转端点时里程和偏距按新方向计算，翻保留侧只更新裁切面。
- [ ] 注入拖拽早帧迟到、切版本与单接口失败。旧包即使未被取消也不得回填，走廊失败保住新环，重试使用同一新线。空走廊、无交集、401/403 显示对应状态。
- [ ] 2D/3D 高亮一致。勘探线与轴切任一顺序切换都只有一个活动裁切平面且无旧封口。全屏往返图表缩放正常，下载 PNG 可解码且孔和环都在。
- [ ] 通过面板保存两条不同线，用 Java CRUD 验证列表。刷新后可恢复各线、半宽、保留侧及相机，删一条只移除目标。临时双版本库验证跨版恢复时顶栏、地层、剖面和孔均指向书签版本。对照 `tools/verify-w405-java-section.mjs`、`tools/verify-section-fill.mjs`、`tools/verify-f3-linkage-bookmark.mjs` 补常规入口断言。

**业主走查**

- [ ] 打开系统 → 常规工作台（P1 壳可沿用现版）→「分析 → 勘探线剖面」→ 直接看到 3D 剖切、下方同屏环图及实测钻孔。全程只需可见控件和普通项目 URL。
- [ ] 点击「重新选两点」在场景完成 A、B，拖动 B，再手输一组工程坐标及半宽。检查剖线、填充面和孔随同一条线更新。翻保留侧、切轴切并返回，确认当前模式可辨认。
- [ ] 一键全屏读孔号、里程、标高，导出并打开 PNG。回到同屏保存两条剖线，在同一面板逐条恢复并验证视角。业主能亲手走通此路径是 P1 的验收标准，脚本记录支持该走查。

### P2 · V2 工作台与其余本地分析工具

**范围与文件。** 在 `GeoMine3D/src/views/GeoWorkspaceView.vue` 重建工作台壳，`router/index.ts`、`router/links.ts`、`api/workContext.ts`、`stores/workContextStore.ts` 统一项目/版本解析、路由与会话取消。顶栏放短项目/版本选择及白底按钮。左列随「模型/分析/统计」变化，右列和底部按任务切换。同项目版本在三模块使用同一 `SceneCanvas.vue` 实例。默认先加载 8 地层。P5 接替加载调度。统计和沉陷入口由真实能力状态驱动，分别在 P6、P4 接通。

- 虚拟孔复用 `api/virtualBorehole.ts`、`stores/virtualBoreholeStore.ts`、`components/workspace/VirtualBoreholePanel.vue`，提供当前线中点、场景点选、工程 XY 输入。显示 IDW 及邻孔、距离、数据来源、估计层柱与煤3-1 顶埋深/底埋深/厚度。
- 三轴剖切迁入分析右栏，复用 `three/tools/ClipTool.ts`、`three/managers/AxialCapManager.ts`、`three/core/coordinateTransform.ts`。工程 X/Y/Z 映射 Three X/−Z/Y（默认旋转开启）。工程 Y 保留侧需跟随符号翻转，高程 Z 滑块按当前显示倍率往返换算。任选一面，支持滑块、工程坐标、保留侧、封口、重置，保留切网格对齐退化规避。与 P1 共用单一裁切状态。
- 测距迁入分析右栏与底部记录，复用 `three/tools/MeasureTool.ts`、`stores/sceneStore.ts` 的 BVH/记录。两点拾取、工程 XYZ 和工程距离、逐条/清空，Esc 取消未完成拾取。已画对象切模型/分析/统计时保活，切项目/版本时销毁旧会话。入口删除按 §4 落地。

**接口 / 红线。** 已有 `GET /projects[/{p}]`、`GET /projects/{p}/versions[/{v}]`、`POST /projects/{p}/analysis/virtual-borehole`。轴切和测距本地计算，复用 Java 元数据/资产。无新增业务接口。`projectId` 真实路由优先于部署默认，默认只用于首屏。禁止旧工作台发 FastAPI 请求。暂停建模路由与调试/fixture 在交付构建隔离。

**依赖与复杂度。** 依赖 P1 入口及状态。可与 P3 后端并行。P2 内先锁路由/选择/工具状态，再并行布局和工具接入时仍受 2 worker 总上限约束。高，约 3–4 人日。

**脚本断言**

- [ ] `/` 自动落演示项目/正式版、8 地层只加载一次。开关模块相机与模型实例不重载，慢项目/版本响应不回填，旧资产和工具状态释放。
- [ ] 1920、1280 两档均可用三模块、五工具、顶栏项目/版本和白底入口。无横向溢出，旧大屏/建模深链按 §4 跳转。
- [ ] 三种虚拟孔取样发送预期工程点及版本。正式精确中点参考使用 8 邻孔，最近 J707 约 186.95 m，煤3-1 约 `104.80/108.04/3.23 m`，保留源引用与实际样本数。快速换点仅落最后一个结果。空层段有明确状态。
- [ ] 三轴各自滑块/输入位置往返后平面相同，翻保留侧确实裁另一半，封口非零，重置释放。测试网格对齐与洞环样本，并复验 P1 互斥。
- [ ] 两点工程距离由坐标独立计算，改变显示倍率后同工程点距离稳定。Esc、取消、删单条及清空生效。移植 `tools/verify-u02-context.mjs`、`tools/verify-fig5-measure-virtual.mjs`、`tools/verify-scene-integration.mjs` 的相应断言到 Java V2。

**业主走查**

- [ ] 从首页进入深色工作台，在 1920 与 1280 切模型/分析/统计，再回模型确认机位保留。通过顶栏打开白底模式并返回。
- [ ] 由勘探线中点取虚拟孔，再用点选和坐标输入对照煤3-1 与邻孔来源。试三轴定位、换侧、封口，再切回勘探线。
- [ ] 在场景完成一条测距，查看两点及记录，删除并取消另一条未完成的测距。

### P3 · QA 巷道与工作面补录到 Java

**范围与文件。** 建立 Java 版本附属资产，按 `roadway` 和 `workingFace` 区分，记录来源、CRS、工程原点、Z-up/真实尺度、原文件及配准 SHA-256、`shiftM`、绑定版本和操作者。复用 `backend-java/src/main/java/com/geomine3d/api/asset/AssetController.java`、`domain/model/AssetService.java` 的权限/内容寻址，扩展 `api/audit/AuditController.java`、`domain/audit/AuditAction.java` 审计与新 Flyway 迁移。现有 `model_assets` 要求 `layer_index` 和双轨哈希，`AnalysisService` 遍历该版本全部 `model_assets` 读取壳。建议用附属资产登记表，引用同一个 blob 存储，列表/下载提供分类型视图。保留 READY 地质包的封存与分析输入。管理员补录专用事务，校验项目/版本归属、权限和 QA 指纹，同内容重放只复用已登记记录，失败不留下可读取半批资产。P3 提供最小资源预览给业主，完整资源树在 P5 收口。[场景整合记录](scene-integration/README.md)、[核心表](../backend-java/src/main/resources/db/migration/V1__core_schema.sql)

QA 根目录 `E:/thesis/thesis_writing/qa/chapter05_geomine3d_20261204/runtime/`。下表记录本次只读核对的文件及 SHA-256。

| 文件 | SHA-256 |
|---|---|
| `engineering_layers/roadways.glb` | `f5cd2701f0bf3c43b23e39e3b9f2b90811267b7cdd19fd73d4554e772c86ecab` |
| `engineering_layers/working_faces.glb` | `e07684004648cc79b66dfdccb5f145d5588702b558ed8295e1d77babb96caca8` |
| `engineering_alignment.json` | `eac2566fc069c173ffdfee091e5312f07d0b96895977f9733b41c660326524ce` |

前端 `GeoMine3D/src/api/javaAssets.ts` 增加类型适配。`components/workspace/ResourceExplorer.vue` 当前辅助分组在 `!javaMode`，`toJavaAssetRecord` 统一为 `stratum`，两处改为按类别分发。`three/loaders/WorkingFaceModelLoader.ts` 使用真实米配准，在加载变换链只加一次。20× 下相对基线显示高差 6.43012，水平零平移。QA 工作面可核对 W001–W098。只为可稳定识别的子对象提供单项控制，GLB 资产本身始终是可控单项。

**接口 / 红线。** 迁移旧 FastAPI `POST /projects/{p}/auxiliary-models` 的业务用例。拟增 Java `GET/POST /projects/{p}/versions/{v}/auxiliary-models` 与 `GET .../auxiliary-models/{assetId}/file`，读沿用版本权限，POST 只对现有 ADMIN 角色开放。审计已有 `GET /projects/{p}/audit-events`。巷道/工作面从该版本的 Java 鉴权文件读取，禁止 Python `/static/models` 或服务器路径透给页面。

**依赖与复杂度。** 依赖正式版本、QA 文件及既有 Java 存储。可与 P2 并行。附属资产和 blob 合同需先同 P4 对齐，P5 依赖 P3 的类型与下载。高，约 2–3 人日。

**脚本断言**

- [ ] 管理员用正确 QA 文件补录，读回两个种类、绑定版本、三个哈希和配准。重复补录无重复资产，异常校验原子回滚。审计可查操作者、目标及前后状态。
- [ ] 请求跨项目/版本及越权时 401/403/404。同版本下载体哈希正确，READY 核心目录/包/孔快照哈希保持，B—B′ 仍为 8/27，统计用地层资产仍为 8。
- [ ] 在真实 Java 场景同屏加载两资产，用已知顶点验算 ΔXY=0、ΔZ=+0.321506 m。切换倍率、卸载重载与批量加载均未二次配准。分别隐藏并恢复两组。

**业主走查**

- [ ] 打开正式版，从模型资源加载巷道和工作面，在同一场景看透视和俯视叠加。分别关闭、打开，定位一个工作面。
- [ ] 管理员验收补录结果与审计。日常工作台顶栏及资源树只有读取与加载操作。

### P4 · 正式版沉陷场与单视窗对比

**范围与文件。** 从候选提交 `5a158a1` 移植 `GeoMine3D/src/three/managers/SettlementFieldManager.ts`、`components/workspace/SettlementProfilePanel.vue`、`tools/settlement/generate_settlement_field.py` 及 `validate_settlement_field.py` 的有效实现。当前工作树已有 `SettlementManager.ts`、`stores/settlementStore.ts`、`SceneCanvas.vue` 的旧场路径。使用 P3 QA 工作面、同一正式 8 GLB 和 344047 个绑定顶点。复核生成清单、数据字节序和数组布局、单位、`dataKind=simulated`、逐对象 GLB/POSITION 哈希、顶点序与场 SHA-256。阶段开关、夸大和着色改 GPU uniform，色带 `|dz|` 用真实米，同机位切基线/当前。采样沿当前勘探线，曲线标出下沉方向、阶段、里程及来源。基础网格仍用于拾取和裁切，界面标注这两项的几何基准。离场/切版本释放纹理并恢复材质。来源可用状态由 Java 场清单决定。

**接口 / 红线。** 迁移候选 Python `settlement-fields` 业务入口，拟增 Java `GET/POST /projects/{p}/versions/{v}/settlement-fields`，`GET .../{fieldId}/manifest`、`GET .../{fieldId}/data`、`GET .../{fieldId}/profile?ax=&ay=&bx=&by=&stage=`。沿用 P3 附属资产及鉴权存储，`settlementField` 属分析资产。manifest/data 支持内容哈希及 ETag/304。Python 可生成/验证数据，必要时由 Java 调用 Python 计算 profile，认证、输入版本校验、超时/失败映射、响应与审计都在 Java。删除浏览器候选静态回退 `/static/models/settlement/formal_8obj` 与旧 14 层入口。[旧功能记录](沉陷对比功能开发全记录.md)、候选说明 `git show 5a158a1:docs/formal-settlement-field.md`。

**依赖与复杂度。** 依赖 P1 剖线、P2 工具壳。GPU 管线可与 P3 Java 开发并行，正式联调需 P3 确认工作面指纹与存储合同。高，约 3–4 人日。

**脚本断言**

- [ ] 正式 API 验证 8 对象、344047 顶点、4 阶段、版本及哈希。阶段 0 全零，12 月最大 `|dz|` 约 3.906 m，绑定错误或鉴权失败给出明确状态，缺场时无静态请求。
- [ ] 同机位 0/3/6/12 阶段产生预期变化，基线恢复原图，切阶段原 `position` 校验和恒定、纹理数稳定。退出/卸载释放场资源并恢复样式。WebGL 能力不足时给出状态。
- [ ] 精确 B—B′ 和新手输线的 profile 参数跟随阶段和项目版本，里程范围为 `[0, lengthM]`。对照同份场采样，0 月曲线全零，旧结果不回填。检查 Java 超时、授权、缓存以及浏览器零 Python 请求。将候选提交 `5a158a1` 的 `tools/verify-settlement-formal.mjs` 改接真实 Java。

**业主走查**

- [ ] 打开「分析 → 沉陷对比」，在同一视窗切 0、3、6、12 月及基线/当前，读真实米色带、峰值和「模拟数据·非实测」标识。
- [ ] 查看 B—B′ 下沉曲线，换阶段和剖线后再查看曲线。退出沉陷确认原色与机位，继续做轴切或勘探线。

### P5 · 四组资源与个人视觉参数

**范围与文件。** `GeoMine3D/src/components/workspace/ResourceExplorer.vue`、`PropertyPanel.vue`、`InspectorPanel.vue`、`stores/sceneStore.ts` 负责四组资源、组/单项操作和类别默认/对象覆盖。`api/overview.ts` 的 `listJavaBoreholes` 适配 `stores/boreholeStore.ts` 与 `three/loaders/BoreholeModelLoader.ts`，保持孔口、孔深与柱体层色一致。通过 `api/javaAssets.ts`/P3 接入鉴权文件。为解决 `loadRequest` 单槽的批量请求覆盖，按资源键去重，串行处理或受控并发、列表分别显示排队/加载/成功/失败/缺数据，重试仅重跑失败项，卸载释放三维资源。一键加载默认选 8 地层，可勾选四组的常用组合。

右侧六项为透明度/颜色/线框/边缘/剖切参与/显隐，边缘与三角线框各自生效。沿用 `three/managers/LayerManager.ts` 的材质处理，材质按实例隔离。对象用 `kind+code`（钻孔用同版本稳定孔标识）关联，render/shell/LOD 共享状态。有效可见性由类别与对象共同控制、透明度相乘。剖切参与控制场景材质，工程分析仍用正式资产。P4 沉陷着色退出后恢复样式。新增前端个人配置 API/store（拟新建），重置与显式保存，保存类别/对象设置及一键配置。项目、版本和当前用户切换时隔离。

**接口 / 红线。** 已有 `GET /projects/{p}/versions/{v}/assets`、`GET .../assets/{id}/file?variant=render|shell|vtu`、`GET .../boreholes`，辅助资产读 P3 的 Java 扩展。新增 Java `GET/PUT /projects/{p}/versions/{v}/visual-preferences/me` 与 Flyway 迁移。账号取服务端认证主体，主键含版本和用户。校验字段、种类/代码与当前版本归属，原子更新并带 revision/ETag，冲突提示重新加载。Java 存储是个人配置来源，卸载重载也不能调用 FastAPI assets 或浏览器静态模型目录。

**依赖与复杂度。** 依赖 P2 壳与 P3 完成四组联调。钻孔适配/配置契约可先在独立文件并行，最终验证需 P4 材质恢复。高，约 3–4 人日。

**脚本断言**

- [ ] 初始恰 8 个地层 GLB，钻孔/巷道/工作面未请求。四组可组/单项加载、显隐、卸载、重载，失败仅重试目标，重复点击无重复对象，切版本时旧下载被取消。
- [ ] 钻孔索引与 Java 12 孔快照一致，抽测孔口工程坐标、负向层段深度、层色及 20× 显示。组隐后单项状态恢复，资源树和三维对象选中一致。
- [ ] 六字段逐项可观察，两对象样式互不污染、类别与对象叠加生效。核对剖切复用、LOD/卸载恢复和 P4 退出恢复。书签原字段仍可恢复。
- [ ] 个人保存刷新可读，同账号另一浏览器读一致。两账号、两版本互不覆盖，过期 revision 与非法对象键失败。用 `tools/verify-java-assets.mjs` 的鉴权与坐标断言扩展测试。

**业主走查**

- [ ] 从默认 8 地层出发，加载一孔、全钻孔和两组辅助模型，切显隐并查看场景对应对象。勾选并运行一键配置。
- [ ] 对类别设透明度，再只给单层改色、线框/边缘及剖切参与，保存、刷新并重置。钻孔可以回到分层原色。

### P6 · 工作台统计与白底出图

**范围与文件。** 将 `GeoMine3D/src/views/OverviewView.vue` 的有用聚合和 ECharts 图表迁入工作台统计，统计导航在左，单位/分箱/来源在右。使用 `api/overview.ts` 的 Java 版本快照，地质对象计地层类资产。地层 KPI 沿用 U03 按该版目录的地层名称去重（存在正式层位编码时可直接用该标识）。钻孔/层段计全版本实测快照。厚度取 `bottomDepthM − topDepthM`，孔口高程取 `collarZM`，有效样本数和缺失数可读，真实零入箱，辅助资产不改变地质 KPI。旧 `OverviewView.vue` 删除，移出发布动态及旧储量工况入口。

改造 `GeoMine3D/src/views/ThesisCaptureView.vue`、`components/overview/ModelStage.vue`、`components/capture/PaperSectionChart.vue`、`capture/{presets,provenance,measurement}.ts`、`three/core/RendererManager.ts`，继续独立白色舞台。fig5-4 为 3D B—B′ 剖切填充，5-5 为同机位固定取证两点及工程距离，5-6 为 2D 同线环与实测钻孔（复用 P1 两 API 数据），5-7 为同版本虚拟孔与层柱。以 1920×1080 作为预览基准，本拆解将 2× PNG 明确为输出 3840×2160，更新 U03 的超采样后下采样口径。干净模式白底、键盘或按钮返回原项目版本和分析视图。伴随 provenance 记录图号、项目/版本、包/孔快照及输出哈希、具体机位、显示倍率、可见对象、分析输入、数据来源、应用提交与导出时间。

**接口 / 红线。** 复用 Java 版本/资产/文件/钻孔、P1 的两剖面接口和 `POST /analysis/virtual-borehole`。聚合、固定测距与导出在前端，无新增 API。关 Python 业务代理后，四个预设和统计仍可用。聚合/白底舞台只选地层资产。

**依赖与复杂度。** 统计逻辑可按 P2/P5 数据合同先行，集成依赖 P1、P2、P5。白底 fig5-4～5-7 无 P4 数据依赖。中高，约 2–3 人日。

**脚本断言**

- [ ] 用同版本 Java API 独立复算 4 KPI，正式样本对象/地层/钻孔/层段为 8/8/12/268（目录中 8 个地层对象名各异）。两直方图分箱总数等于有效样本数，注入 0、缺失、空数组、局部 5xx 及慢响应均正确呈现。
- [ ] 从顶栏切四预设，检查背景纯白、干净模式无控制栏、四图有对应图元。图 5-6 与工作台同一双请求口径，图 5-5 使用 `measurement.ts` 取证点复算（历史预设约 8242.045 m）。
- [ ] 四份 PNG 均可解码、3840×2160、内容和文件 SHA-256 与 provenance 对应。解析版本、A/B、机位、显示倍率、figureId 等关键字段。Esc/返回恢复同项目版本。重写 `tools/verify-u03-overview-thesis.mjs`、`tools/capture-u03-evidence.mjs` 的有效场景。

**业主走查**

- [ ] 在工作台切「统计」，核对四个数字及两分布的单位/口径，回到模型查看原地层和机位。
- [ ] 顶栏打开「白底出图」，逐个预览 fig5-4～5-7。至少亲自导出一张 3D 图和 fig5-6，打开 PNG 与 provenance，返回原工作台。

### P7 · 全链路验收、移除旧路径与数据清理

**范围与文件。** 集成 P1–P6，按 §4–§6 执行替换和清理。重点读 `GeoMine3D/src/router/index.ts`、`views/GeoWorkspaceView.vue`、`api/{workContext,workspace}.ts`、`three/core/remoteBridgeClient.ts`、`GeoMine3D/vite.config.ts`、`backend-java/docker-compose.yml`。检查静态分发和交付反代配置。重用 `backend-java/tools/e2e/main_chain.py` 的 Java 主链及各 P CDP 断言，测试数据放独立临时库。最终清单和证据记录各 P 演示完成状态、两尺寸、网络、版本指纹、清理前后项目/版本/书签结果。

**接口 / 红线。** 已有 Java 项目归档、发布与书签接口，测试版本没有公开删除 API。按 §6 走有备份的专用运维清理或干净演示库，不给前端增加通用删除接口。仅 Java 业务服务开启，Python 仅供受 Java 编排的计算。浏览器记录 HTML/JS 间接发出的 URL、文件和 WebSocket，验证旧 Python 业务路径均未接通。

**依赖与复杂度。** P1–P6 结束后最终合验。旧入口清单、临时库与复跑工作可在前期预备。中高，约 2–3 人日。

**脚本断言**

- [ ] 在 `GeoMine3D/` 跑 `npm run build`，在 `backend-java/` 按二期环境运行 `mvn test`（含依赖 Docker 的集成测试），再用真实浏览器验收。两尺寸完成默认工作台→资源→五项分析→统计→书签恢复→白底导出，网络记录中使用正式 Java 版本。
- [ ] 正式版及临时双版本矩阵覆盖切换、低权限、失败重试、缺数据、资源释放。E2E 留存版本与哈希，背靠背进入模块不增长失效几何/纹理。
- [ ] §4 深链均断言目标、项目/版本处理与禁用入口。真正关闭 Python 对浏览器的业务代理后，无 `/api` Python、`/static/models`、`/data`、旧 WS 或 fixture 请求。
- [ ] 清理前有留存与移除清单，清理后 API、DB 及 blob 引用核对通过，只有演示项目和正式版留在交付库。书签样本无测试数据或孤立引用，新建/恢复/删除测试用的临时书签全部清除。

**业主走查**

- [ ] 从干净浏览器打开演示，检查默认版本、8 对象、QA 辅助叠加、精确剖面及实测孔、轴切、虚拟孔、沉陷、测距与 4+2 统计。
- [ ] 用剖面列表恢复一条正式/演示书签，顶栏完成一次白底出图。验证旧大屏、项目中心、建模链接转入 V2，确认项目与版本选择器中的测试数据已经清理。

## 3. 里程碑与演示节点

每行完成时走一次连贯主线。记录所列界面、对应脚本报告和业主结论，带着上一阶段可用流程进入下一阶段。OpenCode 额度恢复后按 P1→P2→P3→P4→P5→P6→P7 验收，最多同时安排 2 个 worker，同一外壳及共享存储迁移由一个负责人串行合入。

| 节点 | 整体演示路线 | 给业主看的界面 |
|---|---|---|
| P1 · 剖面恢复 | 首页打开常规工作台 → 分析选勘探线 → 精确 B—B′ 和重画一条线 → 孔叠图 → 书签复现及 PNG | 工作台同屏剖切+环孔图、端点/半宽编辑、全屏孔读数和书签列表 |
| P2 · 工作台主线 | 首页自动进正式版 → 切模块 → 勘探线 → 同线中点虚拟孔 → 轴切/恢复 → 测距 | 三模块首页、虚拟柱和煤3-1、轴切封口、测距记录，补 1280 截面 |
| P3 · 工程资产 | 管理员补录与复核 → 同一版本加载巷道/工作面 → 回精确 B—B′ | 补录审计条目、地层+两辅助模型透视、各自显隐的俯视图 |
| P4 · 模拟沉陷 | 在同一版本/机位切基线与 0/3/6/12 月 → 联动 B—B′ 和新线曲线 → 退出复原材质 | 基线/12 月各一张同机位图、竖向位移色带和剖线下沉曲线 |
| P5 · 资源与样式 | 8 地层首屏 → 四组加载（含重试和一键配置）→ 类别/对象编辑 → 保存/刷新 → 沉陷退出 | 四组资源面板、类别/对象面板、场景样式与剖切参与效果 |
| P6 · 统计与成果 | 当前版本读统计 → 顶栏白底 → 四图预览 → 下载 PNG+provenance → 返回原视图 | 4 KPI+两图、fig5-4～5-7 干净画面、配套文件 |
| P7 · 正式演示 | 清理后从首页走 P2–P6 主线，并恢复书签、走旧深链、导出最后一张图 | 默认正式版、精确线同屏图、模拟沉陷、统计/白底、清理后选择器 |

## 4. 替换旧入口并删旧路径

`GeoMine3D/src/router/index.ts` 负责一次性重定向。支持的业务深链先验证 Java 归属和版本。对已清版本，回同项目的活动版本并提示原因。项目已清或不存在则回演示工作台。兼容层仅做解析和跳转，不加载旧组件或旧数据源。版本 ID 仅在受支持路径间透传，移除的业务参数在跳转时剥离。

| 旧入口 | V2 目标 | 删除与验收 |
|---|---|---|
| `/`、`/projects`、首版项目中心的品牌/返回链接 | 直达 `/workspace/{demoProject}?version={formalVersion}`，项目/版本选择在顶栏 | P2 移除 `views/ProjectCenterView.vue` 的项目卡、创建/上传/导入及旧建模入口。保留 `/projects` 兼容跳转，品牌和关闭模式使用 V2 路由。 |
| `/workspace/:projectId` 的旧外壳、模式段与底部旧多页签 | 同 URL 渲染 V2。`mode=section` 到勘探线、`mode=bookmarks` 打开同面板书签，`mode=virtual` 和 `mode=measure` 到各分析工具 | P1 先删旧沿线弹窗、`section-chart`、旧 `pointB` watcher 和重复工具控件。P2 删旧模式段及重复页签。剖面、虚拟孔、测距、轴切各保留一个业务入口。 |
| `?toolbox=section/analysis/measure/clip/settlement` 及工具箱同名控件 | `section/analysis` 到勘探线，`measure` 到测距，`clip` 到轴切，`settlement` 到沉陷 | P2/P4 清旧工具项与事件分支，兼容时转换为 V2 分析模式并删 `toolbox`，退出工具后无旧选择器或状态回填。 |
| `/overview/:projectId?version=` 和大屏按钮、Java 底部“去大屏”提示 | 同项目版本 `/workspace/:projectId?version=&mode=statistics` | P2 移除导航与 `router/links.ts` 大屏生成器，P6 删除 `OverviewView.vue` 及旧页面导入。`ModelStage.vue` 继续服务白底。 |
| `/projects/:projectId/modeling?job=` 和旧上传/建模按钮 | V2 同项目工作台，显示「建模功能暂未开放」。项目不存在时回演示首页 | P2 删除交付路由对 `ModelingTaskView.vue` 的导入和任意角色可达入口，`VITE_MODELING_ENABLED` 无法在交付端重新启用。Java 现有建模服务可由其内部运行环境保留。 |
| `/thesis/:projectId/:figureId`、`/thesis/:projectId?fig=`、`?capture=fig5-x` | 支持 5-4～5-7 白底预设，保留同项目/版本及 `clean`。旧 fig5-8 链接跳转同版沉陷，其他无效图号按无效链接提示回工作台 | P6 删除旧 fig5-8/14 层白底预设和按钮。保留四图的 URL 兼容、顶栏白底入口、预览和返回。 |
| 首版标注持久化、场景配置、储量/工况、底图/边界等 Python 消费者，旧辅助和旧 14 层沉陷 | V2 已签字模块。辅助/沉陷走 Java | P2–P7 搜索 `workspaceApi`、`/static/models`、`/data`、旧 `/api/v1/remote/ws`。移除交付入口、旧调用、旧业务反代以及隐式 Python/fixture 回退。保留真实工具依赖的纯前端绘制和坐标模块。 |
| `/workspace/local`、`?source=python`、旧 `?remote=1` 和静态 `/v2-mock/` | 本地夹具及原型仅作开发/设计参考。交付深链回 Java 正式工作台 | P7 在交付构建验证不发布原型目录、业务调试桥或测试数据。未知路由仍回演示首页。 |

## 5. Java 唯一业务后端检查点

| 任务 | 核对结果要求 |
|---|---|
| P1 | 同一冻结请求快照发两条 Java POST，书签操作全经 Java。走廊失败显式重试，旧弹窗与本地孔投影退役。 |
| P2 | 项目/版本/地质资产由 Java 供数，虚拟孔由 Java IDW 计算。轴切/测距只做本地几何。旧交付导航与 Python 业务依赖撤除。 |
| P3 | Java 做管理员鉴权、版本绑定、blob 读取和补录审计。通过 READY 包哈希与剖面 Golden 复验地层未被附属资产混入。 |
| P4 | Java 负责场清单、manifest/data/profile 和错误响应。如需 Python 求值，仅 Java 可调该计算服务，断开后浏览器收到 Java 的可诊断错误。 |
| P5 | Java 资产、孔快照与个人配置。用跨版本和跨用户用例核对权限、写入隔离与 revision。 |
| P6 | KPI、图表和 provenance 可追到 Java 同版数据。导出和测距采用本地绘制和工程计算。 |
| P7 | 在真实部署关闭 Python 业务代理复跑各 P。对照 CDP 网络及代理日志按实际目的端核对 API、鉴权文件和 WS，请求具备相应 Java trace/版本证据。 |

## 6. 数据清理任务（P7）

1. **盘点并锁定保留集。** 通过 Java 管理账号列含归档的项目、版本、发布记录、书签和审计。记录各自 ID、名字、owner、版本绑定和哈希。以正式包 `hybrid_five_unit_gpr_engineering_20261204` 及快照哈希匹配 12-04 READY 版，保留「锦界煤矿三维地质模型」、该正式版、其实际资产/钻孔、P3/P4 追加的正式附属资产和有效非测试书签。历史环境的 project/version `7/7`、示例 `8` 是定位线索，实库按身份与哈希判定。[二期.5 数据整理记录](phase2-ui5-captures/README.md)
2. **做备份并演练。** 备份 Java DB 与 MinIO 对应对象索引，导出待清单、保留清单和计数，在独立演示库副本做 dry-run 并复核差异。安排低写入窗口，先把活动指针发布到正式版（已有 `POST /projects/{p}/versions/{v}/publish`），确认再清。保存前后证据以便恢复。用于双版本/越权验收的夹具单独留在临时库。
3. **清测试书签。** 先删 READY 示例及测试项目绑定书签，再逐条清正式版中的已知测试书签。现有 `DELETE /projects/{p}/section-bookmarks/{id}` 仅所有者可删，管理员能审计全部。用所有者删除或在隔离副本按确认清单执行运维清理。清掉对应本地「最后书签」指针/视图缓存，保留其他正式书签。若已有正式书签引用待清版本，先列出冲突并保留备份，待作者确认该线是否应在正式版另存后再处理该条。
4. **清测试项目和 v2 示例版本。** 项目 Java `DELETE /projects/{p}` 需 `If-Match`，语义为归档。还要从交付库物理排除旧项目/示例版本。优先以干净演示库装入保留集，切换后复核正式哈希及书签绑定。若必须原库清理，使用经过回滚演练的一次性事务，按 `V1__core_schema.sql`、`V2__phase1_tables.sql`、`V3__modeling_tasks.sql` 及新增迁移中的外键先处理待清记录的任务重试链、剖面任务/结果、书签、发布/导入/审计引用、样式、附属资产、孔段/资产，然后清版本/项目。保留正式记录，测试审计归档在备份。共享的 `file_blobs` 逐引用校验，DB 提交并完成保留集复验后才考虑回收无引用对象。
5. **复核与收尾。** 分别在 Java API、DB/对象存储引用及冷启动 UI 验证交付库仅有一个项目、一个 READY 正式版。活动指针对应它。正式包、精确 B—B′ 的 8/27 与 12/268、书签及附属资产都可读取。验证旧 v2 链接走兼容提示，清理走查期间临时创建的书签，并保存允许恢复的清单、快照位置及执行记录。

## 7. 风险与需业主确认的问题

| 风险 | 处理及验证节点 |
|---|---|
| 常规 UI 回归被深链或脚本注入掩盖。剖面两路响应混线 | P1 真实点击测试及业主亲手走查。两条请求共用不可变快照，单接口失败独立处理。 |
| READY 资产补录撞到既有不可变规则，或误把巷道/工作面送进 Java 剖面循环 | P3 用独立版本附属资产登记复用 blob，限制管理员、写审计，补录后复核 12-04 哈希及 Golden。 |
| 复用 QA 偏移时缩放/加载链重复应用，工作面同名文件被误选 | P3 锁定 QA SHA-256 与 alignment，用工程米和显示米双核对。P4 沿用同一来源。 |
| 沉陷 POSITION 序列、GLB 哈希或 GPU 能力不匹配。历史 Python 静态回退掩盖缺数 | P4 校验预生成数据及设备能力，给出明确错误。Java 独立运行复验，核对退出时纹理和材质。 |
| 任意平面封口中洞环被填实、旧轴命名误读 | P2 用真实工程坐标标签、规则网格退化与带洞样本。工作台验收同时切三轴和勘探线。 |
| 测试版本被活动指针、书签、审计或共享 blob 牵连 | P7 校验引用与身份，先做演示库副本及还原核对，最后清理。正式记录发生引用冲突时先保留对应备份。 |

**当前需业主确认的问题**　无。若 P7 实际发现正式书签引用待清版本，再提交对应书签供业主确认。
