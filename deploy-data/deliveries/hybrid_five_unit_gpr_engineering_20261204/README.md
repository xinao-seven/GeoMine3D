# 五单元工程约束骨架及三类岩性融合模型

- [第3章骨架 GLB](explicit/z20/model_combined_z20.glb)含五个主体单元及局部煤2-2。
- [第4章融合 GLB](hybrid/z20/model_combined_z20.glb)将煤上混合层细分为砂岩、粉砂岩、泥岩。
- [同位置剖面](preview_section.png)与[融合模型鸟瞰](preview_overview.png)均按竖向20倍显示。
- 导入 GeoMine3D 时，分别选择 `explicit/` 或 `hybrid/`。定量剖切和体积用各目录下的 `vtu/`。
- `data/` 保存输入来源、煤3-1顶相对高度场配置和保序前后界面。[几何核验](verification/checks.json)和[导出读回](verification/export_readback.json)记录两套交付的实际检查结果。

- 五个主体几何单元及单列的局部煤2-2，采用共享200 m TIN。
- 钻孔直接GPR先拟合并保序，随后以地形更新地表及风积砂层底，以巷道修正煤3-1顶底，再复核层序。
- 煤上混合域用实测岩段中点，按本次骨架包络裁剪并重算煤顶相对高度后构建三类岩性场，在四面体内按得分切分。下伏理论层计算底高程1041 m。
- 标准GLB和VTU采用真实比例米制局部坐标，z20副本竖向放大20倍，坐标原点见catalog.json。
- GLB用于三维浏览；尖灭与材料接触可出现非流形边，定量剖切和体积使用VTU。

第3章采用 `chapter03_comparison` 的 `gpr_both` 流程。第4章采用 `engineering_anchors` 中保留的 SandSiltField。训练样本按本版骨架包络裁剪，训练与查询均以本版模型煤顶为高程零点。两章均以全量数据构建，核验记录针对本次导出的几何。

构建命令 `python -B experiments/scripts/chapter04/build_gpr_engineering_delivery_20261203.py`。出图命令 `python -B experiments/scripts/chapter04/render_gpr_engineering_delivery_20261203.py`。
