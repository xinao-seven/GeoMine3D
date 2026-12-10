# XLSX 测试样例

本目录的 `.xlsx` 由真实「标准建模表」派生（只读来源：

`E:/thesis/data/project_data/merge/J301-J1309钻孔地层统计_merged_standardized.xlsx`
的「标准建模表」工作表），用于验证 M01 的 XLSX 解析与方言转换。

脱敏与裁剪：

- 孔号改为 `X1004` / `X301` / `X302`；
- 坐标整体平移 +100 m，保留真实量级与带号前缀；
- 只保留 J1004/J1005/J1006 中**正厚度**的层段，去掉零厚层，保证层段连续；
- 层名与深度/厚度保留原值，用于验证 `深度=层底、厚度=层厚`（bottom_thickness）
  的整表推断与 `top = 深度 - 厚度` 转换。

| 文件 | 结构 | 用途 |
|---|---|---|
| `location.xlsx` | 工作表「孔口」；第 1 行标题，第 2 行表头 `钻孔名称,y,x,z` | 中文表头、标题行下移、`y,x,z` 列序 |
| `strata.xlsx` | 工作表「封面」+「标准建模表」；表头 `钻孔名称,地层名称,深度,厚度` | 多工作表选表、bottom_thickness 推断 |
| `location_contract.xlsx` | 表头 `borehole_id,x,y,z` | 契约英文表头 |
| `strata_contract.xlsx` | 表头 `borehole_id,layer_name,top_depth,bottom_depth` | 同一数据的 top_bottom 等价表 |

`ModelingXlsxTest` 断言 `location.xlsx + strata.xlsx` 与
`location_contract.xlsx + strata_contract.xlsx` 产出**完全相同的**规范化
`location.csv` / `strata.csv` 字节，仅告警与 `sourceDepthDialect` 不同。
