<#
.SYNOPSIS
  安装 GeoMine3D 后端开机/登录守护（Windows 计划任务；无权限时回退到当前用户 Run 启动项）。

.DESCRIPTION
  - 写入 backend-java/logs/guard-config.json：仅保存 java/docker 绝对路径、项目根与端口，不写密钥；
  - 注册计划任务 GeoMine3D-Backend-Guard：当前用户登录时启动 run-backend.ps1，
    任务不设超时，守护循环在 Java 退出时自动拉起；
  - 若计划任务注册失败（非管理员等），退化为 HKCU Run 启动项，效果等价；
  - 安装后立即启动守护并做一次健康校验。

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/install-guard.ps1
#>
param(
    [string]$ProjectRoot,
    [int]$Port = 18080,
    [string]$JavaExe,
    [string]$DockerExe,
    [string]$Jar,
    [switch]$NoStart
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_common.ps1')

$root = Get-GeoMineRoot -ProjectRoot $ProjectRoot
$logDir = Join-Path $root 'logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
$taskName = 'GeoMine3D-Backend-Guard'
$runScript = (Resolve-Path (Join-Path $PSScriptRoot 'run-backend.ps1')).Path

$javaPath = Resolve-GeoMineJavaExe -ProjectRoot $root -Explicit $JavaExe
$dockerPath = Resolve-GeoMineDockerExe -ProjectRoot $root -Explicit $DockerExe
$jarPath = Resolve-GeoMineJar -ProjectRoot $root -Explicit $Jar

$config = [ordered]@{
    ProjectRoot = $root
    Port        = $Port
    JavaExe     = $javaPath
    DockerExe   = $dockerPath
    Jar         = $jarPath
    RunScript   = $runScript
    InstalledAt = (Get-Date).ToString('o')
    InstalledBy = "$env:USERDOMAIN\$env:USERNAME"
}
# 仅路径与端口，不含任何密码/令牌
Set-Content -Path (Join-Path $logDir 'guard-config.json') `
    -Value ($config | ConvertTo-Json -Depth 4) -Encoding UTF8

$user = "$env:USERDOMAIN\$env:USERNAME"
$arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runScript`""
$mode = $null

# 1) 首选 Windows 计划任务：登录触发，守护循环常驻
try {
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    $settings = New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit ([TimeSpan]::Zero) `
        -MultipleInstances IgnoreNew `
        -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
        -StartWhenAvailable
    $principal = $null
    try {
        $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
        Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
            -Settings $settings -Principal $principal -Force | Out-Null
    } catch {
        $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
        Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
            -Settings $settings -Principal $principal -Force | Out-Null
    }
    $mode = 'scheduled-task'
    Write-Host "[install] 已注册计划任务 $taskName（登录触发，用户 $user）"
} catch {
    Write-Warning "[install] 计划任务注册失败，回退到当前用户 Run 启动项：$($_.Exception.Message)"
    $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    if (-not (Test-Path $runKey)) { New-Item -Path $runKey -Force | Out-Null }
    Set-ItemProperty -Path $runKey -Name $taskName -Value "powershell.exe $arguments"
    $mode = 'hkcu-run'
    Write-Host "[install] 已写入 HKCU Run 启动项 $taskName"
}

$modeFile = Join-Path $logDir 'guard-mode.txt'
Set-Content -Path $modeFile -Value $mode -Encoding ASCII

# 2) 立即启动守护（后台隐藏）
if (-not $NoStart) {
    if ($mode -eq 'scheduled-task') {
        Start-ScheduledTask -TaskName $taskName
        Write-Host "[install] 已启动计划任务"
    } else {
        Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments.Split(' ') `
            -WorkingDirectory $root -WindowStyle Hidden | Out-Null
        Write-Host "[install] 已启动守护进程"
    }
    $ready = $false
    for ($i = 0; $i -lt 90; $i++) {
        if (Test-GeoMineHealth -Port $Port -Probe readiness) { $ready = $true; break }
        Start-Sleep -Seconds 2
    }
    if ($ready) {
        Write-Host "[install] readiness=UP (port=$Port)"
    } else {
        Write-Warning "[install] 90s 内 readiness 未就绪，查看 logs/backend-guard.log"
    }
}
Write-Host "[install] mode=$mode config=$logDir\guard-config.json"
