# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## Commands

### Frontend (GeoMine3D/)
```bash
npm run dev          # Start Vite dev server at localhost:5173
npm run build        # vue-tsc -b && vite build
npm run preview      # Preview production build
```

### Backend (backend/)
```bash
pip install -r requirements.txt
docker compose up -d mysql
alembic upgrade head
python scripts/import_server_data.py
uvicorn app.main:app --reload --port 8000
```

Backend tests use `pytest`. No frontend test or lint tooling is configured (no vitest/jest, no eslint/prettier).

## Project Structure

```
GeoMine3D/                  # Frontend: Vue3 + TS + Vite + Three.js + ECharts
├── src/
│   ├── api/                # workspace.ts — single Axios module for FastAPI /api/v1
│   ├── components/
│   │   ├── three/          # SceneCanvas and Three.js container components
│   │   └── workspace/      # Workbench panels: ResourceExplorer, InspectorPanel, PropertyPanel, AnalysisDock, BoreholeChart
│   ├── views/              # ProjectCenterView.vue (/projects), GeoWorkspaceView.vue (/workspace/:projectId)
│   ├── three/              # Three.js engine
│   │   ├── core/           # SceneManager, CameraManager, RenderManager
│   │   ├── loaders/        # GLTF loader with progress
│   │   ├── managers/       # ModelManager, LayerManager, HighlightManager, SelectionManager
│   │   └── tools/          # ClipTool, MeasureTool, AnnotationTool, StratumExplodeTool, etc.
│   ├── stores/             # 3 Pinia stores: scene, borehole, workspace (+ index)
│   ├── router/index.ts     # 2 routes + redirect / → /projects
│   └── types/              # TS interfaces (borehole, model, scene)
├── vite.config.ts          # Proxy /api /static /data → http://127.0.0.1:8000
└── tsconfig*.json          # @/* alias → ./src/*

backend/                    # Backend: FastAPI + SQLAlchemy + MySQL
├── app/                    # API, services, repositories, models and schemas
├── alembic/                # Database migrations
├── mcp_server.py           # 远程调试 MCP 服务（stdio）：把浏览器 __geomine 桥暴露为 MCP 工具
├── scripts/                # Data import helpers（含 preprocess_basemap.py 底图预处理）
├── uploads/                # 仅运行期上传物：建模任务输入 Excel 与引擎日志（模型产物不在这里）
└── tests/                  # Backend tests

server/                     # 业务数据与模型文件的唯一存放处（原 legacy Flask 服务已移除）
├── data/                   # JSON/Excel/SHP/TIFF business data files
└── static/models/          # 模型文件唯一根目录，对外挂载 /static/models
    ├── web_package/        #   锦界交付包（L01–L14、合并场景、shells/、lods/、z20/、vtu/）
    ├── projects/<pid>/web_package/  # 上传钻孔 Excel 生成的交付包（运行期，gitignore）
    ├── user_uploads/<asset_id>/     # 手动上传的模型版本（运行期，gitignore）
    ├── settlement/         #   沉陷位移场固定数据集
    └── _backup_web_package_20261026/ #   交付包重建前的本机回滚备份（gitignore）
```

## Architecture

- **No authentication** or user system.
- Business metadata is persisted in MySQL through SQLAlchemy; source data is imported from `server/data/` and model files remain in `server/static/models/`.
- The primary frontend is the project center (`/projects`) and the `/workspace/:projectId` visualization workbench.
- **Drag-and-drop** .glb files onto scene to load models.
- FastAPI success payloads are wrapped as `{data}` (list endpoints add `meta`); errors return `{code, message, details, requestId}`. OpenAPI docs at `/docs`.
- **单一模型目录**：所有模型文件都在 `server/static/models`（`settings.source_model_path`），
  `backend/app/main.py` 把它整体挂载在 `/static/models`（NoCacheStaticFiles）；不再有 `/uploads`
  静态挂载。`metadata.source_file/shell_file/lod_files`、`model_versions.file_path` 一律是相对该根
  目录的路径，路径解析集中在 `app/services/model_paths.py`；`model_versions.storage_scope` 仅为历史
  兼容字段（新写入统一 `server_static`，解析时不分叉）。历史目录（`uploads/projects/`、`uploads/models/`）
  由 `backend/scripts/migrate_models_single_root.py` 迁移。
  模型详情/版本下载仍走 `/api/v1/models/{id}/file?variant=render|shell`。
- 远程调试 MCP：`backend/mcp_server.py`（stdio）把浏览器 `window.__geomine` 桥暴露为 29 个
  MCP 工具，链路 MCP → `POST /api/v1/remote/invoke` → WS `/api/v1/remote/ws` → 浏览器
  `remoteBridgeClient.ts`。门控：开发环境默认启用，生产需页面 URL 带 `?remote=1`（`run_js`
  仅 `?remote=1` 时放行）；总开关 `settings.remote_debug_enabled`。详见
  `docs/远程调试MCP指南.md`。注意 `mcp` 依赖固定在 1.x（2.x 强制 starlette>=1，会破坏 fastapi 0.116）。
- 钻孔建模引擎（移植自毕业论文细层化管线）：`backend/modeling_engine/` 把“14层汇总长表 +
  钻孔位置表”全自动建成三维地质模型交付包。链路：前端项目中心“上传钻孔建模” →
  `POST /api/v1/modeling-jobs`（202）→ 建独立项目 + `modeling_jobs` 行 → 子进程
  `python -m modeling_engine.generate`（同一 venv，共享趋势+ARD GP 插值 → 保序投影/尖灭折叠
  → TIN-GTP 建模 → GLB/LOD/VTU/z20 + catalog.json，约 25s）→ 注册进库
  （`metadata.source="modeling"`；钻孔分层颜色按层名映射；`origin_restore` 写回 project）。
  产物在模型根下的 `projects/<project_id>/packages/<content_hash>/`（不可变，与锦界包同构；
  `projects/<project_id>/active.json` 是指向当前生效包的指针），任务输入/日志在
  `backend/uploads/modeling-jobs/<job_id>/`，删项目时整个 `projects/<project_id>/` 一并清理。
  层序由上传表的层顶深度自动推导（不再需要 strat_order_refined.json）；网格规模由数据决定
  （锦界 182 孔 → 16641 节点）；不含 roadways/working_faces/沉陷场（锦界专属）。
  `import_server_data.py` 重跑时按 `metadata.source=="modeling"` 跳过建模资产、按“项目含建模
  内容则不劫持”匹配同名项目。E2E 冒烟：`backend/scripts/smoke_modeling_job.py`。
  渲染网格保留内部三棱柱壁（`LayerResult.render_mesh`，`keep_shared_walls` 把相邻体元共享侧面
  单份保留）：L*.glb/model_combined/z20/lods 用含壁网格，剖切后内部呈柱状实体；`shells/` 存逐层闭合
  壳（surface_mesh）供剖面求交等分析。渲染网格相邻层底面整体下移 `RENDER_INTERFACE_GAP=0.05m`
  抗界面共面闪烁。`build_web_package` 支持 `--z-origin` 显式高程基准（替换既有包时保持对齐）。
  锦界交付包已用本引擎重新生成替换（原包备份 `server/static/models/_backup_web_package_20261026/`）。
- **建模任务队列与实时进度（Redis）**：`backend/app/services/modeling_queue.py` 用 Redis Stream
  （XADD / XREADGROUP / XACK+XDEL / XAUTOCLAIM）+ consumer group 承载建模任务，`modeling_jobs`
  新增 `attempts / next_retry_at / last_heartbeat_at` 三列（迁移 `20261105_0001`）。三层防护各管
  一件事：PEL 认领「读走但没 ACK」的消息、`lease:<job>` 租约保证同一任务不并发、DB 心跳判定
  重启后的僵死任务（`recover_pending_jobs()` 重入队，超 `modeling_max_attempts` 进死信）。
  分布式并发闸门 `slot:<i>`（SET NX PX + 心跳续期）替代进程内 `asyncio.Semaphore`。
  进度由引擎埋点（`modeling_engine/generate.py::_Reporter` 输出 `[progress] {stage,percent,message}`，
  百分比单调不回退）→ Redis Hash 快照 + Redis Stream 事件 → `GET /api/v1/modeling-jobs/{id}/events`
  的 SSE（首帧快照、`Last-Event-ID` 续传、终态 `event: done`、15s keep-alive）；普通任务详情接口
  也带 `percent`，供前端 SSE 不可用时降级轮询。`REDIS_ENABLED=false` 或 Redis 不可用时退回进程内
  任务（与引入 Redis 前行为一致）。水位接口 `GET /api/v1/modeling-queue`。详见
  `docs/Redis任务队列与进度推送.md`。
- **交付包原子生效 + 注册幂等**：引擎先写 `projects/<pid>/.tmp-<job_id>/`，校验 catalog 后按内容
  指纹搬进 `packages/<hash16>/`（同内容重复发布幂等）；数据注册（钻孔/分层/资产/完成状态）在
  **单个事务**里 commit，成功后才用单文件 `os.replace` 切换 `active.json` 指针（Windows 上目录
  rename 非原子），随后回收旧内容目录。资产 identity 是 `(project_id, catalog_code)` 而非文件路径，
  重试/重建都不会多出资产行；`metadata` 新增 `package_hash / package_dir`，公开 URL 带
  `?v=<hash8>`（静态缓存见下）。
- **交付包文件夹导入建项目**：`POST /api/v1/projects/from-package`（multipart，`files` 的
  filename 为剥掉所选文件夹名后的包内相对路径）。前端项目中心「导入交付包」用原生
  `webkitdirectory` 选文件夹，自动定位最浅层 `catalog.json` 为包根、剥离 `vtu/`、`z20/`、
  `active.json`，本地校验逐层 `<code>.glb` 齐全后整包上传（axios `timeout:0` +
  `onUploadProgress` 进度条）。后端 `PackageImportService`（`app/services/package_import_service.py`）
  复用建模链路：暂存 `projects/<pid>/.tmp-import-*/` → `publish_package` → `origin_restore`
  写回 → `register_models_from_catalog` → ImportRun 同事务 commit → 切指针/回收。失败回滚并
  清掉整个 `projects/<pid>/`（新项目必为孤儿）。总量上限 `max_package_upload_mb`（默认 4GB）、
  单文件 `max_upload_size_mb`、文件数 2000；不注册锦界专属 `workings_glb`。catalog 分层编码
  兼容 `layer` 字段方言（model-thesis-private 算法包）并统一归一化为 `code`、`index` 按位置
  补齐后**回写服务端包副本**（标准见 model-thesis-private/DELIVERY_PACKAGE_SPEC.md）；
  `variant_metadata` 对 LOD 路径要求「存在且在模型根内」，否则回退 `<pkg>/lods/<基名>`
  （外部包 catalog 里的生成机绝对路径不再越界 500）。
- **分析结果共享缓存**：`backend/app/services/analysis_cache.py` 以「真实输入 JSON 的 sha256」为键
  （输入变则键变，缓存自然失效），未命中时 `SET NX PX` 单飞、其余短暂等锁后自己算；接入
  `contours / section / virtual-borehole` 三个分析接口，CPU 重活统一 `asyncio.to_thread`。
- **静态模型缓存策略**：`NoCacheStaticFiles`（`app/main.py`）对带 `?v=<内容指纹>` 的请求下发
  `public, max-age=31536000, immutable`，不带 `v=` 仍 `no-cache, must-revalidate`（历史「时而空心」
  脏读故障不回归）；`/api/v1/models/{id}/file` 用 `model_versions.content_hash` 作强 ETag，
  `If-None-Match` 命中返回 304（Starlette 0.47 的 FileResponse 支持 Range 206 但不做条件请求）。
- **指标与 CI**：`GET /metrics`（prometheus-client）暴露缓存命中率、建模任务时长/状态计数；
  `backend/scripts/ci_check.ps1` 与 `.github/workflows/backend-ci.yml` 跑同一套命令
  （`ruff check app tests` + `pytest --cov --cov-fail-under=60`，CI 带 mysql+redis service）。
- **几何双轨（渲染轨 / 分析轨）**：每个交付包同时含两套几何，注册进库时分别写到
  `metadata.source_file`（渲染轨 `L*.glb`，含内部壁、非水密、渲染端必须 `DoubleSide`）与
  `metadata.shell_file`（分析轨 `shells/L*_shell.glb`，闭合壳），另存 `metadata.lod_urls`
  （逐层 LOD 的公开地址，LOD 自渲染轨减面，上传项目也能用）。下载接口
  `GET /api/v1/models/{id}/file?variant=render|shell`（默认 `render`；旧包无分析轨时 404 而
  不是隐式回退）。剖面/体积/等值线一律读壳（`section_service.resolve_layer_files` 优先
  `metadata.shell_file`）。前端在剖切/炸开/沉陷期间抑制 LOD 切低模（低模内部壁已被减面抹平）。
  既有包重建：`python scripts/rebuild_web_package.py --package <交付包> --npz <曲面npz>
  [--project-id <项目>]`（保持原 `z_origin`，保留 `act_params/source/workings_glb` 等元数据，
  `--project-id` 时同步刷新资产 metadata 与版本 size/hash）。
  合并场景同样双轨：`model_combined.glb`（含壁）与 `model_combined_shell.glb`（壳，约 20MB/包）。
- 工作台资源树对每个带 `metadata.shell_file` 的模型提供两个加载按钮：主按钮=含壁版、
  `空心壳`按钮=闭合壳版（互斥，场景图层名带“（空心壳）”后缀，壳版本不参与 LOD）。
- 分析与出图功能（`/api/v1/projects/{id}/analysis/*`，纯函数在 `app/services/analysis_service.py`）：
  - `overview` 厚度分布/深度分布/地层频率/工作面状态统计（前端 AnalysisDock 场景概览与体积储量页签消费）。
  - `virtual-borehole`(POST) 任意点 IDW 插值虚拟钻孔；`reserves` 工作面 shp 圈闭面积×圈内钻孔
    煤厚×密度估算资源量；`contours?layer=` 顶板埋深等值线（IDW 网格 + Marching Squares，
    返回投影坐标线段）。
  - `section`(POST) 两点剖面线对分层闭合壳（`shells/*_shell.glb`）平面求交
    （`app/services/section_service.py`，numpy 自实现三角面求交 + 环线组装，1mm 法向偏移规避
    网格对齐退化），返回逐层 s-z 折线环；前端勘探线剖面图消费。
  - `boundaries` 读取井田边界/工作面 shp 折线（pyshp，`settings.*_boundary_shp`，mtime 缓存）。
- 三维工作台叠加层与工具（SceneCanvas 工具箱“显示/分析”分组）：矿区边界贴地线框
  （`BoundaryOverlay`，钻孔孔口平均高程为基准面）、地层颜色图例、标注持久化
  （`annotations` 表 API，项目模式自动保存/恢复）、测量/标注单条删除与 CSV 导出、
  虚拟钻孔点击查询、剖面工具（两点定义剖面线 → `ClipTool.setCustomPlane` 任意垂直面裁剪 +
  勘探线剖面图对话框，走廊 ±300m 钻孔投影）、分层体积估算（四面体符号体积/竖向比例）、
  埋深等值线（`ContourOverlay` 按埋深配色）、地层 LOD（`StratumLodController` 按相机距离
  切换 `web_package/lods/*_lod50.glb`，沉陷/炸开时自动抑制；由 catalog `source_file` 推导地址；
  LOD 由闭合壳减面生成、不含内部壁）。地层模型默认不透明（加载透明度 0.95→1.0，透明度仍由
  图层控制）。场景保存/快照：头部按钮 → `scene_configs` API（视角/图层/剖切/炸开序列化）与 PNG 导出；
  状态栏鼠标坐标读数（投影面求交 + 悬停表面点高程）。
  GeoTIFF 底图：`scripts/preprocess_basemap.py` 把 UTM49N DEM 重投影到矿区 GK37 带生成
  `/static/models/basemap/`（jpg+json），前端 `BasemapOverlay` 按元数据铺平面纹理；
  交付包 `server/data/tif/20260211.tif` 实测有效区与矿区不重叠（偏东北约 25km），未生成底图。

## Key Conventions

- Path alias `@/*` maps to `./src/*` in both Vite and tsconfig.
- `noUnusedLocals`/`noUnusedParameters` are disabled. ECharts types: use `Record<string, any>`.
- Borehole strata Excel has two column dialects (both headers read 深度/厚度); `detect_strata_convention` picks per file:
  - `bottom_thickness` (旧表 `地层汇总.xlsx`): 深度 = bottom depth, 厚度 = thickness → topDepth = 深度 - 厚度.
  - `top_bottom` (当前表 `地层汇总14层.xlsx`): 深度 = top depth, 厚度 column actually stores bottom depth → thickness = 厚度 - 深度.
- Only boreholes present in the strata table are imported/displayed; coordinates-only holes (in `钻孔位置.xlsx` but not in the strata table) are skipped and removed on re-import.
- 3D boreholes are drawn per layer with the same colors as the chart/table (`borehole_segments.color`); `BoreholeModelLoader` merges one hole's layers into a single `InstancedMesh` (unit cylinder + per-instance matrix/`instanceColor`, zero-thickness layers get no geometry). One `Object3D` per borehole is preserved so pick/remove/visibility/group-opacity keep working.
- Location coordinates (columns: name/x/y/z) are Gauss-Kruger, normalized (project origin subtracted) for Three.js:
  - three_x = geo_x - cx, three_y = geo_z - cz (elevation → up), three_z = geo_y - cy
- Camera far clip: 500000; initial: (0, 6000, 9000); controls max distance: 200000.

## Data Files

| File | Location |
|------|----------|
| Model package catalog | `server/static/models/web_package/catalog.json` |
| Working face data | `server/data/workingfaces.json` |
| Borehole strata (active) | `server/data/boreholes/地层汇总14层.xlsx`（182 孔 × 14 层，列语义 深度=层顶/厚度=层底，路径由 `settings.borehole_strata_file` 指定） |
| Borehole strata (legacy) | `server/data/boreholes/地层汇总.旧表-已停用.xlsx.bak`（旧表，已停用；列语义 深度=层底/厚度=层厚） |
| Borehole coordinates | `server/data/location/钻孔位置.xlsx`（210 孔，其中 28 孔无分层，导入时跳过） |
| .glb models | `server/static/models/web_package/`（L01–L14 分层、model_combined、roadways、working_faces；L*/合并为含内部棱柱壁的渲染网格，shells/ 为逐层闭合壳） |
| 沉陷位移场 | `server/static/models/settlement/`（vertex_offsets.bin/.index.json，前端单模型变形用） |

Models are registered from `web_package/catalog.json` (no static-directory scan); the project origin and vertical scale (20×) come from the catalog `origin_restore`, so boreholes and models share one datum.
