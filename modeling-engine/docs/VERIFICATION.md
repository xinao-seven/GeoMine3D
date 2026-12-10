# M02 引擎验证记录（2026-12-10）

运行环境（本机）：

| 组件 | 版本 |
|---|---|
| Python | 3.12.11（`D:/anaconda/envs/model_env/python.exe`） |
| numpy | 2.3.3 |
| pandas | 2.3.3 |
| scipy | 1.16.2 |
| scikit-learn | 1.8.0 |
| pyvista | 0.46.3 |
| trimesh | 4.11.0 |
| 论文代码 | `E:/thesis` @ `48f8f0e4c73e7b1b867d80208d12ca3eff2e5652`（vendor 副本） |

论文入口在 `__main__` 中使用 `threadpool_limits(limits=1)`；引擎已复刻该设置。
**这是逐字节复现的前提**：未限制 BLAS 线程时，GP 结果会出现 ~3e-10 的差异。

---

## 1. 默认参数：与冻结交付逐字节一致

命令：

```powershell
python -B run_engine.py --params examples/params.default.json --out _runs/default
```

参数：`gridSpacing=200, margin=200, pinchThreshold=0.15, displayScale=20, externalCorrections=on`。

结果：

* 退出码 0；耗时 **79.8 s**；产物 72 个文件。
* 与 `E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204`
  对比（排除 `visual_smoothing/`，该目录由后续平滑/出图脚本生成，不属于 12-04 build）：

```json
{"identical": 72, "different": 0, "missing": 0, "skipped": 4,
 "manifest_semantic_equal": true, "algorithm_invariant_excluding_manifest": true}
```

`data/manifest.json` 通过"暂存路径 → 论文仓库路径"的键名还原后**逐字节一致**
（`source_sha256` 的 5 个哈希值与原产物相同）。所有 catalog / GLB / VTU / npz /
checks.json 哈希一致，说明默认参数下算法不变。

证据：`docs/evidence/golden-compare.json`；各次运行的引擎清单摘要见
`docs/evidence/engine-manifests.json`。

## 2. 外部修正 off

命令：

```powershell
python -B run_engine.py --params examples/params.no-correction.json --out _runs/off
```

结果：

* 退出码 0；耗时 **81.6 s**；72 个产物文件。
* `data/manifest.json` 与 `hybrid|catalog.json` 均写入：

```json
"external_correction": {"enabled": false, "terrain": false, "road": false, "note": "未启用外部修正"}
```

* `verification/checks.json`：`before_final_order_crossing_nodes=0`，
  `after_final_order_crossing_nodes=0`；地表相对钻孔插值的 RMS 差为 **0.0**，
  说明地形/巷道修正确实未参与。
* 与 on 模式对比：`data/surfaces.npz` 的 `drill_only` 数组**完全相同**（差值 0），
  `final` 最大差 **74.45 m**（地形修正量级），符合"off = 钻孔插值 + 锥形收敛 + 保序"的
  无修正臂定义。
* 关闭模式下 `externalCorrections=off` 属正常成功态，不产生 warning/失败。

## 3. 非默认几何参数生效

### 3.1 pinchThreshold = 0.2 / displayScale = 10

```powershell
python -B run_engine.py --params examples/params.custom.json --out _runs/custom
```

* 退出码 0；80.2 s。
* `final` 曲面与默认 0.15 相比最大差 **0.1996 m**（阈值改变导致的尖灭折叠量），
  保序后 crossing = 0。
* `z20/model_combined_z20.glb` 相对真实比例 GLB 的 extents 比为 `[1, 1, 10]`；
  `catalog.origin_restore.display_recommendation.z_scale = 10.0`，并追加说明 note。
* `data/manifest.json` 的 `engine_parameters` 记录全部参数。

### 3.2 gridSpacing = 400 / margin = 300（网格重建）

```powershell
python -B run_engine.py --params examples/params.grid.json --out _runs/grid
```

* 退出码 0；**25.6 s**；1156 节点 / 2178 三角形（默认 4225 / 8192）。
* 请求半宽 `6400 + (300−200) = 6500 m`，规则网格向上取整到 400 m 的整数格，
  实际 catalog bounds = **±6600 m**（默认 ±6400 m）。
* `data/manifest.json` 的 `mesh_spacing_m` 由引擎改写为 **400**（不再谎报 200），
  并写入 `engine_parameters`。
* crossing 88 → 0，体积残差 1.2e-16。

> 该分支是非论文口径：冻结 TIN 是论文产物的一部分；重建网格只证明参数链路生效，
> 不用于与论文数字对比。

## 4. 示例任务目录（双表推导）

```powershell
python -B run_engine.py --input examples/input --params examples/params.default.json --out _runs/input
```

* 退出码 0；88.4 s（与容器运行并发，单跑约 80 s）。
* `examples/input` 的 182 孔双表由冻结 controls 反推；引擎推导出的 controls 与冻结
  版本 **947 个实测点逐一相等（max |dz| = 0.0）**，观测数
  `{0:182, 1:182, 2:182, 4:31, 5:31, 9:182, 10:157}` 完全一致。
* 与默认运行对比（排除 `engine/`）：**70/72 文件哈希一致**，仅
  `data/interface_controls.csv`（推导版含 NaN 未观测行、序列化格式不同）与
  `data/manifest.json`（输入来源哈希不同）不同；所有 GLB / VTU / npz / checks.json
  一致，说明双表推导路径复现了同一模型。
* 样本因示例未提供 `facies` 映射，按契约回退到 `assets/training_samples.csv`。

## 5. 退出码

| 场景 | 命令 | 退出码 |
|---|---|---:|
| 参数越界 | `--params _runs/bad-params.json` | 2 |
| 输出目录已有完成产物 | `--out _runs/default` | 7 |

## 6. 单元测试

```powershell
python -B -m unittest discover -s tests -t . -v
```

5 个用例通过：参数默认值/校验、规则网格节点与编号、示例双表推导 controls。

## 7. 容器内运行

构建：

```powershell
docker build -t geomine3d/modeling-engine:0.1.0 modeling-engine
# [15/15] exporting to image ... DONE，退出码 0
```

运行（内置 vendor 管线与冻结资产，不挂载 E:/thesis）：

```powershell
docker run --rm -v "<abs>/_runs/docker:/out" geomine3d/modeling-engine:0.1.0 `
  --params /opt/modeling-engine/examples/params.default.json --out /out
```

结果：

* 退出码 0；**61.6 s**；72 个产物文件；stdout 协议行与 stderr 诊断分离。
* 容器内 provenance 校验通过（27 个文件 SHA-256 与 `vendor/provenance.json` 一致）。
* 与冻结交付对比：**33 个文件哈希一致，39 个不同**；`data/manifest.json`
  语义相等（输入 SHA-256 相同）。
* 差异量级：`surfaces.npz` 最大 **1.99e-10 m**；体积差 ~0.0002%；
  hybrid 四面体数 2,602,939（本地 2,602,964，少 25 个）。

**原因**：`environment.yml` 的锁定版本并不是产出冻结交付的实际环境。实测
`model_env` 为 numpy 2.3.3 / scipy 1.16.2 / pyvista 0.46.3 / trimesh 4.11.0 /
py3dtiles 12.1.1 / pykrige 1.7.2，而 `environment.yml` 写的是 2.1.3 / 1.16.3 /
0.46.4 / 4.10.1 / 12.0.0 / 1.7.3；另外 pip wheel 与 conda 的 BLAS 构建也可能不同。

**结论**：容器方案"跑通且算法等价"，但**逐字节复现的锚点是本机 `model_env`**。
详见 OPEN QUESTION #1。

## 8. 已知限制

见 [../README.md](../README.md) §8。重点：

1. `gridSpacing` / `margin` 的非默认分支是非论文口径。
2. `margin` 在 B 管线没有原生语义，定义为相对 200 m 的额外外扩。
3. `displayScale` 通过后处理缩放 `z20/*.glb` 实现，文件名保持 `*_z20.glb` 契约。
4. B 管线是锦界固定输入口径，换矿需要重做 CAD 图层映射与近孔校准。
5. 外部修正的平面错位未做残差闸门（评估 §4.2 建议）。
6. **环境口径（OPEN QUESTION）**：冻结交付与 `environment.yml` 不一致；
   逐字节复现需使用实测的 `model_env`（或以其为准重写依赖锁定）。
