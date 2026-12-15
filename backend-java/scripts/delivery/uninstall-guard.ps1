<#
.SYNOPSIS
  卸载 GeoMine3D 后端守护（Windows 计划任务 / HKCU Run）。默认保留正在运行的 Java，仅停止守护循环。

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/uninstall-guard.ps1
  powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/uninstall-guard.ps1 -StopBackend
#>
param(
    [string]$ProjectRoot,
    [switch]$StopBackend
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot '_common.ps1')

$root = Get-GeoMineRoot -ProjectRoot $ProjectRoot
$taskName = 'GeoMine3D-Backend-Guard'
$logDir = Join-Path $root 'logs'

# 计划任务
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($task) {
    try { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue } catch {}
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "[uninstall] 已移除计划任务 $taskName"
} else {
    Write-Host "[uninstall] 未找到计划任务 $taskName"
}

# HKCU Run 启动项
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
try {
    if (Get-ItemProperty -Path $runKey -Name $taskName -ErrorAction SilentlyContinue) {
        Remove-ItemProperty -Path $runKey -Name $taskName -ErrorAction SilentlyContinue
        Write-Host "[uninstall] 已移除 HKCU Run 启动项 $taskName"
    }
} catch {}

# 守护进程
$guardPidFile = Join-Path $logDir 'backend-guard.pid'
if (Test-Path $guardPidFile) {
    $guardPid = (Get-Content $guardPidFile -ErrorAction SilentlyContinue | Select-Object -First 1).ToString().Trim()
    if ($guardPid -match '^\d+$') {
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$guardPid" -ErrorAction SilentlyContinue
        if ($proc -and $proc.CommandLine -match 'run-backend\.ps1') {
            Stop-Process -Id ([int]$guardPid) -Force -ErrorAction SilentlyContinue
            Write-Host "[uninstall] 已停止守护进程 pid=$guardPid"
        }
    }
    Remove-Item $guardPidFile -Force -ErrorAction SilentlyContinue
}

$modeFile = Join-Path $logDir 'guard-mode.txt'
if (Test-Path $modeFile) { Remove-Item $modeFile -Force -ErrorAction SilentlyContinue }

if ($StopBackend) {
    $config = Read-GuardConfig -ProjectRoot $root
    $port = if ($config -and $config.Port) { [int]$config.Port } else { 18080 }
    $owner = Get-GeoMinePortOwner -Port $port
    if ($owner) {
        Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue
        Write-Host "[uninstall] 已停止后端进程 pid=$owner (port=$port)"
    } else {
        Write-Host "[uninstall] 端口 $port 无后端进程"
    }
}
Write-Host '[uninstall] 完成（日志与 guard-config.json 保留，便于审计）'
exit 0
