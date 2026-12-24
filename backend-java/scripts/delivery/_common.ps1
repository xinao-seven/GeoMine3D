# GeoMine3D 交付后端公共函数（PowerShell 5+ / 7+）
# 只做路径解析、Docker 校验、Java 进程启动与健康检查；不写入任何明文密钥。
# 需要覆盖密钥时，在启动前设置环境变量（JWT_SECRET / ADMIN_PASSWORD 等），
# 或使用本地未入库文件 backend-java\.env.guard.local（KEY=VALUE，gitignore *.local）。

Set-StrictMode -Version Latest

function Get-GeoMineRoot {
    param([string]$ProjectRoot)
    if ($ProjectRoot) { return (Resolve-Path $ProjectRoot).Path }
    return (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
}

function Read-GuardConfig {
    param([string]$ProjectRoot)
    $configPath = Join-Path $ProjectRoot 'logs\guard-config.json'
    if (Test-Path $configPath) {
        try { return (Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json) } catch { return $null }
    }
    return $null
}

function Resolve-GeoMineSetting {
    param([string]$Explicit, [string]$EnvName, [string]$ConfigValue, [string]$Fallback)
    if ($Explicit) { return $Explicit }
    if ($EnvName -and $env:GEOMINE_JAVA_EXE -and $EnvName -eq 'java') { return $env:GEOMINE_JAVA_EXE }
    if ($ConfigValue) { return $ConfigValue }
    if ($EnvName -and $EnvName -eq 'docker') {
        $cmd = Get-Command docker -ErrorAction SilentlyContinue
        if ($cmd) { return $cmd.Source }
    }
    if ($Fallback) { return $Fallback }
    return $null
}

function Resolve-GeoMineJavaExe {
    param([string]$ProjectRoot, [string]$Explicit)
    $config = Read-GuardConfig $ProjectRoot
    $cfgJava = if ($config) { $config.JavaExe } else { $null }
    if ($Explicit) { return $Explicit }
    if ($env:GEOMINE_JAVA_EXE) { return $env:GEOMINE_JAVA_EXE }
    if ($cfgJava -and (Test-Path $cfgJava)) { return $cfgJava }
    if ($env:JAVA_HOME) {
        $candidate = Join-Path $env:JAVA_HOME 'bin\java.exe'
        if (Test-Path $candidate) { return $candidate }
    }
    $cmd = Get-Command java -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    throw '找不到 java.exe：请设置 JAVA_HOME / GEOMINE_JAVA_EXE 或 -JavaExe。'
}

function Resolve-GeoMineDockerExe {
    param([string]$ProjectRoot, [string]$Explicit)
    $config = Read-GuardConfig $ProjectRoot
    $cfg = if ($config) { $config.DockerExe } else { $null }
    if ($Explicit) { return $Explicit }
    if ($env:GEOMINE_DOCKER_EXE) { return $env:GEOMINE_DOCKER_EXE }
    if ($cfg -and (Test-Path $cfg)) { return $cfg }
    $cmd = Get-Command docker -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($candidate in @(
        'C:\Program Files\Docker\Docker\resources\bin\docker.exe',
        'C:\ProgramData\DockerDesktop\version-bin\docker.exe'
    )) {
        if (Test-Path $candidate) { return $candidate }
    }
    throw '找不到 docker.exe：请确认 Docker Desktop 已安装并加入 PATH。'
}

function Resolve-GeoMineJar {
    param([string]$ProjectRoot, [string]$Explicit)
    if ($Explicit -and (Test-Path $Explicit)) { return (Resolve-Path $Explicit).Path }
    $target = Join-Path $ProjectRoot 'target'
    if (Test-Path $target) {
        $jar = Get-ChildItem $target -Filter 'geomine3d-backend-*.jar' -File |
            Where-Object { $_.Name -notmatch '\.(original|sources)$' } |
            Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if ($jar) { return $jar.FullName }
    }
    throw "找不到后端 jar（$target\geomine3d-backend-*.jar）：请先在 backend-java 执行 mvn -DskipTests package。"
}

function Import-GeoMineLocalEnv {
    param([string]$ProjectRoot)
    # 允许运维把密钥放在未入库的 .env.guard.local；已有环境变量优先，不覆盖。
    $local = Join-Path $ProjectRoot '.env.guard.local'
    if (-not (Test-Path $local)) { return }
    foreach ($line in Get-Content $local -Encoding UTF8) {
        $trim = $line.Trim()
        if (-not $trim -or $trim.StartsWith('#') -or -not $trim.Contains('=')) { continue }
        $idx = $trim.IndexOf('=')
        $key = $trim.Substring(0, $idx).Trim()
        $value = $trim.Substring($idx + 1).Trim()
        if ($key -and -not [Environment]::GetEnvironmentVariable($key, 'Process')) {
            [Environment]::SetEnvironmentVariable($key, $value, 'Process')
        }
    }
}

function Get-GeoMineDockerContainerNames {
    $prefix = if ($env:GEOMINE_PREFIX) { $env:GEOMINE_PREFIX } else { 'geomine3d-java' }
    return @("${prefix}-mysql", "${prefix}-redis", "${prefix}-minio")
}

function Ensure-GeoMineDependencies {
    param(
        [string]$ProjectRoot,
        [string]$DockerExe,
        [int]$TimeoutSec = 180
    )
    $compose = Join-Path $ProjectRoot 'docker-compose.yml'
    if (-not (Test-Path $compose)) { throw "找不到 docker-compose.yml：$compose" }
    Write-Host "[deps] docker compose up -d ($compose)"
    & (Join-Path $ProjectRoot '..\scripts\storage.ps1') Initialize
    & $DockerExe compose -f $compose -f (Join-Path $ProjectRoot 'compose.dev.yml') up -d --wait
    if ($LASTEXITCODE -ne 0) { throw "docker compose up 失败（exit=$LASTEXITCODE）" }

    & $DockerExe compose -f $compose -f (Join-Path $ProjectRoot 'compose.dev.yml') run --rm --no-deps storage-init
    if ($LASTEXITCODE -ne 0) { throw 'MinIO initialization failed' }
    $names = Get-GeoMineDockerContainerNames
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        $allHealthy = $true
        foreach ($name in $names) {
            $status = & {
                $ErrorActionPreference = 'Continue'
                & $DockerExe inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' $name 2>$null
            }
            if ($LASTEXITCODE -ne 0) { $allHealthy = $false; $status = 'missing' }
            $status = ($status | Select-Object -First 1).ToString().Trim()
            if ($status -ne 'healthy') {
                $allHealthy = $false
            }
        }
        if ($allHealthy) {
            Write-Host "[deps] MySQL / Redis / MinIO 全部 healthy"
            return
        }
        Start-Sleep -Seconds 3
    }
    throw "依赖容器未在 ${TimeoutSec}s 内全部 healthy（$($names -join ', ')）"
}

function ConvertFrom-GeoMineResponse {
    param($Response)
    $content = $Response.Content
    if ($content -is [byte[]]) { return ([System.Text.Encoding]::UTF8.GetString($content)) }
    return [string]$content
}

function Test-GeoMineHealth {
    param([int]$Port, [ValidateSet('readiness', 'liveness')][string]$Probe = 'readiness')
    try {
        $response = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/actuator/health/$Probe" `
            -UseBasicParsing -TimeoutSec 4 -ErrorAction Stop
        if ([int]$response.StatusCode -ne 200) { return $false }
        $body = (ConvertFrom-GeoMineResponse $response) | ConvertFrom-Json
        return ($body.status -eq 'UP')
    } catch {
        return $false
    }
}

function Get-GeoMineHealth {
    param([int]$Port)
    $result = [ordered]@{ readiness = $null; liveness = $null; httpReadiness = 0; httpLiveness = 0 }
    foreach ($probe in @('readiness', 'liveness')) {
        try {
            $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/actuator/health/$probe" `
                -UseBasicParsing -TimeoutSec 4 -ErrorAction Stop
            if ($probe -eq 'readiness') { $result.httpReadiness = [int]$r.StatusCode }
            else { $result.httpLiveness = [int]$r.StatusCode }
            $result[$probe] = ((ConvertFrom-GeoMineResponse $r) | ConvertFrom-Json)
        } catch {
            # 未就绪时保留空值，由调用方判断
        }
    }
    return $result
}

function Wait-GeoMineHealth {
    param([int]$Port, [int]$TimeoutSec = 180)
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if (Test-GeoMineHealth -Port $Port -Probe readiness) { return $true }
        Start-Sleep -Seconds 2
    }
    return $false
}

function Get-GeoMinePortOwner {
    param([int]$Port)
    try {
        $conn = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction Stop | Select-Object -First 1
        return $conn.OwningProcess
    } catch {
        return $null
    }
}

function Start-GeoMineJava {
    param(
        [string]$ProjectRoot,
        [string]$JavaExe,
        [string]$Jar,
        [int]$Port
    )
    Import-GeoMineLocalEnv -ProjectRoot $ProjectRoot
    $logDir = Join-Path $ProjectRoot 'logs'
    if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
    foreach ($line in Get-Content (Join-Path $ProjectRoot '.env') -Encoding UTF8) {
        if ($line -match '^(MYSQL_PASSWORD|REDIS_PASSWORD|MINIO_ACCESS_KEY|MINIO_SECRET_KEY|JWT_SECRET|ADMIN_PASSWORD|ADMIN_BOOTSTRAP_ENABLED)=(.+)$') {
            $name = if ($Matches[1] -eq 'MYSQL_PASSWORD') { 'DB_PASSWORD' } else { $Matches[1] }
            [Environment]::SetEnvironmentVariable($name,$Matches[2],'Process')
        }
    }
    $env:SERVER_ADDRESS = '127.0.0.1'
    $env:SERVER_PORT = [string]$Port
    $outLog = Join-Path $logDir 'backend-stdout.log'
    $errLog = Join-Path $logDir 'backend-stderr.log'
    $proc = Start-Process -FilePath $JavaExe -ArgumentList @('-jar', $Jar) `
        -WorkingDirectory $ProjectRoot -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $outLog -RedirectStandardError $errLog
    Set-Content -Path (Join-Path $logDir 'backend-java.pid') -Value ([string]$proc.Id) -Encoding ASCII
    Write-Host "[java] started pid=$($proc.Id) port=$Port jar=$Jar"
    return $proc
}
