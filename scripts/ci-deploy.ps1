<#
.SYNOPSIS
  GeoMine3D 部署机自动部署脚本：校验目标提交，执行全栈 Docker 重建与健康检查，并记录结果。

.DESCRIPTION
  由 GitHub Actions 的 self-hosted runner 在已更新到目标提交的部署机仓库中调用，
  也可在部署机上手动执行。

  执行内容：
    1. 校验当前仓库为完整的 GeoMine3D checkout，且 git HEAD == -ExpectedSha；
    2. 调用 scripts/docker-start.ps1 rebuild（等价于 start-docker.bat rebuild）重建镜像并启动全栈；
    3. 轮询验证 http://127.0.0.1:18080/actuator/health/readiness（HTTP 200 且含 "status":"UP"）
       与 http://127.0.0.1/（HTTP 200），最长约 180 秒；
    4. 将部署记录写入 <RepoDir>\logs\ci-deploy.json（logs 已被 .gitignore 忽略）。

  仅部署代码；不导入/发布任何模型包，不删除数据卷，不清理未跟踪的 backend-java/.env 等本地文件。

.PARAMETER ExpectedSha
  必须的期望提交 SHA（完整 40 位或前缀，比较时取前 40 位小写）。

.PARAMETER RepoDir
  部署机仓库目录。默认取环境变量 DEPLOY_REPO_DIR；若为空，则取本脚本所在 scripts 目录的上级目录。

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\GeoMine3D\scripts\ci-deploy.ps1 -ExpectedSha <sha> -RepoDir C:\GeoMine3D
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$ExpectedSha,

    [string]$RepoDir = $env:DEPLOY_REPO_DIR
)

$ErrorActionPreference = 'Stop'
if (Test-Path variable:PSNativeCommandUseErrorActionPreference) {
    $PSNativeCommandUseErrorActionPreference = $false
}

try {
    $utf8NoBomInit = New-Object System.Text.UTF8Encoding($false)
    [Console]::OutputEncoding = $utf8NoBomInit
    $OutputEncoding = $utf8NoBomInit
} catch { }

[void](Add-Type -AssemblyName System.Net.Http -ErrorAction SilentlyContinue)

function Write-Info {
    param([string]$Message)
    Write-Host "[ci-deploy] $Message"
}

function Write-ErrMsg {
    param([string]$Message)
    Write-Host "[ci-deploy] 错误: $Message" -ForegroundColor Red
}

function Read-LogText {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return '' }
    try {
        return [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
    } catch {
        return ''
    }
}

function Show-LogTail {
    param(
        [string]$Path,
        [string]$Label,
        [int]$MaxLines = 80
    )
    $text = Read-LogText -Path $Path
    if ([string]::IsNullOrWhiteSpace($text)) { return }
    $text = $text.TrimEnd([char[]]@("`r", "`n"))
    if ([string]::IsNullOrWhiteSpace($text)) { return }
    $lines = @($text -split "`r?`n")
    $start = [Math]::Max(0, $lines.Count - $MaxLines)
    $count = $lines.Count - $start
    Write-Host "----- $Label（末尾 $count 行） -----"
    for ($i = $start; $i -lt $lines.Count; $i++) {
        Write-Host $lines[$i]
    }
    Write-Host '----- 结束 -----'
}

function Show-ComposeDiagnostics {
    param([string]$RepoDir)
    $dockerCmd = Get-Command docker -ErrorAction SilentlyContinue
    $dockerExe = $null
    if ($dockerCmd) {
        $dockerExe = $dockerCmd.Source
    } elseif (Test-Path -LiteralPath 'C:\Program Files\Docker\Docker\resources\bin\docker.exe') {
        $dockerExe = 'C:\Program Files\Docker\Docker\resources\bin\docker.exe'
    }
    if (-not $dockerExe) {
        Write-Host '[ci-deploy] 未找到 docker 命令，跳过 compose 诊断。'
        return
    }
    $composeFile = Join-Path $RepoDir 'backend-java\docker-compose.yml'
    if (-not (Test-Path -LiteralPath $composeFile)) { return }
    $composeArgs = @('compose', '-f', $composeFile)
    $envFile = Join-Path $RepoDir 'backend-java\.env'
    if (Test-Path -LiteralPath $envFile) {
        $composeArgs += @('--env-file', $envFile)
    }
    $composeArgs += @('--profile', 'app')
    $previousEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        Write-Host '----- docker compose ps -----'
        & $dockerExe @composeArgs ps
        Write-Host '----- docker compose logs --tail=60 app web -----'
        & $dockerExe @composeArgs logs --tail=60 app web
    } catch {
        Write-Host "[ci-deploy] 收集 compose 诊断信息失败: $($_.Exception.Message)"
    } finally {
        $ErrorActionPreference = $previousEap
    }
}

function Invoke-HttpProbe {
    param([string]$Url)
    $probe = @{ StatusCode = 0; Body = '' }
    $handler = $null
    $client = $null
    try {
        $handler = [System.Net.Http.HttpClientHandler]::new()
        $handler.UseProxy = $false
        $client = [System.Net.Http.HttpClient]::new($handler)
        $client.Timeout = [TimeSpan]::FromSeconds(5)
        $response = $client.GetAsync($Url).GetAwaiter().GetResult()
        try {
            $probe.StatusCode = [int]$response.StatusCode
            $body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            if ($null -ne $body) { $probe.Body = [string]$body }
        } finally {
            $response.Dispose()
        }
    } catch {
        try {
            if ($_.Exception.InnerException -and $_.Exception.InnerException.Response) {
                $probe.StatusCode = [int]$_.Exception.InnerException.Response.StatusCode
            } elseif ($_.Exception.Response) {
                $probe.StatusCode = [int]$_.Exception.Response.StatusCode
            }
        } catch { }
    } finally {
        if ($client) { $client.Dispose() }
        if ($handler) { $handler.Dispose() }
    }
    return $probe
}

$startedUtc = [DateTime]::UtcNow
$stopwatch = [System.Diagnostics.Stopwatch]::StartNew()

$targetSha = ''
$result = 'failed'
$exitCode = 1
$errorText = $null
$readinessStatus = 0
$rootStatus = 0
$recordPath = $null
$resolvedRepo = $null
$tempDir = $null

try {
    if ([string]::IsNullOrWhiteSpace($ExpectedSha)) {
        throw '缺少必需参数 -ExpectedSha（目标 git 提交 SHA）。'
    }
    $targetSha = $ExpectedSha.Trim().ToLowerInvariant()
    if ($targetSha.Length -gt 40) { $targetSha = $targetSha.Substring(0, 40) }
    if ($targetSha -notmatch '^[0-9a-f]{40}$') {
        throw "ExpectedSha 不是有效的 40 位 git 提交哈希: '$ExpectedSha'"
    }

    $scriptDir = Split-Path -Parent $PSCommandPath
    $resolvedRepo = $RepoDir
    if ([string]::IsNullOrWhiteSpace($resolvedRepo)) {
        $resolvedRepo = Split-Path -Parent $scriptDir
    }
    $resolvedRepo = $resolvedRepo.Trim().TrimEnd('\', '/')
    if (-not (Test-Path -LiteralPath $resolvedRepo -PathType Container)) {
        throw "仓库目录不存在: $resolvedRepo"
    }
    $resolvedRepo = (Resolve-Path -LiteralPath $resolvedRepo).Path

    $missing = @()
    foreach ($rel in @('start-docker.bat', 'scripts\docker-start.ps1')) {
        if (-not (Test-Path -LiteralPath (Join-Path $resolvedRepo $rel) -PathType Leaf)) {
            $missing += $rel
        }
    }
    foreach ($rel in @('backend-java', 'GeoMine3D')) {
        if (-not (Test-Path -LiteralPath (Join-Path $resolvedRepo $rel) -PathType Container)) {
            $missing += ($rel + '\')
        }
    }
    if ($missing.Count -gt 0) {
        throw "目录不是完整的 GeoMine3D 仓库（缺少: $($missing -join ', ')）: $resolvedRepo"
    }

    $recordPath = Join-Path $resolvedRepo 'logs\ci-deploy.json'

    $headRaw = & git -C $resolvedRepo -c "safe.directory=$resolvedRepo" rev-parse HEAD
    if ($LASTEXITCODE -ne 0) {
        throw "无法读取仓库 HEAD（git exit=$LASTEXITCODE）: $resolvedRepo"
    }
    $head = (@($headRaw)[0]).ToString().Trim().ToLowerInvariant()
    if ($head -ne $targetSha) {
        throw "仓库 HEAD ($head) 与期望提交 ($targetSha) 不一致；请先更新仓库到目标提交再部署。"
    }
    Write-Info "仓库 $resolvedRepo 已在目标提交 $head"

    $dockerStart = Join-Path $resolvedRepo 'scripts\docker-start.ps1'
    Write-Info "执行全栈重建: $dockerStart rebuild"

    $tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ('geomine3d-ci-deploy-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tempDir -Force | Out-Null
    $stdoutLog = Join-Path $tempDir 'rebuild.stdout.log'
    $stderrLog = Join-Path $tempDir 'rebuild.stderr.log'
    $wrapperScript = Join-Path $tempDir 'run-docker-start.ps1'

    # 通过临时包装脚本强制子进程以 UTF-8 输出，使捕获到的中文日志在 PS 5.1/7 下均可正确读取。
    $escapedDockerStart = $dockerStart.Replace("'", "''")
    $wrapperContent = @'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
& '__DOCKER_START__' rebuild
exit $LASTEXITCODE
'@
    $wrapperContent = $wrapperContent.Replace('__DOCKER_START__', $escapedDockerStart)
    $utf8Bom = New-Object System.Text.UTF8Encoding($true)
    [System.IO.File]::WriteAllText($wrapperScript, $wrapperContent, $utf8Bom)

    $proc = Start-Process -FilePath 'powershell.exe' `
        -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $wrapperScript + '"')) `
        -WorkingDirectory $resolvedRepo `
        -NoNewWindow -PassThru -Wait `
        -RedirectStandardOutput $stdoutLog `
        -RedirectStandardError $stderrLog
    $rebuildExit = $proc.ExitCode

    if ($rebuildExit -ne 0) {
        Write-ErrMsg "scripts/docker-start.ps1 rebuild 失败（exit=$rebuildExit）。最近输出："
        Show-LogTail -Path $stdoutLog -Label 'rebuild stdout' -MaxLines 80
        Show-LogTail -Path $stderrLog -Label 'rebuild stderr' -MaxLines 80
        Show-ComposeDiagnostics -RepoDir $resolvedRepo
        throw "docker-start.ps1 rebuild 失败（exit=$rebuildExit）。"
    }

    Show-LogTail -Path $stdoutLog -Label 'rebuild stdout' -MaxLines 15
    if ((Read-LogText -Path $stderrLog).Trim().Length -gt 0) {
        Show-LogTail -Path $stderrLog -Label 'rebuild stderr' -MaxLines 20
    }

    Write-Info '等待健康检查（readiness: 18080，前端: /；最长约 180s，2s 间隔）...'
    $readinessUrl = 'http://127.0.0.1:18080/actuator/health/readiness'
    $rootUrl = 'http://127.0.0.1/'
    $deadline = [DateTime]::UtcNow.AddSeconds(180)
    $healthy = $false
    $lastReadinessBody = ''

    while ([DateTime]::UtcNow -lt $deadline) {
        $ready = Invoke-HttpProbe -Url $readinessUrl
        $readinessStatus = [int]$ready.StatusCode
        $lastReadinessBody = [string]$ready.Body
        $root = Invoke-HttpProbe -Url $rootUrl
        $rootStatus = [int]$root.StatusCode
        if ($readinessStatus -eq 200 -and ($lastReadinessBody -match '"status"\s*:\s*"UP"') -and $rootStatus -eq 200) {
            $healthy = $true
            break
        }
        Start-Sleep -Seconds 2
    }

    if (-not $healthy) {
        $bodySnippet = ($lastReadinessBody -replace '\s+', ' ').Trim()
        if ($bodySnippet.Length -gt 200) { $bodySnippet = $bodySnippet.Substring(0, 200) }
        throw "健康检查未通过（约 180s 内）：readiness HTTP $readinessStatus（响应体: $bodySnippet），前端 / HTTP $rootStatus（预期 200）。"
    }

    Write-Info "健康检查通过：readiness HTTP $readinessStatus 含 status UP，前端 / HTTP $rootStatus。"
    $result = 'success'
    $exitCode = 0
} catch {
    $errorText = $_.Exception.Message
    $result = 'failed'
    $exitCode = 1
    Write-ErrMsg $errorText
} finally {
    $stopwatch.Stop()
    if ($recordPath) {
        try {
            $logsDir = Split-Path -Parent $recordPath
            if (-not (Test-Path -LiteralPath $logsDir)) {
                New-Item -ItemType Directory -Path $logsDir -Force | Out-Null
            }
            $record = [ordered]@{
                timeUtc         = $startedUtc.ToString('yyyy-MM-ddTHH:mm:ssZ')
                targetSha       = $targetSha
                result          = $result
                readinessStatus = $readinessStatus
                rootStatus      = $rootStatus
                durationMs      = [long]$stopwatch.ElapsedMilliseconds
            }
            if (-not [string]::IsNullOrWhiteSpace($errorText)) {
                $record['error'] = $errorText
            }
            $json = $record | ConvertTo-Json -Depth 4
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::WriteAllText($recordPath, $json + "`n", $utf8NoBom)
        } catch {
            Write-ErrMsg "写入部署记录失败: $($_.Exception.Message)"
            if ($exitCode -eq 0) { $exitCode = 1 }
        }
    }
    if ($tempDir -and (Test-Path -LiteralPath $tempDir)) {
        Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

$durationMs = [long]$stopwatch.ElapsedMilliseconds
$recordDisplay = if ($recordPath) { $recordPath } else { '(none)' }
Write-Host "[ci-deploy] 摘要: result=$result targetSha=$targetSha readinessStatus=$readinessStatus rootStatus=$rootStatus durationMs=$durationMs record=$recordDisplay"
exit $exitCode
