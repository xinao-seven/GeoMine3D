# P7 缺陷修复 · 表达方式「全局/全部」操作覆盖单层覆盖

实施日期：2026-12-16
工作区：`gemine3d-phase2-delivery`（分支 `xinao-seven/gemine3d-phase2-delivery`，基线 `5494a3e`）
服务：Java `18080`（守护托管）、交付前端 `5185`（`vite --mode java`）
范围：仅前端个人视觉参数草稿逻辑与验收脚本；未改 Java 业务后端与数据库结构。

## 1. 业主报告与根因

> 在展示/模型页面，单独改了某一个地层的「表达方式」（`representation`）后，再切换
> 「整体/全部」的表达方式，该地层之前单独改的值不会跟着变化。

**根因字段与逻辑**：`GeoMine3D/src/stores/visualPreferencesStore.ts` 的 `changeStyle()`。

- 数据结构采用「类别默认 + 对象覆盖」：
  `preferences.representation = { categories: { [kind]: Partial<VisualStyle> }, objects: { [key]: Partial<VisualStyle> } }`。
- 生效值由 `api/visualPreferences.ts` 的 `resolveStyle()` 计算：
  `{ ...defaultStyle, ...categories[kind], ...objects[key] }`，其中 `opacity` 为类别 × 对象乘积，
  `visible` 为类别与对象开关的逻辑与。界面（`StyleEditor.vue` / `WorkspaceSettingsDialog.vue`）、
  3D 渲染（`SceneCanvas.styleModel()` → `RepresentationManager`）与持久化都读取这同一份解析结果。
- **缺陷**：类别作用域调用（界面目标选「地层 · 类别默认」、资源树组标题眼睛等，`key` 为
  `undefined`）时，`changeStyle()` 只把补丁合并进 `categories[kind]`，**从未清理
  `representation.objects` 中该类别对象的同名字段**。因此单层之前写入的
  `mode / wireframe / edges / color / opacity / visible / clip / pointSize / featureAngle /
  lineWidth / edgeColor` 覆盖继续残留，`resolveStyle()` 的 `...own` 始终优先于新的类别默认值；
  `opacity` 甚至变成新全局值 × 旧单层系数，`visible` 仍被旧的 `visible:false` 压制。
- **同类问题**：
  - 重置类别（`changeStyle(kind, undefined)` 无补丁）只删 `categories[kind]`，单层覆盖仍残留；
  - 标量着色 / 透明度映射的「地层 · 类别默认」目标只改 `scalarColoring.category` /
    `opacityMapping.category`；对象覆盖在 `normalizeVisualPreferences()` 中被补全为完整规则，
    因而会整条压住类别默认，全局修改同样不跟随。

## 2. 修复方式（统一语义）

**选定策略**：全局/类别操作清除单层 object override 的对应字段（而非回写所有对象覆盖），
保证「界面显示 = 3D 渲染 = 持久化」三处读取同一份 `resolveStyle()` 结果；之后单层单项操作
仍可继续写回该对象自己的差异字段。

### 2.1 `GeoMine3D/src/stores/visualPreferencesStore.ts`

| 操作 | 新语义 |
|---|---|
| `changeStyle(kind, undefined, patch)`（类别默认 / 针对全部） | 合并补丁到 `categories[kind]`；对该类别下所有对象键（`<kind>:` 前缀，含 `stratum:@combined`、`borehole:*`、`roadway:roadways`、`workingFace:working_faces`）删除 `patch` 中出现的同名字段；对象覆盖删空后移除该对象条目；不触碰其他类别的对象覆盖。 |
| `changeStyle(kind, undefined)`（重置类别） | 删除 `categories[kind]`，并删除该类别全部对象覆盖，使所有层回到默认值。 |
| `changeStyle(kind, key, patch)`（单层对象） | 保持不变：仅合并到该对象覆盖；值为 `undefined` 的字段清理；空覆盖删除条目。 |
| `updateScalarRule(null, patch)` / `resetScalarRule(null)` | 改/重置类别默认时清空全部 `stratum:*` 对象覆盖（`withoutKind(..., 'stratum')`），所有地层采用新规则；`target` 非空仍只改该对象。 |
| `updateOpacityRule(null, patch)` / `resetOpacityRule(null)` | 同上，类别默认操作清空 `stratum:*` 对象覆盖；对象目标仍独立。 |
| `setRepresentation` / `save` / `loadForContext` | 未改；清空后的 `representation` 随草稿 PUT 到 `visual-preferences/me`，按「账号 + 模型版本」持久化与隔离。 |

### 2.2 受影响的「全部 / 类别默认 / 批量」入口

1. **检查器 `StyleEditor.vue`（`InspectorPanel.vue`，模型页面右栏）**
   - 目标下拉选「地层 · 类别默认」「钻孔 · 类别默认」「巷道 · 类别默认」「工作面 · 类别默认」
     后的全部字段：表示方式 `mode`（含连带的 `wireframe` / `edges`）、表面颜色 `color`、
     不透明度 `opacity`、边缘颜色 `edgeColor`、显示 `visible`、参与剖切 `clip`、三角线框
     `wireframe`、边缘 `edges`、边线宽度 `lineWidth`、点大小 `pointSize`、特征角 `featureAngle`；
   - 同组件底部「重置类别」按钮一并清除该类别的对象覆盖。
2. **`WorkspaceSettingsDialog.vue` →「显示 / 表示方式」**
   - 复用同一 `StyleEditor`（`dialog` 属性），类别默认目标与重置按钮走同一 `changeStyle()`；
     模态框取消仍按原逻辑回滚本次未保存预览。
3. **`ResourceExplorer.vue` 组标题显隐**
   - 组标题眼睛调用 `visibility(kind)` → `store.changeStyle(kind, undefined, { visible })`；
     全局隐藏/显示会清除对象 `visible` 覆盖，所有对象一致生效；之后单行眼睛仍可单项覆盖。
4. **`WorkspaceSettingsDialog.vue` →「标量着色」「透明度映射」**
   - 作用目标选「地层 · 类别默认」（`coloringTarget === ''`）时经
     `updateScalarRule(null, ...)` / `resetScalarRule(null)` / `updateOpacityRule(null, ...)` /
     `resetOpacityRule(null)`，清空 `stratum:*` 对象覆盖。
5. **「重置全部显示及组合」**：`setRepresentation({})` 原本即清空全部分类/对象/组合，行为不变。
6. **合并地层 `stratum:@combined`**：属于 `stratum:` 前缀，随地层类别全局操作同步清除覆盖。

### 2.3 既有回归脚本断言同步

`tools/verify-v2-resources.mjs` 中原有「组显保留单项隐藏」断言表达的是旧语义（类别显示后仍保留
对象隐藏覆盖）。按业主新契约更新为「组显覆盖单项隐藏」，并在全局显隐后追加
「全局后单项隐藏仅目标」断言，继续验证单层覆盖能力未被削弱。其余脚本未改业务断言。

## 3. 验收证据

### 3.1 新增浏览器验收脚本

脚本：`tools/verify-representation-override.mjs`（真实 Chrome CDP 驱动 5185 + Java 18080，
项目 7 / 版本 7；界面操作走真实 `StyleEditor` 下拉/按钮与资源树眼睛，同步断言草稿、
`resolveStyle()`、3D 材质/辅助几何、界面显示控件与 Java REST 持久化）。
运行：`node tools/verify-representation-override.mjs`
结果：**52/52 通过**，日志 `verify-representation-override.log`，结构化证据
`representation-override-evidence.json`。

覆盖要点：

- 单层 A（`stratum:L01`）设 Wireframe → 仅 A 变（对象覆盖仅
  `{mode,wireframe,edges}`）→ 「地层 · 类别默认」设 Surface With Edges → 8 层解析值、
  3D 材质（`wireframe=false`、8 层均有特征边辅助几何、无 Points/Outline）、界面选中 A
  的表示方式下拉与草稿全部一致；对象覆盖中 `mode/wireframe/edges` 残留为 0。
- 全局后再单层 A 设 Points → 仅 A 变；再全局 Feature Edges → 8 层全部 Feature Edges，
  A 的 Points 辅助几何被移除、旧覆盖清空。
- 检查器「保存设置」→ Java `visual-preferences/me` PUT 成功；刷新页面后 8 层仍为
  Feature Edges，A 无旧覆盖，界面选中 A 显示 Feature Edges。
- 颜色：单层 `#12abef` → 全局 `#3366cc` 覆盖 8 层（A 覆盖清空且界面色块
  `rgb(51,102,204)`）→ 再单层 A `#aa3366` 仅 A 变。
- 不透明度：单层 A 0.5 → 全局 0.8 后 8 层均为 0.8（不再出现 `0.8×0.5=0.4`），界面实际读数
  80% 且无 40% 残留 → 再单层 A 0.5 后 A=0.4、其余 0.8。
- 显隐（资源树组标题眼睛真实点击）全局覆盖单项隐藏；剖切参与、点大小、特征角（3D 边数
  随 85°→5° 由 554 增至 1257）、边线宽度、边缘颜色均由全局覆盖常项，3D 材质/辅助几何与解析值一致。
- 「重置类别」真实按钮清除类别默认与全部 `stratum:*` 对象覆盖，8 层回默认 Surface。
- 标量着色 / 透明度映射类别默认操作清空对象覆盖，解析规则等于类别默认。
- 最终组合（类别 Feature Edges / `#3366cc` / 0.8 / `#00ff88` / 2 / 6 / 5° + A 的
  Points / `#aa3366` / 0.5）：保存、刷新后界面/解析/3D 与 Java 持久化完全一致（仅 A 保留
  `color/opacity/mode/wireframe/edges` 对象覆盖）。
- 设置模态框「显示 / 表示方式」内全局 Wireframe 同样覆盖 A 的 Points 覆盖；取消后恢复
  已保存的全局 Feature Edges + A Points 组合。
- 隔离：切版本 v8 后上下文/revision/表达方式与 v7 快照一致（不继承 v7 全局值与单层覆盖）；
  `editor-e2e` 读取同版本个人配置不含 admin 的覆盖（账号隔离）。验收结束已把 admin
  v7 配置恢复为默认值。
- 两尺寸：1920×1080 全流程，1280×800 检查无横向溢出且界面/3D 显示一致。

### 3.2 截图（`docs/v2-p7/representation-override/`）

- `01-initial-1920.png` — 初始 8 层统一 Surface
- `02-single-wireframe-1920.png` — 单层 A Wireframe 仅 A 变
- `03-global-surface-edges-1920.png` — 全局 Surface With Edges 覆盖 A；A 选中界面显示 Surface With Edges
- `04-single-points-1920.png` — 全局后单层 A Points 仅 A 变
- `05-global-feature-edges-1920.png` — 全局 Feature Edges 覆盖 A Points
- `06-saved-feature-edges-1920.png` / `07-reloaded-feature-edges-1920.png` — 保存与刷新恢复
- `08-global-color-1920.png` / `09-global-opacity-1920.png` — 全局颜色 / 透明度覆盖
- `10-other-fields-global-1920.png` — 显隐/剖切/点大小/特征角/边线宽/边缘色全局覆盖后
- `11-final-draft-1920.png` / `12-final-saved-1920.png` — 全局值 + A 后续单项覆盖组合
- `13-dialog-global-wireframe-1920.png` — 设置模态框内全局 Wireframe 覆盖 A Points
- `14-after-dialog-cancel-1920.png` — 模态框取消恢复已保存组合
- `15-final-1280.png` — 1280×800 最终状态与无横向溢出

### 3.3 构建、回归与 Java 基线

| 检查 | 结果 | 证据 |
|---|---|---|
| 新增 `verify-representation-override.mjs` | **52/52** 通过 | `verify-representation-override.log` · `representation-override-evidence.json` |
| 前端构建 `npm run build` | 通过（`vue-tsc -b` + vite；仅既有 >500 kB 提示） | `build.log` |
| 全量回归 `tools/run-p7-regression.ps1` | **21/21 脚本通过**（exit 0，fail=0） | `run-p7-regression.log` · `regress/` |
| P7 dev `verify-p7-delivery.mjs --mode=dev` | **50/50** 通过 | `verify-p7-dev.log` · `p7-network-audit.json` |
| P7 static `verify-p7-delivery.mjs --mode=static`（5190） | **51/51** 通过（运行期凭据经测试进程 `P7_RUNTIME_CONFIG` 注入，未写入 dist） | `verify-p7-static.log` · `p7-static-audit.json` |
| Java `mvn test`（Docker Testcontainers） | **258 项 / 255 通过 / 0 失败 / 3 跳过**（基线不降） | `java-tests.log` |

全量回归 21 个脚本明细（`run-p7-regression.log`，均 exit=0、fail=0）：

| 脚本 | 结果 | 脚本 | 结果 |
|---|---|---|---|
| P1 勘探线 | 81/81 | P2 工作台 | 76/76 |
| P2 轴切 | 23/23 | P2 测距/虚拟孔 | 34/34 |
| P4 沉陷正式场 | 40/40 | P5A 统一设置/工具开关 | 59/59 |
| P5B 资源/钻孔口径（含本次 4 条新语义断言） | 127/127 | P5C 标量着色/标签 | 46/46 |
| P5D 视图/投影/动画 | 62/62 | P6 统计/白底 | 62/62 |
| P6a 数据与基准 | 43/43 | P6 flow 连续操作 | 24/24 |
| P6 linkage 同屏联动 | 82/82 | P6 tools 工具同屏反馈 | 102/102 |
| U02 上下文 | 通过（25 项） | U03 总览/白底冒烟 | 14/14 |
| U03 真实证据/导出 | 15/15 | UI5 截图 capture | 退出 0 |
| W405 Java 剖面 | 38/38 | F1 剖面填充 | 33/33 |
| F3 3D/2D 联动+书签 | 53/53 | | |

## 4. 复现

```powershell
# 前置：Java 18080 + 交付前端 5185（--mode java）运行中，项目 7 / v7 可用
node tools/verify-representation-override.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File tools/run-p7-regression.ps1

# 前端构建
npm --prefix GeoMine3D run build
# P7 dev / static
node tools/verify-p7-delivery.mjs --mode=dev --base=http://localhost:5185 --out=docs/v2-p7/network-audit.json
# static：先 npm --prefix GeoMine3D run preview -- --host 127.0.0.1 --port 5190 --strictPort
node tools/verify-p7-delivery.mjs --mode=static --base=http://localhost:5190 --out=docs/v2-p7/static-audit.json
# Java 基线
cd backend-java; $env:DOCKER_HOST='npipe:////./pipe/dockerDesktopLinuxEngine'; mvn test
```

> 验收脚本会读写 admin 在 project 7 / version 7 的 `visual-preferences/me`，结束时会恢复默认配置；
> 请串行运行浏览器脚本。
