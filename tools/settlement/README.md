# 模拟沉陷场生成、核验与登记（P4）

本目录只处理**模拟数据**：为 12-04 正式融合包的 8 个对象生成 0/3/6/12 月
竖向位移场，核验后登记到 Java `/settlement-fields`。浏览器不再读取任何
静态沉陷目录，运行时也不调用 Python。

## 输入

| 文件 | 默认位置 |
|---|---|
| 正式包 8 对象 GLB + catalog | `backend-java/src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid` |
| QA 工作面 | `E:/thesis/thesis_writing/qa/chapter05_geomine3d_20261204/runtime/engineering_layers/working_faces.glb` |
| 垂向配准 | `…/runtime/engineering_alignment.json`（+0.321506 m） |

可用 `--package-dir / --working-faces / --alignment` 覆盖。工作面必须使用
P3 锁定的 QA 原件（`e0768400…caca8`），历史展示包同名文件哈希不同，不能混用。
+0.321506 m 已在 GLB 节点矩阵中，加载时不得在节点外重复平移。

## 生成

```bash
python tools/settlement/generate_settlement_field.py
```

默认输出 `tools/settlement/out/formal_8obj/`（已 gitignore）：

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

检查：模拟声明与单位、阶段全零/单调、数组 dtype/布局/SHA-256、逐对象
`stageStride/byteLength/byteOffset`、bin 与 npz 逐值一致、GLB 与 POSITION
哈希、顶点顺序、npz 顶点与 GLB 一致。任一失败返回非零。

## 登记到 Java

```bash
python tools/settlement/register_settlement_field.py --project 7 --version 7 \
    --json-out docs/v2-p4/settlement-register.json
```

脚本登录 ADMIN，multipart 上传 `fieldName + manifest + data + npz`，随后回读
manifest/data 并断言强 ETag/304。默认账号取 `P4_ADMIN` / `P4_ADMIN_PASSWORD`，
默认后端 `http://127.0.0.1:18080/api/v1`。同版本同名同内容重放幂等。

## 浏览器验收

```bash
node tools/verify-settlement-formal.mjs
```

前置：Java 18080 已启动并登记场；前端 `npm run dev:java -- --port 5185`。
证据写入 `docs/v2-p4/`。
