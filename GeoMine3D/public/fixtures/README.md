# 剖面环开发夹具（B—B′）

本目录的 `section-bb-prime.json` 是 F1 剖面轮廓填充面的**开发夹具**，
在 Java 剖面接口上线前同时驱动三维填充面与二维剖面图。

## 数据口径（业主已确认）

- 保留 12-04 交付包的 **B—B′ 论文口径**：8 对象 / 27 环 / 净面积
  2,262,880.18 m² / 标高 1041.00~1293.34 m / 剖面长 12800 m。
- **不**按 `server/static/models/web_package/catalog.json` 的 14 层细化包
  重新生成；两套包的层号、名称、颜色并不相同，不要拿本夹具去对齐 14 层模型。
- 夹具由 `tools/generate_section_fixture.py` 调用冻结的 Python 参照实现
  （`section_service.py` 的平面-三角形求交与端点配对）对 12-04 融合包闭合壳
  求交后导出，算法与论文 5.3.3 的读数同源。

## 端点上线后的切换

正式接口为 `POST /api/v1/projects/{p}/analysis/section`。切换点只有
`GeoMine3D/src/api/section.ts`；DTO 形状沿用后端契约 §2.3，消费方
（`SectionFillManager` 与 `SectionProfileChart.vue`）无需改动。

## 原点基准

- 真实项目：优先使用项目的 `coordinateOrigin`（契约 §3.2.7）。
- 仅 local 演示（无项目上下文）才使用本夹具 `provenance.originRestore`。
