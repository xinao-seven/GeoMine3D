# Isolated PowerShell orchestration smoke test; no Docker daemon or live volumes.
$ErrorActionPreference = 'Stop'
$fixture = Join-Path $PSScriptRoot ('..\backend-java\target\storage-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path "$fixture\scripts","$fixture\backend-java" | Out-Null
New-Item -ItemType Directory -Path "$fixture\GeoMine3D" | Out-Null
foreach ($dir in 'backend-java','GeoMine3D') {
    Copy-Item "$PSScriptRoot\..\$dir\Dockerfile" "$fixture\$dir"
}
Copy-Item "$PSScriptRoot\storage.ps1" "$fixture\scripts"
Copy-Item "$PSScriptRoot\..\backend-java\docker-compose.yml" "$fixture\backend-java"
$scriptPath = "$fixture\scripts\storage.ps1"
$file = "$fixture\backend-java\.env"
$vault = "$fixture\backend-java\.recovery"
$fixturePrefix = if ($env:GEOMINE_PREFIX) { $env:GEOMINE_PREFIX } else { 'geomine3d-java' }
$global:mockExisting = $false
$global:mockVolumes = @{}
$global:mockStartup = 0
$global:mockFail = $false
$global:mockNames = @()
$global:mockStatus = 'exited'
function docker {
    $global:LASTEXITCODE = 0
    if ($args[0] -eq 'ps' -and $args -notcontains '--filter') { return $global:mockNames }
    if ($args[0] -eq 'rename' -and $global:mockNames.Count) {
        if ($args[1] -notin $global:mockNames -or $args[2] -in $global:mockNames) { throw 'Invalid rename' }
        $global:mockNames = @($global:mockNames -ne $args[1]) + $args[2]
    }
    if ($args[0] -eq 'volume') {
        if ($args[1] -eq 'create') { $global:mockVolumes[$args[-1]] = $args[-2] }
        if ($args[1] -eq 'rm') { $global:mockVolumes.Remove($args[-1]) }
        if ($args[1] -eq 'ls' -and $args -contains '--filter') {
            $argsLabel = $args[-1] -replace "^label=",""
            $global:mockVolumes.Keys | Where-Object { $global:mockVolumes[$_] -eq $argsLabel }
        } elseif ($args[1] -eq 'ls' -and $global:mockExisting) { "${fixturePrefix}_mysql-data" }
    }
    if ($args[0] -eq 'start' -and $args -contains "$fixturePrefix-web") { $global:mockStartup++ }
    if ($global:mockFail -and $args[0] -eq 'run' -and ($args -match ':/in:ro$')) {
        $global:LASTEXITCODE = 1
        return
    }
    if ($args[0] -eq 'inspect' -and $args[1] -eq '--format') { return 'healthy' }
    if ($args[0] -eq 'inspect' -and $args.Count -eq 2) {
        return @{ State=@{Status=$global:mockStatus}; Config=@{Labels=@{
            'com.docker.compose.project'=$fixturePrefix
            'com.docker.compose.service'=$args[1].Substring($fixturePrefix.Length+1)
        }} } | ConvertTo-Json -Depth 5
    }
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
& $scriptPath Initialize -PendingStartup
& $scriptPath Commit
$restored = (Get-FileHash $file).Hash
Set-Content "$backup\db.tar" 'changed'
$blocked = $false
try { & $scriptPath Restore -Snapshot $backup } catch { $blocked = $true }
if (!$blocked -or (Get-FileHash $file).Hash -ne $restored) { throw 'Checksum guard failed' }
Set-Content $file 'VITE_JAVA_PROJECT_ID=7','ADMIN_USERNAME=operator','MINIO_BUCKET=custom-models'
$global:mockExisting = $true
$before = (Get-FileHash $file).Hash
$count = $global:mockVolumes.Count
$original = @('mysql','minio','redis','app','web' | ForEach-Object { "$fixturePrefix-$_" })
$global:mockNames = $original
& $scriptPath Backup
$legacyBackup = (Get-ChildItem $vault -Directory | Where-Object FullName -ne $backup)[0].FullName
$global:mockStatus = 'running'
$blocked = $false
try { & $scriptPath Restore -Snapshot $legacyBackup } catch { $blocked = $true }
if (!$blocked -or (Get-FileHash $file).Hash -ne $before) { throw 'Live restore target accepted' }
$global:mockStatus = 'exited'
$journal = "$vault\pending-$fixturePrefix.json"
& $scriptPath Restore -Snapshot $legacyBackup
$key = (Get-Content $journal -Raw | ConvertFrom-Json).id
foreach ($name in $original) {
    if ("$name-$key" -notin $global:mockNames) { throw 'Legacy name collision' }
}
$prepared = (Get-FileHash $file).Hash
& $scriptPath Initialize -PendingStartup
if ((Get-FileHash $file).Hash -ne $prepared -or !(Test-Path $journal)) { throw 'Restore lost before probes' }
& $scriptPath Finalize
& $scriptPath Rollback
if ((Compare-Object $original $global:mockNames) -or $global:mockVolumes.Count -ne $count -or
    (Get-FileHash $file).Hash -ne $before -or (Test-Path $journal)) { throw 'Restore rollback failed' }
& $scriptPath Restore -Snapshot $legacyBackup
Set-Content $file (Get-Content $file | Where-Object { $_ -notmatch '^MYSQL_VOLUME=' })
$blocked = $false
try { & $scriptPath Initialize -PendingStartup } catch { $blocked = $true }
if (!$blocked -or (Compare-Object $original $global:mockNames) -or $global:mockVolumes.Count -ne $count -or
    (Get-FileHash $file).Hash -ne $before -or (Test-Path $journal)) { throw 'Invalid restore binding accepted' }
$global:mockNames = @()
$starts = $global:mockStartup
$global:mockFail = $true
$blocked = $false
try { & $scriptPath Initialize } catch { $blocked = $true }
if (!$blocked -or $global:mockVolumes.Count -ne $count -or $global:mockStartup -lt ($starts+2) -or
    (Get-FileHash $file).Hash -ne $before) { throw 'Failed to undo clone failure' }
$global:mockFail = $false
& $scriptPath Initialize -PendingStartup
& $scriptPath Finalize
& $scriptPath Rollback
if ($global:mockVolumes.Count -ne $count -or (Get-FileHash $file).Hash -ne $before) { throw 'Startup rollback failed' }
# Simulate interrupted startup; next Initialize must recover before creating another pair.
& $scriptPath Initialize -PendingStartup
& $scriptPath Initialize
if ($global:mockVolumes.Count -ne ($count+2)) { throw 'Interrupted startup leaked volumes' }
if ((Get-Content $file) -notcontains 'VITE_JAVA_PROJECT_ID=7') { throw 'Lost project' }
& $scriptPath Finalize
& $scriptPath Initialize
foreach ($line in 'ADMIN_USERNAME=operator','MINIO_BUCKET=custom-models') {
    if ((Get-Content $file) -notcontains $line) { throw 'Custom settings changed' }
}
Write-Host 'Storage orchestration OK (mock Docker)'
