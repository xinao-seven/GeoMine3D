# U02 前端项目/版本上下文与路由骨架

- 日期：2026-12-10
- 基线：`xinao-seven/gemine3d-delivery` @ `78143ae`
- 依据：[UI_DESIGN_PHASE2.md](UI_DESIGN_PHASE2.md) §2、[BREAKDOWN_PHASE2.md](BREAKDOWN_PHASE2.md) §3.1/§3.4
- 范围：只改前端路由、上下文、数据适配与页面骨架；总览内容、建模任务交互、论文出图渲染分别留给 U03/U04。

---

## 1. 交付摘要

| 项 | 结果 |
|---|---|
| 路由骨架 | `/projects`、`/overview/:projectId`、`/workspace/:projectId`、`/projects/:projectId/modeling`、`/thesis/:projectId/:figureId` 全部可直达 |
| 工作上下文 | `source + projectId + versionId` 贯穿 `javaClient`、`javaAssets`、`section`、`virtualBorehole`、`bookmarks` 与 `workContextStore` |
| 版本深链 | `?version=` 固定版本；缺省时解析 `activeVersionId` 并 `router.replace` 回写 URL；`/workspace/local` 旧演示不回写 |
| 切换清理 | 切项目/切版本先 `ready=false` 卸载三维与 ECharts，再 abort 在途请求、清空剖面/虚拟孔/沉陷/书签会话，最后按新上下文重挂 |
| 权限提示 | 401/403/404/409/超时/断网分别映射为中文状态面板文案（`api/errors.ts`） |
| 论文截图 | `fig5-4 ~ fig5-8` 六个预设改为五个（业主确认不含图 5-3）；支持 `?fig=`、`?clean=1`、`H`/`←`/`→`/`Esc` |
| 兼容 | `/workspace/local`、`VITE_SECTION_SOURCE`、`VITE_JAVA_PROJECT_ID`、`VITE_JAVA_VERSION_ID`、`?toolbox=`、`?remote=` 均保留 |

## 2. 路由表

| 路由 | 视图 | 说明 |
|---|---|---|
| `/` | → `/projects` | 保留 |
| `/projects` | `ProjectCenterView.vue` | 保留首版项目中心；卡片仍进入工作台 |
| `/overview/:projectId` | `OverviewView.vue` | 新增；U02 提供上下文、版本选择器、来源徽标、六态与布局骨架 |
| `/workspace/:projectId` | `GeoWorkspaceView.vue` | 改造；`?version=`、`?mode=section|virtual|measure|bookmarks`、`?capture=` 重定向 |
| `/projects/:projectId/modeling` | `ModelingTaskView.vue` | 新增；U02 提供路由/上下文/布局骨架，上传与诊断由 U04 接入 |
| `/thesis/:projectId/:figureId` | `ThesisCaptureView.vue` | 新增；纯白出图态与图号预设 |
| `/thesis/:projectId` | 重定向 | 从 `?fig=` 解析图号；缺省 `fig5-4` |
| `/workspace/:projectId?capture=figX` | 重定向到论文截图 | 保留首版习惯入口，避免两套截图态 |
| 其它 | → `/projects` | 未知路径兜底 |

## 3. 上下文实现

### 3.1 两层结构

- `src/api/workContext.ts`：无 UI 依赖的运行时上下文。
  - `getWorkContext()` 供 API 层同步读取；
  - `applyWorkContext()` 在上下文真正变化时 abort 旧的 `AbortController`；
  - `combineSignals()` 把调用方 signal 与上下文 signal 合并，切上下文即取消所有 Java/fixture 请求。
- `src/stores/workContextStore.ts`：Pinia 响应式门面。
  - 加载项目、版本列表与当前版本；
  - `ready` 在上下文切换期间为 `false`，页面据此卸载三维/图表；
  - `error` 保存结构化的 401/403/404/409/网络错误；
  - `selectVersion()` 走“ready=false → 清理 → 重新加载 → ready=true”流程。
- `src/composables/useProjectContext.ts`：页面统一入口。
  - 监听 `route.params.projectId`、`?source`、`?version`；
  - 解析活动版本后回写 URL（真实项目才回写）；
  - `router.replace` 触发的重复导航不会重复加载。

### 3.2 数据源推导规则（兼容首版）

| 条件 | source | projectId | version |
|---|---|---|---|
| 路由 `local` + `VITE_SECTION_SOURCE=java` | `java` | `VITE_JAVA_PROJECT_ID` | `VITE_JAVA_VERSION_ID` 或活动版本 |
| 路由 `local` + 默认 | `fixture` | 空 | 无 |
| 非 local + `?source=java` | `java` | 路由项目 | 路由 `?version` 或活动版本 |
| 非 local + `VITE_SECTION_SOURCE=java`（无显式 source） | `java` | `VITE_JAVA_PROJECT_ID`（首版行为） | 环境变量或活动版本 |
| 非 local + 默认 | `python` | 空 | 无（分析仍走冻结夹具） |

显式 `?source=java` 时路由项目优先于环境变量，这是二期“Java 正常入口从路由获得真实项目与版本”的约定；未显式声明时保留首版环境变量行为，W6/图 5-5/图 5-7/图 5-8 与 4-05 脚本无需改 URL。

### 3.3 切换版本/项目时的资源释放

1. `selectVersion()` / 路由变化先把 `ready` 置 `false`；
2. 工作台模板 `v-if="context.isJava && !context.ready"` 卸载整个 `workspace-grid`，SceneCanvas 的 `onUnmounted` 执行引擎 dispose；
3. 上下文 watcher 调用 `sectionStore.resetSession()`、`virtualBoreholeStore.resetSession()`、`settlementStore.resetSession()`、`bookmarkStore.resetSession()`、`sceneStore.resetSceneSession()`，并关闭剖面图对话框、dispose 其 ECharts；
4. 新版本加载完成后 `ready=true`，`workspace-grid` 以 `contextKey` 为新 key 重挂；ResourceExplorer / AnalysisDock / 各 ECharts 组件重新初始化；
5. 书签按新上下文初始化；`last-bookmark` 指针在 Java 下按“项目@版本”隔离，跨版本书签只提示、不自动套用；手动恢复仍固定到书签自身版本。

### 3.4 数据适配层

- `javaClient`：路径中的项目来自上下文；新增 `getJavaProject`、`listJavaVersions`、`getJavaVersion(projectId/versionId)`；版本/项目缓存按项目隔离。
- `javaAssets`：`listJavaAssets`、`javaAssetFileUrl`、`fetchJavaAssetFile` 全部读上下文；新增 `listJavaAssetsForVersion`。
- `section` / `virtualBorehole`：`getSectionDataSource()` 读上下文；Java 请求路径用上下文项目；fixture fetch 合并上下文 signal。
- `bookmarks`：Java 适配器项目来自上下文；localStorage 的 viewState / last-view 指针仅在 Java + 版本时附加 `@version`，fixture 键名与首版一致（F3 脚本直接断言）。
- `api/errors.ts`：统一 `ApiError` 与 `describeApiError`，401/403/404 文案与动作分开。

## 4. 论文截图预设

`src/capture/presets.ts` 只保留 `fig5-4 ~ fig5-8`（业主确认不含图 5-3）：

| 图号 | 类型 | 输出 |
|---|---|---|
| fig5-4 | 3D 剖切 | 1920×1080 PNG |
| fig5-5 | 3D 测距 | 1920×1080 PNG |
| fig5-6 | 2D 剖面 | 1920×1080 PNG |
| fig5-7 | 3D + 柱状 | 1920×1080 PNG |
| fig5-8 | 沉陷前后 | 1920×1080 ×2 PNG（t0/t1） |

U02 只交付路由、预设、纯白布局、`?clean=1` 与快捷键；真实相机、2× 超采样、PNG 合成与 provenance 由 U03 接入 `RendererManager.capturePng`。

## 5. 验证记录

### 5.1 构建

```text
cd GeoMine3D
npm run build        # vue-tsc -b && vite build 通过
```

### 5.2 既有 fixture 回归

```text
npm run dev
node tools/verify-section-fill.mjs        # 全部验证通过（33 项）
node tools/verify-f3-linkage-bookmark.mjs # 全部验证通过（53 项）
```

F1 关键结果：8 对象 / 27 环 / 5,084 三角形 / 净面积 2,262,880.18 m²；local 原点仍来自夹具 provenance；开关无几何泄漏。
F3 关键结果：拖动取消 4 次旧请求、0 次过期回填；保留侧/二维横轴同步；书签端点/保留侧/40×/相机/图层恢复；重开自动恢复。

### 5.3 U02 上下文冒烟

脚本：`tools/verify-u02-context.mjs`；Java 替身：`tools/u02-mock-java.mjs`。

夹具部分（`npm run dev`，5173）全部 PASS（完整冒烟共 30 项，含下列夹具与 Java 用例）：

- `/projects`、`/overview/local`、`/workspace/local`、`/projects/local/modeling` 可直达；
- 工作台上下文 `fixture|-|-|local`；
- SPA 内从 `/workspace/local` 切到 `/workspace/f3-autotest`：三维桥重挂、在途剖面请求被 AbortController 取消、新上下文为 `python|-|-|f3-autotest`；
- `?capture=fig5-6` 重定向到 `/thesis/local/fig5-6`；
- 论文预设不含图 5-3；`?fig=fig5-8` 解析成功；
- `?clean=1` 下控制条与图注都不存在，画布背景为 `rgb(255,255,255)`；
- 未知路径回到 `/projects`。

Java 部分（mock 18081 + `npm run dev -- --port 5178`，环境变量 `VITE_SECTION_SOURCE=java VITE_JAVA_PROJECT_ID=7 VITE_JAVA_TOKEN=u02-mock-token`）全部 PASS：

- `/workspace/7?source=java` 无版本参数时解析活动版本并回写为 `?version=7`；
- 版本条显示 `v7 · READY · 活动`；
- 注入旧版本剖面结果后，通过版本选择器切到 v8：上下文变为 8、三维桥重挂、旧剖面结果清空（`enabled=false`、无环数据）、URL 回写 `?version=8`；
- 403 / 404 / 401 分别显示“无权限（403）”“未找到（404）”“登录已失效（401）”；
- `/workspace/403?source=java` 显示同一状态面板，不挂载空场景。

截图：

- `docs/u02-captures/u02-overview-fixture.png`
- `docs/u02-captures/u02-thesis-clean-fig5-6.png`
- `docs/u02-captures/u02-workspace-java-v8.png`

### 5.4 手工冒烟步骤

1. `npm run dev`，打开 `/projects`；
2. 依次访问 `/overview/local`、`/workspace/local`、`/projects/local/modeling`，确认顶栏来源徽标与返回链接；
3. 在 `/workspace/local` 按 F3 方式启用剖面填充，然后浏览器前进/后退或改地址到 `/workspace/<另一个项目>`，确认三维与页签重置、旧请求不再回填；
4. 打开 `/workspace/local?capture=fig5-6`，确认跳到 `/thesis/local/fig5-6`；按 `H` 隐藏界面、`←/→` 切图号、`Esc` 回工作台；
5. Java 环境按 §5.3 启动 mock 与 dev server，打开 `/workspace/7?source=java`，确认 URL 自动补 `?version=7`，再用顶栏版本选择器切 v8，确认 URL、版本条、三维与剖面结果一起切换。

## 6. 遗留与 OPEN QUESTIONS

| 编号 | 事项 | 当前处理 |
|---|---|---|
| U02-Q1 | 总览 KPI/模型/图表与建模任务上传/诊断分别属于 U03/U04 | 页面只保留骨架与“U03/U04”标注，不写死 8/27/12/268 等业务数字 |
| U02-Q2 | 项目中心尚未区分 Java/Python 项目、未提供 Java 版本选择器 | 上下文已支持 `?source=java`；项目中心改版由 U03 处理 |
| U02-Q3 | Java 登录仍是环境变量/静态令牌，没有登录页 | 401 显示“登录已失效（401）+ 刷新页面”；正式登录接入部署侧身份系统后再替换 |
| U02-Q4 | 版本选择器只列 READY 版本，草稿不可选 | 与“分析接口只接受 READY”一致；若业主要求查看草稿，再补只读状态 |
| U02-Q5 | 手写 `color-mix()` 依赖较新浏览器 | 目标浏览器为 Chrome/Edge；若需旧浏览器，U03 统一 token 时改成静态 rgba |
| U02-Q6 | 论文出图仍是占位构图 | U03 接 `RendererManager.capturePng`、ECharts `getDataURL`、2× 超采样与 provenance |
