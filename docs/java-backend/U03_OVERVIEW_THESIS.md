# U03 总览大屏、分析工作台与论文截图模式

- 日期：2026-12-10
- 分支：`xinao-seven/gemine3d-u03-overview`（基于交付线 `78143ae`，已并入 U02 上下文提交 `d438e64…38787bc`）
- 依据：[UI_DESIGN_PHASE2.md](UI_DESIGN_PHASE2.md)、`ui-mockups/dashboard.html` / `workspace.html` / `thesis-capture.html`、[BREAKDOWN_PHASE2.md §3.4](BREAKDOWN_PHASE2.md)、[U02_CONTEXT_SMOKE.md](U02_CONTEXT_SMOKE.md)
- 业主确认：按静态稿执行；论文截图模式**不含图 5-3**。

---

## 1. 交付摘要

| 项 | 结果 |
|---|---|
| 总览大屏 `/overview/:projectId` | 真实 Java 版本数据；中央可旋转 3D、左 KPI/版本卡/资产清单、右两张 ECharts、底部版本动态、全屏、项目与版本切换 |
| 分析工作台 `/workspace/:projectId` | 三栏 + 可拖高底部分析区；`浏览/剖面/虚拟孔/测量` 模式段；右栏分析参数；既有选择器与 `__geomine` 桥不变 |
| 论文截图 `/thesis/:projectId/:figureId` | 白底、隐藏全部界面；`fig5-4/5-5/5-6/5-7` 真实渲染，`fig5-8` 给出旧 14 层包缺失说明；2× 超采样 PNG + provenance 伴随文件 |
| 版本切换 | 旧请求 Abort + 序号丢弃；冒烟用“v7 延迟 1200ms”证明旧响应不回填 |
| 构建 | `npm run build` 通过 |
| 六套既有脚本 | **33/33、53/53、44/44、48/48、37/37、38/38 全部通过** |
| 新增自动化冒烟 | `tools/verify-u03-overview-thesis.mjs`（CDP）全部 PASS |
| 真实环境证据 | `tools/capture-u03-evidence.mjs` 全部 PASS |

---

## 2. 页面与组件清单

### 2.1 新建

| 文件 | 职责 |
|---|---|
| `src/views/OverviewView.vue` | 总览大屏：KPI、版本卡、资产清单、模型舞台、图表、动态、全屏、项目/版本切换 |
| `src/components/overview/ModelStage.vue` | 总览/论文共用轻量三维舞台：按版本加载 render GLB、自由/预设相机、剖面填充面、B—B′ 裁剪、2× PNG 导出 |
| `src/components/capture/PaperSectionChart.vue` | 图 5-6 二维剖面：与工作台同源 `SectionResult` + 版本钻孔投影，白色印刷主题，离屏 2× 导出 |
| `src/api/overview.ts` | 总览数据聚合：资产、钻孔/层段、版本列表、发布履历 |
| `src/capture/provenance.ts` | 出图命名、PNG SHA-256、provenance 组装与下载 |
| `src/capture/measurement.ts` | 图 5-5 固定取证点、工程距离/显示距离换算、工程→世界坐标 |
| `tools/u03-mock-java.mjs` | 自动化冒烟用 Java 替身（v7=8 对象/12 孔/268 段，v8=3/2/5，v7 延迟 1200ms） |
| `tools/verify-u03-overview-thesis.mjs` | U03 CDP 自动化冒烟 |
| `tools/capture-u03-evidence.mjs` | 真实 Java 环境截图与导出证据 |

### 2.2 改造

| 文件 | 改造内容 |
|---|---|
| `src/views/GeoWorkspaceView.vue` | 模式段控件、可拖高底部分析区、深蓝/青色外壳、子组件主题对齐；保留 `.workspace-grid`、`.dock-tabs`、`?mode=`、`?capture=` 等既有契约 |
| `src/components/workspace/InspectorPanel.vue` | 新增“分析参数”：端点 A/B、走廊半宽、保留侧、竖向显示、结果来源、对象/环数、重算剖面、取样虚拟孔 |
| `src/views/ThesisCaptureView.vue` | 真实 3D/2D 渲染、固定机位、隐藏界面、2× 导出、provenance、图 5-8 数据缺失说明 |
| `src/capture/presets.ts` | 增加 `overlay` 类型（section3d / measure / profile2d / virtual / settlement）；图 5-5 文案改为固定取证点口径 |
| `src/api/javaClient.ts` | 新增 `listJavaProjects`（项目切换） |
| `src/three/core/RendererManager.ts` | 新增 `capturePng(width,height)`：临时物理尺寸渲染并恢复，供 2× 超采样 |

### 2.3 未改动的内核

- `src/three/core/*` 场景/相机/控制器/光照/资源释放：仅给 RendererManager 增加导出方法。
- `src/three/managers/*`、`tools/*` 透视/剖面/沉陷/测量/书签：保持原实现。
- `SceneCanvas.vue`：未改逻辑；工作台改造只发生在外壳与右栏。
- 既有 6 套脚本的稳定选择器全部保留：`.panel-tabs button`、`.resource-row`、`.load-state`、`.variant-seg button`、`.dock-tabs button`、`.profile-chart`、`.vb-*`、`.measure-readout`、`.workspace-grid`。

---

## 3. 总览数据流（BREAKDOWN §3.4）

| 区域 | 真实来源 |
|---|---|
| 左侧 KPI | 对象数 = 版本资产数；地层数 = 资产层名去重；钻孔数 = `/versions/{v}/boreholes`；层段数 = 各孔 `segments.length` 之和 |
| 版本卡 | `/projects/{p}` + `/versions` + `/versions/{v}`：发布指针、CRS、20×、版本总数、最近发布、包/快照哈希、originM |
| 中央模型 | 逐个下载 `/versions/{v}/assets/{id}/file?variant=render`，`StratumModelLoader.loadFromArrayBuffer` 解析，20× 竖向显示 |
| 右栏图表 | 层段厚度直方图（`bottomDepthM − topDepthM`）；孔口高程直方图（`collarZM`）；单位与分箱口径写在图下 |
| 底部动态 | `/version-publications` 发布/回滚履历 + 版本 `sealedAt`；任务动态等待 M03/U04 建模接口接入 |

**切换规则**：`workContextStore` 先把 `ready=false` 并 abort 在途请求；`OverviewView` 用 `requestSeq` 丢弃迟到响应；`ModelStage` 用 `loadToken` 丢弃旧版本 GLB。冒烟以 v7 延迟 1200ms + 300ms 后切 v8，最终指标保持 3/2/5，证明无回填。

---

## 4. 分析工作台

- 顶栏：品牌、项目、来源徽标、版本选择器、`浏览/剖面/虚拟孔/测量` 模式段、命令面板、左右/底部开关、书签、论文出图、快照。
- 左栏：原 `ResourceExplorer`（场景/资源、部署、加载、双轨几何、钻孔）。
- 中栏：原 `SceneCanvas`（工具箱、测距读数、图例、剖面填充、沉陷、远程桥）。
- 右栏：原属性检查器 + 新增分析参数（端点 A/B、±300 m、保留侧、20×、结果来源、8/27、重算/取样）。
- 底部：原 `AnalysisDock` 八个页签；外包一层可拖高容器（`.bottom-dock`），默认 296 px，虚拟孔自动抬到 384 px，拖动范围 200 px ~ 60% 视口。
- `?mode=section|virtual|measure` 与模式段共用同一套状态推导；`?capture=figX` 仍重定向到 `/thesis/...`。

---

## 5. 论文截图模式

### 5.1 图号与数据

| 图号 | 渲染 | 数据 |
|---|---|---|
| fig5-4 | 3D 8 对象 + B—B′ 填充面 + 北半部裁剪 | 当前版本资产 + `/analysis/section` + `SectionFillManager` |
| fig5-5 | fig5-4 机位 + P1/P2/工程距离标注 | 固定取证点（`FIG5_MEASURE_VIRTUAL_BOREHOLE.md` §3）；点选距离随点位变化 |
| fig5-6 | 2D 剖面（白底） | 同一 `SectionResult` 环 + 当前版本 16 孔/305 段投影（工作台全量口径；冻结快照仍 12/268） |
| fig5-7 | 3D 裁切 + 取样点竖线 + 20 层柱状图 inset | `/analysis/virtual-borehole`（J707 186.95 m，煤3-1 104.80/108.04/3.23） |
| fig5-8 | 明确说明“旧 14 层基线包位移场不在当前版本”+ 跳转工作台沉陷 | 当前 8 对象正式包无位移数组 |

### 5.2 导出管线

1. 固定 1920×1080、16:9；3D 用 `RendererManager.capturePng(3840,2160)`，ECharts 用离屏实例 `getDataURL({ pixelRatio: 2 })`。
2. 离屏 canvas 高质量下采样到 1920×1080，白底填充，保证四角 `#FFFFFF`、无 alpha。
3. 图 5-5 合成 P1/P2、连线、`D = 8242.045 m`；图 5-7 合成取样点竖线与柱状图 inset。
4. 文件名：`fig5-6_BB_section_v1_20261210.png`；同名 `.provenance.json` 伴随下载。
5. provenance 字段：`figureId / projectId / versionId / source / exportedAt / output{file,width,height,dpr,sha256} / camera / displayZScale / visibleLayers / section / virtualBorehole / measure / package / chart / legend / notes`。

### 5.3 干净模式

- `?clean=1` 或 `H`：不渲染控制条与图注，画布铺满窗口且纯白；`Esc` 返回工作台；`←/→` 切换图号。
- 冒烟逐项断言 `data-clean=1`、`.capture-bar` / `.capture-caption` 不存在、`.paper-canvas` 背景 `rgb(255,255,255)`。

---

## 6. 验证记录

### 6.1 构建

```text
cd GeoMine3D
npm run build        # vue-tsc -b && vite build 通过
```

### 6.2 既有六套脚本（本轮实跑）

| 脚本 | 环境 | 结果 |
|---|---|---|
| `tools/verify-section-fill.mjs` | fixture 5173 | **33/33 通过**（8 对象/27 环/5,084 三角形/净面积 2,262,880.18 m²） |
| `tools/verify-f3-linkage-bookmark.mjs` | fixture 5173 | **53/53 通过**（拖动取消、保留侧/二维同步、书签恢复） |
| `tools/verify-java-assets.mjs` | Java 18080 + 5178 | **44/44 通过**（8 GLB 200 / 20× / 同原点） |
| `tools/verify-fig5-measure-virtual.mjs` | Java 18080 + 5178 | **48/48 通过**（BVH 测距、8 邻孔、煤3-1、20 层柱状图） |
| `tools/verify-fig5-8-settlement-gpu.mjs` | Python 8000 + 5173 | **37/37 通过**（14 层/369,775 顶点/CPU-GPU 一致） |
| `tools/verify-w405-java-section.mjs` | Java 18080 + 5178 | **38/38 通过**（B—B′ 全精度逐位一致） |

Java 项目/版本为本轮 E2E 实机导入的 project 1 / version 1（12-04 正式包 8 资产 / 12 孔 / 268 段）；脚本用 `W6_PROJECT_ID=1 W6_VERSION_ID=1` 等环境变量复跑，未改脚本阈值与断言。

### 6.3 U03 自动化冒烟

```text
node tools/u03-mock-java.mjs
VITE_SECTION_SOURCE=java VITE_JAVA_PROJECT_ID=7 VITE_JAVA_TOKEN=u03-mock-token \
VITE_JAVA_BACKEND_URL=http://127.0.0.1:18082 npm run dev -- --port 5180 --strictPort
U03_BASE=http://localhost:5180 node tools/verify-u03-overview-thesis.mjs
```

覆盖：总览 v7 指标/资产/图表/动态；v7→v8 切换与迟到响应不回填；工作台三栏/模式段/拖高手柄/虚拟孔 ≥360 px；图 5-6 导出 PNG+provenance 与字段校验；干净模式；3D 资产不可用时的白底降级。结果：**全部 PASS**。

### 6.4 真实 Java 证据

```text
node tools/capture-u03-evidence.mjs      # Java 18080 + 5178
```

结果：**全部 PASS**，证据文件：

| 文件 | 说明 |
|---|---|
| `docs/u03-captures/u03-real-overview.png` | 总览：8 对象 / 12 孔 / 268 段 / 两张图表 / 版本动态 |
| `docs/u03-captures/u03-real-workspace-section.png` | 工作台：三栏 + 模式段 + 分析参数 + 剖面填充 + 2D 图 |
| `docs/u03-captures/u03-real-thesis-fig5-4.png` | 3D 剖切（裁北半部，填充面可见） |
| `docs/u03-captures/u03-real-thesis-fig5-5.png` | 3D 测距（P1/P2 + D） |
| `docs/u03-captures/u03-real-thesis-fig5-6.png` | 2D 剖面（8 对象/16 孔，全量孔口径） |
| `docs/u03-captures/u03-real-thesis-fig5-6-clean.png` | 纯白无界面 |
| `docs/u03-captures/u03-real-thesis-fig5-7.png` | 取样点 + 20 层柱状图 inset |
| `docs/u03-captures/exports-real/*.png` / `*.provenance.json` | fig5-4/5-5/5-6/5-7 的 1920×1080 2× 导出与留痕 |
| `docs/u03-captures/u03-real-evidence.json` | 逐项断言与页面异常记录 |
| `docs/u03-captures/u03-overview-java-v7/v8.png`、`u03-workspace-shell.png`、`u03-thesis-fig5-6*.png` | mock 冒烟截图 |
| `docs/u03-captures/exports/` | mock 冒烟导出与 provenance |

---

## 7. 遗留与 OPEN QUESTIONS

| 编号 | 事项 | 当前处理 |
|---|---|---|
| U03-Q1 | 图 5-8 需要的旧 14 层位移场不在 8 对象正式包内 | 预设保留并明确说明；需旧包时到工作台 `?toolbox=settlement` 启用，再导出 t0/t1 |
| U03-Q2 | 图 5-5 设计稿写 `D = 8422.837 m`，但该值来自另一次点击；本预设固定取证点计算为 `8242.045 m` | 以固定点实时计算并写入图与 provenance；若业主要 8422.837，请提供对应 P1/P2 |
| U03-Q3 | 底部“任务动态”缺少建模任务接口（M03/U04） | 当前展示版本发布/密封动态；任务接入后追加 |
| U03-Q4 | `appCommit` 依赖部署注入 `VITE_APP_COMMIT`，当前为 `dev` | 发布流水线注入 git sha 后即完整 |
| U03-Q5 | 3D 论文图的裁剪面固定为 B—B′ 北半部，未提供界面切换 | 与设计稿 `keepSide=north` 一致；如需南半部/任意剖面，按后续需求扩展 |
| U03-Q6 | 层色仍存在 catalog 8 对象色与虚拟孔 segment colorHex 的差异（U01 Q-U01-13） | 3D/2D/图例用 catalog；虚拟孔柱状图用 segment 色，并在图注说明 |
