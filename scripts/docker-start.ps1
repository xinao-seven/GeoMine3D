<#
.SYNOPSIS
  GeoMine3D 全 Docker 一键启动（数据库 / Redis / MinIO / Java 后端 / 前端 Nginx 全套容器）。

.DESCRIPTION
  等价于在 backend-java 目录执行：
    docker compose --profile app up -d --wait
  自动传入未入库的本地 env 文件（backend-java/.env），避免从仓库根目录执行时丢失
  VITE_JAVA_* 构建参数与 APP_PORT 配置。

  命令：
    up（默认）/ start / rebuild / down / restart / status / logs / seed / help

  seed 调用 tools/deploy/seed_demo_data.py 登记完整演示数据（项目/版本、v8 资源、
  3268 层段 SQL、巷道/工作面/配准、模拟沉陷场、示例书签），幂等可重复执行；
  附加参数原样传给 Python 脚本（如 --password、--skip-bookmark、--sql-only）。
#>
param(
    [Parameter(Position = 0)]
    [string]$Command = 'up',
    [switch]$Build,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$ExtraArgs
)

$ErrorActionPreference = 'Stop'
if (Test-Path variable:PSNativeCommandUseErrorActionPreference) {
    $PSNativeCommandUseErrorActionPreference = $false
}

$ScriptDir = Split-Path -Parent $PSCommandPath
$Root = (Resolve-Path (Join-Path $ScriptDir '..')).Path
$BackendDir = Join-Path $Root 'backend-java'
$ComposeFile = Join-Path $BackendDir 'docker-compose.yml'

function Write-Info { param([string]$Message) Write-Host "[GeoMine3D] $Message" }
function Write-WarnMsg { param([string]$Message) Write-Host "[GeoMine3D] 警告: $Message" -ForegroundColor Yellow }

function Resolve-DockerExe {
    $cmd = Get-Command docker -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $fallback = 'C:\Program Files\Docker\Docker\resources\bin\docker.exe'
    if (Test-Path $fallback) { return $fallback }
    throw '找不到 docker 命令。请先安装并启动 Docker Desktop。'
}

function Assert-DockerEngine {
    param([string]$DockerExe)
    & $DockerExe info *> $null
    if ($LASTEXITCODE -ne 0) {
        throw 'Docker 引擎不可用。请先启动 Docker Desktop，并确认 docker info 成功。'
    }
}

function Resolve-EnvFile {
    $backendEnv = Join-Path $BackendDir '.env'
    $rootEnv = Join-Path $Root '.env'
    if (Test-Path $backendEnv) { return $backendEnv }
    if (Test-Path $rootEnv) { return $rootEnv }

    $javaLocal = Join-Path $Root 'GeoMine3D\.env.java.local'
    if (Test-Path $javaLocal) {
        Copy-Item -LiteralPath $javaLocal -Destination $backendEnv
        Add-Content -Path $backendEnv -Value "`n# 由 start-docker 脚本从 GeoMine3D/.env.java.local 生成`nAPP_PORT=18080`nWEB_PORT=80" -Encoding UTF8
        Write-Info "已根据 GeoMine3D/.env.java.local 生成本地配置: $backendEnv（未入库）"
        return $backendEnv
    }

    $template = Join-Path $BackendDir '.env.docker.example'
    if (Test-Path $template) {
        Copy-Item -LiteralPath $template -Destination $backendEnv
        Write-WarnMsg "已复制模板到 $backendEnv，请填入 VITE_JAVA_PASSWORD / ADMIN_PASSWORD 后重试。"
        return $backendEnv
    }
    throw "缺少本地配置文件: $backendEnv。请参考 backend-java/.env.docker.example 创建。"
}

function Read-EnvMap {
    param([string]$Path)
    $map = @{}
    if (-not (Test-Path $Path)) { return $map }
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8 -ErrorAction SilentlyContinue) {
        $text = $line.Trim()
        if (-not $text -or $text.StartsWith('#')) { continue }
        $idx = $text.IndexOf('=')
        if ($idx -lt 1) { continue }
        $key = $text.Substring(0, $idx).Trim()
        $value = $text.Substring($idx + 1).Trim().Trim('"').Trim("'")
        $map[$key] = $value
    }
    return $map
}

function Get-HttpStatus {
    param([string]$Url, [int]$TimeoutSec = 4)
    try {
        $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec $TimeoutSec -ErrorAction Stop
        return [int]$resp.StatusCode
    } catch {
        try {
            if ($_.Exception.Response -and $_.Exception.Response.StatusCode) {
                return [int]$_.Exception.Response.StatusCode
            }
        } catch { }
        return 0
    }
}

function Get-LanIps {
    $ips = @()
    try {
        $ips = Get-NetIPConfiguration |
            Where-Object { $_.IPv4DefaultGateway -ne $null } |
            ForEach-Object { $_.IPv4Address.IPAddress } |
            Where-Object { $_ -and $_ -notmatch '^(127\.|169\.254\.)' } |
            Select-Object -Unique
    } catch { }
    return $ips
}

function Get-Ports {
    param([hashtable]$EnvMap)
    $webPort = if ($EnvMap.ContainsKey('WEB_PORT') -and $EnvMap['WEB_PORT']) { $EnvMap['WEB_PORT'] } else { '80' }
    $appPort = if ($EnvMap.ContainsKey('APP_PORT') -and $EnvMap['APP_PORT']) { $EnvMap['APP_PORT'] } else { '8080' }
    return @{ WebPort = $webPort; AppPort = $appPort }
}

function Get-WebUrl {
    param([string]$WebPort)
    if ($WebPort -eq '80') { return 'http://127.0.0.1/' }
    return "http://127.0.0.1:$WebPort/"
}

function Invoke-Compose {
    param([string[]]$ComposeArgs)
    & $script:DockerExe compose -f $ComposeFile --env-file $script:EnvFile --profile app @ComposeArgs
    if ($LASTEXITCODE -ne 0) { throw "docker compose 失败（exit=$LASTEXITCODE）" }
}

function Show-Banner {
    param([hashtable]$EnvMap)
    $ports = Get-Ports -EnvMap $EnvMap
    $webUrl = Get-WebUrl -WebPort $ports.WebPort
    $lanIps = @(Get-LanIps)
    Write-Host ''
    Write-Host '============================================================'
    Write-Host '  GeoMine3D 全 Docker 已就绪'
    Write-Host "  前端入口:   $webUrl"
    Write-Host '  演示项目:   http://127.0.0.1/workspace/7?version=7'
    foreach ($ip in $lanIps) {
        if ($ports.WebPort -eq '80') {
            Write-Host "  局域网访问: http://${ip}/"
        } else {
            Write-Host "  局域网访问: http://${ip}:$($ports.WebPort)/"
        }
    }
    Write-Host "  Java API:   http://127.0.0.1:$($ports.AppPort)/ (经前端 /java-api 代理)"
    Write-Host '  容器:       geomine3d-java-{mysql,redis,minio,app,web}'
    Write-Host '  常用命令:   start-docker.bat seed | status | rebuild | down | logs'
    Write-Host '  首次部署:   start-docker.bat seed 登记完整演示数据（幂等）'
    Write-Host '============================================================'
    Write-Host ''
}

function Invoke-Up {
    param([hashtable]$EnvMap, [bool]$Rebuild)
    $composeArgs = @('up', '-d', '--wait')
    if ($Rebuild) { $composeArgs += '--build' }
    Write-Info "执行: docker compose -f backend-java/docker-compose.yml --env-file $([IO.Path]::GetFileName($script:EnvFile)) --profile app $($composeArgs -join ' ')"
    Invoke-Compose -ComposeArgs $composeArgs
    $ports = Get-Ports -EnvMap $EnvMap
    $webUrl = Get-WebUrl -WebPort $ports.WebPort
    $webStatus = Get-HttpStatus -Url $webUrl
    if ($webStatus -ne 200) { throw "前端 $webUrl 返回 $webStatus（预期 200）。请执行 start-docker.bat logs 查看日志。" }
    $healthUrl = "http://127.0.0.1:$($ports.AppPort)/actuator/health/readiness"
    $appStatus = Get-HttpStatus -Url $healthUrl
    if ($appStatus -ne 200) { Write-WarnMsg "Java 健康探针 $healthUrl 返回 $appStatus（经前端 /java-api 代理仍可用）。" }
    Show-Banner -EnvMap $EnvMap
}

function Resolve-PythonExe {
    if ($env:PYTHON -and (Test-Path -LiteralPath $env:PYTHON)) { return $env:PYTHON }
    $cmd = Get-Command python -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $cmd = Get-Command python3 -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    throw ('找不到 python 命令。请安装 Python 3 并加入 PATH 后重试，或手动执行: ' +
        'python tools/deploy/seed_demo_data.py --base-url http://127.0.0.1:<APP_PORT>/api/v1')
}

function Invoke-Seed {
    param([hashtable]$EnvMap, [string[]]$SeedArgs)
    $pythonExe = Resolve-PythonExe
    $seedScript = Join-Path $Root 'tools\deploy\seed_demo_data.py'
    if (-not (Test-Path -LiteralPath $seedScript)) {
        throw "找不到部署种子脚本: $seedScript"
    }
    $ports = Get-Ports -EnvMap $EnvMap
    $baseUrl = "http://127.0.0.1:$($ports.AppPort)/api/v1"
    $arguments = @($seedScript, '--base-url', $baseUrl)
    if ($SeedArgs) { $arguments += $SeedArgs }

    # 默认管理员密码从 .env 读取（ADMIN_PASSWORD 优先，其次 VITE_JAVA_PASSWORD）；
    # 命令行附加的 --password 会覆盖它。
    $seedPassword = ''
    if ($EnvMap.ContainsKey('ADMIN_PASSWORD') -and $EnvMap['ADMIN_PASSWORD']) {
        $seedPassword = $EnvMap['ADMIN_PASSWORD']
    } elseif ($EnvMap.ContainsKey('VITE_JAVA_PASSWORD') -and $EnvMap['VITE_JAVA_PASSWORD']) {
        $seedPassword = $EnvMap['VITE_JAVA_PASSWORD']
    }
    $previousPassword = $env:DEMO_ADMIN_PASSWORD
    if ($seedPassword) { $env:DEMO_ADMIN_PASSWORD = $seedPassword }
    try {
        Write-Info "执行部署数据种子: $pythonExe $($arguments -join ' ')"
        & $pythonExe @arguments
        if ($LASTEXITCODE -ne 0) {
            throw "部署数据种子失败（exit=$LASTEXITCODE）。请检查上方错误；可用 start-docker.bat seed --sql-only 查看 SQL。"
        }
    } finally {
        if ($null -eq $previousPassword) {
            Remove-Item Env:DEMO_ADMIN_PASSWORD -ErrorAction SilentlyContinue
        } else {
            $env:DEMO_ADMIN_PASSWORD = $previousPassword
        }
    }
}

function Write-Usage {
    Write-Host @'
GeoMine3D 全 Docker 一键启动（仓库根目录）

用法:
  start-docker.bat [命令]   （PowerShell: scripts\start-docker.ps1 [命令]）

命令:
  up / start    默认。构建（如缺失）并启动 mysql/redis/minio/app/web，等待全部 healthy
  seed          登记完整部署数据（tools/deploy/seed_demo_data.py，幂等）：
                12-04 正式包 + v8 资源包 + 182 孔/3268 层段 + 巷道/工作面/配准
                + 模拟沉陷场 + 示例书签；后接的参数原样传给脚本，如
                start-docker.bat seed --skip-bookmark
                start-docker.bat seed --sql-only > borehole_seed.sql
  rebuild       强制重新构建前端（及后端）镜像后启动；更新了前端代码/环境变量时使用
  down          停止并删除本地容器（保留 MySQL/MinIO 数据卷）
  restart       先 down 再 up（保留数据卷）
  status        输出容器状态并检查前端 / 后端探针
  logs          跟踪 web 与 app 日志
  help          显示本帮助

等价 Compose 命令（在 backend-java 目录下，自动读取 backend-java/.env）:
  docker compose --profile app up -d --wait
  或在仓库根目录:
  docker compose -f backend-java/docker-compose.yml --env-file backend-java/.env --profile app up -d --wait

本地配置: backend-java/.env（未入库；模板见 backend-java/.env.docker.example）。
'@
}

function Invoke-Status {
    param([hashtable]$EnvMap)
    Invoke-Compose -ComposeArgs @('ps')
    $ports = Get-Ports -EnvMap $EnvMap
    $webUrl = Get-WebUrl -WebPort $ports.WebPort
    $healthUrl = "http://127.0.0.1:$($ports.AppPort)/actuator/health/readiness"
    Write-Info "前端 $webUrl -> HTTP $(Get-HttpStatus -Url $webUrl)"
    Write-Info "后端 $healthUrl -> HTTP $(Get-HttpStatus -Url $healthUrl)"
}

if (-not (Test-Path $ComposeFile)) { throw "找不到 compose 文件: $ComposeFile" }

$cmdName = if ($Command) { $Command.Trim().ToLowerInvariant() } else { 'up' }

try {
    if ($cmdName -eq 'help' -or $cmdName -eq '-h' -or $cmdName -eq '--help') {
        Write-Usage
        exit 0
    }

    $script:DockerExe = Resolve-DockerExe
    Assert-DockerEngine -DockerExe $script:DockerExe

    if ($cmdName -eq 'down') {
        $script:EnvFile = Resolve-EnvFile
        Invoke-Compose -ComposeArgs @('down', '--remove-orphans')
        Write-Info '容器已停止（数据卷保留）。'
        exit 0
    }

    $script:EnvFile = Resolve-EnvFile
    $envMap = Read-EnvMap -Path $script:EnvFile

    switch ($cmdName) {
        'up' { Invoke-Up -EnvMap $envMap -Rebuild:$Build.IsPresent; exit 0 }
        'start' { Invoke-Up -EnvMap $envMap -Rebuild:$Build.IsPresent; exit 0 }
        'seed' { Invoke-Seed -EnvMap $envMap -SeedArgs $ExtraArgs; exit 0 }
        'rebuild' { Invoke-Up -EnvMap $envMap -Rebuild:$true; exit 0 }
        'restart' {
            Invoke-Compose -ComposeArgs @('down', '--remove-orphans')
            Invoke-Up -EnvMap $envMap -Rebuild:$Build.IsPresent
            exit 0
        }
        'status' { Invoke-Status -EnvMap $envMap; exit 0 }
        'logs' {
            Invoke-Compose -ComposeArgs @('logs', '-f', '--tail=100', 'web', 'app')
            exit 0
        }
        default {
            Write-Host "[GeoMine3D] 未知命令: $Command" -ForegroundColor Red
            Write-Usage
            exit 2
        }
    }
} catch {
    Write-Host "[GeoMine3D] 错误: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host '[GeoMine3D] 排障: 先确认 Docker Desktop 已启动；配置见 backend-java/.env（模板 .env.docker.example）；日志: start-docker.bat logs。' -ForegroundColor Yellow
    exit 1
}
