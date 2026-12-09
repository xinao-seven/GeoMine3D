# W6 前端收口：java 模式资产面板与三维模型加载

本文件记录「java 模式下左侧资产面板从 Java 版本资产接口读取 8 个对象，并把三维
地层模型改为从 Java 资产下载接口流式加载」的实现与浏览器取证。Java 后端代码未修改
（工作区 `C:/Users/xinao/orca/workspaces/GeoMine3D/java-backend-integration`，
HEAD `814918c`，106 项测试绿）；fixture 模式行为保持不变。

- 取证日期：2026-12-10（本机时区 UTC+8）
- 前端分支：`xinao-seven/gemine3d-java-assets-binding`（基于 F1+F2+W4-05+F3 集成线
  `27491c9`）
- Java 项目 / 版本：**project 7 / version 7**（`1204-实机-11676`，12-04 正式融合包）
- 浏览器：Chrome headless（CDP 真实驱动，非静态伪造）
- 证据脚本：`tools/verify-java-assets.mjs`（44 项断言全部通过）

## 0. 结论摘要

| 项 | 结果 | 关键证据 |
|---|---|---|
| 资产面板 | **通过** | 8 个对象，code / 名称 / 层序 / 颜色与 Java `AssetView` 逐项一致 |
| 资产数据源 | **通过** | 浏览器实际请求 `GET /java-api/v1/projects/7/versions/7/assets` → 200 |
| 三维模型 | **通过** | 8 个 GLB 经 `GET /assets/{id}/file?variant=render` 下载（8/8，200，`model/gltf-binary`），全部解析并显示 |
| 坐标/倍率 | **通过** | 局部 ±6400 m、Z-up、版本 `displayZScale=20`；8 个模型 `scale.z=20` |
| B—B′ 填充面 | **通过** | 8 对象 / 27 环 / 5 084 三角形；逐对象面积与 Java 净面积差 < 0.3% |
| 同原点 | **通过** | 填充面与 8 层模型落在同一世界包围盒内（`originSource=java`，版本 `originM`） |
| 纵向剖面 | **通过** | 二维图 8 序列 / 27 子路径，与三维同一份 Java 环数据 |
| 资源释放 | **通过** | 几何数 4（基线）→ 12（8 模型）→ 12（关填充）→ 4（卸载全部） |
| fixture 回归 | **通过** | `tools/verify-section-fill.mjs` 33/33（夹具原点、8 对象、27 环、无泄漏） |
| 构建 | **通过** | `npm run build`（`vue-tsc -b && vite build`） |

## 1. 实现

### 1.1 数据源与契约

Java 资产契约（`AssetController`）：

```http
GET /api/v1/projects/{p}/versions/{v}/assets
GET /api/v1/projects/{p}/versions/{v}/assets/{id}/file?variant=render|shell|vtu
```

`AssetView` 只含 `id / modelVersionId / code / layerIndex / name / kind / colorHex /
renderSha256 / shellSha256 / vtuSha256 / sharedGeometry`。坐标系约定来自导入包
`catalog.json`（`units: "m; Z-up; stored at true vertical scale"`、`origin_restore`）；
显示倍率取版本 `displayZScale=20`。下载需要 `Authorization: Bearer <JWT>`。

### 1.2 代码落点

| 文件 | 改动 |
|---|---|
| `GeoMine3D/src/api/javaClient.ts` | 抽出 `javaFetch`（鉴权 + 401 重登），新增 `javaFetchBinary` 供 GLB 下载 |
| `GeoMine3D/src/api/javaAssets.ts` | 新增：资产清单、文件下载、文件地址；`listJavaAssets` 解析目标版本 |
| `GeoMine3D/src/components/workspace/ResourceExplorer.vue` | java 模式改读 Java 资产；AssetView 归一化为面板记录（code/层序/颜色/local_coordinates/vertical_scale）；java 模式下钻孔组隐藏并提示 |
| `GeoMine3D/src/three/loaders/StratumModelLoader.ts` | 抽出 `decorate`；新增 `loadFromArrayBuffer`（`GLTFLoader.parse`），与 URL 加载共用样式/20× 处理 |
| `GeoMine3D/src/components/three/SceneCanvas.vue` | `model.javaAsset` 存在时先 `fetchJavaAssetFile` 再 parse；Java 资产失败不再用占位盒冒充 |
| `GeoMine3D/src/types/model.ts` | `ModelItem.javaAsset?: { assetId, versionId, variant }` |
| `tools/verify-java-assets.mjs` | 浏览器断言 + 网络取证 + 截图 |
| `GeoMine3D/.env.java.local` | 本机联调覆盖（不在提交内，`*.local` 已忽略） |

为什么不用 `GLTFLoader.load(url)`：GLTFLoader 内部的 FileLoader 不会携带
`Authorization`，而 Java 资产接口必须鉴权。因此先 `fetch` 成 `ArrayBuffer`
（`javaFetchBinary`），再 `GLTFLoader.parse`。解析后的配色、层名、边缘线、
局部坐标 20× 显示与 fixture 路径完全共用同一段 `decorate`，避免两套行为漂移。

### 1.3 资产记录归一化

java 模式下把 `AssetView` 补成与 Python `ModelAssetRecord` 同形，供资源树复用：

```json
{
  "code": "L01",
  "layer_index": 1,
  "color_hex": "#ead4aa",
  "local_coordinates": true,
  "vertical_scale": 20,
  "source_file": "L01.glb",
  "kind": "explicit",
  "shared_geometry": true,
  "java_asset": true,
  "java_variant": "render",
  "origin_m": { "x": 37428072.485, "y": 4300144.085, "z": 1149.658513 }
}
```

- `local_coordinates + vertical_scale` 触发现有的 `group.scale.z = 20`，与 fixture 一致；
- GLB 本身是相对 `originM` 的局部坐标（catalog `bounds_local` x/y = ±6400 m，
  z 为真实高程 − z_origin），因此不再二次平移；`originM` 仅随元数据保留，
  供绝对坐标模型的原点回退与取证引用；
- 朝向沿用引擎的 `geoRoot.rotation.x = -90°`（局部 Z-up → 世界 Y-up）。

## 2. 浏览器实机结果（44 / 44）

运行方式：

```bash
# Java 后端 18080 已运行（project 7 / version 7）
cd GeoMine3D
npm run dev:java -- --port 5178 --strictPort
# 另一个终端（仓库根目录）
node tools/verify-java-assets.mjs
```

页面：`http://localhost:5178/workspace/local`。java 模式下该路由没有 Python 项目
上下文，资源页签默认打开并直接读 Java 资产。

关键断言：

| 断言 | 实测 |
|---|---|
| 资产面板行数 | 8 |
| 副标题 | `L01 · 层序 1 · L01.glb` … `L07 · 层序 8 · L07.glb` |
| 面板名称 | 风积砂层 / 土层 / 砂岩 / 粉砂岩 / 泥岩 / 局部煤2-2 / 煤3-1 / 下伏岩层（理论层） |
| 面板颜色 | 与 Java `colorHex` 一致（深色按面板规则抬升，如 `#30343b → #8d8f93`） |
| 资产清单请求 | 200，`/java-api/v1/projects/7/versions/7/assets` |
| render 下载 | 8/8，200，`model/gltf-binary`，资产 ID 35–42 |
| 模型注册 | 8 个，名称与 Java 资产名称一致 |
| 网格 / 三角化 | 每个资产 ≥ 1 mesh 且三角形非空（合计 114 683 三角形） |
| 竖向倍率 | 8 个模型 `scale.z = 20` |
| 平面范围 | x / z ∈ [−6400, 6400] m |
| 竖向范围 | 世界 y ∈ [−2173.2, 3285.5]（真实高程 × 20） |
| 填充面 | 8 对象 / 27 环 / 5 084 三角形，`originSource=java` |
| 填充面 ↔ 模型 | 填充面世界包围盒完全落在 8 层模型包围盒内 |
| 逐对象填充面积 | L01 +6.16、L02 −16.13、U04F1 +110.41、U04F2 +33.15、U04F3 +0.02、C22 +10.67、L06 −6.53、L07 +10.36 m²（均 < 0.3%） |
| 二维剖面 | 8 序列（L01…L07），27 条 path 子路径（1,2,8,7,5,2,1,1） |
| 资源释放 | GPU 几何 4 → 12（加载）→ 12（关填充）→ 4（卸载） |

## 3. 截图

| 文件 | 内容 |
|---|---|
| `docs/java-backend/captures/w6-assets-panel-java.png` | 左侧 `JAVA ASSET API` 面板 8 个对象（code/名称/层序/颜色/已加载），右侧三维 8 层模型 |
| `docs/java-backend/captures/w6-assets-models-3d.png` | 8 个 Java render GLB 组成的分层地层模型（20× 竖向） |
| `docs/java-backend/captures/w6-assets-fill-embedded.png` | B—B′ 保留侧裁剪后，填充面嵌在 8 层模型中的剖面 |
| `docs/java-backend/captures/w6-assets-fill-plane.png` | 隐藏地层后的三维填充面（8 对象 / 27 环） |
| `docs/java-backend/captures/w6-assets-2d-profile.png` | 「剖面填充」二维页签：8 对象面积 + 12 800 m 纵向剖面 |
| `docs/java-backend/captures/w6-assets-browser-evidence.json` | 44 项断言、面板行、模型包围盒、网络请求、几何计数 |

## 4. fixture 模式回归

默认模式（`npm run dev`，5173）复跑既有脚本：

```bash
node tools/verify-section-fill.mjs
```

结果 **33 / 33 通过**，退出码 0，包含夹具原点（`originSource=fixture`）、8 对象 /
27 环、二维同源、连续 3 轮开关无泄漏与「真实项目优先使用 project coordinateOrigin」。
java 资产路径只在 `SECTION_DATA_SOURCE=java` 且 `ModelItem.javaAsset` 存在时启用，
fixture/Python 项目仍走 `workspaceApi.listModels` + `GLTFLoader.load(url)`。

## 5. 遗留问题

1. **钻孔列表未接 Java**：java 模式左侧不列出孔位（面板给出提示）。Java 的钻孔
   数据目前只有剖面走廊接口 `/analysis/section-boreholes`，没有“项目孔位清单”
   契约；若产品需要左侧逐孔加载，需要 Java 侧新增只读孔列表接口。
2. **Java 项目与 Python 项目 ID 映射仍未产品化**：java 模式用
   `VITE_JAVA_PROJECT_ID/VERSION_ID` 固定目标版本，路由仍是 Python 项目 UUID 或
   `local`（沿用 W4-05 Q-W405-4）。项目中心切 Java 或建立映射后再去掉环境变量。
3. **生产鉴权**：资产下载复用前端内存中的 JWT；开发密码只放在未提交的
   `.env.java.local`。生产应改为登录态/网关注入（沿用 Q-W405-3）。
4. **下载进度**：当前 `fetch` 整包 ArrayBuffer 后解析，没有逐字节进度；单层
   render GLB 为 0.3–3 MB，加载遮罩已足够。若后续换大模型可加 `ReadableStream`
   进度回调。
