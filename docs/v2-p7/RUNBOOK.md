# GeoMine3D 第五章 V2 交付运行手册（P7a）

适用范围：主项目 `E:\code\GeoMine3D` 的 `main` 分支（已并入交付分支 `xinao-seven/gemine3d-phase2-delivery` 及规划文档分支），`backend-java`（Spring Boot，唯一业务后端）与 `GeoMine3D`（Vue 3 Vite 前端）。
Python 仅在 Java 编排的计算服务内部使用，浏览器不再直连 Python 业务代理（8000）。

## 0. 主项目一键启动（推荐）

主项目根目录提供统一入口 `start.bat`（实现脚本 `scripts/start.ps1`，PowerShell 5+ / 7+；`start.sh` 为 Git Bash 等价包装）：

```bat
start.bat                  :: 默认 start：Docker 引擎 → 依赖容器 healthy → Java 18080 → 前端 5185 → 等待健康检查
start.bat status           :: 状态 JSON（复用 status-guard.ps1 + 前端 5185 检查 + 容器状态；异常退出码 1）
start.bat stop             :: 停前端 5185、守护运行实例与后端 18080（保留 Docker 容器）
start.bat stop-all         :: 额外停止 MySQL/Redis/MinIO 容器（数据卷保留）
start.bat restart          :: stop 后 start（已安装守护自动恢复）
start.bat install-guard    :: 安装/启动登录自启守护（指向主项目 E:\code\GeoMine3D）
start.bat uninstall-guard  :: 卸载守护（默认保留运行中的后端；加 -StopBackend 一并停止）
```

- 访问：前端 `http://127.0.0.1:5185/`（演示项目 `/workspace/7?version=7`）；后端 `http://127.0.0.1:18080`。
- 前端日志：主项目根目录 `logs/frontend-5185.log`、`logs/frontend-5185.err.log`、`logs/frontend-5185.pid`。
- 后端/守护日志：`backend-java/logs/backend-stdout.log`、`backend-stderr.log`、`backend-guard.log`、`backend-java.pid`、`backend-guard.pid`、`guard-config.json`。
- 演示数据：项目 7「锦界煤矿三维地质模型」，版本 7（活动）/ 版本 8（v2），全量实测 `scope=RESOURCE` 182 孔 / 3268 层段，示例书签 id=91。
- 脚本幂等、不写明文密钥；jar 缺失时自动 `mvn -q -DskipTests package`，已有则复用；已监听且 HTTP 200 的前端/已健康的后端直接复用。

## 1. 端口与组件

| 组件 | 地址 | 说明 |
|---|---|---|
| Java 业务后端 | `http://127.0.0.1:18080` | `SERVER_PORT=18080`；健康探针 `/actuator/health/readiness`、`/actuator/health/liveness` |
| 交付前端开发服 | `http://127.0.0.1:5185` | `npm run dev:java -- --host 0.0.0.0 --port 5185 --strictPort` |
| 静态前端（可选） | `http://127.0.0.1:5190` | `npm run build` 后用 `npm run preview -- --host 127.0.0.1 --port 5190 --strictPort` 或 Nginx 托管 `GeoMine3D/dist/` |
| MySQL / Redis / MinIO | 3306 / 6379 / 9000（控制台 9001） | `backend-java/docker-compose.yml`，容器名 `geomine3d-java-{mysql,redis,minio}` |

演示项目：`project 7`「锦界煤矿三维地质模型」，活动版本 `version 7`（READY）。

## 2. 后端启动与守护（解决重启后 18080 502）

脚本位于 `backend-java/scripts/delivery/`（PowerShell 5+ / 7+，不写入任何明文密钥）：

| 脚本 | 用途 |
|---|---|
| `start-backend.ps1` | 可重复执行：`docker compose up -d` 并等待 MySQL/Redis/MinIO 全部 `healthy` → 以 `SERVER_PORT=18080` 后台启动 `java -jar target/geomine3d-backend-*.jar` → 轮询 readiness=UP。已就绪时只校验并返回 0 |
| `run-backend.ps1` | 守护循环（单实例互斥）：Java 退出或 readiness 连续失败自动拉起；每 60s 校验依赖容器；若 18080 上已有外部健康进程则先监控、退出后接管 |
| `install-guard.ps1` | 写入 `backend-java/logs/guard-config.json`（仅路径/端口/脚本路径，无密钥）并注册 Windows 计划任务 `GeoMine3D-Backend-Guard`（当前用户登录触发、无超时、失败自动重启）；若计划任务不可用则回退到 HKCU Run 启动项；安装后立即启动并做健康校验 |
| `uninstall-guard.ps1` | 移除计划任务 / HKCU Run 启动项 / 守护进程；`-StopBackend` 同时停止 18080 后端 |
| `status-guard.ps1` | 输出计划任务状态、守护 PID、Java PID、readiness/liveness JSON 与 Docker 容器状态（readiness=UP 时退出码 0） |

### 常用命令

```powershell
# 推荐：主项目根目录统一入口（自动串联依赖/后端/前端）
.\start.bat status
.\start.bat start
.\start.bat stop

# 也可直接调用交付脚本（路径相对主项目根目录 E:\code\GeoMine3D）
# 一键拉起依赖 + 后端（可反复执行）
powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/start-backend.ps1

# 安装守护并立即启动（随用户登录自启；Java 退出自动拉起）
powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/install-guard.ps1

# 查看状态（任务 / 守护 / Java / health / Docker）
powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/status-guard.ps1

# 卸载守护（默认保留正在运行的 Java）
powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/uninstall-guard.ps1
```

日志：`backend-java/logs/backend-guard.log`、`backend-stdout.log`、`backend-stderr.log`、`backend-guard.pid`、`backend-java.pid`（均被 `.gitignore` 的 `logs` 忽略）；前端日志在根目录 `logs/frontend-5185*.log`。
配置：`backend-java/logs/guard-config.json` 记录本机 java/docker/jar 绝对路径与主项目路径；Java 启动时自动读取（无则按 `JAVA_HOME` / PATH 解析）。

### 密钥

脚本与 `guard-config.json` 不含明文密钥。默认口令仅用于本地演示；生产请通过机器/用户环境变量注入：

- `JWT_SECRET`（≥32 字节）、`ADMIN_PASSWORD`
- 可选 `DB_PASSWORD`、`MINIO_ACCESS_KEY`、`MINIO_SECRET_KEY`
- 或创建未入库文件 `backend-java/.env.guard.local`（`KEY=VALUE`，已被 `*.local` 忽略；脚本只读取不创建）

### 排障：18080 502 / 未就绪

1. `status-guard.ps1` 看 `scheduledTask.state`、`guard`、`backend`、`health.readiness`、`docker[].status`。
2. 任一 Docker 容器非 `healthy`：`docker ps` / `docker logs geomine3d-java-mysql|redis|minio`，再跑 `start-backend.ps1`。
3. readiness 非 200：看 `backend-java/logs/backend-stderr.log`；常见原因是 MySQL/Redis/MinIO 未就绪或 Flyway 校验失败。
4. 计划任务不存在或状态异常：重新执行 `install-guard.ps1`；非管理员环境会自动回退 HKCU Run。
5. 端口被非 Java 进程占用：`Get-NetTCPConnection -State Listen -LocalPort 18080` 查 PID 后停止。

## 3. 前端：5185 开发服或静态分发

### 3.1 开发服（验收默认）

```powershell
cd GeoMine3D
npm run dev:java -- --host 0.0.0.0 --port 5185 --strictPort
```

`--mode java` 为交付模式：Vite 只代理 `/java-api → http://127.0.0.1:18080/api`；`/api`、`/static`、`/data`、`/v2-mock`、`/fixtures` 等旧路径直接返回 404，不再接通 Python 8000。
（`npm run dev` 不带 mode 时仍保留旧开发代理，仅用于 F1/F3 等夹具开发脚本。）

### 3.2 静态分发

```powershell
cd GeoMine3D
npm run build                        # 输出 dist/，自动剔除 v2-mock/fixtures/samples/templates
npm run preview -- --host 127.0.0.1 --port 5190 --strictPort
```

- 交付构建**不烘焙**管理员口令；`dist/runtime-config.js` 默认只有占位对象。
- 部署时由部署方在运行目录覆盖 `runtime-config.js`（或反向代理注入），提供 Java 凭据/项目 ID，例如：
  ```js
  window.__GEOMINE_RUNTIME_CONFIG__ = {
    VITE_JAVA_USERNAME: 'admin',
    VITE_JAVA_PASSWORD: '<部署方提供>',
    VITE_JAVA_PROJECT_ID: '7',
  }
  ```
  运行时配置优先于构建期 `VITE_*` 变量；含密钥的文件不要提交仓库。
- Nginx 反代参考（只转发 Java 业务服务）：
  ```nginx
  location /java-api/ { proxy_pass http://127.0.0.1:18080/api/; }
  location / { try_files $uri $uri/ /index.html; }
  ```
  不要配置 `/api`、`/static`、`/data` 到 Python 8000。
- 静态构建已禁用：`/workspace/local`（回演示项目）、`?source=python`（剥离）、`?remote=1`（剥离且不挂调试桥）、`/v2-mock/`（不发布且 404）。

### 3.3 交付构建洁净核对

```powershell
cd GeoMine3D
npm run build
node ../tools/verify-p7-delivery.mjs --mode=static --base=http://localhost:5190
```

脚本断言 `dist` 无 `v2-mock`/`fixtures`/`samples`/`templates`/`settlement-prototype.html`、无 `/api/v1/remote/ws`、`/static/models`、`workspaceApi`、夹具路径与烘焙口令；并跑一遍旧深链 + 两尺寸主流程 + 网络审计（见 `docs/v2-p7/README.md`）。

## 4. 常用验收脚本

```powershell
# 交付深链/网络审计/两尺寸主流程（5185 或 5190）
node tools/verify-p7-delivery.mjs --mode=dev --base=http://localhost:5185 --out=docs/v2-p7/network-audit.json

# Java 主链（会新建一个测试项目/版本，P7b 清理）
python backend-java/tools/e2e/main_chain.py --base-url http://localhost:18080

# Java 全量测试（含 Docker Testcontainers）
cd backend-java; mvn test
```

## 5. P7a 实测记录

- 守护实测：停止 Java PID 33760 后，约 13 秒内守护自动拉起新进程（PID 28132）并恢复 readiness/liveness 200；日志见 `docs/v2-p7/logs/guard-selfheal.log`、`status-guard-after.json`。
- 自启方式：Windows 计划任务 `GeoMine3D-Backend-Guard`（当前用户 `XINAO\xinao` 登录触发，状态 Running）。
- 服务保持：主项目 `E:\code\GeoMine3D` 启动的前端 `5185`（`--mode java`）、Java `18080` 与登录守护；`backend-java/logs/guard-config.json`、计划任务动作与日志路径均指向主项目。静态预览 `5190` 仅验收时临时使用。
