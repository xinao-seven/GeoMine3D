# GeoMine3D 二期总集成交付说明（PHASE 2 DELIVERY）

> 本文记录二期 8 条分支并入 `xinao-seven/gemine3d-phase2-delivery` 的合并提交、
> 冲突与解法、全量实跑验证、启动方式和已知限制。
> 验证日期：2026-12-10（本机时区 UTC+8）。
> **最终 HEAD 以 `git log -1` 为准**；本文写作时的 8 条分支合并完成点为 `6755b71`，
> 其后依次是集成修复、W6 脚本适配与本文档提交。

---

## 1. 分支与合并提交

| 项目 | 值 |
|---|---|
| 交付分支 | `xinao-seven/gemine3d-phase2-delivery`（本地分支，未 push） |
| 起点（首版交付线 HEAD） | `78143ae` docs(delivery): 并入 F5 GPU 沉陷后的交付线状态与最终验证表 |
| 8 条分支合并完成点 | `6755b71` merge: 并入 gemine3d-chapter3-assessment（第三章评估与文档审计） |
| 最终 HEAD | 合并完成点 + 集成修复（`4f94331`）+ W6 脚本适配（`5092f9b`）+ 本文档提交；以 `git log -1` 为准 |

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

另补入首版证据：`docs/java-backend/W1-ACCEPTANCE.md`（由 W1 验收报告复制，
261 行；首版 W1 验收此前漏入库）。

合并方式均为 `git merge --no-ff`，保留各分支历史；未 push。

---

## 2. 冲突清单与解法

### 2.1 Git 文本冲突：0 个

8 次 merge 全部由 Git 自动完成，没有产生 `UU/AA` 冲突。原因：

- M05 分支的历史中已并入 M01、M02（`b6b85e3`、`d7cd85e`），M03/M05 的
  `ModelingTaskInputService` 已直接委托 M01 的 `ModelingInputService` 做校验；
  M03 没有第二套 CSV/xlsx 校验实现，因此不存在“两套校验取哪套”的冲突。
  本次复核确认调用关系为：
  `ModelingTaskInputService.validate() → ModelingInputService.validate() → ModelingInputValidator`。
- U04/U03 均以 U02 为祖先，前端路由/上下文只增量修改；
- W6 E2E 与 chapter3 文档线与代码文件基本不相交。

### 2.2 合并后由构建/运行暴露的集成冲突（4 项，均已解决）

| # | 文件/现象 | 问题 | 解法 |
|---:|---|---|---|
| 1 | `GeoMine3D/src/api/javaClient.ts` | U04 新增 `listJavaProjects(signal)`，U03 新增 `listJavaProjects(page, pageSize, signal)`；文本自动合并后重复导出，`vue-tsc` 报 TS2323/TS2393 | **取并集能力**：保留分页签名 `(page=1, pageSize=50, signal?)`，内部改用 `javaRequestPage` 读取 `{data, meta}`；U03 总览与 U04 项目中心的无参调用均兼容 |
| 2 | `backend-java/.../infra/modeling/DockerModelingEngineRunner.java` | 类上 `@Component` 但有 3 个构造器，Spring 无法选择，应用启动报 `No default constructor found`（单元测试因 `application-test.yml` 关闭引擎而没暴露） | 在 `public DockerModelingEngineRunner(AppProperties, ObjectMapper)` 上加 `@Autowired`；测试用包级构造器保持不变 |
| 3 | `tools/verify-w6-e2e.mjs` | W6 脚本按首版键名读取 `geomine.section-bookmark-view.v1.7` 与 `geomine.last-section-bookmark.v1.7`；U02 已把书签旁路按“项目@版本”隔离为 `7@7`，脚本读到 `null` | 脚本先读 `7@7`、再回退首版 `7` 键；功能本身未丢，版本作用域是 U02 的预期行为 |
| 4 | W4-05 精度断言（环境问题） | 首跑 37/38：`vertices` 与 Golden 差 1 ULP（1.82e-12）。定位为 MySQL `section_results` 中 2026-12-09 旧代码写入的持久化缓存（`frozen-python-section-v1`） | 清空 Redis `geomine3d:analysis:*` 与 `section_results` 后重算，`maxDiff=0`（10,948/10,948 个坐标逐位一致），复跑 38/38。已把“实现版本”纳入缓存指纹，后续代码/常量变化不再复用旧结果（§6.4-19） |

> M01 与 M03/M05 的校验实现：**以 M01 为唯一规范实现**，M03/M05 只做调用与引擎输入转换；
> 本次合并未出现需要改造的重复实现。

---

## 3. 全量验证结果（全部实跑）

### 3.1 后端

```bash
cd backend-java
mvn -B test
mvn -B -DskipTests compile
```

| 检查 | 结果 |
|---|---|
| `mvn test` | **213 tests / 0 failures / 0 errors / 3 skipped**，BUILD SUCCESS（47 个测试类，约 1 分 5 秒） |
| `mvn -DskipTests compile` | BUILD SUCCESS |
| 跳过项 | 3 个依赖外部冻结输入的 Golden/实机用例，按 `Assumptions` 条件跳过，非失败 |
| 修复后复跑 | 在 `@Autowired` 启动修复后再次全量运行，结果仍为 213/0/0/3 |
| 应用启动 | `SERVER_PORT=18080 mvn spring-boot:run` 成功，`/actuator/health/readiness` 200 |

### 3.2 前端

```bash
cd GeoMine3D
npm ci
npm run build
```

| 检查 | 结果 |
|---|---|
| `npm ci` | 成功（122 packages） |
| `vue-tsc -b` | 通过（修复 `javaClient.ts` 重复导出后） |
| `vite build` | 成功，1.65 s；仅保留既有 chunk > 500 kB 提示 |

### 3.3 验收脚本（逐套实跑）

| 脚本 | 环境 | 结果 |
|---|---|---|
| `tools/verify-section-fill.mjs` | fixture dev `:5176` | **33/33** |
| `tools/verify-f3-linkage-bookmark.mjs` | fixture dev `:5176` | **53/53** |
| `tools/verify-u02-context.mjs` | fixture `:5176` + U02 mock Java `:18081` + java 模式 `:5181` | **30/30** |
| `tools/verify-u04-modeling.mjs` | U04 mock 模式 dev `:5183` | **40/40** |
| `tools/verify-u03-overview-thesis.mjs` | U03 mock Java `:18082` + java 模式 `:5184` | **28/28** |
| `tools/verify-java-assets.mjs` | Java `:18080`（project 7 / version 7）+ java 模式 `:5177` | **44/44** |
| `tools/verify-fig5-measure-virtual.mjs` | 同上 | **48/48** |
| `tools/verify-w405-java-section.mjs` | 同上（清缓存后） | **38/38** |
| `tools/verify-w6-e2e.mjs` | Java `:18080` + EDITOR java 模式 `:5174` | **68/68** |
| `tools/verify-fig5-8-settlement-gpu.mjs` | Python `:8000`（旧 14 层包）+ fixture dev `:5176` | **37/37** |

合计：**419 项浏览器断言全部通过**（33+53+30+40+28+44+48+38+68+37）。

端口说明：本机 5173、5178 已被其它工作区占用，本次用 5174/5176/5177/5181/5183/5184；
验收完成后已关闭本次启动的 dev server、mock、Java 18080 与 Python 8000，未动其它会话的服务。

### 3.4 Docker Compose 全栈干净起（独立项目与端口）

```bash
cd backend-java
GEOMINE_PREFIX=geomine3d-phase2 MYSQL_PORT=13317 REDIS_PORT=16390 \
MINIO_PORT=19020 MINIO_CONSOLE_PORT=19021 APP_PORT=18091 \
docker compose -p phase2-verify --profile app up -d --build --wait
```

| 检查 | 结果 |
|---|---|
| 容器 | `geomine3d-phase2-{mysql,redis,minio,app}` 全部 healthy |
| 数据卷 | 独立项目卷，空库启动；Flyway 自动迁移 V1→V2→V3（schema `version=3`，modeling tasks） |
| `GET /actuator/health/readiness` | **200**，db/redis/objectStore/schema 均 UP |
| `GET /actuator/health/liveness` | **200** |
| `GET /v3/api-docs` | **200** |
| 清理 | `docker compose -p phase2-verify --profile app down -v`，容器/网络/卷全部移除 |

> 建模引擎镜像（`geomine3d/modeling-engine`）不在后端 compose 内，需单独构建/加载，
> 见 §4.2；本机已有 `0.1.0` 与 `0.1.1` 两个镜像。

### 3.5 最终汇总

| 检查 | 结果 |
|---|---|
| 后端 `mvn test` | 213 / 0 / 0 / 3（BUILD SUCCESS） |
| 后端 `mvn -DskipTests compile` | 通过 |
| 前端 `npm run build` | 通过 |
| 浏览器验收 10 套 | 419/419 |
| Compose 全栈 | readiness/OpenAPI/liveness 均 200，schema v3，已清理 |

---

## 4. 启动方式

### 4.1 后端（Java）

```bash
cd backend-java

# 依赖容器：MySQL 3306 / Redis 6379 / MinIO 9000-9001
docker compose up -d

# 本地进程（推荐开发/验收）
SERVER_PORT=18080 mvn spring-boot:run

# 或全栈容器（推荐交付演示）
docker compose --profile app up -d --build --wait
curl -fsS http://localhost:8080/actuator/health/readiness   # 200
curl -fsS http://localhost:8080/v3/api-docs > /dev/null     # 200
```

首次启动自动完成 Flyway V1/V2/V3、MinIO 桶创建和 ADMIN 初始化
（`admin` / `Admin@12345`，可用 `ADMIN_PASSWORD` 覆盖）。
本机联调账号：`editor-e2e` / `Editor@12345`、`viewer-e2e` / `Viewer@12345`
（仅本地测试库，不是生产凭据）。

**建模引擎镜像**（M02/M03，供建模任务执行）：

```bash
cd modeling-engine
docker build -t geomine3d/modeling-engine:0.1.0 .
# Java 默认 app.modeling.engine.image=geomine3d/modeling-engine:0.1.0
# 也可用 MODELING_IMAGE 指向 0.1.1（仓库已在用）
```

> 应用容器内执行 Docker 时（DooD）需挂载 docker socket 与同路径工作卷，
> 见 `M03_MODELING_TASKS.md` §8.1；默认 `MODELING_NETWORK=none`。

### 4.2 前端（Vue3 + Vite）

```bash
cd GeoMine3D
npm ci
npm run build        # 交付构建
npm run dev          # fixture 模式，http://localhost:5173

# Java 数据源模式（图 5-5/5-7、W4 剖面、W6 资产、书签 E2E、U02 版本切换）
# .env.java.local 不入库，本地创建并填写：
#   VITE_JAVA_PROJECT_ID=7
#   VITE_JAVA_VERSION_ID=7
#   VITE_JAVA_USERNAME=admin
#   VITE_JAVA_PASSWORD=Admin@12345   # 或 VITE_JAVA_TOKEN
npm run dev:java -- --port 5178 --strictPort
```

`vite.config.ts` 把 `/java-api` 代理到 `VITE_JAVA_BACKEND_URL`（默认
`http://127.0.0.1:18080`）；Python 业务接口走 `/api` → `127.0.0.1:8000`。

建模页 mock 模式（无后端走完整交互）：

```bash
VITE_MODELING_MOCK=1 VITE_SECTION_SOURCE=java VITE_JAVA_PROJECT_ID=7 \
VITE_JAVA_TOKEN=u04-mock-token npm run dev -- --port 5179 --strictPort
node tools/verify-u04-modeling.mjs
```

### 4.3 Python 后端（仅图 5-8 旧包沉陷演示需要）

```bash
cd backend
DATABASE_URL='mysql+asyncmy://geomine:geomine@127.0.0.1:3306/geomine3d_py?charset=utf8mb4' \
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
# 首次/换库时先导入旧 14 层包数据
python scripts/import_server_data.py
```

### 4.4 验收脚本复跑

```bash
# fixture
F1_BASE=http://localhost:5176 node tools/verify-section-fill.mjs
F3_BASE=http://localhost:5176 node tools/verify-f3-linkage-bookmark.mjs
# mock 线
node tools/u02-mock-java.mjs
U02_BASE=http://localhost:5176 U02_JAVA_BASE=http://localhost:5181 node tools/verify-u02-context.mjs
U04_BASE=http://localhost:5183 node tools/verify-u04-modeling.mjs
node tools/u03-mock-java.mjs
U03_BASE=http://localhost:5184 node tools/verify-u03-overview-thesis.mjs
# 真实 Java 18080 + java 模式
W6_BASE=http://localhost:5177 node tools/verify-java-assets.mjs
FIG5_BASE=http://localhost:5177 node tools/verify-fig5-measure-virtual.mjs
W405_BASE=http://localhost:5177 node tools/verify-w405-java-section.mjs
W6_BASE=http://localhost:5174 node tools/verify-w6-e2e.mjs
# Python 8000 + fixture
FIG58_BASE=http://localhost:5176 node tools/verify-fig5-8-settlement-gpu.mjs
```

脚本依赖本机 Chrome（`C:/Program Files/Google/Chrome/Application/chrome.exe`）与固定
CDP 端口；同一时间只跑一个脚本。W405/资产/图 5-5/5-7 需先清空分析缓存（见 §6.7）。

---

## 5. 交付物清单（本次新增/更新）

| 类别 | 文件 |
|---|---|
| 合并历史 | 8 个 `--no-ff` 合并提交（§1） |
| 集成修复 | `GeoMine3D/src/api/javaClient.ts`、`DockerModelingEngineRunner.java`、`tools/verify-w6-e2e.mjs` |
| 文档 | `docs/java-backend/PHASE2_DELIVERY.md`（本文）、`W1-ACCEPTANCE.md`、`DOCS_AUDIT.md` 二期复审、测试口径 191→213（DELIVERY_LINE / W4-04 / W7-02 / W8_* / M05） |
| 验收证据 | 重跑的 `docs/section-fill-captures/`、`docs/f3-captures/`、`docs/u02-captures/`、`docs/u03-captures/`、`docs/u04-captures/`、`docs/java-backend/captures/*`（含 w6/fig5/w405/fig5-8 evidence JSON） |

---

## 6. 已知限制汇总

### 6.1 建模任务（M03/M05）

1. **不支持取消任务**：无 `POST /modeling-tasks/{id}/cancel`，只有启动补偿把超时任务
   标记 `MODELING_TASK_INTERRUPTED`，可人工重试。
2. **重试是整任务重跑**：不支持“仅重试导入阶段”；引擎产物目录在任务结束后清理，
   导入失败只能重新执行引擎。
3. **同输入成功任务只做内容寻址复用，不直接复用任务**：再次提交仍真实重跑引擎，
   产物字节一致时才由 W2 复用 READY 版本。
4. **发布仍为显式动作**：建模成功只登记 READY 版本，不自动移动项目活动版本。
5. **DooD 部署语义**：应用容器内调 docker 需挂载 socket 与同路径工作卷；默认
   `network=none`，引擎不能访问外网。
6. **审计链以 traceId 关联**：`taskId` 不写入导入/发布事件；外部伪造相同 traceId
   理论上会混入同项目事件，正常调用路径不会发生。

### 6.2 前端与上下文（U02/U03/U04）

7. **Java 登录仍靠环境变量/静态令牌，没有登录页**：401 显示“登录已失效”；
   正式身份系统接入后再替换。
8. **SSE 用 `fetch` + `ReadableStream` 携带 Bearer**（`EventSource` 不能设置
   Authorization）；依赖支持流式读取的现代浏览器，断线 3 次后降级 3 秒轮询。
9. **建模页上传支持 `.csv` 与 `.xlsx`**：前端对 `.xlsx` 只做扩展名/64 MB 大小校验，
   表头、中文别名与逐行诊断由 M01 `XlsxReader` 在服务端返回；`.xls` / `.xlsm`（宏）
   仍在前端直接提示“格式不支持”。模板同时提供 CSV 与 XLSX。
   mock 适配器不解析 ZIP/OOXML，`.xlsx` 的逐行诊断需连接真实 Java 后端验证。
10. **上传 token 过期不自动重登**：XHR 401 仅提示，长会话需刷新后重传。
11. **项目中心 Java 列表上限 50 条**：无服务端分页/搜索 UI。
12. **VIEWER 诊断可见性未裁决**：当前依赖后端 403。
13. **无前端 lint/单测工具链**：验收依赖 Chrome CDP 脚本与人工截图；脚本硬编码
    Chrome 路径与 CDP 端口。
14. **Python UUID 项目与 Java 数值 ID 无自动映射**：前端需显式配置
    `VITE_JAVA_PROJECT_ID` / `VITE_JAVA_VERSION_ID`。
15. **书签本地旁路存浏览器 localStorage**：U02 起按“项目@版本”隔离，换机器/清缓存
    后场景图层开关需重新保存（服务端书签本体不受影响）。

### 6.3 图 5 与沉陷（F5）

16. **图 5-8 只对应旧 14 层基线包**：12-04 正式融合包没有配套沉陷位移数组；图注必须
    标注“旧 14 层基线包历史演示（GPU 着色）”。
17. **F5 GPU 路径不回写几何**：位移只在顶点着色器施加，`geometry.position` 保持基线；
    拾取、剖切、BVH、包围盒仍按基线计算，GPU 模式下点击位置与视觉变形最多差一个位移量。
    需要精确交互时用 CPU 路径。
18. **GPU 位移纹理容量**：RGBA32F、2048 列折行，受最大纹理边长约束；当前 14 层包
    （369,775 顶点）远低于上限，超大模型需分块或退 CPU。

### 6.4 缓存与运维

19. **分析缓存已加入“实现版本”维度**：`section_results` / Redis 指纹现包含
    `algorithm`（语义名）与 `revision`（实现版本，默认应用版本号，
    `ANALYSIS_CACHE_ALGORITHM_REVISION` 可覆盖）。代码/常量变化后改 revision 即可
    整体换键，旧缓存不会再命中；W4-05 的 1 ULP 差异即源于升级前旧缓存。
    若同一 revision 下修改实现却忘记改配置，仍可能读到旧结果，因此
    **升级/换包后建议清空 `section_results` 与 `geomine3d:analysis:*` 再验收**。
20. **MinIO 先写对象后写 DB**：事务回滚可能留下孤儿对象；在途上传保护/对象回收未做。
21. **Compose 使用 `elestio/minio` 社区镜像**：Docker Hub 官方 `minio/minio` 在本环境
    不可拉取；应用使用标准 MinIO SDK，不影响代码。
22. **`mvn test` 的 Testcontainers 用例需要 Docker**；Windows + Docker Desktop 找不到
    Docker 时需设置 `DOCKER_HOST='npipe:////./pipe/dockerDesktopLinuxEngine'`。
23. **`.env.java.local` 不入库**：本地需自行填写项目/版本与凭据，否则 java 模式登录或
    project 选择失败（脚本默认 project 7 / version 7）。

### 6.5 V02 真机验收新增限制（2026-12-10）

详见 [V02_E2E_EVIDENCE.md](V02_E2E_EVIDENCE.md)。本轮真机跑通 CSV 双表主链、SSE、发布、
总览与工作台剖面/虚拟孔，同时确认以下新增问题（未在本轮修改生产代码）：

24. **默认 `margin` 与引擎论文口径相反**：前端/Java 默认 `margin=200`，引擎论文口径为
    `margin=0`。默认参数产物 `thesisProfile=false`（偏离项 `margin=200（论文 0）`），
    而 UI 仍显示“论文口径”；手动改 `margin=0` 时产物为 `thesisProfile=true`，UI 反而显示
    “非论文口径”。默认值与徽标口径需统一后才能作为论文证据。
25. **E: 盘“标准建模表”不能直接建模**：`J301-J1309...standardized.xlsx` 只有 `煤3-1`，
    缺 `煤2-2` 顶/底与 `煤3-1底`，引擎以 `CONTROLS_OBSERVED` 拒绝；此外含
    `J410/J706-1/J706-2` 三个孤儿孔（M01 返回 422）。M03 目前没有 `layer_mapping.json`
    输入通道，换表/换矿需先补映射能力或补齐 7 个界面。
26. **xlsx `bottom_thickness` 浮点负顶深**：厚度十进制舍入后 `top = 深度 - 厚度` 可能为
    `-1.9e-14`，引擎成功但 W2 导入以 `DEPTH_RANGE_INVALID` 拒绝；建议 M01 对近零顶深钳制
    或导入校验加容差。
27. **`externalCorrections=off` 的结构化标注错误**：`manifest.externalCorrection.note` 与
    `catalog.external_correction.note` 仍写“外部修正已启用”，与 `enabled=false` 矛盾；
    只有 `catalog.notes[]` 文案正确。
28. **SSE 不更新 message**：`modelingStore.mergeEvent` 只更新 status/stage/progress，
    任务卡文字进度在整个运行期停留在初始“已登记/已认领”。
29. **瞬时阶段顺序与失败归因**：引擎 `SUCCESS` 在 89% 先被显示为“完成”，随后才准备打包/导入；
    导入阶段失败（如任务 #7）在时间线上高亮“引擎建模”，与实际阶段不符。
30. **前端 xlsx 上传待小修合并**：当前 HEAD 仍只收 `.csv`；`gemine3d-phase2-fixes@d93e56f`
    已补 `.xlsx`，合并后需复跑 UI 双 xlsx 上传（API 直传已在 V02 验证通过）。

> **修复状态（2026-12-10）**：第 24、26、27、28、29、30 项已在
> `xinao-seven/gemine3d-v02-fixes` 修复并复验，见
> [V02_FIXES.md](V02_FIXES.md)。第 25 项（`layer_mapping.json` 通道）仍是后续工作；
> 第 29 项中的引擎 `SUCCESS` 瞬时顺序（P2-6）也仍保留，仅修了失败归因。

---

## 7. 验证环境

| 项 | 值 |
|---|---|
| OS | Windows 10 Pro 10.0.19045 |
| Node / npm | 24.18.0 / 12.0.2 |
| Java / Maven | Temurin 21.0.12.1 / 3.9.9 |
| Docker | 29.9.2（desktop-linux） |
| Chrome | `C:/Program Files/Google/Chrome/Application/chrome.exe`（headless=new） |
| 仓库 | `C:\Users\xinao\orca\workspaces\GeoMine3D\gemine3d-phase2-delivery`（git worktree） |
| 数据 | Java project 7 / version 7 READY（12-04 包 8 资产）；Python `geomine3d_py` 旧 14 层包 |
