# P1 勘探线回归修复 · 验收证据

2026-12-14 · 真实 Java + 12-04 正式 READY 版本 · 前端 `xinao-seven/gemine3d-phase2-delivery`

## 1. 验收环境

| 项 | 值 |
|---|---|
| 项目 / 版本 | Java project **7** / version **7**（`hybrid_five_unit_gpr_engineering_20261204`，READY） |
| Java 后端 | `java -jar backend-java/target/geomine3d-backend-0.1.0-W1.jar`，`SERVER_PORT=18080` |
| 依赖 | `backend-java/docker compose up -d mysql redis minio`（MySQL 3306 / Redis 6379 / MinIO 9000） |
| 前端（Java） | `npm run dev:java -- --port 5185 --strictPort`（`.env.java.local`：project 7，版本自动取 activeVersionId） |
| 前端（夹具回归） | `VITE_SECTION_SOURCE=fixture VITE_DEBUG_UI=1 npm run dev:java -- --port 5186 --strictPort` |
| 浏览器 | Chrome headless（CDP），1920×1080 为基准，另测 1280×800 |

> 环境修复说明：本机 `geomine3d-java_minio-data` 卷的 MinIO 元数据已被更新版 MinIO 重新格式化，12-04
> 包的对象目录仍在但不可寻址。验收前从
> `backend-java/src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid/`
> 按内容哈希（SHA-256）重新写入了 35 个 GLB/JSON/VTU 对象到 `geomine3d` 桶；这是环境修复，不是代码改动。

## 2. 本轮实现（P1 范围）

- `GeoWorkspaceView.vue`：`setMode` / `applyModeQuery` 统一走 `openSectionMode()`（打开「勘探线剖面」页签 + 3D 填充 + 端点编辑）；
  删除旧 `sectionDialogVisible` 弹窗、`section-chart` 事件、旧 `pointB` watcher、`loadSectionProfile` 与 `computeSectionHoles` 本地投影。
- `SceneCanvas.vue`：两点选线复用 `pickGroundPoint`/工程坐标转换；第一点仅预览，第二点一次写入完整 A/B；
  `syncSectionLineManager` 改为端点编辑即启用；轴切生效时释放勘探线 3D 裁切；取消选点/拖拽还原指针。
- `api/section.ts` + `stores/sectionStore.ts`：冻结 `{projectId, modelVersionId, a, b, corridorHalfWidthM}` 快照；
  环与走廊两条 POST 逐字段共用 `sectionBody(snapshot)`；独立 loading/error、同快照去重、末帧提交、过期响应丢弃、
  走廊单接口重试；旧图保留时标 `stale`。
- `InspectorPanel.vue`：A/B X/Y、走廊半宽可编辑（Element Plus 表单），新增「重新选两点」「取消选点」「重试走廊」；
  保留左/右、3D 填充开关、拖拽开关；线长与环/孔计数实时显示。
- `SectionProfileChart.vue`：同一张图画全精度环 + Java `sM/offsetM` 实测孔柱与孔号；tooltip 含里程、带符号偏距、标高与来源；
  同屏/全屏切换与 PNG 导出（2×，含环、孔、坐标轴）。
- `SectionLineManager.ts`：保留真实拖拽、指针取消回滚；`clippingEnabled` 让 2D 显示与 3D 裁切解耦。
- `SectionBookmarkPanel.vue`：跨版本书签先切顶栏/场景版本，再在新版本自动恢复；同版本直接恢复端点、半宽、保留侧、相机与图层。
- 回归脚本适配新页签名与新增走廊序列；新增 `tools/verify-p1-section-entry.mjs`。

## 3. 验收结果

> 2026-12-14 P5B 全量孔口径复跑：走廊 **16 孔 / 305 层段**；P1 **81/81**、P1 夹层说明 **6/6**、W405 **38/38**、P5A **59/59**。

```bash
cd GeoMine3D && npm run build                      # 通过（vue-tsc + vite）
node tools/verify-p1-section-entry.mjs             # 81/81
W405_BASE=http://localhost:5185 node tools/verify-w405-java-section.mjs   # 38/38
F1_BASE=http://localhost:5186 node tools/verify-section-fill.mjs          # 全部验证通过
F3_BASE=http://localhost:5186 node tools/verify-f3-linkage-bookmark.mjs   # 全部验证通过
```

P1 脚本关键断言（全部通过）：

- 从 `/workspace/7?version=7` 点击可见「剖面」按钮 → 底部「勘探线剖面」页签；
- 两条 Java POST（`/analysis/section`、`/analysis/section-boreholes`）请求体逐字节相同，状态 200；
- 精确 B—B′：A(37421672.485, 4300144.085) → B(37434472.485, 4300144.085)，12800 m，±300 m；
- 环 **8 对象 / 27 环**，走廊 **16 孔 / 305 层段**（工作台 182 孔全量口径；版本原生快照仍为 12 孔 / 268 段），3D 填充 5084 三角；
- 真实两点选线、真实鼠标拖动端点 B、工程坐标编辑、半宽 300↔350、保留侧只改本地裁切；
- 3D 填充关闭释放网格、重开重建；轴切/勘探线互斥由既有回归覆盖；
- 同屏 → 全屏（图表放大）→ 返回；PNG 可解码且含非背景环/孔/坐标轴像素；
- 面板保存两条不同线（8/27 与 8/29），恢复各线端点，删除只移除目标（Java 书签 CRUD）；
- 1920×1080 与 1280×800 均无横向溢出；1280 下右栏可滚动到 A/B/半宽与操作按钮并点击。

## 4. 证据文件

| 文件 | 内容 |
|---|---|
| `assertions.json` | 81 条断言、两条 POST 的 URL/请求体/状态、两次运行（1920/1280）的 section 摘要 |
| `p1-1920-section-dock.png` | 1920 同屏：3D 剖切 + 环图 + 16 孔 + 右侧参数 |
| `p1-1920-fullscreen.png` | 1920 全屏读图 |
| `p1-1280-section-dock.png` | 1280 同屏布局 |
| `p1-1280-fullscreen.png` | 1280 全屏读图 |
| `downloads/section-1920.png` / `section-1280.png` | 实际导出 PNG（2×，环/孔/坐标轴） |
| `docs/java-backend/captures/w405-*.png`、`w405-browser-evidence.json` | W405 Java 剖面回归重跑证据 |
| `docs/section-fill-captures/*`、`docs/f3-captures/*` | F1/F3 夹具回归重跑证据 |

## 5. 遗留与说明

- 1280×800 下右栏内容高于可视区，参数与按钮通过右栏滚动可达（脚本用 `scrollIntoView` + `elementFromPoint` 证明可点击）；
  未改成更紧凑的折叠布局，留待 P2 工作台壳统一处理。
- 跨版本书签恢复代码已接入（先切版本再自动恢复），本轮受正式库版本限制只验证了同版本两条线的保存/恢复/删除；
  临时双版本库矩阵按拆解归 P7 最终合验。
- 任意线剖面的环数随线与模型相交情况变化（如 B 北移 100 m 为 8/29），属真实几何结果；Golden 精确线仍为 8/27。
- 服务保持运行：Java 18080、前端 5185（Java）与 5186（夹具回归），供业主按常规 UI 走查。
