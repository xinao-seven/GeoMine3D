<#
.SYNOPSIS
  GeoMine3D 一键启动脚本（Windows 主项目根目录；PowerShell 5.1 / 7+）。

.DESCRIPTION
  主项目 E:\code\GeoMine3D 的统一入口：
    - start（默认）：检查 Docker 引擎 → 拉起 backend-java/docker-compose.yml 的
      MySQL/Redis/MinIO 并等待 healthy → 以 SERVER_PORT=18080 启动 Java 后端
      （已健康则跳过；jar 缺失时自动 mvn -DskipTests package）→ 后台启动前端
      dev:java（127.0.0.1:5185，日志写 logs/）→ 等待 18080 readiness 与 5185 页面 200。
    - stop：停止前端 5185、本项目的守护进程与后端 18080；默认保留 Docker 容器。
    - stop-all：在 stop 基础上额外停止 Docker 依赖容器（保留数据卷）。
    - restart：stop 后重新 start（已安装守护会恢复运行）。
    - status：输出 status-guard.ps1 的 JSON + 5185 页面检查 + 容器状态。
    - install-guard / uninstall-guard：调用 backend-java/scripts/delivery 下的守护脚本。
    - help：显示用法。

  脚本可重复执行、幂等；不包含任何明文密钥。密钥通过环境变量或未入库的
  backend-java/.env.guard.local 注入（见 backend-java/README.md 与 docs/v2-p7/RUNBOOK.md）。
#>
param(
    [Parameter(Position = 0)]
    [string]$Command = 'start',
    [switch]$StopBackend,
    [switch]$NoStart
)

$ErrorActionPreference = 'Stop'
if (Test-Path variable:PSNativeCommandUseErrorActionPreference) {
    $PSNativeCommandUseErrorActionPreference = $false
}

$ScriptDir = Split-Path -Parent $PSCommandPath
$Root = (Resolve-Path (Join-Path $ScriptDir '..')).Path
$FrontendDir = Join-Path $Root 'GeoMine3D'
$BackendDir = Join-Path $Root 'backend-java'
$DeliveryDir = Join-Path $BackendDir 'scripts\delivery'
$LogsDir = Join-Path $Root 'logs'

$BackendPort = 18080
$FrontendPort = 5185
$TaskName = 'GeoMine3D-Backend-Guard'
$BackendHealthUrl = "http://127.0.0.1:$BackendPort/actuator/health/readiness"
$FrontendUrl = "http://127.0.0.1:$FrontendPort/"
$script:StatusCode = 1

function Write-Info {
    param([string]$Message)
    Write-Host "[GeoMine3D] $Message"
}

function Write-WarnMsg {
    param([string]$Message)
    Write-Host "[GeoMine3D] 警告: $Message" -ForegroundColor Yellow
}

function Get-PowerShellExe {
    $winPs = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    if (Test-Path $winPs) { return $winPs }
    $cmd = Get-Command powershell.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $cmd = Get-Command pwsh -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return (Get-Process -Id $PID).Path
}

function Assert-ProjectLayout {
    foreach ($dir in @($FrontendDir, $BackendDir, $DeliveryDir)) {
        if (-not (Test-Path $dir)) { throw "缺少目录: $dir" }
    }
    foreach ($name in @('_common.ps1', 'start-backend.ps1', 'run-backend.ps1', 'install-guard.ps1', 'uninstall-guard.ps1', 'status-guard.ps1')) {
        $file = Join-Path $DeliveryDir $name
        if (-not (Test-Path $file)) { throw "缺少交付脚本: $file" }
    }
}

function Get-PortOwnerPid {
    param([int]$Port)
    try {
        $conn = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction Stop | Select-Object -First 1
        if ($conn) { return [int]$conn.OwningProcess }
    } catch { }
    return $null
}

function Get-ProcessCommandLine {
    param([int]$ProcessId)
    try {
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction Stop
        if ($proc) { return [string]$proc.CommandLine }
    } catch { }
    return $null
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

function Test-Http200 {
    param([string]$Url, [int]$TimeoutSec = 4)
    return ((Get-HttpStatus -Url $Url -TimeoutSec $TimeoutSec) -eq 200)
}

function Show-LogTail {
    param([string]$Path, [int]$Lines = 20)
    if (Test-Path $Path) {
        $tail = Get-Content -Path $Path -Tail $Lines -ErrorAction SilentlyContinue
        if ($tail) {
            Write-Host "[GeoMine3D] 日志末尾（$Path）："
            foreach ($line in $tail) { Write-Host "  $line" }
        }
    }
}

function Resolve-DockerExe {
    . (Join-Path $DeliveryDir '_common.ps1')
    return (Resolve-GeoMineDockerExe -ProjectRoot $BackendDir)
}

function Test-DockerEngine {
    param([string]$DockerExe)
    $ErrorActionPreference = 'Continue'
    & $DockerExe info *> $null
    if ($LASTEXITCODE -ne 0) {
        throw 'Docker 引擎不可用。请先启动 Docker Desktop，并确认 `docker info` 成功。'
    }
}

function Find-BackendJar {
    $target = Join-Path $BackendDir 'target'
    if (-not (Test-Path $target)) { return $null }
    $jar = Get-ChildItem -Path $target -Filter 'geomine3d-backend-*.jar' -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notmatch '\.(original|sources)$' } |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
    if ($jar) { return $jar.FullName }
    return $null
}

function Ensure-BackendJar {
    $jar = Find-BackendJar
    if ($jar) {
        Write-Info "复用已有后端 jar: $jar"
        return $jar
    }
    Write-Info '未找到 backend-java\target\geomine3d-backend-*.jar，执行 mvn -q -DskipTests package 构建...'
    $mvn = Get-Command mvn.cmd -ErrorAction SilentlyContinue
    if (-not $mvn) { $mvn = Get-Command mvn -ErrorAction SilentlyContinue }
    if (-not $mvn) {
        throw "找不到 mvn 且后端 jar 缺失。请安装 Maven 后执行: cd backend-java; mvn -DskipTests package"
    }
    Push-Location $BackendDir
    try {
        & $mvn.Source -q -DskipTests package
        $mvnExit = $LASTEXITCODE
    } finally {
        Pop-Location
    }
    if ($mvnExit -ne 0) { throw "Maven 构建失败（exit=$mvnExit）。请查看上方输出后重试。" }
    $jar = Find-BackendJar
    if (-not $jar) { throw 'Maven 构建完成但仍未找到 target\geomine3d-backend-*.jar。' }
    Write-Info "后端 jar 构建完成: $jar"
    return $jar
}

function Start-Frontend {
    $owner = Get-PortOwnerPid $FrontendPort
    if ($owner) {
        if (Test-Http200 -Url $FrontendUrl) {
            Write-Info "前端 $FrontendPort 已监听且 HTTP 200（PID $owner），复用现有实例。"
            return
        }
        $cmd = Get-ProcessCommandLine $owner
        throw "端口 $FrontendPort 已被 PID $owner 占用但页面检查未通过。可先执行 start.bat stop；当前进程: $cmd"
    }

    if (-not (Test-Path $FrontendDir)) { throw "找不到前端目录: $FrontendDir" }
    $npmEntry = Join-Path $FrontendDir 'node_modules'
    if (-not (Test-Path $npmEntry)) {
        Write-Info '未找到 GeoMine3D\node_modules，执行 npm install ...'
        $npmForInstall = Get-Command npm.cmd -ErrorAction SilentlyContinue
        if (-not $npmForInstall) { $npmForInstall = Get-Command npm -ErrorAction SilentlyContinue }
        if (-not $npmForInstall) { throw '找不到 npm，请先安装 Node.js 18+ 并加入 PATH。' }
        Push-Location $FrontendDir
        try {
            & $npmForInstall.Source install --no-audit --no-fund
            $installExit = $LASTEXITCODE
        } finally {
            Pop-Location
        }
        if ($installExit -ne 0) { throw "npm install 失败（exit=$installExit）。" }
    }

    $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (-not $npmCmd) { $npmCmd = Get-Command npm -ErrorAction SilentlyContinue }
    if (-not $npmCmd) { throw '找不到 npm，请先安装 Node.js 18+ 并加入 PATH。' }
    $npmExe = $npmCmd.Source

    if (-not (Test-Path $LogsDir)) { New-Item -ItemType Directory -Path $LogsDir | Out-Null }
    $outLog = Join-Path $LogsDir 'frontend-5185.log'
    $errLog = Join-Path $LogsDir 'frontend-5185.err.log'
    $pidFile = Join-Path $LogsDir 'frontend-5185.pid'

    $inner = '"' + $npmExe + '" run dev:java -- --host 127.0.0.1 --port ' + $FrontendPort + ' --strictPort'
    $argLine = '/d /s /c "' + $inner + '"'
    Write-Info "启动前端: npm run dev:java -- --host 127.0.0.1 --port $FrontendPort --strictPort"
    $proc = Start-Process -FilePath 'cmd.exe' -ArgumentList $argLine -WorkingDirectory $FrontendDir `
        -WindowStyle Hidden -PassThru -RedirectStandardOutput $outLog -RedirectStandardError $errLog
    Set-Content -Path $pidFile -Value ([string]$proc.Id) -Encoding ASCII

    $deadline = (Get-Date).AddSeconds(120)
    $ready = $false
    while ((Get-Date) -lt $deadline) {
        if (Test-Http200 -Url $FrontendUrl -TimeoutSec 3) { $ready = $true; break }
        $proc.Refresh()
        if ($proc.HasExited) { break }
        Start-Sleep -Milliseconds 800
    }
    if (-not $ready) {
        Show-LogTail -Path $errLog -Lines 20
        throw "前端 $FrontendPort 未在 120s 内就绪。请查看日志: $outLog 与 $errLog"
    }
    $newOwner = Get-PortOwnerPid $FrontendPort
    Write-Info "前端已就绪: $FrontendUrl（PID $newOwner，日志: $outLog）"
}

function Stop-Frontend {
    $pidFile = Join-Path $LogsDir 'frontend-5185.pid'
    $owner = Get-PortOwnerPid $FrontendPort
    $candidates = @()
    if ($owner) { $candidates += [int]$owner }
    if (Test-Path $pidFile) {
        $rawPid = Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($rawPid -and ([string]$rawPid).Trim() -match '^\d+$') {
            $p = [int]([string]$rawPid).Trim()
            if ($p -ne $PID) { $candidates += $p }
        }
    }
    $candidates = $candidates | Select-Object -Unique
    $stopped = $false
    foreach ($procId in $candidates) {
        $cmd = Get-ProcessCommandLine $procId
        if (-not $cmd) { continue }
        if ($cmd -match 'vite|dev:java|npm-cli\.js') {
            Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
            Write-Info "已停止前端进程 PID $procId"
            $stopped = $true
        } elseif ($owner -and $procId -eq [int]$owner) {
            Write-WarnMsg "端口 $FrontendPort 被非 Vite 进程 PID $procId 占用，未停止: $cmd"
        }
    }
    if (Test-Path $pidFile) { Remove-Item $pidFile -Force -ErrorAction SilentlyContinue }
    if ($owner) {
        $deadline = (Get-Date).AddSeconds(10)
        while ((Get-Date) -lt $deadline) {
            if (-not (Get-PortOwnerPid $FrontendPort)) { break }
            Start-Sleep -Milliseconds 500
        }
    }
    $remaining = Get-PortOwnerPid $FrontendPort
    if ($remaining) {
        throw "端口 $FrontendPort 仍被 PID $remaining 占用，请手动检查。"
    }
    if (-not $stopped) { Write-Info "前端 $FrontendPort 未运行。" }
}

function Stop-Guard {
    $stoppedAny = $false
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($task -and $task.State -eq 'Running') {
        try {
            Stop-ScheduledTask -TaskName $TaskName -ErrorAction Stop
            Write-Info "已停止守护计划任务运行实例: $TaskName"
            $stoppedAny = $true
        } catch {
            Write-WarnMsg "停止计划任务失败: $($_.Exception.Message)"
        }
    }

    $guardPidFile = Join-Path $BackendDir 'logs\backend-guard.pid'
    $guardPid = $null
    if (Test-Path $guardPidFile) {
        $raw = Get-Content $guardPidFile -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($raw -and ([string]$raw).Trim() -match '^\d+$') { $guardPid = [int]([string]$raw).Trim() }
    }

    $rootNorm = ($Root -replace '/', '\').TrimEnd('\')
    $procs = Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" -ErrorAction SilentlyContinue
    foreach ($p in $procs) {
        $cmd = [string]$p.CommandLine
        if (-not $cmd) { continue }
        if ($cmd -notmatch 'run-backend\.ps1') { continue }
        $cmdNorm = ($cmd -replace '/', '\')
        if ($cmdNorm -like "*$rootNorm*" -or ($guardPid -and [int]$p.ProcessId -eq $guardPid)) {
            Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction SilentlyContinue
            Write-Info "已停止守护进程 PID $($p.ProcessId)"
            $stoppedAny = $true
        }
    }
    if (Test-Path $guardPidFile) { Remove-Item $guardPidFile -Force -ErrorAction SilentlyContinue }
    if (-not $stoppedAny) { Write-Info '守护未运行（已安装的计划任务/配置保留）。' }
}

function Stop-Backend {
    $owner = Get-PortOwnerPid $BackendPort
    if (-not $owner) {
        Write-Info "后端 $BackendPort 未运行。"
        return
    }
    $cmd = Get-ProcessCommandLine $owner
    if (-not $cmd -or $cmd -notmatch 'geomine3d-backend') {
        throw "端口 $BackendPort 被非 GeoMine3D Java 进程 PID $owner 占用，未停止。进程命令行: $cmd"
    }
    Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue
    Write-Info "已停止后端进程 PID $owner"
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline) {
        if (-not (Get-PortOwnerPid $BackendPort)) { break }
        Start-Sleep -Milliseconds 500
    }
    $remaining = Get-PortOwnerPid $BackendPort
    if ($remaining) { throw "端口 $BackendPort 仍被 PID $remaining 占用，请手动检查。" }
}

function Stop-DockerContainers {
    $dockerExe = Resolve-DockerExe
    & {
        $ErrorActionPreference = 'Continue'
        & $dockerExe info *> $null
    }
    if ($LASTEXITCODE -ne 0) {
        Write-WarnMsg 'Docker 引擎不可用，容器无需停止。'
        return
    }
    $compose = Join-Path $BackendDir 'docker-compose.yml'
    Write-Info '停止 Docker 依赖容器（MySQL / Redis / MinIO，数据卷保留）...'
    & $dockerExe compose -f $compose stop
    if ($LASTEXITCODE -ne 0) { throw "docker compose stop 失败（exit=$LASTEXITCODE）。" }
    Write-Info 'Docker 依赖容器已停止（数据卷保留）。'
}

function Stop-Services {
    Assert-ProjectLayout
    Stop-Frontend
    Stop-Guard
    Stop-Backend
}

function Resume-GuardIfInstalled {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($task) {
        if ($task.State -eq 'Running') {
            Write-Info "守护计划任务 $TaskName 已在运行。"
            return
        }
        if ($task.State -eq 'Disabled') {
            Write-WarnMsg "守护计划任务 $TaskName 处于禁用状态，跳过恢复。"
            return
        }
        try {
            Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop
            Write-Info "已恢复守护计划任务 $TaskName（登录自启配置保持不变）。"
        } catch {
            Write-WarnMsg "恢复守护计划任务失败: $($_.Exception.Message)"
        }
        return
    }

    $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    $runVal = $null
    try {
        $prop = Get-ItemProperty -Path $runKey -Name $TaskName -ErrorAction Stop
        $runVal = $prop.$TaskName
    } catch { }
    if ($runVal) {
        $guardPidFile = Join-Path $BackendDir 'logs\backend-guard.pid'
        $alive = $false
        if (Test-Path $guardPidFile) {
            $raw = Get-Content $guardPidFile -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($raw -and ([string]$raw).Trim() -match '^\d+$') {
                $p = Get-Process -Id ([int]([string]$raw).Trim()) -ErrorAction SilentlyContinue
                if ($p) { $alive = $true }
            }
        }
        if (-not $alive) {
            $runScript = Join-Path $DeliveryDir 'run-backend.ps1'
            $psExe = Get-PowerShellExe
            $argStr = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runScript`""
            Start-Process -FilePath $psExe -ArgumentList $argStr -WorkingDirectory $BackendDir -WindowStyle Hidden | Out-Null
            Write-Info '已通过 HKCU Run 配置恢复守护进程。'
        }
    } else {
        Write-Info '未安装后台守护（可选执行 start.bat install-guard 安装登录自启守护）。'
    }
}

function Show-Banner {
    Write-Host ''
    Write-Host '============================================================'
    Write-Host '  GeoMine3D 已就绪'
    Write-Host "  前端入口:   http://127.0.0.1:$FrontendPort/"
    Write-Host "  演示项目:   http://127.0.0.1:$FrontendPort/workspace/7?version=7"
    Write-Host "  后端 API:   http://127.0.0.1:$BackendPort/ (readiness / liveness = UP)"
    Write-Host "  依赖容器:   geomine3d-java-mysql / redis / minio (healthy)"
    Write-Host "  日志:       $LogsDir\frontend-5185.log"
    Write-Host "              $BackendDir\logs\backend-stdout.log / backend-stderr.log"
    Write-Host "              $BackendDir\logs\backend-guard.log"
    Write-Host '  演示数据:   项目 7「锦界煤矿三维地质模型」，版本 7（活动）/ 版本 8（v2）'
    Write-Host '  常用命令:   start.bat status | stop | stop-all | restart | install-guard'
    Write-Host '============================================================'
    Write-Host ''
}

function Start-Services {
    Assert-ProjectLayout
    $psExe = Get-PowerShellExe
    Write-Info "主项目根目录: $Root"

    $dockerExe = Resolve-DockerExe
    Test-DockerEngine -DockerExe $dockerExe
    Ensure-BackendJar | Out-Null

    Write-Info "检查 Docker 依赖容器并拉起 Java 后端（端口 $BackendPort）..."
    $startBackendScript = Join-Path $DeliveryDir 'start-backend.ps1'
    & $psExe -NoProfile -ExecutionPolicy Bypass -File $startBackendScript -ProjectRoot $BackendDir -Port $BackendPort -TimeoutSec 180
    $backendExit = $LASTEXITCODE
    if ($backendExit -ne 0) {
        throw "Java 后端启动失败（exit=$backendExit）。请查看 $BackendDir\logs\backend-stderr.log 与 backend-guard.log。"
    }
    if (-not (Test-Http200 -Url $BackendHealthUrl -TimeoutSec 5)) {
        throw "后端 readiness 未返回 200: $BackendHealthUrl"
    }
    Write-Info "后端 readiness=UP: http://127.0.0.1:$BackendPort/actuator/health/readiness"

    Start-Frontend
    Resume-GuardIfInstalled
    Show-Banner
}

function Write-Usage {
    Write-Host @'
GeoMine3D 启动脚本（主项目根目录）

用法:
  start.bat [命令]            或  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start.ps1 [命令]

命令:
  start            默认。拉起 Docker 依赖 + Java 后端(18080) + 前端(5185)，并等待就绪
  stop             停止前端 5185、守护与后端 18080（保留 Docker 容器）
  stop-all         同 stop，并额外停止 Docker 依赖容器（保留数据卷）
  restart          先 stop 再 start（已安装的守护会恢复）
  status           输出守护/后端/容器/前端状态 JSON（后端或前端异常时退出码 1）
  install-guard    安装登录自启守护并立即启动（计划任务，失败回退 HKCU Run）
  uninstall-guard  卸载守护（默认保留运行中的后端；加 -StopBackend 一并停止后端）
  help             显示本帮助

示例:
  start.bat                    双击或直接执行即可启动
  start.bat status             查看状态
  start.bat stop               停止服务（保留容器）
  start.bat stop-all           连容器一起停止
  start.bat install-guard      安装并启动守护
'@
}

function Write-StatusReport {
    Assert-ProjectLayout
    $psExe = Get-PowerShellExe
    $statusScript = Join-Path $DeliveryDir 'status-guard.ps1'
    $raw = & {
        $ErrorActionPreference = 'Continue'
        & $psExe -NoProfile -ExecutionPolicy Bypass -File $statusScript -ProjectRoot $BackendDir -Port $BackendPort 2>$null
    }
    $guardExit = $LASTEXITCODE
    $text = ($raw | Out-String).Trim()
    if (-not $text) {
        $script:StatusCode = 1
        throw "status-guard.ps1 未返回状态 JSON（exit=$guardExit）。"
    }
    try {
        $report = $text | ConvertFrom-Json
    } catch {
        $script:StatusCode = 1
        throw "无法解析 status-guard.ps1 输出: $($_.Exception.Message)"
    }

    $feOwner = Get-PortOwnerPid $FrontendPort
    $feHttp = Get-HttpStatus -Url $FrontendUrl
    $feCmd = $null
    if ($feOwner) { $feCmd = Get-ProcessCommandLine $feOwner }
    $frontend = [ordered]@{
        url         = $FrontendUrl
        pid         = if ($feOwner) { [int]$feOwner } else { $null }
        httpStatus  = $feHttp
        healthy     = ($feHttp -eq 200)
        commandLine = $feCmd
        log         = (Join-Path $LogsDir 'frontend-5185.log')
        errorLog    = (Join-Path $LogsDir 'frontend-5185.err.log')
    }
    $report | Add-Member -NotePropertyName frontend -NotePropertyValue ([pscustomobject]$frontend) -Force
    $report | Add-Member -NotePropertyName mainProjectRoot -NotePropertyValue $Root -Force

    Write-Output ($report | ConvertTo-Json -Depth 10)
    $backendReady = $false
    try {
        if ($report.health -and $report.health.readiness -and $report.health.readiness.status -eq 'UP') { $backendReady = $true }
    } catch { }
    if ($backendReady -and $feHttp -eq 200) { $script:StatusCode = 0 } else { $script:StatusCode = 1 }
}

$cmdName = 'start'
if ($Command) { $cmdName = $Command.Trim().ToLowerInvariant() }

try {
    switch ($cmdName) {
        'start' {
            Start-Services
            exit 0
        }
        'stop' {
            Stop-Services
            exit 0
        }
        'stop-all' {
            Stop-Services
            Stop-DockerContainers
            exit 0
        }
        'restart' {
            Stop-Services
            Start-Services
            exit 0
        }
        'status' {
            Write-StatusReport
            exit $script:StatusCode
        }
        'install-guard' {
            Assert-ProjectLayout
            $psExe = Get-PowerShellExe
            $installScript = Join-Path $DeliveryDir 'install-guard.ps1'
            $installArgs = @('-ProjectRoot', $BackendDir, '-Port', [string]$BackendPort)
            if ($NoStart) { $installArgs += '-NoStart' }
            & $psExe -NoProfile -ExecutionPolicy Bypass -File $installScript @installArgs
            $rc = $LASTEXITCODE
            if ($rc -ne 0) { throw "install-guard.ps1 执行失败（exit=$rc）。" }
            Write-Info "守护配置目录: $BackendDir\logs\guard-config.json（仅含路径与端口，无密钥）"
            exit 0
        }
        'uninstall-guard' {
            Assert-ProjectLayout
            $psExe = Get-PowerShellExe
            $uninstallScript = Join-Path $DeliveryDir 'uninstall-guard.ps1'
            $uninstallArgs = @('-ProjectRoot', $BackendDir)
            if ($StopBackend) { $uninstallArgs += '-StopBackend' }
            & $psExe -NoProfile -ExecutionPolicy Bypass -File $uninstallScript @uninstallArgs
            $rc = $LASTEXITCODE
            if ($rc -ne 0) { throw "uninstall-guard.ps1 执行失败（exit=$rc）。" }
            exit 0
        }
        'help' {
            Write-Usage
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
    Write-Host '[GeoMine3D] 排障提示:' -ForegroundColor Yellow
    Write-Host '  - Docker 未运行: 先启动 Docker Desktop，再执行 docker ps 确认 geomine3d-java-{mysql,redis,minio} 为 healthy。'
    Write-Host "  - 后端未就绪: 查看 $BackendDir\logs\backend-stderr.log、backend-guard.log。"
    Write-Host "  - 前端异常: 查看 $LogsDir\frontend-5185.err.log。"
    Write-Host '  - 端口占用: Get-NetTCPConnection -State Listen -LocalPort 18080,5185 | Select-Object LocalPort,OwningProcess'
    Write-Host '  - 查看状态: start.bat status；完整说明见 README.md「快速开始」与 docs/v2-p7/RUNBOOK.md。'
    exit 1
}
