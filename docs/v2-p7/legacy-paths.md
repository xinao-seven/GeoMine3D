# P7a · 旧路径清单与深链断言

实施：2026-12-16（工作区 `gemine3d-phase2-delivery`）。
断言脚本：`tools/verify-p7-delivery.mjs`（dev 5185：**50/50**；静态构建 preview 5190：**51/51**）。
证据：`docs/v2-p7/network-audit.json`、`docs/v2-p7/static-audit.json`、`docs/v2-p7/logs/verify-p7-{dev,static}.log`。

## 1. §4 旧入口 → V2 目标

| 旧入口 | 实现 | 断言结果 |
|---|---|---|
| `/`、`/projects` | `router/links.ts` `deliveredHomePath()` → `/workspace/7`，项目/版本由上下文解析活动版本并回写 `?version=7`；`ProjectCenterView.vue` 删除 | PASS（dev/static 均落 `/workspace/7?version=7`） |
| 品牌/返回链接、项目中心卡片/创建上传导入/旧建模入口 | 旧视图与 `components/modeling/*`、`api/modeling*`、`stores/modelingStore.ts`、`types/modeling.ts`、`utils/modeling*` 全部删除；顶部只有 V2 项目/版本选择 | PASS（`/projects` 无项目中心 DOM，构建不含旧组件） |
| `/workspace/:projectId` 旧外壳/模式段/多页签 | 路由仍渲染 V2 单工作台；`mode=bookmarks` → `mode=section`（同面板书签）；`mode=virtual` → 虚拟孔；`mode=measure` → 测距；旧 `AnalysisDock.vue` 重复控件删除 | PASS（`mode-bookmarks`、`mode-virtual`、`toolbox-measure`） |
| `?toolbox=section/analysis/measure/clip/settlement` | `beforeEnter` 映射为 `mode` 并删除 `toolbox`：`section/analysis→section`、`measure→measure`、`clip→clip`、`settlement→settlement` | PASS（5 条均目标一致且 URL 无 `toolbox`） |
| `/overview/:projectId?version=`、大屏按钮 | 重定向到同项目/版本 `/workspace/:projectId?version=&mode=statistics`；`OverviewView.vue` / 大屏入口已删除 | PASS（落统计「矿区概况」，并补齐 `stat=...&scope=...`） |
| `/projects/:projectId/modeling?job=` | 永久重定向回 V2 工作台并带 `unavailable=modeling`，提示「建模功能暂未开放」；不加载 `ModelingTaskView`；`VITE_MODELING_ENABLED` 开关已移除，无法在交付端重新启用 | PASS（提示文本捕获；`modelingRouteLoaded=true` 页面未渲染） |
| `/thesis/:projectId/:figureId`、`/thesis/:projectId?fig=`、`?capture=fig5-x` | 仅 fig5-4~5-7 合法；旧 query 与 capture 参数规范化为 `/thesis/7/fig5-6?version=7&clean=1`；旧 fig5-8 → 同版本沉陷（`mode=settlement&figureFallback=settlement`）；非法图号 → 工作台提示且无 `window.geomineCapture`；缺 `version` 停留在白底页显示 `MISSING_VERSION`，零 Java 请求且不创建导出对象 | PASS（5 条深链均通过） |
| 已清项目深链 `/workspace/999?version=999` | `workContextStore.load` 识别 404 → `missingProject`，`useProjectContext` 释放 applying 后重定向演示项目；工作台提示「项目已不可用，已回到演示工作台」并清理 query | PASS（最终 `/workspace/7?version=7`，提示被捕获） |
| 已清/不可用版本深链 `/workspace/7?version=999999` | 显式版本不存在/非 READY 时回项目活动 READY 版本并提示原因；白底出图（`requireExplicitVersion`）关闭回退，保持显式报错 | PASS（回到 `version=7`，提示「版本 999999 已不可用，已回到活动版本 v1」） |
| `/workspace/local` | 开发/验收脚本仍可直达（仅开发模式）；交付静态构建 `DELIVERY_BUILD` 在路由守卫中重定向 `/workspace/7` | PASS（dev 保留 `/workspace/local` 且加载 Java 项目 7；static 落 `/workspace/7?version=7`） |
| `?source=python` | `beforeEnter` 剥离 query；工作台 `data-source=java`；无 Python 徽标/请求 | PASS（URL 无 `source`，来源 java） |
| `?remote=1`、调试桥 | 交付静态构建剥离 `remote` 且 `installRemoteControl` 仅 `import.meta.env.DEV` 安装；不支持 `?remote=1` 开启；后端 WS 中继已删除 | PASS（dev 仅本地调试桥、无 WS；static `typeof window.__geomine === 'undefined'`） |
| 静态 `/v2-mock/`、`/fixtures/`、`/samples/`、`/templates/`、`settlement-prototype.html` | 构建后从 `dist` 剔除；`--mode java` 开发服对这些路径直接 404；`npm run dev` 仅保留给旧夹具开发脚本 | PASS（static dist 无这些文件；dev `/v2-mock/` 返回 404） |
| 未知路由 | `/no/such/legacy/path` 回演示工作台 | PASS（`/workspace/7?version=7`） |
| 版本切换矩阵 | Java 库内已有 READY version 7（v1，活动）与 version 8（v2）；`/workspace/7?version=8` 加载 v2 后切回 v1，上下文键 `java\|7\|8\|7` → `java\|7\|7\|7` 变化且重新走 Java 接口 | PASS（`version-switch-8-and-back` 及 `version-switch-back-7`） |

## 2. 删除/停止引用的旧页面与组件

- 页面：`views/ProjectCenterView.vue`、`views/ModelingTaskView.vue`（`OverviewView.vue` 已于 P6 删除）。
- 工作台旧控件：`components/workspace/AnalysisDock.vue`、`BoreholeChart.vue`、`CapabilityPanel.vue`；`SceneCanvas.vue` 内旧标注/矿区边界/等值线/底图/旧虚拟孔卡片与事件分支全部移除。
- 建模前端：`components/modeling/*`、`api/modeling.ts`、`api/modelingMock.ts`、`api/modelingProgress.ts`、`stores/modelingStore.ts`、`types/modeling.ts`、`utils/modeling*.ts`、`components/common/StatusChip.vue`。
- 旧 Python 覆盖层/工具：`api/workspace.ts`、`three/managers/{BasemapOverlay,BoundaryOverlay,ContourOverlay}.ts`、`three/tools/AnnotationTool.ts`。
- 调试中继：`three/core/remoteBridgeClient.ts`。
- 兼容层只保留 `router/index.ts` 的解析/跳转与 `workContextStore` 的版本/缺失项目回退，不加载旧组件或旧数据源。

## 3. 交付入口的 Python/fixture 消费清理

| 项 | 处理 |
|---|---|
| `workspaceApi` | `src/api/workspace.ts` 删除；`SceneCanvas.vue` 不再 import；`grep workspaceApi src` 0 处（仅 dist 审计为 0） |
| `/static/models` | `fetchBasemapMeta` 随 `workspace.ts` 删除；`grep /static/models src` 0 处 |
| `/data` | 前端源码 0 处；Vite 交付模式不代理 |
| `/api/v1/remote/ws` | 中继客户端删除；`remoteControl` 本地调试桥不再建立 WebSocket；dist 字符串审计 0；网络审计旧 WS 0 |
| 旧业务反代 | `vite.config.ts` 按 mode 分支：`--mode java` / build / preview 只代理 `/java-api → 18080/api`，并对 `/api`、`/static`、`/data` 中间件直接返回 404；仅 `npm run dev`（development）保留旧代理给夹具脚本 |
| 隐式 Python/fixture 回退 | `javaClient` 移除 modelingMock 适配器；`src/api/section.ts`在非 DEV 构建拒绝 fixture 数据源；构建 `dist` 不含 `/fixtures/section-bb-prime.json` 引用；`runtime-config.js` 运行期注入凭据，dist 不烘焙明文口令 |
| 保留的纯前端绘制/坐标模块 | `analysis/*`、`capture/*`、`three/core/coordinateTransform.ts`、`three/managers/SectionFillManager.ts` 等本地几何/绘制/工程坐标计算全部保留 |

## 4. 网络审计结论

- 关闭 Python 8000 代理（连接被拒）后，dev 5185 与静态 5190 全流程（深链 + 两尺寸主流程 + 书签 + 白底）：
  - 零 `/api` Python、零 `/static/models`、零 `/data`、零旧 WS、零 fixture/v2-mock 请求；
  - 全部业务请求均为 `/java-api/v1`，dev 共 736 条、static 共 746 条；
  - 所有已返回的 Java 响应均带 `X-Trace-Id`（缺失 0）；未返回的为页面切换主动取消的在途请求（dev 7 / static 9，不计为响应）。
- 两尺寸（1920×1080 / 1280×800）12 步/尺寸流程均无横向溢出、无控制台异常、Java trace 完整；截图见 `docs/v2-p7/screenshots/`，白底 fig5-6 PNG/provenance 见 `docs/v2-p7/exports/`。
