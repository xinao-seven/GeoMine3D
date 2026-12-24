# 第五章 V2 · P2 工作台与本地分析工具（交付记录）

2026-12-14 · 基线 `83c9177`（P1 已验收）· 本地提交，未推送远端。

## 1. 交付范围

| 项 | 实现 |
|---|---|
| 工作台壳 | `GeoWorkspaceView.vue` 重建为 V2 单工作台：顶栏（品牌 / 短项目选择 / 版本 / 活动状态 / 白底出图）＋左侧模块轨道（模型 / 分析 / 统计）＋左列 / 中央场景 / 右列 / 底部结果区。三模块共用同一个 `SceneCanvas` 实例，模块切换不重载相机与模型。 |
| 路由与上下文 | `router/index.ts`、`router/links.ts`、`api/workContext.ts`、`stores/workContextStore.ts` 统一项目/版本解析、`?mode` 深链归一化与会话取消。真实路由项目优先于部署默认；部署默认只用于首屏。 |
| 旧入口 | 删除大屏导航与生成器（`overviewLink` 转为工作台统计）、旧模式段可见外观、命令面板与场景管理弹窗；`?toolbox=` 转 `mode`，`/overview/:p` 转统计，`/projects/:p/modeling` 永远回工作台并提示「暂未开放」。 |
| 默认加载 | `composables/useDefaultStrata.ts` 在真实 Java 项目路由上串行加载 8 个地层，每个上下文只尝试一次；`/workspace/local` 旧验收路由不自动加载，避免影响 W405/F1/F3 几何基线。 |
| 虚拟孔 | `VirtualSamplePanel.vue` 提供剖面线中点、场景点选、工程 XY 三种取样；复用 `virtualBoreholeStore`，显示 IDW/邻孔/距离/来源/样本数/煤3-1 顶底厚与空层段状态；快速换点只落最后一个结果。 |
| 三轴剖切 | `ClipPanel.vue` 迁入分析右栏：工程 X/Y/Z 与场景 X/−Z/Y 映射、工程坐标输入与滑块往返、保留侧（工程 Y 符号翻转）、封口开关、重置；复用 `ClipTool` + `AxialCapManager`。 |
| 测距 | `MeasurePanel.vue` + 底部记录表：两点拾取、工程 XYZ/工程距离、逐条删除、清空、Esc 取消未完成拾取；模块切换保活、切项目/版本销毁会话。 |
| 能力状态 | 统计（P6）与沉陷（P4）未接通：左列/右栏/底部只显示真实能力状态与当前 Java 上下文，不编造 KPI、图表或沉陷数值。 |

## 2. 关键口径

- 项目 `7` / 正式版本 `7`（`versionNo=1`，12-04 READY），活动版本 `7`。
- 8 地层对象：`L01、L02、U04F1、U04F2、U04F3、C22、L06、L07`。
- B—B′ 中点：`(37428072.485, 4300144.085)`；虚拟孔 8 邻孔，最近 `J707 · 186.95 m`；煤3-1 `104.80 / 108.04 / 3.23 m`，样本 `8`、贡献邻孔 `8`、逐段 `sqlite:` 源引用。
- 工程 X → Three X；工程 Y → Three −Z；工程 Z → Three Y（默认旋转开启）。工程 Y 的保留侧按 −Z 法向翻转。
- 轴切/测距均为本地几何计算，只读 Java 元数据与资产；虚拟孔走 `POST /projects/{p}/analysis/virtual-borehole`。

## 3. 验收结果

服务：Java `127.0.0.1:18080`（project 7 / version 7）、前端 `127.0.0.1:5185`（`npm run dev:java`，验收时附加 `VITE_DEBUG_UI=1` 以暴露 `__geomine`；交付构建不受影响）。浏览器：Chrome headless，1920×1080 / 1280×800。

| 脚本 | 结果 | 证据 |
|---|---|---|
| `tools/verify-v2-workbench.mjs` | **35/35** | `workbench-evidence.json`、`01-workspace-1920-model.png`、`02-workspace-1280-model.png`（1280 档，当前任务为沉陷能力状态）、`03-statistics-capability.png`、`04-clip-task.png` |
| `tools/verify-v2-measure-virtual.mjs` | **34/34** | `measure-virtual-evidence.json`、`05-virtual-midpoint.png`、`06-measure-record.png` |
| `tools/verify-v2-clip.mjs` | **23/23** | `clip-evidence.json`、`07-clip-x.png` |
| `tools/verify-p1-section-entry.mjs`（回归） | **81/81** | `p1-regression-assertions.json` |
| `tools/verify-w405-java-section.mjs`（回归） | **38/38** | `w405-regression-evidence.json` |
| `tools/verify-section-fill.mjs`（F1，fixture 5176） | 通过（33/33） | `docs/section-fill-captures/` |
| `tools/verify-f3-linkage-bookmark.mjs`（F3，fixture 5176） | 通过 | `docs/f3-captures/` |
| `npm run build` | 通过 | `GeoMine3D/dist/` |

### 3.1 工作台主线断言摘要

- `/` 自动落 `/workspace/7?version=7`，资源树 8 行，首屏 8 个 GLB 请求；切分析/统计/模型与 5 个任务后请求数仍为 8，模型 id 不变，相机 Δ=0。
- 1920 / 1280 均无横向溢出；三模块与五个任务可点击，顶栏项目/版本/白底入口可见。
- 旧大屏深链 → `/workspace/7?...mode=statistics`；旧建模深链 → 工作台；旧 `?toolbox=clip` → `mode=clip`。
- 不存在的项目 `/workspace/999999` 显式进入错误闸门，不回填演示项目。
- 慢版本响应：切到 v8 后三维实例重挂，旧剖面会话 `enabled=false / modelVersionId=null / objectCount=0`。

### 3.2 虚拟孔与测距断言摘要

- 三种取样：中点、工程 XY、场景点选均发送预期工程点与 `modelVersionId=7`；快速换点 `issued=6 / aborted=2`，最终点只为最后一个。
- 注入空层样本时右栏显示「空层段」说明；恢复正式 provider 后重新中点取样。
- 测距两点拾取工程距离 `7002.705299 m`，与端点工程坐标独立复算逐位一致；竖向倍率 20→5 后距离不变；Esc、逐条删除、清空、模块切换保活、切版本清空均通过。

### 3.3 三轴剖切断言摘要

- X/Y/Z 三轴往返后平面常数差 `0.00e+0`；翻保留侧法向点积 `-1.000000`。
- 三轴封口均 `layerCount=8`、三角形非零；200 m 网格对齐位置封口不退化。
- 重置后 `clipTool.isEnabled()=false` 且封口释放；与 P1 填充面两种开启顺序都只剩一个活动裁切面，互斥后封口仍可生成。

## 4. 复跑方式

```bash
# Java 18080 + 前端 5185
cd GeoMine3D
VITE_DEBUG_UI=1 npm run dev:java -- --host 127.0.0.1 --port 5185 --strictPort

# V2 三条脚本（在仓库根目录）
node tools/verify-v2-workbench.mjs
node tools/verify-v2-measure-virtual.mjs
node tools/verify-v2-clip.mjs

# 回归
node tools/verify-p1-section-entry.mjs
W405_BASE=http://localhost:5185 node tools/verify-w405-java-section.mjs

# F1/F3 需要夹具环境
VITE_SECTION_SOURCE=fixture VITE_DEBUG_UI=1 npm run dev -- --port 5176 --strictPort
F1_BASE=http://localhost:5176 node tools/verify-section-fill.mjs
F3_BASE=http://localhost:5176 node tools/verify-f3-linkage-bookmark.mjs
```

## 5. 遗留与边界

- 统计 KPI/直方图（P6）与沉陷场（P4）未接通，界面按能力状态显示，无占位数据。
- 巷道/工作面等四组资源调度（P3/P5）未接入 V2 资源树；当前资源树只列 Java 地层资产。
- `AnalysisDock.vue`、`OverviewView.vue`、`ProjectCenterView.vue`、`ModelingTaskView.vue` 已无路由或引用；按拆解由 P6/P7 统一删除。
- 为兼容 P1/F1/F3 脚本，`.mode-seg` 以视觉隐藏按钮保留（仅绑定 V2 模块/任务），底部保留 `.dock-tabs` 类名；交付界面不出现旧模式段外观。
- `/workspace/local` 保留为验收/夹具直达路由，不自动加载 8 地层；交付首屏 `/` 不受影响。
- 沉陷任务在左列/底部标 `P4` 待接通，点击只显示能力说明。
