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

---

# P6 返工第二批：P6c 同屏状态与调度 + P6d 勘探线双轴（2026-12-15）

分支：`xinao-seven/gemine3d-phase2-delivery`（基线 `02b2d61`）
范围：仅 P6c + P6d；不含 P6e（三轴/沉陷/虚拟孔/测量）与 P6f 白底改造。

## 1. 交付内容

### P6c 同屏状态与调度

- 新增 `GeoMine3D/src/stores/analysisLinkStore.ts`：
  - 保存 `sessionEpoch`（镜像 sectionStore）、`tool`、`baseLine`、`target{seq,position}`、`applied{seq,position,snapshotKey}`、
    `cursorS/hoverS`、`hoverCode/pinnedCode`、趋势点/趋势摘要/状态与事件日志；
  - 统一 action：`dragLine / sweepLine / setSweepOffset / play / pause / reset / seek / hoverSAt / hover / pin / setMetric / selectTrendPoint / sampleAt / readoutAt`；
  - 所有入口带 origin/epoch/seq，同 origin 同值忽略防回写循环；图表程序性高亮静默执行；
  - 书签恢复先暂停/递增代次，恢复上下文、线与显隐后以恢复线为新基准只提交一次；
  - 模块切统计时静止调度（`sectionStore.quiesce`）不补发请求；收起/切工具/页面隐藏暂停并保留位置，回来不自动续播；
    播放/拖动自动展开底栏；播放中隐藏/切统计/关工具停止推进。
- 重写 `GeoMine3D/src/stores/sectionStore.ts` 请求调度：
  - 连续输入至多每 150 ms 一组双 POST（≤7 组/秒连续；终点另计），同一时间仅一组在途、一个可覆盖待发目标；
  - 松手/暂停/自然结束/反向定位清待发并优先提交最终目标；在途键相同则复用并提升 targetSeq，否则取消旧组使旧结果失效；
  - 基准线变化、关工具、切版本递增 `sessionEpoch`，取消定时器/在途双路/环缓存并通知联动层；
  - 晚到/取消/过期代次结果不得回写；单路失败只禁用依赖项（环失败仍独立画走廊并标“无环”，走廊失败环/厚度/面积仍可用）；
  - 环+走廊双路同冻结快照，同键才拼图；环缓存最近 8 组或 32 MiB，反扫/回点复用；结果使用 `shallowRef` 避免环顶点深度代理开销。
- 新增 `GeoMine3D/src/analysis/frameTasks.ts`：帧级任务队列，主图重建（优先级 0）/三维填充（1）/厚度曲线（2）错帧执行，
  避免结果应用帧叠加长任务。
- 修改 `analysisToolStore.ts`（开启/关闭会话、播放源互斥、epoch/趋势释放）、`animationStore.ts`（扫掠基线/进度/复位 action）、
  `SceneCanvas.vue`（3D 拾取/悬停↔图表、拖动锁 s、里程游标竖线/选点标记、已算参考线、旧填充提示、页面隐藏与统计暂停、
  帧任务填充重建、代次取消封口回调）、`WorkbenchResultDock.vue`（剖面底栏结果区测试钩子）。
- 新增 `tools/verify-p6-linkage.mjs`：覆盖乱序、单路失败、600 ms 慢网、跨版本、底栏收起、切统计、关工具、
  3D↔图表、隐藏选层、纯函数采样单测、双尺寸布局与性能分位。

### P6d 勘探线双轴与扫掠趋势

- 新增 `GeoMine3D/src/analysis/sectionSamples.ts`：半开边逐站求交、按深度/角色扣洞加岛、合并重叠实区、
  多段顶底与合计求和、无交/缺层/拓扑异常断线（null）、扫掠平移/旋转/变长/交换/半宽判定、s↔点双向定位、站点 256–512。
- 重做 `components/workspace/SectionProfileChart.vue`：
  - 布局按 §3.1：底栏 1920≈340 px / 1280≈280 px，主图（剖面+孔柱，下接同里程厚度曲线）:趋势≈2:1，固定读数条；
  - 保留 P1/F1/F3 依赖的主图 `.profile-chart` 序列口径与点击/高亮；新增选层厚度曲线（精确 s 重算、分段顶底、断线原因）；
  - 1280 隐藏对象列并压窄左右栏，保证主图 canvas≥440 px、趋势≥220 px；
  - 游标移动只局部更新 markLine，不重建全部 series；告警浮层不引发布局/图表 resize 抖动。
- 新增 `components/workspace/SweepTrend.vue`：横轴有符号 d（m），纵轴单量纲可选（选层净面积 m² / 全剖面净面积 m² / 走廊孔数 孔）；
  只累计真实响应，按 d 排序、同位置覆盖、缺层/跳步/失败留缺口、最多 256 点；点实点暂停并回到该平面；目标虚线/已算实点区分；换层/换量纲零请求。
- 修改 `InspectorPanel.vue`（同屏选层/里程/顶底厚/已算与目标偏移读数、播放/暂停/复位接联动层）、
  `SectionLineManager.ts`（已算参考线、目标≠已算虚线、整线平移手柄、三维里程游标竖线与选层交点标记）、
  `SectionFillManager.ts`（响应自身 A/B 与旧填充 stale 提示、统计中暴露响应 line）。
- 修改 `GeoWorkspaceView.vue`（底栏默认高度 1920 340 / 1280 280、拖隔板记忆、1280 压窄左右栏保持主图/趋势下限）。

## 2. 硬断言对账（Java 7 / 版 7，独立复算 = 页面 = 趋势点）

| d (m) | L06 顶 / 底 / 厚 (m) | L06 净面积 m² | 全剖面净面积 m² | 走廊孔/段 |
|---:|---|---:|---:|---:|
| 0 | 1110.180 / 1107.006 / 3.174 | 42698 | 2262880.188 | 16 / 305 |
| +200 | 1108.188 / 1104.929 / 3.258 | 43349 | 2288227.958 | 2 / 32 |
| +400 | 1107.454 / 1104.114 / 3.340 | 43927 | 2315931.905 | 2 / 32 |

- 校验点：`sectionStore.result.a/b` 与 `corridor.a/b` 均为相对 B—B′ 北移 +d 后的真实端点；每条趋势点的 L06/全剖面/孔数来自真实双路响应；
  脚本直连 Java 独立求交复算一致，仅移动装饰游标不满足上述请求/响应/趋势断言。
- 趋势：3 点按 d 排序；反扫回 +200 m 命中环缓存且零网络（`cacheStats.hits` +1）；换全剖面/孔数/换 L01 零请求；
  复位回最初 A/B 且点数不变；旋转/变长递增 epoch、旧序列清空并从 d=0 重新开始。

## 3. 调度与边界验证

- 连续拖动 1.5 s：9 组双 POST 示例，连续间隔最小 150.3 ms，单组在途（ring/corridor 活跃均 ≤1），每秒≤7 组，松手 196 ms 内最终收敛且 applied.seq=target.seq。
- 600 ms 慢网注入：单组在途无串帧，松手后约 0.88 s 收敛，静止 700 ms 内无新请求。
- 单路 500：走廊失败时仍返回 L06 厚度/净面积，仅走廊孔置空标错；环失败时走廊独立画孔/里程轴并显示“无环”提示、趋势层值断线为 null；恢复后双路成对。
- 乱序（provider 延迟旧响应）：旧 200 m 响应晚到不回写已应用 400 m；`requestInfo.aborted` 递增。
- 跨版本：v7 在途双路在切到 v8 时被取消，v8 仅记录自身快照键点，切回 v7 恢复 8/27/16/305。
- 底栏收起：播放中收起暂停并停在新位置，静止后无新请求；重开保留位置不续播；收起态直接播放自动展开。
- 页面隐藏：暂停且位置不变，恢复可见不自动续播。
- 切统计：隐藏/暂停场景渲染与调度，位置/会话保留、无新请求；切回分析保留位置不自动续播。
- 关工具：epoch+1、双路取消、待发清空、图表卸载，等待 800 ms 无晚到回写；重开从 d=0 新趋势开始。
- 3D↔图表：三维点击剖面点 Q 得 s=3720.76 并锁定 L06/来源 3d、三维游标可见；主图悬停/点击与厚度图点击反向定位，读数按精确 s 重算、三维游标同步；
  拖动锁 s（拖动中 seek/hover 忽略），改短线长后截到新端点并提示；未落在剖面上的模型拾取只选层不伪造里程；
  隐藏选中层回落到下一可见相交层并提示、全隐藏提示选择图层。
- 纯函数单测：半开边（s=0 命中、s=10 边界无交 null）、HOLE 扣减 7 m、深度 2 岛回加 8 m、多段合计 6 m 且两段顶底保留、
  重叠实区合并、无交/缺层 null、站点 256/400/512、平移/旋转/变长/交换/半宽判定、s↔点公式。

## 4. 性能实测（§3.4，交付机）

- 环境：Windows 10，HeadlessChrome 158（headless + 硬件 GPU），`ANGLE (NVIDIA GeForce RTX 4060, Direct3D11)`，
  1920×1080 @1x，12 核，前端 Vite dev 5185（`--mode java`），Java 18080 同机 localhost；数据：项目 7 / 版本 7，L06 锁定。
- 方法：热身后连续拖动 3×30 s（每 ~4.5 s 松手采样最终收敛；每段含游标移动）；JSON 见 `p6cd/p6cd-evidence.json`、逐请求日志 `p6cd/p6cd-requests.json`。
- 结果（p95 / p50）：

| 指标 | 实测 | 目标 | 样本 |
|---|---:|---:|---:|
| 输入→三维目标 | 1.9 / 1.5 ms | ≤50 ms | 2265 |
| 输入→三维游标 | 0.9 / 0.7 ms | ≤50 ms | 126 |
| 帧间隔（rAF） | 32.5 / 11 ms（max 54.8） | ≤33 ms | 6317 |
| 响应完成→图表绘制 | 27.9 / 5.6 ms | ≤100 ms | 574 |
| 本机松手→最终双路完成 | 309.0 / 68.5 ms（max 322.2） | ≤800 ms | 21 |
| 连续请求组/秒 | 连续≤7（含终点窗口 max 8，终点另计） | ≤7 组/秒 | — |
| 在途组 | ring/corridor 均 ≤1 | 单组在途 | — |
| 趋势点数 / 环缓存 | 256 点（上限）/ 8 组 · 0.79 MiB | ≤256 / ≤8 组或 32 MiB | — |

- 说明：本机若用 `--disable-gpu --enable-unsafe-swiftshader` 强制软渲染，空闲帧已约 67–83 ms（环境渲染瓶颈，非本功能调度），
  因此性能分位按交付机硬件 GPU 记录；脚本可用 `P6C_SOFTWARE=1` 复现软渲染环境，用 `P6_PERF_SKIP=1` 跳过性能段。

## 5. 验收与回归

| 检查 | 结果 | 证据 |
|---|---:|---|
| P6c+P6d（`tools/verify-p6-linkage.mjs`） | **65/65** | [p6cd-evidence.json](p6cd/p6cd-evidence.json) · [p6cd-requests.json](p6cd/p6cd-requests.json) · [run.log](p6cd/run.log) · `p6cd/*.png` |
| 1920×1080 关键帧（d=0/+200/+400、趋势点回放） | 已存 | `p6cd/1920-l06-s6400-d*.png` · `1920-trend-click-d400.png` |
| 1280×800 关键帧与布局（底栏 280 / 主图 465 / 趋势 225） | 已存 | `p6cd/1280-l06-s6400-d200.png` |
| P1 勘探线 | **81/81** | [regress-p1.log](logs/regress-p1.log) |
| P2 三套（工作台 76 / 轴切 23 / 测距虚拟孔 34） | **全过** | [工作台](logs/regress-p2-workbench.log) · [轴切](logs/regress-p2-clip.log) · [测距](logs/regress-p2-measure.log) |
| P4 沉陷正式场 | **40/40** | [regress-p4-settlement.log](logs/regress-p4-settlement.log) |
| P5A 统一设置/工具开关 | **59/59** | [regress-p5a.log](logs/regress-p5a.log) |
| P5B 资源/钻孔口径 | **123/123** | [regress-p5b.log](logs/regress-p5b.log) |
| P5C 标量着色/标签 | **46/46** | [regress-p5c.log](logs/regress-p5c.log) |
| P5D 视图/投影/动画 | **62/62** | [regress-p5d.log](logs/regress-p5d.log) |
| W405 Java 剖面（临时 5178，已停止） | **38/38** | [regress-w405.log](logs/regress-w405.log) |
| F1 剖面填充（临时 5173 fixture，已停止） | **33/33** | [regress-f1.log](logs/regress-f1.log) |
| F3 3D/2D 联动 + 书签（临时 5173 fixture，已停止） | **53/53** | [regress-f3.log](logs/regress-f3.log) |
| P6a 数据与基准 / P6 回归 | **43/43 / 62/62** | [p6a](logs/regress-p6a.log) · [p6](logs/regress-p6.log) |
| 前端构建（`npm run build`） | 通过 | [build.log](logs/build.log) |
| Java 测试（`mvn test`） | **258 项 / 255 通过 / 0 失败 / 3 跳过** | [java-tests.log](logs/java-tests.log) |

## 6. 复现命令

```bash
# Java 18080 + 交付前端 5185（--mode java）保持运行
node tools/verify-p6-linkage.mjs                  # P6c+P6d（含 3×30s 性能分位）
P6_PERF_SKIP=1 node tools/verify-p6-linkage.mjs   # 仅功能与布局
node tools/verify-p1-section-entry.mjs
node tools/verify-v2-p5d.mjs
# 其余回归同第一批 README；W405/F1/F3 使用临时 5178/5173 服务后停止
cd GeoMine3D && npm run build
cd ../backend-java && mvn test
```

未完成（留给下一批）：P6e（三轴/沉陷/虚拟孔/测量的同屏双轴与反向操作）。

---

# P6d 布局调整（方案 A）：底栏减负 + 3D 视口浮动扫掠趋势卡片（2026-12-15）

分支：`xinao-seven/gemine3d-phase2-delivery`（基线 `9ec05a8`）
范围：仅 P6d 布局与相关验收脚本/证据；P6c/P6d 联动语义、数据口径、沉陷算法与建模均不变。

## 1. 交付内容

- `GeoWorkspaceView.vue`：底栏默认高度 1920≈256 px（250–260）/ 1280≈216 px（210–220）；
  浮动趋势卡片挂载在 `.scene`（3D 视口）内，天然不遮挡右栏。
- `SectionProfileChart.vue`：
  - 底栏只保留 2D 剖面（当前剖面 s–高程 + 孔柱）与紧贴其下、共用 s 轴的薄厚度条
    （1920 70 px / 1280 60 px）；`SweepTrend` 移出底栏，主图占满底栏宽度（1920 约 1034 px /
    1280 约 706 px），沿用既有 `.profile-chart` 序列口径与点击/高亮。
  - 主图高度 <140 px 时使用紧凑 ECharts 网格（隐藏轴名、收紧边距），全屏读图恢复完整轴名与边距。
  - 底栏读数条保留 选层 / 里程 s / 顶底 / 合计厚 / 分段 / 已算与目标偏移 / 走廊孔段 / 提示。
- `SweepTrend.vue`：改为 3D 视口右上角浮动卡片（约 300×180 px，深色半透明 + Element Plus 风格，标题「扫掠趋势」）：
  - 内容：d–净面积趋势曲线（沿用选层净面积 / 全剖面净面积 / 走廊孔数量纲切换）、
    当前点游标（目标虚线 + 已算实线/实点）、当前 d 与面积数值、目标/已算偏移、
    暂停 / 复位 / 固定 / 收起按钮；
  - 显隐：初始隐藏；拖动整线、播放扫掠或扫掠定位时自动出现；可固定常显；
    `×` 收成小标签「扫掠趋势」，主动收起后拖动/播放不自动弹，点标签再展开；
    切工具隐藏并按原联动规则保留/清除状态，切统计卸载卡片、返回分析保留位置与卡片状态，
    关工具/切版本重置；可拖动位置，始终限制在 3D 视口内（不遮右栏与底栏主图）；
    外层 layer `pointer-events:none`，事件只挂在卡片上，不阻挡下方模型拾取/旋转。
- `analysisLinkStore.ts`：新增 `trendCardPinned / trendCardCollapsed / trendCardAutoShown / trendCardPos`
  与 `trendCardVisible / trendCardTagVisible`，以及 `showTrendCard / toggleTrendCardPin /
  collapseTrendCard / expandTrendCard / setTrendCardPos`；150 ms 合并、单组在途、目标/已算、
  精确游标、3D↔图表联动、换层/换线/切版本重置等既有调度语义未改。
- `InspectorPanel.vue`：右栏保留参数、选层控件与剖面状态，去掉与底栏读数条重复的
  里程 / 顶底 / 厚度 / 偏移 / 走廊孔段数值行，同一数值只显示一次。
- `remoteControl.ts` / `SceneCanvas.vue`：补充 `__geomine.link.card() / pinCard() / collapseCard() /
  expandCard() / showCard() / resetCardPos()` 与 `handles.workspaceStore`（验收脚本用）。
- `tools/verify-p6-linkage.mjs`：新增浮动卡片断言（初始隐藏、拖动整线/播放自动出现、固定常显、
  收起为小标签且不自动弹、点标签再展开、可拖动且始终在视口内、不遮右栏/底栏主图、
  layer `pointer-events:none` 与卡片内外命中、切工具/切统计/切版本状态、暂停/复位按钮、
  当前 d/面积与目标/已算读数、两尺寸卡片位置与尺寸）。

## 2. 布局实测（DOM，证据见 `p6cd-layout/p6cd-layout-dom.json`）

| 视口 | 底栏 | 主图 canvas | 薄厚度条 | 读数条 | 3D 视口 | 浮动卡片 |
|---|---:|---:|---:|---:|---:|---|
| 1920×1080 | 256 px | 1032×85 px（面板 1034 px 宽） | 70 px（1032×52） | 20 px | 722 px 高 | 300×180 px；距视口右 13 / 上 41 px，不重叠右栏/底栏/主图 |
| 1280×800 | 216 px | 704×67 px（面板 706 px 宽） | 60 px（704×43） | 18 px | 482 px 高 | 300×180 px；不重叠右栏/底栏/主图 |

## 3. 硬断言对账（联动数据口径不变）

| d (m) | L06 顶 / 底 / 厚 (m) | L06 净面积 m² | 全剖面净面积 m² | 走廊孔/段 |
|---:|---|---:|---:|---:|
| 0 | 1110.180 / 1107.006 / 3.174 | 42698 | 2262880.188 | 16 / 305 |
| +200 | 1108.188 / 1104.929 / 3.258 | 43349 | 2288227.958 | 2 / 32 |
| +400 | 1107.454 / 1104.114 / 3.340 | 43927 | 2315931.905 | 2 / 32 |

- 浮动卡片当前值同步：d=+400 时显示 `d +400 m · 选层净面积 43,927.00 m²`，`目标 +400 · 已算 +400`；
  d=+200 时显示 `d +200 m · 选层净面积 43,349.00 m²`。
- 反扫回 +200 m 命中环缓存且零网络；换全剖面/孔数/换 L01 零请求；复位不改趋势总数；
  旋转/变长递增 epoch 并清空旧序列；切版本取消旧在途双路且卡片重置隐藏。

## 4. 验收与回归

| 检查 | 结果 | 证据 |
|---|---:|---|
| P6d 布局（`tools/verify-p6-linkage.mjs`，含 3×30 s 性能分位） | **82/82** | [p6cd-evidence.json](p6cd-layout/p6cd-evidence.json) · [p6cd-requests.json](p6cd-layout/p6cd-requests.json) · [p6cd-layout-dom.json](p6cd-layout/p6cd-layout-dom.json) · [run.log](p6cd-layout/run.log) |
| 两尺寸截图 | 已存 | `p6cd-layout/1920-layout-default.png` · `1920-l06-s6400-d*.png` · `1920-trend-click-d400.png` · `1280-l06-s6400-d200.png` |
| P1 勘探线 | **81/81** | [regress-p1.log](p6cd-layout/logs/regress-p1.log) |
| P2 三套（工作台 76 / 轴切 23 / 测距虚拟孔 34） | **全过** | [工作台](p6cd-layout/logs/regress-p2-workbench.log) · [轴切](p6cd-layout/logs/regress-p2-clip.log) · [测距](p6cd-layout/logs/regress-p2-measure.log) |
| P4 沉陷正式场 | **40/40** | [regress-p4-settlement.log](p6cd-layout/logs/regress-p4-settlement.log) |
| P5A 统一设置/工具开关 | **59/59** | [regress-p5a.log](p6cd-layout/logs/regress-p5a.log) |
| P5B 资源/钻孔口径 | **123/123** | [regress-p5b.log](p6cd-layout/logs/regress-p5b.log) |
| P5C 标量着色/标签 | **46/46** | [regress-p5c.log](p6cd-layout/logs/regress-p5c.log) |
| P5D 视图/投影/动画 | **62/62** | [regress-p5d.log](p6cd-layout/logs/regress-p5d.log) |
| W405 Java 剖面（临时 5178，已停止） | **38/38** | [regress-w405.log](p6cd-layout/logs/regress-w405.log) |
| F1 剖面填充（临时 5173 fixture，已停止） | **33/33** | [regress-f1.log](p6cd-layout/logs/regress-f1.log) |
| F3 3D/2D 联动 + 书签（临时 5173 fixture，已停止） | **53/53** | [regress-f3.log](p6cd-layout/logs/regress-f3.log) |
| P6a 数据与基准 | **43/43** | [regress-p6a.log](p6cd-layout/logs/regress-p6a.log) |
| P6 回归（统计 + 白底 + 帧序列） | **62/62** | [regress-p6.log](p6cd-layout/logs/regress-p6.log) |
| 前端构建（`npm run build`） | 通过 | [build.log](p6cd-layout/logs/build.log) |

> 注：P1/F1/F3/W405 的脚本会重写各自旧证据目录；本次交付证据统一归档在 `p6cd-layout/`（含日志），
> 旧证据目录保持原有基线不变。
>
> 性能分位（本机 1920×1080，3×30 s）：输入→三维目标 p95 2.0 ms、游标 p95 1.0 ms、
> 帧间隔 p95 32.5 ms、响应→图表绘制 p95 37.8 ms、松手→最终双路完成 p95 119 ms；
> 连续请求 ≤7 组/秒、ring/corridor 单组在途、趋势 256 点、环缓存 8 组 / 0.75 MiB，均达标。

## 5. 复现命令

```bash
# Java 18080 + 交付前端 5185（--mode java）保持运行
node tools/verify-p6-linkage.mjs                  # P6c+P6d 布局（含 3×30 s 性能分位）
P6_PERF_SKIP=1 node tools/verify-p6-linkage.mjs   # 仅功能与布局
node tools/verify-p1-section-entry.mjs
node tools/verify-v2-p6.mjs
# 其余回归同前；W405 使用临时 5178，F1/F3 使用临时 5173 fixture 服务后停止
cd GeoMine3D && npm run build
```

---

# P6 返工第二批 2b：P6e（其余分析工具的同屏反馈与联动）（2026-12-15）

分支：`xinao-seven/gemine3d-phase2-delivery`（基线 `70a6e7f`）
范围：仅 P6e（三轴剖切 / 沉陷阶段 / 虚拟孔 / 测量 / 层显隐联动）；不含 P6f（白底出图改 URL/脚本 API、去入口、帧导出）。
布局：沿用方案 A——底栏只放当前工具的主结果，沉陷叠加细条仅叠加在勘探线厚度面板右侧，不重开堆满底栏。

## 1. 交付内容

### 三轴剖切（`ClipPanel.vue`、新增 `ClipResultPanel.vue`、`AxialCapManager.ts` 配合、`sceneStore.ts`、`SceneCanvas.vue`）
- 底栏新增 ECharts 阶梯采样图（`工程位置 m → 相交层数`）与右侧读数卡（活动轴 / 保留侧 / 坐标 / 封口环数 / 三角数）。
- `AxialCapManager` 完成本次构建后才写入 `applied` 与采样点；构建中登记 `pending`（界面「构建中…」），不写 0；封口关闭仅报位置（层数/环/三角数为 null，不追加采样点）。
- 滑块与播放共用 `toolState.clipHeight` 目标线，滑块同步 `animationStore.sweep.current`；点击阶梯实点暂停播放并回切到该实点平面。
- 工程值按 `origin.x + world.x`、`origin.y − world.z`、`origin.z + world.y / verticalScale` 换算；切轴 / 改可见集合 / 改竖向倍率（或原点）立即使旧采样失效。
- 轴切全程不请求竖直勘探线/虚拟孔接口，不使用三角数推算面积。

### 沉陷阶段（`settlementStore.ts`、`SettlementProfilePanel.vue`、`SettlementPanel.vue`、`SectionProfileChart.vue`、`SceneCanvas.vue`）
- 开启后按有效 A/B（无编辑即 B—B′）自动请求 `GET V/settlement-fields/{id}/profile`（ax/ay/bx/by、stage 索引、layer、samples=201）。
- 缓存键 = 场哈希（`dataSha256`）+ 线端点全精度 + 层 + 期；当前期优先，完成后空闲预取其余三期（单路串行、并发 ≤2，4 期缓存互不打断）；切层/切期命中缓存零网络；无匹配曲线显示「本期采样中」。
- 底栏左侧：当前层/当前线的 s–dz（m，向下为负，零期负零归一显示 0）；右侧：月 → 全场最大绝对下沉量（m，非负）折线与可点月份；播放同步阶段标记、GPU 变形、右栏数值；点月份暂停定位。
- 沿线悬停与三维共用 s（`settlementStore.hoverS`），三维新增 `__settlement_cursor__` 共享里程游标；三维悬停地层反算共享 s，图表同步读数。
- 倍率/着色/基线只改 GPU 显示，不重发 profile、不改缓存曲线；模拟声明常驻。
- 沉陷已开 + 勘探线任务：在勘探线结果区叠加单独标轴的当前期 s–dz 细条（替换次要图例，保留选层厚度与扫掠趋势）；仅在有场且当前选层可采样时出现；拖动中不请求新线，仅显示最近匹配缓存或「待采样」，停稳后只取当前线当前期一次（不每步扫掠打四期请求）；地质环与厚度仍来自 Java 原始剖面。

### 虚拟孔（`VirtualBoreholePanel.vue`、`VirtualSamplePanel.vue`、`virtualBoreholeStore.ts`、`SceneCanvas.vue`）
- 底栏改为：深度向下分层柱（ECharts 自定义柱，选段标亮对应深度）+ 邻孔距离条形图（点击标记同源实孔 / 未加载只标位置）+ 右侧顶底厚与来源追溯（随响应/选段切换）。
- 仅确认点时发请求（工具开启默认确认当前线中点；工程 XY 点确认才发；三维点选点击即确认）；拖动剖面线不再自动取样。POST 传 `modelVersionId`、`point`、`useResourceBoreholes=true`。
- 邻孔为空/无结果/失败明确显示（失败清空旧结果，不保留误导性结果）；虚拟孔不写入统计孔数或钻孔 catalog。

### 测量（`MeasurePanel.vue`、`WorkbenchResultDock.vue`、`MeasureTool.ts`、`sceneStore.ts`）
- 未完成拾取仅预览（第一点标记 + 跟随预览线），Esc 取消；两点完成后底栏追加工程 XYZ 与工程距离 m（独立复算一致）。
- 点底栏/右栏记录高亮对应三维线段（工程橙 → 高亮青），删除/清空时列表、三维工具图元、高亮双边同步；关工具保留已完成记录、切版本清空；显示倍率不参与距离。

### 层显隐、拾取、选择（`StratumModelLoader.ts`、`analysisLinkStore.ts`、`SectionProfileChart.vue`、`SceneCanvas.vue`）
- 场景网格写入 `objectCode`（= 资产 `A.code`），`sceneStore.stratumObjectModels` 建立映射；场景地层、剖面图例、剖面图中同层双向悬停，点击锁定，移出恢复锁定。
- 有效显隐 = 剖面局部开关 × 模型总开关（资源树/表示可见性 + 模型级开关）取交集；局部开关只写 `sectionStore.objectStates`，不反写总开关。
- 隐藏后去掉 3D 填充、拾取与 2D 系列填充（序列保持稳定顺序，pathData 置空），自动切到下一可见相交层并提示；全隐藏提示选择图层；选层暂未相交保留选择并断线。
- 全剖面净面积显式标注「全部对象」且不随显隐变化；颜色/透明度/悬停选择不重发剖面请求、不改变版本统计。

### 验收脚本
- 新增 `tools/verify-p6-tools.mjs`（102 项）：三轴往返与阶梯采样/构建中不写 0/实点回切/封口关闭仅报位置/失效；四期曲线与游标/缓存预取/只改显示/本期采样中；沉陷+勘探线叠加细条拖线请求上限；虚拟孔确认点/分层柱/邻孔/空结果/统计隔离；测量预览/高亮/双边删除；objectCode 对齐/双向悬停/隐藏切层/总开关交集/选层未相交断线/颜色透明度零请求；1920×1080 与 1280×800 布局与截图。

## 2. 硬断言对账（Java 7 / 版 7，独立复算 = 页面 = 缓存）

| 项 | 结果 |
|---|---|
| 三轴 X / Y / Z 工程位置 m | 37428192.485 / 4300064.085 / 1150.91 |
| 封口（同 P2 配置：负向 ≤） | 8 层；31 环 / 4811 三角；25 环 / 5845 三角；42 环 / 6005 三角 |
| 沉陷四期 min(points.dz) m | 0 / −1.613 / −2.714 / −3.431 |
| 沉陷 s=6400 的 dz m | 0 / −1.078 / −1.850 / −2.361 |
| 全场最大 \|dz\| m（0/3/6/12 月） | 0.000 / 1.823 / 3.084 / 3.906（非负） |
| 虚拟孔（中点） | 8 邻孔 / J707 186.95 m；煤3-1 顶 104.83 / 底 108.08 / 厚 3.24 m；17 层 |
| 测量工程距离 | 独立复算与响应一致；5× 显示倍率下不变 |
| 剖面 L06（s=6400） | 顶 1110.180 / 底 1107.006 / 厚 3.174 m；全剖面净面积 2,262,880.188 m²（全部对象） |
| 沉陷叠加细条拖线 | 5 步拖动 0 新 profile 请求；停稳仅新增 1 条当前期 L06 请求；趋势/厚度保留 |

## 3. 验收与回归

| 检查 | 结果 | 证据 |
|---|---:|---|
| P6e 新脚本（`tools/verify-p6-tools.mjs`） | **102/102** | [p6e-evidence.json](p6e/p6e-evidence.json) · [run.log](p6e/logs/verify-p6-tools.log) · `p6e/*.png` |
| 1920×1080 关键帧 | 已存 | `p6e/1920-clip-*.png` · `1920-settlement-*.png` · `1920-section-settlement-strip*.png` · `1920-section-linkage.png` · `1920-virtual.png` · `1920-measure.png` |
| 1280×800 关键帧 | 已存 | `p6e/1280-clip.png` · `1280-settlement.png` · `1280-virtual.png` · `1280-measure.png` · `1280-section-settlement-strip.png` |
| P1 勘探线 | **81/81** | [regress-p1.log](p6e/logs/regress-p1.log) |
| P2 三套（工作台 76 / 轴切 23 / 测距虚拟孔 34） | **全过** | [工作台](p6e/logs/regress-p2-workbench.log) · [轴切](p6e/logs/regress-p2-clip.log) · [测距](p6e/logs/regress-p2-measure.log) |
| P4 沉陷正式场 | **40/40** | [regress-p4-settlement.log](p6e/logs/regress-p4-settlement.log) |
| P5A 统一设置/工具开关 | **59/59** | [regress-p5a.log](p6e/logs/regress-p5a.log) |
| P5B 资源/钻孔口径 | **123/123** | [regress-p5b.log](p6e/logs/regress-p5b.log) |
| P5C 标量着色/标签 | **46/46** | [regress-p5c.log](p6e/logs/regress-p5c.log) |
| P5D 视图/投影/动画 | **62/62** | [regress-p5d.log](p6e/logs/regress-p5d.log) |
| P6a 数据与基准 | **43/43** | [regress-p6a.log](p6e/logs/regress-p6a.log) |
| P6 回归（统计 + 白底 + 帧序列） | **62/62** | [regress-p6.log](p6e/logs/regress-p6.log) |
| P6c+P6d 联动布局（`verify-p6-linkage.mjs`，含 3×30 s 性能分位） | **82/82** | [regress-p6-linkage.log](p6e/logs/regress-p6-linkage.log) |
| W405 Java 剖面（临时 5178，已停止） | **38/38** | [regress-w405.log](p6e/logs/regress-w405.log) |
| F1 剖面填充（临时 5173 fixture，已停止） | **33/33** | [regress-f1.log](p6e/logs/regress-f1.log) |
| F3 3D/2D 联动 + 书签（临时 5173 fixture，已停止） | **53/53** | [regress-f3.log](p6e/logs/regress-f3.log) |
| Java 测试（`mvn test`） | **258 项 / 255 通过 / 0 失败 / 3 跳过** | [java-tests.log](p6e/logs/java-tests.log) |
| 前端构建（`npm run build`） | 通过 | [build.log](p6e/logs/build.log) |

> 注：P1/F1/F3/W405/P2/P4/P5/P6/P6-linkage 的脚本会重写各自旧证据目录与 `p6cd-layout/`；本次交付证据统一归档在 `p6e/`（含日志与截图），旧证据目录保持原有基线不变。
>
> P6-linkage 最终性能（本机 1920×1080，3×30 s）：输入→三维目标 p95 2.2 ms、游标 p95 1.2 ms、
> 帧间隔 p95 30.0 ms、响应→图表绘制 p95 54.2 ms、松手→最终双路完成 p95 122.7 ms，均达标。
>
> P6e 新脚本控制台 0 错误/0 未捕获异常；两尺寸底栏 1280 下 clip/settlement/measure 216 px、virtual 384 px，
> 勘探线 216 px（主图 704×67、厚度条 60 px、叠加细条 237×31 在厚度面板内），均无横向溢出。

## 4. 复现命令

```bash
# Java 18080 + 交付前端 5185（--mode java）保持运行
node tools/verify-p6-tools.mjs
node tools/verify-p6-linkage.mjs
node tools/verify-p1-section-entry.mjs
node tools/verify-v2-workbench.mjs
node tools/verify-v2-clip.mjs
node tools/verify-v2-measure-virtual.mjs
node tools/verify-settlement-formal.mjs
node tools/verify-v2-p5a.mjs
node tools/verify-java-assets.mjs
node tools/verify-v2-p5c.mjs
node tools/verify-v2-p5d.mjs
node tools/verify-p6-data.mjs
node tools/verify-v2-p6.mjs
# W405：临时 VITE_DEBUG_UI=1 npm run dev:java -- --port 5178
# F1/F3：临时 VITE_SECTION_SOURCE=fixture VITE_DEBUG_UI=1 npm run dev -- --port 5173
cd GeoMine3D && npm run build
cd ../backend-java && mvn test
```

P6f 已完成（白底去入口、规范 URL/脚本 API 与帧导出同步）：见 [p6f/README.md](p6f/README.md)。

---

# P6 返工第四批：P6g 集成与交付门槛（2026-12-15）

交付门槛证据、全量回归与验收说明统一归档在 [final/README.md](final/README.md)（数据对账与哈希自检见
[final/reconciliation.json](final/reconciliation.json)、[final/hashes.json](final/hashes.json)）。

- **自动化**：`verify-p6-delivery-evidence.mjs` **74/74**；前端构建通过；Java `mvn test` 258 项 / 255 通过 / 0 失败 / 3 跳过；
  P6a 43/43、P6b 工作台 76/76、P6 62/62、P6c/P6d 82/82（首跑 ECharts tooltip 控制台偶发 81/82 已留档，重跑 82/82）、
  P6e 102/102、U02 25/25、U03 14/14、真实证据 15/15、P1 81/81、P2 轴切 23/23、测距虚拟孔 34/34、P4 40/40、
  P5A 59/59、P5B 123/123、P5C 46/46、P5D 62/62；夹具单列：W405 38/38、F1 33/33、F3 53/53（临时服务已停止）；
  新增 `verify-p6-flow.mjs`（§3 连续操作流程，1920/1280 两档）**24/24**、`verify-p6-java-only.mjs`
  （关 Python 代理下 14 条普通路由零旧业务请求/零旧 WS）**16/16**。
- **真实缺陷修复**：切统计再返回时 `SelectionManager.setEnabled(false)` 触发 `onSelect(null)` 会清空锁定层（L06 回落 L01、
  读数由 3.258 m 变 23.005 m）；改为程序性暂停静默保留选中/锁定状态（`SelectionManager.ts` + `SceneCanvas.vue`），
  修复后相关回归与 §3 流程全过。
- **交付门槛**：双尺寸关键帧/流程截图与统计四视图（`final/keyframes/`、`final/flow/`）、数据对账 JSON、请求序号与延迟日志及
  性能分位、四图 PNG+provenance 与帧序列+manifest 哈希复核、失败项与复现命令清单、自动化/业主走查分列均已登记于
  [final/README.md](final/README.md)。业主走查待执行；P7 旧路径/数据未删除。
