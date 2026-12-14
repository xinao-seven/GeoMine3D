# P5-3b · 轴向/预设视图、正交投影、比例尺/指北针/坐标轴、阶段动画与扫掠动画

实施日期：2026-12-14
工作区：`gemine3d-phase2-delivery`（分支 `xinao-seven/gemine3d-phase2-delivery`）
基线：P5-3a `348542c`。本轮只做 A 档剩余项与设置保存自动关闭小修；未改动沉陷算法/建模/钻孔口径。

## 1. 交付内容

### 1.0 业主 P5-3a 走查小修

- 设置模态框点击「保存」成功后自动关闭；保存失败 / 409 冲突仍保持弹窗并显示 `ws-alert` 提示与「重新加载」入口，分组重置按钮保持原行为。

### 1.1 轴向/预设视图

- 新增「轴向视图」工具箱分组与远程桥 `viewport.preset(name)`：顶视 / 底视 / 前视 / 后视 / 左视 / 右视 + 适应模型（重置视角）。
- 工程轴映射：工程 X（东）→ Three X、工程 Y（北）→ Three −Z、工程 Z（高程）→ Three Y（`geoRoot.rotation.x` 开关关闭时自动改用未旋转映射）。
- 切换保留目标点与当前距离；`animation.viewTransition` 开启时使用 400ms 位置插值 + 四元数球面插值（跨越 top/bottom 的 up 翻转），关闭时瞬时到位；与既有书签/论文预设视角互不影响。

### 1.2 透视 ↔ 正交双向切换

- `CameraManager` 同时持有 `PerspectiveCamera` 与 `OrthographicCamera`，`camera` getter 返回当前生效相机；切换保持位置方向、目标点和目标平面可视范围连续：
  - 透视→正交：`orthoHalfHeight = distance * tan(fov/2) / perspective.zoom`，位置/朝向/目标不变；
  - 正交→透视：`distance = (orthoHalfHeight / ortho.zoom) / tan(fov/2)`，目标不变。
- 切换后同步 OrbitControls、SelectionManager、MeasureTool、AnnotationTool、BoundingBoxTool、StratumLodController、SectionLineManager、AxisGizmoTool；射线拾取、测距、标注、包围盒、剖面、三轴剖切、三维标签、悬停卡与沉陷着色在正交下共用同一投影相机。
- 入口：设置「视图与投影 → 投影方式」与工具箱「轴向视图 → 正交投影」开关；偏好保存在 Java `viewport.projection`。

### 1.3 比例尺 / 指北针 / 工程坐标轴刻度

- `ViewportHud.vue` 三个独立叠加层，均可在设置开关：
  - **比例尺**：取 1/2/5×10ⁿ 的工程米整数刻度；正交 `(top-bottom)/zoom/画布高` 精确换算，透视按目标平面深度 `2·d·tan(fov/2)/画布高` 换算；随相机缩放约 10Hz 实时更新；
  - **指北针**：以工程 Y（北）在屏幕上的投影角驱动，标注 `N · 工程 Y`，随相机旋转实时更新；
  - **工程坐标轴 / 刻度**：三轴屏幕方向由相机矩阵换算，标签固定 `X 东 / Y 北 / Z 高程`，显示目标点工程 X/Y/Z 读数、1000 m 网格刻度与 `工程 X → Three X · 工程 Y → Three −Z · 工程 Z → Three Y` 映射说明。
- 地面网格沿用统一设置 `grid.enabled`，在「视图与投影」组与「背景与网格」组同步开关。

### 1.4 沉陷阶段动画

- 仅在沉陷对比开启时可用：`settlementStore.playing` + `animationStore` 由 SceneCanvas 的 rAF 循环推进 `0/3/6/12` 月阶段，只改 `settlementStore.stageIndex`（P4 仅更新 GPU uniform），不重建几何、不动相机/基线网格。
- 速度读取 `animation.speed`（0.25–4×，默认 1×），面板滑块与画面图例 `暂停/播放` 按钮均可控制；画面沉陷图例实时显示当前阶段、`模拟数据 · 非实测`、播放状态与速度。
- 关闭沉陷工具 / 选场 / 切版本 / 卸载画布即置 `playing=false` 并停止 rAF 推进；图例移除。

### 1.5 剖面 / 三轴剖切扫掠动画

- 三轴剖切开启时按当前裁剪轴的范围初始化 `start/end/step/current/resetValue`；剖面工具开启时按模型包围盒在垂直剖面线法向上的投影初始化偏移范围并记录原始 A—B。
- ClipPanel / InspectorPanel 新增扫掠控件（起始/结束/步长、播放/暂停、复位、当前位置/偏移）；`animationStore` 保存会话状态，SceneCanvas 在 rAF 内节流推进（剖切基准 70ms/次、剖面向 120ms/次，并叠加 sectionStore 110ms 请求节流与封口 60ms 防抖）。
- 只平移裁剪平面常量或整条剖面线（`sceneStore.setClipHeight` / `sectionStore.updateLine`），不重建模型几何；到达终点自动暂停，复位回到原始位置/原始 A—B。
- 与勘探线剖面/三轴剖切既有互斥关系一致：轴切开启会停用剖面填充面并清理剖面扫掠；关闭工具/卸载时清空扫掠状态并恢复被扫掠改动的原始剖面线。
- 预留帧导出接口：`__geomine.animation.captureFrame()` 返回当前帧 PNG dataURL（单帧钩子）；`exportFrames()` 返回 `{supported:false, reservedFor:'P6'}`，帧序列出图留 P6。

### 1.6 持久化

- `visual-preferences` 新增分组（additive，Flyway **V11** 只推进 `format_version` 默认值到 4）：
  - `viewport`: `projection: perspective|orthographic`、`scaleBar` / `compass` / `axes` 布尔；
  - `animation`: `speed`（0.25–4）、`viewTransition` 布尔；
  - `grid.enabled` 继续沿用既有顶层字段。
- Java `ViewportPreferenceValidator` 严格校验字段与取值，未知字段/非法投影/速度越界在写入前 400；revision/ETag 乐观并发语义不变。非法请求不落库、不推进 revision。
- 前端 `visualPreferences` 归一化补齐默认值；`WorkspaceSettingsDialog` 新增「视图与投影」「动画」两组（含重置按钮、即时预览），保存/刷新/切版本按账号+版本恢复。

## 2. 代码落点

| 文件 | 作用 |
|---|---|
| `GeoMine3D/src/three/core/CameraManager.ts` | 透视/正交双相机、投影切换范围连续、预设视图过渡动画与取消 |
| `GeoMine3D/src/three/core/ControlsManager.ts` | 切换后重新绑定 OrbitControls 相机 |
| `GeoMine3D/src/three/core/remoteControl.ts` | `viewport` / `animation` / `settlement.play` 验收接口与 `captureSweepFrame` 预留 |
| `GeoMine3D/src/three/managers/SelectionManager.ts`、`tools/MeasureTool.ts`、`AnnotationTool.ts`、`BoundingBoxTool.ts`、`AxisGizmoTool.ts`、`managers/StratumLodController.ts`、`managers/SectionLineManager.ts` | `setCamera` 同步正交/透视相机 |
| `GeoMine3D/src/components/three/ViewportHud.vue` | 比例尺 / 指北针 / 工程坐标轴刻度叠加层 |
| `GeoMine3D/src/stores/animationStore.ts` | 剖面/剖切扫掠会话状态 |
| `GeoMine3D/src/stores/settlementStore.ts` | 沉陷阶段播放状态（仅 enabled 可用，关闭即停） |
| `GeoMine3D/src/stores/visualPreferencesStore.ts`、`api/visualPreferences.ts` | viewport/animation 类型、默认值、归一化与草稿更新 |
| `GeoMine3D/src/components/workspace/WorkspaceSettingsDialog.vue` | 两组新设置 UI、保存自动关闭、重置/冲突提示保持 |
| `GeoMine3D/src/components/workspace/ClipPanel.vue`、`InspectorPanel.vue`、`SettlementPanel.vue` | 扫掠与阶段播放控件 |
| `GeoMine3D/src/components/three/SceneCanvas.vue` | 投影/预设/扫掠/阶段播放 rAF、HUD 实时换算与互斥清理 |
| `GeoMine3D/src/components/three/SceneToolbox.vue` | 工具箱 action payload 支持与阶段/扫掠入口 |
| `GeoMine3D/src/components/overview/ModelStage.vue` | 论文预设相机改用 `perspective` 视角字段 |
| `backend-java/.../ViewportPreferenceValidator.java`、`VisualPreferences.java`、`VisualPreferenceService.java`、DTO | 新分组合法与往返 |
| `backend-java/src/main/resources/db/migration/V11__visual_preferences_p54.sql` | 格式版本默认值 3 → 4（additive） |
| `backend-java/.../MybatisVisualPreferenceRepository.java`、`VisualPreferenceApiTest.java`、`FlywayMigrationTest.java` | 格式版本 4、3 项新测试与迁移计数同步 |

## 3. 验收与回归

浏览器验收脚本：[`tools/verify-v2-p5d.mjs`](../../tools/verify-v2-p5d.mjs)，证据 [p5d-evidence.json](p5d-evidence.json)。

| 检查 | 结果 | 日志 |
|---|---:|---|
| P5-3b 浏览器（62 项） | **62/62** | [regress-p5d.log](regress-p5d.log) |
| Java 测试 | 256 项 / 253 通过 / 0 失败 / 3 跳过（+3 相对 P5-3a 基线） | [java-tests.log](java-tests.log) |
| 前端构建 | 通过（保留 Vite 大包提示） | [build.log](build.log) |
| P1 勘探线 | 81/81 | [regress-p1.log](regress-p1.log) |
| P2 工作台 / 轴切 / 测距虚拟孔 | 35/35、23/23、34/34 | [工作台](regress-p2-workbench.log) · [轴切](regress-p2-clip.log) · [测距](regress-p2-measure.log) |
| P4 沉陷正式场 | 40/40 | [regress-p4-settlement.log](regress-p4-settlement.log) |
| P5A 统一设置/工具开关 | 59/59（分组断言 8→10） | [regress-p5a.log](regress-p5a.log) |
| P5B 资源/钻孔口径 | 123/123 | [regress-p5b.log](regress-p5b.log) |
| P5C 标量着色/标签 | 46/46 | [regress-p5c.log](regress-p5c.log) |
| W405 Java 剖面 | 38/38 | [regress-w405.log](regress-w405.log) |
| F1 剖面填充 | 33/33 | [regress-f1.log](regress-f1.log) |
| F3 3D/2D 联动+书签 | 53/53 | [regress-f3.log](regress-f3.log) |

汇总 JSON：[regression-summary.json](regression-summary.json)。

### 关键抽验数值

- 六个预设视图：方向点积 > 0.9999、up 点积 1、目标漂移 0、距离漂移 0；重置/适应模型后包围盒 8/8 角在视口内。
- 透视→正交：位置/目标一致，目标平面 4 个抽验点投影误差 `≤ 9.7e-9 px`；正交→透视还原误差 `≤ 5.2e-13 px`。
- 悬停：同一表面点透视/正交命中世界坐标差 `0`、工程坐标差 `0`、厚度差 `0`（风积砂层 203.8836 m）。
- 测距：透视/正交同一对端点工程距离 309.939 m vs 307.704 m，差 2.235 m（受屏幕像素量化影响，约 0.3px；端点由 `projectWorld` 还原）。
- 比例尺：正交 m/px 与视锥高度/像素高相对误差 `5.9e-7`；`barPx × mpp` 误差 `0.03 px`；目标点+东向 5000 m 投影像素差 `132.03 px` vs 比例尺 `132 px`；zoom×2 后 m/px 精确减半。
- 沉陷阶段：观测阶段序列 `[0, 3, 6, 12]`；4× 时 550ms 内推进到第 2 期，0.5× 时 650ms 保持第 0 期；关闭沉陷后阶段不再推进。
- 扫掠：轴切 step=213.333 时 2 步移动 426.666；剖面 `issued` 6→7、`applied` 3，复位误差 < 1e-6；关闭工具后扫掠状态清空且剖面线还原。

截图：

- [默认透视 + 三叠加参照 1920](01-default-1920.png)
- [设置：视图与投影 1920](02-settings-viewport-1920.png)
- [正交前视 1920](03-ortho-front-1920.png)
- [沉陷阶段播放 + 比例尺/指北针/坐标轴 1920](04-settlement-play-1920.png)
- [三轴剖切扫掠 1920](05-clip-sweep-1920.png)
- [剖面扫掠 1920](06-section-sweep-1920.png)
- [设置：动画 1920](07-settings-animation-1920.png)
- [刷新恢复正交偏好 1920](08-restored-ortho-1920.png)
- [1280×800 恢复布局](09-restored-1280.png)

## 4. 复现

```powershell
# Java 18080（重打包后启动，Flyway 应用 V11）与交付前端 5185 运行中
node tools/verify-v2-p5d.mjs

# 既有回归
node tools/verify-p1-section-entry.mjs
node tools/verify-v2-workbench.mjs
node tools/verify-v2-clip.mjs
node tools/verify-v2-measure-virtual.mjs
node tools/verify-settlement-formal.mjs
node tools/verify-v2-p5a.mjs
node tools/verify-v2-p5c.mjs
node tools/verify-java-assets.mjs
$env:W405_BASE='http://localhost:5185'
node tools/verify-w405-java-section.mjs

# F1 / F3 使用 5173 夹具开发服（VITE_SECTION_SOURCE=fixture VITE_DEBUG_UI=1）
node tools/verify-section-fill.mjs
node tools/verify-f3-linkage-bookmark.mjs
```

P5A/P5B/P5C/P5D 都会写个人配置，需串行运行；P5D 结束会恢复 v7/v8 默认配置。
