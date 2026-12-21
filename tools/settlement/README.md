# 模拟沉陷场生成、核验与登记（P4）

本目录只处理**模拟数据**：为 12-04 正式融合包的 8 个对象生成 0/3/6/12 月
竖向位移场，核验后登记到 Java `/settlement-fields`。浏览器不再读取任何
静态沉陷目录，运行时也不调用 Python。

## 输入

全部输入默认指向仓库内 `deploy-data/`（不再依赖 `E:/thesis` 本机路径）：

| 文件 | 默认位置 |
|---|---|
| 正式包 8 对象 GLB + catalog | `deploy-data/deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid` |
| QA 工作面 | `deploy-data/qa/engineering_layers/working_faces.glb` |
| 垂向配准 | `deploy-data/qa/engineering_alignment.json`（+0.321506 m） |

可用 `--package-dir / --working-faces / --alignment` 覆盖。工作面必须使用
P3 锁定的 QA 原件（`e0768400…caca8`），历史展示包同名文件哈希不同，不能混用。
+0.321506 m 已在 GLB 节点矩阵中，加载时不得在节点外重复平移。

已入库的正式生成物位于 `deploy-data/settlement/formal_8obj/`：

- `manifest.json`（sha256 `9fb7c856…`）
- `settlement_field.bin`（sha256 `41330987…`）
- `settlement_field.npz`（sha256 `beed41e0…`）

12-20 ch34 两套交付包（`hybrid_V2` / `hybrid_safe`）的版本专属生成物分别入库于
`deploy-data/settlement/ch34_hybrid_V2/` 与 `deploy-data/settlement/ch34_hybrid_safe/`
（同三件套，场名 `formal_8obj_pim_v1`，4 阶段 / 8 对象；顶点数分别为 634529 与 616981）。
生成时先把 `deploy-data/deliveries/ch34_delivery_20261220/*.zip` 解压到临时目录，再用
`--package-dir` 指向解压后的包目录（`catalog.json` 与各对象渲染 GLB），`manifest.json`
的 `modelPackage.variant` / `originRestore` / `displayZScale` 从该包 `catalog.json` 读取。

12-21 ch34 C182 核对版（`hybrid_V2.zip`，catalog sha256 `68a0e547…`）的版本专属生成物入库于
`deploy-data/settlement/ch34_C182_hybrid_V2/`（同三件套，场名 `formal_8obj_pim_v1`，4 阶段 / 8 对象 /
1013770 顶点；manifest sha256 `264ae115…`、bin `70c11e8d…`、npz `dcaaabe1…`）。生成时先解压
`deploy-data/deliveries/ch34_C182_delivery_20261221/hybrid_V2.zip` 到临时目录，再执行
`generate_settlement_field.py --package-dir <临时目录> --out-dir deploy-data/settlement/ch34_C182_hybrid_V2`，
并用 `validate_settlement_field.py --out-dir ... --package-dir <临时目录> --check-package` 全部通过。

## 生成

```bash
python tools/settlement/generate_settlement_field.py
```

默认读取仓库内 `deploy-data/` 输入，输出到 `tools/settlement/out/formal_8obj/`（已 gitignore）：

- `manifest.json`：schema、阶段、算法、逐对象 GLB/POSITION 哈希、字节区间、
  `dataKind=simulated`、`unit=m`、模拟数据声明；
- `settlement_field.bin`：float32，`layer-major → stage-major → vertex-major → xyz`；
- `settlement_field.npz`：同一份位移 + 顶点位置（剖面采样用）。

算法为概率积分法/高斯型下沉盆地：
`w(d)=w_max·0.5·(1+erf(√π·d/R))`，`dz=-w`，多工作面取 max；默认
`w_max=4.0 m`、`R=420 m`、网格 20 m。最终最大 |dz| ≈ 3.906 m。

## 核验

```bash
python tools/settlement/validate_settlement_field.py --check-package \
    --json-out docs/v2-p4/settlement-validation.json
```

默认核验入库的 `deploy-data/settlement/formal_8obj/`，并用
`deploy-data/deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid` 核对
GLB 哈希与顶点顺序；可用 `--out-dir / --package-dir` 覆盖（例如核验刚生成的
`tools/settlement/out/formal_8obj`）。检查：模拟声明与单位、阶段全零/单调、
数组 dtype/布局/SHA-256、逐对象 `stageStride/byteLength/byteOffset`、bin 与
npz 逐值一致、GLB 与 POSITION 哈希、顶点顺序、npz 顶点与 GLB 一致。任一失败
返回非零。

## 登记到 Java

```bash
python tools/settlement/register_settlement_field.py --project 7 --version 7 \
    --json-out docs/v2-p4/settlement-register.json
```

默认读取 `deploy-data/settlement/formal_8obj/`（可用 `--out-dir` 覆盖）。脚本
登录 ADMIN，multipart 上传 `fieldName + manifest + data + npz`，随后回读
manifest/data 并断言强 ETag/304。默认账号取 `P4_ADMIN` / `P4_ADMIN_PASSWORD`，
默认后端 `http://127.0.0.1:18080/api/v1`。同版本同名同内容重放幂等。

> 部署机一次性登记**全部**演示数据（项目/版本、v8 资源、SQL 层段、附属模型、
> 沉陷场、示例书签）请使用 `python tools/deploy/seed_demo_data.py`；该脚本内部
> 会调用同样的登记逻辑，可重复执行。

## 浏览器验收

```bash
node tools/verify-settlement-formal.mjs
```

前置：Java 18080 已启动并登记场；前端 `npm run dev:java -- --port 5185`。
证据写入 `docs/v2-p4/`。
