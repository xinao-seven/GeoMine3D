# U04 建模任务页前端

- 日期：2026-12-10
- 基线：`xinao-seven/gemine3d-delivery` @ `78143ae`（工作区叠加 U02 路由/上下文提交）
- 依据：`UI_DESIGN_PHASE2.md` §4.1/§4.4/§8、`ui-mockups/modeling-task.html`、`M01_MODELING_INPUT_CONTRACT.md`、`M03_MODELING_TASKS.md`
- 范围：建模任务页、项目中心 Java/Python 来源与入口、M01/M03 API 适配、mock 适配器、CDP 冒烟
- 真实 Java 后端联调：留 V02（M03 分支尚未并入交付线；本任务按契约实现并用 mock 验证）

---

## 1. 交付摘要

| 项 | 结果 |
|---|---|
| 建模任务页 `/projects/:projectId/modeling` | 双表/可选支持表上传（`.csv` / `.xlsx`）、CSV+XLSX 模板下载、CSV 表头预校验、4 参数面板、论文口径指示、任务进度、诊断、重试、打开版本 |
| 任务状态 | 契约 4 态（PENDING/RUNNING/SUCCEEDED/FAILED）+ 未提交空态；六阶段时间线（QUEUED → VALIDATING_INPUT → MODELING → PREPARING_PACKAGE → IMPORTING → SUCCESS） |
| 进度通道 | `fetch` + `ReadableStream` 读取 SSE（携带 Bearer）；断线 3 次重连后降级 3 s 轮询 |
| 项目中心 | Java/Python 来源筛选；Java 卡显示活动版本、最近任务、总览/建模任务/工作台入口；Python 卡保留首版行为 |
| API | `api/modeling.ts` 按 M01/M03 契约：提交 multipart、列表分页、详情、SSE、重试 |
| mock | `api/modelingMock.ts`，`VITE_MODELING_MOCK=1` 或 `?modeling=mock` 开启；覆盖登录/项目/版本/建模任务 |
| 构建 | `npm run build` 通过 |
| 冒烟 | `node tools/verify-u04-modeling.mjs` 全部通过（46 项） |
| 回归 | `verify-section-fill.mjs` 全部通过；`verify-u02-context.mjs` 全部通过（Java 段按既有约定 SKIP） |
| 截图 | `docs/u04-captures/`：项目中心、成功、失败、422 诊断 |

---

## 2. 页面与组件清单

### 2.1 页面

| 文件 | 说明 |
|---|---|
| `views/ModelingTaskView.vue` | 建模任务页；上下文六态、两段式布局、上传/进度/历史/诊断 |
| `views/ProjectCenterView.vue` | 新增 Java 项目区与来源筛选；保留本地演示、Python 项目、导入交付包、FastAPI 建模弹窗 |

### 2.2 建模组件（`components/modeling/`）

| 文件 | 职责 |
|---|---|
| `ModelingUploadForm.vue` | 项目/CRS/契约只读信息、版本标签、双表与支持表、参数面板、提交前校验、上传进度、422 错误摘要 |
| `DualTableDropzone.vue` | 单表文件选择/拖拽/移除、模板下载（CSV 与 XLSX）、CSV 表头列名预校验、xlsx 仅类型/大小校验、文件元信息 |
| `ParameterPanel.vue` | gridSpacing/margin/pinchThreshold/displayScale + externalCorrections；范围校验；论文/非论文口径即时指示；恢复默认 |
| `JobProgressCard.vue` | 当前任务状态、阶段、百分比、六阶段时间线、SSE 状态、参数摘要、成功/失败终态动作 |
| `StageTimeline.vue` | 六阶段时间线与 done/active/failed 状态 |
| `JobTable.vue` | 任务历史、状态筛选、选中联动、成功查看版本、失败重试 |
| `DiagnosticsTable.vue` | M01 逐行诊断 + M03 引擎诊断合并展示、错误/告警筛选、诊断 CSV 下载、行点击定位回传 |

### 2.3 共用/状态

| 文件 | 职责 |
|---|---|
| `components/common/StatusChip.vue` | 任务状态徽标（运行中呼吸动画，`prefers-reduced-motion` 关闭） |
| `stores/modelingStore.ts` | 任务列表/选中、提交、上传进度、SSE 连接、重连/轮询降级、重试、诊断聚合 |
| `types/modeling.ts` | M01/M03 类型、默认参数、六阶段与状态文案 |
| `api/modeling.ts` | 提交（XHR 上传进度）、列表、详情、SSE、重试 |
| `api/modelingMock.ts` | 无后端 mock：双表校验、任务状态机、SSE、失败/重试、版本登记 |
| `utils/modelingCsv.ts` | RFC 4180 CSV 解析、CSV/XLSX 文件类型与大小预校验、表头预校验、CSV/XLSX 模板、CSV 导出 |
| `utils/modelingDiagnostics.ts` | 诊断聚合、诊断码中文说明、诊断 CSV |
| `utils/modelingParameters.ts` | 参数范围校验、论文口径判定、偏离字段 |

### 2.4 对既有代码的修改

| 文件 | 修改 |
|---|---|
| `api/javaClient.ts` | 新增 `javaRequestPage`、`listJavaProjects`；FormData 不再手写 `Content-Type`；错误保留 `details`；mock 入口 |
| `api/errors.ts` | `ApiError.details` 保存后端字段级明细 |
| `router` | 无需改动（U02 已建 `/projects/:projectId/modeling`） |

---

## 3. API 契约实现

| 方法与路径 | 本前端行为 |
|---|---|
| `POST /api/v1/projects/{projectId}/modeling-tasks` | multipart：`locationFile`、`strataFile`、可选 `supportFile`、`paramsJson`、`label`、`contractVersion=borehole-csv/v1`、`depthConvention=top_bottom`；XHR 上传进度 |
| `GET /api/v1/projects/{projectId}/modeling-tasks` | `{data, meta}` 分页；前端取 50 条后按状态本地筛选 |
| `GET /api/v1/projects/{projectId}/modeling-tasks/{taskId}` | 任务详情、诊断、engineProfile、版本引用 |
| `GET /api/v1/projects/{projectId}/modeling-tasks/{taskId}/events` | `fetch` + Bearer 读取 `progress` / `done` / `failed` / `error` |
| `POST /api/v1/projects/{projectId}/modeling-tasks/{taskId}/retry` | 失败且 `retryable` 时允许；新 attempt 自动选中并接流 |
| `GET /api/v1/projects`、`/projects/{id}`、`/versions` | 项目中心 Java 区 |

提交前只做文件类型/大小与 CSV 表头预校验；`.xlsx` 内容（包括表头、中文别名与深度方言）
完全由服务端 M01 解析。行级规则（坐标带号、深度顺序、跨表孔号等）以服务端诊断为准，
前端不重复判定、不伪造结果。格式不支持（`.xls` / `.xlsm` 等）在前端直接提示，
与服务端 422“校验失败”在文案和错误标题上明确区分。

---

## 4. Mock 适配器

- 开启：`VITE_MODELING_MOCK=1` 或 URL `?modeling=mock`。
- 覆盖：登录、项目列表/详情、版本列表/详情、资产列表（空）、建模任务提交/列表/详情/SSE/重试。
- 未覆盖路径返回 `null`，继续走真实请求，不会把整个 Java 数据源静默替换。
- 行为：
  - 缺列、坐标带号越界、深度倒置、跨表孔号不存在 → 422 `MODELING_INPUT_INVALID` + `details`；
  - `.xlsx` 是 ZIP/OOXML，mock 不内置解析器，会返回 `MOCK_XLSX_UNSUPPORTED` 并提示连接
    真实 Java 后端；xlsx 的表头与逐行诊断以 M01 `XlsxReader` 为准；
  - 零厚层段、缺层段孔 → WARNING，随任务诊断返回；
  - 层段名含 `FAIL_ENGINE` 或标签含 `fail` → 引擎阶段失败（`CONTROLS_OBSERVED`，`retryable=true`）；
  - 重试生成 `attemptNo+1` / `retryOf` 新任务并成功登记 mock 版本 `8`；
  - SSE 先发当前快照，状态变化推 `progress`，终态推 `done`/`failed` 后关闭。

历史 U04 分支的启动示例（当前交付路由已关闭建模页，不能作为当前版本验收命令）。在仓库根目录分别打开两个终端：

    cd GeoMine3D
    VITE_MODELING_MOCK=1 VITE_MODELING_ENABLED=1 VITE_SECTION_SOURCE=java VITE_JAVA_PROJECT_ID=7 npm run dev -- --port 5179

    node tools/verify-u04-modeling.mjs

当前登录与权限测试请在 GeoMine3D 目录运行 node tests/auth.cjs。

---

## 5. 验证记录

### 5.1 构建

```text
cd GeoMine3D
npm run build
# vue-tsc -b && vite build 通过
```

### 5.2 U04 CDP 冒烟（全部 PASS，46 项）

脚本：`tools/verify-u04-modeling.mjs`；截图：`docs/u04-captures/`。

覆盖：

1. 项目中心 Java 卡显示 `v7 · READY · 活动`，提供总览/建模任务/工作台入口；
2. 点击建模任务进入页面，上下文 `java|7|7|7`；
3. 默认参数显示“论文口径”，改 gridSpacing=300 即时变“非论文口径”，恢复默认回到论文口径；
4. 拖放位置表/层段表 → 表头预校验通过；缺列文件被前端拦截且提交禁用；
5. 格式边界：`.xls` 提示“格式不支持”；`.xlsx` 仅做类型/大小校验并提示“服务端解析”；
   CSV 与 XLSX 模板均可下载，XLSX 响应为有效 ZIP（`PK`）；
6. 可选外部支持表上传；
7. 提交 → PENDING/RUNNING → SSE 已连接 → SUCCEEDED；
8. 成功任务展示 2 条 M01 告警（ZERO_THICKNESS、BOREHOLE_WITHOUT_STRATA）；
9. 点击“打开版本”跳到 `/workspace/7?version=8`，工作台挂载；
10. 失败场景（FAIL_ENGINE）→ FAILED → 引擎诊断 CONTROLS_OBSERVED → 重试 → attempt 2 / retryOf → SUCCEEDED；
11. 422 场景（x 不在 37 带）→ 错误标题“服务端校验失败（422）” + 逐行诊断
    COORDINATE_ZONE_MISMATCH + 不创建任务行；
12. 页面无未捕获异常。

### 5.3 既有回归

```text
node tools/verify-section-fill.mjs
# 全部验证通过（F1 剖面填充 33 项）

node tools/verify-u02-context.mjs
# U02 上下文冒烟全部通过（Java 版本切换按约定 SKIP）
```

---

## 6. 真实 Java 后端联调清单（V02）

| 项 | 需要确认 |
|---|---|
| M03 分支并入交付线 | 当前按契约实现，未对真实 Controller 联调 |
| 提交 multipart | `supportFile` 与 `terrainSupportFile` 二选一；本页只用 `supportFile` |
| 422 诊断 `details` | 确认 `FieldIssue.reason` 覆盖前端诊断码字典；未知码显示兜底文案 |
| SSE 行为 | 3 分钟超时后客户端重连；`failed` 终态后回读详情；`event:error` 文本 |
| 重试 | 仅 `FAILED && retryable`；`409` 时展示冲突文案 |
| 权限 | VIEWER 提交/重试 403；列表只读；页面不预判角色 |
| 项目/版本列表 | Java `GET /projects` 分页上限 50；如需更多项目要加分页 |
| 大文件 | 64 MB 上限；前端表头只读前 4 MB，行数显示“待服务端统计” |
| 上传 token 过期 | XHR 401 目前不自动重登；V02 如遇长会话需补一次重登 |
| 项目无 READY 版本 | 首次建模允许进入；成功后版本登记与项目刷新需真实后端验证 |

---

## 7. 与设计稿的偏差

| 项 | 设计稿 | 实现 | 原因 |
|---|---|---|---|
| 输入格式/模板 | `.xlsx`、`borehole-xlsx/v1`、`name/x/y/z`、中文表头 | `.csv` 与 `.xlsx`、`borehole-csv/v1`、`borehole_id/x/y/z`、`top_depth/bottom_depth`；模板同时提供 CSV 与 XLSX | M01 契约固定 `borehole-csv/v1`，但已支持 `.xlsx` 与中文别名；前端不引入 SheetJS，xlsx 内容由服务端解析 |
| 诊断错误码 | 设计稿示例 `DEPTH_ORDER_INVALID` 等 | 与 M01 稳定码一致（示例中的 `LAYER_NOT_FOUND`/`CRS_MISMATCH` 改为 M01 的 `BOREHOLE_WITHOUT_STRATA`/`COORDINATE_ZONE_MISMATCH`） | 以契约为准 |
| 任务状态“六态” | 设计稿写作六态 | M03 状态机为 4 态 + 未提交空态；六阶段时间线单独表达 | 状态机是 M03 契约，阶段是界面口径 |
| 任务历史分页 | 设计稿分页控件 | 一次取 50 条 + 本地状态筛选，页脚标注 | 首版任务量小；M03 支持分页，后续可加 |
| 项目中心 Java 项目 | 设计稿为 3 列卡片墙 | 独立 Java 卡 + 来源筛选，Python 卡保留首版 | 兼顾首版 Python 入口与 W6/U02 回归 |

---

## 8. 遗留与 OPEN QUESTIONS

1. **M03 未并入交付线**：真实接口联调、SSE 头/事件与 422 明细字段需 V02 实测。
2. **Q-U04-01 旧表方言**：`.xlsx` 已支持；中文表头与 `深度/厚度` 方言由 M01 按整表数据
   推断，前端不解析、不预判（Q01）。`.xls` / `.xlsm` 仍拒绝，需另存为 `.xlsx`。
3. **Q-U04-02 上传 token 过期**：是否需要 XHR 401 自动重登并重传（大文件重传成本高）？
4. **Q-U04-03 建模页无 READY 版本**：本实现允许首次建模；若产品要求先有版本，可改为禁用并提示。
5. **Q-U04-04 VIEWER 诊断可见性**：当前依赖后端 403；是否允许 VIEWER 查看他人任务的逐行诊断（Q-U01-08）尚未裁决。
6. **Q-U04-05 取消任务**：M03 未提供 cancel，本期只做重试（与 Q-U01-11 一致）。
7. **Q-U04-06 项目中心 Java 列表规模**：当前 50 条上限；项目多时需要服务端分页/搜索。
8. **Q-U04-07 上传进度与后端接收**：XHR `upload.onprogress` 到 100% 只表示浏览器已发送完，服务端 202 前的校验耗时用“正在提交”表达。
9. **Q-U04-08 诊断定位**：当前只回传“文件 + 物理行号”并在上传区提示；原始 CSV 行内预览/高亮未做（无表格预览组件）。
10. **Q-U04-09 mock 验收边界**：mock 只验证交互与契约形状，不验证真实引擎产物、导入与版本登记。

---

## 9. 本地提交

按纪律本地小步提交、不 push。提交拆分：

1. `feat(u04): 建模任务类型、CSV/诊断/参数工具与 M03 API`
2. `feat(u04): 建模任务页双表上传、进度、诊断与重试`
3. `feat(u04): mock 适配器与项目中心 Java 来源入口`
4. `test(u04): CDP 冒烟与截图`
5. `docs(u04): 交付记录与真实联调清单`
