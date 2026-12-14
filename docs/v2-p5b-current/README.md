# P5B 钻孔口径同步 · 冻结默认 12/268，工作台全量 182/3268

实施日期：2026-12-14
工作区：`gemine3d-phase2-delivery`（分支 `xinao-seven/gemine3d-phase2-delivery`）
范围：只同步测试断言与文档，不改功能逻辑、不改钻孔/资源/V9 日志实现。

## 口径

| 入口 | 口径 | 用途 |
|---|---|---|
| `GET /projects/7/versions/7/boreholes` | **12 孔 / 268 段** | 冻结接口默认；版本 7 原生 SQLite 快照，用于总览、剖面默认与出图 |
| `GET /projects/7/versions/7/boreholes?scope=RESOURCE` | **182 孔 / 3268 段**（3264 条正厚、4 条零厚） | 工作台资源树与三维；V9 `borehole_log_segments` 审计实测日志 |
| `GET /projects/7/versions/8/boreholes` | 182 孔 / 765 段 | 版本 8 建模控制输入；只用于孔口/建模源对照 |

- 孔口坐标：工作台 182 孔与版本 8 的 182 个建模孔口逐字段一致；版本 7 原生 12 孔与工作台同名孔口 XYZ 完全一致。
- 三维显示高程：`surfaceZM`（该孔 XY 的正式 GLB 顶面）优先，缺失回退 `collarZM`，两者均按工程原点与 20× 显示倍率换算；分析深度仍用实测孔口。
- 剖面/虚拟孔的全量口径 `useResourceBoreholes=true` 走当前展示孔；精确 B—B′ ±300 m 走廊仍为 **16 孔 / 305 层段**，与冻结接口默认 12/268 分开断言。

## 测试同步

`tools/verify-v2-resources.mjs`（由 `tools/verify-java-assets.mjs` 调用）：

- 保留“冻结默认 12 孔 / 268 段”独立断言；
- 工作台目录断言改为 182 孔 / 3268 段，UI 来源文案断言 `3268`；
- 全量绘制断言改为 3268 层段、3264 个正厚实例；
- 孔口坐标断言改用 `surfaceZM ?? collarZM`，与 P5B 显示修复一致；
- “展示数据与建模源一致”改为比较 182 个孔口 code/XYZ，不再要求 RESOURCE 与版本 8 的段数 JSON 完全相等（两者口径本就不同）。

## 复跑结果

| 检查 | 结果 | 日志 |
|---|---:|---|
| P5B（`verify-java-assets.mjs`） | **123/123** | [p5b-123.log](p5b-123.log) |
| P1 勘探线 | 81/81 | [p1-81.log](p1-81.log) |
| P2 测距与虚拟孔 | 34/34 | [measure-34.log](measure-34.log) |

复跑：

```powershell
node tools/verify-java-assets.mjs
node tools/verify-p1-section-entry.mjs
node tools/verify-v2-measure-virtual.mjs
```

P5B 与 P5A/P5C 都会写个人配置，需串行运行。
