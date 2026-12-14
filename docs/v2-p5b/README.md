# P5-2 四组资源与个人显示设置

> 本页记录初次交付。后续走查已为项目 7 的版本 7 挂接 182 孔展示目录，原生 12 孔快照仍用于剖面。参见[走查修复与复验](../v2-p5b-fix/README.md)。

本地交付线基于 `5de5387`。验收使用 Java 项目 7、正式版本 7 和备用版本 8。浏览器连接前端 5185，业务请求使用 Java 18080。P5 依据为 V2 拆解、item 24 的 e500 备忘录及本轮派工。合并浏览按 e491 和本轮业主要求保留独立入口。

## 走查路径

1. 进入工作台，地层目录自动加载。展开钻孔可只载一个孔，也可用组标题上的加载、重载和卸载。眼睛分别控制组或单项。单击名称选中对象，右侧编辑类别默认或对象差异。
2. 在「配置」勾选一键组合。分层和合并互斥，钻孔、巷道、工作面可自由加入。点击「合并地层」直接切换。保存的组合用于手动一键，打开工作台仍默认加载分层。
3. 在检查器选择渲染轨或闭合壳，切换六种表示方式。边线颜色与宽度用于特征边，点大小按屏幕像素设置。钻孔重置对象并清除类别颜色后恢复分层颜色。
4. 顶栏设置的「显示 / 表示方式」与检查器共用个人草稿。重置对象、类别或全部显示及组合后显式保存。冲突时重新加载服务端设置。

## 实现边界

- `resourceStore.ts` 只读受鉴权的 Java 目录和文件。旧资源树的 Python 资产列表、静态下载入口和单槽轮询已移除。目录在模块切换时保留。每个版本独立排队，按类型和资源 ID 去重。切换或卸载取消下载，解析迟到时释放几何。
- 正式导入没有发布单独的合并文件。浏览模型按当前目录装配同版 8 个对象的原表面，保留分层节点与颜色。它会重新读取 8 个 GLB，不能与分层同时显示。没有引入旧 hybrid5、14 层数据或跨版本文件。
- 钻孔由当前版本快照生成。孔口减工程原点，实例沿局部负 Z 放置，Z 基准倍率由版本给出。J107 的 36 个非零段与 Java 深度、厚度、颜色一致。两组 P3 文件实测节点平移均为 0.32150643901923104 m，父节点额外平移为 0，Z 倍率为 20。
- `LayerManager` 按模型管理 `RepresentationManager`。特征边用 EdgesGeometry 和支持屏幕线宽的 LineSegments2，点用 PointsMaterial，外框用 Box3Helper。阈角改变替换旧缓存。退出 P4 恢复原草稿。轴切与勘探线仅裁剪参与材质，分析输入不变。原书签格式不变。
- 后端无专门 LOD 下载轨。打开远景减面后，前端对已下载的渲染轨用 meshoptimizer 派生低模，只换几何。闭合壳、合并模型和工程组不减面。沉陷、炸开、轴切强制全精度。L01 实测低模索引数 25,236，高模 50,484。
- Flyway V7 只新增 `format_version`，旧记录默认为 1，再保存时标记为 2。配置仍用 V6 的 JSON 文档和 revision 条件写。用户由认证主体决定，服务端按该版本的实际资产、孔号和 P3 目录校验键。表示方式、数值范围和一键组合均在写入前校验。

配置示例位于 `preferences.representation` 内。

```json
{
  "categories": { "stratum": { "opacity": 0.8 } },
  "objects": {
    "stratum:L01": { "opacity": 0.5, "mode": "Surface With Edges", "edgeColor": "#71e5ff", "lineWidth": 2, "pointSize": 3, "featureAngle": 30 },
    "borehole:J107": { "visible": true, "clip": false }
  },
  "quickLoad": ["stratum", "roadway", "workingFace"]
}
```

## 实测与证据

[浏览器 JSON](p5b-evidence.json) 记录 113 项检查，包括截图落盘、网络请求、层序、几何、12 孔目录、目标失败与重试、剖切、书签相关剖面几何、样式、保存、第二个独立 Chrome 进程和切版本取消。网络故障与挂起由脚本仅对目标请求注入，其余均使用真实服务。测试结束恢复原显示配置，保存操作会推进 revision。

> 口径更新：本页 113 项对应 P5-2 首次交付的 12 孔目录。当前 P5B 工作台全量为 **182 孔 / 3268 段**（V9 审计日志，3264 条正厚），冻结接口默认仍是 **12 孔 / 268 段**；当前回归为 123 项，见[走查修复](../v2-p5b-fix/README.md)。

| 表示方式 | 实测 FPS | 截图 |
|---|---:|---|
| Surface | 59.97 | [表面](mode-Surface.png) |
| Surface With Edges | 58.11 | [表面与边](mode-Surface-With-Edges.png) |
| Wireframe | 58.27 | [三角线框](mode-Wireframe.png) |
| Points | 60.04 | [点](mode-Points.png) |
| Feature Edges | 59.42 | [特征边](mode-Feature-Edges.png) |
| Outline | 59.99 | [外框](mode-Outline.png) |

Chrome headless + SwiftShader，1280×800，仅 L01，切换后等待 300 ms，再按 requestAnimationFrame 间隔采样至少 1.1 s。数值反映单层稳定显示，不包含冷建边成本，也不能外推到全矿 22 个对象同时显示。特征角从 5° 增至 85°，边数从 1,257 降至 554。八层加载和卸载的 GPU 几何计数为 4 → 12 → 4。额外检查了边与点的缓存复用及 dispose 事件。

[1920 工作台](01-strata-1920.png) · [1280 工作台](02-strata-1280.png) · [工程与钻孔](03-auxiliary-holes.png) · [合并浏览](04-combined.png) · [1280 设置](05-settings-1280.png) · [1920 设置](06-settings-1920.png)

## 复现

```powershell
# Java 18080 和交付前端 5185 运行中，在仓库根目录执行
node tools/verify-java-assets.mjs
node tools/verify-p1-section-entry.mjs
node tools/verify-v2-workbench.mjs
node tools/verify-v2-clip.mjs
node tools/verify-v2-measure-virtual.mjs
node tools/verify-settlement-formal.mjs
node tools/verify-v2-p5a.mjs
$env:W405_BASE='http://localhost:5185'
node tools/verify-w405-java-section.mjs

# F1 / F3 使用 5173 夹具开发服，VITE_SECTION_SOURCE=fixture，VITE_DEBUG_UI=1
node tools/verify-section-fill.mjs
node tools/verify-f3-linkage-bookmark.mjs
```

回归脚本在临时目录运行同一份文件，避免覆盖往期截图。P5A 与资源验证都写个人配置，需错开运行。构建在 GeoMine3D 下执行 `npm run build`，Java 在 backend-java 下执行 `mvn test`。

| 检查 | 结果 | 日志 |
|---|---:|---|
| P5-2 | 113/113 | [resources.log](resources.log) |
| P1 | 81/81 | [剖面](p1-section-entry.log) |
| P2 | 35/35、23/23、34/34 | [工作台](v2-workbench.log) · [轴切](v2-clip.log) · [测距与虚拟孔](v2-measure-virtual.log) |
| P4 | 40/40 | [沉陷](settlement-formal.log) |
| P5A | 59/59 | [设置](v2-p5a.log) |
| W405 | 38/38 | [Java 剖面](w405-java-section.log) |
| F1、F3 | 33/33、53/53 | [填充](section-fill.log) · [书签](f3-linkage-bookmark.log) |
| Java | 247 项，244 通过，0 失败，3 跳过 | [Maven 测试摘要](java-tests.log) |
| 前端 | 通过，保留 Vite 大包警告 | [构建](build.log) |

Java 跳过的三项为 AnalysisCachePerformanceIT、SectionGoldenTest、VtuSliceGoldenTest。新增三项覆盖类别与组合往返、非法对象及字段拒绝、双账号双版本表示方式与一键组合隔离。业主现场走查另行进行。
