<p align="center">
  <img src="./GeoMine3D/public/icon.svg" width="80" alt="GeoMine3D Logo" />
</p>

<h1 align="center">GeoMine3D</h1>
<p align="center"><strong>矿区三维地质可视化分析平台</strong></p>

---

## 目录

- [项目介绍](#项目介绍)
- [主要功能](#主要功能)
- [技术栈](#技术栈)
- [工程结构](#工程结构)
- [快速开始](#快速开始)
- [配置、日志与守护](#配置日志与守护)
- [API 概览](#api-概览)
- [数据与坐标约定](#数据与坐标约定)
- [故障排查](#故障排查)
- [相关文档](#相关文档)

---

## 项目介绍

GeoMine3D 是一个面向煤矿行业的**三维地质可视化分析平台原型**，将地质勘探数据以三维形式直观呈现，辅助矿山工程人员对地层结构、钻孔信息、工作面状态和沉陷场进行可视化分析与浏览。

当前交付链路为 **Vue 3 前端 + Java（Spring Boot）唯一业务后端 + Docker 依赖（MySQL 8 / Redis 7 / MinIO）**。Python 仅作为 Java 编排的建模引擎计算服务内部使用，浏览器不再直连 Python 业务代理（旧 8000 端口已停用）。

### 项目亮点

- **三维场景交互** — 基于 Three.js 构建完整三维场景，支持地层、钻孔、工作面、巷道等模型加载与实时操控
- **业务联动分析** — 三维场景与剖面、统计、工程量、沉陷等分析面板双向联动
- **前后端分离架构** — Vue 3 前端 + Java Spring Boot 后端，MySQL / Redis / MinIO 持久化与对象存储
- **统一启动入口** — 根目录 `start.bat`（`scripts/start.ps1`）一键拉起 Docker 依赖、Java 后端、前端开发服与登录自启守护

---

## 主要功能

| 功能模块 | 说明 |
|---------|------|
| **三维场景展示** | 加载并展示地层 (strata)、钻孔 (borehole)、工作面/巷道 (auxiliary) 等三维模型，支持拖拽 `.glb` 文件到场景直接加载 |
| **场景交互控制** | 轨道控制（旋转/平移/缩放）、对象拾取与高亮、相机复位与飞行定位 |
| **图层管理** | 按类型控制显隐与透明度，支持地层子层、工程对象与表达方式设置 |
| **三维分析工具** | 剖切、测距、剖面线、虚拟钻孔、沉陷场、统计与出图等 |
| **钻孔与层段分析** | 全量实测 182 孔 / 3268 层段，支持冻结快照、版本统计、柱状图、表格筛选与表达方式切换 |
| **项目与版本管理** | 项目 / 版本 / 资产资源树、版本发布与回滚、导入审计、剖面书签 |
| **沉陷位移场** | 模拟沉陷场数据驱动单模型顶点变形，支持剖面与阶段对比 |
| **交付构建** | 静态分发构建自动剔除夹具与调试入口；开发服 `--mode java` 仅代理 `/java-api` 到 Java 后端 |

---

## 技术栈

### 前端（`GeoMine3D/`）

| 技术 | 用途 |
|------|------|
| **Vue 3**（Composition API + `<script setup>`） | UI 框架 |
| **TypeScript** | 类型安全 |
| **Vite** | 构建工具与开发服务器 |
| **Three.js** + GLTF/DRACOLoader + EffectComposer | 三维场景渲染与后期处理 |
| **ECharts** | 统计与剖面图表 |
| **Element Plus** | UI 组件库 |
| **Pinia** | 状态管理 |
| **Vue Router** | 路由管理 |
| **axios** | HTTP 客户端 |

### 后端（`backend-java/`）

| 技术 | 用途 |
|------|------|
| **Java 21 + Spring Boot 3.3** | 业务后端（端口 `18080`） |
| **Spring Security + JJWT** | JWT 登录与 RBAC 权限 |
| **MyBatis-Plus + Flyway** | 数据访问与数据库迁移 |
| **MySQL 8** | 业务元数据持久化（`geomine3d-java-mysql`） |
| **Redis 7** | 分析结果缓存与任务状态（`geomine3d-java-redis`） |
| **MinIO** | 模型与交付物对象存储（`geomine3d-java-minio`，桶 `geomine3d`） |
| **Spring Boot Actuator** | `/actuator/health/readiness`、`/actuator/health/liveness` |

---

## 工程结构

```text
GeoMine3D/                              # 仓库根目录（主项目 E:\code\GeoMine3D）
├── GeoMine3D/                          # 前端项目 (Vue 3 + TS + Vite)
│   ├── src/
│   │   ├── api/                        # Java API 客户端（/java-api/v1）
│   │   ├── analysis/                   # 剖面/几何分析绘制
│   │   ├── components/                 # 工作台面板与 Three.js 画布组件
│   │   ├── stores/                     # Pinia 状态管理
│   │   ├── three/                      # Three.js 引擎（core/loaders/managers/tools）
│   │   ├── views/                      # 工作台、论文出图等视图
│   │   └── router/                     # 路由与旧深链兼容跳转
│   ├── .env.java                       # 交付模式默认前端配置（不含真实生产密钥）
│   └── vite.config.ts                  # dev:java 代理 /java-api → 18080
│
├── backend-java/                       # Java 业务后端（Spring Boot）
│   ├── src/main/java/com/geomine3d/    # api / application / domain / infra
│   ├── src/main/resources/             # application.yml、Flyway 迁移
│   ├── docker-compose.yml              # MySQL 8 / Redis 7 / MinIO 依赖
│   ├── scripts/delivery/               # 后端启动、守护安装/卸载/状态脚本
│   ├── logs/                           # 运行期日志与 guard-config.json（gitignore）
│   └── target/                         # mvn package 产物（gitignore）
│
├── scripts/start.ps1                   # 主项目统一启动脚本（PowerShell 5+ / 7+）
├── start.bat                           # Windows 一键入口（双击或 start.bat <命令>）
├── start.sh                            # Git Bash 包装（等价命令）
├── backend/                            # 历史 Python/FastAPI 代码（交付链路已停用）
├── modeling-engine/                    # 建模引擎（Java 编排的计算服务）
├── server/                             # 数据与模型源文件
│   ├── data/                           # 钻孔、坐标、工作面源数据
│   └── static/models/                  # 模型根目录（web_package、projects、uploads）
├── docs/v2-p7/                         # P7 交付运行手册、验收记录与日志
├── logs/                               # 启动脚本运行期前端日志（gitignore）
└── README.md / AGENTS.md / CLAUDE.md
```

---

## 快速开始

### 前置准备（Windows）

- **Windows 10/11 + PowerShell 5.1+**（`start.bat` 自动调用）
- **Docker Desktop**（需先启动 Docker 引擎，`docker info` 成功）
- **JDK 21 + Maven**（仅缺失 `backend-java/target/geomine3d-backend-*.jar` 时自动构建）
- **Node.js 18+ / npm**（前端 `GeoMine3D/node_modules` 缺失时脚本会提示/安装）

### 一键启动（推荐）

在仓库根目录 `E:\code\GeoMine3D` 双击 `start.bat`，或在命令行执行：

```bat
start.bat                 :: 默认 start：检查 Docker → 拉起依赖容器(healthy) → 启动 Java 后端(18080) → 启动前端(5185) → 等待健康检查
start.bat status          :: 查看状态 JSON（守护/后端/容器/前端；后端或前端异常时退出码 1）
start.bat stop            :: 停止前端 5185、守护与后端 18080（保留 Docker 容器）
start.bat stop-all        :: 同 stop，并额外停止 Docker 依赖容器（保留数据卷）
start.bat restart         :: stop 后重新 start（已安装的守护会恢复运行）
start.bat install-guard   :: 安装登录自启守护（Windows 计划任务，失败回退 HKCU Run）并立即启动
start.bat uninstall-guard :: 卸载守护（默认保留运行中的后端；加 -StopBackend 一并停止后端）
start.bat help            :: 显示帮助
```

`start` 行为（可重复执行、幂等）：

1. 校验 Docker 引擎 → `docker compose -f backend-java/docker-compose.yml up -d` 并等待 `geomine3d-java-{mysql,redis,minio}` 全部 `healthy`；
2. 校验后端 jar；缺失时自动执行 `mvn -q -DskipTests package`（已有则复用）；
3. 以 `SERVER_PORT=18080` 启动 `java -jar`（已健康则跳过）并等待 `/actuator/health/readiness` 200 且 `UP`；
4. 在 `GeoMine3D/` 后台启动 `npm run dev:java -- --host 0.0.0.0 --port 5185 --strictPort`；5185 已监听且页面 200 则复用；
5. 等待 18080 readiness 与 `http://127.0.0.1:5185/` 均 200，打印访问地址、日志路径与演示项目信息；若已安装守护则恢复其运行。

Git Bash / Windows 下也可使用 `./start.sh [命令]`（等价命令与端口，内部调用 `scripts/start.ps1`）。

### 访问地址与演示数据

| 项 | 地址 / 值 |
|---|---|
| 前端入口 | `http://127.0.0.1:5185/`（自动进入演示工作台 `/workspace/7?version=7`） |
| 演示项目 | 项目 `7`「锦界煤矿三维地质模型」；版本 `7`（活动，v1）/ 版本 `8`（v2） |
| 演示数据口径 | 当前模型版本 7（冻结快照 12 孔）；资源树全量实测 `scope=RESOURCE` 182 孔 / 3268 层段 |
| 示例书签 | 剖面书签 id `91`（项目 7） |
| Java 后端 | `http://127.0.0.1:18080`；readiness `http://127.0.0.1:18080/actuator/health/readiness`，liveness `/actuator/health/liveness` |
| 前端到后端代理 | 前端 `/java-api/*` → `http://127.0.0.1:18080/api/*`（`dev:java` 模式） |
| 静态预览（可选） | `cd GeoMine3D; npm run build; npm run preview -- --host 127.0.0.1 --port 5190 --strictPort` |

> 默认本地演示账号由 Java 启动时自动创建（见 `backend-java/README.md`）；生产请通过环境变量或未入库的本地文件覆盖密钥，不要把密钥提交到仓库或写进脚本。

### 开发/构建检查

```powershell
# 前端类型检查与构建（产物 GeoMine3D/dist）
cd GeoMine3D
npm run build

# 后端打包（产物 backend-java/target/geomine3d-backend-*.jar）
cd backend-java
mvn -q -DskipTests package
```

---

## 配置、日志与守护

### 端口与容器

| 组件 | 地址 / 端口 | 说明 |
|---|---|---|
| Java 业务后端 | `127.0.0.1:18080` | `SERVER_PORT=18080`，由 `backend-java/scripts/delivery/start-backend.ps1` 启动 |
| 前端开发服 | `127.0.0.1:5185` | `npm run dev:java -- --host 0.0.0.0 --port 5185 --strictPort` |
| 静态预览（可选） | `127.0.0.1:5190` | `npm run preview` 临时验收用 |
| MySQL / Redis / MinIO | 3306 / 6379 / 9000（控制台 9001） | Docker 卷持久化，由 `backend-java/docker-compose.yml` 管理 |

### 日志与 PID 文件

| 日志/文件 | 路径 | 说明 |
|---|---|---|
| 前端 stdout | `logs/frontend-5185.log` | Vite 输出（主项目根目录下） |
| 前端 stderr | `logs/frontend-5185.err.log` | Vite / npm 错误 |
| 前端 PID | `logs/frontend-5185.pid` | 启动脚本记录的包装进程 PID |
| 后端 stdout | `backend-java/logs/backend-stdout.log` | Java 应用日志（启动/请求/鉴权等） |
| 后端 stderr | `backend-java/logs/backend-stderr.log` | 后端启动错误 |
| 后端 PID | `backend-java/logs/backend-java.pid` | Java 进程 PID |
| 守护日志 | `backend-java/logs/backend-guard.log` | 守护拉起/健康复核/重启记录 |
| 守护 PID | `backend-java/logs/backend-guard.pid` | 守护 PowerShell 进程 PID |
| 守护配置 | `backend-java/logs/guard-config.json` | 仅 Java/Docker/Jar 路径与端口，不含密钥 |
| 守护模式 | `backend-java/logs/guard-mode.txt` | `scheduled-task` 或 `hkcu-run` |

`logs/`、`*.log`、`*.local` 均被 `.gitignore` 忽略。

### 登录自启守护

`start.bat install-guard` 调用 `backend-java/scripts/delivery/install-guard.ps1`：

- 首选注册 Windows 计划任务 `GeoMine3D-Backend-Guard`（当前用户登录触发、无超时、Java 退出或 readiness 连续失败自动拉起，每 60s 校验依赖容器）；
- 无权限注册计划任务时自动回退到当前用户 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 启动项；
- `start.bat status` 复用 `status-guard.ps1` 输出（计划任务状态、守护 PID、Java PID、readiness/liveness、Docker 容器）并附加前端 5185 检查；
- `start.bat uninstall-guard` 移除计划任务/HKCU Run 与守护进程（默认保留 Java 后端，可加 `-StopBackend` 一并停止）；
- `start.bat stop` 停止前端、守护任务运行实例与后端，但保留守护注册与 Docker 容器；再次 `start` 会恢复守护任务。

### 密钥配置

脚本、配置与日志**不包含任何明文密钥**：

- Java 侧生产密钥通过环境变量注入（`JWT_SECRET`、`ADMIN_PASSWORD`、`DB_PASSWORD`、`MINIO_ACCESS_KEY`、`MINIO_SECRET_KEY` 等），或放在未入库的 `backend-java/.env.guard.local`（`KEY=VALUE`，已被 `*.local` 忽略）；
- 前端本地开发联调凭据放在未入库的 `GeoMine3D/.env.java.local`（`VITE_JAVA_USERNAME` / `VITE_JAVA_PASSWORD` / `VITE_JAVA_PROJECT_ID` 等，已被 `*.local` 忽略）；默认模板见 `.env.java.example`；
- 交付静态构建不烘焙明文口令，由部署侧运行期 `runtime-config.js` 或反向代理注入。

---

## API 概览

Java 后端统一前缀 `/api/v1`，前端经 `/java-api` 代理访问；成功响应包裹在 `data` 中（列表接口带 `meta`），错误返回 `{code, message, details, requestId}`，响应头包含 `X-Trace-Id`。

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/v1/auth/login` | 登录获取 JWT（`{username, password}` → `data.accessToken`） |
| GET | `/api/v1/auth/me` | 当前登录账户 |
| GET/POST | `/api/v1/projects` | 项目列表与创建 |
| GET/PATCH/DELETE | `/api/v1/projects/{projectId}` | 项目详情、更新、归档 |
| GET/POST | `/api/v1/projects/{projectId}/versions` | 版本列表、创建草稿 |
| GET/POST | `/api/v1/projects/{p}/versions/{v}/assets` | 版本资产列表、上传 |
| GET | `/api/v1/projects/{p}/versions/{v}/boreholes[?scope=RESOURCE]` | 钻孔与层段（默认 `SNAPSHOT` 冻结快照；`RESOURCE` 返回全量实测 182/3268） |
| POST | `/api/v1/projects/{p}/analysis/section` | 剖面分析（任意线 / B—B′） |
| POST | `/api/v1/projects/{p}/analysis/section-boreholes` | 剖面走廊钻孔 |
| POST | `/api/v1/projects/{p}/analysis/virtual-borehole` | 虚拟钻孔 |
| GET/POST | `/api/v1/projects/{p}/versions/{v}/settlement-fields` | 沉陷场列表 / 登记 |
| GET/POST/PUT/DELETE | `/api/v1/projects/{p}/section-bookmarks` | 剖面书签 CRUD（示例 id=91） |
| GET | `/api/v1/projects/{p}/versions/{v}/visual-preferences/me` | 个人显示偏好 |
| GET | `/actuator/health/readiness` / `liveness` | 健康探针（MySQL/Redis/MinIO/Flyway 就绪） |

完整接口与权限矩阵见 `backend-java/README.md`；Swagger UI 默认在 `http://127.0.0.1:18080/swagger-ui.html`（如启用）。

---

## 数据与坐标约定

- 业务元数据持久化在 MySQL（容器 `geomine3d-java-mysql`）；缓存与任务状态在 Redis；模型/交付物对象存储于 MinIO（桶 `geomine3d`）；源数据与模型文件在 `server/`。
- 钻孔分层 Excel 存在两种列语义，导入时按文件自动判定：
  - `bottom_thickness`（旧表）：深度 = 层底深度，厚度 = 层厚 → `topDepth = 深度 - 厚度`；
  - `top_bottom`（当前表）：深度 = 层顶深度，厚度列实际为层底深度 → `thickness = 厚度 - 深度`；
- 位置坐标为高斯-克吕格，项目原点与竖向倍率由 `web_package/catalog.json` 的 `origin_restore` 提供（当前演示竖向 `20×`），归一化后供 Three.js 使用：
  - `three_x = geo_x - cx`，`three_y = geo_z - cz`（高程向上），`three_z = geo_y - cy`；
- 相机远裁剪面 `500000`，初始位置 `(0, 6000, 9000)`，轨道最大距离 `200000`。

---

## 故障排查

| 现象 | 排查 / 处理 |
|---|---|
| `start.bat` 提示 Docker 引擎不可用 | 先启动 Docker Desktop，执行 `docker info`；再执行 `docker ps` 确认 `geomine3d-java-{mysql,redis,minio}` 为 `healthy` |
| 后端 18080 未就绪 / readiness 非 200 | 查看 `backend-java/logs/backend-stdout.log`、`backend-stderr.log`、`backend-guard.log`；常见原因是依赖容器未 healthy 或 Flyway 校验失败；可执行 `start.bat stop` 后 `start.bat start` |
| 前端 5185 页面打不开或白屏 | 查看 `logs/frontend-5185.err.log` 与 `logs/frontend-5185.log`；确认 `GeoMine3D/node_modules` 已安装；执行 `start.bat restart` |
| 缺少后端 jar | 重新执行 `start.bat install-guard` 或 `start.bat start` 会自动 `mvn -q -DskipTests package`；也可手动 `cd backend-java; mvn -DskipTests package` |
| 端口 18080 / 5185 被占用 | 执行 `Get-NetTCPConnection -State Listen -LocalPort 18080,5185` 查看 OwningProcess 与进程命令行；`start.bat stop` 会停止本项目对应的进程并提示异常占用 |
| 守护未随登录启动或状态异常 | `start.bat status` 查看 `scheduledTask.state` / `mode`；重新执行 `start.bat install-guard`；非管理员会回退 HKCU Run |
| 演示项目看不到 / 数据数量异常 | 确认 `/java-api/v1/auth/login` 返回 200；`scope=RESOURCE` 应返回 182 孔 / 3268 层段、项目 7、版本 7/8、书签 91；必要时查看 `docs/v2-p7/RUNBOOK.md` |
| 需要连 Docker 容器一起停 | `start.bat stop-all`（数据卷保留）；下次 `start.bat start` 会自动 `docker compose up -d` 恢复 |

---

## 相关文档

| 文档 | 说明 |
|---|---|
| [backend-java/README.md](./backend-java/README.md) | Java 后端接口、权限矩阵、配置项与测试说明 |
| [docs/v2-p7/RUNBOOK.md](./docs/v2-p7/RUNBOOK.md) | 第五章 V2 交付运行手册（后端启动/守护/前端/静态分发/验收脚本） |
| [docs/v2-p7/README.md](./docs/v2-p7/README.md) | P7 交付验收总结与证据索引 |
| [CLAUDE.md](./CLAUDE.md) / [AGENTS.md](./AGENTS.md) | 仓库结构与协作约定速查 |
