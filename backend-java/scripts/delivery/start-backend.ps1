<#
.SYNOPSIS
  可重复执行的 GeoMine3D 后端启动脚本：校验/启动 Docker 依赖，以 SERVER_PORT=18080 启动 java -jar，并等待健康检查就绪。

.DESCRIPTION
  - 依赖容器：MySQL 8 / Redis 7 / MinIO，状态必须全部 healthy；
  - 后端：java -jar target/geomine3d-backend-*.jar，工作目录 backend-java；
  - 就绪：GET /actuator/health/readiness 返回 200 且 status=UP；
  - 不写任何明文密钥：默认值来自 application.yml；生产密钥通过环境变量或未入库的
    backend-java/.env.guard.local 注入（该文件被 *.local 忽略）。
  - 反复执行安全：已就绪时只做校验并返回 0。

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/start-backend.ps1
  powershell -NoProfile -ExecutionPolicy Bypass -File backend-java/scripts/delivery/start-backend.ps1 -SkipDocker
#>
param(
    [string]$ProjectRoot,
    [int]$Port = 18080,
    [string]$JavaExe,
    [string]$DockerExe,
    [string]$Jar,
    [switch]$SkipDocker,
    [int]$TimeoutSec = 180
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_common.ps1')

$root = Get-GeoMineRoot -ProjectRoot $ProjectRoot
$javaPath = Resolve-GeoMineJavaExe -ProjectRoot $root -Explicit $JavaExe
$jarPath = Resolve-GeoMineJar -ProjectRoot $root -Explicit $Jar
$dockerPath = $null
if (-not $SkipDocker) { $dockerPath = Resolve-GeoMineDockerExe -ProjectRoot $root -Explicit $DockerExe }

Write-Host "[start] root=$root port=$Port java=$javaPath"
Write-Host "[start] jar=$jarPath"

if (-not $SkipDocker) {
    Ensure-GeoMineDependencies -ProjectRoot $root -DockerExe $dockerPath -TimeoutSec $TimeoutSec
}

if (Test-GeoMineHealth -Port $Port -Probe readiness) {
    Write-Host "[start] 后端已就绪（readiness=UP），无需重复启动。"
    exit 0
}

$owner = Get-GeoMinePortOwner -Port $Port
if ($owner) {
    Write-Warning "[start] 端口 $Port 已被 PID $owner 监听但未就绪；等待其就绪或先停止该进程。"
    if (Wait-GeoMineHealth -Port $Port -TimeoutSec $TimeoutSec) {
        Write-Host "[start] 现有进程已就绪（readiness=UP）。"
        exit 0
    }
    throw "端口 $Port 被 PID $owner 占用且健康检查未通过。"
}

$proc = Start-GeoMineJava -ProjectRoot $root -JavaExe $javaPath -Jar $jarPath -Port $Port
$ready = Wait-GeoMineHealth -Port $Port -TimeoutSec $TimeoutSec
if (-not $ready) {
    throw "后端启动后 ${TimeoutSec}s 内 readiness 未就绪（pid=$($proc.Id)，日志 backend-java/logs/backend-stderr.log）。"
}
Write-Host "[start] readiness=UP liveness=$(if (Test-GeoMineHealth -Port $Port -Probe liveness) { 'UP' } else { 'DOWN' })"
exit 0
