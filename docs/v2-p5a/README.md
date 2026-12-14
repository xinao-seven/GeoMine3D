# P5-1 · 工作台职责分离、分析工具开关与统一设置模态框

实施日期：2026-12-14
工作区：`gemine3d-phase2-delivery`（分支 `xinao-seven/gemine3d-phase2-delivery`）
基线：P1/P2/P3/P4 已并入；本次只改 P5-1 范围，不动沉陷算法与建模。

## 1. 业主反馈的落地结果

### 1.1 五个分析工具默认关闭、各给一个明确开关

| 工具 | 开关落点 | 开启时初始化 | 关闭时释放 |
|---|---|---|---|
| 勘探线剖面 | 左列任务行开关 / 右栏开启闸门 | `sectionStore.setEnabled(true)` + `ensureLoaded()`，请求环与走廊 | `sectionStore.close()`：中止请求、清空环/走廊、释放三维填充面 |
| 虚拟钻孔 | 同上 | `virtualBoreholeStore.enable()`，按当前剖面线中点取样 | 中止请求、清空结果、退出点选 |
| 实时三轴剖切 | 同上 | `activateTool('clip')`，建立剖切平面与封口面 | 关闭平面、释放封口面 |
| 测距 | 同上 | `activateTool('measure')`，进入两点拾取 | 退出拾取并取消未完成第一点；**记录保留到切项目/版本** |
| 沉陷对比 | 左列开关或沉陷面板「启用沉陷对比」 | 读取 manifest/data 并绑定 GPU 位移场 | `settlementStore.disable()`：释放纹理、解除绑定、清空曲线 |

- 打开工作台、进入「分析」模块均**不自动开启**任何工具；右列显示开启闸门，底栏显示“尚未开启分析工具”。
- 点击任务行视为显式开启（沉陷除外：只打开面板，必须再用开关启用 GPU 场，避免“点一下任务就把模拟场贴上模型”）。
- 勘探线剖面与三轴剖切仍互斥：开启任一者会关闭另一者的裁切/填充资源。

### 1.2 三模块职责分离

- **模型**：左侧资源树，右侧属性检查器，底部只显示对象信息 / 相机位姿 / 坐标读数 / 场景状态（`SCENE INFO`）。没有分析页签，也没有剖面图、沉陷曲线。
- **分析**：左侧工具列表；底栏页签固定，但只有当前工具开启时才渲染对应结果；未开启时显示占位。
- **统计**：只显示 P6 未接通能力状态，不造假数据。
- 切模块时调用 `analysisTools.resetSession()`，模型/统计模块不携带任何分析底栏；重新进入分析仍需重新开工具。

### 1.3 勘探线剖面 V2 主题

`SectionProfileChart.vue` 与 `SectionBookmarkPanel.vue` 改为工作台深色变量：
`#0d1726` 面板、`#0a111d` 资源列表、`#1e3149` 边框、`#57def4` 高亮；ECharts 轴/网格/高亮同步到 V2 配色。功能与 P1 数字未变（见 §4）。

### 1.4 统一设置模态框

- 顶栏齿轮打开，布局参考 Orca：左侧分组、右侧表单。
- 第一版分组：**显示与标签**（Z 轴缩放、悬停标签开关与内容：仅名称 / 名称+类型 / 名称+类型+高程）、**背景与网格**（背景开关与颜色、地面网格开关）。
- 为 P5-2 预留分组：**表示方式 / 标量着色 / 透明度映射 / 特征角**；数据结构随同一份个人配置保存，P5-2 只需补控件与渲染。
- 修改即时预览；「保存」按用户+版本写入 Java；「取消」放弃未保存预览；刷新/切版本按用户+版本恢复。

## 2. Java 个人视觉参数接口

新增 Flyway `V6__visual_preferences.sql`：

```sql
CREATE TABLE visual_preferences (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    project_id BIGINT NOT NULL,
    model_version_id BIGINT NOT NULL,
    user_id BIGINT NOT NULL,
    revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
    preferences_json JSON NOT NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    UNIQUE (model_version_id, user_id),
    ...
);
```

接口（账号取服务端认证主体，前端不传 userId；权限 `PROJECT_READ`，VIEWER 也可读写自己的记录）：

```http
GET /api/v1/projects/{p}/versions/{v}/visual-preferences/me
→ 200 { data: { projectId, versionId, userId, revision, updatedAt, preferences } }
   ETag: "<revision>"
   未保存过时返回默认值，revision=0，不落库

PUT /api/v1/projects/{p}/versions/{v}/visual-preferences/me
If-Match: "<revision>"
→ 200 新 revision 与新 ETag
→ 409 REVISION_CONFLICT（过期 revision，前端提示重新加载）
→ 400 字段级校验（displayZScale 1..200、hoverLabel.content 枚举、
        background.color #rrggbb、预留分组必须是 JSON 对象）
→ 404 版本不属于 URL 项目
```

请求/响应 `preferences` 结构：

```json
{
  "displayZScale": 20,
  "hoverLabel": { "enabled": true, "content": "name" },
  "background": { "enabled": true, "color": "#101512" },
  "grid": { "enabled": true },
  "representation": {},
  "scalarColoring": {},
  "opacityMapping": {},
  "featureAngle": {}
}
```

原子更新：`UPDATE ... SET revision = revision + 1 ... WHERE id=? AND revision=?`；首次 PUT 必须携带 `If-Match: "0"`，成功后 revision=1。

前端：`api/visualPreferences.ts` + `stores/visualPreferencesStore.ts`，读取/保存均走上述 Java 接口；非 Java 上下文只保留本地草稿，不改写夹具/书签的显示状态。

## 3. 主要代码位置

| 文件 | 说明 |
|---|---|
| `GeoMine3D/src/stores/analysisToolStore.ts` | 五个工具总开关、互斥、会话释放 |
| `GeoMine3D/src/stores/visualPreferencesStore.ts` | 设置草稿、即时预览、保存/冲突/重载 |
| `GeoMine3D/src/api/visualPreferences.ts` | Java 个人配置 API 适配 |
| `GeoMine3D/src/components/workspace/WorkspaceSettingsDialog.vue` | 统一设置模态框 |
| `GeoMine3D/src/components/workspace/WorkbenchResultDock.vue` | 模型/分析/统计底栏分离 |
| `GeoMine3D/src/components/workspace/WorkbenchToolPanel.vue` | 未开启工具的右栏闸门 |
| `GeoMine3D/src/views/GeoWorkspaceView.vue` | 左列开关、模块切换释放、设置入口 |
| `GeoMine3D/src/stores/{scene,section,virtualBorehole,workspace}Store.ts` | 开关状态/资源释放/相机信息 |
| `GeoMine3D/src/three/core/SceneManager.ts` | 网格显隐 |
| `GeoMine3D/src/three/core/remoteControl.ts` | 取证桥：`settings()`、`analysisTools()`、工具开关同步模块、拾取一致性 |
| `backend-java/src/main/java/com/geomine3d/{api/preference,domain/preference,infra/persistence}` | 接口、领域校验、MyBatis 持久化 |
| `backend-java/src/main/resources/db/migration/V6__visual_preferences.sql` | 迁移 |

## 4. 验收结果

### 4.1 本次 P5-1 浏览器验收

脚本：`node tools/verify-v2-p5a.mjs`（前置 Java 18080 + 前端 5185）
结果：**59/59 通过**，证据 `docs/v2-p5a/p5a-evidence.json`、`docs/v2-p5a/run.log`。

覆盖：
- 默认无工具、模型底栏无分析页签/剖面图、首屏零分析请求；
- 进入分析模块不自动开启；
- 五工具逐个开/关：剖面开启发请求并构建 8 对象、关闭释放几何；虚拟孔开启发 POST、关闭清空；剖切平面/封口开与释放；测距拾取开关；沉陷开启才读 manifest/data 并绑定 8 对象、关闭解绑；
- 切模型后分析底栏与工具状态全部释放；
- 设置 Z 30× 即时生效、悬停内容/开关、背景/网格开关；
- 保存后刷新恢复；版本 8 独立配置（Z 12×）与切回版本 7（Z 30×）；
- 外部窗口推进 revision 后界面保存返回冲突并提示重新加载；
- 1920×1080 与 1280×800 无横向溢出。

截图（`docs/v2-p5a/`）：

| 文件 | 内容 |
|---|---|
| `01-model-bottom-default-1920.png` | 模型模块底栏仅可视化信息 |
| `02-analysis-no-tool-1920.png` | 进入分析模块、无工具开启 |
| `03-section-enabled-1920.png` | 剖面开启（V2 主题、8/27、12/268、12800/300） |
| `04-section-enabled-1280.png` | 1280 剖面 |
| `05-section-disabled-1920.png` | 剖面关闭释放 |
| `06-virtual-enabled-1920.png` | 虚拟孔开启 |
| `07-clip-enabled-1920.png` | 三轴剖切开启 |
| `08-measure-enabled-1920.png` | 测距开启 |
| `09-settlement-enabled-1920.png` | 沉陷开启 |
| `10-model-after-analysis-1920.png` | 分析后切模型，底栏无分析结果 |
| `11-settings-display-1920.png` | 设置·显示与标签（含 P5-2 分组） |
| `12-settings-scene-1920.png` | 设置·背景与网格 |
| `13-settings-saved-1920.png` | 保存后 |
| `14-settings-conflict-1920.png` | 并发冲突提示 |
| `15-settings-1280.png` | 1280 设置 |

### 4.2 回归

| 项 | 结果 | 日志 |
|---|---|---|
| P1 勘探线主线 | **81/81** | `docs/v2-p5a/regress-p1.log` |
| P2 工作台 | **35/35** | `docs/v2-p5a/regress-p2-workbench.log` |
| P2 三轴剖切 | **23/23** | `docs/v2-p5a/regress-p2-clip.log` |
| P2 虚拟孔+测距 | **34/34** | `docs/v2-p5a/regress-p2-measure.log` |
| P4 沉陷正式场 | **40/40** | `docs/v2-p5a/regress-p4-settlement.log` |
| W405 Java 剖面 | **38/38** | `docs/v2-p5a/regress-w405.log` |
| F1 剖面填充/二维同源 | 全部通过 | `docs/v2-p5a/regress-f1.log` |
| F3 3D/2D 联动+书签 | 全部通过 | `docs/v2-p5a/regress-f3.log` |
| Java 测试 | **244**（236 基线 + 8 新增），0 失败，3 skipped | `docs/v2-p5a/java-tests.log` |
| 前端构建 | `npm run build` 通过 | — |

F1/F3 需夹具模式开发服务器（5173，`VITE_SECTION_SOURCE=fixture VITE_DEBUG_UI=1`）；其余回归使用交付模式 5185。

## 5. 运行与复现

```bash
# 依赖：MySQL 3306 / Redis 6379 / MinIO 9000 已启动；Java 18080；前端 5185
cd backend-java && mvn spring-boot:run          # 或 java -jar target/...jar（SERVER_PORT=18080）
cd GeoMine3D && npm run dev:java -- --port 5185 --strictPort

# 本次验收
node tools/verify-v2-p5a.mjs
# 回归
node tools/verify-p1-section-entry.mjs
node tools/verify-v2-workbench.mjs
node tools/verify-v2-clip.mjs
node tools/verify-v2-measure-virtual.mjs
node tools/verify-settlement-formal.mjs
W405_BASE=http://localhost:5185 node tools/verify-w405-java-section.mjs
```

## 6. 已知边界

- 设置第一版只开放 Z 缩放、悬停标签、背景、网格；表示方式/标量着色/透明度映射/特征角仅保留分组与 JSON 结构，P5-2 补界面与渲染。
- 个人配置只按“用户 + 版本”保存，不含项目级共享模板（按拆解后置）。
- 切模块会释放分析工具（避免模型模块残留分析结果）；测距记录按业主要求保留到切项目/版本。
