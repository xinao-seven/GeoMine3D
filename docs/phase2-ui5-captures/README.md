# 二期.5 UI 收整：前后对比与数据清理记录

- 日期：2026-12-10
- 分支：`xinao-seven/gemine3d-phase2-delivery`
- 截图环境：Java 后端 `:18080`（project 7）+ Vite `dev:java` `:5185`，Chrome headless 1680×1050
- 截图脚本：`node tools/capture-phase2-ui5.mjs <输出目录> http://localhost:5185`

## 1. 前后对比截图

| 文件 | 页面 | 改动前 | 改动后 |
|---|---|---|---|
| `before/01-project-center.png` / `after/01-project-center.png` | `/projects` | 项目中心：来源筛选、JAVA/PYTHON 徽标、本地演示卡、6 个测试项目、建模任务入口 | 直接进入 `/workspace/7`；无项目中心、无来源徽标、无建模入口 |
| `before/02-overview-active.png` / `after/02-overview-active.png` | `/overview/7` | 含 `PHASE II`、JAVA 徽标、`SOURCE JAVA`、v8 测试动态 | 正式标题与版本卡；动态只保留正式发布记录；白底出图入口 |
| `before/03-workspace-active.png` / `after/03-workspace-active.png` | `/workspace/7` | `JAVA` 徽标、`JAVA ASSET API`、`JAVA W4 分析接口`、v2 活动版本 | 项目/版本条 + 大屏/白底出图；资源与结果来源均为正式表述；v1 为活动版本 |
| `before/04-modeling-direct.png` / `after/04-modeling-direct.png` | `/projects/7/modeling` | 建模任务页可直接访问 | 默认关闭，重定向到 `/workspace/7?unavailable=modeling` |
| `after/05-settlement-tool.png` | `/workspace/7?toolbox=settlement` | — | 沉陷入口保留，面板明确标注“模拟数据” |

> `after/01` 与 `after/03` 都是工作台：项目中心已从可见应用移除，`/projects` 重定向到默认工作台。

## 2. 功能开关（默认值）

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `VITE_MODELING_ENABLED` | `false` | 建模任务入口与 `/projects/:projectId/modeling` 深链；开启后代码完整可用 |
| `VITE_SETTLEMENT_ENABLED` | `true` | 沉陷对比是核心功能，默认保留；显式 `false` 才临时关闭 |
| `VITE_DEBUG_UI` | `false` | `window.__geomine` 调试桥；正常界面不安装（也可用 URL `?remote=1` 临时开启） |
| `VITE_LEGACY_BACKEND_ENABLED` | `false` | 首版 Python/FastAPI 入口（导入交付包、新建项目、本地演示） |

数据源规则：未配置 `VITE_SECTION_SOURCE` 时按 Java 处理；只有显式 `VITE_SECTION_SOURCE=fixture`（或 `/workspace/local`）才进入冻结夹具，且仅用于开发/验收。

## 3. 数据清理结果（admin API + 无 API 字段的 SQL 补齐）

通过 ADMIN 账号调用 Java 管理接口：

- `DELETE /api/v1/projects/{1,2,4,5,6}`（软删除/归档）→ 204；
- `PATCH /api/v1/projects/7` → 名称改为 **锦界煤矿三维地质模型**；
- `POST /api/v1/projects/7/versions/7/publish` → 活动版本设为 **12-04 正式版（version 7）**。

版本/任务标签无 PATCH 接口，按“API 能力清理”原则直接修正数据库标签：

- `model_versions.id=8` 标签：`建模任务` → **模型生成示例**；
- `modeling_tasks.id=1` 标签：`建模任务` → **模型生成示例**；
- 删除 project 7 的两条旧发布流水（v8 测试发布与旧 v7 重复发布），只保留本次正式发布记录。

最终状态：

| 项目 | 名称 | 活动版本 | 状态 |
|---|---|---|---|
| 7 | 锦界煤矿三维地质模型 | version 7（12-04 正式版，v1） | 未归档 |
| 1/2/3/4/5/6 | 测试/验证项目 | — | 已归档 |

## 4. 验证结果

| 检查 | 结果 |
|---|---|
| `npm run build`（`vue-tsc -b && vite build`） | 通过 |
| `verify-u02-context.mjs`（fixture 5176 + Java mock 5178） | 全部通过 |
| `verify-u03-overview-thesis.mjs`（mock Java 18082 + 5184） | 28/28 PASS |
| `verify-u04-modeling.mjs`（mock 5179，`VITE_MODELING_ENABLED=1`） | 全部通过 |
| 测试痕迹文本审计（JAVA/PYTHON/FIXTURE/调试/本地演示） | 5 个页面均无命中 |
| `window.__geomine`（默认 5185） | `undefined` |

## 5. 遗留

- 建模任务、首版入口与调试桥代码均保留，仅由开关控制；需要验收时显式开启。
- 版本 8（模型生成示例）作为历史 READY 版本保留，标签已正式化；大屏“2 个 READY 版本”包含该历史版本。
- 沉陷位移场仍为旧 14 层基线包模拟数据；正式 8 对象模拟位移场由另一工作线接入后替换。
