# 二期 V02 真机端到端验收证据（xlsx 上传 → 建模 → 导入 → 新 UI 可视化）

> **修复后续（2026-12-10）**：本文记录的是修复前基线。P1-1（margin 默认值）、
> P1-3（xlsx 浮点负顶深）、P2-4（externalCorrections 标注）、P2-5（SSE message）、
> P2-7（导入失败归因）与 P3-10（xlsx 前端上传）已在
> `xinao-seven/gemine3d-v02-fixes` 修复并复验；修复清单、测试与复跑证据见
> [V02_FIXES.md](V02_FIXES.md)。本文的失败数字保留作对照，不再代表当前 HEAD。

> 验收日期：2026-12-10（UTC+8）
> 工作区：`C:\Users\xinao\orca\workspaces\GeoMine3D\gemine3d-v02-e2e`
> 代码基线：`xinao-seven/gemine3d-v02-e2e`，自 `xinao-seven/gemine3d-phase2-delivery` 的 `42cc6ae` 切出
> 建模镜像：`geomine3d/modeling-engine:0.1.1`（本机已有）
> 纪律：**未修改任何生产代码**；只新增验收脚本 `tools/v02/`、证据目录 `docs/v02-captures/` 和本文档。

---

## 0. 结论摘要

| 项 | 结果 |
|---|---|
| 主链（前端 CSV 双表 → 建模 → 导入 → READY → 发布 → 总览/工作台） | **通过**。任务 #12 成功；版本 v1 已发布为活动版本；引擎 59.91 s；72 个产物文件 |
| SSE 六阶段与进度 | **通过**。SSE 已连接；阶段轨迹 12 条记录，最终时间线六段全部完成 |
| 总览大屏 | **通过**。8 个对象 / 8 层 / 182 孔 / 765 段；3D 舞台与两张 ECharts 均渲染 |
| 工作台（剖面 / 虚拟孔） | **通过**。8/8 分层加载；剖面 8 对象 / 31 环；虚拟孔 煤3-1顶 104.83 m，最近邻孔 J707（186.95 m） |
| 失败矩阵 ① 错列名 → 422 + 逐行诊断定位 | **通过**。API 422 `COLUMN_MISSING`；UI 行级 422 + 诊断行 + 定位横幅 |
| 失败矩阵 ② gridSpacing=400 → thesisProfile=false | **通过**。产物 `thesisProfile=false`，偏离项 `gridSpacing=400（论文 200）`；UI 提前显示“非论文口径” |
| 失败矩阵 ③ externalCorrections=off → 标注未启用 | **部分通过**。`thesisProfile=false` + `catalog.notes` 标注“未启用外部修正”；但结构化 `note` 字段仍写“外部修正已启用”（见 P2-4） |
| xlsx 直传 | **API 通过，UI 待小修合并后复验**。当前 HEAD 前端仍只收 `.csv`（已知限制 #9）；`gemine3d-phase2-fixes` 的 `d93e56f` 已补 xlsx，合并后需复验 UI 上传 |
| 自动化断言 | **73/73 通过**（main 17、paper 12、grid400 12、nocorr 12、xlsx 11、badheaders 8、views 1） |

**重要发现（P1）**：前端/后端的默认 `margin=200` 与引擎论文口径 `margin=0` 相反，
“默认参数 + UI 论文口径徽标”实际产出 `thesisProfile=false`；反向把 `margin` 改成 0 时，
UI 又显示“非论文口径”而产物是 `thesisProfile=true`。默认口径与徽标必须统一后再作为论文证据。

---

## 1. 环境与启动

### 1.1 依赖（独立 Compose 项目，避开其它工作区）

```bash
cd backend-java
GEOMINE_PREFIX=geomine3d-v02 MYSQL_PORT=13306 REDIS_PORT=16379 \
MINIO_PORT=19000 MINIO_CONSOLE_PORT=19001 \
docker compose -p v02-e2e up -d
```

容器：`geomine3d-v02-{mysql,redis,minio}`，三个均 healthy；MySQL 13306、Redis 16379、MinIO 19000/19001。

### 1.2 后端（宿主机进程，Docker socket 直用，避开 DooD）

```bash
cd backend-java
DB_URL='jdbc:mysql://127.0.0.1:13306/geomine3d?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&allowPublicKeyRetrieval=true&useSSL=false' \
REDIS_HOST=127.0.0.1 REDIS_PORT=16379 \
MINIO_ENDPOINT=http://127.0.0.1:19000 \
SERVER_PORT=18080 \
MODELING_IMAGE=geomine3d/modeling-engine:0.1.1 \
MODELING_KEEP_WORK=true \
MODELING_WORK_ROOT='C:/Users/xinao/AppData/Local/Temp/v02-modeling-work' \
mvn -B spring-boot:run
```

- `/actuator/health/readiness` 200，schema v3（Flyway V1→V3），MinIO 桶自动创建。
- 初始管理员 `admin` / `Admin@12345`（本地测试库）。
- `MODELING_KEEP_WORK=true` 仅用于取证：保留每个任务的 `task/`、`out/engine/manifest.json`、`out/*/catalog.json`。

### 1.3 前端（java 模式）

```bash
cd GeoMine3D
npm ci
# .env.java.local（*.local 不入库）
#   VITE_JAVA_PASSWORD=Admin@12345
#   VITE_JAVA_PROJECT_ID=
#   VITE_JAVA_VERSION_ID=
npm run dev:java -- --port 5185 --strictPort
```

`/java-api` 代理到 `http://127.0.0.1:18080`；浏览器取证用 Chrome headless + CDP 9381。

### 1.4 项目

- 项目 **`project 2`**：`V02 真机验收 2026-12-10`，CRS `CGCS2000_GK_37`。
- 没有 Java 项目创建 UI，项目通过 `POST /api/v1/projects` 建立；`crsKey` 必须是
  `CGCS2000_GK_37 / CGCS2000 / Gauss-Kruger / GK37` 等别名，`EPSG:4544` 会在提交建模时被
  `CRS_UNSUPPORTED` 拒绝（已归档的 project 1 即此情况）。

---

## 2. 验收数据与两次“数据落地”说明

### 2.1 任务给出的真实“标准建模表”不能直接跑通 B 管线（P1-2）

来源（E: 盘，与 M01 文档一致）：

- 位置表：`E:/thesis/data/project_data/location/钻孔位置.xlsx`，210 孔，表头 `钻孔名称,y,x,z`。
- 层段表：`E:/thesis/data/project_data/merge/J301-J1309钻孔地层统计_merged_standardized.xlsx`
  的「标准建模表」，784 行 / 79 孔 / 10 种地层，表头 `钻孔名称,地层名称,深度,厚度`。
- 转换脚本：`tools/v02/prepare-inputs.py`（`深度=层底`、`top=深度-厚度`）。

实际运行时暴露两类数据问题：

1. **3 个孤儿孔**：层段表含 `J410 / J706-1 / J706-2`，位置表没有；M01 正确返回 422
   `STRATA_HOLE_WITHOUT_LOCATION`（strataFile 第 372/682/689 行）。剔除这 3 孔后（760 行）M01 通过。
2. **界面缺失**：该表只有 `煤3-1`，没有 B 管线固定要求的 `煤2-2`（顶/底），也没有
   `煤3-1底`；引擎在 `PREPARING_INPUT` 阶段以 `CONTROLS_OBSERVED` 拒绝：
   “以下界面实测控制点少于 2 个，B 管线无法拟合: 局部煤2-2顶、局部煤2-2底、煤3-1底”。

证据：`docs/v02-captures/raw-standard-table-failure.json`（任务 #1，失败于 14%）；
`logSummary` 中 `observed_counts = {0:76,1:76,2:76,4:0,5:0,9:76,10:0}`。

> 这不是 M01 的问题：M01 对双表只做规范化与逐行校验；问题在 M03 直接由双表推导
> `interface_controls`，且任务 API 没有传 `layer_mapping.json` 的通道。详见 P1-2。

### 2.2 成功链改用仓库内 12-04 冻结双表（可建模口径）

`modeling-engine/examples/input` 是论文 B 管线的 182 孔冻结双表（真实锦界数据），
包含 `煤2-2 / 煤3-1顶 / 煤3-1底 / 风积砂 / 土层`。

`tools/v02/prepare-canonical.py` 只做一处模式适配：把单行 `煤2-2` 拆成
**`煤2-2顶` 与 `煤2-2底`**（同一物理层段的顶、底界面），以匹配 M03 未传
`layer_mapping.json` 时的 `DEFAULT_ALIASES`。输出：

- `location.csv`：182 孔，`borehole_id,x,y,z`
- `strata.csv`：765 段（734 行 + 31 个煤2-2 行拆成 62 行）
- `location.xlsx`：中文表头 `钻孔名称,y,x,z`（标题行下移，验证表头偏移）
- `strata.xlsx`：中文表头 `钻孔名称,地层名称,深度,厚度`（`深度=层底`、`厚度=层厚`）

输出目录默认 `%TEMP%/v02-e2e-inputs/valid/`，`meta.json` 记录来源与变换。

> **这是验收链路的已知取舍**：任务书给的 E: 标准表无法完成 B 管线建模；
> 成功链使用仓库内 12-04 冻结双表。若业主坚持使用 E: 表，需要先在 M03 增加
> `layer_mapping.json` 通道或把标准表补齐 7 个界面。

---

## 3. 主链实跑（默认参数）

### 3.1 步骤

1. 项目中心 `/projects`：Java 卡显示 `project 2`，进入建模任务。
2. 建模页 `/projects/2/modeling`：
   - 拖放 `location.csv`（182 孔）与 `strata.csv`（765 段）；
   - 前端表头预校验通过；
   - 默认参数：`gridSpacing=200 / margin=200 / pinchThreshold=0.15 / displayScale=20 / externalCorrections=on`；
   - 参数面板显示“论文口径”。
3. 提交 → 上传 → SSE 六阶段 → 成功 → 打开版本 → 发布 → 总览 → 工作台。
4. 在总览确认 KPI / 3D / ECharts；在工作台逐个加载 8 个分层，执行剖面与虚拟孔。

### 3.2 实际数字

| 指标 | 值 |
|---|---|
| 任务 | `#12`（同输入同参数此前由 #3 首次成功） |
| 版本 | `v1`，`READY`，发布后为 `ACTIVE` 活动版本 |
| 版本复用 | `versionReused=true`（同产物哈希内容寻址复用；引擎仍真实重跑） |
| 引擎耗时 | **59.91 s** |
| 产物文件数 | **72** |
| 网格 | **4489 节点 / 8712 三角形**，`source=generated`，`caliber=custom`，`margin=200`，半宽 6600 m |
| 钻孔 / 层段 | **182 孔 / 765 段** |
| 诊断 | **954 WARNING / 0 ERROR**（零厚标记层、自动推导孔深、无层段孔） |
| 产物 thesisProfile | **false**，偏离项 `margin=200（论文 0）` |
| 总览 KPI | 地质对象 **8**、地层单元 **8**、实测钻孔 **182**、钻孔层段 **765** |
| 总览资产 | 8/8 render GLB 已渲染；两张 ECharts 均出图 |
| 工作台 | 8/8 分层“已加载”；场景对象 8 |
| 剖面 | **8 对象 / 31 环**；分层三角形数 459,617 / 244,167 / 329,154 / 158,092 / 173,157 / 8,109 / 210,870 / 116,480 |
| 虚拟孔 | 关键层 `煤3-1顶` 104.83 m；样本 8、贡献邻孔 8；最近 J707 186.95 m；来源可追溯到 `strata:J707:3` 与 `location:J707` |

### 3.3 六阶段轨迹（SSE）

`docs/v02-captures/main-stages.json` 记录 12 条阶段/进度变化：

```
RUNNING  MODELING          5%   → 14% → 21% → 24% → 65% → 77% → 83% → 87%
RUNNING  SUCCESS          89%   ← 引擎内部 SUCCESS
RUNNING  PREPARING_PACKAGE 90%
RUNNING  IMPORTING        96%
SUCCEEDED SUCCESS        100%   建模完成，已生成 READY 版本
```

最终时间线（`stage-timeline`）六段全部完成：排队 → 校验输入 → 引擎建模 → 准备打包 → 导入版本 → 完成。
SSE 状态为“SSE 已连接”。

> 注意 89% 的瞬时阶段顺序异常（P2-6）：引擎 SUCCESS 先被映射为“完成”，随后才出现
> 准备打包/导入。最终时间线正常，但实时 chip 会“先完成再回退”。

### 3.4 证据

| 内容 | 路径 |
|---|---|
| 项目中心 Java 卡 | `docs/v02-captures/main-project-center.png` |
| 默认参数 / 论文口径徽标 | `docs/v02-captures/main-params.png` |
| 双表校验通过 / 提交前 | `docs/v02-captures/main-upload-ready.png` |
| 成功态 / 六段时间线 / 版本 | `docs/v02-captures/main-success.png` |
| 阶段轨迹 | `docs/v02-captures/main-stages.json` |
| 任务详情 | `docs/v02-captures/main-task-detail.json` |
| 发布响应 | `docs/v02-captures/publish-response.json` |
| 总览（v1） | `docs/v02-captures/overview-v1.png` |
| 总览 KPI/图表数据 | `docs/v02-captures/overview-evidence.json` |
| 工作台 8/8 加载 | `docs/v02-captures/workspace-layers-loaded.png` |
| 剖面 8 对象 / 31 环 | `docs/v02-captures/workspace-section.png` |
| 虚拟孔 | `docs/v02-captures/workspace-virtual-hole.png` |
| 工作台证据 JSON | `workspace-evidence.json` / `workspace-section-evidence.json` / `workspace-virtual-evidence.json` |

---

## 4. 失败矩阵抽查

### 4.1 ① 错列名表格 → 422 + 逐行诊断定位

| 检查 | 结果 |
|---|---|
| API：`wrong_name,x,y,z` 的 xlsx 位置表 | **422**，`code=MODELING_INPUT_INVALID`；明细 `field=borehole_id, path=locationFile#L1, reason=COLUMN_MISSING` |
| UI：表头正确但层段引用不存在孔 `NO_SUCH_HOLE` | **422**，1 个错误；右侧诊断表 1 行；点击诊断行出现“诊断定位：strataFile · 第 3 行” |
| 前端表头预校验 | 缺列会在上传卡即时拦截并禁用提交（不伪造 422） |

证据：`docs/v02-captures/bad-header-response.json`、`bad-row-ui.json`、`bad-row-diagnostics.png`；
自动化 `report-badheaders.json` **8/8**。

> 说明：错误列名在 UI 被前端预校验提前拦截，不会到达后端；要验证服务端 422 需走 API。
> 行级错误（引用不存在孔）可以通过前端，由 M01 返回 422 并逐行定位。

### 4.2 ② gridSpacing=400 → thesisProfile=false + 界面“非论文口径”

- 参数：`gridSpacing=400`，`margin=0`（隔离变量；默认 margin=200 本身已导致 false，见 P1-1），其余默认。
- 任务 `#5` / 版本 `v3`：**18.46 s**，**1089 节点 / 2048 三角形**，半宽 6400 m。
- 产物 manifest：`thesisProfile=false`，`thesisProfileDeviations=["gridSpacing=400（论文 200）"]`。
- UI 在提交前即显示“非论文口径”，提示“参数已偏离默认口径：gridSpacing”。

证据：`docs/v02-captures/grid400-params.png`、`grid400-upload-ready.png`、`grid400-success.png`、
`grid400-engine-manifest.json`；自动化 **12/12**。

### 4.3 ③ externalCorrections=off → 产物“未启用外部修正”

- 参数：`externalCorrections=off`，`margin=0`，其余默认。
- 任务 `#6` / 版本 `v4`：**54.46 s**，4225 节点 / 8192 三角形。
- manifest：`thesisProfile=false`，偏离项 `externalCorrections=off（论文 on）`；
  `externalCorrection.enabled=false, state=off, terrain=false, road=false`。
- `catalog.notes` 有正确文案：“未启用外部修正：本次为钻孔插值 + 煤 2-2 锥形收敛 + 保序口径。”
- **但** `manifest.externalCorrection.note` 与 `catalog.external_correction.note` 仍写
  “外部修正已启用”，与 `enabled=false` 矛盾（P2-4）。

证据：`docs/v02-captures/nocorr-annotations.json`、`nocorr-params.png`、`nocorr-success.png`；
自动化 **12/12**。

---

## 5. xlsx 直传

### 5.1 当前 HEAD 的 UI 仍只收 CSV（已知限制 #9）

拖放 `.xlsx` 到建模页上传卡，前端立即提示：

> 只接受 .csv 文件；旧 .xlsx 方言需先转换为 borehole-csv/v1

截图：`docs/v02-captures/xlsx-ui-rejected.png`。

协调者说明：`gemine3d-phase2-fixes` 的 `d93e56f` 已补 `.xlsx` 支持。**本项待该小修合并后复验 UI 上传**，
本文档的 xlsx 结论只覆盖 API 直传。

### 5.2 API 直传 xlsx：成功（论文口径）

- 输入：`valid/location.xlsx`（中文表头 + 标题行下移）与 `valid/strata.xlsx`
  （`深度=层底`、`厚度=层厚`，M01 自动识别 `bottom_thickness` 并给出 `DEPTH_DIALECT_INFERRED` 告警）。
- 任务 `#9` / 版本 `v5`：**56.36 s**，**72** 个产物文件，4225 节点 / 8192 三角形，
  `thesisProfile=true`、无偏离项；`versionReused=true`（与 #8 产物一致）。
- 总览同样显示 8/8/182/765，3D 与 ECharts 正常。

### 5.3 xlsx 舍入误差导致导入失败（P1-3）

第一次 xlsx 直传（任务 `#7`）：

- 生成 xlsx 时把 `厚度` 四舍五入到 6 位小数，M01 计算 `top = 深度 - 厚度` 得到
  `top = -1.9539925233402755E-14`。
- 引擎本身成功（56.1 s、72 文件、`thesisProfile=true`），但 W2 导入在 91% 拒绝：
  `DEPTH_RANGE_INVALID`，`0 <= top <= bottom <= 82.79999999999995`，实际 `top=-1.95e-14`。
- 任务最终 `FAILED`，前端把失败画在“引擎建模”段（实际失败在导入段，见 P2-7）。

改用不四舍五入的 `厚度 = 底深 - 顶深` 后，任务 `#9` 成功。
这说明真实业务表若对厚度做十进制舍入，可能在完整跑完引擎后才在导入阶段失败。
建议 M01 在 `top` 接近 0（如 `|top| < 1e-9`）时钳制为 0，或在导入校验使用容差。

证据：`docs/v02-captures/xlsx-rounding-failure.json`（任务 #7 详情）；
`xlsx-submit-response.json`、`xlsx-task-detail.json`（任务 #9 成功）；自动化 **11/11**。

---

## 6. 问题清单（按严重度）

### P1-1 默认 `margin=200` 与引擎论文口径 `margin=0` 相反，UI 徽标误导

- **现象**：
  - 前端 `MODELING_DEFAULT_PARAMETERS.margin=200`，Java `ModelingParameters.DEFAULT_MARGIN=200`，
    参数面板文案写“与论文 12-04 交付默认值一致（200 / 200 / 0.15 / 20 / on）”。
  - 引擎 `DEFAULT_MARGIN_M=0.0`，`profile.py` 明确 `margin != 0 → thesisProfile=false`。
  - 主链默认参数（任务 #12）产物：`thesisProfile=false`，偏离 `margin=200（论文 0）`，
    网格 `generated/custom` 4489 节点（论文口径应为冻结 `mesh_support.npz` 4225 节点）。
  - 反向把 margin 改成 0（任务 #10）：产物 `thesisProfile=true`，但 UI 徽标显示“非论文口径”。
- **影响**：默认提交不是论文口径；界面“论文口径”徽标与产物 provenance 相反，论文截图/证据链不可信。
- **证据**：`main-params.png`（论文口径）、`paper-params.png`（非论文口径）、
  `workdir-results.json`（任务 12 与 10 的 manifest）、`paper-engine-manifest.json`。
- **建议**：统一 `margin` 默认值为 0（前端、Java、文案），或明确“200 是 UI 外扩语义，
  传给引擎前减去 200”；`isThesisProfile` 应读取引擎 manifest 的 `thesisProfile`，而不是比较前端默认值。

### P1-2 “标准建模表”缺少 B 管线固定界面，且 M03 没有 `layer_mapping` 通道

- **现象**：E: 的 784 行标准表只有 10 种地层（含 `煤3-1`），没有 `煤2-2`、`煤3-1顶/底`；
  引擎在 `PREPARING_INPUT` 以 `CONTROLS_OBSERVED` 拒绝（界面 4/5/10 控制点 < 2）。
  该表还有 3 个孤儿孔（J410/J706-1/J706-2），M01 以 422 正确拦截。
- **影响**：任务书指定的“真实标准建模表”不能完成建模；成功链必须改用仓库内 12-04 冻结双表
  并拆分煤2-2。若换矿/换表，M03 目前没有 `layer_mapping.json` 上传或映射配置通道。
- **证据**：`raw-standard-table-failure.json`（任务 #1，`observed_counts`）。
- **建议**：M03 增加 `layer_mapping.json` 输入（或项目级地层映射配置）；
  或在 M01 文档中明确“标准建模表 ≠ B 管线可建模双表”，避免验收误用。

### P1-3 xlsx `bottom_thickness` 浮点负顶深导致导入失败

- **现象**：厚度十进制舍入后 `top = 深度 - 厚度 = -1.95e-14`；引擎成功，W2 导入以
  `DEPTH_RANGE_INVALID` 拒绝（任务 #7，91%）。
- **影响**：真实 xlsx 表常见 1–2 位小数厚度；若首层顶深为 0，可能产生极小负值，
  在 56 s 引擎跑完后才失败，且前端把失败归到“引擎建模”。
- **证据**：`xlsx-rounding-failure.json`；`xlsx-ui-rejected.png`（失败在 91%，
  时间线高亮“引擎建模”）。
- **建议**：M01 对 `|top| < 1e-9` 钳制为 0；导入校验使用 `1e-9` 容差；失败时把
  `stage` 保留为 `IMPORTING`，不要统一映射为 `MODELING`。

### P2-4 `externalCorrections=off` 的结构化 `note` 仍写“外部修正已启用”

- **现象**：`manifest.externalCorrection.note` 与 `catalog.external_correction.note`
  在 `enabled=false / state=off` 时仍为“外部修正已启用”；只有 `catalog.notes[]`
  与 `manifest.thesisProfileDeviations` 正确表达“未启用”。
- **影响**：机器可读 provenance 与实际状态矛盾；下游按 `note` 生成图注会写错。
- **证据**：`nocorr-annotations.json`。
- **建议**：`report.py` 写结构化块时复用 gate 的 `note`（off → “未启用外部修正”）。

### P2-5 SSE 只更新 stage/progress，不更新 message

- **现象**：`modelingStore.mergeEvent()` 合并 `status/stage/progress` 等字段，但没有 `message`；
  整个 60 s 运行中卡片始终显示初始“已登记，等待执行”或“已认领，准备任务目录”。
- **影响**：引擎子阶段（插值/导出/核验）的文字进度丢失；用户只能看百分比。
- **证据**：`main-stages.json`、`xlsx-stages.json`（message 恒定）。
- **建议**：`mergeEvent` 增加 `message: event.message ?? current.message`，确认事件 DTO 已带 message。

### P2-6 瞬时阶段顺序异常：89% 先显示“完成”，再回到准备打包/导入

- **现象**：引擎在 89% 发出 `stage=SUCCESS`；`toDisplayStage()` 把 `SUCCESS` 直接映射为
  显示阶段 `SUCCESS`，于是阶段 chip 显示 `SUCCESS`、六段时间线把第 6 段“完成”点亮，
  随后后端继续 `PREPARING_PACKAGE`（90%）、`IMPORTING`（96%），再真正 `SUCCEEDED`。
- **影响**：实时进度出现“完成→准备打包→导入→完成”的倒退；虽最终时间线正确，但演示观感差。
- **证据**：`main-stages.json`（SUCCESS 89% 早于 PREPARING_PACKAGE/IMPORTING）。
- **建议**：只在 `status === 'SUCCEEDED'` 时映射 `SUCCESS`；引擎的 `SUCCESS` 仍归入 `MODELING`。

### P2-7 导入失败被归因为“引擎建模”失败

- **现象**：任务 #7 在 `IMPORTING`（91%）因 `DEPTH_RANGE_INVALID` 失败，
  `stage=FAILED`；`toDisplayStage()` 把未知/FAILED 一律归入 `MODELING`，
  时间线高亮“引擎建模”，与日志中引擎已成功矛盾。
- **证据**：`xlsx-ui-rejected.png`、`xlsx-rounding-failure.json`。
- **建议**：失败时保留最后已知业务阶段（后端可在 `errorCode`/`stage` 中写 `IMPORTING_FAILED`），
  前端按前缀映射。

### P3-8 镜像标签与引擎自报版本不一致

- `geomine3d/modeling-engine:0.1.1` 的 `result.json` 中 `engineVersion=0.1.0`；
  `engineProfile.image` 记录 `:0.1.1`，但 `engineVersion` 记录 0.1.0。
- 影响 provenance 追溯歧义。证据：`workdir-results.json`。
- 建议：镜像构建时写入实际版本，或 README 说明 0.1.1 镜像内仍报 0.1.0 的原因。

### P3-9 没有 Java 项目创建 UI；`crsKey` 取值刚性

- 项目中心只能浏览 Java 项目，创建需走 API；`EPSG:4544` 提交建模会被
  `CRS_UNSUPPORTED` 拒绝，必须使用 `CGCS2000_GK_37` 等别名。
- 建议：项目中心补 Java 项目创建/CRS 选择，或在 CRS 输入上给出可选值。

### P3-10 前端 xlsx 上传待小修合并后复验

- 当前 HEAD 仍只收 `.csv`；`gemine3d-phase2-fixes@d93e56f` 已补 `.xlsx`。
- 合并后需复跑：拖放双 xlsx → 表头预校验 → 提交 → 六阶段 → READY。
  API 侧的 xlsx/M01/引擎/导入已在本轮验证通过（任务 #9）。

---

## 7. 其它观察（非缺陷）

- 954 条 WARNING 不是错误：来源表的煤界面用零厚“标记层”表达、位置表未给孔深（M01 自动推导）、
  182 孔中只有 76 孔有层段。所有运行均为 0 ERROR。
- 虚拟孔 `煤3-1顶/底` 厚度 0.00 是该双表模式的语义（顶/底为两个零厚标记界面），
  煤2-2 显示 0.97 m；若要展示煤3-1厚度，应在数据侧提供真实煤层的顶/底区间，而不是零厚标记。
- 发布接口对“已是当前生效版本”返回 409 `CONFLICT`（消息明确）；验收脚本已按幂等成功处理。
- M05 内容寻址复用工作正常：同输入同参数重跑仍真实执行引擎，产物一致时复用 READY 版本
  （#12→v1、#9→v5，`versionReused=true`）。

---

## 8. 证据文件索引

| 文件 | 说明 |
|---|---|
| `docs/v02-captures/report-*.json` | 7 个场景的断言明细（73/73） |
| `docs/v02-captures/main-*.json` | 主链任务详情、阶段轨迹、阶段顺序 |
| `docs/v02-captures/paper-*.json` | margin=0 论文口径对照（thesisProfile=true） |
| `docs/v02-captures/grid400-*.json` | gridSpacing=400 失败矩阵 |
| `docs/v02-captures/nocorr-*.json` | externalCorrections=off 失败矩阵与标注 |
| `docs/v02-captures/xlsx-*.json` | xlsx API 成功 / 舍入失败 / UI 拦截 |
| `docs/v02-captures/raw-standard-table-failure.json` | E: 标准表 CONTROLS_OBSERVED |
| `docs/v02-captures/workdir-results.json` | 各任务的引擎 manifest 摘要（keep-work） |
| `docs/v02-captures/tasks-and-versions.json` | 12 个任务、5 个 READY 版本清单 |
| `docs/v02-captures/*.png` | 27 张截图（项目中心、参数、上传、成功、总览、工作台、剖面、虚拟孔、失败矩阵） |

---

## 9. 复跑命令

```bash
# 1. 依赖与后端（见 §1.1/§1.2），前端 npm run dev:java -- --port 5185

# 2. 生成输入
python -I tools/v02/prepare-inputs.py     # E: 标准表 → CSV（含孤儿孔/清洗版）
python -I tools/v02/prepare-canonical.py  # 12-04 冻结双表 → 可建模 CSV/xlsx

# 3. 场景（每个场景独立启动 Chrome headless，串行执行）
node tools/v02/e2e.mjs main        # 主链：CSV 双表 → 六阶段 → 发布 → 总览/工作台
node tools/v02/e2e.mjs views       # 工作台 8/8 加载 + 剖面 + 虚拟孔
node tools/v02/e2e.mjs badheaders  # ① 422 / 逐行诊断定位
node tools/v02/e2e.mjs grid400     # ② gridSpacing=400 → thesisProfile=false
node tools/v02/e2e.mjs nocorr      # ③ externalCorrections=off
node tools/v02/e2e.mjs paper       # 对照：margin=0 → thesisProfile=true
node tools/v02/e2e.mjs xlsx        # xlsx UI 拦截 + API 直传成功
node tools/v02/e2e.mjs overview    # 补拍指定版本总览
```

环境变量：`V02_BASE`（默认 `http://localhost:5185`）、`V02_API`（默认 `http://127.0.0.1:18080/api/v1`）、
`V02_PROJECT_ID`（默认 `2`）、`V02_CDP_PORT`（默认 `9381`）、`V02_INPUT_DIR`、`V02_WORK_ROOT`。

---

## 10. 验收结论

- **可交付**：CSV 双表主链、SSE、READY 版本、发布、总览大屏、工作台剖面/虚拟孔全部真机跑通，
  证据与数字可复核。
- **需修复后再作为论文证据**：默认 `margin` 与论文口径冲突（P1-1）；E: 标准表不可建模（P1-2）；
  xlsx 厚度舍入导致导入失败（P1-3）。
- **需小修合并后复验**：U04 前端 `.xlsx` 上传（P3-10）。
- **建议优先修**：P1-1、P1-3、P2-4、P2-5、P2-7；其余可在三期收口。
