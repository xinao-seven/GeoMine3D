<#
.SYNOPSIS
  查看 GeoMine3D 后端守护与健康状态（计划任务/HKCU 启动项、守护进程、Java 进程、readiness/liveness、Docker 容器）。

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/status-guard.ps1
#>
param(
    [string]$ProjectRoot,
    [int]$Port = 0
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot '_common.ps1')

$root = Get-GeoMineRoot -ProjectRoot $ProjectRoot
$config = Read-GuardConfig -ProjectRoot $root
if ($Port -le 0) { $Port = if ($config -and $config.Port) { [int]$config.Port } else { 18080 } }
$logDir = Join-Path $root 'logs'
$taskName = 'GeoMine3D-Backend-Guard'

$report = [ordered]@{
    checkedAt   = (Get-Date).ToString('o')
    projectRoot = $root
    port        = $Port
    config      = $config
    mode        = if (Test-Path (Join-Path $logDir 'guard-mode.txt')) { (Get-Content (Join-Path $logDir 'guard-mode.txt') -Raw).Trim() } else { $null }
    scheduledTask = $null
    runKey      = $false
    guard       = $null
    backend     = $null
    health      = $null
    docker      = @()
}

$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($task) {
    $info = $task | Get-ScheduledTaskInfo -ErrorAction SilentlyContinue
    $report.scheduledTask = [ordered]@{
        state = [string]$task.State
        lastRunTime = if ($info) { $info.LastRunTime } else { $null }
        lastTaskResult = if ($info) { $info.LastTaskResult } else { $null }
    }
}
try {
    $prop = Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name $taskName -ErrorAction Stop
    $report.runKey = [bool]$prop
} catch {}

$guardPidFile = Join-Path $logDir 'backend-guard.pid'
if (Test-Path $guardPidFile) {
    $guardPid = (Get-Content $guardPidFile -ErrorAction SilentlyContinue | Select-Object -First 1).ToString().Trim()
    if ($guardPid -match '^\d+$') {
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$guardPid" -ErrorAction SilentlyContinue
        if ($proc) {
            $report.guard = [ordered]@{
                pid = [int]$guardPid
                commandLine = $proc.CommandLine
                startedAt = $proc.CreationDate
            }
        }
    }
}

$owner = Get-GeoMinePortOwner -Port $Port
if ($owner) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$owner" -ErrorAction SilentlyContinue
    $report.backend = [ordered]@{
        pid = [int]$owner
        name = if ($proc) { $proc.Name } else { $null }
        commandLine = if ($proc) { $proc.CommandLine } else { $null }
        startedAt = if ($proc) { $proc.CreationDate } else { $null }
    }
}

$health = Get-GeoMineHealth -Port $Port
$report.health = $health

try {
    $dockerExe = Resolve-GeoMineDockerExe -ProjectRoot $root
    foreach ($name in Get-GeoMineDockerContainerNames) {
        $status = (& $dockerExe inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' $name 2>$null)
        $report.docker += [ordered]@{ name = $name; status = ($status | Select-Object -First 1) }
    }
} catch {
    $report.docker += [ordered]@{ name = '*'; status = "docker unavailable: $($_.Exception.Message)" }
}

$report | ConvertTo-Json -Depth 8
$ready = $health.readiness -and $health.readiness.status -eq 'UP'
if ($ready) { exit 0 } else { exit 1 }
