<#
.SYNOPSIS
  后端守护循环：单实例运行；Java 进程退出或健康检查持续失败时自动拉起，并保持 Docker 依赖在线。

.DESCRIPTION
  - 由 Windows 计划任务（登录触发）或 start-backend.ps1 的等价方式启动；
  - 若 18080 上已存在外部启动且健康的 Java，则先只监控，待其退出后接管拉起；
  - 每轮校验依赖容器并按需 docker compose up -d；
  - 配置（java/docker 绝对路径、项目根、端口）从 logs/guard-config.json 读取，
    由 install-guard.ps1 写入；不含任何密钥。

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/run-backend.ps1
#>
param(
    [string]$ProjectRoot,
    [int]$Port = 0,
    [string]$JavaExe,
    [string]$DockerExe,
    [string]$Jar,
    [switch]$SkipDocker,
    [int]$FirstBootDelaySec = 0
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot '_common.ps1')

$root = Get-GeoMineRoot -ProjectRoot $ProjectRoot
$config = Read-GuardConfig -ProjectRoot $root
if ($Port -le 0) { $Port = if ($config -and $config.Port) { [int]$config.Port } else { 18080 } }
$logDir = Join-Path $root 'logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
$guardLog = Join-Path $logDir 'backend-guard.log'
$guardPidFile = Join-Path $logDir 'backend-guard.pid'

function Write-GuardLog {
    param([string]$Message)
    $line = "[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $Message
    Write-Host $line
    Add-Content -Path $guardLog -Value $line -Encoding UTF8
}

# 单实例互斥（进程退出自动释放）
$mutex = New-Object System.Threading.Mutex($false, 'Local\GeoMine3D-Backend-Guard')
$hasLock = $false
try { $hasLock = $mutex.WaitOne(0, $false) } catch [System.Threading.AbandonedMutexException] { $hasLock = $true }
if (-not $hasLock) {
    Write-GuardLog '已有守护实例在运行，本次退出。'
    exit 0
}
Set-Content -Path $guardPidFile -Value ([string]$PID) -Encoding ASCII

try {
    $javaPath = Resolve-GeoMineJavaExe -ProjectRoot $root -Explicit $JavaExe
    $jarPath = Resolve-GeoMineJar -ProjectRoot $root -Explicit $Jar
    $dockerPath = $null
    if (-not $SkipDocker) { $dockerPath = Resolve-GeoMineDockerExe -ProjectRoot $root -Explicit $DockerExe }
    Write-GuardLog "守护启动 pid=$PID port=$Port java=$javaPath jar=$jarPath"
    if ($FirstBootDelaySec -gt 0) { Start-Sleep -Seconds $FirstBootDelaySec }

    $child = $null
    $lastDepsCheck = [DateTime]::MinValue
    while ($true) {
        # 1) 依赖容器健康（每 60s 至少校验一次）
        if (-not $SkipDocker -and ((Get-Date) - $lastDepsCheck).TotalSeconds -ge 60) {
            try {
                Ensure-GeoMineDependencies -ProjectRoot $root -DockerExe $dockerPath -TimeoutSec 120
            } catch {
                Write-GuardLog "依赖校验失败（将重试）：$($_.Exception.Message)"
            }
            $lastDepsCheck = Get-Date
        }

        # 2) 托管进程存活 + 健康
        if ($child) {
            $child.Refresh()
            if ($child.HasExited) {
                Write-GuardLog "Java 进程 pid=$($child.Id) 已退出（exit=$($child.ExitCode)），准备重新拉起。"
                $child = $null
            } else {
                if (-not (Test-GeoMineHealth -Port $Port -Probe readiness)) {
                    Write-GuardLog "健康检查失败，连续复核中（pid=$($child.Id)）。"
                    $failCount = 0
                    for ($i = 0; $i -lt 3; $i++) {
                        Start-Sleep -Seconds 3
                        if (Test-GeoMineHealth -Port $Port -Probe readiness) { $failCount = 0; break }
                        $failCount++
                    }
                    if ($failCount -ge 3) {
                        Write-GuardLog "健康检查连续失败，重启 Java 进程 pid=$($child.Id)。"
                        try { Stop-Process -Id $child.Id -Force -ErrorAction SilentlyContinue } catch {}
                        $child = $null
                    }
                }
                Start-Sleep -Seconds 5
                continue
            }
        }

        # 3) 无托管进程：若端口上已有外部健康 Java，则等待接管；否则拉起。
        if (Test-GeoMineHealth -Port $Port -Probe readiness) {
            Start-Sleep -Seconds 5
            continue
        }
        $owner = Get-GeoMinePortOwner -Port $Port
        if ($owner) {
            Write-GuardLog "端口 $Port 被 PID $owner 占用但未就绪，等待 5s 复核。"
            Start-Sleep -Seconds 5
            continue
        }
        try {
            $child = Start-GeoMineJava -ProjectRoot $root -JavaExe $javaPath -Jar $jarPath -Port $Port
            Write-GuardLog "已拉起 Java pid=$($child.Id)"
            if (Wait-GeoMineHealth -Port $Port -TimeoutSec 180) {
                Write-GuardLog "readiness=UP"
            } else {
                Write-GuardLog "180s 内 readiness 未就绪，将重启。"
                try { Stop-Process -Id $child.Id -Force -ErrorAction SilentlyContinue } catch {}
                $child = $null
            }
        } catch {
            Write-GuardLog "拉起 Java 失败：$($_.Exception.Message)"
            Start-Sleep -Seconds 5
        }
    }
} finally {
    try { $mutex.ReleaseMutex() } catch {}
    try { $mutex.Dispose() } catch {}
}
