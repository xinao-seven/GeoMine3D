# 钻孔三项复查修复记录（project 7 / version 7，5185 实测）

复查日期：2026-12-14。数据基准：Java 项目 `7`、READY 版本 `7`（12-04 正式包，origin z = 1149.6585127075148，displayZScale = 20）。
页面：`http://localhost:5185/workspace/7?version=7&remote=1`；接口：`http://127.0.0.1:18080/api/v1`。

> 口径：**冻结接口默认 12 孔 / 268 段**；**工作台全量 182 孔 / 3268 段**（V9 `borehole_log_segments`，3264 条正厚）。两者分开断言，不得混用。版本 8 的 182 孔 / 765 段是建模控制输入，不是工作台展示口径。

## 结论速览

| 复查项 | 根因 | 修复 | 关键数字 |
|---|---|---|---|
| 钻孔高度与模型不匹配 | 柱体顶端按实测孔口 `collarZM` 摆位；模型顶面在各孔 XY 处另有高程，二者最多相差数十米 | 显示基准改用 `surfaceZM`（该孔 XY 的正式 GLB 顶面），孔口/层段分析值不变；两者共用同一工程原点与 20× 竖向倍率 | J707：孔口 1216.35 m、地表 1215.43 m（差 0.925 m）；显示 z=1315.336，与公式逐位一致 |
| 岩性只显示土层和砂层 | 不是配色映射漏了，而是版本 8 的 765 条建模控制层段只有 4 种层名、无 `colorHex`；版本 7 原生快照仅 12 孔 | 导入审计实测日志 3268 段/182 孔（8 个 catalog 单元 + 10 条未定岩性），颜色取 `model_assets.color_hex`；悬停/图例/属性面板显示真实层名 | 8 个 catalog 色 + 1 个中性兜底色；85 种原始岩性名；3268 段全部有色 |
| 钻孔加载卡顿 | 每孔单独走串行队列，每孔都触发全场景 `applyStyles`/拾取同步；资源树首次展开 182 行 Element Plus 按钮一次性渲染 | 整组批量队列：分帧 48 孔构建、每孔仍 1 个 InstancedMesh、末尾一次状态刷新和一次全局同步；行操作改原生按钮 | 全量 182 孔：9556 ms → **约 0.75–0.80 s（软件渲染）/ 约 0.19–0.21 s（RTX 4060）**；加载后 1920×1080 全画布 **100 FPS**（GPU）/ 7.8 FPS（SwiftShader） |

## 1. 显示变换核对

工程坐标 → Three 的链路没有分叉：`geoRoot.rotation.x = -90°`，局部 `(x, y, z) → 世界 (x, z, -y)`；分层 GLB 与钻孔都以“工程原点减原点、z 乘显示倍率”进入同一 `geoRoot`。

```
three_local_x = geo_x - origin.x
three_local_y = geo_y - origin.y
three_local_z = (display_z - origin.z) * displayZScale
分层：group.scale.z = metadata.vertical_scale = 20
钻孔：group.position.z = (surfaceZ - origin.z) * 20
      每层实例：z = -topDepth * 20，长度 = thickness * 20
geoRoot.scale.z = 当前倍率 / 基准 20（默认 1，滑块再乘一次）
```

`display_z` 取 `surfaceZM`（后端 `surface_z_m`，该孔 XY 的正式 GLB 顶面），孔口 `collarZM` 与层段深度仍是实测值；`surfaceZM` 缺失时回退 `collarZM`，旧快照/12 孔场景行为不变。后端注释与 V9 迁移列注释都写明该字段“仅用于三维显示”。

抽样对照（`docs/v2-borehole-fix/borehole-transform-evidence.json`）：

| 孔 | 孔口 `collarZM` | 模型顶面 `surfaceZM` | 孔口−地表 | 显示局部 z | 孔深 | 显示长度（×20） | 层段 |
|---|---:|---:|---:|---:|---:|---:|---:|
| J707 | 1216.35 | 1215.4253 | +0.925 m | 1315.336 | 149.80 m | 2996.0 | 13 |
| J001 | 1251.20 | 1243.5296 | +7.670 m | 1877.422 | 105.10 m | 2102.0 | 10 |
| J213 | 1249.04 | 1254.3335 | −5.294 m | 2093.499 | 213.83 m | 4276.6 | 33 |

浏览器内实测 J707 的场景对象位置为 `[-131.945, -132.445, 1315.336]`，与 `(surfaceZ-origin.z)×20` 完全一致；若仍用孔口则为 1333.830（高 18.493 个局部单位 = 0.925 m×20）。J707 前两层实例：风积砂 `z=0 / len=430.6`（21.53×20），黄土 `z=-430.6 / len=385.6`（19.28×20），与接口深度一致。

数据质量提示：J613 的实测孔口 1219.57 m 比该点 GLB 顶面 1265.92 m 低 46.35 m（L01 顶面在该点 1254.4–1265.9 m），属于原始孔口/地形模型本身不一致；显示按 P5B 约定贴合 GLB 顶面，孔口与层段分析值未被改写。

## 2. 岩性/配色

根因是数据而不是映射：

- version 7 原生快照：12 孔 / 268 段（仅展示孔）。
- 修复前 RESOURCE 挂接 version 8：182 孔 / 765 段，但只有 `风积砂`、`土层`、`煤3-1顶/底`、`煤2-2顶/底` 六种层名；非零厚度只有风积砂 179、土层 153、煤2-2 顶/底各 31，且 `colorHex` 全为空，前端按层序落到旧调色板，观感就是“只有土/砂”。
- 修复后：导入 `/E:/thesis/docs/raw_backbone_review_20261117/raw_records.csv`（SHA-256 `4429cd…f18d`，182 孔 / 3268 段）到 `borehole_log_segments`，按 `asset_code` 关联 `model_assets.color_hex`：

| 单元 | catalog 名称 | 色值 | 段数 | 原始层名种数 |
|---|---|---|---:|---:|
| L07 | 下伏岩层（理论层） | `#8492a1` | 1413 | 43 |
| U04F1 | 砂岩 | `#e5b65a` | 624 | 23 |
| U04F3 | 泥岩 | `#4a6f9c` | 341 | 11 |
| U04F2 | 粉砂岩 | `#59a8a0` | 322 | 4 |
| L01 | 风积砂层 | `#ead4aa` | 183 | 8 |
| L06 | ú3-1 | `#30343b` | 182 | 2 |
| L02 | 土层 | `#ad7954` | 162 | 7 |
| C22 | 局部煤2-2 | `#68516e` | 31 | 2 |
| OTHER | 未定岩性 | `#8d7358`（中性兜底） | 10 | 5 |

后端 `BoreholeSegmentView` 新增 `assetCode`；实测日志的 `colorHex` 不再为空。前端 `boreholeStore` 不再对 `OTHER` 轮换调色板。图例新增“钻孔岩性 · 实测 182 孔”分组，按单元列出真实层名示例；悬停标签读取 InstancedMesh 的 `instanceId` 反查层段，实测显示：
`J707 / 层 粗粒砂岩 · U04F1 · 40.81–67.44 m`（截图 `03-j707-layer-hover.png`）。属性面板同时显示孔口 Z、地表（显示）Z、13 层真实层名/单元/深度（`04-j707-property-panel.png`）。

## 3. 加载性能

现状：不是预构建钻孔模型，而是前端按接口数据建柱体；但已经按孔合并为一个 `InstancedMesh`（单位圆柱几何全局共享，逐实例矩阵 + `instanceColor`），所以 3268 段仍是每孔 1 次绘制，而不是逐段建圆柱。

真正的卡顿来自加载编排：

1. `sceneStore` 单模型串行队列：182 孔逐个 `consume`；
2. 每孔结束都跑全场景 `applyStyles()`、`refreshSelectionPickTargets()`、剖面/沉陷同步，复杂度 O(孔数×模型数)；
3. 资源树首次展开时 182 行 × 5 个 Element Plus 按钮一次性渲染（CPU profile 中 Vue `mergeProps/get/set/setFullProps` 占大头）。

修复：

- 新增 `sceneStore.requestLoadModels()` 批量队列与 `connectLoader(..., loadBatch)`；整组钻孔一次入队、由画布批量构建。
- `loadBatchByRequest()`：每帧最多 48 孔，构建后只给新对象套一次样式；全部完成才一次性写入 `loaded` 状态并执行一次全局同步（可见性、拾取白名单、剖面裁剪、沉陷绑定）。卸载仍走 `unloadModelByRequest → ResourceTracker` 引用计数释放；对象留在 `modelManager` 中即缓存。
- 资源树行操作改为原生按钮（保留 `data-load/data-reload/data-unload` 选择器），去掉 182×4 个组件实例。
- 几何/材质策略未变：每孔 1 个 InstancedMesh + 共享单位圆柱，182 孔 373 draw calls、843,306 三角形（8 地层 + 182 柱 + 182 孔口标记）。无需 Web Worker：单孔构建是 3268 次矩阵写入量级，批量分帧已低于 1 s。

实测（同一 5185 页面、1920×1080 视口）：

| 指标 | 修复前 | 修复后（SwiftShader） | 修复后（RTX 4060 / D3D11） |
|---|---:|---:|---:|
| 182 孔全量加载 | 9556 ms / 765 段 | **约 752–795 ms / 3268 段** | **约 186–213 ms / 3268 段** |
| 加载后 UI 视口 FPS | 11.81 | 11.03 | 100（headless rAF 上限） |
| 全画布 1878×984 FPS | — | 7.8（纯地层 9.2） | 100 |
| draw calls / triangles | — | 373 / 843,306 | 373 / 843,306 |

说明：SwiftShader 是软件光栅化，绝对 FPS 不代表现场工作站；同一构建在 RTX 4060 上 100 FPS（Chrome headless 的 requestAnimationFrame 上限）。修复前基线 `before.json` 为同脚本同视口的软件渲染数据。

## 4. 剖面/分析是否全量

是，且已用真实 UI store 验证（`docs/v2-borehole-fix/analysis-requests.json`）：

- 前端 `sectionBody` 与虚拟孔请求都发送 `useResourceBoreholes: true`；
- 后端缓存键把资源孔批次（`logs:<source>:<MAX(id)>`）纳入 revision，避免与 12 孔快照串缓存；
- B—B′ 走廊：`useResourceBoreholes=false` 时 12 孔，`true` 时 16 孔（版本 7 全量 182 孔中落在 ±300 m 走廊内的孔）；
- 虚拟孔精确落在 J707 坐标：`usedNeighbors=1`、`nearestDistanceM=0`、返回 13 层原始柱（不再 IDW 合并同名岩性）。

## 5. P1 / W405 回归同步（2026-12-14 复跑）

工作台改为 `useResourceBoreholes=true` 后，精确 B—B′ 走廊由冻结快照的 **12 孔 / 268 段** 变为全量实测口径的 **16 孔 / 305 段**；8 对象 / 27 环、12800 m、±300 m 不变。已同步脚本断言与验收文档：

| 回归 | 结果 | 关键数字 |
|---|---|---|
| `tools/verify-p1-section-entry.mjs` | **81/81** | 1920 与 1280 两档均为 8/27、**16/305**、12800 m/±300 m，两条 POST 字节相同、200 |
| `tools/verify-p1-hole-explanation.mjs` | **6/6** | 剖面 8/27 与 **16/305** 就绪；夹层/多段提示不变 |
| `tools/verify-w405-java-section.mjs`（`W405_BASE=http://localhost:5185`） | **38/38** | 8 对象 / 27 环、净面积与全精度顶点逐位一致；W405 不消费走廊孔数 |
| `tools/verify-v2-p5a.mjs` | **59/59** | 新增断言「P1 全量口径：走廊 16 孔 / 305 层段」通过 |

同步的断言/文档：

- `tools/verify-p1-section-entry.mjs`：`EXPECTED.holeCount=16`、`segmentCount=305`，走廊与 DOM 断言改为期望值比较；
- `tools/verify-p1-hole-explanation.mjs`：就绪条件 `corridor.holeCount === 16`；
- `tools/verify-v2-p5a.mjs`：P1 走廊断言改为 16/305；
- `docs/p1-section-entry/README.md`：走廊 16/305（注明版本原生快照仍为 12/268）；
- `docs/java-backend/W4-ACCEPTANCE.md`、`W4-05_BROWSER_EVIDENCE.md`、`BREAKDOWN_PHASE2.md`：保留冻结 `SNAPSHOT` 的 12/268 Golden，并注明 P5B 工作台全量口径为 16/305。

口径边界：Java 分析接口不传 `useResourceBoreholes` 时仍默认 `SNAPSHOT`（12 孔/268 段），`AnalysisGoldenApiIT` 等冻结契约断言不变；只有工作台 UI 显式传 `true` 时走 182 孔全量。回归日志见 `p1-section-entry.log`、`p1-hole-lens.log`、`w405.log`、`p5a.log`，断言产物为 `docs/p1-section-entry/assertions.json`、`docs/p1-hole-lens/assertions.json`、`docs/java-backend/captures/w405-browser-evidence.json`。

## 6. 关闭勘探线后的剖面残留修复（2026-12-14）

### 根因

右侧属性面板的「三维显示」开关原来是 `<el-switch v-model="sectionStore.enabled">`，直接改写 store 的 ref，绕过了 `sectionStore.setEnabled(false)`（后者会同时清 `lineEditing`）。而 `SceneCanvas.syncSectionLineManager()` 的启用条件只检查 `sectionLineEditing && !clipEnabled`，没有检查 `sectionEnabled`。因此：

1. `sectionStore.enabled = false` 后填充面按 watcher 被 dispose；
2. `lineEditing` 仍为 true → `__section_line_root__`（A—B 线、半透明剖面片、2 个端点手柄）继续留在 `geoRoot`；
3. 再关闭主模型（地层可见性）后，模型全部隐藏，这条线框/剖面片成为场景里唯一可见对象，看起来就是“残留的一条勘探线剖面”。

复现证据（修复前）：`__section_line_root__` 仍可见、`handleCount=2`、`planeVisible=true`、`clipMaterialCount=0`；隐藏主模型后 8 个 stratum 均不可见，线框仍在。

### 修复

- `SceneCanvas.disableSectionFill()`：在释放填充面的同时调用 `sectionLineManager.deactivate()`，统一恢复模型材质的保留侧裁剪，并清掉剖面填充对象的选中/描边。
- `SceneCanvas` 的 `sectionEnabled` watcher：关闭时先把 `lineEditing` 收敛为 false，再释放填充面；无论开关由左侧工具总开关、右侧 el-switch 还是轴切互斥触发，都走同一不变量。
- `syncSectionLineManager()`：启用条件改为 `sectionEnabled && sectionLineEditing && !clipEnabled`，即使外部仍有 `lineEditing=true` 也不会重建线框。
- `InspectorPanel.vue`：「三维显示」开关/「拖拽端点」复选框改走 `sectionStore.setEnabled()` / `setLineEditing()`，不再直接 v-model 写 ref。
- `disableSectionFill()` 仍保留 2D 剖面图（P5-1 约定：右侧开关只隐藏 3D 填充，底部环图继续可用）；左侧工具总开关 `sectionStore.close()` 会清空环数据并移除 2D 图。

### 断言与数字（`tools/verify-section-residual.mjs`，16/16 通过）

| 断言 | 路径 A：右侧「3D 填充开关」关闭 | 路径 B：左侧工具总开关关闭 |
|---|---|---|
| 场景剖面对象数 | **0**（填充根/线根/`section_fill_*`/手柄） | **0** |
| 线管理器 | active=false、handleCount=0、planeVisible=false | 同左 |
| 模型材质裁剪平面 | clipMaterialCount=0，maxModelClipPlanes=0 | 同左 |
| 2D 剖面图 | 保留（P5-1 约定） | **移除**（`.section-profile`=0，环数据 objectCount=0） |
| 关闭主模型后与基线逐像素对比 | **diffPixels=0 / 830,128，maxDelta=0** | **diffPixels=0 / 830,128，maxDelta=0** |
| GPU 几何/纹理 | 12/5 → 12/5（回到基线） | 12/5 → 12/5 |

截图与原始状态：`docs/v2-borehole-fix/section-residual/00-baseline-model-hidden.png`、`01-fill-switch-off.png`、`02-fill-switch-off-model-hidden.png`、`03-tool-off-model-hidden.png`、`RESULT.json`。

### 回归复跑（本次修复后）

| 回归 | 结果 | 备注 |
|---|---|---|
| `verify-p1-section-entry.mjs` | **81/81** | 1920/1280，8/27、16/305 |
| `verify-p1-hole-explanation.mjs` | **6/6** | 16/305 就绪 |
| `verify-v2-workbench.mjs`（P2） | **35/35** | 工作台主线 |
| `verify-v2-clip.mjs`（P2） | **23/23** | 轴切与封口 |
| `verify-v2-measure-virtual.mjs`（P2） | **34/34** | 虚拟孔期望值同步全量 182 孔：煤3-1 104.83/108.08/3.24、来源 `excel:` |
| `verify-settlement-formal.mjs`（P4） | **40/40** | 切版本沉陷属性/纹理不残留 |
| `verify-v2-p5a.mjs`（P5A） | **59/59** | 含 P1 16/305 |
| `verify-p5b-logs.mjs`（P5B） | 通过 | 182 孔 / 3268 段，loadMs=753，allFPS=11.03（SwiftShader） |
| `verify-w405-java-section.mjs` | **38/38** | 8/27、全精度顶点 |
| `verify-section-fill.mjs`（F1） | 全部通过 | 5186 fixture |
| `verify-f3-linkage-bookmark.mjs`（F3） | 全部通过 | 5186 fixture |
| `verify-section-residual.mjs`（新增） | **16/16** | 两种关闭路径 + 隐藏主模型逐像素 0 差异 |

回归日志：`docs/v2-borehole-fix/regression/`（p1-section、p1-hole、p2-workbench、p2-clip、p2-measure-virtual、p4-settlement、p5a、p5b、w405、f1、f3）与 `docs/v2-borehole-fix/section-residual.log`。

## 证据文件

- `before.json`：修复前基线（9556 ms / 765 段 / 11.81 FPS）。
- `browser-evidence.json`：182 孔加载、FPS、J707 场景位置与实例矩阵、悬停文本、图例文本、renderStats。
- `fps-software.json` / `fps-gpu.json`：两种渲染后端、全画布 FPS、373 draw calls / 843,306 triangles。
- `borehole-transform-evidence.json`：J707/J001/J213/J1004/J1309/J613 的孔口、地表、显示 z、层段实例的数值对照。
- `lithology-evidence.json`：8 单元 + OTHER 的段数/颜色/层名种数。
- `analysis-requests.json`：UI store 实际发出的三个 POST 体与返回摘要。
- `unload-evidence.json`：182 孔加载→整组卸载→重载，模型数与 renderer geometries 均回到加载前（14→12→14），证明卸载释放、加载后缓存可重复使用。
- 截图（1920×1080）：`01-182-holes-1920.png`、`02-182-holes-catalog-colors.png`、`03-j707-layer-hover.png`、`04-j707-property-panel.png`、`05-legend-lithology.png`、`06-fullcanvas-1920.png`。

## 复现与验证

```bash
# 后端（V9 + 实测日志导入）
cd backend-java
mvn -q -DskipTests package
java -jar target/geomine3d-backend-0.1.0-W1.jar --server.port=18080 --logging.file.name=target/p5b-live.log
python scripts/prepare-p5b-logs.py /E:/thesis/docs/raw_backbone_review_20261117/raw_records.csv \
  /E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid out.sql
# out.sql 前加 SET @project_id=7; SET @target_id=7; SET @source_id=8; 后执行

# 前端
cd GeoMine3D && npm run build
# 浏览器回归（加载耗时 + 加载后 FPS + 八地层自动加载）
P5B_OUT_DIR="$PWD/docs/v2-borehole-fix" node tools/verify-p5b-logs.mjs
```

本次补充取证（截图、J707 实例矩阵、悬停文本、GPU/软件双后端 FPS、分析请求体、卸载重载）由临时 CDP 脚本完成，脚本未入库；所有原始数字与截图已保存在 `docs/v2-borehole-fix/`。
