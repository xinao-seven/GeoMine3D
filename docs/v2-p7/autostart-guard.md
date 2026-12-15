# P7a · 后端自启/守护实测

日期：2026-12-15/16；主机：Windows 10（PowerShell 5.1 兼容）。
脚本：`backend-java/scripts/delivery/{_common,start-backend,run-backend,install-guard,uninstall-guard,status-guard}.ps1`。
配置说明见 `docs/v2-p7/RUNBOOK.md` §2。脚本与 `guard-config.json` 不含明文密钥。

## 1. 启动脚本可重复执行

`start-backend.ps1`（默认端口 18080）：

1. `docker compose up -d` 并轮询 `docker inspect` 直到 MySQL/Redis/MinIO 全部 `healthy`；
2. 若 18080 已 readiness=UP 直接返回成功；否则后台启动 `java -jar target/geomine3d-backend-0.1.0-W1.jar`（工作目录 `backend-java`，`SERVER_PORT=18080`）；
3. 轮询 `/actuator/health/readiness` 200 且 `status=UP`。

实测（后端已运行时重跑）：

```
[start] root=...\backend-java port=18080 java=...\jdk-21.0.12.1+1\bin\java.exe
[deps] docker compose up -d
 Container geomine3d-java-redis Running
 Container geomine3d-java-minio Running
 Container geomine3d-java-mysql Running
[deps] MySQL / Redis / MinIO 全部 healthy
[start] 后端已就绪（readiness=UP），无需重复启动。
```

## 2. 守护安装（Windows 计划任务）

`install-guard.ps1` 输出：

```
[install] 已注册计划任务 GeoMine3D-Backend-Guard（登录触发，用户 XINAO\xinao）
[install] 已启动计划任务
[install] readiness=UP (port=18080)
[install] mode=scheduled-task config=...\backend-java\logs\guard-config.json
```

- 计划任务：`GeoMine3D-Backend-Guard`，登录触发（当前用户），无执行超时，`MultipleInstances=IgnoreNew`，失败每分钟重启（最多 999 次）；若计划任务注册失败自动回退 HKCU `Run` 启动项。
- 守护循环 `run-backend.ps1` 单实例互斥（`Local\GeoMine3D-Backend-Guard`），每 5s 监控 Java 进程/readiness，每 60s 校验 Docker 依赖；外部已运行的健康 Java 会被监控，退出后由守护接管拉起。

## 3. 自愈实测（停止后端 → 自动拉起）

证据：`docs/v2-p7/logs/guard-selfheal.log`、`docs/v2-p7/logs/status-guard-after.json`、`backend-java/logs/backend-guard.log`。

| 时间 / 步骤 | 结果 |
|---|---|
| 停止前 | 18080 监听 PID 33760（外部启动的 Java），readiness=200 |
| 强制停止 PID 33760（23:42:59） | 2s 后 readiness 连接失败（`after-stop=000`） |
| 守护检测到退出并拉起新 Java（23:43:05，PID 28132） | 33:43:12 恢复 readiness=200（约 13 秒内） |
| 恢复后 | readiness=200、liveness=200，监听 PID 28132；计划任务 `State=Running`，守护 PID 7260 |

`status-guard.ps1` 恢复后摘要：`mode=scheduled-task`、`scheduledTask.state=Running`、`backend.pid=28132`、`readiness.status=UP`，Docker 三容器 `running|healthy`。

## 4. 卸载 / 状态

- `status-guard.ps1`：输出 JSON（任务/守护/Java/health/Docker），readiness=UP 退出码 0；实测输出见 `status-guard-after.json`。
- `uninstall-guard.ps1`：移除计划任务与 HKCU Run、停止守护循环；默认保留 Java，`-StopBackend` 同时停 18080。
- 验收结束服务保持：Java 18080（由守护托管）、交付前端 5185；静态预览 5190 仅验收临时使用。
