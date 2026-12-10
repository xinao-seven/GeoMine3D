# modeling-engine — 论文 B 管线容器化引擎（二期 M02）

把 E:/thesis 的 12-04 交付管线（`build_gpr_engineering_delivery_20261204.py`）
封装成"**任务目录 + params.json + 产物目录**"的固定契约。Java 侧只负责准备输入、
读取 stdout 进度行、检查退出码与 `result-json`，不接触 Python 内部。

业主已拍板：**B 管线 + 4 个几何参数 + 外部修正可选**。本引擎不修改 E:/thesis
任何文件；论文代码以 vendor 副本冻结在 `vendor/thesis/`（provenance 见
`vendor/provenance.json`）。

---

## 1. 目录结构

```
modeling-engine/
├── run_engine.py              # 容器/本机入口（CLI）
├── gpr_engine/                # 引擎封装层
│   ├── config.py              # params.json 解析与校验
│   ├── inputs.py              # 任务目录 / 双表 → controls / samples
│   ├── mesh.py                # 冻结 TIN 复用 / 非默认参数重建网格
│   ├── gate.py                # 外部修正平面错位闸门（近孔残差中位数）
│   ├── profile.py             # thesisProfile 判据与偏离项
│   ├── pipeline.py            # 运行时替换论文模块符号，调用 12-04 build()
│   ├── progress.py            # [progress] 协议 + 心跳
│   └── report.py              # 产物清单、外部修正标注、结果摘要
├── assets/                    # 冻结资产（Jinjie 口径）
│   ├── mesh_support.npz       # 65×65 规则 TIN（200 m / 4225 节点）
│   ├── interface_controls.csv # 7 个界面的钻孔控制点
│   ├── training_samples.csv   # 第 4 章岩性训练样本
│   ├── terrain_support.csv    # 地形支持表（75,539 点）
│   └── road_support.csv       # 巷道支持表（2,126 点）
├── vendor/thesis/             # 论文管线代码冻结副本（27 个 .py）
├── vendor/provenance.json     # 来源提交 + 逐文件 SHA-256
├── examples/                  # 默认 params 与示例任务目录
├── scripts/                   # vendor / 示例生成 / Golden 对比
├── tests/                     # stdlib unittest（不跑完整建模）
├── requirements.lock.txt      # 实测 model_env 的 pip freeze（镜像使用）
├── requirements.txt           # environment.yml 对齐版（仅留档比较）
├── docs/ENVIRONMENT.md        # 环境口径与差异
└── Dockerfile
```

## 2. 契约

### 2.1 任务输入目录（`--input`，可选）

| 文件 | 必填 | 说明 |
|---|---|---|
| `location.csv` | 双表模式必填 | `name,x,y,z`：孔号、东坐标、北坐标、孔口高程（m） |
| `strata.csv` | 双表模式必填 | `hole,layer,top_depth,bottom_depth`：层顶/层底均为向下埋深（m） |
| `layer_mapping.json` | 可选 | 地层名 → 管线界面 / 岩性类别；缺省用内置别名 |
| `interface_controls.csv` | 可选 | 直接给管线结构表（列见 §2.3） |
| `training_samples.csv` | 可选 | 直接给岩性样本（列见 §2.3） |
| `terrain_support.csv` | 外部修正 on 时必填 | `x,y,z` 地形支持点 |
| `road_support.csv` | 外部修正 on 时必填 | `x,y,z` 巷道支持点 |

`strata.csv` 也接受旧方言 `深度` + `厚度`（top = 深度 − 厚度，bottom = 深度）。
`layer_mapping.json` 示例：

```json
{
  "interfaces": {
    "1": {"layer": "风积砂", "edge": "bottom"},
    "2": {"layer": "土层", "edge": "bottom"},
    "4": {"layer": "煤2-2", "edge": "top"},
    "5": {"layer": "煤2-2", "edge": "bottom"},
    "9": {"layer": "煤3-1", "edge": "top"},
    "10": {"layer": "煤3-1", "edge": "bottom"}
  },
  "facies": {"砂岩": 0, "粉砂岩": 1, "泥岩": 2}
}
```

解析优先级：

1. 任务目录里直接给了 `interface_controls.csv` / `training_samples.csv` → 原样使用；
2. 否则由 `location.csv + strata.csv` 推导；样本推导需要 `facies` 列或映射；
3. 推导不出样本时回退 `assets/training_samples.csv`，但**孔集合必须与冻结 controls 一致**，否则直接失败（B 管线是锦界固定输入口径，不承诺换矿自动适配）。

不传 `--input` 时完全使用 `assets/` 冻结输入 —— 这是论文口径运行方式。

### 2.2 params.json

| 字段 | 默认 | 范围 | 作用 | 实现位置 |
|---|---:|---|---|---|
| `gridSpacing` | 200 | 50–1000 m | 网格节点间距；**面板对外开放** | 默认值直接复用冻结 `mesh_support.npz`；非 200 时重建规则 TIN，`thesisProfile=false` |
| `margin` | 0 | 0–5000 m | 在 B 口径 200 m 基础外扩之上的**额外**外扩 | 半宽 = 6400 + margin；0 即论文口径 |
| `pinchThreshold` | 0.15 | 0–10 m | 尖灭折叠阈值 | 传入 `project_surfaces(pinchout=...)` |
| `displayScale` | 20 | 1–100 | z20 副本显示倍率 | 产物导出后重缩放 `z20/*.glb` 并改写 catalog |
| `externalCorrections` | `"on"` | `on`/`off` | 地形/巷道外部修正 | `off` 时走钻孔插值 + 锥形收敛 + 保序的无修正臂 |
| `externalCorrectionResidualThreshold` | 18 | 0–1000 m | 外部修正平面错位闸门 | 默认 18 m、可配置；近孔残差中位数超阈值时自动降级为 off |

默认值组合 `200/0/0.15/20/on` 与论文 12-04 产物等价（69 个算法产物逐字节 + 3 个元数据剥离标注后等同，见 §6.1）。

`margin` 在 B 管线里没有原生参数：冻结网格固定 12800 m 见方，**已包含 B 口径的
200 m 边界外扩**。引擎把 `margin` 定义为"在这 200 m 基准之上的额外外扩"，默认 0
（完全复用冻结网格）；非 0 时半宽 = 6400 + margin，重建更大网格，
`thesisProfile=false`。

**外部修正闸门**：请求 `externalCorrections=on` 时，引擎先用与
`road_geometry` 相同的 IDW/650 m 近孔口径计算 `median(|resid − bias|)`。
超过 `externalCorrectionResidualThreshold`（默认 18 m）时本次自动降级为 off，
并在 `engine/manifest.json`、`data/manifest.json`、两份 catalog 和 `result-json`
的 `diagnostics` 写入 `EXTERNAL_CORRECTION_DEGRADED` 与"因近孔残差超阈值降级"。
常量高程偏移会被 bias 吸收，不触发闸门；平面/倾斜错位才会触发。

### 2.3 产物目录（`--out`）

```
<out>/
├── explicit/                  # 第 3 章 6 对象骨架（catalog.json + GLB + VTU + z20/）
├── hybrid/                    # 第 4 章 8 对象融合体
├── data/                      # mesh_support.npz / surfaces.npz / controls / samples / manifest.json
├── verification/              # checks.json / export_readback.json / materials.json
├── engine/
│   ├── manifest.json          # 引擎清单：参数、输入 SHA-256、provenance、逐产物哈希
│   └── result.json            # 结果摘要（--result-json 可改路径）
└── README.md                  # 论文 build 生成的模型说明
```

`data/manifest.json` 与两份 `catalog.json` 顶层始终写入：

```json
"thesisProfile": true,
"thesisProfileDeviations": [],
"external_correction": {
  "requested": "on", "enabled": true, "degraded": false,
  "residualMedianM": 0.849, "thresholdM": 18,
  "note": "外部修正已启用"
}
```

`thesisProfile` 判据（全部满足才为 true）：

* `gridSpacing=200`、`margin=0`、`pinchThreshold=0.15`、`displayScale=20`；
* 外部修正有效状态为 on（因闸门降级也算 false）；
* 引擎使用的论文管线与冻结提交（`48f8f0e4…`）一致。

任一不满足即 false，偏离项逐条写进 `thesisProfileDeviations`。
非默认 `margin` / `gridSpacing` 不拦截，只影响该标记。

`engine/manifest.json` 是 Java 侧追溯参数与输入身份的主清单；额外包含
`requestedParameters`（请求值）、`externalCorrection`（含闸门残差/阈值）、
`diagnostics`、`environment`（实际数值栈版本 + lock 文件 SHA-256）。

## 3. 进度协议

stdout 逐行输出，UTF-8：

```text
[progress] {"stage": "MODELING", "percent": 18.0, "message": "钻孔界面插值 + 煤 2-2 锥形收敛"}
```

* 论文管线自身的 print 全部重定向到 **stderr**，stdout 只承载协议行。
* 百分比单调不回退；长阶段每 10 s 心跳一次（`message` 带已运行秒数）。
* stage 取值：`VALIDATING_INPUT` → `PREPARING_INPUT` → `MODELING` → `EXPORTING`
  → `VERIFYING` → `FINALIZING` → `SUCCESS` / `FAILED`。

## 4. 退出码

| 退出码 | 含义 |
|---:|---|
| 0 | 成功；产物契约自查通过 |
| 2 | params.json 缺失/非法/越界 |
| 3 | 任务输入或冻结资产缺失、列不合法、近孔数不足 |
| 4 | 论文管线执行异常 |
| 5 | 产物契约不符（缺 catalog/GLB/关键文件） |
| 6 | 论文入口缺失或 vendor provenance 与 `provenance.json` 不一致 |
| 7 | 输出目录已有完成产物（`verification/checks.json` 存在） |

失败时 `--result-json` 写 `{"ok": false, "code", "message", "details"}`，stderr 保留
完整堆栈/诊断。

## 5. 构建与运行

### 5.1 本机（开发/兼容性验证）

```powershell
D:/anaconda/envs/model_env/python.exe -B run_engine.py `
  --params examples/params.default.json `
  --out C:/tmp/gpr-out
```

使用任务目录：

```powershell
D:/anaconda/envs/model_env/python.exe -B run_engine.py `
  --input examples/input --params examples/params.default.json --out C:/tmp/gpr-out
```

### 5.2 容器

```bash
docker build -t geomine3d/modeling-engine:0.1.1 .
docker run --rm \
  -v /path/to/task:/task:ro \
  -v /path/to/out:/out \
  geomine3d/modeling-engine:0.1.1 \
  --input /task --params /task/params.json --out /out
```

镜像内置 `vendor/thesis`（provenance 提交 `48f8f0e4c73e7b1b867d80208d12ca3eff2e5652`），
**不需要挂载 E:/thesis**。若要在本机直接跑论文原仓库（不推荐用于交付），可加
`--thesis E:/thesis`，此时入口 SHA-256 会写入引擎清单但跳过 vendor 校验。

### 5.3 非默认参数示例

```json
{"gridSpacing": 200, "margin": 0, "pinchThreshold": 0.2, "displayScale": 10, "externalCorrections": "off"}
```

此时 `thesisProfile=false`，偏离项为 `pinchThreshold`、`displayScale`、`externalCorrections`。

## 6. 验证

本机 `model_env`（Python 3.12.11 / numpy 2.3.3 / pandas 2.3.3 / scipy 1.16.2 /
sklearn 1.8.0 / pyvista 0.46.3 / trimesh 4.11.0）实测结果见
[docs/VERIFICATION.md](docs/VERIFICATION.md)，包括：

1. 默认参数 wrapper 运行 ≈80 s，与冻结交付对比：**69 个算法产物逐字节一致 + 3 个
   元数据文件仅多出 `thesisProfile` / `external_correction` 标注（剥离后等同），
   0 个算法差异**；
2. 外部修正 off 运行，`manifest`/catalog 标注"未启用外部修正"，`drill_only` 与 on 模式完全相同；
3. 非默认 `pinchThreshold` / `displayScale` 生效证据；
4. `gridSpacing` / `margin` 网格重建证据；
5. 示例双表推导：与默认运行仅 controls CSV / manifest 元数据不同，几何产物一致；
6. 外部修正闸门两分支：真实支持表 median 0.849 m 保持 on；10 m/km 倾斜表 median
   21.44 m 自动降级 off，写 `EXTERNAL_CORRECTION_DEGRADED`；
7. Docker 镜像（实测 model_env lock，v0.1.1）内完整运行；容器**两次运行 72/72
   逐字节一致**。容器 vs Windows 冻结交付存在跨 OS 平台差异，按 §6.1 容差接受。

### 6.1 等价口径与 canonical 产物（2026-12-10 裁决）

* **canonical（唯一正式产物）**：
  `E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204`。
  论文插图与正文数字只以它为来源。容器/任务链路产物是**部署等价实现**，可用于
  系统联调、版本管理与可视化，但不得反向作为论文数字依据。
* **默认参数等价证明**：69 个算法产物逐字节一致 + 3 个元数据文件
  （`data/manifest.json`、`explicit/catalog.json`、`hybrid/catalog.json`）仅多出
  `thesisProfile` / `thesisProfileDeviations` / `external_correction` /
  `engine_parameters` 标注；剥离这些字段后与冻结交付完全相同，算法差异为 0。
  新增标注是任务要求，因此"原始字节 72/72"与"写入 thesisProfile"不可同时成立；
  本项目的正式口径是 **69 + 3（剥离后等同）**。
* **跨 OS 容差**（Linux 容器 vs Windows canonical）：
  * 坐标：裁决目标 ≤1e-10 m。float64 源面实测最大 **1.99e-10 m**
    （p99 8.75e-11；99.43% 节点 ≤1e-10，192/33,800 个节点略超）。
    导出 GLB/VTU 的 float32 坐标**完全一致**；若按导出坐标验收则差异为 0，
    按源面则记录为 ≤2e-10 m。
  * 体积：裁决 ≤0.001%；实测相对差 **4.3e-14**。
  * 元素数差异（必须列出）：explicit cells 82,139（相同）；hybrid cells
    **2,602,964（Windows） vs 2,602,851（容器），少 113（0.0043%）**；
    对象数 6/8 相同；网格 4,225 节点 / 8,192 三角形相同；crossing 305 相同。
  * 原因与边界：Linux glibc 与 Windows MSVCRT 的 libm/BLAS 实现差异；
    在 Python 与 numpy/scipy/sklearn 版本完全一致的情况下仍存在。
    已尝试 `OPENBLAS_CORETYPE=Generic`、`NPY_DISABLE_CPU_FEATURES=AVX512*`，
    均不能消除；Linux 容器**不可能**与 Windows 产出逐字节一致。

Golden 对比脚本：

```powershell
python -B scripts/compare_golden.py `
  --reference E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204 `
  --candidate <out> --exclude-prefix visual_smoothing/ --allow-annotations --json compare.json
```

> `visual_smoothing/` 由后续单独的平滑/出图脚本生成，不属于 12-04 build，故排除。
> `--allow-annotations` 只对 `data/manifest.json` 与两份 catalog 生效：剥离任务要求
> 新增的 `thesisProfile` 等字段后比较，其余 69 个文件仍逐字节比较。

## 7. Provenance

* 来源：`E:/thesis`，提交 `48f8f0e4c73e7b1b867d80208d12ca3eff2e5652`
* 入口：`experiments/scripts/chapter04/build_gpr_engineering_delivery_20261204.py`
* `vendor/provenance.json` 记录运行闭包 27 个 `.py` 的逐文件 SHA-256；引擎启动时默认校验
  （`--allow-provenance-drift` 可跳过，仅限本地调试）。
* 冻结资产来源：
  * `experiments/models/deliveries/hybrid_five_unit_three_facies_20261123/data/`
    （mesh / controls / samples）
  * `experiments/validation_20261203/engineering_anchors/results/`（terrain / road support）
* 依赖口径：**实测 `model_env` 的 `pip freeze`** →
  [`requirements.lock.txt`](requirements.lock.txt)；镜像基于
  `python:3.12.11-slim-bookworm`。`environment.yml` / `requirements.txt` 仅留档比较，
  差异见 [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md)。

## 8. 已知限制 / OPEN QUESTIONS

1. **gridSpacing 的非 200 分支是非论文口径。** 冻结 TIN 是论文产物的一部分；重建网格
   只保证管线可运行，不保证与论文数字可比。`data/manifest.json` 的
   `mesh_spacing_m` 会写实际值。
2. **margin 在 B 管线没有原生语义。** 冻结网格 12800 m 见方已包含 B 口径的
   200 m 边界外扩；`margin` 是在这 200 m 基准之上的**额外**外扩，默认 0（完全复用
   冻结网格）。非 0 时半宽 = 6400 + margin，需要重新评估边界孔覆盖，
   且 `thesisProfile=false`。
3. **displayScale 通过后处理缩放 z20 GLB** 实现，文件仍沿用 `*_z20.glb` 命名
   （Java/前端契约不变）；catalog 的 `origin_restore.display_recommendation.z_scale`
   写实际倍率。
4. **pinchThreshold 的无修正/非默认分支复刻了 `ordered()` 的四行逻辑**（锥形收敛
   仍为 1800 m、底面 1041 m、`BOTTOM+0.150001` 煤底保护写死）。这些属于评估 §2.4
   第三层"不开放"的方法定义。
5. **B 管线是锦界固定输入口径。** 换矿需要重做 CAD 图层映射、目标煤层识别与近孔校准；
   双表推导只覆盖界面/样本结构，不能替代矿区特定的地质解释（尤其煤 2-2 实测标记）。
6. **外部修正闸门衡量 bias 之外的残差离散度。** 常量高程偏移会被 bias 吸收、不降级；
   平面/倾斜错位才会触发。阈值默认 18 m，可用
   `externalCorrectionResidualThreshold` 覆盖；降级是正常成功态，不失败。
7. **数值可复现性依赖单线程 BLAS、实测 lock 与同 OS。** 引擎已复刻
   `threadpool_limits(1)`，镜像使用 `model_env` 的 `pip freeze` 闭包锁；实测
   Linux 容器与 Windows 产出仍有 1.99e-10 m 的 libm/BLAS 差异，
   `OPENBLAS_CORETYPE=Generic` / `NPY_DISABLE_CPU_FEATURES` 无法消除。
   同 OS 的 `model_env` 是逐字节锚点；容器内重复运行本身 72/72 确定。
8. **`backend/modeling_engine/package_builder.py:410` 的 `catalog.spacing_m=100.0`
   属管线 A，本引擎不调用。** 业主已拍板 B 管线；B 侧对应的硬编码是 12-04 build
   写出的 `data/manifest.json:mesh_spacing_m=200` 与冻结 TIN 本身。引擎在非默认
   网格分支会把该字段改写为实际间距，默认分支保持 200。
9. **"调用 12-04 入口"的实现方式**：wrapper 导入
   `build_gpr_engineering_delivery_20261204` 模块并调用其 `build(out)`，在调用前
   替换 `FILES` / `prepare` / `ENGINEERING_RESULTS` / `corrections` 等模块级符号。
   这样既复用了入口的全部建模/导出/核验逻辑，又不需要修改 E:/thesis 源码。
   `sys.path`、`threadpool_limits(1)` 与 12-04 的 `__main__` 保持一致。
10. **thesisProfile 只标记、不拦截。** 非默认 `margin` / `gridSpacing` / 参数或
    闸门降级都会让标记为 false，但任务照常成功；Java 可据此决定是否允许与论文数字
    直接比对。

## 9. OPEN QUESTIONS（剩余待确认项）

已裁决：默认等价口径（69 + 3）、canonical 以 Windows 冻结交付为准、跨 OS 容差
（坐标/体积/元素数，见 §6.1）、`margin` 语义（B 200 m 基准 + 额外外扩，默认 0）、
`gridSpacing` 面板开放（非 200 时 `thesisProfile=false`）、闸门阈值默认 18 m 可配置。

仍待确认：

1. **换矿可移植性**：B 管线绑定锦界 CAD 图层与煤 2-2 标记；双表推导只覆盖结构，
   不承诺自动适配新矿。
2. **z20 命名**：`displayScale ≠ 20` 时文件仍叫 `*_z20.glb`（保持 Java/前端契约），
   是否改名为 `display/` 需要前端确认。
