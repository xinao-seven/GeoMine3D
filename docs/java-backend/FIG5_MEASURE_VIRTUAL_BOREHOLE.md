# 图 5-5 两点测距工程坐标读数 与 图 5-7 虚拟钻孔面板（前端取证）

- 日期：2026-12-10（本机 UTC+8）
- 前端分支：`xinao-seven/gemine3d-fig-ui`（基于 `xinao-seven/gemine3d-integration` HEAD `745620a`）
- Java 后端：`C:/Users/xinao/orca/workspaces/GeoMine3D/java-backend-integration`（未修改代码）
- 数据版本：project **7** / version **7**（12-04 正式融合包，8 对象 / 12 孔 268 段）
- 取证脚本：`tools/verify-fig5-measure-virtual.mjs`（Chrome headless + CDP 真实鼠标/网络驱动，**48/48 断言通过**）
- 证据 JSON：`docs/java-backend/captures/fig5-browser-evidence.json`

> 口径说明（P5B，2026-12-14）：本文件记录的图 5-5/5-7 取证基于版本原生 12 孔快照。P5B 起工作台展示 182 孔全量实测日志，剖面/虚拟孔请求显式 `useResourceBoreholes=true`，精确 B—B′ 走廊为 16 孔/305 段；冻结默认接口口径仍为 12 孔/268 段。见 `docs/v2-borehole-fix/README.md`。

## 0. 结论摘要

| 论文图 | 交付物 | 关键读数 | 状态 |
|---|---|---|---|
| 图 5-5 两点测距 | `captures/fig5-5-measure-engineering.png`、`fig5-5-measure-readout.png` | 端点工程坐标 P1/P2 + 工程距离 D=8242.05 m（本轮点击点）；显示距离 8247.70 m（含 20× 竖向） | **完成** |
| 图 5-7 虚拟钻孔 | `captures/fig5-7-virtual-borehole-java.png`、`fig5-7-virtual-borehole-panel.png` | 中点 37428072.485 / 4300144.085；8 邻孔（J707 186.95 m）；煤3-1 顶/底/厚 104.80 / 108.04 / 3.23 m；20 层段厚度柱状图 | **完成** |

两张图由同一次浏览器会话产出，剖面与虚拟孔均固定在同一模型版本 7；测距端点与虚拟孔中点使用同一工程坐标口径（`displayZScale=20` 只作用于显示，不进入距离/IDW）。

## 1. 实现落点

| 文件 | 改动 |
|---|---|
| `GeoMine3D/src/three/tools/MeasureTool.ts` | 新增工程坐标基准提供者；测距时把两端点反算为工程坐标并计算工程距离；测线标签改为“工程 D”；保留场景显示距离用于对照 |
| `GeoMine3D/src/three/core/coordinateTransform.ts` | 复用既有 `worldToEngineering`（X 轴旋转 + 竖向倍率 + 原点），不新增第二套公式 |
| `GeoMine3D/src/components/three/SceneCanvas.vue` | 解析项目 / Java 版本 / 夹具原点作为测距基准；视口左上角新增 `ENGINEERING READOUT` 面板（P1/P2 的 X/Y/Z、工程距离、基准、20× 显示距离说明）；测距启用时若尚无原点，预取剖面响应补 provenance |
| `GeoMine3D/src/types/scene.ts` | `MeasurementRecord` 增加 `sceneDistance` / `startEngineering` / `endEngineering` / `engineeringDistance` / `basisSource` |
| `GeoMine3D/src/api/virtualBorehole.ts` | Java W4-03 `POST /analysis/virtual-borehole` 唯一入口；版本解析优先沿用剖面 `modelVersionId`，其次书签固定版本，最后项目当前 READY 版本；fixture 模式明确抛“无数据源” |
| `GeoMine3D/src/types/virtualBorehole.ts` | `VirtualBoreholeResult` / 邻孔 / 层段 / 来源追溯 DTO |
| `GeoMine3D/src/stores/virtualBoreholeStore.ts` | 取样点（默认剖面中点）、自动跟随剖面线、Abort 取消 + 过期丢弃、请求流水账 |
| `GeoMine3D/src/components/workspace/VirtualBoreholePanel.vue` | 底部「虚拟钻孔」页签：面板块（取样点、煤3-1 顶/底/厚、追溯字段）、8 邻孔距离列表、ECharts 层段厚度柱状图 |
| `GeoMine3D/src/components/workspace/AnalysisDock.vue` / `stores/workspaceStore.ts` | 注册 `virtual` 页签；该页签下底部面板加高到 384 px，保证 20 层段柱状图可读 |
| `GeoMine3D/src/three/core/remoteControl.ts` | 暴露 `__geomine.measure` / `__geomine.virtualBorehole` / `__geomine.projectWorld`，供 CDP 脚本断言与截图；`projectLayer` 改为页面像素坐标 |
| `tools/verify-fig5-measure-virtual.mjs` | 48 项断言：资产加载、剖面同版本、真实鼠标测距、工程坐标反算、BVH 与普通 Raycaster 复拾取零差、虚拟孔响应与 DOM/图表逐项比对、网络取证、截图 |

## 2. 图 5-5：两点测距工程坐标读数

### 2.1 读数口径（式 5-2）

Three.js 世界坐标与工程坐标的对应关系（`coordinateTransform.worldToEngineering`）：

```text
three_x = geo_x - origin.x
three_y = (geo_z - origin.z) · m      // m = 当前竖向显示倍率，12-04 包为 20
three_z = -(geo_y - origin.y)
```

反算：

```text
geo_x = three_x + origin.x
geo_y = -three_z + origin.y
geo_z = three_y / m + origin.z
D = sqrt((geo_x2-geo_x1)² + (geo_y2-geo_y1)² + (geo_z2-geo_z1)²)
```

端点来自 `MeasureTool` 的 `PickRaycaster`（BVH）命中点；`displayZScale` 只在反算时除回，**不进入距离**。无项目/版本/夹具原点时，面板明确标注“场景局部坐标”，不把 scene 距离冒充工程距离。

### 2.2 本轮实测（`fig5-browser-evidence.json`）

| 项 | 值 |
|---|---|
| 场景与版本 | `/workspace/local`，Java project 7 / version 7，8 个 GLB 已加载（692,362 三角形，8 个存活 BVH） |
| 点击屏幕坐标 | P1 (801, 239) → P2 (834, 314)（CDP 真实 mousePressed/mouseReleased） |
| P1 工程坐标 | X 37,422,090.05 / Y 4,304,909.24 / Z 1,203.95 m |
| P2 工程坐标 | X 37,428,985.95 / Y 4,300,395.08 / Z 1,219.24 m |
| 工程距离 D | **8242.05 m** |
| 场景显示距离 | 8247.70 m（与工程距离差 5.65 m，来自 20× 竖向显示） |
| 基准 | `java`（local 演示回退 Java 版本 originM：37428072.485, 4300144.085, 1149.6585） |

### 2.3 断言要点

- 端点工程坐标 = 场景坐标按 originM + 当前竖向倍率反算，逐分量差 `0.00e+0`。
- 工程距离 = 反算端点三维欧氏距离，`read=8242.049705` / `expected=8242.049705`。
- 同一屏幕点用普通 `THREE.Raycaster`（非 BVH）复拾取，与 BVH 路径命中点最大差 **0.00e+0 m**。
- 读数面板存在且显示 2 个端点、`工程距离 D`、`JAVA 版本原点`；截图见 `fig5-5-*`。

## 3. 图 5-7：虚拟钻孔面板 + 柱状图

### 3.1 数据链路

```text
sectionStore.line（B—B′ 或书签/拖动后的线）
  → 中点 (a+b)/2
  → POST /api/v1/projects/7/analysis/virtual-borehole
       { modelVersionId: "7", point: {x, y} }
  → 最近 8 邻孔 / 20 个 IDW 层段 / 逐段 sourceRef
  → VirtualBoreholePanel：关键三项 + 邻孔距离列表 + ECharts 厚度柱状图
```

- 取样点默认取当前剖面线中点；拖动剖面线后 260 ms 节流自动重取。
- 模型版本优先沿用剖面结果 `modelVersionId`，保证与图 5-4/5-5 同版本；书签恢复旧版本时跟随固定版本。
- fixture 模式没有 Java 虚拟孔数据源，面板显示说明，不伪造数据。

### 3.2 本轮实测

| 项 | 值 |
|---|---|
| 取样点 | 37428072.485 / 4300144.085（B—B′ 中点） |
| 最近 8 邻孔 | J707 186.95 / J607 937.47 / J807 1086.40 / J507 1931.46 / J907 2059.91 / J407 2849.85 / J307 3932.01 / J1107 4081.36 m |
| 煤3-1 顶深 / 底深 / 厚度 | **104.80 / 108.04 / 3.23 m**（样本 8，贡献邻孔 8，来源 8 段） |
| 算法 | `analysis_service.virtual_borehole@9bbdca6d`，IDW power=2，maxNeighbors=8 |
| 来源追溯 | `sqlite:borehole_segments/1d2efa4c-…`、`sqlite:boreholes/badf1f13-…#J301-J1309钻孔地层统计.xlsx`、`algorithm:analysis_service.virtual_borehole@9bbdca6d` |
| 柱状图 | ECharts 横向柱，20 个层段（与 Java 响应层数一致），颜色取层段 `colorHex`，煤3-1 青色描边，厚度 3.23 m |
| 浏览器请求 | `POST /java-api/v1/projects/7/analysis/virtual-borehole` → HTTP 200（Network 域捕获） |

### 3.3 断言要点

- 浏览器 DOM 的煤3-1 三项数值逐字等于 `104.80 / 108.04 / 3.23`。
- 8 行邻孔编码与距离逐项等于 Java 响应；首个 J707 186.95 m。
- 追溯字段至少包含一条 `sqlite:` 与一条 `virtual_borehole` 算法标识。
- ECharts 实例可读，`barCount=20`，分类轴含煤3-1 且值为 3.23。
- 页签加高后的 `grid-template-rows` 为 `… 384px`，面板截图完整可见。

## 4. 复跑

```bash
# 1) Java 后端（18080）
cd java-backend-integration/backend-java && java -jar target/geomine3d-backend-0.1.0-W1.jar

# 2) 前端 java 模式（5178）；.env.java.local 配置 project 7 / version 7 / admin 密码
cd GeoMine3D && npm run dev:java -- --port 5178 --strictPort

# 3) 取证（48 断言 + 4 张图 + 1 份 JSON）
node tools/verify-fig5-measure-virtual.mjs
```

回归：

```bash
# fixture 模式 5173 下复跑
node tools/verify-section-fill.mjs     # 全部通过
node tools/verify-f3-linkage-bookmark.mjs  # 全部通过
```

`npm run build`（`vue-tsc -b && vite build`）通过。

## 5. 边界与遗留

1. 图 5-5 的工程距离取决于操作者点击的两点；论文图注应写“本轮实测 8242.05 m”，不要把该值写成固定常量。
2. 虚拟孔响应没有孔口标高，图 5-7 的柱状图采用**层段厚度**而不是绝对标高；若论文需要“顶/底标高”，需另取孔口高程或让 Java 响应补充 collar 字段。
3. 虚拟孔面板只在 java 模式提供正式数据；`/workspace/local` 下依赖剖面响应的 `originRestore`（Java 版本 originM）作为原点回退，真实项目页优先使用项目 `coordinateOrigin`。
4. 页面截图为 1680 × 1050 的 Chrome headless 真实渲染；论文排版时建议用 `fig5-7-virtual-borehole-panel.png` 作为插图、整页图作为上下文补充。
