# Isolated PowerShell orchestration smoke test; no Docker daemon or live volumes.
$ErrorActionPreference = 'Stop'
$fixture = Join-Path $PSScriptRoot ('..\backend-java\target\storage-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path "$fixture\scripts","$fixture\backend-java" | Out-Null
Copy-Item "$PSScriptRoot\storage.ps1" "$fixture\scripts"
$scriptPath = "$fixture\scripts\storage.ps1"
$file = "$fixture\backend-java\.env"
$vault = "$fixture\backend-java\.recovery"
$global:mockExisting = $false
function docker {
    $global:LASTEXITCODE = 0
    if ($args[0] -eq 'volume' -and $args[1] -eq 'ls' -and $global:mockExisting) { 'geomine3d-java_mysql-data' }
    if ($args[0] -eq 'inspect' -and $args[1] -eq '--format') { return 'healthy' }
    if ($args[0] -eq 'inspect') {
        @(
            @{ Image='mock'; Config=@{Env=@("MYSQL_ROOT_PASSWORD=$([guid]::NewGuid())")}; Mounts=@(@{Destination='/var/lib/mysql';Name='mockdb'}) }
            @{ Config=@{Env=@("MINIO_ROOT_USER=$([guid]::NewGuid())")}; Mounts=@(@{Destination='/data';Name='mockobjects'}) }
        ) | ConvertTo-Json -Depth 6
    }
    if ($args[0] -eq 'cp') { Set-Content $args[-1] 'mock dump' }
    if ($args[0] -eq 'run' -and ($args -match ':/out$')) {
        $dir = ($args -match ':/out$')[0] -replace ':/out$',''
        Set-Content "$dir\db.tar" 'mock db'
        Set-Content "$dir\objects.tar" 'mock objects'
    }
}
& $scriptPath Initialize
$first = (Get-FileHash $file).Hash
& $scriptPath Initialize
if ((Get-FileHash $file).Hash -ne $first) { throw 'Not idempotent' }
& $scriptPath Finalize
if ((Get-Content $file) -match '^ADMIN_PASSWORD=') { throw 'Bootstrap still enabled' }
& $scriptPath Backup
$backup = (Get-ChildItem $vault -Directory)[0].FullName
& $scriptPath Restore -Snapshot $backup
$restored = (Get-FileHash $file).Hash
Set-Content "$backup\db.tar" 'changed'
$blocked = $false
try { & $scriptPath Restore -Snapshot $backup } catch { $blocked = $true }
if (!$blocked -or (Get-FileHash $file).Hash -ne $restored) { throw 'Checksum guard failed' }
Set-Content $file 'VITE_JAVA_PROJECT_ID=7'
$global:mockExisting = $true
& $scriptPath Initialize
if ((Get-Content $file) -notcontains 'VITE_JAVA_PROJECT_ID=7') { throw 'Lost project' }
Write-Host 'Storage orchestration OK (mock Docker)'
