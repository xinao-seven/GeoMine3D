# GeoMine3D 二期总集成交付说明（PHASE 2 DELIVERY · 最终版）

> 本文记录二期 8 条分支 + V02 修复线并入 `xinao-seven/gemine3d-phase2-delivery` 的
> 合并提交、冲突与解法、最终全量验证、启动方式、**用户验收指引**与已知限制。
> 验证日期：2026-12-10（本机时区 UTC+8）。
> **最终 HEAD 以 `git log -1` 为准**；本文写作时的代码状态为 `be9062b`
> （8 条分支合并完成点 `6755b71`，V02 修复线快进至 `be9062b`），其后只有本文档提交。

---

## 1. 分支与合并提交

| 项目 | 值 |
|---|---|
| 交付分支 | `xinao-seven/gemine3d-phase2-delivery`（本地分支，未 push） |
| 起点（首版交付线 HEAD） | `78143ae` docs(delivery): 并入 F5 GPU 沉陷后的交付线状态与最终验证表 |
| 8 条分支合并完成点 | `6755b71` merge: 并入 gemine3d-chapter3-assessment（第三章评估与文档审计） |
| 集成修复 / W6 适配 | `4f94331`（javaClient 重复导出 + 建模执行器启动）、`5092f9b`（W6 书签键作用域） |
| V02 修复线 | `xinao-seven/gemine3d-v02-fixes` @ `be9062b`，**快进合并**（无合并提交） |
| 代码状态 | `be9062b`（V02 修复完成） |
| 最终 HEAD | 代码状态 + 本文档提交；以 `git log -1` 为准 |

被并入分支（按合并顺序）：

| # | 分支 | 分支 HEAD | 合并提交 | 内容 |
|---:|---|---|---|---|
| 1 | `xinao-seven/gemine3d-m01-contract` | `f67f9d5` | `fa63f34` | M01 双表契约、CSV/xlsx 解析、中文表头/深度方言、校验与诊断 |
| 2 | `xinao-seven/gemine3d-m02-engine` | `a024b17` | `07fc6c4` | `modeling-engine/` 容器化引擎封装、环境锁、等价口径与镜像说明 |
| 3 | `xinao-seven/gemine3d-m05-recovery` | `453758f` | `f9e6ca2` | M03 任务 API/SSE/执行器 + M05 结果回收、内容寻址复用、审计链 |
| 4 | `xinao-seven/gemine3d-u02-context` | `38787bc` | `de5f29c` | 二期路由骨架、工作上下文、版本切换与在途请求取消 |
| 5 | `xinao-seven/gemine3d-u04-modeling-ui` | `a010553` | `ff161e0` | 建模任务页、项目中心 Java/Python 来源与建模入口、mock 适配器 |
| 6 | `xinao-seven/gemine3d-u03-overview` | `7441a92` | `d3239a6` | 总览大屏、分析工作台模式段、论文截图与 2× 导出/provenance |
| 7 | `xinao-seven/gemine3d-w6-e2e` | `4012414` | `0c42513` | W6 真实联调 E2E 证据（书签保存/恢复、权限取证、captures） |
| 8 | `xinao-seven/gemine3d-chapter3-assessment` | `29dde8b` | `6755b71` | 第三章评估文档、文档审计 `DOCS_AUDIT.md` |

### 1.1 V02 修复线（快进合并）

`xinao-seven/gemine3d-v02-fixes` 基于 `42cc6ae` 切出，内部包含：

| 提交 | 内容 |
|---|---|
| `d93e56f` | U04 建模上传支持 `.xlsx`，提供 CSV/XLSX 双格式模板 |
| `abee63c` | W4-04 分析缓存指纹加入“实现版本”维度，避免跨代码版本复用旧结果 |
| `2245620` | V02 真机端到端验收证据（`docs/v02-captures/`、`V02_E2E_EVIDENCE.md`） |
| `8041611` | 合并 `gemine3d-v02-e2e` 证据线 |
| `be9062b` | 默认 `margin=0` 统一论文口径；xlsx 浮点负顶深钳制；`externalCorrections=off` 标注；SSE `message` 实时更新；导入失败归因保留阶段 |

该分支是 `42cc6ae` 的后代，**`git merge --ff-only` 快进**，没有产生合并提交；
合并后交付线 HEAD 即 `be9062b`。另补入首版证据
`docs/java-backend/W1-ACCEPTANCE.md`（261 行，首版 W1 验收此前漏入库）。

---

## 2. 冲突清单与解法

### 2.1 Git 文本冲突：0 个

8 次 `--no-ff` merge 与 V02 修复线快进全部由 Git 自动完成，没有 `UU/AA` 冲突。原因：

- M05 分支历史已并入 M01、M02（`b6b85e3`、`d7cd85e`），M03/M05 的
  `ModelingTaskInputService` 直接委托 M01 的 `ModelingInputService` 做校验；
  M03 没有第二套 CSV/xlsx 校验实现，不存在“两套校验取哪套”的冲突。
  调用关系复核为：
  `ModelingTaskInputService.validate() → ModelingInputService.validate() → ModelingInputValidator`。
- U04/U03 均以 U02 为祖先，前端路由/上下文只增量修改；
- W6 E2E、chapter3 文档线与代码文件基本不相交；
- V02 修复线是交付线后代，快进不产生冲突。

### 2.2 合并后由构建/运行暴露的集成冲突（4 项，均已解决）

| # | 文件/现象 | 问题 | 解法 |
|---:|---|---|---|
| 1 | `GeoMine3D/src/api/javaClient.ts` | U04 新增 `listJavaProjects(signal)`，U03 新增 `listJavaProjects(page, pageSize, signal)`；文本自动合并后重复导出，`vue-tsc` 报 TS2323/TS2393 | **取并集能力**：保留分页签名 `(page=1, pageSize=50, signal?)`，内部改用 `javaRequestPage` 读取 `{data, meta}`；U03 总览与 U04 项目中心的无参调用均兼容 |
| 2 | `backend-java/.../infra/modeling/DockerModelingEngineRunner.java` | 类上 `@Component` 但有 3 个构造器，Spring 无法选择，应用启动报 `No default constructor found`（单元测试因 `application-test.yml` 关闭引擎而没暴露） | 在 `public DockerModelingEngineRunner(AppProperties, ObjectMapper)` 上加 `@Autowired`；测试用包级构造器保持不变 |
| 3 | `tools/verify-w6-e2e.mjs` | W6 脚本按首版键名读取 `geomine.section-bookmark-view.v1.7` 与 `geomine.last-section-bookmark.v1.7`；U02 已把书签旁路按“项目@版本”隔离为 `7@7`，脚本读到 `null` | 脚本先读 `7@7`、再回退首版 `7` 键；功能本身未丢，版本作用域是 U02 的预期行为 |
| 4 | W4-05 精度断言（环境问题） | 首跑 37/38：`vertices` 与 Golden 差 1 ULP（1.82e-12），定位为 MySQL `section_results` 中旧代码写入的持久化缓存 | 清空 Redis `geomine3d:analysis:*` 与 `section_results` 后重算，`maxDiff=0`（10,948/10,948 坐标逐位一致），复跑 38/38。V02 修复线进一步把“实现版本”纳入缓存指纹（§7.4-19） |

> M01 与 M03/M05 的校验实现：**以 M01 为唯一规范实现**，M03/M05 只做调用与引擎输入转换。

---

## 3. 最终全量验证结果（全部实跑，代码状态 `be9062b`）

### 3.1 后端

```bash
cd backend-java
mvn -B clean test
```

| 检查 | 结果 |
|---|---|
| `mvn test`（clean，含 `*IT`） | **220 tests / 0 failures / 0 errors / 3 skipped**，BUILD SUCCESS（01:06 min） |
| 跳过项 | 3 个依赖外部冻结输入的 Golden/实机用例，按 `Assumptions` 条件跳过，非失败 |
| 编译 | `clean test` 同时完成 main/test 编译且通过 |
| 应用启动 | `SERVER_PORT=18080 mvn spring-boot:run` 成功；`/actuator/health/readiness` **200**，schema v3 |
| 建模引擎 | 真机使用 `geomine3d/modeling-engine:0.1.1-v02fix`（`sha256:92b10e5a…`） |

> 说明：V02 修复线新增 10 个用例（210→220）；`mvn test` 的 Testcontainers 用例需要 Docker。

### 3.2 前端

```bash
cd GeoMine3D
npm ci
npm run build
```

| 检查 | 结果 |
|---|---|
| `npm ci` | 成功（122 packages） |
| `vue-tsc -b` | 通过 |
| `vite build` | 成功，仅保留既有 chunk > 500 kB 提示 |

### 3.3 本轮抽跑的关键浏览器脚本（最终 HEAD 实跑）

| 脚本 | 环境 | 结果 |
|---|---|---|
| `tools/v02/e2e.mjs main` | Java `:18080` + java 模式 `:5185` + 真实引擎 `0.1.1-v02fix` | **20/20 PASS** |
| `tools/verify-u04-modeling.mjs` | U04 mock 模式 dev `:5183` | **46/46 全部通过** |
| `tools/verify-w405-java-section.mjs` | Java `:18080`（project 7 / version 7）+ `:5185` | **38/38** |
| `tools/verify-u03-overview-thesis.mjs` | U03 mock Java `:18082` + java 模式 `:5184` | **28/28** |
| `tools/verify-section-fill.mjs` | fixture dev `:5176` | **33/33** |

> 上一轮（`42cc6ae`）10 套脚本合计 419/419 全绿；V02 修复只触及建模上传/参数/缓存/
> 失败归因及其文档，本轮按任务要求抽跑上述 5 套并全部通过。其余未抽跑脚本
> （F3、U02、资产、图 5-5/5-7、图 5-8、W6 E2E）的代码路径未被 V02 修复改动。

### 3.4 V02 主链真机数字（本轮实跑）

| 指标 | 值 |
|---|---|
| 项目 / 新版本 | project 7 / **version 8（v2）**，READY 并发布为活动版本 |
| 输入 | `location.csv` 182 孔、`strata.csv` 765 段（12-04 冻结双表，煤2-2 拆顶/底） |
| 默认参数 | `gridSpacing=200 / margin=0 / pinchThreshold=0.15 / displayScale=20 / externalCorrections=on` |
| 论文口径 | `thesisProfile=true`，`deviations=[]`，UI 徽标与产物一致 |
| 引擎耗时 | **59.45 s**；27 个产物文件 |
| 网格 | **4225 节点 / 8192 三角形**，`source=assets/mesh_support.npz`，`caliber=delivery-12-04` |
| 诊断 | **954 WARNING / 0 ERROR**（零厚标记层、孔深推导、无层段孔） |
| 总览 KPI | 地质对象 **8**、地层单元 **8**、实测钻孔 **182**、钻孔层段 **765** |
| 资产 | 8/8 render GLB 已渲染；两张 ECharts 均出图 |
| 版本复用 | `reused=false`（首次生成该输入版本） |

证据：`docs/v02-captures/report-main.json`、`main-task-detail.json`、`main-stages.json`、
`main-engine-manifest.json`、`main-*.png`、`overview-evidence.json`。

### 3.5 Docker Compose 全栈干净起（独立项目与端口）

```bash
cd backend-java
GEOMINE_PREFIX=geomine3d-phase2final MYSQL_PORT=13317 REDIS_PORT=16390 \
MINIO_PORT=19020 MINIO_CONSOLE_PORT=19021 APP_PORT=18091 \
docker compose -p phase2-final --profile app up -d --build --wait
```

| 检查 | 结果 |
|---|---|
| 容器 | `geomine3d-phase2final-{mysql,redis,minio,app}` 全部 healthy |
| 数据卷 | 独立项目卷，空库启动；Flyway V1→V2→V3（schema `version=3`，modeling tasks） |
| `GET /actuator/health/readiness` | **200**，db/redis/objectStore/schema 均 UP |
| `GET /actuator/health/liveness` | **200** |
| `GET /v3/api-docs` | **200** |
| 清理 | `docker compose -p phase2-final --profile app down -v`，容器/网络/卷全部移除 |

> 建模引擎镜像不在后端 compose 内，需单独构建/加载（§4.2）。

### 3.6 最终汇总

| 检查 | 结果 |
|---|---|
| 后端 `mvn clean test` | **220 / 0 / 0 / 3**（BUILD SUCCESS） |
| 前端 `npm ci && npm run build` | 通过 |
| V02 主链 | 20/20 |
| U04 冒烟 | 46/46 |
| W405 | 38/38 |
| U03 | 28/28 |
| F1 剖面填充 | 33/33 |
| Compose 全栈 | readiness/OpenAPI/liveness 均 200，schema v3，已清理 |

---

## 4. 启动方式

### 4.1 后端（Java）

```bash
cd backend-java

# 依赖容器：MySQL 3306 / Redis 6379 / MinIO 9000-9001
docker compose up -d

# 本地进程（推荐验收；建模需要 docker CLI）
SERVER_PORT=18080 \
MODELING_IMAGE=geomine3d/modeling-engine:0.1.1-v02fix \
MODELING_KEEP_WORK=true \
MODELING_WORK_ROOT='C:/Users/xinao/AppData/Local/Temp/v02final-modeling-work' \
mvn -B spring-boot:run

# 或全栈容器（推荐交付演示；建模任务需 DooD，见 §7.1-5）
docker compose --profile app up -d --build --wait
curl -fsS http://localhost:8080/actuator/health/readiness   # 200
```

首次启动自动完成 Flyway V1/V2/V3、MinIO 桶创建和 ADMIN 初始化
（`admin` / `Admin@12345`，可用 `ADMIN_PASSWORD` 覆盖）。
本机联调账号：`editor-e2e` / `Editor@12345`、`viewer-e2e` / `Viewer@12345`
（仅本地测试库，不是生产凭据）。

`MODELING_KEEP_WORK=true` 会保留每个任务的 `task/`、`out/engine/manifest.json`
与产物 catalog，便于验收核对；生产可关闭。

### 4.2 建模引擎镜像（M02/M03）

```bash
cd modeling-engine
docker build -t geomine3d/modeling-engine:0.1.1-v02fix .
# 该镜像包含 P2-4（externalCorrections=off 标注）修复；
# 若用旧 0.1.1/0.1.0，note 仍会误写“外部修正已启用”。
```

Java 默认 `app.modeling.engine.image=geomine3d/modeling-engine:0.1.0`，验收时请用
`MODELING_IMAGE` 指到 `0.1.1-v02fix`。引擎在容器内以 `--network none` 运行，
任务目录只读挂载；应用与 Docker 同机时直接调用宿主 docker CLI。

### 4.3 前端（Vue3 + Vite）

```bash
cd GeoMine3D
npm ci
npm run build        # 交付构建
npm run dev          # fixture 模式，http://localhost:5173

# Java 数据源模式（建模、总览、工作台、论文截图）
# .env.java.local（*.local 不入库）：
#   VITE_JAVA_PROJECT_ID=7
#   VITE_JAVA_VERSION_ID=7
#   VITE_JAVA_USERNAME=admin
#   VITE_JAVA_PASSWORD=Admin@12345   # 或 VITE_JAVA_TOKEN
npm run dev:java -- --port 5185 --strictPort
```

`vite.config.ts` 把 `/java-api` 代理到 `VITE_JAVA_BACKEND_URL`（默认
`http://127.0.0.1:18080`）；Python 业务接口走 `/api` → `127.0.0.1:8000`。
建模页 mock 模式：`VITE_MODELING_MOCK=1 ... npm run dev -- --port 5179`。

### 4.4 Python 后端（仅图 5-8 旧 14 层包沉陷演示）

```bash
cd backend
DATABASE_URL='mysql+asyncmy://geomine:geomine@127.0.0.1:3306/geomine3d_py?charset=utf8mb4' \
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
# 首次/换库：python scripts/import_server_data.py
```

### 4.5 验收脚本复跑

```bash
# V02 主链（真实引擎；需 Java 18080 + 前端 5185 + 双表输入）
python -I tools/v02/prepare-canonical.py
V02_PROJECT_ID=7 V02_BASE=http://localhost:5185 \
V02_WORK_ROOT='C:/Users/xinao/AppData/Local/Temp/v02final-modeling-work' \
node tools/v02/e2e.mjs main

# 关键前端脚本
F1_BASE=http://localhost:5176 node tools/verify-section-fill.mjs
U04_BASE=http://localhost:5183 node tools/verify-u04-modeling.mjs
W405_BASE=http://localhost:5185 node tools/verify-w405-java-section.mjs
U03_BASE=http://localhost:5184 node tools/verify-u03-overview-thesis.mjs
```

脚本依赖本机 Chrome（`C:/Program Files/Google/Chrome/Application/chrome.exe`）与固定
CDP 端口；同一时间只跑一个脚本。

---

## 5. 用户验收指引（一步步）

### 5.1 起服务（约 3 分钟）

1. **依赖容器**：`cd backend-java && docker compose up -d`，确认 MySQL/Redis/MinIO 三个
   容器 healthy。
2. **建模镜像**：`cd modeling-engine && docker build -t geomine3d/modeling-engine:0.1.1-v02fix .`
   （已有该镜像可跳过）。
3. **后端**：`cd backend-java`，按 §4.1 的命令启动 18080，等待
   `curl http://127.0.0.1:18080/actuator/health/readiness` 返回 200。
4. **前端**：`cd GeoMine3D`，配置 `.env.java.local`（项目 7 / 版本 7 / admin 密码），
   `npm run dev:java -- --port 5185 --strictPort`，打开 `http://localhost:5185`。
5. **登录**：本机 ADMIN 账号 `admin` / `Admin@12345`（首次启动自动创建；本地测试凭据）。

### 5.2 准备两份样例文件

在仓库根目录执行：

```bash
python -I tools/v02/prepare-canonical.py
```

输出到 `%TEMP%/v02-e2e-inputs/valid/`：

| 文件 | 内容 | 用途 |
|---|---|---|
| `location.csv` | **182 孔**，表头 `borehole_id,x,y,z` | 主链 CSV 位置表 |
| `strata.csv` | **765 段**，煤2-2 拆成顶/底界面 | 主链 CSV 层段表 |
| `location.xlsx` | 中文表头 `钻孔名称,y,x,z`（含标题行偏移） | xlsx 位置表演练 |
| `strata.xlsx` | 中文表头 `钻孔名称,地层名称,深度,厚度` | xlsx 层段表演练 |
| `strata-rounded.xlsx` | 厚度十进制舍入的样例 | 失败/钳制演练 |

源数据为仓库内 `modeling-engine/examples/input` 的 12-04 冻结双表（真实锦界数据）。
**不要**直接使用 E: 盘 784 行“标准建模表”做主链：它缺 `煤2-2` 顶/底与 `煤3-1底`，
引擎会以 `CONTROLS_OBSERVED` 拒绝（剩余 P1-2，见 §7.5）。

### 5.3 主链：上传 → 建模 → READY → 发布

1. 项目中心 `/projects`：左侧来源选 **JAVA**，点击 project 7 的“建模任务”入口。
2. 建模页 `/projects/7/modeling`：
   - 位置表拖入 `location.csv`（182 孔），层段表拖入 `strata.csv`（765 段）；
   - 表头预校验通过后，参数保持默认：`gridSpacing=200 / margin=0 /
     pinchThreshold=0.15 / displayScale=20 / externalCorrections=on`；
   - 参数面板应显示 **“论文口径”**。
3. 点击提交，观察 SSE 六阶段：
   `排队 → 校验输入 → 引擎建模 → 准备打包 → 导入版本 → 完成`。
   主链约 **60 秒**；运行中任务卡文字会随阶段更新。
4. **预期结果**：
   - 任务 `SUCCEEDED`，生成 READY 版本（本项目为 v2 / version 8）；
   - 产物：**4225 节点 / 8192 三角形**，27 个引擎文件，`thesisProfile=true`、
     `deviations=[]`、`margin=0`；
   - 诊断：**954 WARNING / 0 ERROR**（WARNING 为数据语义提示，不是失败）；
   - 点击“打开版本”进入工作台，或在项目中心发布该版本。
5. 发布：总览/工作台顶栏版本条显示 **READY · 活动**；发布后项目活动版本指向新版本。

### 5.4 总览大屏与工作台

- **总览大屏**：`/overview/7?version=8`（或项目中心“总览”入口）。预期 KPI：
  **地质对象 8、地层单元 8、实测钻孔 182、钻孔层段 765**；三维模型舞台 8 个对象，
  两张 ECharts（厚度/标高）出图；右上“进入分析工作台”可进入工作台。
- **工作台**：`/workspace/7?version=8`。资源面板 8 个分层逐个“加载”后，场景对象 8；
  底部分析面板可切换“剖面填充 / 虚拟钻孔 / 测量与标注”等页签。
  - 剖面 B—B′：默认端点 A(37421672.485, 4300144.085)、B(37434472.485, 4300144.085)，
    走廊半宽 ±300 m；填充面 8 对象（环数随版本，V02 真机为 31 环）。
  - 虚拟钻孔：取样点为剖面中点，最近 8 邻孔；V02 真机参考值
    `煤3-1顶 104.83 m`、最近邻 `J707 186.95 m`。
- **论文截图模式**：
  - 路由：`/thesis/7/fig5-4`、`fig5-5`、`fig5-6`、`fig5-7`（不带图号时 `/thesis/7?fig=fig5-6`；
    图 5-3 已确认不提供）。
  - 干净模式：追加 `?clean=1`，隐藏控制条与图注、画布纯白，适合直接截图。
  - 导出：控制条“导出 PNG”生成 **1920×1080** 图及同名 `.provenance.json`
    （记录版本、端点、参数、数据口径）；浏览器下载目录可见。
  - 图 5-8（GPU 沉陷）只用于旧 14 层包演示，需 Python 8000 + fixture 前端，
    不能当正式包成果（§7.3）。

### 5.5 失败演练（建议按顺序各做一次）

| # | 操作 | 预期 |
|---:|---|---|
| 1 | 位置表用错列名（如 `wrong_name,x,y,z`）的 xlsx | 前端表头预校验即时拦截并禁用提交；若绕过前端直调 API，返回 **422 `MODELING_INPUT_INVALID`**，明细 `field=borehole_id, path=locationFile#L1, reason=COLUMN_MISSING` |
| 2 | 层段表引用不存在的孔（如 `NO_SUCH_HOLE`） | 提交后 **422**，右侧诊断表 1 行；点击诊断行出现“诊断定位：strataFile · 第 3 行” |
| 3 | `gridSpacing` 改为 **400**，其余默认 | 参数面板立即显示 **“非论文口径”**；产物 `thesisProfile=false`，偏离项 `gridSpacing=400（论文 200）` |
| 4 | `externalCorrections` 改为 **off** | 产物 `thesisProfile=false`，偏离项 `externalCorrections=off（论文 on）`；结构化 `note=未启用外部修正`、`checked=false`（需 `0.1.1-v02fix` 镜像） |
| 5 | 用 `strata-rounded.xlsx`（厚度舍入）走 xlsx 双表 | M01 把近零顶深钳制为 0 并告警：**67 条 `DEPTH_ROUNDING_CLAMPED`、0 ERROR**，任务成功导入 READY（修复前会在 91% 导入失败） |
| 6 | 同一双表与参数再次提交 | 引擎仍真实重跑，产物哈希一致时 `versionReused=true`，复用已有 READY 版本 |

失败归因已修复：导入阶段失败显示 `IMPORTING_FAILED`（时间线停在“导入版本”），
引擎失败显示 `MODELING_FAILED`（停在“引擎建模”）。引擎 `SUCCESS` 在 89% 的瞬时
“先完成再回退”仍存在（P2-6，§7.5），最终时间线正确。

---

## 6. 交付物清单

| 类别 | 文件 |
|---|---|
| 合并历史 | 8 个 `--no-ff` 合并提交 + V02 修复线快进（§1） |
| 集成修复 | `GeoMine3D/src/api/javaClient.ts`、`DockerModelingEngineRunner.java`、`tools/verify-w6-e2e.mjs` |
| V02 修复 | U04 xlsx 上传与模板、`ModelingParameters` 默认 margin=0、M01 近零顶深钳制、W2 快照容差、SSE message、失败归因、缓存 revision |
| 文档 | 本文、`W1-ACCEPTANCE.md`、`DOCS_AUDIT.md`、`V02_E2E_EVIDENCE.md`、`V02_FIXES.md`、`U04_MODELING_UI.md`、测试口径 191→220 |
| 验收证据 | `docs/v02-captures/`（主链/失败矩阵/xlsx/总览/工作台）、`docs/java-backend/captures/*`、`docs/section-fill-captures/`、`docs/u03-captures/`、`docs/u04-captures/` |

---

## 7. 已知限制汇总

### 7.1 建模任务（M03/M05）

1. **不支持取消任务**：无 `POST /modeling-tasks/{id}/cancel`；只有启动补偿把超时任务
   标记 `MODELING_TASK_INTERRUPTED`，可人工重试。
2. **重试是整任务重跑**：不支持“仅重试导入阶段”；引擎产物目录任务结束后清理，
   导入失败只能重新执行引擎。
3. **同输入成功任务只做内容寻址复用，不直接复用任务**：再次提交仍真实重跑引擎，
   产物字节一致时才由 W2 复用 READY 版本。
4. **发布仍为显式动作**：建模成功只登记 READY 版本，不自动移动项目活动版本。
5. **DooD 部署语义**：应用容器内调 docker 需挂载 socket 与同路径工作卷；默认
   `network=none`，引擎不能访问外网。
6. **审计链以 traceId 关联**：`taskId` 不写入导入/发布事件；外部伪造相同 traceId
   理论上会混入同项目事件，正常调用路径不会发生。

### 7.2 前端与上下文（U02/U03/U04）

7. **Java 登录仍靠环境变量/静态令牌，没有登录页**：401 显示“登录已失效”；
   正式身份系统接入后再替换。
8. **SSE 用 `fetch` + `ReadableStream` 携带 Bearer**（`EventSource` 不能设置
   Authorization）；依赖支持流式读取的现代浏览器，断线 3 次后降级 3 秒轮询。
9. **建模上传支持 `.csv` 与 `.xlsx`**：前端只做扩展名/64 MB 大小校验，表头、中文别名
   与逐行诊断由 M01 `XlsxReader` 在服务端返回；`.xls` / `.xlsm` 仍直接提示格式不支持。
   模板同时提供 CSV/XLSX。mock 适配器不解析 ZIP/OOXML，xlsx 诊断需真实 Java 后端。
10. **上传 token 过期不自动重登**：XHR 401 仅提示，长会话需刷新后重传。
11. **项目中心 Java 列表上限 50 条**：无服务端分页/搜索 UI。
12. **VIEWER 诊断可见性未裁决**：当前依赖后端 403。
13. **无前端 lint/单测工具链**：验收依赖 Chrome CDP 脚本与人工截图；脚本硬编码
    Chrome 路径与 CDP 端口。
14. **Python UUID 项目与 Java 数值 ID 无自动映射**：前端需显式配置
    `VITE_JAVA_PROJECT_ID` / `VITE_JAVA_VERSION_ID`。
15. **书签本地旁路存浏览器 localStorage**：U02 起按“项目@版本”隔离，换机器/清缓存
    后场景图层开关需重新保存（服务端书签本体不受影响）。

### 7.3 图 5 与沉陷（F5）

16. **图 5-8 只对应旧 14 层基线包**：12-04 正式融合包没有配套沉陷位移数组；图注必须
    标注“旧 14 层基线包历史演示（GPU 着色）”。
17. **F5 GPU 路径不回写几何**：位移只在顶点着色器施加，`geometry.position` 保持基线；
    拾取、剖切、BVH、包围盒仍按基线计算，GPU 模式下点击位置与视觉变形最多差一个位移量。
18. **GPU 位移纹理容量**：RGBA32F、2048 列折行，受最大纹理边长约束；当前 14 层包
    （369,775 顶点）远低于上限，超大模型需分块或退 CPU。

### 7.4 缓存与运维

19. **分析缓存已加入“实现版本”维度**：`section_results` / Redis 指纹包含
    `algorithm`（语义名）与 `revision`（实现版本，默认应用版本号，
    `ANALYSIS_CACHE_ALGORITHM_REVISION` 可覆盖）。代码/常量变化后改 revision 即整体换键；
    若同一 revision 下改实现却忘记改配置，仍可能读到旧结果，**升级/换包后建议清空
    `section_results` 与 `geomine3d:analysis:*` 再验收**。
20. **MinIO 先写对象后写 DB**：事务回滚可能留下孤儿对象；在途上传保护/对象回收未做。
21. **Compose 使用 `elestio/minio` 社区镜像**：Docker Hub 官方 `minio/minio` 在本环境
    不可拉取；应用使用标准 MinIO SDK，不影响代码。
22. **`mvn test` 的 Testcontainers 用例需要 Docker**；Windows + Docker Desktop 找不到
    Docker 时需设置 `DOCKER_HOST='npipe:////./pipe/dockerDesktopLinuxEngine'`。
23. **`.env.java.local` 不入库**：本地需自行填写项目/版本与凭据，否则 java 模式登录或
    project 选择失败（脚本默认 project 7 / version 7）。

### 7.5 V02 剩余问题（本轮未修复/仅部分修复）

24. **P1-2 标准建模表缺 `layer_mapping.json` 通道（未修复）**：E: 盘 784 行标准表只有
    `煤3-1`，缺 `煤2-2` 顶/底与 `煤3-1底`，引擎以 `CONTROLS_OBSERVED` 拒绝；M03 目前
    没有 `layer_mapping.json` 上传或项目级映射配置。换表/换矿需先补映射能力或补齐
    7 个界面（属三期能力）。该表另有 3 个孤儿孔（J410/J706-1/J706-2），M01 会以 422 拦截。
25. **P2-6 引擎 `SUCCESS` 瞬时顺序（未修复）**：引擎在 89% 发 `SUCCESS`，UI 先显示
    “完成”，随后才准备打包/导入；最终时间线正确，仅实时 chip 有短暂回退。
    （失败归因 P2-7 已修复。）
26. **P3-8 镜像标签与 `engineVersion` 不一致（未修复）**：`0.1.1-v02fix` 镜像内
    `engineVersion=0.1.0`；`engineProfile.image` 记录 `:0.1.1-v02fix`。provenance 追溯时
    以 `image` + `imageId` 为准。
27. **P3-9 无 Java 项目创建 UI / CRS 取值刚性（未修复）**：项目只能走 API 创建；
    `crsKey` 必须是 `CGCS2000_GK_37 / CGCS2000 / Gauss-Kruger / GK37` 等别名，
    `EPSG:4544` 会在提交建模时被 `CRS_UNSUPPORTED` 拒绝。
28. **P3-10 前端 xlsx 上传（已修复并复验）**：U04 已支持 `.csv` + `.xlsx` 双格式，
    V02 修复线 xlsx 场景 18/18；本轮主链抽跑未重复 xlsx 场景。
29. **P1-1 / P1-3 / P2-4 / P2-5 / P2-7（已修复并复验）**：默认 margin=0 与论文徽标一致；
    近零顶深钳制；`externalCorrections=off` 标注正确；SSE message 实时更新；
    导入失败保留 `IMPORTING_FAILED`。P2-4 依赖 `0.1.1-v02fix` 镜像。
30. **旧镜像风险**：继续使用 `0.1.1`/`0.1.0` 镜像时，P2-4 的 note 修复不会生效
    （代码在镜像内）；验收请显式 `MODELING_IMAGE=geomine3d/modeling-engine:0.1.1-v02fix`。

---

## 8. 验证环境与残留进程

| 项 | 值 |
|---|---|
| OS | Windows 10 Pro 10.0.19045 |
| Node / npm | 24.18.0 / 12.0.2 |
| Java / Maven | Temurin 21.0.12.1 / 3.9.9 |
| Docker | 29.9.2（desktop-linux） |
| Chrome | `C:/Program Files/Google/Chrome/Application/chrome.exe`（headless=new） |
| 仓库 | `C:\Users\xinao\orca\workspaces\GeoMine3D\gemine3d-phase2-delivery`（git worktree） |
| 数据 | Java project 7（12-04 包；V02 主链生成并发布 version 8）；Python `geomine3d_py` 旧 14 层包 |
| 本轮使用的端口 | 5185（java 前端）、5176（fixture）、5183（U04 mock）、5184（U03 mock）、18080（Java）、18082（U03 mock Java）、18091/13317/16390/19020/19021（Compose，已 down -v） |

**清理结果**：本轮启动的 Java 18080、dev server 5176/5183/5184/5185、mock 18082 与
Compose 项目 `phase2-final` 均已停止/删除；上述端口全部释放。

**本机残留（非本任务启动，未杀）**：

| 端口 | PID | 进程 | 说明 |
|---:|---:|---|---|
| 5173 | 25952 | node | 其它工作区的 Vite dev server（此前已存在） |
| 5178 | 21984 | node | 其它工作区的 java 模式 dev server（此前已存在） |

其余 8000/18080/18081/18082/18091/13317/16390/19020/19021 均无监听。
