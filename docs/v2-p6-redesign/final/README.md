# P6 返工第四批：P6g 集成与交付门槛（2026-12-15）

分支：`xinao-seven/gemine3d-phase2-delivery`（交付线；P6a–P6f 之后）
范围：全量回归、交付门槛证据、§3 连续操作流程自动化、真实缺陷修复；不新增功能、不删除 P7 旧路径/数据。

## 1. 本批结论

- **自动化回归全部通过**：前端 `npm run build` 通过；Java `mvn test` 258 项 / 255 通过 / 0 失败 / 3 跳过（与基线一致）；
  P6a–P6g 与既有 P1/P2/P4/P5A–D/W405/F1/F3 共 22 份回归日志全部 `[FAIL]=0`；交付证据自检 **74/74**。
- **发现并修复 1 个真实缺陷**：切到统计模块时 `SceneCanvas.applyStatsPause()` 关闭 `SelectionManager` 会触发
  `onSelect(null)` → `analysisLinkStore.pin(null)`，导致返回分析后用户锁定层 L06 被清空并回落 L01（读数由 3.258 m
  变为 23.005 m）。已改为程序性暂停静默保留选中/锁定状态（见 §8），修复后 P6b/P6c/P6d/P6e/P6 回归与 §3 连续流程全部通过。
- **数据口径与 §5 基准一致**：冻结 12/268、全量 182/3268、走廊 16/305、三条剖线、三轴封口、沉陷四期、虚拟孔、
  fig5-5 8242.045 m 均逐项核对（见 §3 与 `reconciliation.json`）。
- **Python 业务代理关闭**（8000 拒连）下普通用户路由 14 条全部仅走 Java `/java-api/v1`（共 201 个 Java 请求，0 旧业务请求、
  0 旧 WS）；夹具结果（W405/F1/F3）单列。
- **已知偶发如实保留**：P6c/P6d 首跑出现 ECharts tooltip 控制台偶发（81/82，唯一失败为未捕获 `TypeError: Cannot set properties of null`），
  保留首跑日志并重跑取证 82/82（见 §8）。
- **自动化通过与业主走查分别登记**：本轮仅自动化通过；业主走查待执行（见 §10）。

## 2. 交付门槛证据索引（`docs/v2-p6-redesign/final/`）

| 证据 | 路径 |
|---|---|
| 对账与哈希自检结果（74 项） | [reconciliation.json](reconciliation.json) · [verify-p6-delivery-evidence.log](logs/verify-p6-delivery-evidence.log) |
| 导出文件/帧序列/关键帧 SHA-256 | [hashes.json](hashes.json) |
| §3 连续操作流程（1920/1280，24 项） | [continuous-flow.json](continuous-flow.json) · [flow/](flow/) · [verify-p6-flow.log](logs/verify-p6-flow.log) |
| 关 Python 代理 Java 主链路审计（14 路由，16 项） | [java-only-audit.json](java-only-audit.json) · [verify-p6-java-only.log](logs/verify-p6-java-only.log) |
| 原始证据 JSON 归档 | [data/](data/)（p6a 对账、p6cd 联动/请求日志、p6e、p6f-p6、workbench、u02/u03） |
| 四图导出（PNG + provenance） | [exports/](exports/)（fig5-4/5-5/5-6/5-7，3840×2160）· [clean0/](clean0/) |
| 帧序列（PNG + manifest） | [frames/](frames/)（剖切 4 帧、沉陷 4 帧、慢帧剖面 3 帧） |
| 双尺寸关键帧 | [keyframes/](keyframes/)（1920×1080 / 1280×800） |
| 全部回归日志 | [logs/](logs/) |

### 2.1 双尺寸关键帧（同时看见三维、两条横轴/趋势、实际读数与工具状态）

| 视口 | 文件 | 画面要点 |
|---|---|---|
| 1920×1080 | [1920-section-d0.png](keyframes/1920-section-d0.png) | 三维 + 2D 剖面（s 轴）+ 厚度条（s 轴）+ 读数条 L06/6400/3.174 m；初始卡片隐藏 |
| 1920×1080 | [1920-section-d200.png](keyframes/1920-section-d200.png) · [1920-section-d400.png](keyframes/1920-section-d400.png) | 三维填充/参考线 + 剖面/厚度 + 浮动趋势卡片（d 轴，43,349 / 43,927 m²）+ 读数条（+200/+400、2 孔 32 段） |
| 1920×1080 | [1920-section-trend-click-d400.png](keyframes/1920-section-trend-click-d400.png) | 点击趋势实点后回到 d=+400 平面与读数 |
| 1920×1080 | [1920-section-linkage.png](keyframes/1920-section-linkage.png) · [1920-section-settlement-strip.png](keyframes/1920-section-settlement-strip.png) | 勘探线 + 沉陷叠加细条（独立标轴）与选层厚度/读数 |
| 1920×1080 | [1920-clip.png](keyframes/1920-clip.png) · [1920-settlement.png](keyframes/1920-settlement.png) · [1920-virtual.png](keyframes/1920-virtual.png) · [1920-measure.png](keyframes/1920-measure.png) | 三轴封口 8 层/31 环/4811 三角；沉陷 4 期曲线与 3.906 m；虚拟孔 17 层/8 邻孔；测量记录 |
| 1280×800 | [1280-section-d200.png](keyframes/1280-section-d200.png) | 三维 + 剖面 704×107 + 厚度条 + 趋势卡片 300×180 + 读数条（L06/6400/3.258 m/+200） |
| 1280×800 | [1280-section-settlement-strip.png](keyframes/1280-section-settlement-strip.png) | 1280 勘探线 + 沉陷细条 + 趋势卡片同屏 |
| 1280×800 | [1280-clip.png](keyframes/1280-clip.png) · [1280-settlement.png](keyframes/1280-settlement.png) · [1280-virtual.png](keyframes/1280-virtual.png) · [1280-measure.png](keyframes/1280-measure.png) | 1280 各工具底栏/读数/工具状态，无横向溢出 |
| 1920/1280 | `stats-{mine,holes,strata,engineering}-{1920,1280}.png`（8 张） | 统计四视图各一张（两尺寸均存）：矿区概况、钻孔与层段、地层模型、工程与沉陷 |

> 关键帧均为 P6g 重新生成（已无顶栏白底入口）；`flow/` 为 §3 连续流程逐步截图（1920 7 张 + 1280 8 张）。

## 3. 数据对账摘要（全量/冻结、分箱、工程资产、沉陷、三条剖线、虚拟孔、fig5-5）

| 项 | 对账结果（独立复算 = 页面/证据） |
|---|---|
| 身份 | 锦界煤矿三维地质模型 / 项目 7 / 版本 7 READY / Gauss-Kruger / 原点 (37428072.485, 4300144.085, 1149.659) m / 20× |
| 哈希前缀 | catalog `0f335cc82a03`、packageManifest `ebb32e1c6e93`、boreholeSnapshot `6dbdabd62f34` |
| 地层资产 | 8 对象 / 8 层（显式 5 / 隐式 3 / 其他 0），哈希齐备 8/8，sharedGeometry 8，未识别 0 |
| 工程资产 | 2 份（roadway 1 / workingFace 1），shiftM=0.321506，shiftApplied=true |
| 沉陷场 | 1 场 `formal_8obj_pim_v1`（simulated）/ 8 层 / 344047 顶点 / 4 期 / 峰值 3.905972 m / dataSha 前缀 `413309872fdd`；峰值 0 / 1.823 / 3.084 / 3.906 m，affectedVertices 0 / 195512 / 206014 / 209513 |
| 全量 RESOURCE | **182 孔 / 3268 段**（来源版本 8）；进尺 25399.53 m（均值 139.558，42.35–287.70）；高程 8 箱 `11,23,39,35,35,23,10,6`；厚度 8 箱 `2746,329,100,36,31,16,8,2`（零厚 4，负厚 0） |
| 冻结 SNAPSHOT | **12 孔 / 268 段**（来源版本 7）；进尺 1871.32 m（均值 155.943，91.03–242.80）；高程 8 箱 `3,0,2,3,1,2,0,1`；厚度 8 箱 `207,37,11,5,2,4,1,1`（零厚 0） |
| 剖线 d=0 | 8 对象 / 27 环；走廊 **16 / 305**；全剖面 2,262,880.188 m²；L06 42,698 m²；顶/底/厚 1110.180 / 1107.006 / **3.174** m |
| 剖线 d=+200 | 8 / 23 环；走廊 2 / 32；全剖面 2,288,227.958 m²；L06 43,349 m²；顶/底/厚 1108.188 / 1104.929 / **3.258** m |
| 剖线 d=+400 | 8 / 23 环；走廊 2 / 32；全剖面 2,315,931.905 m²；L06 43,927 m²；顶/底/厚 1107.454 / 1104.114 / **3.340** m |
| 三轴封口（历史同配置） | X 37428192.485 m：8 层 / 31 环 / 4811 三角；Y 4300064.085 m：8 层 / 25 环 / 5845 三角；Z 1150.91 m：8 层 / 42 环 / 6005 三角 |
| 沉陷 L01 沿线 4 期 | min dz 0 / −1.613 / −2.714 / −3.431 m；s=6400 处 0 / −1.078 / −1.850 / −2.361 m（201 点） |
| 虚拟孔（中点） | 17 层 / 8 邻孔 / 最近 J707 186.95 m；煤3-1 顶 104.83 / 底 108.08 / 厚 3.24 m |
| 测量（fig5-5） | 固定工程点距离 **8242.045 m**（显示倍率 20× 不参与工程距离） |
| 页面对账 | 全量/冻结页面 DOM 与 store 均与独立复算一致；来源版 8/7 分开标注不合并 |

完整字段见 [reconciliation.json](reconciliation.json) 与 [data/p6a-reconciliation.json](data/p6a-reconciliation.json)。

## 4. 请求序号、延迟与性能分位（沿用 P6c/P6d 口径）

- 原始请求流水：[data/p6cd-requests.json](data/p6cd-requests.json)，共 1188 条（ring 594 / corridor 594；1187 条 HTTP 200，
  1 条为连续拖动时被新目标主动取消 `aborted`，失败 0）。数组顺序即请求发出顺序，并与证据 `requestInfo.issued/applied`
  及流程窗口内 `seq 1..N` 对应。
  - 全部单请求耗时：p50 26.1 ms / p95 74.5 ms / p99 81.5 ms / max 87.8 ms
  - ring：p50 32.1 / p95 78.0 / max 87.8 ms；corridor：p50 21.3 / p95 35.0 / max 65.6 ms
- §3 连续流程窗口内（[continuous-flow.json](continuous-flow.json)）：22 个请求（seq 1..22），其中剖面双路 14 个，
  耗时 p50 17.6 / p95 50.7 / max 50.7 ms；seq 连续。
- 性能分位（交付机：Windows 10 / HeadlessChrome 158 / RTX 4060 ANGLE D3D11 / 1920×1080 / 12 核，3×30 s 连续拖动，热身后）：

| 指标 | 实测（p95 / p50 / max） | 样本 | 目标 | 结论 |
|---|---:|---:|---:|---|
| 输入→三维目标 | 2.2 / 1.6 / 3.3 ms | 2182 | ≤50 ms | 达标 |
| 输入→三维游标 | 1.0 / 0.8 / — ms | 126 | ≤50 ms | 达标 |
| 帧间隔（rAF） | 30.0 / 10.0 / 49.9 ms | 6584 | ≤33 ms | 达标 |
| 响应完成→图表绘制 | 43.8 / 21.7 / — ms | 593 | ≤100 ms | 达标 |
| 本机松手→最终双路完成 | 115.2 / 92.7 / 121.5 ms | 21 | ≤800 ms | 达标 |
| 连续请求组/秒 | 连续 7，含终点窗口 8（终点另计） | — | ≤7 组/秒 | 达标 |
| 在途组 | ring/corridor 均 ≤1 | — | 单组在途 | 达标 |
| 趋势点数 / 环缓存 | 256 / 8 组 · 0.75 MiB | — | ≤256 / ≤8 组或 32 MiB | 达标 |

## 5. 导出文件与哈希复核（[hashes.json](hashes.json)）

四图均为 3840×2160 RGBA、alphaMin=255、四角纯白（255,255,255）、文件 SHA-256 与同目录 `.provenance.json`
的 `output.sha256` 及字节数一致；provenance 无凭据（无密码/Authorization/Bearer），`requests` 仅记 `/api/v1` 逻辑路径与
`/java-api/v1` 客户端路径、登录体脱敏，`boreholeInput` 记录 RESOURCE 范围/来源版本 unknown（不按项目号推断）与冻结哈希。

| 图 | PNG 字节 | SHA-256 | provenance 关键内容 |
|---|---:|---|---|
| fig5-4 3D 剖面 | 1,263,123 | `b3d1169e0fdd106cf71c66a48396b478da9d53f63bc207c5bbb3714ae94fd9e3` | 8 对象 / 27 环 / 2,262,880.188 m²；B—B′ 固定端点 |
| fig5-5 测距 | 1,287,699 | `6f761d12608fec6992199c4f8e172cbca93cf9931a8f80f27197a6c7b1ae4d84` | 8242.045 m；displayZScale=20 |
| fig5-6 2D 环+走廊 | 581,747 | `8fde67fc1d84e9b3b246cbe1048e569195da606816636063489ae9b2c37c5fef` | 8/27 环、16/305 孔段；clean=0 同哈希 |
| fig5-7 虚拟孔 | 1,259,064 | `260e0fa801ca96723fca22ef3aa3d29023fb06087c2b1dd42499e4860ecbe365` | 17 层 / 8 邻孔 / J707 186.95 m；煤3-1 104.83 / 108.08 / 3.24 m |

帧序列 manifest 与 PNG 哈希复核（`frames/`）：`p6f-clip` 4 帧（封口 buildId/快照键/恢复位置与游标）、`p6f-settle`
4 帧（0/3/6/12 月，恢复阶段与播放状态）、`p6f-slow` 3 帧（延迟响应下等待目标剖面快照并恢复）；超时失败与切版本丢弃恢复动作
记录在 [data/p6f-p6-evidence.json](data/p6f-p6-evidence.json)。

> 说明：四图 provenance `buildCommit=96a3ba34a75a`（P6f 提交；当前 5185 Vite dev 进程在该提交启动，P6g 产品修复通过热更新生效且
> 不改变四图构图/数据）。P6g 修复与脚本提交见 §8。

## 6. §3 连续操作流程自动化步骤清单（[verify-p6-flow.mjs](../../../tools/verify-p6-flow.mjs)）

一次会话内**不离开分析**完成：拖动整线 → 固定趋势卡片 → 播放 → 暂停 → 换工具（虚拟钻孔）并返回勘探线 → 切统计 → 返回分析；
随后在 1280×800 复跑同类连续流程。每步断言三维/剖面/厚度/趋势/读数/工具状态同屏、暂停后静止 900 ms 无新剖面请求、
换工具与切统计无后台推进、两尺寸 `scrollWidth <= innerWidth` 无横向溢出。

| # | 步骤 | 动作 | 断言要点 |
|---:|---|---|---|
| 1 | 1920-init | 进入工作台打开勘探线，锁定 L06 / s=6400 | 8/27 环、16/305 走廊成对；三维 1228×720；读数 3.174 m / 42,698 m²；卡片初始隐藏；无溢出 |
| 2 | 1920-drag-d200 | 拖动整线北移 +200 m | 真实双 POST；读数 3.258 m / 43,349 m² / 2 孔 32 段；卡片自动出现 `d +200 m · 43,349.00 m²` |
| 3 | 1920-pin-card | 点击固定趋势卡片 | `pinned=true`、`data-pinned=1` 常显 |
| 4 | 1920-play | 真实点击“播放扫掠”按钮 | 播放中游标/目标推进、趋势点与读数随实点变化、卡片可见 |
| 5 | 1920-pause | 再次点击按钮暂停；等 900 ms | 位置/读数/趋势保留；静止期间剖面请求计数不变；无溢出 |
| 6 | 1920-switch-virtual | 不离开分析开启“虚拟钻孔” | 底栏切到虚拟孔、三维保持、无剖面后台请求、sweep 位置保留 |
| 7 | 1920-back-section | 点击任务项切回勘探线 | 位置/趋势/读数/卡片保留、不自动续播、无新剖面请求 |
| 8 | 1920-virtual-off | 关闭虚拟钻孔工具 | 仍在分析模块，剖面状态不变 |
| 9 | 1920-stats | 切到统计模块并停 900 ms | 统计面板占满；场景隐藏且渲染暂停；位置/趋势保留、无新剖面请求；无溢出 |
| 10 | 1920-return-analysis | 返回分析模块并停 600 ms | 三维/剖面/厚度恢复；L06 锁定与读数、趋势、卡片保留；不自动续播；无新剖面请求 |
| 11 | 1280-init | 切到 1280×800 保留会话 | 三维 718×440、剖面 704×107、厚度 704×43、卡片 300×180、读数条固定；无溢出 |
| 12 | 1280-drag-d600 | 1280 下拖动整线至 +600 m | 真实双 POST；与 Java 独立复算一致（厚 3.412 m / L06 44,463 m² / 12 孔 176 段）；卡片同步 |
| 13 | 1280-play | 1280 下点击播放按钮 | 播放中三维/两轴/卡片/读数同屏，无溢出 |
| 14 | 1280-pause | 1280 下暂停；等 900 ms | 停止推进、无新请求、读数/趋势保留、无溢出 |
| 15 | 1280-switch-virtual | 1280 下换工具（虚拟钻孔） | 底栏切换、三维保持、无剖面后台请求、无溢出 |
| 16 | 1280-back-section | 1280 下切回勘探线 | 位置/趋势/读数/卡片保留、不自动续播、无新剖面请求 |
| 17 | 1280-stats | 1280 下切统计并停 900 ms | 统计面板显示、场景隐藏暂停、无新剖面请求、无溢出 |
| 18 | 1280-return-analysis | 1280 下返回分析并停 550 ms | 勘探线/三维恢复、位置/趋势/读数保留、不自动续播、无溢出 |

流程结果：**24/24 通过**，控制台无未捕获异常；逐步截图见 [flow/](flow/)，完整状态快照与请求记录见 [continuous-flow.json](continuous-flow.json)。

## 7. 全量回归结果（按顺序执行；日志见 `logs/`）

| 检查 | 结果 | 日志 / 说明 |
|---|---:|---|
| 前端构建 `npm run build`（`vue-tsc -b && vite build`） | 通过 | [build.log](logs/build.log) |
| 后端 Java `mvn test` | **258 项 / 255 通过 / 0 失败 / 3 跳过** | [java-tests.log](logs/java-tests.log)（与基线一致，新增不降） |
| P6a `verify-p6-data.mjs` | **43/43** | [regress-p6-data.log](logs/regress-p6-data.log) |
| P6b 工作台/四视图 `verify-v2-workbench.mjs`（同时为 P2 工作台） | **76/76** | [regress-workbench.log](logs/regress-workbench.log) · 修复后复跑 [regress-workbench-rerun.log](logs/regress-workbench-rerun.log) |
| P6 `verify-v2-p6.mjs`（统计/白底/脚本 API/帧导出） | **62/62** | [regress-p6.log](logs/regress-p6.log) · 修复后复跑 [regress-p6-rerun.log](logs/regress-p6-rerun.log) |
| P6c/P6d `verify-p6-linkage.mjs`（含 3×30 s 性能分位） | **82/82** | 首跑偶发 [regress-p6-linkage-run1-console-flake.log](logs/regress-p6-linkage-run1-console-flake.log) → 重跑 [run2](logs/regress-p6-linkage-run2.log) · 修复后复跑 [rerun](logs/regress-p6-linkage-rerun.log) |
| P6e `verify-p6-tools.mjs` | **102/102** | [regress-p6-tools.log](logs/regress-p6-tools.log) · 修复后复跑 [regress-p6-tools-rerun.log](logs/regress-p6-tools-rerun.log) |
| U02 `verify-u02-context.mjs` | **25/25** | [regress-u02.log](logs/regress-u02.log) |
| U03 `verify-u03-overview-thesis.mjs` | **14/14** | [regress-u03.log](logs/regress-u03.log) |
| U03 真实证据 `capture-u03-evidence.mjs` | **15/15** | [capture-u03.log](logs/capture-u03.log) |
| P1 `verify-p1-section-entry.mjs` | **81/81** | [regress-p1.log](logs/regress-p1.log) |
| P2 轴切 `verify-v2-clip.mjs` | **23/23** | [regress-p2-clip.log](logs/regress-p2-clip.log) |
| P2 测距/虚拟孔 `verify-v2-measure-virtual.mjs` | **34/34** | [regress-p2-measure.log](logs/regress-p2-measure.log) |
| P4 沉陷正式场 `verify-settlement-formal.mjs` | **40/40** | [regress-p4-settlement.log](logs/regress-p4-settlement.log) |
| P5A `verify-v2-p5a.mjs` | **59/59** | [regress-p5a.log](logs/regress-p5a.log)（串行执行，脚本恢复默认个人配置） |
| P5B `verify-java-assets.mjs` | **123/123** | [regress-p5b.log](logs/regress-p5b.log)（串行执行） |
| P5C `verify-v2-p5c.mjs` | **46/46** | [regress-p5c.log](logs/regress-p5c.log)（串行执行，结束恢复默认） |
| P5D `verify-v2-p5d.mjs` | **62/62** | [regress-p5d.log](logs/regress-p5d.log)（串行执行，v7/v8 均恢复默认） |
| **夹具单列** W405 `verify-w405-java-section.mjs`（临时 5178 `VITE_DEBUG_UI=1`，已停止） | **38/38** | [regress-w405.log](logs/regress-w405.log) · [vite-5178.log](logs/vite-5178.log) |
| **夹具单列** F1 `verify-section-fill.mjs`（临时 5173 fixture，已停止） | **33/33** | [regress-f1.log](logs/regress-f1.log) |
| **夹具单列** F3 `verify-f3-linkage-bookmark.mjs`（临时 5173 fixture，已停止） | **53/53** | [regress-f3.log](logs/regress-f3.log) · [vite-5173-fixture.log](logs/vite-5173-fixture.log) |
| P6g §3 连续操作流程 `verify-p6-flow.mjs` | **24/24** | [verify-p6-flow.log](logs/verify-p6-flow.log) |
| P6g Java 主链路审计 `verify-p6-java-only.mjs` | **16/16** | [verify-p6-java-only.log](logs/verify-p6-java-only.log) |
| P6g 交付证据自检 `verify-p6-delivery-evidence.mjs` | **74/74** | [verify-p6-delivery-evidence.log](logs/verify-p6-delivery-evidence.log) |

- 执行顺序：构建/Java 测试 → P6 统计与联动 → 白底/出图 → 既有回归（P1/P2/P4 → P5A→P5B→P5C→P5D 串行恢复偏好 → W405 → F1/F3）。
- **关 Python 业务代理**：复核 `127.0.0.1:8000` 拒连（ECONNREFUSED），上述 Java 主链路回归均在此状态下执行；
  `verify-p6-java-only.mjs` 在普通用户路由（不带 `?remote=1`）打开工作台模型、统计四视图、分析五工具与白底四图共 14 条路由，
  浏览器全部业务请求仅发往 `/java-api/v1`（201 个 Java 请求），无 `/api/`、`/static/`、`/data/` 旧业务请求，无旧 WS
  `/api/v1/remote/ws`（仅 Vite HMR 同源 WS 14 次，已记录）。自动化脚本自身以 `?remote=1` 启用 `window.__geomine` 调试桥时，
  会尝试连接旧 MCP 中继 WS（Python 关闭时连接被拒），该调试桥 WS 在 `continuous-flow.json` 中单列，不属于普通用户路径。
- 过时断言同步：本批未发现需要同步的旧数据口径断言；冻结 12/268、工作台全量 182/3268、走廊 16/305 等均与脚本断言一致。

## 8. 修复项与失败项清单

### 8.1 修复项

1. **切统计再返回丢失选中层（真实缺陷）**
   - 现象：分析页锁定 L06 / s=6400 后切到“统计”再返回，选层回落为 L01，读数从 3.258 m 变为 23.005 m。
   - 原因：`SceneCanvas.applyStatsPause()` 调用 `selectionManager.setEnabled(false)`，`SelectionManager` 关闭拾取时触发
     `onSelect(null)` → `SceneCanvas` 选择回调调用 `linkStore.pin(null, 'scene3d')`。
   - 修复：`SelectionManager.setEnabled(enabled, silent = false)` 增加静默参数（程序性暂停仅关闭拾取，不触发 `onSelect(null)`
     与高亮清空）；`SceneCanvas.applyStatsPause()` 使用 `setEnabled(false, true)`。真实点击空白处仍正常取消选中/锁定。
   - 验证：`verify-p6-flow.mjs` 新增固定选层跨工具/统计往返断言；修复后 `verify-v2-workbench` 76/76、`verify-v2-p6` 62/62、
     `verify-p6-linkage` 82/82、`verify-p6-tools` 102/102、`verify-p6-flow` 24/24 全部通过。
2. **联动证据截图路径元数据**：`verify-p6-linkage.mjs` 截图返回值由旧路径 `docs/v2-p6-redesign/p6cd/` 更正为实际输出目录
   `docs/v2-p6-redesign/p6cd-layout/`（仅证据元数据，不改行为；修复后重跑 82/82）。

### 8.2 失败项与复现命令

- **当前未解决失败项：无**（`outstandingFailures: []`）。
- **已记录偶发（已复跑取证，未掩盖）**：`verify-p6-linkage.mjs` 首跑 81/82，唯一失败为
  “全程无未捕获异常 / 运行时控制台错误”：ECharts TooltipView 在图表销毁瞬间 `TypeError: Cannot set properties of null (setting 'innerHTML')`。
  首跑日志：[regress-p6-linkage-run1-console-flake.log](logs/regress-p6-linkage-run1-console-flake.log)；
  重跑 82/82：[run2](logs/regress-p6-linkage-run2.log)、[rerun](logs/regress-p6-linkage-rerun.log)。
  复现命令：`node tools/verify-p6-linkage.mjs`（业务断言不失败；偶发取决于关闭图表/工具时 tooltip 是否在渲染中）。

复现命令（Java 18080 + 交付前端 5185 `--mode java` 保持运行；Python 8000 关闭）：

```bash
node tools/verify-p6-data.mjs
node tools/verify-v2-workbench.mjs
node tools/verify-v2-p6.mjs
node tools/verify-p6-linkage.mjs          # 含 3×30s 性能分位；P6_PERF_SKIP=1 仅功能
node tools/verify-p6-tools.mjs
node tools/verify-u02-context.mjs
node tools/verify-u03-overview-thesis.mjs
node tools/capture-u03-evidence.mjs
node tools/verify-p1-section-entry.mjs
node tools/verify-v2-clip.mjs
node tools/verify-v2-measure-virtual.mjs
node tools/verify-settlement-formal.mjs
node tools/verify-v2-p5a.mjs
node tools/verify-java-assets.mjs
node tools/verify-v2-p5c.mjs
node tools/verify-v2-p5d.mjs
node tools/verify-p6-flow.mjs             # §3 连续操作流程（1920/1280）
node tools/verify-p6-java-only.mjs        # 关 Python 代理下普通路由 Java-only 审计
node tools/verify-p6-delivery-evidence.mjs # 对账与哈希自检
# W405：临时 VITE_DEBUG_UI=1 npm run dev:java -- --port 5178 --strictPort（用后停止）
node tools/verify-w405-java-section.mjs
# F1/F3：临时 VITE_SECTION_SOURCE=fixture VITE_DEBUG_UI=1 npm run dev -- --port 5173 --strictPort（用后停止）
node tools/verify-section-fill.mjs
node tools/verify-f3-linkage-bookmark.mjs
cd GeoMine3D && npm run build
cd ../backend-java && mvn test
```

## 9. 服务状态

- 交付前端 5185（`vite --mode java --host 0.0.0.0 --port 5185 --strictPort`）与 Java 18080 自始至终保持运行；
  临时服务 5178（W405）与 5173（F1/F3）已停止，Python 8000 保持关闭。
- 收尾可用性复核（2026-12-15T23:20:58+08:00）：5185 GET / → 200；18080 POST `/api/v1/auth/login` → 200；
  5173/5178/8000 未监听。见 [service-check.log](logs/service-check.log)。

## 10. 自动化通过与业主走查分别登记

| 类别 | 状态 | 范围 |
|---|---|---|
| 自动化 | **通过**（74/74 交付证据自检；22 份回归日志 `[FAIL]=0`；Java 255/258 通过/3 跳过/0 失败） | 上述全部脚本与证据 |
| 业主走查 | **待执行**（本轮 worker 不代替业主确认） | 按方案 §3 连续操作全程不离开分析（拖动/播放/暂停/换工具/切统计再返回，检查无横向溢出）；两尺寸统计四视图点选/筛选/来源切换；白底规范 URL 与脚本导出体验；确认接受“全量 182 孔为统计默认、冻结 12 孔可切换”等取舍 |

## 11. 遗留与风险

1. 四图 provenance 的 `buildCommit` 为 `96a3ba34a75a`（P6f 提交）：5185 Vite dev 进程在该提交启动，P6g 产品修复已通过热更新
   生效且不影响四图构图/数据；若需 provenance 记录 P6g 提交，需重启 5185 后重跑 `verify-v2-p6.mjs`（本批按任务要求保持 5185 不中断）。
2. 自动化脚本使用 `?remote=1` 调试桥时会尝试连接旧 MCP 中继 WS（`/api/v1/remote/ws`），Python 关闭时连接被拒，不影响功能；
   普通用户路由（无 `?remote=1`）审计为零旧业务请求、零旧 WS（含 HMR 均记录）。
3. 业主走查尚未执行，按方案“自动化通过与业主走查分别登记”留待业主确认后补登。
4. P7 待处理的旧路径/旧数据未删除；本批仅修复统计往返选中层丢失与联动证据路径元数据。
