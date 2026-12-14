# P6 · 工作台统计与白底出图

实施日期：2026-12-15
工作区：`gemine3d-phase2-delivery`（分支 `xinao-seven/gemine3d-phase2-delivery`）
实现提交：`58fa05f`（feat(workspace): P6 工作台统计与白底出图；证据随本目录提交）
运行服务：Java `18080`、交付前端 `5185`（验收结束保持运行）

## 1. 交付内容

### 1.1 工作台统计（原 Overview 有效场景迁入）

- 删除 `GeoMine3D/src/views/OverviewView.vue` 及发布动态/版本动态请求；统计入口为 `/workspace/{p}?version={v}&mode=statistics`（旧 `/overview/:projectId` 兼容跳转）。
- 三栏统计布局：左列统计导航（`StatisticsNav.vue`，5 项区块定位）→ 中/底 4 KPI + 2 张 ECharts 直方图（`StatisticsPanel.vue`）→ 右列 Element Plus 控制（`StatisticsControls.vue`：来源 / 单位 / 分箱 / 刷新）。
- 4 个 KPI：
  - **地层对象**：当前版本地层类资产（前端统一过滤 `roadway/workingFace` 等辅助资产，`domain/geology.ts`）；
  - **地层数**：按目录地层名称去重（存在正式层位编码时优先用编码）；
  - **钻孔 / 层段**：当前实测孔快照，**默认版本原生快照 = 12 孔 / 268 段**；右列可切「全量实测」=`GET boreholes?scope=RESOURCE` 的 **182 孔 / 3268 段**，两套口径分开计算、切换即清空旧结果，不混用；
  - 两直方图：层厚按 `bottomDepthM − topDepthM`、孔口高程按 `collarZM`；显示有效样本数与缺失数；`null/undefined/空串/非有限` 计缺失，真实 `0` 为有效样本入箱；分箱支持 1–40 箱、单位 m/cm（显示单位，工程计算仍用真实米）；分箱上限包含最大值，分箱合计恒等于有效样本数；空样本显示空态。
- 两路 Java 请求独立结算：资产 5xx 与钻孔 5xx 互不拖累；切换上下文/来源使用 `AbortController` + 序号丢弃迟到响应；聚合全部在前端完成，无新增 API。
- 后端接口：仅复用 Java `GET /versions/{v}/assets`、`GET /versions/{v}/boreholes[?scope=RESOURCE]`；不调用 Python 业务代理。

### 1.2 白底出图（fig5-4 ~ fig5-7）

- 预设收敛为 `fig5-4 / fig5-5 / fig5-6 / fig5-7`；旧 `fig5-8` 链接由路由转到同版本工作台沉陷模块（`mode=settlement`），非法图号提示并返回工作台。
- `ThesisCaptureView.vue` 独立白色舞台：**1920×1080 预览**；PNG 输出 **3840×2160**，实现为 2× 逻辑预览 + 2× 超采样（3D 7680×4320 渲染 / 2D ECharts `pixelRatio=4`）后高质量下采样；白底不透明，四角纯 `#FFFFFF`。
- 四个预设：
  - `fig5-4`：同版本地层模型 + B—B′ 剖切填充（8 对象 / 27 环，保留北半部），固定机位；
  - `fig5-5`：同机位固定取证两点 P1/P2 + 工程距离；`measurement.ts` 提供取证点与 `buildMeasureEvidence` 统一复算，`D = 8242.045322599455 m`（显示 `8242.045 m`；20× 显示距离 `8247.70216215908 m` 仅作对照）；
  - `fig5-6`：2D 同线环 + 实测走廊钻孔；复用 P1 两 Java API（`POST /analysis/section` 与 `POST /analysis/section-boreholes`），与工作台共用同一冻结请求快照（`a=(37421672.485,4300144.085)`、`b=(37434472.485,4300144.085)`、半宽 300 m、`useResourceBoreholes=true`，两请求体逐字节相同）；响应 8 对象 / 27 环 + 走廊 16 孔 / 305 段；
  - `fig5-7`：同版本 B—B′ 中点虚拟孔（`POST /analysis/virtual-borehole` 显式带当前 `modelVersionId`）+ 邻孔读数 + 层柱状图 inset；当前正式样本 17 层、煤3-1 `104.83/108.08/3.24 m`。
- 白底舞台与统计只取地层类资产（辅助模型不上白底、不改地质 KPI）。
- 干净模式（`?clean=1` 或 H/隐藏界面按钮）：纯白背景、无控制条/图注；Esc 返回**同项目、同版本、原分析视图**（顶栏进入时带当前 `mode`）。
- provenance 伴随文件（`*.provenance.json`）记录：`figureId`、`projectId/versionId`、`source`、`output`（文件名/3840×2160/预览/哈希/格式/白底）、`camera`（3D 机位 position/target/fov/near/far）、`displayZScale`、`visibleLayers/visibleObjects`、`dataSources`（Java 接口清单）、`section`（A/B、半宽、双请求体、对象/环、走廊孔段）、`measure`（P1/P2/距离/公式/来源）、`virtualBorehole`（版本/点/邻孔/层柱）、`package`（包清单/目录/孔快照哈希）、`appCommit`（构建注入 git 提交）、`exportedAt`。PNG 文件字节 SHA-256 与 `output.sha256` 对应。

### 1.3 帧序列导出（P6 复用 P5-3b `captureFrame` 钩子）

- `animationStore.exportFrames()` / `__geomine.animation.exportFrames(options)` 通过当前 `SceneCanvas` 注册的导出器，逐帧调用 P5-3b 的 `captureSweepFrame`（即 `captureFrame` 同一实现）捕获 PNG：
  - **沉陷阶段**：0/3/6/12 月 4 帧，参数记录 `stageIndex/months/exaggeration/colorMode/baselineCompare/fieldId/dataSha256`，结束后恢复原阶段；`ClipPanel` / `InspectorPanel` / `SettlementPanel` 均提供「导出帧序列」按钮；
  - **扫掠动画**：剖面 / 三轴剖切按起止步长或 `maxFrames` 采样，参数记录 target/value/axis/engineeringValue 或 offsetM/原始 A—B，结束后恢复当前值。
- 每批输出 `frames_*.png` 序列 + `manifest.json`：顶层含项目/版本/提交/模式/帧数，逐帧记录 `frameIndex/time/timeUnit/label/file/width/height/sha256/params/capturedAt`；每帧 PNG 字节 SHA-256 与 manifest 对应。

## 2. 代码落点

| 文件 | 作用 |
|---|---|
| `GeoMine3D/src/analysis/statistics.ts` | 纯函数：KPI、层厚/高程提取、严格缺失判定、单位换算、直方图分箱（合计=有效样本） |
| `GeoMine3D/src/domain/geology.ts` | 地层资产判定/过滤与地层去重键 |
| `GeoMine3D/src/stores/statisticsStore.ts` | 统计会话：双路独立请求、来源切换、取消/序号、单位/分箱/导航、调试快照 |
| `GeoMine3D/src/components/workspace/StatisticsNav.vue` / `StatisticsPanel.vue` / `StatisticsControls.vue` | 左导航 / 4 KPI + 2 图 / 右控制 |
| `GeoMine3D/src/api/overview.ts` | 精简为版本资产+钻孔快照聚合，移除发布动态/版本列表请求 |
| `GeoMine3D/src/views/OverviewView.vue` | 删除（旧大屏聚合迁入工作台统计） |
| `GeoMine3D/src/views/GeoWorkspaceView.vue`、`WorkbenchToolPanel.vue`、`WorkbenchResultDock.vue` | 统计模块接线、底栏高度、白底入口带当前分析 mode |
| `GeoMine3D/src/capture/presets.ts`、`measurement.ts`、`provenance.ts`、`imageExport.ts` | 四预设/3840×2160 口径、固定测距证据、provenance 字段、下采样工具 |
| `GeoMine3D/src/components/overview/ModelStage.vue`、`three/core/RendererManager.ts` | 白底舞台只选地层资产；2× 超采样下采样 3840×2160 |
| `GeoMine3D/src/components/capture/PaperSectionChart.vue` | 环 + P1 走廊接口孔；2× 超采样下采样导出 |
| `GeoMine3D/src/views/ThesisCaptureView.vue` | 四预设白底舞台、双请求 fig5-6、干净模式/Esc、合成标注、provenance 导出 |
| `GeoMine3D/src/capture/frameSequence.ts`、`stores/animationStore.ts`、`components/three/SceneCanvas.vue`、`three/core/remoteControl.ts`、三个工具面板 | 帧序列导出器/下载/manifest/UI 按钮 |
| `GeoMine3D/src/router/index.ts` | fig5-8 转沉陷、非法图号回工作台提示 |
| `GeoMine3D/vite.config.ts`、`src/vite-env.d.ts` | 构建注入 `__APP_COMMIT__`（git 提交） |
| `backend-java/src/test/java/com/geomine3d/statistics/StatisticsContractApiTest.java` | Java 侧统计输入契约测试（+2 项） |
| `tools/verify-v2-p6.mjs`、`verify-u03-overview-thesis.mjs`、`capture-u03-evidence.mjs`、`verify-v2-workbench.mjs`、`verify-v2-p5d.mjs` | P6 验收、U03 重写、P2/P5D 口径同步 |

## 3. 验收结果

| 检查 | 结果 | 证据 |
|---|---:|---|
| P6 浏览器（62 项） | **62/62** | [regress-p6.log](regress-p6.log) · [p6-evidence.json](p6-evidence.json) |
| U03 重写冒烟 | **15/15** | [regress-u03-verify.log](regress-u03-verify.log) · [u03/u03-verify-evidence.json](u03/u03-verify-evidence.json) |
| U03 真实截图/导出 | **19/19** | [regress-u03-capture.log](regress-u03-capture.log) · [u03-captures/u03-real-evidence.json](u03-captures/u03-real-evidence.json) |
| Java 测试 | 258 项 / 255 通过 / 0 失败 / 3 跳过（基线 256 / 253 / 3，+2 项） | [java-tests.log](java-tests.log) |
| 前端构建 | 通过（保留既有 >500 kB 分包提示） | [build.log](build.log) |
| P1 勘探线 | 81/81 | [regress-p1.log](regress-p1.log) |
| P2 三套 | 工作台 35/35 · 轴切 23/23 · 测距虚拟孔 34/34 | [工作台](regress-p2-workbench.log) · [轴切](regress-p2-clip.log) · [测距](regress-p2-measure.log) |
| P4 沉陷正式场 | 40/40 | [regress-p4-settlement.log](regress-p4-settlement.log) |
| P5A 统一设置/工具开关 | 59/59 | [regress-p5a.log](regress-p5a.log) |
| P5B 资源/钻孔口径 | 123/123 | [regress-p5b.log](regress-p5b.log) |
| P5C 标量着色/标签 | 46/46 | [regress-p5c.log](regress-p5c.log) |
| P5D 视图/投影/动画 | 62/62 | [regress-p5d.log](regress-p5d.log) |
| W405 Java 剖面 | 38/38（/workspace/local 需调试桥，使用临时 5178 调试服，已停止；5185/18080 保持） | [regress-w405.log](regress-w405.log) |
| F1 剖面填充 | 33/33 | [regress-f1.log](regress-f1.log) |
| F3 3D/2D 联动+书签 | 53/53 | [regress-f3.log](regress-f3.log) |

汇总 JSON：[regression-summary.json](regression-summary.json)。

### 关键抽验数值

- 4 KPI（Java 独立复算 = 页面）：版本快照 `8 地层对象 / 8 地层 / 12 孔 / 268 段`；全量实测 `8 / 8 / 182 / 3268`。两直方图快照有效样本 `268 / 12`、缺失 `0 / 0`，分箱合计 `268 / 12`；全量资源有效 `3268 / 182`、分箱合计一致。
- 注入：真实 `0` 入箱（厚度有效 2 / 缺失 1，孔口高程有效 1 / 缺失 1，min=0）；空数组 4 KPI 归零且分箱/有效/缺失均为 0 并显示空态；资产 500 时地层 KPI 显示缺失而钻孔仍 12/268；钻孔 500 时地层仍 8/8 且显示错误；慢响应加载态可见，切到 RESOURCE 后迟到旧快照（1 孔）未回填；注入巷道/工作面资产后地层 KPI 仍 8/8。
- 单位/分箱：切 cm 后最大值×100 且分箱 8→10，合计仍等于有效样本；恢复 m/8 箱。
- 四份 PNG（`exports/`）：均可解码、`3840×2160`、四角纯白、有实际图元；文件 SHA-256 = provenance `output.sha256`；`appCommit=58fa05f6a769c67faf5ff478d5b0ce4db913cec5`；provenance 含版本 7、A/B、机位（3D）、倍率 20、可见 8 对象、Java 数据来源、包清单/孔快照哈希。
- fig5-5：`distanceM=8242.045322599455`，`distanceText=8242.045 m`，`displayDistanceM=8247.70216215908`；界面与 PNG 标注一致。
- fig5-6：两 POST 与工作台同请求体；8/27 环、走廊 16 孔/305 段；provenance 记录 `dualRequest=true`。
- 帧序列：扫掠 4 帧 + manifest（4 个不同哈希，帧号 0..3，时间 ms，参数 target=clip）；沉陷 0/3/6/12 月 4 帧 + manifest（4 个不同哈希，参数 stageIndex/months），每帧 PNG 可解码且 SHA-256 与 manifest 对应。
- 干净模式：无 `.capture-bar` / `.capture-caption`，页面/画布均 `rgb(255,255,255)`；Esc 从 fig5-5 返回 `/workspace/7?version=7&mode=clip` 且剖切面板恢复。
- 网络：统计/白底全流程只发 `/java-api/v1` Java 请求，无 `/api` Python、`/static`、`/data` 请求；未捕获异常 0。

## 4. 证据清单

- 截图：`01-stats-1920.png`、`02-stats-1280.png`、`03-fig5-4~5-7-1920.png`、`07-thesis-clean-1920.png`、`08-back-workspace-1920.png`、`09-thesis-1280.png`、`10-frames-clip-1920.png`、`10-frames-settlement-1920.png`；U03：`u03/`、`u03-captures/`。
- 成品 PNG + provenance：`exports/fig5-4_*`、`fig5-5_*`、`fig5-6_*`、`fig5-7_*`（各 1 PNG + 1 provenance.json）。
- 帧序列：`frames/p6-settle_f000..f003_t*.png` + `frames/p6-settle_manifest.json`；扫掠 manifest 记录在 `p6-evidence.json`（`frames.sweep`）与 `regress-p6.log`（帧校验通过；当前 `frames/` 目录保留沉陷阶段 4 帧成品）。
- 日志/JSON：`p6-evidence.json`、`u03/*.json`、`u03-captures/*.json`、`regress-*.log`、`java-tests.log`、`build.log`。

## 5. 复现

```powershell
# Java 18080 + 交付前端 5185（.env.java.local → project 7 / version 7）
node tools/verify-v2-p6.mjs
node tools/verify-u03-overview-thesis.mjs
node tools/capture-u03-evidence.mjs

# 既有回归（P5 系列需串行，均会恢复个人配置）
node tools/verify-p1-section-entry.mjs
node tools/verify-v2-workbench.mjs
node tools/verify-v2-clip.mjs
node tools/verify-v2-measure-virtual.mjs
node tools/verify-settlement-formal.mjs
node tools/verify-v2-p5a.mjs
node tools/verify-java-assets.mjs
node tools/verify-v2-p5c.mjs
node tools/verify-v2-p5d.mjs

# W405 走 /workspace/local，需要 VITE_DEBUG_UI=1 的临时调试服（例如 5178）
$env:W405_BASE='http://localhost:5178'; node tools/verify-w405-java-section.mjs

# F1/F3：5173 fixture 开发服（VITE_SECTION_SOURCE=fixture VITE_DEBUG_UI=1）
node tools/verify-section-fill.mjs
node tools/verify-f3-linkage-bookmark.mjs

cd GeoMine3D; npm run build
cd ../backend-java; mvn test
```
