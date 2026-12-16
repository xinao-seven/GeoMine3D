# P7a · 旧路径移除、交付洁净、后端守护与全量回归

实施日期：2026-12-16
工作区：主项目 `E:\code\GeoMine3D`（`main` 分支，含交付线 `xinao-seven/gemine3d-phase2-delivery`，基线 `103711c`）
服务：Java `18080`（由守护托管）、交付前端 `5185`（`vite --mode java`）保持运行；静态预览 `5190` 仅验收临时使用。
数据纪律：**未执行 §6 数据清理，未删除任何项目/版本/书签/blob 记录**；清理交接见 `p7b-handoff.md`。

## 1. 交付内容

### 1.1 旧路径移除与交付洁净

- 路由/入口：`/`、`/projects`、未知路由与已清项目统一回演示工作台 `/workspace/7?version=7`；`/overview/:id` → `mode=statistics`；`/projects/:id/modeling` → 工作台提示「建模功能暂未开放」（`VITE_MODELING_ENABLED` 开关已移除，旧建模页无法加载）；`?toolbox=` 映射为 `mode` 并剥离；`mode=bookmarks` → `section`；旧 `/thesis` query 与 `?capture=` 规范化为 `/thesis/7/:figureId?version=&clean=1`；旧 fig5-8 回同版本沉陷；非法图号/缺版本明确报错且不创建导出对象。
- 版本/项目归属：显式版本已清或非 READY 时回项目活动 READY 版本并提示原因（`版本 999999 已不可用，已回到活动版本 v1`）；项目 404 回演示工作台并提示；白底出图禁用回退，保持显式报错。修复了 `useProjectContext` 重定向时 `applying` 锁导致目标项目未重新解析的问题。
- 交付构建禁用：静态构建 `/workspace/local` → `/workspace/7`；`?source=python`、`?remote=1` 剥离；`installRemoteControl` 仅 `import.meta.env.DEV`；`/v2-mock`、`/fixtures` 等不发布且 `--mode java` 开发服直接 404。
- 删除旧页面/组件/API：`ProjectCenterView.vue`、`ModelingTaskView.vue`、`AnalysisDock.vue`、`BoreholeChart.vue`、`CapabilityPanel.vue`、`components/modeling/*`、`api/modeling*`、`stores/modelingStore.ts`、`types/modeling.ts`、`utils/modeling*`、`StatusChip.vue`、`api/workspace.ts`、`BasemapOverlay/BoundaryOverlay/ContourOverlay`、`AnnotationTool`、`remoteBridgeClient.ts`；`SceneCanvas.vue` 移除标注/边界/等值线/底图/旧虚拟孔卡片与 Python 调用。
- 配置：`vite.config.ts` 按模式分流——交付模式只代理 `/java-api → 18080/api` 并拦截 `/api`、`/static`、`/data`；构建后剔除 `public/` 中 `v2-mock/fixtures/samples/templates/settlement-prototype.html`。`src/api/section.ts` 在非 DEV 构建拒绝 fixture 数据源。
- 静态分发凭据：新增 `public/runtime-config.js`（占位，无密钥）+ `readEnv` 运行时配置优先，`npm run build` 不烘焙 `Admin@12345`；部署方在运行目录覆盖该文件注入 Java 凭据。
- 明细见 `legacy-paths.md`、`build-cleanliness.md`，运行/排障见 `RUNBOOK.md`。

### 1.2 后端自启/守护

- 新增 `backend-java/scripts/delivery/`：`start-backend.ps1`（Docker 依赖 healthy 校验 + `SERVER_PORT=18080` 启动 jar + readiness 轮询，可重复执行）、`run-backend.ps1`（单实例守护循环，进程退出/健康失败自动拉起）、`install-guard.ps1`、`uninstall-guard.ps1`、`status-guard.ps1`、`_common.ps1`。
- 已安装 Windows 计划任务 `GeoMine3D-Backend-Guard`（当前用户登录触发，无优化回退 HKCU Run），不写明文密钥。
- 实测停止 Java PID 33760 后约 13 秒内自动拉起新 PID 28132，readiness/liveness 均 200。详见 `autostart-guard.md`、`logs/guard-selfheal.log`、`logs/status-guard-after.json`。

### 1.3 验收脚本

- 新增 `tools/verify-p7-delivery.mjs`：旧深链/禁用入口/版本切换 + 关闭 Python 后网络审计 + 1920×1080/1280×800 两尺寸主流程（默认工作台→五项分析→统计四页→书签恢复→白底 URL/脚本 API 导出）+ 静态 dist 洁净 + static 模式禁用入口。
- 新增 `tools/run-p7-regression.ps1`：一键串行运行 P1/P2/P4/P5A–D/P6/P6a/P6-flow/P6-linkage/P6-tools/U02/U03/capture/W405/F1/F3，自动起停 5178（W405 调试服）与 5173（fixture）临时服务，日志写入 `docs/v2-p7/logs/regress-*.log` 并生成 `regression-summary.json`。
- 更新脚本以匹配 P7 契约：`verify-v2-workbench.mjs`（项目 404 回演示工作台）、`verify-u02-context.mjs`（项目 404 回演示工作台）、`tools/verify-p6-linkage.mjs` 与 `tools/verify-w405-java-section.mjs`（不再请求 `/fixtures` 静态资源，改用真实 Java 响应/仓库 Golden 夹具）。

## 2. 验收结果汇总

| 检查 | 结果 | 证据 |
|---|---|---|
| P7 dev 深链/网络/两尺寸（5185） | **50/50** | `logs/verify-p7-dev.log` · `network-audit.json` |
| P7 static 构建/深链/网络/两尺寸（5190） | **51/51** | `logs/verify-p7-static.log` · `static-audit.json` |
| 前端构建 `npm run build` | 通过（无新增告警；仅既有 >500 kB 提示） | `logs/build.log` |
| Java `mvn test`（含 Docker Testcontainers） | **258 项 / 255 通过 / 0 失败 / 3 跳过**（基线不降） | `logs/java-tests.log` |
| Java 主链 `main_chain.py`（18080） | 通过（新建项目 8/版本 9/书签 84；8 资产/12 孔/268 段/8 对象 27 环） | `logs/main-chain.log` · `logs/main_chain_report.json` |
| 全量回归编排 `run-p7-regression.ps1` | **21/21 脚本通过** | `regression-summary.json` · `logs/run-regression.log` |
| 守护自愈实测 | 停止后端后约 13s 自动恢复，readiness/liveness 200 | `autostart-guard.md` · `logs/guard-selfheal.log` |

### 2.1 全量回归明细（`docs/v2-p7/regression-summary.json`）

| 脚本 | 结果 | 日志 |
|---|---|---|
| P1 勘探线 | 81/81 | `logs/regress-p1.log` |
| P2 工作台 | 76/76 | `logs/regress-p2-workbench.log` |
| P2 轴切 | 23/23 | `logs/regress-p2-clip.log` |
| P2 测距/虚拟孔 | 34/34 | `logs/regress-p2-measure.log` |
| P4 沉陷正式场 | 40/40 | `logs/regress-p4-settlement.log` |
| P5A 统一设置/工具开关 | 59/59 | `logs/regress-p5a.log` |
| P5B 资源/钻孔口径 | 123/123 | `logs/regress-p5b.log` |
| P5C 标量着色/标签 | 46/46 | `logs/regress-p5c.log` |
| P5D 视图/投影/动画 | 62/62 | `logs/regress-p5d.log` |
| P6 统计/白底（含两尺寸与导出） | 62/62 | `logs/regress-p6.log` |
| P6a 数据与基准 | 43/43 | `logs/regress-p6a.log` |
| P6g 连续操作流程（两尺寸） | 24/24 | `logs/regress-p6-flow.log` |
| P6c/P6d 同屏联动与性能 | 82/82 | `logs/regress-p6-linkage.log` |
| P6e 工具同屏反馈 | 102/102 | `logs/regress-p6-tools.log` |
| U02 上下文（断言更新后） | 通过（25 项） | `logs/regress-u02.log` |
| U03 总览/白底冒烟（P6f） | 14/14 | `logs/regress-u03.log` |
| U03 真实证据/导出（capture） | 15/15 | `logs/regress-u03-capture.log` |
| UI5 截图 capture | 退出 0（输出 `regress/ui5/`） | `logs/regress-ui5-capture.log` |
| W405 Java 剖面（临时 5178） | 38/38 | `logs/regress-w405.log` |
| F1 剖面填充（临时 5173 fixture） | 33/33 | `logs/regress-f1.log` |
| F3 3D/2D 联动+书签（临时 5173 fixture） | 53/53 | `logs/regress-f3.log` |

> 回归脚本输出的历史证据目录（`docs/p1-section-entry` 等）执行后已还原到 HEAD，避免与 P7 证据混淆；本次输出全部归档在 `docs/v2-p7/`。

### 2.2 双版本矩阵与异常路径

- 版本矩阵：复用 Java 库内 READY 的 version 7（v1，活动）与 version 8（v2），P7 脚本完成 `7→8→7` 切换并验证上下文键与 Java 请求版本路径变化；P6/P5 回归另覆盖切版本取消旧请求、资源释放与几何/纹理不增长（P5B/P5D/P6-linkage/P6-tools）。
- 低权限/失败重试/缺数据：由 P6 回归（401/403/404/业务错误阻止出图）、P6-linkage（单路 500、慢网 600ms、乱序、重试恢复）、P5A/P5B/P5D（权限隔离、资源重试、缺数空态）覆盖，均通过。
- 反复切模块不增长几何/纹理：F1（连续 3 轮开关几何 20→20、关闭后 4→4）、P5D/P6-tools 均断言通过。

## 3. 网络审计要点

- Python 8000 业务代理关闭（连接被拒）下，dev 5185 全流程：旧业务请求 0、旧 WS 0、fixture/v2-mock 请求 0，Java 请求 736 条、已返回响应 `X-Trace-Id` 缺失 0（7 条为切页主动取消的在途请求）。
- static 5190：旧业务请求 0、旧 WS 0、Java 请求 746 条、`X-Trace-Id` 缺失 0（9 条取消）；`dist` 14 个文件，无 `v2-mock`/夹具/旧路径字符串，无烘焙口令。
- 两尺寸流程各 12 步（工作台模型、勘探线、轴切、虚拟孔、测距、沉陷、统计四页、书签恢复、白底 fig5-6），无横向溢出、无控制台异常，均带 Java trace 与版本路径证据；截图 `screenshots/` 24 张（12 步 × 2 尺寸），白底导出 PNG+provenance 在 `exports/`（3840×2160，fig5-6）。

## 4. 目录索引

- `RUNBOOK.md`：后端启动/守护/前端 5185 与静态分发/排障。
- `legacy-paths.md`：§4 旧入口逐项清单、删除组件、Python 消费清理与断言结果。
- `build-cleanliness.md`：dist 清单与洁净核对。
- `autostart-guard.md`：自启守护安装与自愈实测。
- `p7b-handoff.md`：未清理数据盘点与 P7b 交接（项目 8/版本 9/书签 84 等）。
- `network-audit.json` / `static-audit.json`：浏览器全量请求、检查项、dist 审计。
- `regression-summary.json`、`logs/`：全量回归与构建/测试日志。
- `screenshots/`、`exports/`、`regress/`：两尺寸截图、白底导出、capture 输出。

## 5. 复现

```powershell
# 后端（或由守护自动拉起）
powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/start-backend.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/status-guard.ps1

# 交付前端 5185
cd GeoMine3D; npm run dev:java -- --host 0.0.0.0 --port 5185 --strictPort

# P7 深链/网络/两尺寸
cd ..
node tools/verify-p7-delivery.mjs --mode=dev --base=http://localhost:5185 --out=docs/v2-p7/network-audit.json

# 全量回归（临时夹具/W405 服务自动起停）
powershell -NoProfile -ExecutionPolicy Bypass -File tools/run-p7-regression.ps1

# Java 测试 + 主链
cd backend-java; $env:DOCKER_HOST='npipe:////./pipe/dockerDesktopLinuxEngine'; mvn test
python tools/e2e/main_chain.py --base-url http://localhost:18080
```
