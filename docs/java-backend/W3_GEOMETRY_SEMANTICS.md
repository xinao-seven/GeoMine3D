# W3 剖面拼环语义对照

本文件记录 Java `SectionGeometry` 与冻结 Python `backend/app/services/section_service.py` 的逐条对照，Golden 以 Python 输出为唯一合同，不在 Java 侧调整容差凑数。

| 步骤 | Python 参照 | Java 对齐状态 |
|---|---|---|
| 坐标原点 | `ax_local=ax-origin.x`，`ay_local=ay-origin.y`，结果 `z=pz+origin.z` | 同样先把端点转局部，`intersect(..., zOrigin)` 最后加回标高 |
| 平面偏移 | `origin += normal * 1e-3` | `Plane.anchorOffset()` 固定 0.001 m，沿 A→B 左法向 |
| 穿越判定 | `(da>1e-9 & db<-1e-9) | (da<-1e-9 & db>1e-9)` | 同一严格异号表达式；点触/共面不生成交段 |
| 交点 | `da/(da-db)` 线性插值 | 同一公式与端点顺序 |
| 面成段 | `unique(face_idx, return_counts=True)`，只保留每面恰好 2 个 crossing | Java 三角形逐面收集，`hits.size()==2` 才成段 |
| 端点键 | `tuple(np.round(point / 1e-4))`，NumPy ties-to-even | `Math.rint(value / 1e-4)`，同为 ties-to-even；仅用于共享端点 |
| 线段顺序 | NumPy 面/边扫描顺序；`adjacency` append 顺序 | GLB primitive/index 原顺序；邻接候选 `findFirst()`，不排序 |
| 拼接 | 从每个未访问段的端点 0 开始，尾端取 adjacency 第一条未访问段；键回到首点即结束；长度 >=3 即返回（闭合与开链都可返回） | 同样按未访问段、端点 0、首候选、首键闭合；当前 Java 额外要求闭合，待确认是否须保留 Python 开链诊断 |
| 2D 变换 | 拼环后每点 `round(s,2), round(z,2)` | 拼环前后保留全精度，面积过滤前按 Java half-up 近似实现；此处需继续核对 Python round 的负数 ties 行为 |
| 碎环 | 舍入后的 `(s,z)` 鞋带面积 `<1 m²` 丢弃 | 同样按舍入点计算鞋带面积 |
| JTS | Python 参照没有 JTS，也没有二维线段相交结点化 | Java 不再在 Python 对照路径调用 JTS snap-rounding；JTS 仅保留为后续非流形/正式 API 诊断工具 |

## 冻结直译合同

正式拼链路径委托 `SectionChainLiteralPort`，这是 `section_service.py:158-197` 的逐行忠实直译，并在代码注释中保留 Python 原行号。Golden 合同要求位级可复现；即使某个 Java 重写“看起来等价”，其 Map 顺序、重复段消费或分支选择仍可能改变 U04F2 的 49 m² 链拆分，无法满足 1e-6 硬指标，因此不保留第二套半接线拼链实现。正式 U04F2 实测直译输出 11 链，非零且面积≥1 m² 的业务环恰为 7，与 Python 完全一致。

VTU 独立原型已并入主线（W3-04）；VTU 读取与逐对象差值见 `W3_ACCEPTANCE_REPORT.md` 与 `VtuSliceGoldenTest`。

## 分支顶点遍历规则

Python 邻接表的值不是无序邻居集合，而是按交段生成顺序追加的 `(segmentIndex, side)` 花序；`side=0/1` 表示键命中该段首/尾端。链尾到达分支键后，候选严格按该花序取第一条 `visited[segmentIndex] == false` 的 EdgeRef，消费整段并沿另一端继续；重复几何段若来自不同 segmentIndex 仍分别消费，不能用 Map 去重或按角度排序。Java 现保留 `EdgeRef(index, side)` 并复刻该选择规则，正式 Golden 使用原始 3D 端点的 `round(x/y/z × 1e4)` 键，合成夹具保持二维键。

## VTU 独立核验口径（W3-04）

VTU 与壳同属 GLB 局部坐标（bounds 逐轴一致），QA 的 `pyvista.slice(normal=(0,1,0), origin=(0,0,0))` 即局部 `Y=0`，不叠加壳侧的 1 mm 偏移。VTK 隐函数以 `f≥0` 为内侧：只有同时含 `f<0` 与 `f≥0` 顶点的单元才贡献截面；恰在平面上的顶点直接作为截面顶点，不参与插值。若按“任意边取交点”的朴素写法，贴平面单元会被重复计入，实测八对象总量会整倍翻倍，这是本实现修正的关键点。Java 结果与冻结 QA JSON 逐行一致，总量 `(壳−VTU)/VTU = −3.167e-6`，与论文 `−3.17e-6` 同向同量级。

## 当前实测诊断

正式 L01 壳：Java `GlbReader` 读取 16,828 三角形，严格 crossing 后得到 258 条交段；端点格网有 259 个节点，其中两个节点度为 1：`(12800.0,1282.1359)` 与 `(12800.0,1293.3450)`，因此 Java 拼环得到 0 环。Python/trimesh 参照同一文件、同一平面得到 260 条交段、260 个节点且所有节点度为 2。

逐位前缀对照显示 Python `trimesh.load(..., force="mesh")` 与 Java `GlbReader` 完全一致：L01 均为 8403 顶点、16828 面，顶点前缀 `[(-6400,-6400,-20.6257610),(-6400,-6400,-10.0063314),(-6400,-6200,-10.8671713)]`，面索引前缀 `[0,1,2, 0,2,3, 0,4,1, 4,5,1, 0,3,4]`。Python 同一壳的 260 个有效面交点（520 crossing edge），Java 为 258 条交段；剩余差异集中在端点浮点判定：Python 端点节点全度 2，Java 在 `s=12800` 有两个度 1 节点。待进一步导出逐面交点值定位最后两面；这不是 origin_restore 或 process/merge_vertices（两侧输入已位级一致）问题。