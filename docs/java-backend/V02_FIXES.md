# V02 问题修复与最终复验（2026-12-10）

> 基线：`xinao-seven/gemine3d-phase2-delivery@42cc6ae`
> 工作区：`gemine3d-v02-fixes`（git worktree）
> 合并：`xinao-seven/gemine3d-phase2-fixes`（`d93e56f` xlsx 前端上传、`abee63c` 分析缓存 v2）
> 与 `xinao-seven/gemine3d-v02-e2e`（`2245620` V02 真机证据）
> 修复前问题清单：[V02_E2E_EVIDENCE.md](V02_E2E_EVIDENCE.md) §6

本文只记录本轮实际修改、测试与复跑结果；未 push。

---

## 0. 结论

| 项 | 修复前 | 修复后 |
|---|---|---|
| 默认参数（UI 默认提交） | `margin=200` → `thesisProfile=false`，UI 仍显示“论文口径” | `margin=0` → `thesisProfile=true`，UI 与产物一致 |
| xlsx 厚度舍入负顶深 | 引擎成功后 W2 导入 `DEPTH_RANGE_INVALID`，任务失败 | M01 按 0 钳制并告警，导入成功（67 条告警，0 错误） |
| `externalCorrections=off` 结构化 note | 误写“外部修正已启用” | `note=未启用外部修正`，`checked=false` |
| SSE `message` | 整个运行期停在初始文案 | 随引擎/导入阶段实时更新（xlsx 场景捕获 17 条不同文案） |
| 导入失败归因 | 一律显示“引擎建模” | 保留最后阶段：`IMPORTING_FAILED` / `MODELING_FAILED` / `VALIDATING_INPUT_FAILED` |
| xlsx 前端上传 | 前端只收 `.csv` | `.csv` + `.xlsx` 全链通过（`.xls/.xlsm` 本地拒绝） |

---

## 1. P1-1 统一 `margin=0` 论文口径

### 修改

| 层 | 文件 | 内容 |
|---|---|---|
| 引擎参数 | `modeling-engine/gpr_engine/config.py` | 原本已是 `DEFAULT_MARGIN_M=0.0`，未改 |
| Java 参数/M03 映射 | `backend-java/.../modeling/ModelingParameters.java` | `DEFAULT_MARGIN=0.0d`；`defaults()` / `fromMap()` / `toMap()` 统一写 0；M03 执行器用 `task.parameters().toMap()` 生成 `params.json`，因此默认请求即写 0 |
| U04 面板 | `GeoMine3D/src/types/modeling.ts` | `MODELING_DEFAULT_PARAMETERS.margin = 0` |
| 面板文案 | `GeoMine3D/src/components/modeling/ParameterPanel.vue` | “论文 12-04 默认值（200 / 0 / 0.15 / 20 / on）” |

`isThesisProfile()` 仍按“四个几何参数 + externalCorrections 全部等于默认值”判定；
默认值改为 0 后 UI 徽标与引擎 manifest 的 `thesisProfile` 一致。非 0 时
`deviatedFields()` 会列出 `margin`，面板显示“非论文口径”。

### 测试

- 新增 `ModelingParametersTest`（3 项）：默认值、缺省字段回退 0、显式 200 仍允许但非默认。
- 真机：
  - `main`：默认参数 → 引擎 `thesisProfile=true`、`deviations=[]`、4225 节点（论文冻结网格）。
  - `margin200`：UI 即时显示“非论文口径”，产物 `thesisProfile=false`，偏离项
    `margin=200（论文 0）`。

---

## 2. P1-3 xlsx 浮点舍入负顶深

### 修改

| 文件 | 内容 |
|---|---|
| `ModelingContract.java` | 新增 `DEPTH_ROUNDING_EPSILON = 1.0e-9` |
| `ModelingDiagnosticCodes.java` | 新增告警码 `DEPTH_ROUNDING_CLAMPED` |
| `ModelingInputValidator.java` | `bottom_thickness` 的 `top = 深度 − 厚度`、`top_bottom` 的 top/bottom：`-1e-9 ≤ v < 0` 钳制为 0 并告警，不再进入 `DEPTH_NEGATIVE` |
| `JacksonBoreholeSnapshotReader.java` | W2 导入侧同容差钳制 `topDepthM`，防旧包/外部包在 90% 后被 `DEPTH_RANGE_INVALID` 拒绝 |

### 测试

- `ModelingXlsxTest`：使用 V02 真机样例 `深度=13.26999999999998 / 厚度=13.27`，
  派生 `top=-1.9539925233402755E-14`；断言无错误、`DEPTH_ROUNDING_CLAMPED` 第 2 行、
  规范化输出 `top=0`。
- `ModelingInputValidatorTest`：同一场景走 CSV 中文表头路径。
- `BoreholeSnapshotApiTest`：直接导入含 `topDepthM=-1.9539925233402755E-14` 的快照，
  期望 201、`topDepthM=0`。
- 真机 `xlsx`：前端双 xlsx 上传 `strata-rounded.xlsx`（厚度 round 6 位），
  任务成功，M01 产生 **67 条** `DEPTH_ROUNDING_CLAMPED` 告警，0 错误，导入 READY。

---

## 3. P2 三项

### 3.1 P2-4 `externalCorrections=off` 结构化 note

`modeling-engine/gpr_engine/report.py::_correction_block` 原先把
`gate["requested"]`（字符串 `"on"/"off"`）直接当布尔，`"off"` 为真值，导致 note 误写。
现改为按实际生效参数判定：

- 降级 → “因近孔残差超阈值降级…未启用外部修正”
- 未启用 → “未启用外部修正”
- 启用 → “外部修正已启用”

同时 `write_engine_manifest` 的 `checked` 由字符串比较改为布尔。
`requested` 字段继续保持 `"on"/"off"`，不破坏既有 manifest 契约。

测试：`modeling-engine/tests/test_engine.py` 新增 `CorrectionBlockTest`（off / degraded / on）。
真机 `nocorr`：manifest 与 catalog 的 `note` 均为 `未启用外部修正`，`checked=false`，
`enabled=false`，`state=off`。

### 3.2 P2-5 SSE `message` 不更新

| 文件 | 修改 |
|---|---|
| `ModelingTaskEvent.java` | 事件 DTO 增加 `message` |
| `ModelingTaskEventStreamer.java` | 推送签名加入 `message`，文案变化也会推送 |
| `GeoMine3D/src/types/modeling.ts` | `ModelingTaskEvent` 增加 `message` |
| `GeoMine3D/src/stores/modelingStore.ts` | `mergeEvent` 合并 `event.message ?? current.message` |
| `GeoMine3D/src/api/modelingMock.ts` | mock 事件同步带 `message` |

真机：主链运行中任务卡文字从“任务目录就绪”一直更新到“REGISTERING”；
`xlsx` 场景捕获 **17 条**不同 message，脚本断言通过。

### 3.3 P2-7 导入失败归因

- `ModelingTaskMapper.completeFailure` 不再固定写 `stage='FAILED'`，而是保留最后业务阶段：
  - `IMPORTING` / `PREPARING_PACKAGE` → `*_FAILED`
  - `VALIDATING_INPUT` → `VALIDATING_INPUT_FAILED`
  - 引擎子阶段（`PREPARING_INPUT`/`MODELING`/`EXPORTING`/`VERIFYING`/`FINALIZING`/`SUCCESS`）
    → `MODELING_FAILED`
  - 未知/排队 → `FAILED`
- `GeoMine3D/src/types/modeling.ts::toDisplayStage` 识别 `_FAILED` 后缀，把失败画在
  实际阶段（导入失败停在“导入版本”，引擎失败停在“引擎建模”）。

测试：`ModelingTaskApiTest` 新增 `importFailureKeepsImportingStageForAttribution`
（假引擎写出缺闭合壳的成功包，W2 导入 422），断言 `stage=IMPORTING_FAILED`；
既有引擎输入失败用例补断言 `stage=MODELING_FAILED`。

> 真机回归中 xlsx 舍入样例已在上游修复，任务不再进入导入失败分支；导入失败归因由
> 上述 422 失败注入用例覆盖。

---

## 4. 回归结果

### 4.1 自动化

| 套件 | 结果 |
|---|---|
| `mvn test`（含 `*IT`） | **220 tests, 0 failures, 0 errors, 3 skipped**；BUILD SUCCESS（基线 210，新增 10） |
| `modeling-engine` unittest | **14 tests OK** |
| `npm run build`（vue-tsc + vite） | 成功 |
| `tools/verify-u04-modeling.mjs` | 47 项检查全部通过 |
| `tools/verify-w405-java-section.mjs` | **38/38**（12-04 包 8 对象 / 27 环 / 面积与 Golden 全精度一致） |

### 4.2 V02 真机场景（Chrome headless，Java 后端 + 真实引擎）

环境：MySQL 13306 / Redis 16379 / MinIO 19000，后端 18080，前端 5185；
引擎镜像按当前源码重建为 `geomine3d/modeling-engine:0.1.1-v02fix`。

| 场景 | 结果 | 关键数字 |
|---|---|---|
| `main` 默认参数主链 | **20/20 PASS** | 182 孔 / 765 段；59.8 s；72 文件；4225 节点；`thesisProfile=true`、`margin=0`；UI 论文口径 |
| `xlsx` 前端双表全链 | **18/18 PASS** | 厚度舍入样例；67 条钳制告警；58.5 s；`thesisProfile=true`；READY 版本 |
| `margin200` 非论文对照 | **14/14 PASS** | UI 非论文口径；产物 `thesisProfile=false`；偏离 `margin=200（论文 0）` |
| `badheaders` 失败矩阵① | **8/8 PASS** | xlsx 错列名 422 `COLUMN_MISSING`；UI 行级 422 + 诊断定位 |
| `grid400` 失败矩阵② | **12/12 PASS** | 1089 节点；`thesisProfile=false`；偏离 `gridSpacing=400（论文 200）` |
| `nocorr` 失败矩阵③ | **12/12 PASS** | `thesisProfile=false`；`note=未启用外部修正`；`checked=false` |
| `views`（主链内） | 通过 | 总览 8/8/182/765；两张 ECharts；工作台版本可打开 |

证据：`docs/v02-captures/report-*.json`、`*-engine-manifest.json`、`*-stages.json` 与截图；
其中 `main-engine-manifest.json`、`xlsx-engine-manifest.json`、`margin200-engine-manifest.json`
是本轮新增/覆盖的论文口径证据。

---

## 5. 剩余问题（未在本轮修复）

1. **P1-2 标准建模表缺界面 / 无 `layer_mapping.json` 通道**：E: 盘 784 行标准表仍无法
   直接完成 B 管线建模；需要 M03 增加映射输入或补齐 7 个界面。属三期能力。
2. **P2-6 引擎 `SUCCESS` 瞬时顺序**：89% 时引擎 `SUCCESS` 仍先映射为“完成”，随后才
   “准备打包/导入”。最终时间线正确，未在本文改动。
3. **P3-8 镜像标签与 `engineVersion` 不一致**：镜像内 `ENGINE_VERSION=0.1.0`。
4. **P3-9 无 Java 项目创建 UI / CRS 取值刚性**：项目仍需 API 创建。
5. 本轮 E2E 使用本地重建镜像 `0.1.1-v02fix`；若继续使用旧 `0.1.1` 镜像，
   P2-4 的 note 修复不会生效（代码在镜像内）。

---

## 6. 复跑命令

```bash
# 依赖（避开其它工作区端口）
cd backend-java
GEOMINE_PREFIX=geomine3d-v02fix MYSQL_PORT=13306 REDIS_PORT=16379 \
MINIO_PORT=19000 MINIO_CONSOLE_PORT=19001 docker compose -p v02fixes up -d

# 引擎镜像（含 report.py 修复）
cd modeling-engine
docker build -t geomine3d/modeling-engine:0.1.1-v02fix .

# 后端
cd backend-java
DB_URL='jdbc:mysql://127.0.0.1:13306/geomine3d?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&allowPublicKeyRetrieval=true&useSSL=false' \
REDIS_HOST=127.0.0.1 REDIS_PORT=16379 MINIO_ENDPOINT=http://127.0.0.1:19000 \
SERVER_PORT=18080 MODELING_IMAGE=geomine3d/modeling-engine:0.1.1-v02fix \
MODELING_KEEP_WORK=true MODELING_WORK_ROOT='C:/Users/xinao/AppData/Local/Temp/v02fix-modeling-work' \
mvn -B spring-boot:run

# 前端（java 模式，.env.java.local 填密码）
cd GeoMine3D
npm ci
npm run dev:java -- --port 5185 --strictPort

# 输入与场景
python -I tools/v02/prepare-canonical.py   # 生成 strata-rounded.xlsx
V02_PROJECT_ID=1 V02_WORK_ROOT='C:/Users/xinao/AppData/Local/Temp/v02fix-modeling-work' \
  node tools/v02/e2e.mjs main
# xlsx / margin200 / badheaders / grid400 / nocorr 同理
```
