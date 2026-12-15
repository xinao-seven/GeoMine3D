# P6 返工第一批：P6a 数据与基准 + P6b 四个统计视图

实施日期：2026-12-15
分支：`xinao-seven/gemine3d-phase2-delivery`（交付线，基线 `3d7e468`）
范围：仅 P6a + P6b；不含 P6c–P6e 分析联动与 P6f 白底入口改造。

## 1. 交付内容

### P6a 数据与基准

- `GeoMine3D/src/api/overview.ts`：新增统计只读元数据接口
  `fetchStatisticsProject / fetchStatisticsVersion（仅 READY）/ fetchStatisticsAssets /
  fetchStatisticsAuxiliary / fetchStatisticsSettlementFields / fetchStatisticsBoreholes(scope)`。
  只复用元数据与孔段，不下载 GLB / 位移二进制，不触发分析请求。
- `GeoMine3D/src/analysis/statistics.ts`：
  - 全量实测 `RESOURCE`（默认）与版本冻结 `SNAPSHOT` 严格分开；
  - 层厚 = `bottomDepthM − topDepthM`，负厚标异常并排除，真实 0 有效、缺失/非有限不入箱；
  - 直方图默认 8 箱、米制等宽左闭右开、末箱含最大值、同值合一箱，展示单位 m/cm 换算，
    空数组 0 箱且 `binTotal = validCount`；
  - 孔位有效/缺坐标、XY 范围、孔深合计/均值/范围、数据不全孔单列；
  - 工程资产按 `kind` 分组（roadway / workingFace / 其他）并保留 `shiftM` / `shiftApplied`；
  - 沉陷场各期 `maxSubsidenceM` / `affectedVertices`，缺期保留 `null` 断线。
- `GeoMine3D/src/domain/geology.ts`：地层类资产过滤、显式/隐式/其他分组、
  层位去重（正式 layerCode → 目录名称 → 对象 code，全缺各自未识别），
  render/shell 哈希齐备与 sharedGeometry 统计。
- `GeoMine3D/src/stores/statisticsStore.ts`：
  元数据 + 四路挂接资源独立请求/缓存/取消/序号校验/重试；来源切换立即清空旧孔图、
  选孔、选箱并取消旧 H；全量失败不回退冻结；刷新强制重取；切上下文清缓存；
  修复直达链接 `scope=SNAPSHOT` 与刷新中切来源的初始化竞争。
- `tools/verify-p6-data.mjs`：直连 Java 18080 独立复算 §5 全量/冻结两套数字、工程资产与沉陷场，
  并核对页面/store；覆盖异常输入（0、缺失、非有限、负厚、同值、空数组、端点失败与空数组区分等）。

### P6b 四个统计视图

- `GeoWorkspaceView.vue`：`stat=mine|holes|strata|engineering` 驱动互斥视图；
  `Stat`/`Scope` 与 URL 双向同步（视图切换 push、来源切换 replace），刷新/直达/前进后退恢复，
  离开清理 `stat/scope`，同版本返回记住最近视图，旧 `/overview` 落矿区概况；
  统计占满中央区时隐藏场景与底栏，退出恢复；场景 rAF/控制器/拾取暂停，保留同一 Canvas、相机与图层。
- 新增 `components/workspace/statistics/`：
  - `MineOverviewView.vue`：项目/版本/原点/20×、资源总数（可点击直达子页）、等比例孔位散点（点孔转 holes 定位）；
  - `HolesSegmentsView.vue`：钻探规模 KPI、孔口高程/层厚直方图（单位换算、点箱筛选）、孔表与分层展开（固定 m）；
  - `StrataModelView.vue`：模型构成（过滤辅助资产）、分层目录与哈希齐备、行选中属性、类型筛选（仅目录）；
  - `EngineeringSettlementView.vue`：巷道/工作面资产与 shiftM/shiftApplied、沉陷场选场与各期峰值曲线、
    “模拟数据，非实测”声明、阶段概要（不触发动画）。
- `StatisticsNav.vue` / `StatisticsPanel.vue` / `StatisticsControls.vue`：活动项 `aria-current="page"`；
  标题/主内容/右栏同步变化；右栏仅放当前视图有效操作与端点状态。
- `WorkbenchResultDock.vue`：移除旧统计底栏，统计不在底栏渲染。

## 2. 验收结果

| 检查 | 结果 | 证据 |
|---|---:|---|
| P6a 数据与基准（`tools/verify-p6-data.mjs`） | **43/43** | [p6a-reconciliation.json](p6a-reconciliation.json) · [regress-p6a.log](logs/regress-p6a.log) |
| P6b 工作台/四视图/双尺寸（`tools/verify-v2-workbench.mjs`） | **76/76** | [workbench-evidence.json](workbench/workbench-evidence.json) · [run.log](workbench/run.log) |
| P6 回归（统计 + 白底 + 帧序列，`tools/verify-v2-p6.mjs`） | **62/62** | [p6-evidence.json](p6-regression/p6-evidence.json) · [run.log](p6-regression/run.log) |
| P1 勘探线 | **81/81** | [regress-p1.log](logs/regress-p1.log) |
| P2 三套（工作台 76 / 轴切 23 / 测距虚拟孔 34） | **全过** | [工作台](logs/regress-p2-workbench.log) · [轴切](logs/regress-p2-clip.log) · [测距](logs/regress-p2-measure.log) |
| P4 沉陷正式场 | **40/40** | [regress-p4-settlement.log](logs/regress-p4-settlement.log) |
| P5A 统一设置/工具开关 | **59/59** | [regress-p5a.log](logs/regress-p5a.log) |
| P5B 资源/钻孔口径（`verify-java-assets.mjs`） | **123/123** | [regress-p5b.log](logs/regress-p5b.log) |
| P5C 标量着色/标签 | **46/46** | [regress-p5c.log](logs/regress-p5c.log) |
| P5D 视图/投影/动画 | **62/62** | [regress-p5d.log](logs/regress-p5d.log) |
| W405 Java 剖面（临时 5178 调试服，已停止） | **38/38** | [regress-w405.log](logs/regress-w405.log) |
| F1 剖面填充（临时 5173 fixture 服，已停止） | **33/33** | [regress-f1.log](logs/regress-f1.log) |
| F3 3D/2D 联动 + 书签（临时 5173 fixture 服，已停止） | **53/53** | [regress-f3.log](logs/regress-f3.log) |
| Java 测试（`mvn test`） | **258 项 / 255 通过 / 0 失败 / 3 跳过** | [java-tests.log](logs/java-tests.log) |
| 前端构建（`npm run build`） | 通过 | [build.log](logs/build.log) |

### 关键对账数字（Java 独立复算 = 页面）

- 身份：锦界煤矿三维地质模型，`activeVersionId=7`，版本 7 READY / `versionNo=1`，
  Gauss-Kruger，原点 `(37428072.485, 4300144.085, 1149.659) m`，显示 20×。
- 地层资产：8 对象 / 8 层，显式 5 / 隐式 3 / 其他 0，哈希齐备 8/8，sharedGeometry 8。
- 全量实测 `RESOURCE`：182 孔 / 3268 段，总进尺 25399.53 m（均值 139.558 m），
  高程 8 箱 `11,23,39,35,35,23,10,6`，厚度 8 箱 `2746,329,100,36,31,16,8,2`（零厚 4）。
- 冻结快照 `SNAPSHOT`：12 孔 / 268 段，总进尺 1871.32 m（均值 155.943 m），
  高程 8 箱 `3,0,2,3,1,2,0,1`，厚度 8 箱 `207,37,11,5,2,4,1,1`。
- 页面明确标注“当前模型 7 · 全量实测来自版本 8”，不切换工作台版本；两源不相加。
- 工程：roadway / workingFace 各 1 份，`shiftM=0.321506`，`shiftApplied=true`。
- 沉陷：1 场 `formal_8obj_pim_v1`（simulated），4 期，8 层，344047 顶点，
  峰值 3.905972 m（显示 3.906 m），各期 0 / 1.823 / 3.084 / 3.906 m，
  affectedVertices 0 / 195512 / 206014 / 209513。

### P6b 断言覆盖

- 1920×1080 与 1280×800 两档逐项点击四视图：唯一视图、旧节点卸载、标题/左栏/右栏/地址同步、
  内容卡片与图表渲染；统计占满中央区，场景隐藏并暂停 rAF/控制器/拾取，保留同一 Canvas/相机/图层。
- 交互：点散点转 holes 定位同一来源孔；孔表展开层段与选中详情；真实点击 ECharts 柱选箱
  （厚度首箱 / 高程首箱）命中孔表、清除恢复；来源切冻结 12/268 并清选孔/选箱；地层目录点行与类型筛选；
  工程资产/沉陷场/阶段概要（不触发动画）；资源卡片直达子页。
- 路由：浏览器前进后退恢复视图；离开统计清理 `stat/scope`；同版本返回记住最近视图；
  刷新当前版本重取数据并保留视图；直达 `stat=holes&scope=SNAPSHOT` 恢复；非法 `stat/scope` 归一。
- 两尺寸截图位于 `workbench/` 与 `p6-regression/`；对账 JSON 位于 `p6a-reconciliation.json`、
  `workbench/workbench-evidence.json`、`p6-regression/p6-evidence.json`。

## 3. 复现命令（Java 18080 + 交付前端 5185 保持运行）

```bash
node tools/verify-p6-data.mjs
node tools/verify-v2-workbench.mjs
node tools/verify-v2-p6.mjs
node tools/verify-p1-section-entry.mjs
node tools/verify-v2-clip.mjs
node tools/verify-v2-measure-virtual.mjs
node tools/verify-settlement-formal.mjs
node tools/verify-v2-p5a.mjs
node tools/verify-java-assets.mjs
node tools/verify-v2-p5c.mjs
node tools/verify-v2-p5d.mjs
# W405：临时 VITE_DEBUG_UI=1 java dev server :5178
# F1/F3：临时 VITE_SECTION_SOURCE=fixture VITE_DEBUG_UI=1 dev server :5173
cd GeoMine3D && npm run build
cd ../backend-java && mvn test
```
