# 场景整合：轴剖切封口面 + 辅助模型一键加载

> 2026-12 业主/建模方权威口径。本文记录模型关系结论、实现方式、验证证据与遗留问题。
> 所有命令、截图与数值均可按文中路径复现。

## 1. 模型关系结论（先纠正上一版误判）

### 1.1 正式 12-04 融合包

路径：`backend-java/src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid/`

- 8 个对象：L01、L02、U04F1、U04F2、U04F3、C22、L06、L07；200 m TIN（65×65、8,192 三角形/界面），
  7 界面，底 1041 m。
- **逐对象 GLB 与 `shells/*_shell.glb` 逐字节相同**（用 POSITION buffer 的 sha256 与三角形数逐项核对）：

| 对象 | 顶点 | 三角形 | 渲染轨 POSITION sha256 前 16 位 | 闭合壳 POSITION sha256 前 16 位 |
|---|---:|---:|---|---|
| L01 | 8,403 | 16,828 | `1cc7953b54dd45eb` | `1cc7953b54dd45eb` |
| L02 | 8,105 | 16,272 | `a727acbc2c2d6990` | `a727acbc2c2d6990` |
| U04F1 | 121,485 | 244,636 | `bbee5aa20682f254` | `bbee5aa20682f254` |
| U04F2 | 105,866 | 212,524 | `ba075eb449203584` | `ba075eb449203584` |
| U04F3 | 79,402 | 160,538 | `ae1360eb211f7e8a` | `ae1360eb211f7e8a` |
| C22 | 4,391 | 8,782 | `c2f4a70ec7c65a53` | `c2f4a70ec7c65a53` |
| L06 | 7,945 | 15,886 | `72b13ff120701710` | `72b13ff120701710` |
| L07 | 8,450 | 16,896 | `9ccdfbf7349eb088` | `9ccdfbf7349eb088` |

- 根目录 `model_combined.glb`（13.2 MB）是 **8 个对象表面网格的合并**：GLTF 场景根 `world`
  下挂 L01…L07 八个 mesh，每个 mesh 的 POSITION/三角形数与逐对象 GLB 完全一致；
  合计 692,362 三角形。
- **正式包没有“带内部棱柱壁”的合并模型**。因此不能靠“含内部面版本”做轴向剖切。

### 1.2 历史展示包 `web_package_hybrid5`（不得与 12-04 混用）

- 5 层 / 6 界面 / 100 m 网格，层序 L01–L05，**没有** C22 与 U04F1–F3 三类岩性对象。
- 它是“渲染轨含内部棱柱壁”的旧包：
  - L01 渲染轨 161,957 三角形 vs 闭合壳 65,668 三角形（2.47×）；
  - `model_combined.glb` 是 5 个旧层 mesh 的合并（165,950 顶点 / 819,285 三角形）；
  - `z20/model_combined_z20.glb` 的 x/y 不变、z 精确 ×20（float32 误差 ≤ 1.2e-4）。
- 结论：旧包的 `model_combined.glb` **不是** 12-04 的“剖切用内部面版本”，两者同名文件
  不可互换；本实现不再引用它。

### 1.3 巷道 / 工作面数据源

- 使用 QA 运行时目录（与历史包同名文件哈希不同）：
  - `E:/thesis/thesis_writing/qa/chapter05_geomine3d_20261204/runtime/engineering_layers/roadways.glb`（8.1 MB，278,304 顶点）
  - `.../working_faces.glb`（628 KB，98 个 W001–W098 网格，16,084 顶点）
- 配准文件 `runtime/engineering_alignment.json`：两个资产的 `shift_m = [0, 0, 0.321506]`；
  前端只在加载时施加一次垂向偏移（真实米 ×20 显示倍率），水平不平移。
- 坐标恢复用正式 catalog 原点 `(37428072.485, 4300144.085, 1149.658513)` m；
  原始尺度 GLB 显示 20×，`z20/` 副本倍率只施加一次（metadata `vertical_scale=1`）。

## 2. 实现方式

### 2.1 轴向剖切：在剖切平面处生成封口面（cap）

新增 `GeoMine3D/src/three/managers/AxialCapManager.ts`：

1. 取 `ClipTool` 当前世界裁剪平面（新增 `getPlane()`），沿法向外推 2 cm，
   避开 200 m 规则格网“顶点恰在平面上”的退化相交（与后端剖面求交同一处理）。
2. 遍历已加载的分层对象（逐层或正式包合并模型均可），对每个 mesh 把世界平面
   乘 `matrixWorld` 逆得到局部平面，逐三角形求交；跳过整块同侧三角形。
3. 交线段换回世界坐标，按 5 cm 容差拼环；对每个闭环投影到平面二维基，
   用 `THREE.ShapeUtils.triangulateShape` 三角化，再映射回三维。
4. 封口面统一换到 `geoRoot` 局部坐标，与模型共用 20× 显示倍率；沿保留侧
   偏移 0.5 显示单位避免共面闪烁；颜色取对应地层材质色。
5. 剖切开关/轴/位置/保留侧变化时节流重建（120 ms 合并拖动帧）；关闭剖切或
   切到“任意剖面线”时释放。

实测（正式 12-04 包，8 对象，合并模型已加载）：

| 剖切 | 层数 | 环数 | 三角形 | 构建耗时 |
|---|---:|---:|---:|---:|
| X 竖直面（x=0） | 8 | 29 | 2,927 | 38–56 ms |
| Y 水平面（y=-50） | 8 | — | 6,420 | 45–74 ms |

> 注意：X=0 恰好落在 200 m 网格线上。若不外推平面，只有 3 个非规则岩性体
> （U04F1–F3）能求交；外推 2 cm 后 8 个对象全部得到闭环。这是本次验证发现的
> 关键退化，代码与注释已固化。

### 2.2 剖切语义互斥

- 开启轴向剖切 → 自动关闭剖面填充面、退出两点任意剖面工具；
- 开启剖面填充面 → 自动关闭轴向剖切，封口面释放；
- 两种模式不再叠加裁剪平面，也不会同时出现“填充面 + 封口面”。

### 2.3 后端：辅助模型显式导入 + 交付包可选注册

1. 交付包导入（Python）：`register_models_from_catalog` 在 8 对象之外可选注册
   - `workings` / `workings_glb` → `roadway` / `working_face`
   - `combined_glb` / 根 `model_combined.glb` → `COMBINED`
   - `z20_models` / `z20/model_combined_z20.glb` → `COMBINED_Z20`（`vertical_scale=1`）
   
   catalog 未声明且包内没有这些文件时，行为与旧版完全一致；8 对象契约不变。
2. 显式导入（推荐给 12-04）：`POST /api/v1/projects/{project_id}/auxiliary-models`
   - multipart：`files`（roadways.glb / working_faces.glb / model_combined*.glb）、
     `alignment`（可选 `engineering_alignment.json`）、`z_offset_m`（可选统一偏移）。
   - 内容寻址：`projects/<pid>/auxiliary/<sha256 前16>/<文件名>`；同内容重复导入复用。
   - 资产 identity 仍为 `(project_id, catalog_code)`；v1 版本指向文件并记录 sha256。
   - 配准 `shift_m` 写入 metadata `x/y/z_offset_m` 与 `alignment`，前端只施加一次。
3. 交付包内容指纹新增 `z20/*.glb`，z20 产物也参与内容寻址/版本绑定。

### 2.4 前端：辅助模型一键加载与独立显隐

- 资源面板新增「辅助模型」区：**一键加载**、三行（合并地层 / 巷道 / 工作面）
  各自的加载/移除与独立显隐开关。
- `sceneStore.modelVisibility` 做模型级显隐；与一级图层开关相乘，
  合并地层因此能与其它地层分开开关。
- 三个加载按组串行（`loadRequest` 是单槽位，同时发三个只有最后一个会被消费）。
- `WorkingFaceModelLoader` 应用 `z_offset_m`：真实米 ×20 显示倍率后加到
  `group.position.z`，水平偏移按原值；`z20` 资产 `vertical_scale=1` 不二次放大。

## 3. 验证

### 3.1 构建与既有回归

```bash
cd GeoMine3D && npm run build          # vue-tsc + vite build 通过
node tools/verify-section-fill.mjs     # F1 全部 PASS：8 对象 / 27 环 / 净面积 2,262,880.18 m²
```

`verify-section-fill` 的 8 对象/27 环、洞环保留、面积与 GPU 几何不泄漏断言均未回归。

后端回归：`pytest --ignore=tests/test_modeling_engine.py` → **128 passed**。
（`test_modeling_engine.py` 在当前 Anaconda 环境因 NumPy 1.x/2.x 混编无法收集，
与本次改动无关。）

`verify-java-assets.mjs` **未实机执行**：本机没有启动 Java 18080 与 project 7/version 7。
本次 Java 后端代码零改动，正式包 8 对象/27 环契约未触碰；前端 Java 路径只改了
几何轨文案（渲染轨/闭合壳）与模型级显隐的默认值（默认可见），按代码路径不构成回归。
建议在 Java 环境可用时补跑一次该脚本。

### 3.2 新功能 CDP 冒烟

```bash
# 前置：Python 后端 8000 + dev server 5173 + 已导入正式 12-04 包与 QA 辅助模型
node tools/verify-scene-integration.mjs
```

实测输出（2026-12-10）：

```
[PASS] 合并模型含正式包 8 个对象  meshes=L01,L02,U04F1,U04F2,U04F3,C22,L06,L07
[PASS] 合并地层开关独立隐藏/恢复  {"hidden":true,"shown":true}
[PASS] X 轴剖切生成封口面  layers=8 triangles=2927 buildMs=38.7
[PASS] Y 轴（水平面）剖切生成封口面  layers=8 triangles=6420 buildMs=44.8
[PASS] 剖面填充面在 Python 项目下构建成功  objects=8 rings=27
[PASS] 开启填充面后轴向剖切自动关闭
[PASS] 开启填充面后封口面释放
全部验证通过。
```

截图（`docs/scene-integration-captures/`）：

| 文件 | 内容 |
|---|---|
| `auxiliary-overlay.png` | 正式 12-04 合并模型 + 巷道 + 工作面同屏 |
| `auxiliary-roadway-workingface.png` | 隐藏合并地层后的巷道/工作面（透视） |
| `auxiliary-workingface-top.png` | 工作面/巷道俯视 |
| `axial-clip-cap-x.png` | X 轴剖切封口面：8 层实体断面 |
| `axial-clip-cap-y.png` | Y 轴水平剖切封口面：平面切面 |
| `section-fill-mutual-exclusion.png` | 剖面填充面开启后轴向剖切关闭 |

### 3.3 性能

- 合并模型 13.2 MB、巷道 8.1 MB、工作面 628 KB；一键加载按组合计约 22 MB。
- 封口面构建在 40–70 ms 量级，拖动剖切滑块时节流 120 ms，不阻塞渲染。
- 已知：每次重建会遍历全部地层三角形（692k）；后续若接入更大模型，建议
  用已建好的 BVH 做平面裁剪加速。

## 4. 遗留与 OPEN QUESTIONS

1. **Java 后端尚未接辅助模型**：Java W2 契约明确“首版不消费 VTU/z20/合并场景”，
   且资产/版本表结构固定。本次辅助模型落在 Python 后端；Java 模式只保证
   “无辅助模型时界面不报错”。是否要把 `auxiliary-models` 迁到 Java（新增资产
   类型/表或复用 `model_assets` 的 kind）需业主确认。
2. **水平剖切的封口面来自客户端几何求交**，与后端 `analysis/section`（竖直剖面）
   是两套实现；两者都基于闭合壳/对象表面，12-04 上结果一致，但若后续包出现
   内部壁，水平 cap 会把内部壁也画出来，需要后端提供任意平面求交。
3. **封口面不处理洞的嵌套**：当前按每个闭环独立三角化（正式 12-04 的层内无
   真正空洞，验证通过）；如遇带洞地层，需把洞环作为 holes 传入 earcut。
4. **旧 `web_package_hybrid5` 仍可被当成独立项目导入**（catalog 自带 workings/z20），
   但它与 12-04 是不同模型世代；工程上应只作为对照，不要混入 12-04 项目。
5. **配准值 0.321506 m 来自 QA `engineering_alignment.json`**；若后续换巷道/工作面
   数据版本，必须重新上传对应 alignment，不能沿用旧值。
