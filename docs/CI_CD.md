# 持续集成与自动部署（CI/CD）

本文说明 GeoMine3D 的 GitHub Actions CI/CD 流水线、部署机 self-hosted runner 的安装与日常运维。工作流定义在 [`.github/workflows/ci-cd.yml`](../.github/workflows/ci-cd.yml)，部署脚本为 [`scripts/ci-deploy.ps1`](../scripts/ci-deploy.ps1)。

- 所有代码变更先经过 GitHub-hosted runner 的 CI（后端测试 + 前端构建）；
- CI 通过后，dev 分支上的提交由部署机上的 self-hosted runner 自动拉取并重建全栈 Docker 服务；
- 部署只更新**代码与容器镜像**，不导入/发布任何模型包，不删除 MySQL / MinIO 数据卷，也不改动部署机本地未跟踪的 `backend-java/.env` 等文件。

> 模型包（目录包/交付包）的新增、导入与发布仍然走现有网页或脚本人工流程，见仓库 README 与 `tools/deploy/` 下脚本。

## 1. 流水线总览

```text
push dev ──┬─► backend  (ubuntu-latest, JDK 21, mvn -B -ntp test，267 项)
           └─► frontend (ubuntu-latest, Node 24, npm ci && npm run build)
                  │
                  ▼ 两者全部通过
             deploy   (self-hosted: windows / x64 / geomine3d-deploy)
              条件: (push 或 workflow_dispatch) && ref == refs/heads/dev && vars.CD_ENABLED == 'true'
                  │
                  ├─ git fetch origin dev → checkout dev（若需）→ reset --hard <GITHUB_SHA>
                  ├─ 调用 scripts/ci-deploy.ps1 -ExpectedSha <GITHUB_SHA>
                  │    └─ scripts/docker-start.ps1 rebuild
                  │       └─ 轮询验证 readiness (18080) 与前端 / (80)
                  └─ 写部署记录 <DEPLOY_REPO_DIR>/logs/ci-deploy.json

pull_request dev ──► backend + frontend（仅 CI，不部署）
workflow_dispatch (ref=dev) ──► backend + frontend +（CD_ENABLED=true 时）deploy
```

### 触发与并发

| 事件 | 分支 | 运行 Jobs |
|---|---|---|
| `push` | `dev` | `backend`、`frontend`，通过且 `CD_ENABLED=true` 时运行 `deploy` |
| `pull_request` | `dev` 目标 | 仅 `backend`、`frontend`，不部署 |
| `workflow_dispatch` | 手动选择（需 `dev` 才会部署） | `backend`、`frontend`，通过且 `CD_ENABLED=true` 时运行 `deploy` |

- 顶层 `permissions: contents: read`，workflow 不保存也不使用任何 secrets。
- 顶层 `concurrency.group: ci-cd-${{ github.workflow }}-${{ github.ref }}`，`cancel-in-progress` 仅在 `pull_request` 时为 `true`：
  - PR 上连续推送会取消旧的 run；
  - `dev` 分支 push 不取消进行中的运行，避免部署机执行 Docker 镜像重建到一半被中断；同一分支的新 run 会排队等待。
- `deploy` 通过 `vars.CD_ENABLED == 'true'` 做开关，仓库变量未启用时安全跳过，不依赖 runner 是否已安装。

### 各 Job 说明

#### `backend`（`ubuntu-latest`，`timeout-minutes: 30`）

1. `actions/checkout@v4`
2. `actions/setup-java@v4`：Temurin JDK 21，缓存 Maven，`cache-dependency-path: backend-java/pom.xml`
3. 在 `backend-java` 下执行 `mvn -B -ntp test`（267 项测试）

Testcontainers 使用 MySQL / Redis 容器，GitHub-hosted `ubuntu-latest` runner 自带 Docker，可直接运行，无需额外声明 services。

#### `frontend`（`ubuntu-latest`，`timeout-minutes: 20`）

1. `actions/checkout@v4`
2. `actions/setup-node@v4`：Node.js 24（与 `GeoMine3D/Dockerfile` 一致），缓存 npm，`cache-dependency-path: GeoMine3D/package-lock.json`
3. 在 `GeoMine3D` 下执行 `npm ci`、`npm run build`（`vue-tsc -b && vite build`）

#### `deploy`（self-hosted，`timeout-minutes: 40`）

- `needs: [backend, frontend]`，任一失败即不部署；
- 运行标签：`runs-on: [self-hosted, windows, x64, geomine3d-deploy]`；
- 不使用 `actions/checkout`，直接在部署机既有仓库 checkout（由仓库变量 `DEPLOY_REPO_DIR` 指定）上操作，避免向 runner 工作目录重复拉取大文件；
- 步骤 1（PowerShell）：
  1. 读取 `DEPLOY_REPO_DIR`，为空或目录不存在立即报错并给出明确提示；
  2. 若 `DEPLOY_PROXY` 非空，为当前进程设置 `HTTP_PROXY` / `HTTPS_PROXY`（例如 `http://127.0.0.1:7897`，仅用于访问 GitHub，不是密钥）；
  3. 使用 `git -C $dir -c safe.directory=$dir ...` 执行 `fetch origin dev`，若当前分支不是 `dev` 则 `checkout dev`，随后 `reset --hard $env:GITHUB_SHA`；**不执行 `git clean`**，保留未跟踪的 `backend-java/.env` 等本地文件；
  4. 校验 `git rev-parse HEAD` 等于当前工作流 SHA；
  5. 以子进程调用 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File <dir>\scripts\ci-deploy.ps1 -ExpectedSha <sha> -RepoDir <dir>`，传递退出码；若目标提交不包含该脚本，会输出明确的 fallback 错误提示（首版部署要求目标 commit 包含 workflow 与部署脚本）；
- 步骤 2（`if: always()`）：输出 `logs/ci-deploy.json` 内容，并写入 GitHub Actions Job Summary，便于在 run 页面直接查看部署结果。

### 部署脚本 `scripts/ci-deploy.ps1`

参数：

- `-ExpectedSha`（必填）：期望的目标提交 SHA（取前 40 位小写）；脚本校验部署机仓库 `HEAD` 必须与之一致，否则报错退出非 0；
- `-RepoDir`（可选）：仓库目录，默认取环境变量 `DEPLOY_REPO_DIR`，仍为空时取脚本上级目录。

行为：

1. 校验仓库完整性（存在 `start-docker.bat`、`scripts/docker-start.ps1`，以及 `backend-java/`、`GeoMine3D/` 目录）；
2. 通过子进程执行 `scripts/docker-start.ps1 rebuild`（等价 `start-docker.bat rebuild`）：重建 app 与 web 镜像并启动/等待容器 healthy；捕获输出与退出码，失败时打印末尾约 80 行、`docker compose ps` 与 `docker compose logs --tail=60 app web`，并以非 0 退出；
3. 重建后主动轮询（2 秒间隔，最长约 180 秒）：
   - `http://127.0.0.1:18080/actuator/health/readiness` 返回 HTTP 200，且响应体包含 `"status":"UP"`；
   - `http://127.0.0.1/` 返回 HTTP 200；
4. 写入 `<RepoDir>\logs\ci-deploy.json`（`logs/` 已在 `.gitignore` 中忽略），并打印一行摘要。记录字段：

```json
{
  "timeUtc": "2026-12-22T12:00:00Z",
  "targetSha": "0123456789abcdef0123456789abcdef01234567",
  "result": "success",
  "readinessStatus": 200,
  "rootStatus": 200,
  "durationMs": 123456
}
```

失败时 `result` 为 `failed`，并额外包含 `error` 字段（错误信息）。成功与失败都会写记录（仓库目录校验通过后）。

脚本兼容 Windows PowerShell 5.1 与 PowerShell 7，输出 UTF-8，不包含任何明文密钥或 token；`docker-start.ps1 rebuild` 本身不会停止/删除数据卷，也不会清理未跟踪文件。

## 2. 部署机 self-hosted runner 安装（给部署机维护人）

部署机是一台不能从 GitHub-hosted runner 反向访问的 Windows 机器（例如 `10.4.61.152`），已安装 Docker Desktop 并已有仓库 checkout、通过 `start-docker.bat rebuild` 运行全栈。采用**部署机主动出站**的 self-hosted runner：runner 轮询 GitHub 获取作业，部署时只在部署机本地操作。

### 2.1 前置条件

- Windows 10/11 或 Windows Server，已登录运行 Docker Desktop 的 Windows 用户；
- Docker Desktop 已启动，`docker info`、`docker compose version` 正常；
- 已有 GeoMine3D 仓库 checkout（例如 `D:\GeoMine3D`），且能访问 GitHub（需要本机 Clash 代理 `127.0.0.1:7897` 时，仅命令行设置 `HTTPS_PROXY`）；
- 部署机磁盘保留足够空间给 Docker 镜像与 Maven 构建缓存。

> **运行身份要求**：runner 进程必须与 Docker Desktop 运行在同一 Windows 用户会话/账户下，或使用可访问 `dockerDesktopLinuxEngine` named pipe 的账户。不要以 `LocalSystem` 服务方式运行 runner，否则可能找不到 Docker Desktop 的 named pipe，导致 `docker info` / `docker compose` 失败。

### 2.2 下载并解压 actions-runner

通过本机代理下载（版本号以 GitHub Actions Runner Releases 页面最新 `actions-runner-win-x64` 为准）：

```powershell
$env:HTTP_PROXY  = 'http://127.0.0.1:7897'
$env:HTTPS_PROXY = 'http://127.0.0.1:7897'

$version = '<version>'   # 例如 2.32x.x，从 https://github.com/actions/runner/releases 获取
$zip = "$env:TEMP\actions-runner-win-x64-$version.zip"
Invoke-WebRequest -Uri "https://github.com/actions/runner/releases/download/v$version/actions-runner-win-x64-$version.zip" -OutFile $zip

New-Item -ItemType Directory -Force -Path 'C:\actions-runner-geomine3d' | Out-Null
Expand-Archive -Path $zip -DestinationPath 'C:\actions-runner-geomine3d' -Force
cd C:\actions-runner-geomine3d
```

### 2.3 获取注册 token

在 GitHub 仓库页面：**Settings → Actions → Runners → New self-hosted runner** 复制注册 token；或使用 `gh` 命令：

```powershell
gh api -X POST repos/xinao-seven/GeoMine3D/actions/runners/registration-token --jq .token
```

- token 有效期约 **1 小时**，用后即失效；
- **绝不**写入仓库文件、issue、聊天记录或截图；仅在本机终端命令中使用。

### 2.4 配置 runner

在 `C:\actions-runner-geomine3d` 下执行（`<token>` 替换为上一步获取的值）：

```powershell
.\config.cmd --unattended `
  --url https://github.com/xinao-seven/GeoMine3D `
  --token <token> `
  --name geomine3d-deploy `
  --labels self-hosted,windows,x64,geomine3d-deploy `
  --work _work
```

- 若 runner 访问 GitHub 需要代理，可追加 `--proxy-url http://127.0.0.1:7897`，或在启动 runner 的命令行环境中设置 `HTTPS_PROXY` / `HTTP_PROXY`；runner 只需出站访问 GitHub；
- `--labels` 必须包含 `geomine3d-deploy`，工作流 `deploy` job 依赖 `[self-hosted, windows, x64, geomine3d-deploy]` 标签匹配（GitHub 默认带有 `self-hosted`、`Windows`、`X64`，标签匹配不区分大小写）。

### 2.5 启动方式（推荐计划任务，而不是系统服务）

先在同一用户会话中确认 Docker 可用并手动试运行：

```powershell
docker info
docker compose version
cd C:\actions-runner-geomine3d
.\run.cmd
```

确认 runner 在 GitHub **Settings → Actions → Runners** 中显示 **Idle / Online** 后，停止前台进程，改为登录启动的计划任务：

- 任务触发器：用户登录时（**At log on**），仅在该用户登录时运行（**Run only when user is logged on**），与 Docker Desktop 使用同一账户；
- 操作：运行 `C:\actions-runner-geomine3d\run.cmd`，起始于 `C:\actions-runner-geomine3d`；
- 设置：失败后按固定间隔（如 1 分钟）重启，最多重试几次。

`schtasks` 示例（按实际用户名与路径调整，建议随后在“任务计划程序”中核对设置）：

```powershell
schtasks /Create /TN "GeoMine3D GitHub Actions Runner" `
  /TR "cmd.exe /c \"C:\actions-runner-geomine3d\run.cmd\"" `
  /SC ONLOGON /RL LIMITED /F
```

> 首次配置只需运行一次 `config.cmd`（`run.cmd` 仅启动已配置的 runner）。如果要更换仓库或重新注册，先执行 `.\config.cmd remove --token <新 token>` 再重新 `config.cmd`。

### 2.6 配置仓库变量

在 GitHub 仓库 **Settings → Secrets and variables → Actions → Variables** 添加以下 variables（不是 secrets）：

| 变量 | 是否必需 | 说明 |
|---|---|---|
| `CD_ENABLED` | 启用 CD 时必需 | 设为 `true` 时允许 `deploy` job 运行；未设置或非 `true` 时 CI 仍运行，deploy 安全跳过 |
| `DEPLOY_REPO_DIR` | 启用 CD 时必需 | 部署机既有仓库 checkout 路径，例如 `D:\GeoMine3D` |
| `DEPLOY_PROXY` | 可选 | 仅当 runner 步骤访问 GitHub 需要代理时设置，例如 `http://127.0.0.1:7897`；会作为 `HTTP_PROXY` / `HTTPS_PROXY` 注入该步骤 |

命令行设置方式：

```powershell
gh variable set CD_ENABLED --repo xinao-seven/GeoMine3D --body true
gh variable set DEPLOY_REPO_DIR --repo xinao-seven/GeoMine3D --body 'D:\GeoMine3D'
gh variable set DEPLOY_PROXY --repo xinao-seven/GeoMine3D --body 'http://127.0.0.1:7897'   # 按需
gh variable list --repo xinao-seven/GeoMine3D
```

> `DEPLOY_REPO_DIR` 以部署机实际路径为准；该路径应是此前用 `start-docker.bat rebuild` 运行全栈的仓库 checkout，确保 `backend-java/.env` 已存在。建议先不设置 `CD_ENABLED`，把 workflow 与部署脚本推送到 `dev` 并确认 CI 通过、runner 已经 Online 后，再设置 `CD_ENABLED=true` 并手动触发一次部署。

## 3. 手动验证

### 通过工作流触发

```powershell
gh workflow run ci-cd.yml --ref dev
gh run list --workflow ci-cd.yml --limit 5
gh run watch <run-id>
```

也可以直接向 `dev` 推送一个提交，由 CI 自动门控后触发部署。

### 在部署机核对

```powershell
cd D:\GeoMine3D
git log -1 --oneline
type logs\ci-deploy.json
start-docker.bat status
```

并访问 `http://127.0.0.1/` 与 `http://127.0.0.1:18080/actuator/health/readiness` 确认服务正常。

## 4. 回滚与故障处理

### 代码回滚

在部署机仓库手动回退并重建：

```powershell
cd D:\GeoMine3D
git reset --hard <旧 SHA>
start-docker.bat rebuild
```

或把回滚提交推送到 `dev`，由 CI 通过后自动部署回旧版本（推荐，有测试门控）。

### 常见情况

| 情况 | 表现 | 处理 |
|---|---|---|
| 变量 `CD_ENABLED` 未设置/非 `true` | CI 正常执行，`deploy` 被跳过 | 配置变量后再手动触发或推送 |
| 未安装/未启动 runner 且 `CD_ENABLED=true` | `deploy` 作业排队等待，`backend`/`frontend` 仍正常执行与汇报 | 启动 runner 或临时将 `CD_ENABLED` 改为 `false`；可取消该 run 的 deploy job |
| `DEPLOY_REPO_DIR` 为空或路径错误 | `deploy` 步骤报明确错误 | 修正仓库变量，确认部署机路径存在 |
| 目标提交没有 `scripts/ci-deploy.ps1` | 步骤输出清晰的 fallback 错误 | 先推送包含该脚本的提交；或在部署机手动 `git reset --hard <sha>` + `start-docker.bat rebuild` |
| 重建失败或健康检查超时 | `deploy` 失败，日志附带最后 80 行输出、compose 状态/日志；`logs/ci-deploy.json` 中 `result=failed` | 按日志修复；`gh run rerun <run-id>` 重试或推送修复提交 |
| 部署机本地有未跟踪文件（`backend-java/.env` 等） | 不受影响 | workflow 仅 `reset --hard`，不执行 `git clean`；数据卷不删除 |
| 需要完全停用自动部署 | CI 仍继续做测试与构建 | 将 `CD_ENABLED` 设为 `false` 或删除该变量 |

### 安全与数据

- workflow 不保存任何 secret；部署机 `.env`、`.env.java.local`、数据库/MinIO 数据卷均保留在部署机本地；
- 注册 token 仅一次性使用，不写入仓库或日志；
- `scripts/ci-deploy.ps1` 与 workflow 中均无明文密码、token 或私钥。
