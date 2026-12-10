# W6 真实联调 E2E 取证：前端（java 模式 + 书签）↔ Java 后端（W6-01）

- 取证日期：2026-12-10（本机时区 UTC+8）
- 前端：`xinao-seven/gemine3d-integration` @ `27491c9`（含 F1 填充面、F2 BVH、W4-05 Java 数据源、F3 联动书签）；
  本次工作区 `xinao-seven/gemine3d-w6-e2e`（基于该 HEAD，未改生产代码）
- 后端：`xinao-seven/java-backend-integration` @ `f2f9a2f`（102 测试绿，W6-01 书签 CRUD 已并入；
  本次只构建/运行，未改代码）
- 浏览器：Chrome headless（CDP 真实驱动），窗口 1600×1000
- 业务对象：Java project **7** / model version **7**（12-04 融合包，`READY`，复用既有 Compose 数据卷）
- 自动化脚本：`tools/verify-w6-e2e.mjs`（68 项断言，本次全部 PASS）
- 证据目录：`docs/java-backend/captures/w6-*`

## 0. 结论摘要

| 环节 | 结论 | 关键证据 |
|---|---|---|
| 工程前置 | **通过** | Compose 三容器 healthy；18080 liveness/readiness UP（schema v2）；5174 Vite java 模式；EDITOR 登录 200 |
| 打开 12-04 项目版本 | **通过（Java 侧）** | `/workspace/7`；`source=java, projectId=7, versionId=7`；书签适配器 `mode=java` |
| B—B′ 剖面（Java 数据） | **通过** | 8 对象 / 27 环 / 12800.00 m / `frozen-python-section-v1` / `modelVersionId=7` |
| 拖动端点 | **通过** | 真实鼠标拖动 B 位移 2624.09 m；最终响应端点 = 松手端点；`issued=6 / applied=4 / aborted=2 / dropped=0`；Java 按新线重算 8 对象 / 44 环 |
| 保存书签（Java API） | **通过** | UI 点击“保存”→ `POST …/section-bookmarks` **201**；书签 id **6**；owner=3（EDITOR） |
| 服务端落库 | **通过** | `GET` 列表 200 含 id 6；MySQL `section_bookmarks` 行字段逐项一致（project=7/version=7/RIGHT/40×/真实端点） |
| 恢复书签 | **通过** | UI 点击恢复：端点/保留侧/倍率/图层/相机全部一致（相机最大差 **1.69e-9**），固定版本 7 |
| 刷新/重开项目自动恢复 | **通过** | 整页重载后 `autoRestoredId=6`；同线、同倍率、同图层、同相机；8 对象填充面重建 |
| 跨用户隔离 | **通过** | VIEWER 列表 0 条、读他人书签 404、写书签 403；第二 EDITOR 列表 0 条、GET/PUT 他人书签均 404 |
| ADMIN 审计 | **通过** | ADMIN 列表包含 EDITOR 的 id 6 |

**总体判断**：W6 主链（Java 数据源 → 拖拽联动 → 书签保存 → 落库 → 刷新自动恢复）已真实跑通，
浏览器、Java API、MySQL 三层数据一致；未修改两端生产代码。

## 1. 工程前置与运行方式

### 1.1 依赖与后端

```bash
# Java 工作区（不改代码）
cd C:/Users/xinao/orca/workspaces/GeoMine3D/java-backend-integration/backend-java
docker compose up -d          # 复用既有数据卷（mysql-data / minio-data）
mvn -q -DskipTests package
SERVER_PORT=18080 ADMIN_PASSWORD=****** \
  java -jar target/geomine3d-backend-0.1.0-W1.jar
# ADMIN_PASSWORD 用 backend-java/.env.example 记录的本地开发默认值
```

实测：

| 项 | 结果 |
|---|---|
| MySQL / Redis / MinIO | `healthy`（redis 7.4.12） |
| `GET /actuator/health/liveness` | 200 `{"status":"UP"}` |
| `GET /actuator/health/readiness` | 200；db/redis/objectStore/schema 全 UP；Flyway `schema v2` |
| 数据卷复用 | project 7 `1204-实机-11676`，`activeVersionId=7`；version 7 `READY`，label `hybrid_five_unit_gpr_engineering_20261204` |

账户（运行时数据，通过 ADMIN 接口创建/重置，未改代码）：

| id | username | role | 用途 |
|---:|---|---|---|
| 1 | admin | ADMIN | 建号、审计视角 |
| 2 | viewer-e2e | VIEWER | 403 / 404 越权验证（密码本次重置） |
| 3 | **editor-e2e** | **EDITOR** | **主链浏览器登录账号** |
| 4 | editor2-e2e | EDITOR | 跨用户隔离 |

### 1.2 前端

```bash
cd GeoMine3D
npm ci
npm run dev:java -- --port 5174 --strictPort
```

`GeoMine3D/.env.java.local`（被 `.gitignore` 的 `*.local` 忽略，不提交）：

```ini
VITE_JAVA_PROJECT_ID=7
VITE_JAVA_VERSION_ID=7
VITE_JAVA_USERNAME=editor-e2e
VITE_JAVA_PASSWORD=******
```

Vite 实测 5174 就绪；`POST http://127.0.0.1:5174/java-api/v1/auth/login` 经代理返回 **200**。
本机检查时 **5173 无监听进程**（无需避让；本次前端 5174 的监听进程 PID 13756）。

### 1.3 自动化入口

```bash
node tools/verify-w6-e2e.mjs
# 默认 http://localhost:5174/workspace/7，可用 W6_BASE / W6_PROJECT 覆盖
```

脚本不注入 provider：剖面分析与书签 CRUD 全部打到 18080 的真实 Java 后端；
书签“保存/恢复”通过真实 UI（填写名称 → 点击保存 → 点击列表项恢复）完成。

## 2. 浏览器端到端主链

### 2.1 打开项目版本与数据源

| 断言 | 实测 |
|---|---|
| 远程控制桥 | `window.__geomine` 就绪 |
| 数据源 | `{"source":"java","projectId":"7","versionId":"7","endpoint":"POST /java-api/v1/projects/7/analysis/section"}` |
| 书签存储 | `mode=java`，`storage=Java W6 书签接口`（非 localStorage） |
| 项目版本元数据 | 浏览器 `GET /java-api/v1/projects/7/versions/7` → 200 |

### 2.2 加载 B—B′ 剖面（Java 数据）

| 断言 | 实测 |
|---|---|
| 响应 `modelVersionId` | `7` |
| 算法版本 | `frozen-python-section-v1` |
| 对象 / 环 | **8 / 27** |
| 线长 | **12800.00 m** |
| 三维填充面 | 8 对象重建，A/B 手柄 `handleCount=2` |

### 2.3 拖动端点 B → Java 重算

CDP 派发真实鼠标事件（按下 → 6 步移动 → 松开），拖动距离约 60×25 px。

| 断言 | 实测 |
|---|---|
| 端点 B 位移 | **2624.09 m**（真实工程坐标变化） |
| 最终响应端点 = 松手端点 | 是（1e-6 m 内） |
| 请求流水账 | `issued=6, applied=4, aborted=2, dropped=0`，末次 `reason=drag-end`，Java 延迟约 **184 ms** |
| 拖拽后的线 | A `(37421672.485, 4300144.085)` → B `(37431862.66488696, 4300417.391813767)`，长 **10193.84 m** |
| Java 重算结果 | **8 对象 / 44 环**（任意线环数随交线变化，属正常） |
| 网络取证 | 6 次 `POST /analysis/section`，其中 2 次在浏览器侧被 abort（CDP 记录 `status=null`），末次 200 |

说明：B—B′ 的 27 环是论文基准；拖动后的线是另一条任意线，环数 44 由 Java 实际求交得到，
不是前端缓存或夹具复用。

### 2.4 保存书签（真实 UI + Java API）

保存前把视图调成可复现状态：保留侧 `RIGHT`、竖向倍率 `40×`、相机正对剖面、
`L01` 隐藏、`L02` 透明度 `0.4`、钻孔图层隐藏、边缘线开启。

| 断言 | 实测 |
|---|---|
| 名称输入 + 点击保存 | 通过（`.bookmark-panel` 真实 DOM 操作） |
| HTTP | `POST /java-api/v1/projects/7/section-bookmarks` → **201** |
| 书签 id | **6** |
| `modelVersionId` | **7** |
| 端点 | 与保存时剖面线逐位一致（见 §3.1） |
| `retainedSide` / `displayZScale` | `RIGHT` / `40` |
| 相机 | 工程坐标（x≈3.74e7、z≈1.2e3），非 Three.js 局部小坐标 |
| `layerStates` | 8 条；`L01.visible=false`、`L02.opacity=0.4` |
| 所有者 | `ownerId=3`（editor-e2e） |
| 本地旁路 | `viewState` 记录 `borehole=false`、`showEdges=true`；“最后视图”指针 = 6 |

页面截图：`w6-bookmark-saved-page.png`（三维填充面 + 二维剖面 + 书签面板 JAVA 标记）。

### 2.5 恢复书签

先故意改乱视图（保留侧 LEFT、倍率 20、图层还原、相机换角度），再点击书签列表项恢复。

| 断言 | 实测 |
|---|---|
| 恢复调用 | UI 点击成功，`lastRestoredId=6` |
| 端点 | 与书签一致（B `37431862.66488696, 4300417.391813767`） |
| 保留侧 / 倍率 | `RIGHT` / `40` |
| 对象状态 | `L01=false`、`L02=0.4` |
| 场景图层 | `borehole=false`、`showEdges=true`（来自 viewState 旁路） |
| 固定版本 | `pinnedModelVersionId=7` |
| 填充面 | 8 对象重建 |
| 相机位姿 | 与保存时最大差 **1.69e-9**（世界坐标） |

### 2.6 刷新/重开项目自动恢复

整页 `Page.reload()`（等价关闭后重开 `/workspace/7`）：

| 断言 | 实测 |
|---|---|
| 自动恢复 | `autoRestoredId=6`（localStorage 指针 → `GET` 书签 → 恢复） |
| 端点/保留侧/倍率 | 同书签（任意线 B 坐标逐位一致；`RIGHT`；`40`） |
| 图层状态 | `L01=false`、`L02=0.4`；`borehole=false`、`showEdges=true` |
| 填充面 | 8 对象重建 |
| 相机 | 与保存时最大差 **1.69e-9** |

页面截图：`w6-bookmark-auto-restore-page.png`（书签面板显示 JAVA 标记与“已自动恢复上次视图”）。

## 3. 服务端核验

### 3.1 浏览器保存的完整记录（Java 响应 / 服务端列表一致）

```json
{
  "id": "6",
  "modelVersionId": "7",
  "name": "W6 E2E 书签 2026-12-09T18:24:01",
  "a": { "x": 37421672.485, "y": 4300144.085 },
  "b": { "x": 37431862.66488696, "y": 4300417.391813767 },
  "corridorHalfWidthM": 300.0,
  "retainedSide": "RIGHT",
  "displayZScale": 40.0,
  "camera": {
    "positionM": { "x": 37427119.963423386, "y": 4287139.114510968, "z": 1221.9878906756735 },
    "targetM":   { "x": 37426767.57496583,  "y": 4300280.738412225, "z": 1140.0440756042433 },
    "up": { "x": 0.0, "y": 0.0, "z": 1.0 },
    "zoom": 1.0
  },
  "layerStates": [
    { "objectCode": "L01", "visible": false, "opacity": 1.0 },
    { "objectCode": "L02", "visible": true,  "opacity": 0.4 },
    { "objectCode": "U04F1", "visible": true, "opacity": 1.0 },
    { "objectCode": "U04F2", "visible": true, "opacity": 1.0 },
    { "objectCode": "U04F3", "visible": true, "opacity": 1.0 },
    { "objectCode": "C22",   "visible": true, "opacity": 1.0 },
    { "objectCode": "L06",   "visible": true, "opacity": 1.0 },
    { "objectCode": "L07",   "visible": true, "opacity": 1.0 }
  ],
  "ownerId": "3",
  "updatedAt": "2026-12-09T18:24:08.843268Z"
}
```

`GET /api/v1/projects/7/section-bookmarks`（EDITOR）→ **200**，`data` 含 id 6，
`meta={"page":1,"pageSize":50,"total":1}`；完整响应见
`docs/java-backend/captures/w6-bookmark-list-editor.json`。

### 3.2 MySQL 真实落库

```text
id  project_id  model_version_id  owner_id  retained_side  display_z_scale  corridor_half_width_m
6   7           7                 3         RIGHT          40               300
ax_m=37421672.485  ay_m=4300144.085
bx_m=37431862.66488696  by_m=4300417.391813767
camera_state={"positionM":{...},"targetM":{...},"up":{...},"zoom":1.0}
layer_state=[{"objectCode":"L01","visible":false,"opacity":1.0},{"objectCode":"L02","opacity":0.4,...}]
```

`section_bookmarks` 表直接查询与 API、浏览器三方字段一致，证明记录真实落库，
不是前端内存或 mock。

### 3.3 书签 CRUD 全量（服务端 curl，临时记录 id 7）

| 操作 | HTTP | 结果 |
|---|---:|---|
| `POST` 新建（`retainedSide=LEFT`, 20×） | **201** | id 7，`modelVersionId=7` |
| `PUT` 全量替换（改名、`RIGHT`、30×） | **200** | 返回更新后的 name / `RIGHT` / 30 |
| `GET` 更新后 | **200** | name 已更新，`retainedSide=RIGHT` |
| `DELETE` | **204** | 删除成功 |
| `GET` 删除后 | **404** | `NOT_FOUND` |

完整记录：`docs/java-backend/captures/w6-server-checks.json`。

### 3.4 跨用户隔离与 RBAC（Q08）

| 账号 | 操作 | 实测 |
|---|---|---|
| viewer-e2e（VIEWER） | `GET` 列表 | **200**，`count=0`（看不到 EDITOR 的书签） |
| viewer-e2e | `GET /section-bookmarks/6` | **404** `NOT_FOUND`（不泄露存在性） |
| viewer-e2e | `POST /section-bookmarks` | **403** `FORBIDDEN`（`BOOKMARK_WRITE` 拒绝） |
| editor2-e2e（EDITOR） | `GET` 列表 | **200**，`count=0` |
| editor2-e2e | `GET /section-bookmarks/6` | **404** `NOT_FOUND` |
| editor2-e2e | `PUT /section-bookmarks/6` | **404** `NOT_FOUND`（不能改他人书签） |
| admin（ADMIN） | `GET` 列表 | **200**，`count=1`，含 id 6（审计可读全部） |

## 4. 请求 / 响应摘要

浏览器 CDP 捕获的 `/java-api/` 请求共 17 条（详见 `w6-browser-evidence.json`）：

| 方法 | 状态 | 路径 | 说明 |
|---|---|---:|---|
| POST | 200 | `/auth/login` | EDITOR 登录（密码在证据中已脱敏） |
| GET | 200 | `/projects/7/section-bookmarks` | 列表 |
| GET | 200 | `/projects/7/versions/7` | 版本元数据（READY / 原点 / 倍率） |
| POST | 200 | `/projects/7/analysis/section` | B—B′（12800 m） |
| POST | 200 / null×2 | `/projects/7/analysis/section` | 拖动过程；被 abort 的请求 `status=null` |
| POST | 200 | `/projects/7/analysis/section` | 松手后最终任意线（10193.84 m） |
| POST | **201** | `/projects/7/section-bookmarks` | 保存书签 id 6 |
| GET | 200 | `/projects/7/section-bookmarks` | 保存后刷新列表 |
| POST | 200 | `/projects/7/analysis/section` | 恢复书签时按书签端点重算 |
| POST | 200 | `/auth/login` + `GET` 列表/版本 + `POST` 分析 | 整页重载后的自动恢复 |

保存请求体（节选，真实值）：

```json
{"modelVersionId":"7","name":"W6 E2E 书签 2026-12-09T18:24:01",
 "a":{"x":37421672.485,"y":4300144.085},
 "b":{"x":37431862.66488696,"y":4300417.391813767},
 "corridorHalfWidthM":300,"retainedSide":"RIGHT","displayZScale":40,
 "camera":{...工程坐标位姿...},
 "layerStates":[...8 条...]}
```

## 5. 截图

| 文件 | 内容 |
|---|---|
| `captures/w6-bookmark-saved-page.png` | 保存后整页：三维填充面（正对剖面）、二维剖面、书签面板（JAVA，10193.84 m / 右侧 / 40×） |
| `captures/w6-bookmark-saved-3d.png` | 保存后的三维画布（端点球、剖面片、8 对象填充面） |
| `captures/w6-bookmark-restored-page.png` | 改乱视图后点击恢复的整页结果 |
| `captures/w6-bookmark-restored-3d.png` | 恢复后的三维画布 |
| `captures/w6-bookmark-auto-restore-page.png` | 整页重载后自动恢复：书签面板 + “已自动恢复上次视图” + 二维剖面 |
| `captures/w6-bookmark-auto-restore-3d.png` | 自动恢复后的三维画布 |

数据证据：

| 文件 | 内容 |
|---|---|
| `captures/w6-browser-evidence.json` | 68 项断言结果、书签完整记录、恢复/自动恢复状态、17 条网络请求（登录密码已脱敏） |
| `captures/w6-bookmark-list-editor.json` | EDITOR 的 `GET /section-bookmarks` 原始响应 |
| `captures/w6-server-checks.json` | CRUD 201/200/200/204/404 与 VIEWER/EDITOR2/ADMIN 权限矩阵实测 |
| `captures/w6-e2e-run.txt` | E2E 脚本完整 stdout（68 项 PASS，0 FAIL） |

## 6. 遗留问题与 OPEN QUESTIONS

1. **Python 项目中心与 Java 项目/版本的身份映射（承接 Q-W405-4）**：本次为纯 Java 后端联调，
   `/workspace/7` 的 Python 项目接口不可用，左栏显示 0 资产 / 0 钻孔，页头项目名为兜底文案；
   三维场景只有剖面填充面，没有 12-04 地层 GLB。剖面原点因此走 Java 版本 `originM` 回退
   （`originSource=java`），不是项目 `coordinateOrigin`。书签链路本身不依赖模型加载，
   但“项目中心切到 Java 项目”仍是 W5/W6 产品层待决事项。
2. **`viewState` 旁路不跨设备**：地层/钻孔/井巷显隐、边缘线、剖面开关保存在浏览器
   localStorage（按项目+书签 ID）。Java 契约只有剖面对象 `layerStates`，换设备/换浏览器
   只能恢复契约内字段。是否扩展契约见 F3 OPEN QUESTION 1。
3. **`displayZScale` 语义**：书签保存/恢复的是用户当前倍率 40×；catalog/版本基准为 20×。
   本次按 F3 现实现取证，仍需业主确认“恢复用户倍率”还是“只记录基准 20”。
4. **错误响应重复 `X-Trace-Id` 头**：404/403 等错误响应实际返回两个同名 `X-Trace-Id`
   （同一值），例如：
   ```text
   HTTP/1.1 404
   X-Trace-Id: 4473d827f6e249fda457630bb227341c
   X-Trace-Id: 4473d827f6e249fda457630bb227341c
   ```
   响应体验证仍正常、traceId 可用于日志检索，但不符合“单值响应头”惯例；疑似过滤器与
   异常处理器各写一次。本次未改后端代码，建议后端确认后去重。
5. **书签列表分页与 UI**：适配器 `list()` 未传分页参数，服务端默认 `pageSize=50`；
   书签超过 50 条时 UI 只能看到第一页，且没有分页控件。属前端小缺口，不影响本次主链。
6. **开发凭据打包（承接 Q-W405-3）**：EDITOR 用户名/密码经 Vite 环境变量进入开发产物，
   仅用于本机联调；生产应改为登录态/网关注入 Bearer。
7. **5173 占用进程**：本次检查时 **5173 无监听进程**（`Get-NetTCPConnection -LocalPort 5173`
   为空），因此没有可报告的 PID；前端按任务要求跑在 **5174**（监听 PID 13756，未杀任何进程）。
8. **拖拽后的环数变化**：B—B′ 为 27 环；拖动后的任意线为 44 环（对象数仍为 8）。
   这是 Java 按新线重新求交的正常结果，不是缓存或数据源切换失败。

## 7. 复跑清单

```bash
# 1) 依赖 + Java 后端（不改代码）
cd C:/Users/xinao/orca/workspaces/GeoMine3D/java-backend-integration/backend-java
docker compose up -d
mvn -q -DskipTests package
SERVER_PORT=18080 ADMIN_PASSWORD=****** \
  java -jar target/geomine3d-backend-0.1.0-W1.jar

# 2) EDITOR 账号（首次）：ADMIN 登录后 POST /api/v1/users
#    {"username":"editor-e2e","password":"******","role":"EDITOR"}
#    浏览器登录账号写在 GeoMine3D/.env.java.local（被 gitignore）

# 3) 前端 java 模式（避开 5173）
cd C:/Users/xinao/orca/workspaces/GeoMine3D/gemine3d-w6-e2e/GeoMine3D
npm ci
npm run dev:java -- --port 5174 --strictPort

# 4) E2E 取证（另开终端；脚本会自建书签并做服务端 CRUD/RBAC 校验）
cd C:/Users/xinao/orca/workspaces/GeoMine3D/gemine3d-w6-e2e
node tools/verify-w6-e2e.mjs
```

脚本每次运行会创建一个新书签（名称含时间戳），并在 `docs/java-backend/captures/` 覆盖
同名截图与证据 JSON；如需保持数据库干净，可在取证后用 EDITOR 账号删除旧书签。
