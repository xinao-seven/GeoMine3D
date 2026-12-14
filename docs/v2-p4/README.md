# P4 正式版沉陷场与单视窗对比：验收证据

- 日期：2026-12-14
- 分支：`xinao-seven/gemine3d-phase2-delivery`
- 合并：`gemine3d-v2-p3-aux`（21ebed1）以 `--no-ff` 并入（`cc8ac39`）
- 真机：project 7 / version 7（12-04 正式包，READY）
- 服务：前端 `http://localhost:5185`（Java 模式），后端 `http://127.0.0.1:18080`

> 全部沉陷数值都是**模拟数据**，不是实测；界面、曲线与本文档都固定标注
> “模拟数据 · 非实测”。

## 1. 数据与接口

| 项 | 结果 |
|---|---|
| 生成 | `tools/settlement/generate_settlement_field.py`：8 对象 / 344,047 顶点 / 4 阶段 |
| 数据核验 | `validate_settlement_field.py --check-package` 全部通过（见 `settlement-validation.json`） |
| 最大下沉 | 0 / 1.823 / 3.084 / **3.906 m**（0/3/6/12 月） |
| 登记 | `register_settlement_field.py`：4 阶段、8 对象、344,047 顶点，manifest/data ETag 均 304（`settlement-register.json`） |
| API | 列表、manifest、data、profile 均走 Java；B—B′ 12,800 m，0 月全零，12 月最小 dz −3.431 m（`settlement-api.json`） |
| P3 附属 | QA 巷道/工作面按 P3 合同登记：`shiftM=0.321506`、`shiftApplied=true`（`p3-auxiliary-register.json`） |
| 审计 | `SETTLEMENT_FIELD_REGISTER` SUCCESS，版本 7，`reused=false` |

Java 合同详见 [P4_SETTLEMENT_FIELDS.md](../java-backend/P4_SETTLEMENT_FIELDS.md)。

## 2. 浏览器验收（40/40）

`node tools/verify-settlement-formal.mjs`：完整报告 `settlement-browser-evidence.json`。

| 断言 | 结果 |
|---|---|
| Java 清单驱动入口；8 对象、4 阶段、`dataKind=simulated` | PASS |
| 启用后绑定 8 对象 / 344,047 顶点；GPU 8 纹理 / 22,544,384 B | PASS |
| 0/3/6/12 月四张同机位画面哈希不同 | PASS |
| 阶段切换 position 校验和恒定（GPU 不改几何） | PASS |
| 基线开关关闭位移/着色，关闭后恢复当前阶段画面 | PASS |
| `|dz|` 色带按真实米（0 → 3.906 m），图例标注模拟数据 | PASS |
| B—B′ 曲线 12,800 m / 201 点，含方向、阶段、里程、来源；0 月全零 | PASS |
| 重画 2,000 m 短线后曲线长度跟随变化 | PASS |
| 退出后移除 `aSettleUv`、纹理 13→5、canon 画面与启用前一致 | PASS |
| 零静态沉陷目录请求；manifest/data/profile 全走 Java | PASS |
| 1280×800 无横向溢出，右侧面板可见 | PASS |
| 切到无场版本（v8）会话重置、纹理 13→5、`aSettleUv=0`；回 v7 入口恢复且默认关闭 | PASS |

截图（`docs/v2-p4/`）：

- `01-before-settlement-canvas-1920.png` — 启用前
- `02-stage0-canvas-1920.png`、`03-stage3-canvas-1920.png`、`04-stage6-canvas-1920.png`、`05-stage12-canvas-1920.png` — 四阶段同机位
- `06-baseline-canvas-1920.png`、`07-stage12-again-canvas-1920.png` — 基线/当前
- `08-profile-bb-prime-1920.png`、`08b-panel-1920.png` — B—B′ 曲线与右侧面板
- `09-profile-short-line-1920.png` — 重画短线
- `10-after-settlement-canvas-1920.png` — 退出后恢复
- `11-settlement-1280.png` — 1280×800

## 3. 回归

| 项 | 结果 | 证据 |
|---|---|---|
| Java `mvn clean test` | **236 passed**（P3 基线 228 + 8 个沉陷场契约测试） | `backend-tests.txt` |
| Python 回归 | **19 passed**（`test_auxiliary_import.py` + `test_package_import.py`） | 本文件第 4 节 |
| P1 勘探线入口 | **81/81** | `regression-p1-section.txt` |
| P1 孔内透镜说明 | **6/6** | `regression-p1-hole.txt` |
| P2 工作台主线 | **35/35** | `regression-p2-workbench.txt` |
| P2 三轴剖切 | **23/23** | `regression-p2-clip.txt` |
| P2 测距/虚拟孔 | **34/34** | `regression-p2-measure-virtual.txt` |
| W4-05 Java 剖面 | **38/38** | `regression-w405.txt` |
| F1 剖面填充 | **33/33** | `regression-f1.txt` |
| F3 同线联动/书签 | **53/53** | `regression-f3.txt` |
| 前端 `npm run build` | 通过（vue-tsc + vite） | — |

## 4. 复跑步骤

```bash
# 1. 生成与核验（只读正式包/QA，不写 server/static）
python tools/settlement/generate_settlement_field.py
python tools/settlement/validate_settlement_field.py --check-package \
    --json-out docs/v2-p4/settlement-validation.json

# 2. 登记到 Java（管理员；同内容重放幂等）
python tools/settlement/register_settlement_field.py --project 7 --version 7 \
    --json-out docs/v2-p4/settlement-register.json

# 3. 浏览器验收
node tools/verify-settlement-formal.mjs
```

Python 回归：

```bash
cd backend
PYTHONUTF8=1 DATABASE_URL='mysql+asyncmy://geomine:geomine@127.0.0.1:3306/geomine3d_py?charset=utf8mb4' \
    python -m pytest -q tests/test_auxiliary_import.py tests/test_package_import.py
```

## 5. 已知边界

1. 位移场是模拟数据，不是实测；论文图注与界面必须保留“模拟数据”；
2. GPU 位移不回写几何，拾取、BVH、剖切仍按基线网格计算，界面已标注几何基准；
3. 本版只生成竖向位移（dx=dy=0），`magnitude` 与 `|dz|` 等价；
4. 工作面用凸包近似采空范围，尖灭/不规则边界未逐顶点裁剪；
5. 旧 14 层静态沉陷目录与 `SettlementManager` 已删除；论文图 5-8 的预设替换由 P6 接替。
