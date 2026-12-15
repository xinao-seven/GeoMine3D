# P6 返工第三批 3a：P6f 白底出图去入口、URL/脚本 API 与帧导出同步

实施日期：2026-12-15
分支：`xinao-seven/gemine3d-phase2-delivery`（交付线，基线 `3c55ef8`）
提交：`96a3ba3 feat(capture): P6f 白底去入口、脚本 API 与帧导出同步`（本地提交，未 push）
范围：仅 P6f；P6g（集成与交付门槛、总回归）留给下一批；未改动沉陷算法/建模。

## 1. 交付内容

### 入口清理与访问契约

- `GeoWorkspaceView.vue`：删除顶栏白底下拉、图号命令与 `thesisLink`；设置面板说明去掉白底入口文案；
  检查菜单/设置/空态/提示/右键/隐藏兼容 DOM 后工作台全站无白底入口与链接，不预加载白底资产；
  普通分析 PNG/帧导出仍在原工具，不跳白底。
- `ThesisCaptureView.vue`：删除工具条、预设标签、返回/导出按钮、方向键换图与 H 切换逻辑；
  仅保留 Esc 返回同项目同版本白名单 mode（`section / clip / virtual / measure / settlement / statistics`，
  缺省回默认模型）；无 mode 或非法 mode 不会任意跳转。
- `router/index.ts` / `router/links.ts` / `capture/presets.ts`：
  - 规范地址 `/thesis/{p}/{fig}?version={v}&clean=1&mode=section`；只保留 version/clean/mode，
    图号仅 `fig5-4 ~ fig5-7`；clean 缺省 1，仅允许 0/1；mode 仅白名单。
  - 旧 `/thesis/7?fig=fig5-6&version=7`、`/workspace/7?version=7&capture=fig5-6` 规范化跳转；
    旧 fig5-8 回同版本沉陷工具；非法图号回工作台提示且不创建导出对象；
    缺 version / 非法 clean / 非法 mode 在白底页明确报错，不静默取活动版本。
  - `useProjectContext.ts` 新增 `requireExplicitVersion` 与可暂停 `enabled`，白底页缺版本时不加载上下文。
- 脚本 API（仅白底路由挂载 `window.geomineCapture`，离开/非法参数不挂载）：
  - `await ready({timeoutMs})`：等待显式版本/READY、所需分析响应、字体、固定机位与首个完整绘制帧；
    默认 60 s 超时；返回锁定的 `{projectId, versionId, figureId, revision}`。
  - `await exportPng({revision})`：校验 revision 与并发；返回 `{blob, provenance, file, provenanceFile, sha256, revision}`，
    不自动下载，由脚本按返回文件名保存；并发返回 `CONCURRENT_EXPORT`；
    路由变化取消在途导出并递增 revision（旧 revision 返回 `STALE_REVISION`）；离开注销对象。
  - 鉴权沿用 `javaClient` Bearer / 项目权限 / READY 校验；401/403/404/业务错误阻止出图并给出错误码与原因；
    不新增匿名 HTTP 接口；白底路由不安装 `remote=1` 调试桥（挂载时清理残留 `__geomine`）。
- 四图固定构图（只加载地层资产、固定机位/参数、不继承工作台临时显隐与动画状态）：
  fig5-4 B—B′ 3D 填充；fig5-5 固定两点测距（8242.045 m）；fig5-6 同线 2D 环+走廊孔；
  fig5-7 中点虚拟孔。页面预览固定 1920×1080 逻辑画布等比适配视口；clean=1 纯白固定构图无控件；
  clean=0 仅显示只读图注与状态（图注不在导出画布内）；PNG 2× 超采样后 3840×2160 不透明白底。
- `capture/requestLog.ts` + `javaClient.ts` + `capture/provenance.ts`：
  记录实际请求路径（逻辑 `/api/v1` 与客户端 `/java-api/v1`）与脱敏参数；登录体仅记 `{redacted:true}`，
  不记录 Authorization/密码/token。provenance 新增 `buildCommit`、`projection`、`origin`、`requests`、
  `analysis`（各端点算法版本/请求体/响应 SHA-256/结果摘要/来源引用）与 `boreholeInput`
  （`scope=RESOURCE`、来源版本、走廊/虚拟孔响应摘要哈希及来源引用、冻结快照哈希与“不能证明全量输入”说明）。
  全量孔来源版本在响应未携带时记 `unknown`，不按项目号推断。

### 帧导出同步（`SceneCanvas.vue` / `capture/frameSequence.ts`）

- `__geomine.animation.exportFrames` 只输出当前 SceneCanvas，单帧钩子仍为当前帧；
  导出时暂停动画时钟（旧场时钟/扫掠推进），逐帧等待：
  - 剖切：`clipApplied` 与封口 `AxialCapManager.buildId`、作用域匹配且 `clipPending` 清空；
  - 沉陷：阶段索引同步且 GPU 绑定层数生效；
  - 剖面：响应线与目标线一致、`applied.seq` 达到目标、三维填充已按该结果重建；
  再等待 Vue 刷新 + 2 帧 rAF + 显式渲染后捕获，替换固定 sleep。
- manifest 每帧记录实际参数、`snapshotKey`、时间、文件哈希与状态；整批记录 `status/failedFrameIndex/error/restored`。
- 慢帧/超时：超时标 `failed`、失败帧无 file/sha 且不补旧帧；成功/失败/取消均在返回前恢复导出前位置、
  游标与播放状态；切版本/卸载取消导出并丢弃恢复动作（`restored.applied=false, discarded=true`）。

## 2. 验收结果

| 检查 | 结果 | 证据 |
|---|---:|---|
| P6f/P6 验收（`tools/verify-v2-p6.mjs`） | **62/62** | [p6-evidence.json](p6-evidence.json) · [regress-p6.log](logs/regress-p6.log) · `exports/` · `frames/` · `clean0/` |
| U02 上下文/路由（`tools/verify-u02-context.mjs`） | **25/25** | [u02-context.log](logs/u02-context.log) · `u02-captures/` |
| U03 总览/白底（`tools/verify-u03-overview-thesis.mjs`） | **14/14** | [u03-verify.log](logs/u03-verify.log) · [u03-verify-evidence.json](u03/u03-verify-evidence.json) |
| U03 真实证据（`tools/capture-u03-evidence.mjs`） | **15/15** | [capture-u03.log](logs/capture-u03.log) · [u03-real-evidence.json](u03-captures/u03-real-evidence.json) |
| P1 勘探线 | **81/81** | [regress-p1.log](logs/regress-p1.log) |
| P2 三套（工作台 76 / 轴切 23 / 测距虚拟孔 34） | **全过** | [工作台](logs/regress-p2-workbench.log) · [轴切](logs/regress-p2-clip.log) · [测距](logs/regress-p2-measure.log) |
| P4 沉陷正式场 | **40/40** | [regress-p4-settlement.log](logs/regress-p4-settlement.log) |
| P5A 统一设置/工具开关 | **59/59** | [regress-p5a.log](logs/regress-p5a.log) |
| P5B 资源/钻孔口径 | **123/123** | [regress-p5b.log](logs/regress-p5b.log) |
| P5C 标量着色/标签 | **46/46** | [regress-p5c.log](logs/regress-p5c.log) |
| P5D 视图/投影/动画 | **62/62** | [regress-p5d.log](logs/regress-p5d.log) |
| P6a 数据与基准 | **43/43** | [regress-p6a.log](logs/regress-p6a.log) |
| P6c+P6d 联动（`verify-p6-linkage.mjs`） | **82/82** | [regress-p6-linkage.log](logs/regress-p6-linkage.log) |
| P6e 其余工具（`verify-p6-tools.mjs`） | **102/102** | [regress-p6-tools.log](logs/regress-p6-tools.log) |
| W405 Java 剖面（临时 5178，已停止） | **38/38** | [regress-w405.log](logs/regress-w405.log) |
| F1 剖面填充（临时 5173 fixture，已停止） | **33/33** | [regress-f1.log](logs/regress-f1.log) |
| F3 3D/2D 联动 + 书签（临时 5173 fixture，已停止） | **53/53** | [regress-f3.log](logs/regress-f3.log) |
| Java 测试（`mvn test`） | **258 项 / 255 通过 / 0 失败 / 3 跳过** | [java-tests.log](logs/java-tests.log) |
| 前端构建（`npm run build`） | 通过 | [build.log](logs/build.log) |
| 1920×1080 / 1280×800 关键帧 | 已存 | `p6f-*-1920.png` · `p6f-fig5-6-clean*-1280.png` · `u03-captures/` |

> 说明：`verify-v2-workbench.mjs` 原 2 项断言“顶栏白底入口可见/可点击”与 P6f“删除全部入口”契约冲突，
> 已同步改为“顶栏项目/版本可见且无白底入口”，检查总数保持 76 项。

### 关键证据

- 四图导出：`exports/fig5-4_3d_section_v7_20261215.{png,provenance.json}`、`fig5-5_measure_*`、
  `fig5-6_BB_section_*`、`fig5-7_virtual_borehole_*`（均 3840×2160 RGBA、alphaMin=255、四角纯白；
  SHA-256 与 provenance.output.sha256 一致；`buildCommit=96a3ba3...`）。
- `clean0/fig5-6_BB_section_*`：clean=0 导出与 clean=1 同构图同哈希（证明页面图注未进入 PNG）。
- 帧导出：`frames/p6f-clip_*`（4 帧 + manifest，含封口 buildId/快照键/恢复位置与游标）、
  `frames/p6f-settle_*`（0/3/6/12 月 4 帧 + manifest，含阶段/快照键/恢复播放状态）、
  `frames/p6f-slow_*`（延迟响应下 3 帧剖面快照等待 + 恢复）；超时失败与切版本丢弃恢复动作记录在
  [p6-evidence.json](p6-evidence.json) 的 `p6f.frames`。
- 白底入口审计、旧 URL 跳转、fig5-8/非法图号/缺版本/非法参数、401/403/404/业务错误注入、
  脚本 API revision/并发/取消、Esc 白名单与双尺寸布局均在 [p6-evidence.json](p6-evidence.json) 的 `checks`。
- 全流程无 Python 业务请求（关闭 Python 业务代理不影响）；页面无未捕获异常。

## 3. 复现命令（Java 18080 + 交付前端 5185 保持运行）

```bash
node tools/verify-v2-p6.mjs
node tools/verify-u02-context.mjs
node tools/verify-u03-overview-thesis.mjs
node tools/capture-u03-evidence.mjs
node tools/verify-p1-section-entry.mjs
node tools/verify-v2-workbench.mjs
node tools/verify-v2-clip.mjs
node tools/verify-v2-measure-virtual.mjs
node tools/verify-settlement-formal.mjs
node tools/verify-v2-p5a.mjs
node tools/verify-java-assets.mjs
node tools/verify-v2-p5c.mjs
node tools/verify-v2-p5d.mjs
node tools/verify-p6-data.mjs
node tools/verify-p6-linkage.mjs
node tools/verify-p6-tools.mjs
# W405：临时 VITE_DEBUG_UI=1 npm run dev:java -- --port 5178
# F1/F3：临时 VITE_SECTION_SOURCE=fixture VITE_DEBUG_UI=1 npm run dev -- --port 5173
cd GeoMine3D && npm run build
cd ../backend-java && mvn test
```
