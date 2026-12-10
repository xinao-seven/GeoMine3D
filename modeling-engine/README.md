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
├── requirements.txt           # 与 E:/thesis/environment.yml 对齐的版本锁定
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
| `gridSpacing` | 200 | 50–1000 m | 网格节点间距 | 默认值直接复用冻结 `mesh_support.npz`；非 200 时重建规则 TIN |
| `margin` | 200 | 0–5000 m | 边界外扩 | 以 B 口径 200 m 为基准：半宽 = 6400 + (margin − 200) |
| `pinchThreshold` | 0.15 | 0–10 m | 尖灭折叠阈值 | 传入 `project_surfaces(pinchout=...)` |
| `displayScale` | 20 | 1–100 | z20 副本显示倍率 | 产物导出后重缩放 `z20/*.glb` 并改写 catalog |
| `externalCorrections` | `"on"` | `on`/`off` | 地形/巷道外部修正 | `off` 时走钻孔插值 + 锥形收敛 + 保序的无修正臂 |

默认值组合 `200/200/0.15/20/on` 与论文 12-04 产物逐字节一致（见 §6）。

`margin` 在 B 管线里没有原生参数：冻结网格固定 12800 m 见方。引擎把它解释为
"相对 B 口径 200 m 的额外外扩"；这只在非默认分支生效。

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

`data/manifest.json` 在外部修正关闭或非默认参数时增加：

```json
"external_correction": {"enabled": false, "terrain": false, "road": false, "note": "未启用外部修正"}
```

`engine/manifest.json` 是 Java 侧追溯参数与输入身份的主清单。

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
docker build -t geomine3d/modeling-engine:0.1.0 .
docker run --rm \
  -v /path/to/task:/task:ro \
  -v /path/to/out:/out \
  geomine3d/modeling-engine:0.1.0 \
  --input /task --params /task/params.json --out /out
```

镜像内置 `vendor/thesis`（provenance 提交 `48f8f0e4c73e7b1b867d80208d12ca3eff2e5652`），
**不需要挂载 E:/thesis**。若要在本机直接跑论文原仓库（不推荐用于交付），可加
`--thesis E:/thesis`，此时入口 SHA-256 会写入引擎清单但跳过 vendor 校验。

### 5.3 非默认参数示例

```json
{"gridSpacing": 200, "margin": 200, "pinchThreshold": 0.2, "displayScale": 10, "externalCorrections": "off"}
```

## 6. 验证

本机 `model_env`（Python 3.12.11 / numpy 2.3.3 / pandas 2.3.3 / scipy 1.16.2 /
sklearn 1.8.0 / pyvista 0.46.3 / trimesh 4.11.0）实测结果见
[docs/VERIFICATION.md](docs/VERIFICATION.md)，包括：

1. 默认参数 wrapper 运行 ≈80 s，与冻结交付逐文件 SHA-256 对比：**72/72 逐字节一致**；
2. 外部修正 off 运行，`manifest` 标注"未启用外部修正"，`drill_only` 与 on 模式完全相同；
3. 非默认 `pinchThreshold` / `displayScale` 生效证据；
4. `gridSpacing` / `margin` 网格重建证据；
5. 示例双表推导：与默认运行 70/72 文件一致（仅 controls CSV 与 manifest 的序列化/来源键不同）；
6. Docker 镜像内一次完整运行（61.6 s）：算法等价，但受 `environment.yml` 与实际
   产出环境版本差异影响，与冻结产物有 1e-10 级数值漂移（详见 VERIFICATION §7）。

Golden 对比脚本：

```powershell
python -B scripts/compare_golden.py `
  --reference E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204 `
  --candidate <out> --exclude-prefix visual_smoothing/ --json compare.json
```

> `visual_smoothing/` 由后续单独的平滑/出图脚本生成，不属于 12-04 build，故排除。

## 7. Provenance

* 来源：`E:/thesis`，提交 `48f8f0e4c73e7b1b867d80208d12ca3eff2e5652`
* 入口：`experiments/scripts/chapter04/build_gpr_engineering_delivery_20261204.py`
* `vendor/provenance.json` 记录运行闭包 27 个 `.py` 的逐文件 SHA-256；引擎启动时默认校验
  （`--allow-provenance-drift` 可跳过，仅限本地调试）。
* 冻结资产来源：
  * `experiments/models/deliveries/hybrid_five_unit_three_facies_20261123/data/`
    （mesh / controls / samples）
  * `experiments/validation_20261203/engineering_anchors/results/`（terrain / road support）
* 依赖版本锁定见 `requirements.txt`（对齐 `environment.yml`）。

## 8. 已知限制 / OPEN QUESTIONS

1. **gridSpacing 的非 200 分支是非论文口径。** 冻结 TIN 是论文产物的一部分；重建网格
   只保证管线可运行，不保证与论文数字可比。`data/manifest.json` 的
   `mesh_spacing_m` 会写实际值。
2. **margin 在 B 管线没有原生语义。** 本引擎定义为"相对 200 m 的额外外扩"，默认
   200 直接复用冻结网格；修改后网格范围变化，需要重新评估边界孔覆盖。
3. **displayScale 通过后处理缩放 z20 GLB** 实现，文件仍沿用 `*_z20.glb` 命名
   （Java/前端契约不变）；catalog 的 `origin_restore.display_recommendation.z_scale`
   写实际倍率。
4. **pinchThreshold 的无修正/非默认分支复刻了 `ordered()` 的四行逻辑**（锥形收敛
   仍为 1800 m、底面 1041 m、`BOTTOM+0.150001` 煤底保护写死）。这些属于评估 §2.4
   第三层"不开放"的方法定义。
5. **B 管线是锦界固定输入口径。** 换矿需要重做 CAD 图层映射、目标煤层识别与近孔校准；
   双表推导只覆盖界面/样本结构，不能替代矿区特定的地质解释（尤其煤 2-2 实测标记）。
6. **外部修正的平面错位不会被 bias 吸收。** 评估 §4.2 建议增加"近孔残差中位数"
   闸门；当前引擎只校验近孔数 ≥8 与表可读性，未做残差闸门。
7. **数值可复现性依赖单线程 BLAS。** 引擎已复刻论文入口的 `threadpool_limits(1)`；
   跨 numpy/scipy/sklearn 版本仍可能有 1e-10 级差异（评估 §4.2 待核项）。
8. **`backend/modeling_engine/package_builder.py:410` 的 `catalog.spacing_m=100.0`
   属管线 A，本引擎不调用。** 业主已拍板 B 管线；B 侧对应的硬编码是 12-04 build
   写出的 `data/manifest.json:mesh_spacing_m=200` 与冻结 TIN 本身。引擎在非默认
   网格分支会把该字段改写为实际间距，默认分支保持 200。
9. **"调用 12-04 入口"的实现方式**：wrapper 导入
   `build_gpr_engineering_delivery_20261204` 模块并调用其 `build(out)`，在调用前
   替换 `FILES` / `prepare` / `ENGINEERING_RESULTS` / `corrections` 等模块级符号。
   这样既复用了入口的全部建模/导出/核验逻辑，又不需要修改 E:/thesis 源码。
   `sys.path`、`threadpool_limits(1)` 与 12-04 的 `__main__` 保持一致。

## 9. OPEN QUESTIONS（需业主/建模方拍板）

1. **以哪套环境作为逐字节复现的权威口径？** 实测 `model_env` 与
   `environment.yml` 版本不一致（numpy 2.3.3 vs 2.1.3 等）。本机 `model_env`
   可 72/72 复现冻结交付；容器按 `environment.yml` 有 ~2e-10 m 漂移。
   建议以实测 `model_env` 重写依赖锁定，或提供 conda 环境镜像。
2. **B 管线的 `margin` 语义**：冻结 TIN 固定 12800 m 见方，没有"边界外扩"参数。
   当前定义为"相对 200 m 的额外外扩"；若业主要求 A 管线式 bbox+padding，需要
   重新生成网格并重做论文数字对照。
3. **`gridSpacing` 是否允许非 200？** 200 是论文口径；100 会让节点数 ×4、耗时显著
   增加，且产物不可与论文数字直接比较。面板是否只读/枚举，需要产品决定。
4. **外部修正的平面错位闸门**：评估建议用"近孔残差中位数 ≤ 阈值"拦截错位支持表；
   当前只校验近孔数 ≥8。
5. **换矿可移植性**：B 管线绑定锦界 CAD 图层与煤 2-2 标记；双表推导只覆盖结构，
   不承诺自动适配新矿。
6. **z20 命名**：`displayScale ≠ 20` 时文件仍叫 `*_z20.glb`（保持 Java/前端契约），
   是否改名为 `display/` 需要前端确认。
