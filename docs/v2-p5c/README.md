# P5-3a · 标量着色、色带图例、透明度映射与悬停信息

实施日期：2026-12-14
工作区：`gemine3d-phase2-delivery`（分支 `xinao-seven/gemine3d-phase2-delivery`）
基线：P5-2 `9612f5b`、勘探线残留修复 `89b1f00`。本任务只做 A 档可视化前四项；视图/正交/比例尺、阶段动画、扫掠动画留 P5-3b。

## 1. 交付内容

### 1.1 统一标量着色

- 地层类别默认 + 对象覆盖，键与 `representation` 一致：`stratum:L01`、`stratum:@combined`。
- 属性：`elevation`（高程 Z）、`thickness`（层厚）、`settlementDz`（沉陷 |dz|）、`burialDepth`（埋深）；`off` 表示纯色。
- 色带：turbo / viridis / plasma / 灰度。turbo 用公开多项式近似，viridis/plasma 用 matplotlib 关键点插值，不引入新依赖。
- 范围自动（按当前已加载几何实时求）或锁定；`bins=0` 连续，`2..16` 离散分级；单位随属性写入并显示。
- 顶点色只写一次几何 `color` 属性，渲染循环不重算；`Surface / Surface With Edges / Wireframe` 使用逐顶点 RGB；`Points / Feature Edges / Outline` 使用对象代表色，行为在代码中明确。
- 沉陷对比开启时 `ScalarColoringManager` 清空顶点色，由 P4 GPU 着色接管；退出后按原规则恢复。
- |dz| 可按需从 Java 读取沉陷场（只读 manifest + float32，不启用 P4 位移），图例按当前阶段逐对象最大 |dz|，12 月正式包为 **3.905972 m**。

### 1.2 色带图例

- `ScalarLegend.vue`：SVG 渐变条 + 最小/中间/最大刻度 + 单位 + 属性名 + 范围模式 + 连续/分级。
- 默认右下角，另可选左下/右上；设置里可开关，`decimals` 控制刻度小数位。
- 图例是纯 SVG，`defineExpose({ toSvg })` 给 P6 白底出图复用；本轮不导出 PNG。
- 沉陷对比开启时隐藏标量图例，显示既有 P4 沉陷图例，避免两套色带冲突。

### 1.3 透明度映射

- 一维传递函数：属性、区间、低值/高值透明度、方向（低值透明 / 高值透明）。
- 写入 RGBA 顶点 `color` 的 alpha 通道（three `USE_COLOR_ALPHA`）；材质 `opacity` 仍是类别 × 对象不透明度，最终 alpha 为两者乘积。
- 半透明材质 `depthWrite=false`；相机移动时节流按包围盒中心距离重写 `renderOrder`，远的先画，修正层序错乱。
- P4 沉陷开启时透明度映射暂停，退出后恢复。

### 1.4 悬停信息卡 + 三维标签

- 悬停卡改为 Element Plus `el-card`，字段：对象/层名、对象类型、工程坐标 X/Y/Z、层顶、层底、厚度；沉陷开启时追加当前阶段带符号 `dz` 与 `|dz|` 读数。
- 卡片 `pointer-events:none`，按容器边界翻转到鼠标另一侧，避免遮挡光标。
- 三维标签：地层名 / 钻孔名，`el-tag` 渲染；按距离裁剪（`distanceM`）→ 距离升序 → 最多 `maxCount` 个；约 7 Hz 更新，不逐帧。
- 标签开关、地层/钻孔显示、数量与距离均在设置模态框「三维标签」组。

### 1.5 设置与持久化

- 设置模态框新增四组：**标量着色 / 透明度映射 / 色带图例 / 三维标签**，均支持分组重置；修改即时预览，保存仍走统一「保存」按钮。
- Java `visual-preferences/me` 扩展 `labels`、`scalarLegend` 两个预留分组；`scalarColoring/opacityMapping` 按新结构校验。revision/ETag 语义不变。
- Flyway **V10** 只把 `format_version` 默认值推进到 3，JSON 文档继续承载新分组；旧记录（1/2）仍可读。
- 对象覆盖键必须是当前版本真实存在的 `stratum:<code>`（8 对象时允许 `stratum:@combined`）；非法属性/色带/范围/分级/透明度/标签数量在写入前 400。

## 2. 代码落点

| 文件 | 作用 |
|---|---|
| `GeoMine3D/src/api/visualPreferences.ts` | 新分组类型、默认值、归一化、类别+对象解析 |
| `GeoMine3D/src/three/colorRamps.ts` | turbo/viridis/plasma/grayscale 取色与 SVG/CSS 色标 |
| `GeoMine3D/src/three/managers/ScalarColoringManager.ts` | 顶点色/alpha、自动范围、|dz|、透明排序、图例信息 |
| `GeoMine3D/src/three/managers/SceneLabelManager.ts` | 标签锚点、距离裁剪、数量限制、屏幕投影 |
| `GeoMine3D/src/components/workspace/ScalarLegend.vue` | SVG 标量条与 `toSvg()` |
| `GeoMine3D/src/three/managers/RepresentationManager.ts` | 消费 ScalarAppearance；半透明 depthWrite 与辅助图元代表色 |
| `GeoMine3D/src/components/three/SceneCanvas.vue` | 接入管理器、悬停卡、标签、P4 接管/恢复 |
| `GeoMine3D/src/components/workspace/WorkspaceSettingsDialog.vue` | 四组设置 UI 与重置 |
| `backend-java/.../ScalarPreferenceValidator.java` | 新分组字段与对象键校验 |
| `backend-java/.../V10__visual_preferences_p53.sql` | 个人配置格式版本 3 |

## 3. 验收与回归

本轮浏览器验收脚本：[`tools/verify-v2-p5c.mjs`](../../tools/verify-v2-p5c.mjs)，证据 [p5c-evidence.json](p5c-evidence.json)。

| 检查 | 结果 | 日志 |
|---|---:|---|
| P5-3a 浏览器 | 46/46 | [p5c-evidence.json](p5c-evidence.json) |
| Java | 253 项 / 250 通过 / 0 失败 / 3 跳过（+4 相对 P5-2 基线） | [java-tests.log](java-tests.log) |
| 前端构建 | 通过（保留 Vite 大包提示） | [build.log](build.log) |
| P1 | 81/81 | [regress-p1.log](regress-p1.log) |
| P2 | 35/35、23/23、34/34 | [工作台](regress-p2-workbench.log) · [轴切](regress-p2-clip.log) · [测距/虚拟孔](regress-p2-measure.log) |
| P4 | 40/40 | [regress-p4-settlement.log](regress-p4-settlement.log) |
| P5A | 59/59 | [regress-p5a.log](regress-p5a.log) |
| W405 | 38/38 | [regress-w405.log](regress-w405.log) |
| F1 / F3 | 33/33、53/53 | [regress-f1.log](regress-f1.log) · [regress-f3.log](regress-f3.log) |
| P5B | 118/123（5 项既有数据口径差异） | [regress-p5b.log](regress-p5b.log) |

> P5B 的 5 项失败全部来自当前库 `borehole_log_segments` 的 3268 段与脚本仍断言的 765 段不一致（`verify-v2-resources.mjs` 的 765/394 常量），对应检查为“展示数据逐字段一致、展示来源和 765 层段、目录顺序、孔口坐标、全部 182 孔 765 段”。本任务没有改动钻孔、资源目录或 V9 日志逻辑；失败在改动前的同一库上即可复现。P5C 的钻孔悬停、标签与资源键均使用当前 Java 目录并通过。另用 `9612f5b` 的 113 项旧版脚本复跑得到 108/113（旧脚本仍断言 12 孔），见 [regress-p5b-legacy-113.log](regress-p5b-legacy-113.log)，说明该基线数字本身对应更早的 12 孔口径。

P5A 脚本只更新了两处 UI 断言：设置分组由 6 组“预留”改为 8 组（新增标量着色、透明度映射、色带图例、三维标签），其余 57 项未改。

汇总 JSON：[regression-summary.json](regression-summary.json)。

截图：

- [默认纯色 1920](01-default-1920.png)
- [高程标量着色](02-scalar-elevation-1920.png)
- [锁定范围 + 5 级](03-scalar-locked-bins-1920.png)
- [透明度映射](04-opacity-mapping-1920.png)
- [|dz| 标量](05-scalar-dz-1920.png)
- [沉陷接管与悬停 |dz|](06-settlement-takeover-1920.png)
- [悬停信息卡](07-hover-card-1920.png)
- [三维标签](08-labels-1920.png)
- [刷新恢复 1920](09-restored-1920.png)
- [刷新恢复 1280](10-restored-1280.png)
- [设置：三维标签](11-settings-labels-1920.png) · [设置：透明度映射](12-settings-opacity-1920.png)

## 4. 复现

```powershell
# Java 18080（重打包后启动，Flyway 会应用 V10）与交付前端 5185 运行中
node tools/verify-v2-p5c.mjs

# 既有回归
node tools/verify-p1-section-entry.mjs
node tools/verify-v2-workbench.mjs
node tools/verify-v2-clip.mjs
node tools/verify-v2-measure-virtual.mjs
node tools/verify-settlement-formal.mjs
node tools/verify-v2-p5a.mjs
node tools/verify-java-assets.mjs
$env:W405_BASE='http://localhost:5185'
node tools/verify-w405-java-section.mjs
```

P5C 与 P5A/P5B 都会写个人配置，必须串行运行；P5C 结束会恢复默认配置。
