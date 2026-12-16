# 剖面环开发夹具（B—B′）

本目录的 `section-bb-prime.json` 是剖面轮廓填充面与二维剖面图的**开发/验收夹具**，
仅用于 `VITE_SECTION_SOURCE=fixture` 或 `/workspace/local` 的本地调试；正式工作台数据由
Java 后端的 `POST /api/v1/projects/{p}/analysis/section` 与 `section-boreholes` 提供。

## 数据口径

- 采用 12-04 正式交付包的 **B—B′ 剖面口径**：8 对象 / 27 环 / 净面积
  2,262,880.18 m² / 标高 1041.00–1293.34 m / 剖面长 12,800 m。
- 与 14 层细化包的层号、名称、颜色不同，不要拿本夹具去对齐 14 层模型。
- 夹具按论文 5.3.3 同一口径冻结导出，内容与 Java Golden 基准一致。

## 正式接口

正式剖面接口为 `POST /api/v1/projects/{p}/analysis/section`（详见
[`backend-java/README.md`](../../../backend-java/README.md)）；前端切换点只在
`GeoMine3D/src/api/section.ts`，DTO 形状沿用后端契约 §2.3，消费方
（`SectionFillManager` 与 `SectionProfileChart.vue`）保持一致。

## 原点基准

- 真实项目：优先使用项目的 `coordinateOrigin`（契约 §3.2.7）。
- 仅 local 演示（无项目上下文）才使用本夹具 `provenance.originRestore`。
