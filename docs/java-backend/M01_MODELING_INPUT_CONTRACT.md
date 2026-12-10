# M01 建模数据契约与校验核心

- 任务：二期 M01（建模接口，数据契约），P0；后续补充 U04 发现的 **.xlsx 上传支持**
- 基线：`xinao-seven/gemine3d-delivery` @ `78143ae`（W1–W8 全部在主线）
- 依据：`docs/java-backend/BREAKDOWN_PHASE2.md` §2.1–2.2、§2.4；`CHAPTER3_ALGORITHM_ASSESSMENT.md` §1、附录 A
- 业主已拍板：采用 B 管线（12-04 正式交付）+ 4 参数面板 + 外部数据可选
- 代码位置：`backend-java/src/main/java/com/geomine3d/domain/modeling/`
- 测试：`backend-java/src/test/java/com/geomine3d/domain/modeling/`
- 样例：`backend-java/src/test/resources/modeling/`

> M01 只负责“双表解析（CSV / .xlsx）→ 逐行校验 → 规范化输出 → 写入任务目录”。
> 建模任务状态机、REST 入口、Python 执行、包适配和版本登记分别由 M03/M02/M04/M05 负责，本模块不越界。

---

## 1. 契约版本与坐标口径

| 项 | 固定值 | 说明 |
|---|---|---|
| 契约版本 | `borehole-csv/v1` | 请求字段 `contractVersion`；不符直接拒绝 |
| 规范化深度语义 | `top_bottom` | `top_depth`=层顶埋深，`bottom_depth`=层底埋深，单位米，自孔口累计 |
| 坐标系 | `CGCS2000_GK_37` | CGCS2000 高斯-克吕格 3 度带 37 带；x 东坐标带 37 带号前缀 |
| 高程基准 | 1985 国家高程基准 | `z`=孔口高程，单位米 |
| 输入格式 | UTF-8 CSV 或 OOXML `.xlsx` | 按**内容**识别，不依赖扩展名；CSV 允许 BOM，拒绝 UTF-16/非法 UTF-8；XLSX 拒绝宏、加密与旧 `.xls` |
| XLSX 工作表 | 第一个“表头包含全部必填列”的工作表 | 封面/说明页自动跳过；表头可在前 10 个非空行内（容忍标题行） |
| 表头 | 按字段名匹配、列序不敏感 | 支持契约英文名与真实中文别名；多余列忽略 |
| 源层段方言 | `top_bottom` 或 `bottom_thickness` | 中文歧义列 `深度/厚度` 按整表数据推断；输出统一为 `top_bottom` |
| 旧格式 | `.xls` / `.xlsm` 不接收 | `.xls`/加密工作簿返回 `XLS_FORMAT_UNSUPPORTED`；宏工作簿返回 `XLSX_MACRO_UNSUPPORTED` |

参考样例（只读，不在仓库内）：

- `E:/thesis/data/project_data/location/钻孔位置.xlsx`：表头 `钻孔名称,y,x,z`，列序 `y,x,z`，**必须按字段名取值**；
- `E:/thesis/data/project_data/merge/J301-J1309钻孔地层统计_merged_standardized.xlsx` 的「标准建模表」：表头 `钻孔名称,地层名称,深度,厚度`，实际语义是 **`深度=层底`、`厚度=层厚`**（bottom_thickness）；
- `E:/thesis/data/project_data/merge/intervals_hybrid5.csv`：`borehole_id,layer_name,top_depth,bottom_depth`（top_bottom）。

---

## 2. 输入字段与表头规则

### 2.1 位置表 `locationFile`

| 契约字段 | 可接受表头（大小写/单位括号不敏感） | 类型 | 必填 | 单位 | 说明 |
|---|---|---|---|---|---|
| `borehole_id` | `borehole_id`, `name`, `钻孔名称`, `孔号`, `钻孔编号` | 文本 | 是 | — | 保留前导零；清洗=仅保留 ASCII 字母数字并转大写（与 Python 引擎一致） |
| `x` | `x` | 数值 | 是 | m | 东坐标；CGCS2000 GK 37 带，形如 `37433000.36` |
| `y` | `y` | 数值 | 是 | m | 北坐标 |
| `z` | `z` | 数值 | 是 | m | 孔口高程，1985 国家高程基准 |

- 每孔一行；同键重复或清洗后碰撞均为错误。
- `borehole_id` 使用文本读取，不能按数值处理（否则 `001` 会丢前导零）。
- 列序无关；额外列忽略（真实样例尾部常有多余空列）。

### 2.2 层段表 `strataFile`

| 契约字段 | 可接受表头（大小写/单位括号不敏感） | 类型 | 必填 | 单位 | 说明 |
|---|---|---|---|---|---|
| `borehole_id` | `borehole_id`, `name`, `钻孔名称`, `孔号`, `钻孔编号` | 文本 | 是 | — | 与位置表同一清洗规则匹配 |
| `layer_name` | `layer_name`, `地层名称`, `层名`, `标准层名称` | 文本 | 是 | — | 地层名称 |
| `top_depth` | `top_depth`, `层顶埋深`, `层顶深度`, `深度` | 数值 | 是 | m | 规范化后为层顶埋深 |
| `bottom_depth` | `bottom_depth`, `层底埋深`, `层底深度`, `厚度` | 数值 | 是 | m | 规范化后为层底埋深 |

- 每个层段一行；允许同名层重复、零厚层段、完全重复行（均给告警，不阻断）。
- 层段表出现位置表没有的孔号是错误；位置表有孔但层段表没有有效层段是告警并排除该孔。

### 2.3 中文 `深度/厚度` 的方言推断

真实「标准建模表」的 `深度/厚度` 不是 `top_depth/bottom_depth`，而是：

- `深度` = 层底埋深；
- `厚度` = 层厚；
- 规范化转换：`bottom_depth = 深度`，`top_depth = 深度 - 厚度`。

M01 采用与 Python 引擎 `data_io.detect_strata_convention` 相同的整表判据：

| 判据 | 推断方言 | 转换 |
|---|---|---|
| 所有有效行 `厚度 >= 深度` | `top_bottom` | `top=深度`，`bottom=厚度` |
| 否则（存在 `厚度 < 深度`） | `bottom_thickness` | `bottom=深度`，`top=深度-厚度` |

- 仅当表头出现**中文歧义列** `深度`/`厚度` 时推断；`top_depth/bottom_depth`、`层顶埋深/层底埋深`、`层顶深度/层底深度` 视为显式声明，不做推断。
- 推断为 `bottom_thickness` 时产生 `DEPTH_DIALECT_INFERRED` 告警，并在 `summary.json` 的 `sourceDepthDialect` 记录源方言；规范化的 `depthConvention` 仍固定 `top_bottom`。
- 不自动识别“横向变体”（一行一孔、多列层段）或单工作簿合并双表；仍要求位置表、层段表各自是“一行一个对象”的纵表。

---

## 3. 规范化输出

校验通过后写出三件套到任务目录（沿用现有 `ObjectStore` 抽象，生产 MinIO、测试内存实现）：

```
modeling-tasks/<taskId>/normalized/location.csv
modeling-tasks/<taskId>/normalized/strata.csv
modeling-tasks/<taskId>/normalized/summary.json
```

| 文件 | 固定字段 | 规则 |
|---|---|---|
| `location.csv` | `borehole_id,x,y,z` | 只含实际纳入建模的孔；按孔号升序；x/y 按字段名归位，不保留输入列序 |
| `strata.csv` | `borehole_id,layer_name,top_depth,bottom_depth` | 按孔号、层顶埋深、层底埋深、原始行号排序；保留零厚与重复行 |
| `summary.json` | 见下 | 源文件哈希、行数、纳入/排除孔、终孔深派生、源深度方言、完整诊断计数与明细 |

CSV 字节稳定性：UTF-8、LF、末尾换行、最多 6 位小数（四舍五入到微米）并去尾随零、RFC 4180 转义。相同输入多次运行得到相同字节和 SHA-256，便于任务幂等与验收比对。CSV 与 XLSX 输入只要逻辑内容相同，规范化输出字节完全一致。

`summary.json` 主要字段：

| 字段 | 含义 |
|---|---|
| `contractVersion`, `crsKey`, `depthConvention` | 实际采用的契约口径 |
| `sourceDepthDialect` | 源层段表实际方言：`top_bottom` / `bottom_thickness` |
| `locationSourceSha256`, `strataSourceSha256` | 原始上传字节的 SHA-256（CSV 或 .xlsx 原件） |
| `locationRowCount`, `strataRowCount` | 非空数据行数（不含表头、忽略全空行） |
| `holeCount`, `segmentCount` | 实际纳入建模的孔数/层段数 |
| `excludedHoleCount`, `excludedBoreholes` | 因缺层段被排除的孔及孔号 |
| `totalDepths[]` | 每孔 `{boreholeId,totalDepthM,source}`；M01 固定 `source=DERIVED_FROM_MAX_BOTTOM` |
| `errorCount`, `warningCount`, `diagnosticsTruncated` | 完整计数与明细截断标记 |
| `diagnostics[]` | 保留的诊断明细（默认上限 2000 条） |

---

## 4. 校验规则矩阵

### 4.1 阻断性错误（ERROR：不生成规范化表，返回 422）

| 诊断码 | 条件 | 位置 | 处理 |
|---|---|---|---|
| `CONTRACT_VERSION_UNSUPPORTED` | `contractVersion` 非 `borehole-csv/v1` | 请求级 | 不再解析文件 |
| `DEPTH_CONVENTION_UNSUPPORTED` | `depthConvention` 非 `top_bottom` | 请求级 | 不再解析文件；源文件旧方言由表头+数据推断 |
| `CRS_UNSUPPORTED` | `crsKey` 非 `CGCS2000_GK_37` | 请求级 | 不再解析文件 |
| `FILE_EMPTY` | 文件 0 字节 | 文件级 | 终止该文件 |
| `FILE_TOO_LARGE` | 超过单文件字节上限 | 文件级 | 终止该文件 |
| `ENCODING_INVALID` | 非法 UTF-8 字节（非 ZIP 文件） | 文件级 | 终止该文件 |
| `ENCODING_UNSUPPORTED` | UTF-16 BOM（CSV） | 文件级 | 终止该文件 |
| `CSV_EMPTY` | CSV 没有任何记录 | 文件级 | 终止该文件 |
| `CSV_UNTERMINATED_QUOTE` | CSV 双引号未闭合 | 行级 | 终止该文件 |
| `XLSX_INVALID` | 不是有效 OOXML、坏 ZIP、缺 `[Content_Types].xml`、单元格引用/共享字符串索引非法 | 文件/行级 | 终止该文件 |
| `XLSX_PART_MISSING` | 缺 `xl/workbook.xml` 或工作表 XML | 文件级 | 终止该文件 |
| `XLSX_XML_INVALID` | OOXML 部件 XML 解析失败 | 文件级 | 终止该文件 |
| `XLSX_SHEET_MISSING` | 工作簿没有任何工作表 | 文件级 | 终止该文件 |
| `XLSX_TOO_LARGE` | ZIP 条目数/解压总量/单元格文本超限 | 文件级 | 终止该文件 |
| `XLSX_MACRO_UNSUPPORTED` | 工作簿含 `xl/vbaProject.bin` | 文件级 | 终止该文件 |
| `XLS_FORMAT_UNSUPPORTED` | OLE2（旧 `.xls`/加密工作簿）或 `EncryptionInfo/EncryptedPackage` | 文件级 | 终止该文件 |
| `COLUMN_MISSING` | 缺必填列 | 实际表头行（CSV 1 / XLSX Excel 行） | 不解析数据行 |
| `COLUMN_DUPLICATE` | 必填列（含中文别名）在表头重复 | 实际表头行 | 不解析数据行 |
| `ROW_LIMIT_EXCEEDED` | 数据行数超限 | 文件级 | 终止该文件 |
| `VALUE_REQUIRED` | 必填字段为空 | 行级 | 该行无效 |
| `NUMBER_INVALID` | 非十进制有限数（含 NaN/Infinity/十六进制） | 行级 | 该行无效 |
| `BOREHOLE_ID_INVALID` | 清洗后为空或长度 > 64 | 行级 | 该行无效 |
| `DUPLICATE_BOREHOLE_ID` | 位置表同一原始孔号重复 | 行级 | 该键整体排除 |
| `BOREHOLE_ID_COLLISION` | 清洗后碰撞（如 `J-001` 与 `J001`） | 行级 | 该键整体排除 |
| `COORDINATE_ZONE_MISMATCH` | x 不在 `[37,000,000, 38,000,000)` | 行级 | 该行无效 |
| `COORDINATE_OUT_OF_RANGE` | x 偏离中央经线过远，或 y/z 超出合理范围 | 行级 | 该行无效 |
| `STRATA_HOLE_WITHOUT_LOCATION` | 层段表孔号在位置表不存在 | 行级（每孔首行） | 该层段不参与 |
| `DEPTH_NEGATIVE` | 层顶/层底/厚度/深度为负 | 行级 | 该层段无效 |
| `DEPTH_ORDER_INVALID` | `top_depth > bottom_depth`，或 bottom_thickness 下 `厚度 > 深度` | 行级 | 该层段无效 |
| `NO_VALID_BOREHOLE` | 清洗/匹配/排除后没有可建模孔 | 文件级 | 终止 |

坐标合理区间（`ModelingContract`）：

- x：带号前缀 `[37_000_000, 38_000_000)`，且 `[37_300_000, 37_700_000]`；
- y：`[1_000_000, 6_500_000]`；
- z：`[-500, 9000]`。

### 4.2 告警（WARNING：允许继续，随结果返回）

| 诊断码 | 条件 | 处理 |
|---|---|---|
| `COORDINATE_COINCIDENT` | 两孔平面坐标按毫米取整后重合 | 保留两孔，提示确认重复孔 |
| `BOREHOLE_WITHOUT_STRATA` | 位置表有孔、层段表无有效层段 | 该孔从建模中排除，列入 `excludedBoreholes` |
| `ZERO_THICKNESS` | `bottom_depth - top_depth ≤ 1e-6 m` | 保留，建模按尖灭处理 |
| `LAYER_OVERLAP` | 相邻层段 `top < 上一层 bottom` | 保留，提示确认层序 |
| `LAYER_GAP` | 相邻层段 `top > 上一层 bottom`，或首层 `top > 0` | 保留，提示缺层/缺段 |
| `DUPLICATE_LAYER_NAME` | 同一孔内层名重复 | 保留，提示确认是否尖灭/夹矸 |
| `DUPLICATE_INTERVAL_ROW` | 层名、层顶、层底完全相同 | 保留，提示与首行重复 |
| `TOTAL_DEPTH_DERIVED` | 契约无终孔深列，按最大层底埋深派生 | 每孔一条；摘要记录 `source=DERIVED_FROM_MAX_BOTTOM` |
| `DEPTH_DIALECT_INFERRED` | 中文 `深度/厚度` 表头推断为 `bottom_thickness` | 已转换为 top/bottom；摘要记录 `sourceDepthDialect` |

容差：深度比较使用 `DEPTH_EPSILON = 1e-6 m`；坐标重合按毫米取整。

---

## 5. 诊断格式与错误信封

单条诊断：

```json
{
  "severity": "ERROR",
  "code": "COLUMN_MISSING",
  "file": "locationFile",
  "row": 2,
  "column": "z",
  "holeCode": null,
  "expected": "z",
  "actual": "钻孔名称,y,x",
  "message": "缺少必填列 z"
}
```

- `row` 是源文件物理行号：CSV 为文本行号，XLSX 为 **Excel 行号**（表头可能因标题行而下移）；文件级问题为 `null`。
- `column` 优先显示原始表头（中文别名时显示 `钻孔名称/深度/厚度` 等），便于用户对照 Excel。
- `file` 取值 `locationFile` / `strataFile`；请求级契约问题为 `null`。
- 校验失败转成现有统一信封，错误码新增 `MODELING_INPUT_INVALID`（HTTP 422）：

```json
{
  "code": "MODELING_INPUT_INVALID",
  "message": "建模输入校验失败：共 1 个错误",
  "details": [{
    "objectCode": null,
    "field": "z",
    "path": "locationFile#L2",
    "expected": "z",
    "actual": "钻孔名称,y,x",
    "reason": "COLUMN_MISSING"
  }],
  "traceId": "..."
}
```

- `X-Trace-Id` 仍由 `TraceIdFilter` 统一写入；domain 不感知 Web 协议。
- 诊断明细默认最多保留 2000 条；`errorCount`/`warningCount` 始终完整计数，`diagnosticsTruncated` 标记截断。

---

## 6. 代码地图

| 类 | 职责 |
|---|---|
| `ModelingContract` | 版本、字段、坐标区间、深度容差、方言常量 |
| `ModelingDiagnosticCodes` | 稳定诊断码 |
| `ModelingDiagnostic` | 单条诊断 + `FieldIssue` 映射 |
| `ModelingHeaderAliases` | 中文/英文表头别名、单位括号剥离、原始表头展示 |
| `ModelingTableReader` | 按内容识别 CSV / XLSX / OLE2，统一入口 |
| `CsvReader` | 最小 CSV 解析（引号、换行、行号、全空行） |
| `XlsxReader` | 最小 OOXML 解析（工作簿/关系/共享字符串/工作表/单元格） |
| `TableData` / `TableRow` | 通用表模型（表头行号 + 数据行号） |
| `ModelingInputValidator` | 双表解析、跨表匹配、方言推断、逐行规则、规范化与摘要 |
| `ModelingCsv` | 固定格式 CSV 序列化、数值格式、SHA-256 |
| `ModelingValidation` | 校验结果（计数、明细、截断、可选规范化表） |
| `NormalizedBorehole` / `NormalizedInterval` | 规范化数据模型 |
| `ModelingSummary` | 摘要 DTO（写入 `summary.json`） |
| `ModelingTaskPaths` | 任务目录对象键与 taskId 校验 |
| `ModelingInputService` | 校验 → 写任务目录（ObjectStore），失败回滚 |

---

## 7. 样例与测试

样例（`backend-java/src/test/resources/modeling/`）：

| 路径 | 用途 |
|---|---|
| `valid/location.csv`, `valid/strata.csv` | 合法 CSV 双表，4 孔 14 层段 |
| `valid/location_y_x_z.csv`, `valid/strata_y_x_z.csv` | 真实样例列序 `y,x,z` + 尾部空列；测试额外注入 BOM |
| `warnings/location.csv`, `warnings/strata.csv` | 坐标重合、缺层段、零厚、重叠、缺层、同名层、重复行 |
| `xlsx/location.xlsx` | 中文 `钻孔名称,y,x,z`，标题行下移（表头第 2 行），脱敏坐标 |
| `xlsx/strata.xlsx` | 中文 `钻孔名称,地层名称,深度,厚度`，**bottom_thickness** 语义，封面页在前 |
| `xlsx/location_contract.xlsx`, `xlsx/strata_contract.xlsx` | 同一份数据的契约英文表头 + top_bottom，用于验证两种入口输出字节一致 |

xlsx 样例由真实「标准建模表」的 J1004/J1005/J1006 层段派生：孔号改为 `X1004/X301/X302`，坐标整体平移 +100 m，只保留正厚度层段，保证连续合法。

测试命令：

```bash
mvn -Dtest=ModelingInputValidatorTest,ModelingInputServiceTest,ModelingXlsxTest test
```

**35 个 M01 用例全绿**；全量 `mvn test` 见交付汇报。覆盖：

- CSV / XLSX 合法规范化输出、字节哈希、y/x/z 列序、BOM、引号转义；
- 契约表头、中文别名、`标准层名称/层顶深度/层底深度`、单位括号；
- 中文 `深度/厚度` bottom_thickness 推断与转换、显式 top_bottom；
- 共享字符串、内联字符串、数值单元格、标题行下移、多工作表选表、Excel 行号；
- 缺列、孔号重复/碰撞、带号不符、坐标越界、非数、无有效孔、跨表缺位置、负深度/深度倒置；
- 坏 ZIP、缺 `[Content_Types].xml`/workbook、宏、OLE2、空表、解压超限；
- 任务目录写入/幂等/回滚、taskId 校验。

---

## 8. 与 U04 模板的一致性

U04 上传界面的双表模板按以下方式与 M01 保持一致：

1. **两个文件、两张纵表**：位置表与层段表各一个 `.xlsx`/`.csv`；不支持把两表横向拼在一个工作表里。
2. **字段契约不变**：规范化输出固定 `borehole_id,x,y,z` 与 `borehole_id,layer_name,top_depth,bottom_depth`；上传原件可使用同名列，或使用 `钻孔名称/地层名称/深度/厚度` 等中文别名。
3. **表头规则**：列序不敏感；XLSX 表头可在前 10 个非空行内（允许标题/说明行）；多工作表时自动选择第一个包含全部必填列的工作表。
4. **深度语义**：模板若使用 `深度/厚度`，M01 按整表数据推断并转换；建议新模板直接使用 `top_depth/bottom_depth`，避免歧义。
5. **诊断一致**：CSV 与 XLSX 共用同一套错误/告警码；XLSX 的 `row` 是 Excel 行号，前端可直接定位到单元格所在行。
6. **格式边界**：只支持 `.xlsx` 与 UTF-8 CSV；`.xls`、`.xlsm`（宏）、加密工作簿请另存为未加密 `.xlsx`。

---

## 9. OPEN QUESTIONS

| 编号 | 待确认 | 当前实现 |
|---|---|---|
| Q01 | 是否接受旧 `bottom_thickness`、中文表头别名、多工作表/单工作簿 | 已支持中文别名与**表级** `bottom_thickness` 推断（给告警）；仍不自动识别横向变体/单工作簿合并双表；请求 `depthConvention` 仍只收 `top_bottom` |
| Q01 | 若 M03/U04 希望直接在请求中声明 `bottom_thickness`，是否扩展 `depthConvention` 枚举 | 当前由表头+数据推断；如需显式声明，另开小改动 |
| Q02 | 坐标重合、缺层、零厚、重叠、终孔深缺失的最终阻断/告警口径；最少有效孔数与空间覆盖要求 | 按本文件矩阵：重合/缺层/零厚/重叠/终孔深派生均告警；除“无有效孔”外不因这些告警阻断；最少 1 孔 |
| Q02 | “缺层”是否指层段不连续（本实现），还是“相对全矿区层序缺某一地层” | 当前实现为层段不连续/缺段（`LAYER_GAP`），含首层顶深 > 0 |
| Q02 | 终孔深派生值是否需要回写到规范化位置表，还是只放摘要 | 当前只放 `summary.json` 的 `totalDepths`，两张标准 CSV 字段保持固定四列 |
| Q03 | 单文件字节、行数、并发、诊断明细与 XLSX 解压总量上限 | 默认 64 MB/2 万孔/50 万层段/2000 条诊断/解压 256 MB，可在 `ModelingInputLimits` 调整 |
| Q02/Q03 | 项目 `crsKey` 是自由文本（现有项目用 `Gauss-Kruger`），如何映射到 `CGCS2000_GK_37` | M01 只认规范键；映射由 M03 提交任务前完成 |
| Q05 | 同一 taskId 是否保证只写一次；失败任务目录的清理期限 | 当前要求 taskId 唯一标识一次不可变输入；写入失败尽力回滚本次对象，历史对象由任务清理策略处理 |
| — | 任务目录键是否应改为纯内容寻址（`sha256/...`），以严格满足 ObjectStore 不可变语义 | 当前用 `modeling-tasks/<taskId>/normalized/...`，依赖 taskId 唯一；如 M03 需要跨尝试复用，可改为任务目录下的内容寻址子键 |
