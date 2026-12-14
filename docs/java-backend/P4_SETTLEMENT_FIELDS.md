# P4 正式版模拟沉陷场：Java 接口与数据合同

- 日期：2026-12-14
- 范围：project 7 / version 7（`hybrid_five_unit_gpr_engineering_20261204`）
- 结论：沉陷对比从浏览器静态回退切换为 **Java 唯一业务入口**；8 对象、344,047 顶点、
  0/3/6/12 月四期，`dataKind=simulated`，色带/曲线用真实米，界面固定标注
  “模拟数据 · 非实测”。

## 1. 数据资产

| 项 | 值 |
|---|---|
| 场名 | `formal_8obj_pim_v1` |
| 绑定版本 | project 7 / modelVersion 7（READY） |
| 对象 / 顶点 | 8 / 344,047 |
| 阶段 | 0/3/6/12 个月，最大 \|dz\| = 0 / 1.823 / 3.084 / **3.906 m** |
| 数组 | float32，`layer-major → stage-major → vertex-major → xyz`，16,514,256 B |
| data SHA-256 | `413309872fdd10ff1cc3c2f03ebd51179bac29d7b4e6eb481cbf20753af13418` |
| manifest SHA-256 | `9fb7c856c69328fa72e0f5a82c9ecd10b8631695e35e0692a28cacd91590080f` |
| npz SHA-256 | `beed41e0ae854a38e08a7753eae45d4f1138a225069f8922d2dfd65cbaf6715d` |
| 工作面 | P3 QA `working_faces.glb`（`e0768400…caca8`），`shiftM=0.321506, shiftApplied=true` |
| 生成/核验 | `tools/settlement/generate_settlement_field.py` / `validate_settlement_field.py` |

几何沿用 P3 的 QA 配准：工作面节点矩阵已含 +0.321506 m，**不得再加一次**。
Java 登记时用 manifest 的逐对象 `glbSha256` 与 `catalogSha256` 对目标版本资产
做绑定校验，旧包/旧场无法登记到正式版本。

## 2. 接口

路径相对 Java `/api/v1`。读取需要登录（`PROJECT_READ`），登记仅 ADMIN
（`SETTLEMENT_REGISTER`）。项目、版本、场 ID 均为十进制字符串。

| 方法和路径 | 成功行为 |
|---|---|
| `GET /projects/{p}/versions/{v}/settlement-fields` | 200，`{data: [...]}`；无数据为空数组。 |
| `POST /projects/{p}/versions/{v}/settlement-fields` | multipart：`fieldName`、`manifest`、`data`、可选 `npz`。初次与同内容重放均为 200，`data.reused` 区分。 |
| `GET .../{fieldId}/manifest` | 原始 manifest 字节，`application/json`，`ETag="<manifest sha256>"`。 |
| `GET .../{fieldId}/data` | 原始 float32 数组，`application/octet-stream`，`ETag="<data sha256>"`。 |
| `GET .../{fieldId}/profile?ax=&ay=&bx=&by=&stage=` | 200，`{data: SettlementProfileView}`；可选 `layer`、`samples`（2..2001）。 |

### 2.1 列表字段

`id / projectId / modelVersionId / fieldName / dataKind / declaration / generatedUtc /
maxSubsidenceM / stageCount / layerCount / vertexCount / dataSha256 / manifestSha256 /
npzSha256 / stages[] / createdBy / createdAt`。

`stages[]` 直接来自生成 manifest：`index/month(s)/label/progress/maxSubsidenceM/
meanSubsidenceM/affectedVertices/influenceRadiusM/radiusScale`。

### 2.2 剖面响应

`fieldId / fieldName / layer / stageIndex / stageMonths / stageLabel / a / b / lengthM /
direction(downward|upward|none) / directionLabel / source / dataKind / unit / sampleCount /
minDzM / maxAbsDzM / points[{s,dz}]`。

- 端点接受项目 CRS 绝对坐标（Gauss-Kruger）或模型局部坐标；绝对值 >100000 时
  减去版本 `originM`，再在 GLB 局部工程米上做最近顶点采样。
- `s ∈ [0, lengthM]`；`dz<0` 表示下沉，单位米。
- `source` 固定以“Java 沉陷场资产 · 模拟数据…”开头，前端原样展示。

## 3. 登记校验（Java 独立复验）

上传后 Java 不信任客户端摘要，逐项检查：

1. `schemaVersion` 以 `settlement-field/` 开头，`dataKind=simulated`，`unit=m`，
   `declaration` 含“模拟”；
2. 阶段索引连续、第 0 期全零、阶段最大下沉单调不减、`maxSubsidenceM` 与终期一致；
3. 数组 `dtype=float32`、`components=3`、`layout=stage-major/xyz`，字节长度与
   SHA-256 与 manifest 一致；
4. 逐对象 `byteOffset` 连续、`stageStrideBytes=顶点数×12`、
   `byteLength=顶点数×12×阶段数`，并覆盖整份数组；
5. `layers` 与 `data.layers` 的对象编码/字节区间一致，`modelPackage.totalVertices`
   等于逐对象顶点数之和；
6. 目标版本必须 READY；`modelPackage.catalogSha256` 等于版本 `catalogSha256`；
   每个对象的 `glbSha256` 等于该版本 `model_assets.render_sha256`，对象集合完全一致；
7. npz 必须含 `positions_<code>`（float32/float64、C 序、小端），否则无法按任意
   剖面线采样。

任何一项不符返回 **422 `SETTLEMENT_FIELD_INVALID`**；同名不同内容 **409
`ASSET_CONFLICT`**；非 READY **409 `VERSION_NOT_READY`**；跨项目/版本/场
**404**；非管理员 **403**；未登录 **401**。

## 4. 存储、事务与审计

- Flyway `V5__settlement_fields.sql` 新建 `settlement_fields`：项目/版本复合外键、
  `(model_version_id, field_name)` 唯一、data/manifest/npz 三个 blob 外键；
  `FileBlobMapper.countReferences` 已纳入三列，删除资产时不会误回收共享对象。
- 文件按内容寻址写 MinIO（`sha256/<前两位>/<64位>`）；manifest 原始字节原样保存，
  ETag 与下载内容一一对应。
- 登记事务先 `SELECT … FOR UPDATE` 锁项目并复查归档状态；同内容重放幂等，
  不产生重复行；成功/失败均写 `SETTLEMENT_FIELD_REGISTER` 审计（含场名、版本、
  三份哈希、阶段/对象/顶点数、`reused`）。
- 不写 `model_assets`、不改版本快照、不移动发布指针；沉陷场属于分析资产。

## 5. 验证

| 项 | 结果 |
|---|---|
| `mvn clean test` | **236 passed**（含 8 个新 `SettlementFieldApiTest`；P3 基线 228） |
| `validate_settlement_field.py --check-package` | 全部通过（字节序/布局/哈希/顶点序/GLB 绑定） |
| 登记脚本 | 4 阶段、8 对象、344,047 顶点，manifest/data ETag 均 304 |
| 剖面 | B—B′ 12,800 m：0 月全零，12 月沿线最小 dz = −3.431 m |
| 浏览器 | `tools/verify-settlement-formal.mjs` **40/40**，零静态沉陷目录请求 |

证据：`docs/v2-p4/`（注册 JSON、API JSON、数据核验 JSON、截图与浏览器证据）。
