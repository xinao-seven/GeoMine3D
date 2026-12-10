# M02 引擎验证记录（2026-12-10，v0.1.1）

运行环境口径见 [ENVIRONMENT.md](ENVIRONMENT.md)：**逐字节复现以实测 `model_env` 为准**，
镜像依赖锁为 `requirements.lock.txt`，Python 3.12.11。

| 组件 | 版本 |
|---|---|
| numpy / pandas / scipy | 2.3.3 / 2.3.3 / 1.16.2 |
| scikit-learn / pyvista / vtk | 1.8.0 / 0.46.3 / 9.5.2 |
| trimesh / py3dtiles / pykrige | 4.11.0 / 12.1.1 / 1.7.2 |
| 论文代码 | `E:/thesis` @ `48f8f0e4c73e7b1b867d80208d12ca3eff2e5652`（vendor 副本） |

论文入口在 `__main__` 中使用 `threadpool_limits(limits=1)`；引擎已复刻。
**这是同平台逐字节复现的前提**：未限制 BLAS 线程时，GP 结果会出现 ~3e-10 的差异。

---

## 1. 默认参数：与冻结交付的算法一致性

```powershell
python -B run_engine.py --params examples/params.default.json --out _runs/default-v2
```

参数：`gridSpacing=200, margin=0, pinchThreshold=0.15, displayScale=20,
externalCorrections=on, externalCorrectionResidualThreshold=18`。

结果：

* 退出码 0；耗时 **82.9 s**；72 个产物文件；`thesisProfile=true`，偏离项为空。
* 与 `E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204`
  对比（排除 `visual_smoothing/`，该目录由后续平滑/出图脚本生成）：

```json
{"identical": 69, "annotated_equivalent": 3, "different": 0, "missing": 0,
 "skipped": 4, "model_artifacts_identical": true, "total_accounted": 72}
```

* 69 个算法产物（catalog 之外的 GLB/VTU/npz/CSV/checks）逐字节一致。
* 3 个元数据文件（`data/manifest.json`、`explicit/catalog.json`、
  `hybrid/catalog.json`）仅多出任务要求的 `thesisProfile` /
  `thesisProfileDeviations` / `external_correction` / `engine_parameters` 字段；
  剥离这些字段后与冻结交付完全相同。
* **结论：算法不变；72/72 在"剥离任务新增标注"口径下成立。** 原始字节不可能
  同时满足"新增 thesisProfile"与"与旧交付逐字节一致"。

证据：`docs/evidence/golden-compare.json`。

## 2. 外部修正 off

```powershell
python -B run_engine.py --params examples/params.no-correction.json --out _runs/off-v2
```

* 退出码 0；90.2 s（与容器运行并发）；`thesisProfile=false`，偏离项
  `externalCorrections=off（论文 on）`。
* `data/manifest.json` / 两份 catalog / `engine/manifest.json` 均写
  `external_correction.requested="off"`、`enabled=false`、`degraded=false`。
* `data/surfaces.npz` 的 `drill_only` 与 on 模式**完全相同**；`final` 最大差
  **74.45 m**（地形修正量级），符合"off = 钻孔插值 + 锥形收敛 + 保序"的无修正臂。
* 关闭模式是正常成功态，不产生 warning/失败。

## 3. 外部修正平面错位闸门

真实支持表：

* `road_residual_stats`：bias 0.668 m，`median(|resid − bias|)` = **0.849 m**，
  128 个近孔。
* 0.849 < 18 → 保持 `externalCorrections=on`，`degraded=false`。

倾斜错位支持表（`z += (x − x̄)/1000 × 10 m`，即 10 m/km）：

* `median(|resid − bias|)` = **21.44 m** > 18 → 自动降级。
* 端到端运行（`gridSpacing=400` 加速，26.8 s）结果：
  * `external_correction`: `requested="on"`, `enabled=false`, `degraded=true`,
    `residualMedianM=21.44`, `thresholdM=18`；
  * `engine/manifest.json` 与 `engine/result.json` 的 `diagnostics`：
    `EXTERNAL_CORRECTION_DEGRADED`，"因近孔残差超阈值降级…"；
  * `thesisProfile=false`，偏离项
    `externalCorrections=off（请求 on，近孔残差超阈值降级）` 与 `gridSpacing=400`。
* 单测 `GateTest` 覆盖两分支；常量高程偏移会被 bias 吸收、不触发（设计如此）。

脚本/单测：

```powershell
python -B -m unittest tests.test_engine.GateTest -v
```

## 4. 非默认几何参数

### 4.1 pinchThreshold=0.2 / displayScale=10

```powershell
python -B run_engine.py --params examples/params.custom.json --out _runs/custom-v2
```

* 退出码 0；87.1 s；`thesisProfile=false`，偏离项 `pinchThreshold=0.2`、
  `displayScale=10`。
* `final` 曲面与默认 0.15 相比最大差 **0.1996 m**；保序后 crossing = 0。
* `z20/model_combined_z20.glb` 与真实比例 GLB 的 extents 比 = `[1, 1, 10]`；
  catalog `display_recommendation.z_scale=10`；文件名保持 `*_z20.glb`。

### 4.2 gridSpacing=400 / margin=300（网格重建）

```powershell
python -B run_engine.py --params examples/params.grid.json --out _runs/grid-v2
```

* 退出码 0；26.8 s；1225 节点 / 2304 三角形（35×35；默认 4225 / 8192）。
* 请求半宽 `6400 + 300 = 6700 m`，向上取整到 400 m 整格 → 实际 bounds **±6800 m**。
* `data/manifest.json` 的 `mesh_spacing_m` 改写为 **400**。
* `thesisProfile=false`，偏离项 `gridSpacing=400`、`margin=300`。

> 非默认分支是非论文口径：冻结 TIN 是论文产物的一部分；重建网格只证明参数链路生效。

## 5. 示例任务目录（双表推导）

```powershell
python -B run_engine.py --input examples/input --params examples/params.default.json --out _runs/input-v2
```

* 退出码 0；84.0 s；`thesisProfile=true`。
* 推导 controls 与冻结版本 **947 个实测点逐一相等（max |dz| = 0.0）**，观测数
  `{0:182, 1:182, 2:182, 4:31, 5:31, 9:182, 10:157}` 完全一致。
* 与默认运行对比：仅 `data/interface_controls.csv` 与元数据序列化/来源键不同；
  所有 GLB / VTU / npz / checks 一致。

## 6. 退出码与单测

| 场景 | 退出码 |
|---|---:|
| 参数越界 | 2 |
| 输出目录已有完成产物 | 7 |

```powershell
python -B -m unittest discover -s tests -t . -v
# 11 个用例：参数、网格、双表推导、闸门两分支、thesisProfile
```

## 7. 容器（v0.1.1）

镜像：

```text
geomine3d/modeling-engine:0.1.1
id: sha256:b36ac58ad1ed695b4f6730a76475bd3e9735ab24a097c1af476c34cfb4972811
size: 1.7 GB（docker images）
python: 3.12.11
numpy/scipy/sklearn/pandas/pyvista/vtk/trimesh:
  2.3.3 / 1.16.2 / 1.8.0 / 2.3.3 / 0.46.3 / 9.5.2 / 4.11.0
```

构建：

```powershell
docker build -t geomine3d/modeling-engine:0.1.1 modeling-engine
```

运行：

```powershell
docker run --rm -v "<abs>/_runs/docker-v2:/out" geomine3d/modeling-engine:0.1.1 `
  --params /opt/modeling-engine/examples/params.default.json --out /out
```

结果：

* 退出码 0；**61.8 s**；72 个产物文件；`thesisProfile=true`；provenance 校验通过。
* 与冻结交付对比：**33 个文件逐字节一致，1 个标注等价，2 个仅 CRLF/LF 差异
  （README.md、data/field_config.json），36 个有数值差异**。
* 差异量级：`surfaces.npz` 最大 **1.99e-10 m**；体积差 ~0.0002%；
  hybrid 四面体数 2,602,939（Windows 2,602,964，少 25 个）。
* 原因：**跨操作系统平台差异**。容器已使用与 `model_env` 完全相同的
  Python 3.12.11 与 numpy/scipy/sklearn/vtk 版本；用最小 GP 探针在 Windows 与
  容器内复跑，预测值仍有 ~1.7e-11 的差异，且 `OPENBLAS_CORETYPE=Generic`、
  `NPY_DISABLE_CPU_FEATURES=AVX512*` 均不能消除 —— 属 glibc 与 MSVCRT 的
  libm/BLAS 实现差异，Linux 容器无法与 Windows 产出逐字节一致。
* **结论**：容器方案算法等价（差异 ≤2e-10 m），但逐字节复现的锚点是 Windows
  `model_env`。若必须容器内逐字节一致，需要使用 Windows 容器或接受该容差。
  容器自身的重复运行确定性见 §7.1。

### 7.1 容器重复运行确定性

同一镜像（`b36ac58a…`）连续跑两次，排除 `engine/`（时间戳/耗时天然不同）后：

```json
{"identical": 72, "annotated_equivalent": 0, "different": 0, "missing": 0,
 "skipped": 2, "model_artifacts_identical": true, "total_accounted": 72}
```

**容器内 72/72 逐字节一致**（容器 vs 容器），说明镜像本身确定、可重复。
与 Windows 冻结交付的差异是跨 OS 平台差异（§7），不是运行间抖动。

证据：`docs/evidence/docker-determinism.json`。

## 8. thesisProfile 判据

| 条件 | 默认运行 | off | 闸门降级 | custom | grid |
|---|---|---|---|---|---|
| gridSpacing=200 | ✓ | ✓ | ✗ (400) | ✓ | ✗ (400) |
| margin=0 | ✓ | ✓ | ✓ | ✓ | ✗ (300) |
| pinchThreshold=0.15 | ✓ | ✓ | ✓ | ✗ (0.2) | ✓ |
| displayScale=20 | ✓ | ✓ | ✓ | ✗ (10) | ✓ |
| externalCorrections=on（有效） | ✓ | ✗ | ✗ | ✓ | ✓ |
| provenance 匹配 | ✓ | ✓ | ✓ | ✓ | ✓ |
| **thesisProfile** | **true** | false | false | false | false |

`thesisProfile` 与偏离项同时写入 `data/manifest.json`、`explicit/catalog.json`、
`hybrid/catalog.json` 顶层和 `engine/manifest.json`；只标记、不拦截。

## 9. 已知限制

1. 跨 OS 逐字节复现不可达（§7）；同 OS 的 `model_env` 是复现锚点。
2. `gridSpacing` / `margin` 非默认分支是非论文口径，`thesisProfile=false`。
3. `margin` 在 B 管线没有原生语义，定义为冻结范围之外的额外外扩（默认 0）。
4. `displayScale` 通过后处理缩放 `z20/*.glb` 实现，文件名保持 `*_z20.glb`。
5. B 管线是锦界固定输入口径；换矿需重做 CAD 图层映射与近煤校准。
6. 闸门只衡量 bias 之外的残差离散度；常量高程偏移被 bias 吸收、不触发。
7. 元数据新增 `thesisProfile` 后，原始字节不再可能 72/72；口径为
   "69 逐字节 + 3 剥离标注后等同"。
