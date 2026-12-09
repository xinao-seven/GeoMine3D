# W3-01 Golden 基准（B—B′ 剖面 / 走廊钻孔 / 虚拟孔）

本目录是 Java 后端 W3 几何实现的**唯一 Golden 基准**。数据全部由仓库内冻结的
Python 参照实现导出，并经论文/QA 硬指标逐项核对通过后冻结；Java 侧 JUnit 与
运行服务只读取本目录文件或原始输入，不再重新调用 Python。

- 生成脚本：`backend-java/tools/golden/generate_golden.py`
- 独立校验脚本：`backend-java/tools/golden/verify_golden.py`
- 输入清单：`input-manifest.json`（包文件、快照、QA 参考、算法源、运行环境、Golden 自身哈希）

**更新纪律**：只在输入包、参照算法或论文口径发生**单独评审**的变更时更新；
更新必须同时提供复跑证据与本目录 README 的核对表更新。任何一项硬指标对不上时，
生成脚本会直接中止、不写文件，绝不允许“硬凑”读数。

---

## 1. 文件清单

| 文件 | 内容 |
|---|---|
| `section-bb-prime.json` | B—B′ 剖面：8 对象、27 环，含环层级/角色/全精度顶点、逐对象面积、标高范围、总净面积 |
| `boreholes-corridor.json` | 走廊 ±300 m：12 孔、268 层段，含里程、带符号偏距、逐段顶底深度/标高/来源 |
| `virtual-borehole-midpoint.json` | 剖面中点虚拟孔：最近 8 孔、逐层 IDW 结果、贡献孔与来源 |
| `input-manifest.json` | 12-04 包 35 个文件 sha256、钻孔快照、QA 参考、Python 算法源与运行环境、Git 修订 |

三份结果文件均采用 BREAKDOWN §2.3 的 DTO 字段命名（`SectionResult` /
`CorridorResult` / `VirtualBoreholeResult`），并额外附带 `qaCrossCheck`
（与论文/QA 的逐项对照及差值）和 `provenance`（本文件的输入哈希）。

---

## 2. 数据来源

| 项 | 路径 | SHA-256 |
|---|---|---|
| 12-04 正式融合包 | `E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid/` | `catalog.json` = `0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa` |
| 钻孔快照 | `E:/thesis/thesis_writing/qa/chapter05_geomine3d_20261204/runtime/geomine3d_capture.sqlite` | `5f8649f9a594f31ab28c12f8f7f0bcfd0f0f3c73e1551200cc19e8c1af27aabf` |
| 钻孔来源映射 | 同目录 `runtime/drill_sources.json` | `10a4f1c6a4699992c45f7d47c7c35564597ef2d0673854a2fa40ef888a38ba9e` |
| 剖面 QA | `.../section_geometry_check/section_geometry_check.json` | `3756b6a4c15ffaa9d6438a1fcfbe68e65a670f2bdf4ed603ff62e0d515a828bd` |
| 虚拟孔 QA | `.../virtual_borehole_check.json` | `ce65c1f018367e69f8bb6d6c8d38afc42546a472e5395c1b4f51927e854306d1` |
| 剖面参照实现 | `backend/app/services/section_service.py`（本仓库，只读） | `24d04c040b2826edfe487368762186e08db91742b184e244b6a99b19f44dd91b` |
| 虚拟孔参照实现 | `backend/app/services/analysis_service.py::virtual_borehole`（本仓库，只读） | `9bbdca6d744bae46021f2565806c493e5779a0d78001053eebd56bca902bd7f8` |

包内 35 个文件（8 个渲染 GLB、8 个闭合壳、8 个 VTU、9 个 `z20/`、`model_combined.glb`、
`catalog.json`）的逐文件大小与 sha256 见 `input-manifest.json`。剖面只使用闭合壳
`shells/<code>_shell.glb`。

截面端点与原点（论文 5.3.3 / BREAKDOWN §3.5 锁定）：

```
A = (37421672.485, 4300144.085)      B = (37434472.485, 4300144.085)
L = 12800.00 m（正东西向，局部 Y = 0）
origin_restore = (37428072.48500001, 4300144.084999999, 1149.6585127075148)
display_z_scale = 20（仅显示，不参与本基准任何数值）
```

---

## 3. 硬指标核对表（Golden 实际值与论文/QA 对照）

所有差值均为 `实际 − 期望`，长度/面积单位 m、m²。

### 3.1 剖面

| 指标 | 期望（论文/QA） | Golden 实际 | 差值 |
|---|---:|---:|---:|
| 对象数 | 8 | 8 | 0 |
| 环数 | 27 | 27 | 0 |
| 剖面长度 | 12800.00 | 12800.00 | 0.00 |
| 标高最小 | 1041.00 | 1041.00 | 0.00 |
| 标高最大 | 1293.34 | 1293.34 | 0.00 |
| 总净面积 | 2262880.18 | 2262880.18 | 0.00 |

| 对象 | 环数（期望/实际） | 净面积 m²（期望/实际） | 差值 | 标高范围 m |
|---|---:|---:|---:|---|
| L01 风积砂层 | 1 / 1 | 326773.00 / 326773.00 | 0.00 | 1114.69～1293.34 |
| L02 土层 | 2 / 2 | 219799.00 / 219799.00 | 0.00 | 1114.69～1282.14 |
| U04F1 砂岩 | 8 / 8 | 391213.80 / 391213.80 | 0.00 | 1074.78～1214.79 |
| U04F2 粉砂岩 | 7 / 7 | 170961.48 / 170961.48 | 0.00 | 1091.63～1199.64 |
| U04F3 泥岩 | 5 / 5 | 182877.90 / 182877.90 | 0.00 | 1083.88～1193.68 |
| C22 局部煤2-2 | 2 / 2 | 8109.00 / 8109.00 | 0.00 | 1112.93～1160.38 |
| L06 煤3-1 | 1 / 1 | 42698.00 / 42698.00 | 0.00 | 1073.18～1172.77 |
| L07 下伏岩层（理论层） | 1 / 1 | 920448.00 / 920448.00 | 0.00 | 1041.00～1170.84 |

逐环明细（环 ID、父环、深度、角色、`netSign`、面积、全精度顶点）见
`section-bb-prime.json` 的 `objects[].rings[]`；每一环的 `areaM2` 与
`verticesRounded` 重算面积、父链深度、角色奇偶性均已由校验脚本复核。

### 3.2 走廊钻孔

| 指标 | 期望 | Golden 实际 | 差值 |
|---|---:|---:|---:|
| 孔数 | 12 | 12 | 0 |
| 层段数 | 268 | 268 | 0 |
| 绝对偏距最小 | 113.96 | 113.96 | 0.00 |
| 绝对偏距最大 | 293.57 | 293.57 | 0.00 |

逐孔层段数与 `drill_sources.json` 全部一致（12 孔逐孔核对）。

### 3.3 虚拟孔（B—B′ 中点）

| 指标 | 期望 | Golden 实际 | 差值 |
|---|---:|---:|---:|
| 使用邻孔数 | 8 | 8 | 0 |
| 最近孔距 J707 | 186.95 | 186.95 | 0.00 |
| 煤3-1 顶深 | 104.80 | 104.80 | 0.00 |
| 煤3-1 底深 | 108.04 | 108.04 | 0.00 |
| 煤3-1 厚度 | 3.23 | 3.23 | 0.00 |

邻孔顺序：J707 (186.95) → J607 (937.47) → J807 (1086.40) → J507 (1931.46) →
J907 (2059.91) → J407 (2849.85) → J307 (3932.01) → J1107 (4081.36)；其余层结果与
QA 逐层一致（顶/底/厚度/颜色/样本数）。

---

## 4. 口径说明（Java 实现必须遵守）

### 4.1 剖面

1. 端点保持 A→B 顺序；`u=(B−A)/L`，左法向 `n=(−u_y,u_x,0)`；求交平面为
   `A_local + 0.001·n`（沿左法向偏移 1 mm）。
2. 平面—三角形求交只接受两顶点在 `±1e-9 m` 外且符号相反的边；恰有两个交点的面
   生成一条线段，再按 `1e-4 m` 网格端点键拼环。正式包内允许非流形边，但必须保留诊断计数。
3. `s=(P.x−A.x)·u_x+(P.y−A.y)·u_y`，`z=P.z+z0`，交集与拼环用全精度。
4. **环选取与面积按论文口径**：先把每个 `(s,z)` 各自舍入到 `0.01 m`，再用鞋带面积
   丢弃 `<1 m²` 的碎环，然后用舍入后坐标计算面积。`areaM2`、`netAreaM2`、`bounds`、
   `zRangeM` 均为该口径。
5. `vertices` 是**全精度** `[sM,zM]`，闭合环首尾重复同一点；`verticesRounded` 是同一环的
   `0.01 m` 口径。拓扑/绘制用 `vertices`，论文数值比对用 `verticesRounded` 与 `areaM2`。
6. 环层级：包围盒筛选 + “面积最小的严格包含父环”；触边按包含处理（U04F3 透镜孔
   与母环共享尖灭边界，仍按洞扣除）。深度 0 为 `EXTERIOR`，偶数为外轮廓（`netSign=+1`），
   奇数为 `HOLE`（`netSign=−1`）；顶点绕向已按此归一化。
7. `netAreaM2 = Σ netSign × areaM2`；总净面积是**逐对象两位小数结果再求和**。
8. `ringId = "<objectCode>:<拼环序号>"`。被 `<1 m²` 过滤掉的碎环保留序号空档
   （如 L02 只有 `L02:0`、`L02:2`），同一输入下稳定。

### 4.2 走廊钻孔

1. `D=(hole−A)`，`s=D·u`、`t=D·(−u_y,u_x)`；`t>0` 为 A→B 左侧。以**未舍入**的
   `|t| ≤ 300 m` 判定入选，边界包含。本剖面 `u=(1,0)`，故 `s=x−A.x`、`t=y−A.y`。
2. 按 `(s, 孔编码)` 排序，孔内按层段 `sequence` 排序。
3. `topElevationM = collarZ − topDepthM`，`bottomElevationM = collarZ − bottomDepthM`，
   `thicknessM = bottomDepthM − topDepthM`（均保留两位小数）。
4. `sM`/`offsetM` 保存投影原始双精度值；论文口径两位小数由 `round(x,2)` 得出
   （`J1307 +293.565 → +293.57`、`J807 −113.965 → −113.96` 与 QA 一致）。
5. `boreholeId`/`segmentId` 为快照中的稳定 UUID；`sourceRef` 为该孔原始地层统计 Excel。

### 4.3 虚拟孔

1. 查询点为剖面中点 `(37428072.485, 4300144.085)`。
2. 仅统计有分层记录的孔；按平面距离升序（等距保持孔编码次序），取最近 8 孔。
3. `w=(max(d,1e-6))^−2`；同名地层先去首尾空白再归组，每条原始层段分别贡献其孔的
   权重；对顶/底深分别做 `Σ(w·depth)/Σw`。厚度在舍入前按 `max(bottom−top,0)` 计算，
   因此 `thicknessM` 可能与显示顶/底深度之差相差 `0.01 m`（煤3-1：104.80/108.04/3.23）。
4. `sampleCount` 为参与层段条数，`contributingNeighborCount` 为去重孔数，
   `sources` 列出 `(boreholeId, segmentId, sourceRef)`。

---

## 5. 复跑与校验

### 5.1 环境

记录环境（`input-manifest.json` → `python`）：CPython 3.12.11、numpy 2.3.3、
trimesh 4.11.0、pyvista 0.46.3。生成脚本只需要 numpy/trimesh；校验脚本只用标准库。
本机可用 conda 环境 `model_env`，也可用任意满足上述依赖的 Python 3.12 环境：

```bash
pip install "numpy==2.3.3" "trimesh==4.11.0"
```

### 5.2 重新生成（会先核对硬指标，全部通过才落盘）

```bash
D:/anaconda/envs/model_env/python.exe backend-java/tools/golden/generate_golden.py
# 可选参数：--package <包目录> --qa-root <QA 根> --out <输出目录> --repo-root <仓库根>
```

同一输入与环境下，三份结果文件逐字节稳定（已复跑验证）；仅 `input-manifest.json`
的 `generatedUtc` 会随运行时间变化。

### 5.3 独立校验（不依赖 numpy/trimesh）

```bash
python backend-java/tools/golden/verify_golden.py
```

校验内容：剖面 225 项、走廊 1167 项、虚拟孔 92 项、输入清单 80 项；任何一项失败
返回非零退出码。它同时会复算 `input-manifest.json` 中包文件与三份 Golden 的 sha256
（包目录不在本机时跳过包文件逐项复算并提示）。

### 5.4 Java 侧读取建议

- 用 Jackson 读取本目录 JSON；`vertices`/`verticesRounded` 均为 `double[][]`（`[sM,zM]`）。
- 环拓扑（对象编码、环数、父环、深度、角色）与论文数值应按精确比较；
  面积按 §3.5 的 `1e-6` 相对目标 / `1e-4` 差值上限判定（具体签收口径见 Q04）。
- 浮点顶点比较建议先按 `0.01 m` 舍入再比，或对全精度顶点使用与 GLB `float32`
  输入相称的容差（约 `1e-3 m`），不要做逐位相等断言。

---

## 6. 已知数据注意事项

1. `drill_sources.json` 的逐孔 `offset_from_center_BB_m` 与精确投影后 `round(...,2)`
   在 5 口孔上相差 `0.01 m`（JB57、J707、J507、J307、J207），是各自独立舍入造成的；
   `boreholes-corridor.json` 以精确投影为准，绝对偏距范围仍为 `113.96～293.57 m`。
   逐孔偏距比对请使用本 Golden 的 `offsetM`，不要用 `drill_sources.json` 的两位小数值。
2. 煤3-1 顶板西 `1078.70 m` → 东 `1171.06 m`、增幅 `92.36 m` 的论文读数**未**纳入本基准：
   其精确取点/取样方法仍待确认（Q09）。不得用其他位置的插值替代。
3. CRS 标识仍待确认（Q06）。本基准 `crsKey` 采用源项目声明的 `Gauss-Kruger`，
   仅作信息字段；Java 实现应从项目记录取值，不要把本字段当作正式 CRS 契约。
4. 12-04 正式包的剖面只用闭合壳；VTU 面积（`2262887.35 m²`）属 G5 独立核验，
   不在本基准的剖面面积字段内。

---

## 7. OPEN QUESTIONS（需业主拍板，W3-01 不自行决定）

| ID | 事项 | 对 W3-01 的影响 |
|---|---|---|
| Q04 | Java/Python 逐对象壳面积落在 `1e-6` 目标与 `1e-4` 上限之间时由谁签收、是否阻断论文切换；JTS 与冻结 Python 在非流形/触边/开链上的兼容边界；通用 DTO 是否同时提供全精度环与两位小数核验口径 | 本基准已同时提供 `vertices`（全精度）与 `verticesRounded`（0.01 m），但签收容差与拓扑容错仍需确认 |
| Q05 | 任意线是否按 `0 ≤ s ≤ L` 截取；走廊是否额外限定 `0 ≤ s ≤ L`；半宽上限；端点逆序时 1 mm 偏移侧是否仍按有序方向 | 本基准 12 孔全部落在 `0 ≤ s ≤ 12800` 且 `|t| ≤ 300`，两种口径结果相同，未暴露差异 |
| Q06 | CGCS2000 3° 带号/轴序/高程基准/控制点与往返容差 | 本基准 `crsKey` 暂记源声明的 `Gauss-Kruger`，正式契约待定 |
| Q09 | 煤3-1 顶板西/东读数的精确取点与取样方法；Java VTU 读取路径与 G5 容差 | 西/东顶板读数未冻结（见 §6.2），VTU 独立核验不在本基准范围 |
| Q03 | 通用项目的实测钻孔数据入口与版本绑定方式 | 本基准只冻结 12-04 QA SQLite 快照，通用导入路径待定 |

---

## 8. 溯源

- 生成环境与全部输入哈希：`input-manifest.json`
- 剖面：`provenance.sectionServiceSha256`、`provenance.catalogSha256`、逐壳 `sha256`
- 钻孔：`provenance.boreholeSnapshotSha256`、`provenance.drillSourcesSha256`
- 虚拟孔：`provenance.analysisServiceSha256`、`provenance.boreholeSnapshotSha256`
- 三份 Golden 自身哈希：`input-manifest.json → goldenFiles[]`

参照实现仅被**运行**，未被修改；生成脚本对 `analysis_service` 采用 AST 提取函数体后
隔离执行，以避免其 SQLAlchemy/ORM 运行时依赖，函数逻辑逐字不变。

交叉验证：本剖面曾与前端 F1 worker 用同一冻结管线、同一 12-04 包独立生成的
`section-bb-prime.json` 夹具对比，8 对象 / 27 环 / 逐环 ID / 层级 / 全精度顶点
完全一致（最大顶点差 `0.0`）。该外部夹具仅作一次性交叉核对，不是本基准的运行依赖。
