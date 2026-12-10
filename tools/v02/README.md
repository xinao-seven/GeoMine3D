# tools/v02 — 二期 V02 真机 E2E 辅助脚本

只用于验收取证，不进入生产代码。完整步骤与结论见
[`docs/java-backend/V02_E2E_EVIDENCE.md`](../../docs/java-backend/V02_E2E_EVIDENCE.md)。

| 脚本 | 用途 |
|---|---|
| `prepare-inputs.py` | E: 盘「标准建模表」→ 前端契约 CSV；同时输出剔除孤儿孔的 `strata.cleaned.csv` |
| `prepare-canonical.py` | 仓库内 12-04 冻结双表 → 可建模 CSV / 中文表头 xlsx（煤2-2 拆顶/底） |
| `e2e.mjs` | Chrome CDP 场景驱动：`main` / `views` / `badheaders` / `grid400` / `nocorr` / `paper` / `xlsx` / `overview` |

## 依赖

- Python 3 + `openpyxl`
- Node 24（全局 `fetch` / `FormData` / `WebSocket`）
- Chrome：`C:/Program Files/Google/Chrome/Application/chrome.exe`
- Java 后端 `http://127.0.0.1:18080`（`MODELING_KEEP_WORK=true`）
- 前端 `npm run dev:java -- --port 5185`

## 数据注意

- E: 标准表缺 `煤2-2` 与 `煤3-1底`，且含 `J410/J706-1/J706-2` 三个孤儿孔；
  它不能直接完成 B 管线建模（引擎 `CONTROLS_OBSERVED`）。
- 成功链使用 `modeling-engine/examples/input` 的 182 孔 12-04 冻结双表，
  并把 `煤2-2` 拆成 `煤2-2顶/煤2-2底` 以匹配 M03 未传 `layer_mapping.json` 时的默认别名。
- xlsx 的 `厚度` 不要四舍五入：`顶深 = 底深 - 厚度` 的浮点误差可能产生 `-1.9e-14`，
  导致 W2 导入拒绝。
