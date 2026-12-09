# F2 · BVH 拾取加速与改造前后性能实测

> 2026-12-09 · GeoMine3D 前端（Vue 3 + TypeScript + Three.js r183）
> 方案依据：`05_方案_第五章系统_Java后端与简历.md` §5 F2
> 实测原始数据：`docs/bvh-benchmark/raw/`

## 0. 结论先行

| 指标（本机，全样本 282 点 × 3 轮） | 改造前（原生逐三角形 raycast） | 改造后（BVH + firstHitOnly） | 提升 |
|---|---:|---:|---:|
| 选择/悬停 单次拾取 P50 | **57.82 ms** | **0.84 ms** | **68.8×** |
| 选择/悬停 单次拾取 P95 | **60.50 ms** | **0.99 ms** | **61.1×** |
| 测距 单次拾取 P50 | **61.42 ms** | **0.835 ms** | **73.6×** |
| 测距 单次拾取 P95 | **68.09 ms** | **1.02 ms** | **66.8×** |
| 测距一次完整测量（两点）P50 | **122.92 ms** | **1.69 ms** | **72.9×** |
| 交互帧率（每帧 1 次拾取 + 渲染，无 rAF 上限） | **16.22 FPS** | **953.62 FPS** | **58.8×** |
| 交互帧率（保留 headless 默认 rAF ≈100Hz） | 16.41 FPS | 99.95 FPS | 6.1× |

**低端机模拟（Chrome DevTools CPU 4× 降频，282 点 × 1 轮）**：

| 指标 | 改造前 | 改造后 | 提升 |
|---|---:|---:|---:|
| 单次拾取 P50 | 264.52 ms | **4.29 ms** | 61.7× |
| 单次拾取 P95 | 296.37 ms | **6.19 ms** | 47.9× |
| 一次测距（两点）P50 | 581.77 ms | **8.08 ms** | 72.1× |
| 交互帧率 | 3.63 FPS | **184.82 FPS** | 50.9× |

一句话：**合并地层 + 井巷共 1,104,036 个三角形时，单次拾取从约 58 ms 降到 0.84 ms；4× CPU 降频下从 265 ms 降到 4.3 ms。** 60Hz 显示器上，改造前连 20 FPS 都不到，改造后稳定满帧。

---

## 1. 环境

| 项 | 值 |
|---|---|
| CPU | AMD Ryzen 5 5600（6 核 12 线程） |
| GPU | NVIDIA GeForce RTX 4060（8 GB） |
| 内存 | 15.95 GB |
| 系统 | Windows 10 Pro 22H2（10.0.19045） |
| 浏览器 | Google Chrome 158.0.8127.108（headless=new） |
| WebGL | ANGLE / Direct3D11，`NVIDIA GeForce RTX 4060` |
| 画布 | 1280 × 720，devicePixelRatio = 1 |
| Node | v24.18.0 |

说明：

- 拾取是纯 CPU 行为，headless 浏览器不影响 raycast 计时；FPS 另外用真实 GPU（非 SwiftShader）测量，并在每帧 `gl.finish()` 把 GPU 时间计入。
- 低端机数据来自 Chrome DevTools 的 `Emulation.setCPUThrottlingRate(4)`，不是真实低端设备；它按比例放慢主线程，用于验证“CPU 慢时 BVH 的相对收益”，绝对值需以目标机器实测为准。

## 2. 场景与样本

### 2.1 场景（`tools/bvh-benchmark/page/bench.js`）

直接加载交付包里的真实 GLB，不造几何：

| 模型 | 文件 | 网格数 | 三角形数 |
|---|---|---:|---:|
| 合并地层 | `model_combined.glb` | 14 | 739,548 |
| 巷道 | `roadways.glb` | 1 | 332,712 |
| 工作面 | `working_faces.glb` | 1 | 31,776 |
| **合计** | | **16** | **1,104,036** |

与前端加载器保持一致的语义：

- 地层用 `MeshLambertMaterial(side = DoubleSide)`，井巷用 `MeshPhongMaterial(side = FrontSide)`；
- 每个地层网格按 `StratumModelLoader` 的做法挂一层 `EdgesGeometry` 线框（`visible = false`，但 Raycaster 不做可见性剪枝，仍会计入拾取成本，共 18,628 条边）；
- 模型组 `scale.z = 20`，外层 `geoRoot.rotation.x = -π/2`，相机 50° FOV，取景公式与 `remoteControl.fitView` 一致（distanceFactor 1.15）。

改造边界：场景、相机、控制器、GLTF 加载、材质/图层流程全部复用原有引擎；F2 只新增 BVH 建树/释放与拾取射线配置。

### 2.2 拾取点（固定种子 `0x5eedb3f2`）

| 类别 | 数量 | 生成方式 |
|---|---:|---|
| uniform | 150 | 按三角形数加权选网格，在随机三角形上取随机重心坐标点，投影到屏幕 |
| hotspot | 60 | 巷道 / 工作面 / L12 煤层的表面点，模拟用户真正会点的位置 |
| grid | 72 | 12 × 6 屏幕网格，包含射线打空的情况 |
| **合计** | **282** | 同一批 NDC 坐标在两种模式下复用 |

每点重复 3 轮，选择/悬停场景共 846 个计时样本；命中率 76.24%（645/846 命中，其余为背景射线）。

### 2.3 两种模式

- **改造前**：`THREE.Mesh.prototype.raycast`（three.js 原生逐三角形求交），`intersectObjects(roots, true)` 收集全部交点。
- **改造后**：`geometry.computeBoundsTree()` + `acceleratedRaycast`，Raycaster 设 `firstHitOnly = true`，每个网格只取最近交点，再由 `intersectObjects` 全局排序。
- **对照**：建树会重排 geometry 的 index（三角形顺序），因此额外测一轮“建树后的原生 raycast”，用于排除索引顺序对计时的干扰。

计时包含 `intersectObjects` + 业务对象回溯（与 `SelectionManager._pickObjectByEvent` 一致），单位 ms。

## 3. 实测结果

### 3.1 选择 / 悬停（282 点 × 3 轮 = 846 样本）

| 统计量 | 改造前 | 改造后 | 提升 |
|---|---:|---:|---:|
| 均值 | 44.55 ms | 0.86 ms | 51.8× |
| P50 | 57.82 ms | 0.84 ms | 68.8× |
| P95 | 60.50 ms | 0.99 ms | 61.1× |
| P99 | 64.23 ms | 1.10 ms | 58.4× |
| 最大值 | 78.87 ms | 1.53 ms | 51.7× |

只看命中样本（645 个）：

| 统计量 | 改造前 | 改造后 |
|---|---:|---:|
| P50 | 58.09 ms | 0.845 ms |
| P95 | 61.15 ms | 1.00 ms |

均值低于 P50 是因为 72 个屏幕网格点里有约 1/3 打空；打空射线两种模式都便宜，P50/P95 更能代表真实点击。

建树后的原生 raycast 对照：P50 61.17 ms、P95 63.69 ms，与改造前的 57.82/60.50 ms 同一量级，说明收益来自 BVH，而不是索引重排。

### 3.2 测距工具（141 对点 × 2 轮）

测距工具每次测量要拾取起点和终点。单次拾取：

| 统计量 | 改造前 | 改造后 | 提升 |
|---|---:|---:|---:|
| P50 | 61.42 ms | 0.835 ms | 73.6× |
| P95 | 68.09 ms | 1.02 ms | 66.8× |

一次完整测量（两次拾取 + 距离计算）：

| 统计量 | 改造前 | 改造后 | 提升 |
|---|---:|---:|---:|
| P50 | 122.92 ms | 1.69 ms | 72.9× |
| P95 | 134.35 ms | 2.00 ms | 67.2× |

### 3.3 交互帧率

每帧执行 1 次拾取、1 次渲染、1 次 `gl.finish()`，相机缓慢环绕，连续 4 秒 × 2 组取中位数。

| 运行方式 | 改造前 | 改造后 |
|---|---:|---:|
| 解除 rAF 上限（主线程吞吐） | **16.22 FPS** | **953.62 FPS** |
| 保留 headless 默认 rAF（约 100Hz） | 16.41 FPS | 99.95 FPS |

结论：

- 改造前单帧被 58 ms 的 raycast 拖住，只有约 16 FPS；
- 改造后单帧主线程开销约 1 ms，远低于 60Hz 的 16.7 ms 预算；
- 真实 60Hz 显示器上的帧率 = min(实测值, 60)，即**改造前约 16 FPS、改造后满帧 60 FPS**。

### 3.4 BVH 构建成本与内存

| 项 | 数值 |
|---|---:|
| 建树总耗时（16 网格 / 1,104,036 三角形） | **263.6 ms** |
| 库内 `estimateMemoryInBytes` 合计 | **37.26 MiB**（约 35 B/三角形） |
| 全场景 `refit()` 一次 | 39.27 ms |
| 显式 GC 后 `usedJSHeapSize` 变化 | +8.52 MB |
| 显式 GC 后 `measureUserAgentSpecificMemory` 变化 | +9.12 MB |
| `renderer.info.memory.geometries` | 16 → 16（BVH 不增加 GPU 几何体） |
| `renderer.info.memory.textures` | 0 → 0 |

说明：`estimateMemoryInBytes` 会遍历 BVH 的所有内部缓冲做上界式估算，数值偏保守；浏览器侧计量（显式 GC 后）约 +9 MB。两者口径不同，简历里建议写“BVH 额外内存约 10 MB 量级（库估算上界 37 MiB）”，不要只引一个数。

建树耗时主要来自大网格：

| 网格 | 三角形 | 建树耗时 | 估算内存 |
|---|---:|---:|---:|
| 巷道 `geometry_0` | 332,712 | 84.31 ms | 11.38 MiB |
| L01–L14（14 层） | 739,548 | 170.57 ms | 24.95 MiB |
| 工作面 `geometry_0` | 31,776 | 7.67 ms | 0.93 MiB |

真实应用冒烟测试（只加载 `model_combined.glb`，14 网格 / 739,548 三角形）：建树 **171.5 ms**，发生在“模型加载中”遮罩期间。

### 3.5 低端机模拟（CPU 4× 降频）

| 指标 | 改造前 | 改造后 | 提升 |
|---|---:|---:|---:|
| 选择/悬停 P50 | 264.52 ms | **4.29 ms** | 61.7× |
| 选择/悬停 P95 | 296.37 ms | **6.19 ms** | 47.9× |
| 测距单次拾取 P50 | 290.59 ms | 4.01 ms | 72.5× |
| 一次测距（两点）P50 | 581.77 ms | 8.08 ms | 72.1× |
| 交互帧率 | 3.63 FPS | 184.82 FPS | 50.9× |
| BVH 建树 | — | 1,315 ms | — |
| 全场景 refit | — | 187.2 ms | — |

4× 降频下建树涨到 1.3 s，仍是一次性加载成本；拾取收益基本按 CPU 比例放大。

## 4. 拾取语义一致性验证

### 4.1 逐点对比（282 点，同一 index 顺序：建树后原生 raycast vs BVH）

| 项 | 结果 |
|---|---:|
| 命中业务对象不一致 | **0** |
| 命中点最大坐标差 | **0 m** |
| 工程坐标最大差（式 5-2 反算） | **0 m** |
| `faceIndex` 不一致 | **0** |
| 交点数量不一致 | 215（`firstHitOnly` 只保留每网格最近交点，预期行为） |

`faceIndex` 在“改造前 vs 改造后”的直接对比中有 211 个点不同，唯一原因是 `computeBoundsTree()` 会重排 geometry 的 index（三角形顺序），不是命中结果变化。已确认 `GeoMine3D/src` 中没有任何代码读取 `faceIndex`。命中点与业务对象完全一致。

### 4.2 测距读数

- 显示距离（场景世界坐标，含 20× 竖向夸张）：212 对可比样本，最大差 **0 m**；
- 工程距离（反算真实坐标后）：最大差 **0 m**。

工程坐标反算公式（实测脚本 `worldToEngineering`）：

```
world --(geoRoot 逆旋转)--> (x, y, z_display)
x_eng = x + 37428072.485（catalog.origin_restore.x_origin_m）
y_eng = y + 4300144.085
z_eng = z_display / 20 + 1149.980019...
```

用真实顶点做往返自检，最大误差 **0 m**（`sanity.engineeringRoundTripMaxDeltaM`）。

**现状说明**：当前测距工具只显示距离，`start/end` 以场景本地坐标存入 `sceneStore`，UI 上还没有工程坐标读数（方案里属于 F3 的“测距/拾取显示工程坐标读数”）。F2 保证的是：命中点完全不变，因此后续无论按式 5-2 怎么反算，读数都不会因 BVH 改变。实测脚本已经把反算路径跑通并做了零差校验。

### 4.3 真实应用冒烟测试

`tools/bvh-benchmark/app-smoke.mjs` 跑的是真正的应用（Vite dev + `/workspace/local`），不是 bench 页面：

| 检查项 | 结果 |
|---|---|
| `StratumModelLoader` 加载 `model_combined.glb` 后 BVH 建树 | 14 网格 / 739,548 三角形 / 171.5 ms |
| 画布中心点击能否选中业务对象 | 选中 `bvh-smoke::0`（L01，type=stratum） |
| `removeModel` 后 BVH 存活数 | 14 → **0** |
| `removeModel` 后 `renderer.info.memory.geometries` | 18 → **4**（回到加载前基线 4） |

### 4.4 资源释放（3 次加载 → 建树 → 销毁循环）

| 轮次 | 加载后 geometry 数 | 销毁后 geometry 数 | 建树数 | 销毁后存活 BVH |
|---|---:|---:|---:|---:|
| 1 | 32 | 16 | 16 | 0 |
| 2 | 32 | 16 | 16 | 0 |
| 3 | 32 | 16 | 16 | 0 |

`renderer.info.memory.geometries` 每次都回到基线 16，BVH 全部释放；没有随加载/卸载增长。

## 5. 代码改动

| 文件 | 说明 |
|---|---|
| `GeoMine3D/src/three/core/bvh.ts` | **新增**。安装 three-mesh-bvh 原型扩展；`PickRaycaster`（firstHitOnly）；`buildBvhForObject` / `disposeBvhForGeometry` / `refitBvhForGeometry`；存活 BVH 计数。 |
| `GeoMine3D/src/three/managers/ModelManager.ts` | 模型注册时对对象树内普通 Mesh 建 BVH，并记录 `bvh` 统计。 |
| `GeoMine3D/src/three/core/ResourceTracker.ts` | 几何体 dispose 前先 `disposeBoundsTree`，BVH 随网格释放。 |
| `GeoMine3D/src/three/managers/SelectionManager.ts` | 拾取 Raycaster 改为 `PickRaycaster`（firstHitOnly）。 |
| `GeoMine3D/src/three/tools/MeasureTool.ts` | 同上；保证测距落点与选择共用一条拾取路径。 |
| `GeoMine3D/src/three/tools/AnnotationTool.ts` | 同上；标注落点语义不变。 |
| `GeoMine3D/src/three/managers/SettlementManager.ts` | 沉陷位移修改顶点后 `refit()` BVH，避免包围盒过期漏拾取。 |
| `GeoMine3D/src/three/core/remoteControl.ts` | `info().bvh` / `bvhStats()` 暴露存活 BVH 统计，供实测与验收。 |
| `GeoMine3D/src/components/three/SceneCanvas.vue` | 把 `getBvhStats` 接入远程控制桥。 |
| `GeoMine3D/package.json` / `package-lock.json` | 只新增 `three-mesh-bvh: 0.10.0`（peer `three >= 0.159`，兼容现有 three 0.183.2），未升级其它依赖。 |
| `tools/bvh-benchmark/` | **新增**。`serve.mjs`（零依赖静态服务器）、`run.mjs`（Chrome CDP 编排）、`page/`（实测页面）、`app-smoke.mjs`（真实应用冒烟）。 |
| `docs/bvh-benchmark/raw/` | **新增**。本报告引用的原始 JSON。 |

没有改动后端、模型文件或既有工具的业务语义。

### 5.1 关键实现点

- `buildBvhForObject` 跳过 `InstancedMesh`（钻孔柱体）：three-mesh-bvh 的 `acceleratedRaycast` 不支持实例化网格，且钻孔三角形量很小。
- 沉陷位移会原地改 `position`，所以 `SettlementManager.apply` / `restoreBase` 在重算包围体后调用 `refitBvhForGeometry`。
- BVH 额外内存不体现在 `renderer.info`（它只统计 GPU 几何/纹理），因此用 `getBvhStats()` 暴露存活 BVH 数与三角形数，供验收脚本和远程控制桥核对释放。

## 6. 复跑方法

前置：Node 18+（实测 v24.18.0）、Chrome/Edge、本机有 `server/static/models/web_package/` 的 GLB。

```bash
cd GeoMine3D
npm ci

# 回到仓库根目录
cd ..

# 完整样本：282 点 × 3 轮，解除 rAF 上限（推荐作为简历数字）
node tools/bvh-benchmark/run.mjs --label uncapped

# 保留 headless 默认 rAF 节奏（约 100Hz）
node tools/bvh-benchmark/run.mjs --label capped --capped

# 低端机模拟：CPU 4× 降频，1 轮（约 4 分钟）
node tools/bvh-benchmark/run.mjs --rounds=1 --cpu-slowdown=4 --label cpu4x

# 真实应用冒烟：Vite dev + /workspace/local + 点击选中 + 卸载释放
node tools/bvh-benchmark/app-smoke.mjs
```

可选参数：

- `--quick`：116 点 × 1 轮，冒烟用（不满足简历样本量，不要引用其数字）；
- `--headed`：打开可见 Chrome 窗口，调试用；
- `--rounds=N`：覆盖轮数；
- `--cpu-slowdown=N`：Chrome CPU 降频倍数；
- `CHROME_PATH=/path/to/chrome`：指定浏览器。

输出：`docs/bvh-benchmark/raw/f2-bvh-<label>-<时间>.json`，包含逐网格建树、分位数、FPS、内存、语义对比与释放验证。页面状态可通过 `window.__benchStatus` 观察。

实现说明：

- 拾取点种子固定为 `0x5eedb3f2`，同一份代码每次生成同一批点；
- 评分位数使用 `ceil(p/100 * n) - 1` 的最近秩定义；
- FPS 每组 4 秒，取两组中位数；baseline 与 BVH 交替运行，减少温度/GC 偏差；
- 页面统计的 `hitRate`、`hitsOnly`、`controlNativeAfterBuild` 都可从原始 JSON 复核。

## 7. 已知问题与 OPEN QUESTIONS（需业主拍板）

1. **沉陷滑块下的 refit 成本**：全场景 `refit()` 约 39 ms（4× 降频 187 ms），目前放在 `SettlementManager.apply()` 里同步执行，每次拖动滑块都会付一次。若业主觉得沉陷对比拖动变卡，可改为“拖动结束/防抖 120ms 再 refit”；代价是拾取在窗口期内可能用到略旧的 BVH 包围盒。请拍板：**正确性优先（现状）还是交互流畅优先（防抖）**。
2. **测距/拾取的工程坐标读数 UI**：现状测距只显示距离，没有工程坐标读数（属 F3）。F2 已保证命中点与反算结果零差。是否要在 F2 顺手补上读数 UI，还是留给 F3？
3. **BVH 建树时机**：目前同步建树，1.10M 三角形约 264 ms（4× 降频 1.3 s），发生在加载遮罩内。若业主希望加载更顺滑，可换 `GenerateMeshBVHWorker` 放到 Worker 里异步建树，但会引入 worker 资源管理与“BVH 未就绪时回退原生 raycast”的复杂度。是否二期再做？
4. **内存数字口径**：库估算 37.26 MiB，浏览器显式 GC 后约 +9 MB。简历里写哪个？建议写“额外约 10 MB（库估算上界 37 MiB）”，既不虚高也保留可解释性。请业主确认口径。
5. **钻孔 InstancedMesh 不建 BVH**：钻孔三角形量小，当前保持原生 raycast；若后续钻孔数量大幅增加，可考虑按实例做更细的加速。是否需要现在处理？

## 8. 原始数据索引

| 文件 | 内容 |
|---|---|
| `docs/bvh-benchmark/raw/f2-bvh-uncapped-2026-12-09T13-44-16-142Z.json` | 282 点 × 3 轮，解除 rAF 上限（本报告主表） |
| `docs/bvh-benchmark/raw/f2-bvh-capped-2026-12-09T13-47-05-799Z.json` | 282 点 × 3 轮，保留 headless rAF |
| `docs/bvh-benchmark/raw/f2-bvh-cpu4x-2026-12-09T13-56-20-868Z.json` | 282 点 × 1 轮，CPU 4× 降频 |
| `docs/bvh-benchmark/raw/app-smoke-2026-12-09T13-49-20-330Z.json` | 真实应用冒烟（选中 + 释放） |
