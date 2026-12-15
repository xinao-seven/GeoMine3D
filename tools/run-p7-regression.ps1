<#
.SYNOPSIS
  P7a 全量回归编排：依次运行既有 P1/P2/P4/P5A-D/P6/P6a/P6-linkage/P6-tools/U02/U03/capture 与 W405/F1/F3。
  每个脚本的 stdout/stderr 写入 docs/v2-p7/logs/regress-<key>.log，并生成 docs/v2-p7/regression-summary.json。
  前置：Java 18080、交付前端 5185（--mode java）。夹具/W405 脚本由本脚本临时启动 5178/5173 服务并在结束后停止。

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File tools/run-p7-regression.ps1
  powershell -NoProfile -ExecutionPolicy Bypass -File tools/run-p7-regression.ps1 -SkipFixture
#>
param(
    [string]$Base = 'http://localhost:5185',
    [string]$JavaBase = 'http://127.0.0.1:18080',
    [switch]$SkipFixture,
    [string]$Only = ''
)

$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$logDir = Join-Path $root 'docs\v2-p7\logs'
$regressDir = Join-Path $root 'docs\v2-p7\regress'
foreach ($dir in @($logDir, $regressDir)) { if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null } }
Set-Location $root

$env:V2_BASE = $Base
$env:P5A_BASE = $Base
$env:P5C_BASE = $Base
$env:P5D_BASE = $Base
$env:P6_BASE = $Base
$env:P6G_BASE = $Base
$env:U02_BASE = $Base
$env:U03_BASE = $Base
$env:U03_REAL_BASE = $Base
$env:CAPTURE_BASE = $Base
$env:P5A_JAVA_BASE = "$JavaBase/api/v1"
$env:W6_BASE = $Base
$env:W6_JAVA_BASE = "$JavaBase/api/v1"
$env:P5C_JAVA_BASE = "$JavaBase/api/v1"
$env:P5D_JAVA_BASE = "$JavaBase/api/v1"
$env:P6_JAVA_BASE = "$JavaBase/api/v1"
$env:P6G_JAVA_BASE = "$JavaBase/api/v1"
$env:U03_JAVA_BASE = "$JavaBase/api/v1"
$env:P5B_OUT_DIR = (Join-Path $regressDir 'p5b')
$env:P6_OUT_DIR = (Join-Path $regressDir 'p6')
$env:U02_OUT_DIR = (Join-Path $regressDir 'u02')
$env:U03_OUT_DIR = (Join-Path $regressDir 'u03')
$env:U03_REAL_OUT_DIR = (Join-Path $regressDir 'u03-captures')

$scripts = @(
    @{ key = 'p1'; script = 'verify-p1-section-entry.mjs' },
    @{ key = 'p2-workbench'; script = 'verify-v2-workbench.mjs' },
    @{ key = 'p2-clip'; script = 'verify-v2-clip.mjs' },
    @{ key = 'p2-measure'; script = 'verify-v2-measure-virtual.mjs' },
    @{ key = 'p4-settlement'; script = 'verify-settlement-formal.mjs' },
    @{ key = 'p5a'; script = 'verify-v2-p5a.mjs' },
    @{ key = 'p5b'; script = 'verify-java-assets.mjs' },
    @{ key = 'p5c'; script = 'verify-v2-p5c.mjs' },
    @{ key = 'p5d'; script = 'verify-v2-p5d.mjs' },
    @{ key = 'p6'; script = 'verify-v2-p6.mjs' },
    @{ key = 'p6a'; script = 'verify-p6-data.mjs' },
    @{ key = 'p6-flow'; script = 'verify-p6-flow.mjs' },
    @{ key = 'p6-linkage'; script = 'verify-p6-linkage.mjs' },
    @{ key = 'p6-tools'; script = 'verify-p6-tools.mjs' },
    @{ key = 'u02'; script = 'verify-u02-context.mjs' },
    @{ key = 'u03'; script = 'verify-u03-overview-thesis.mjs' },
    @{ key = 'u03-capture'; script = 'capture-u03-evidence.mjs' }
)

function Invoke-Regress {
    param([string]$Key, [string]$Script, [string[]]$ScriptArgs = @())
    $log = Join-Path $logDir ("regress-{0}.log" -f $Key)
    $started = Get-Date
    Write-Host "[run] $Key -> tools/$Script"
    # 通过 cmd 直接重定向原始 UTF-8 字节到日志，避免 PowerShell 5.1 按 OEM 代码页解码 Node 输出。
    $argParts = @((Join-Path 'tools' $Script)) + $ScriptArgs
    $argLine = ($argParts | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '
    & cmd.exe /d /s /c "node $argLine > `"$log`" 2>&1"
    $code = $LASTEXITCODE
    $elapsed = [math]::Round(((Get-Date) - $started).TotalSeconds, 1)
    $lines = @()
    if (Test-Path $log) {
        $lines = @(Get-Content -Path $log -Encoding UTF8 | ForEach-Object { [string]$_ })
    }
    $passCount = ($lines | Where-Object { $_ -match '^\[PASS\]' }).Count
    $failCount = ($lines | Where-Object { $_ -match '^\[FAIL\]' }).Count
    $tail = ($lines | Where-Object { $_.Trim() } | Select-Object -Last 1)
    Write-Host "[done] $Key exit=$code elapsed=${elapsed}s pass=$passCount fail=$failCount :: $tail"
    return [ordered]@{
        key = $Key; script = "tools/$Script"; exitCode = $code; elapsedSec = $elapsed
        passLines = $passCount; failLines = $failCount; lastLine = $tail; log = "docs/v2-p7/logs/regress-$Key.log"
    }
}

$results = @()
foreach ($item in $scripts) {
    if ($Only -and ($item.key -notmatch $Only)) { continue }
    try {
        $results += Invoke-Regress -Key $item.key -Script $item.script
    } catch {
        Write-Host "[error] $($item.key): $($_.Exception.Message)"
        $results += [ordered]@{ key = $item.key; script = $item.script; exitCode = -1; error = $_.Exception.Message }
    }
}

# 旧 capture 脚本（UI5 阶段截图；输出到独立目录避免覆盖历史证据）
if (-not $Only -or 'ui5-capture' -match $Only) {
    $results += Invoke-Regress -Key 'ui5-capture' -Script 'capture-phase2-ui5.mjs' -ScriptArgs @((Join-Path $regressDir 'ui5'), $Base)
}

# ---------- W405 / F1 / F3：临时服务 ----------
function Start-TempVite {
    param([string[]]$NodeArgs, [hashtable]$Env, [string]$Name)
    $out = Join-Path $logDir ("vite-{0}.log" -f $Name)
    $err = Join-Path $logDir ("vite-{0}.err.log" -f $Name)
    foreach ($k in $Env.Keys) { [Environment]::SetEnvironmentVariable($k, [string]$Env[$k], 'Process') }
    $proc = Start-Process -FilePath 'node' -ArgumentList (@('node_modules/vite/bin/vite.js') + $NodeArgs) `
        -WorkingDirectory (Join-Path $root 'GeoMine3D') -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $out -RedirectStandardError $err
    return $proc
}
function Wait-Http {
    param([string]$Url, [int]$TimeoutSec = 40)
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        try {
            $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
            if ($r.StatusCode -eq 200) { return $true }
        } catch {}
        Start-Sleep -Milliseconds 500
    }
    return $false
}
function Stop-Tree {
    param([int]$ProcessId)
    try { & taskkill /PID $ProcessId /T /F 2>$null | Out-Null } catch {}
}

if (-not $SkipFixture -and (-not $Only -or 'w405|f1|f3' -match $Only)) {
    # W405：Java 模式调试服 5178（仅 VITE_DEBUG_UI=1）
    $env:VITE_DEBUG_UI = '1'
    $w405 = Start-TempVite -NodeArgs @('--mode', 'java', '--port', '5178', '--strictPort') -Env @{ VITE_DEBUG_UI = '1' } -Name '5178'
    try {
        if (Wait-Http -Url 'http://127.0.0.1:5178/') {
            $env:W405_BASE = 'http://localhost:5178'
            if (-not $Only -or 'w405' -match $Only) {
                $results += Invoke-Regress -Key 'w405' -Script 'verify-w405-java-section.mjs'
            }
        } else {
            Write-Host '[error] 临时 5178 未就绪'
            $results += [ordered]@{ key = 'w405'; script = 'tools/verify-w405-java-section.mjs'; exitCode = -1; error = 'temp vite 5178 not ready' }
        }
    } finally { Stop-Tree $w405.Id }

    # F1/F3：fixture 开发服 5173（VITE_SECTION_SOURCE=fixture VITE_DEBUG_UI=1）
    $f1 = Start-TempVite -NodeArgs @('--port', '5173', '--strictPort') `
        -Env @{ VITE_SECTION_SOURCE = 'fixture'; VITE_DEBUG_UI = '1' } -Name '5173-fixture'
    try {
        if (Wait-Http -Url 'http://127.0.0.1:5173/') {
            $env:F1_BASE = 'http://localhost:5173'
            $env:F3_BASE = 'http://localhost:5173'
            if (-not $Only -or 'f1' -match $Only) {
                $results += Invoke-Regress -Key 'f1' -Script 'verify-section-fill.mjs'
            }
            if (-not $Only -or 'f3' -match $Only) {
                $results += Invoke-Regress -Key 'f3' -Script 'verify-f3-linkage-bookmark.mjs'
            }
        } else {
            Write-Host '[error] 临时 5173 fixture 服务未就绪'
            $results += [ordered]@{ key = 'f1/f3'; script = 'fixture'; exitCode = -1; error = 'temp vite 5173 not ready' }
        }
    } finally { Stop-Tree $f1.Id }
    Remove-Item Env:VITE_SECTION_SOURCE -ErrorAction SilentlyContinue
    Remove-Item Env:VITE_DEBUG_UI -ErrorAction SilentlyContinue
}

$summary = [ordered]@{
    generatedAt = (Get-Date).ToString('o')
    base = $Base
    javaBase = $JavaBase
    total = $results.Count
    passed = @($results | Where-Object { $_.exitCode -eq 0 }).Count
    failed = @($results | Where-Object { $_.exitCode -ne 0 }).Count
    results = $results
}
$summaryPath = Join-Path $root 'docs\v2-p7\regression-summary.json'
$summary | ConvertTo-Json -Depth 6 | Set-Content -Path $summaryPath -Encoding UTF8
Write-Host "[summary] total=$($summary.total) passed=$($summary.passed) failed=$($summary.failed) -> $summaryPath"
