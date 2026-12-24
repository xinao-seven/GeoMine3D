param([Parameter(Mandatory)][ValidateSet('Initialize','Backup','Restore','Finalize','Rollback','Commit')]$Action, [string]$Snapshot, [switch]$PendingStartup)
$ErrorActionPreference = 'Stop'
$backend = Join-Path $PSScriptRoot '..\backend-java'
$file = Join-Path $backend '.env'
$vault = Join-Path $backend '.recovery'
$prefix = if ($env:GEOMINE_PREFIX) { $env:GEOMINE_PREFIX } else { 'geomine3d-java' }
if ($prefix -cnotmatch '^[a-z0-9][a-z0-9-]{1,48}$') { throw 'Invalid stack prefix' }
$journal = Join-Path $vault "pending-$prefix.json"
$services = 'mysql','minio','redis','app','web'
$utf8 = New-Object Text.UTF8Encoding($false)
function Protect-PrivatePath($path) {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $rights = if (Test-Path -LiteralPath $path -PathType Container) { '(OI)(CI)F' } else { 'F' }
    icacls $path /inheritance:r /grant:r "*${sid}:$rights" | Out-Null
    if ($LASTEXITCODE) { throw 'ACL failed' }
    $rules = (Get-Acl -LiteralPath $path).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
    foreach ($rule in $rules) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $sid,'S-1-5-18','S-1-5-32-544') {
            throw 'Additional explicit grants found. Review deployment ACL.'
        }
    }
}
function Invoke-Engine {
    & docker @args *> $null
    if ($LASTEXITCODE) { throw "Docker operation failed ($($args[0]))" }
}
function New-RandomValue {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return [BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
}
function Save-Config($lines) {
    $temp = Join-Path $vault ([guid]::NewGuid().ToString())
    [IO.File]::WriteAllLines($temp,[string[]]$lines,$utf8)
    try {
        if (Test-Path $file) {
            Protect-PrivatePath $file
            [IO.File]::Replace($temp,$file,[NullString]::Value)
        } else { [IO.File]::Move($temp,$file) }
        Protect-PrivatePath $file
    } finally {
        if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force }
    }
}
function Require-Image($image) {
    $installed = docker image ls -q $image
    if ($LASTEXITCODE) { throw 'Cannot inspect image cache' }
    if (!$installed) { Invoke-Engine pull $image }
}
function Test-Dependencies {
    $compose = Join-Path $backend 'docker-compose.yml'
    $images = @(Get-Content $compose | ForEach-Object {
        if ($_ -match '^    image: (\S+)$') { $Matches[1] }
    } | Sort-Object -Unique)
    if ($images.Count -ne 3) { throw 'Check pinned dependency images' }
    foreach ($image in $images) { Require-Image $image }
    Require-Image alpine:3.21.5
    if ($PendingStartup -or $Action -eq 'Restore') {
        foreach ($dockerfile in "$backend\Dockerfile","$backend\..\GeoMine3D\Dockerfile") {
            foreach ($line in Get-Content -LiteralPath $dockerfile) {
                if ($line -match '^FROM (\S+)') { Require-Image $Matches[1] }
            }
        }
    }
}
function Test-StoppedLegacyStack {
    $names = @(docker ps -a --format '{{.Names}}')
    if ($LASTEXITCODE) { throw 'Cannot inspect restore target' }
    $present = @($services | Where-Object { $names -contains "$prefix-$_" })
    if (!$present.Count) { return $false }
    if ($present.Count -ne $services.Count -or $config -contains 'SECURITY_SCHEMA=1') {
        throw 'Restore requires a complete stopped legacy stack or free container names'
    }
    $project = $null
    foreach ($service in $services) {
        $info = docker inspect "$prefix-$service" | ConvertFrom-Json
        $labels = $info.Config.Labels
        if (!$project) { $project = $labels.'com.docker.compose.project' }
        if ($LASTEXITCODE -or $info.State.Status -ne 'exited' -or
            $project -notin $prefix,'geomine3d-java' -or $labels.'com.docker.compose.project' -ne $project -or
            $labels.'com.docker.compose.service' -ne $service) {
            throw 'Unexpected restore target. Check project ownership and run down first'
        }
    }
    return $true
}
function Start-OriginalStack {
    Invoke-Engine start $prefix-mysql $prefix-minio $prefix-redis
    foreach ($service in $services) {
        if ($service -in 'app','web') { Invoke-Engine start "$prefix-$service" }
        $ready = $false
        for ($attempt = 0; $attempt -lt 90; $attempt++) {
            $health = docker inspect --format '{{.State.Health.Status}}' "$prefix-$service"
            if ($LASTEXITCODE) { throw 'Cannot inspect service health' }
            if ($health -eq 'healthy') { $ready = $true; break }
            Start-Sleep -Seconds 2
        }
        if (!$ready) { throw "Recovery health timeout ($service)" }
    }
}
function New-Snapshot {
    $dir = (New-Item -Type Directory -Path (Join-Path $vault ([guid]::NewGuid().ToString()))).FullName
    $stopping = $false
    try {
        $containers = docker inspect $prefix-mysql $prefix-minio | ConvertFrom-Json
        if ($LASTEXITCODE -or $containers.Count -ne 2) { throw 'Start the original stack before backup' }
        $mysql = ($containers[0].Mounts | Where-Object Destination -eq '/var/lib/mysql').Name
        $minio = ($containers[1].Mounts | Where-Object Destination -eq '/data').Name
        if (!$mysql -or !$minio) { throw 'Expected two named volumes' }
        $root = ($containers[0].Config.Env | Where-Object { $_ -like 'MYSQL_ROOT_PASSWORD=*' }) -replace '^MYSQL_ROOT_PASSWORD=',''
        if (!$root -or $root -match '[\r\n]') { throw 'Check original MySQL credentials' }
        [IO.File]::WriteAllText("$dir\mysql.env","MYSQL_PWD=$root",$utf8)
        [IO.File]::WriteAllText("$dir\image",$containers[0].Image,$utf8)
        [IO.File]::WriteAllLines("$dir\storage.env",[string[]]($containers[1].Config.Env -match '^MINIO_ROOT_'),$utf8)
        [IO.File]::WriteAllLines("$dir\config",[string[]]$config,$utf8)
        Require-Image alpine:3.21.5
        $stopping = $true
        Invoke-Engine stop $prefix-web $prefix-app
        Invoke-Engine exec $prefix-mysql sh -ec 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqldump -uroot --single-transaction --routines --events --databases geomine3d > /tmp/backup.sql'
        Invoke-Engine cp $prefix-mysql:/tmp/backup.sql "$dir\mysql.sql"
        Invoke-Engine exec $prefix-mysql rm /tmp/backup.sql
        Invoke-Engine stop -t 120 $prefix-minio $prefix-mysql $prefix-redis
        Invoke-Engine run --rm --network none -v "${mysql}:/db:ro" -v "${minio}:/objects:ro" -v "${dir}:/out" alpine:3.21.5 sh -ec 'tar cf /out/db.tar -C /db . && tar cf /out/objects.tar -C /objects .'
        Get-FileHash -LiteralPath @(Get-ChildItem $dir -File | Select-Object -ExpandProperty FullName) -Algorithm SHA256 | ForEach-Object { "$($_.Hash) $(Split-Path $_.Path -Leaf)" } | Set-Content "$dir\manifest" -Encoding ASCII
        Write-Host "Protected backup $(Split-Path $dir -Leaf)"
        return $dir
    } catch {
        if ($stopping) { Start-OriginalStack }
        # Only remove incomplete files created in this operation's private directory.
        foreach ($name in 'mysql.env','image','storage.env','config','mysql.sql','db.tar','objects.tar','manifest') {
            $part = Join-Path $dir $name
            if (Test-Path -LiteralPath $part) { Remove-Item -LiteralPath $part -Force }
        }
        [IO.Directory]::Delete($dir)
        throw
    }
}
New-Item -Type Directory -Path $vault -Force | Out-Null
Protect-PrivatePath $vault
$config = @()
if (Test-Path $file) { Protect-PrivatePath $file; $config = @(Get-Content $file -Encoding UTF8) }
# The protected journal only names this operation. Old containers keep their IDs and volumes.
function Undo-Storage {
    if (!(Test-Path -LiteralPath $journal)) { return }
    $state = Get-Content -LiteralPath $journal -Raw | ConvertFrom-Json
    $key = $state.id
    if ($key -cnotmatch '^[0-9a-f]{32}$') { throw 'Invalid recovery journal' }
    $old = Join-Path $vault "prior-$key"
    # A forced PowerShell exit can leave the isolated rotation helper holding the clone.
    $helpers = @(docker ps -a --filter "label=geomine.operation=$key" --format '{{.Names}}')
    if ($LASTEXITCODE) { throw 'Cannot inspect rotation helper' }
    if ($helpers -contains "rotate-$key") { Invoke-Engine rm -f "rotate-$key" }
    if ($state.startup) {
        $ids = @(docker ps -aq --filter "label=com.docker.compose.project=$prefix-secure" --filter "label=geomine.operation=$key")
        if ($LASTEXITCODE) { throw 'Cannot inspect pending deployment' }
        foreach ($container in $ids) {
            if ($container -cnotmatch '^[0-9a-f]{12,64}$') { throw 'Invalid operation container' }
            Invoke-Engine rm -f -v $container
        }
    }
    if ($state.hadConfig) {
        [IO.File]::Copy($old,$file,$true)
        Protect-PrivatePath $file
    } elseif (Test-Path -LiteralPath $file) {
        Remove-Item -LiteralPath $file -Force
    }
    if ($state.legacy) {
        $names = @(docker ps -a --format '{{.Names}}')
        if ($LASTEXITCODE) { throw 'Cannot inspect legacy containers' }
        foreach ($service in $services) {
            if ($names -contains "$prefix-$service-$key") {
                Invoke-Engine rename "$prefix-$service-$key" "$prefix-$service"
            }
        }
        Start-OriginalStack
    }
    $volumes = @(docker volume ls -q --filter "label=geomine.operation=$key")
    if ($LASTEXITCODE) { throw 'Cannot inspect migration volumes' }
    foreach ($volume in $volumes) {
        if ($volume -in "geomine-db-$key","geomine-objects-$key") { Invoke-Engine volume rm $volume }
    }
    foreach ($path in "$vault\initial-$key",$journal,$old) {
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
    }
    if ($state.legacy) { Write-Host 'Rollback complete. Original stack healthy.' }
    else { Write-Host 'Storage rollback complete. Check service startup.' }
}
if ($Action -eq 'Rollback') { Undo-Storage; return }
if ($Action -eq 'Commit') {
    if (Test-Path -LiteralPath $journal) { Remove-Item -LiteralPath $journal -Force }
    return
}
if ($Action -eq 'Finalize') {
    if ($config -contains 'ADMIN_BOOTSTRAP_ENABLED=true') {
        Save-Config (@($config | Where-Object { $_ -notmatch '^ADMIN_(PASSWORD|BOOTSTRAP_ENABLED)=' }) + 'ADMIN_BOOTSTRAP_ENABLED=false')
    }
    return
}
if ($Action -eq 'Backup') {
    $dir = New-Snapshot
    Start-OriginalStack
    Write-Host "Snapshot $(Split-Path $dir -Leaf)"
    return
}
if (Test-Path -LiteralPath $journal) {
    $pending = Get-Content -LiteralPath $journal -Raw | ConvertFrom-Json
    if ($pending.restore) {
        if ($Action -ne 'Initialize' -or !$PendingStartup) {
            throw 'Restore awaiting rebuild or explicit Rollback'
        }
        # Restore already prepared the selected snapshot. Never replace it with a fresh migration.
        try {
            $key = $pending.id
            if ($key -cnotmatch '^[0-9a-f]{32}$' -or $config -notcontains "GEOMINE_OPERATION=$key" -or
                $config -notcontains 'SECURITY_SCHEMA=1' -or $config -notcontains "MYSQL_VOLUME=geomine-db-$key" -or
                $config -notcontains "MINIO_VOLUME=geomine-objects-$key") {
                throw 'Interrupted restore or changed volume binding'
            }
            Invoke-Engine volume inspect "geomine-db-$key" "geomine-objects-$key"
            Write-Host 'Resuming protected restore until startup probes pass'
            return
        } catch {
            Undo-Storage
            throw
        }
    }
    Undo-Storage
    $config = @()
    if (Test-Path $file) { $config = @(Get-Content $file -Encoding UTF8) }
}
$legacy = $false
if ($Action -eq 'Initialize') {
    if ($config -contains 'SECURITY_SCHEMA=1') {
        if (@($config -match '^MYSQL_VOLUME=geomine-db-[a-f0-9]{32}$').Count -ne 1 -or
            @($config -match '^MINIO_VOLUME=geomine-objects-[a-f0-9]{32}$').Count -ne 1) {
            throw 'Missing volume binding; restore the protected config'
        }
        foreach ($line in ($config -match '^(MYSQL|MINIO)_VOLUME=')) {
            Invoke-Engine volume inspect ($line.Split('=')[1])
        }
        return
    }
    $volumes = @(docker volume ls -q)
    if ($LASTEXITCODE) { throw 'Cannot inspect volumes' }
    if (($prefix -eq 'geomine3d-java' -and $volumes -match '^geomine-(db|objects)-') -or $config -match '^(MYSQL_VOLUME|MINIO_VOLUME|SECURITY_SCHEMA)=.+') {
        throw 'Existing managed storage detected; restore config before continuing'
    }
    $known = @(docker ps -a --filter "name=$prefix-mysql" --format '{{.Names}}')
    if ($LASTEXITCODE) { throw 'Cannot inspect deployment' }
    $legacy = $known -contains "$prefix-mysql" -or [bool]($volumes -match "^${prefix}_(mysql|minio)-data$")
    Test-Dependencies
    if ($legacy) {
        # A legacy down stops containers without removing their metadata.
        Start-OriginalStack
    }
} else {
    if (!$Snapshot) { throw 'Specify snapshot directory' }
    $legacy = Test-StoppedLegacyStack
}
$id = [guid]::NewGuid().ToString('N')
$db = "geomine-db-$id"
$objects = "geomine-objects-$id"
$prior = Join-Path $vault "prior-$id"
$hadConfig = Test-Path -LiteralPath $file
if ($hadConfig) { [IO.File]::WriteAllBytes($prior,[IO.File]::ReadAllBytes($file)) }
$restore = $Action -eq 'Restore'
$state = @{id=$id; hadConfig=$hadConfig; legacy=$legacy; startup=($restore -or $PendingStartup); restore=$restore}
[IO.File]::WriteAllText($journal,($state | ConvertTo-Json -Compress),$utf8)
try {
    if ($restore) {
        $Snapshot = (Resolve-Path -LiteralPath $Snapshot).Path
        if (@(Get-Content -LiteralPath "$Snapshot\manifest").Count -ne 7) { throw 'Incomplete snapshot' }
        Test-Dependencies
    }
    if ($legacy) {
        if (!$restore) { $Snapshot = New-Snapshot }
        foreach ($service in $services) {
            Invoke-Engine rename "$prefix-$service" "$prefix-$service-$id"
        }
    }
    Invoke-Engine volume create --label "geomine.operation=$id" $db
    Invoke-Engine volume create --label "geomine.operation=$id" $objects
    if ($Snapshot) {
        foreach ($entry in Get-Content "$Snapshot\manifest") {
            $hash,$name = $entry.Split(' ')
            if ((Get-FileHash "$Snapshot\$name").Hash -ne $hash) { throw 'Backup checksum mismatch' }
        }
        $config = @(Get-Content "$Snapshot\config" -Encoding UTF8)
        Invoke-Engine run --rm --network none -v "${db}:/db" -v "${objects}:/objects" -v "${Snapshot}:/in:ro" alpine:3.21.5 sh -ec 'tar xf /in/db.tar -C /db && tar xf /in/objects.tar -C /objects'
    }
    $config = @($config | Where-Object { $_ -notmatch '^(MYSQL|MINIO)_VOLUME=' })
    if ($config -notcontains 'SECURITY_SCHEMA=1') {
        $config = @($config | Where-Object { $_ -match '^(ADMIN_USERNAME|MINIO_BUCKET|VITE_JAVA_(PROJECT_ID|VERSION_ID|API_BASE))=' })
        $secret = @{}
        foreach ($key in 'MYSQL_ROOT_PASSWORD','MYSQL_PASSWORD','MINIO_ROOT_USER','MINIO_ROOT_PASSWORD','MINIO_ACCESS_KEY','MINIO_SECRET_KEY','REDIS_PASSWORD','JWT_SECRET','ADMIN_PASSWORD') {
            $secret[$key] = New-RandomValue
            if ($key -in 'MINIO_SECRET_KEY','MINIO_ROOT_PASSWORD') { $secret[$key] = $secret[$key].Substring(0,40) }
            if ($key -in 'MINIO_ROOT_USER','MINIO_ACCESS_KEY') { $secret[$key] = $secret[$key].Substring(0,20) }
            $config += "$key=$($secret[$key])"
        }
        if ($Snapshot) {
            $image = Get-Content "$Snapshot\image"
            Invoke-Engine run -d --network none --label "geomine.operation=$id" --name "rotate-$id" -v "${db}:/var/lib/mysql" --env-file "$Snapshot\mysql.env" $image
            try {
                Invoke-Engine exec "rotate-$id" sh -ec 'for i in $(seq 1 90); do mysqladmin -uroot ping --silent && exit 0; sleep 2; done; exit 1'
                $sql = "ALTER USER 'root'@'localhost' IDENTIFIED BY '$($secret.MYSQL_ROOT_PASSWORD)', 'geomine3d'@'%' IDENTIFIED BY '$($secret.MYSQL_PASSWORD)'; ALTER USER IF EXISTS 'root'@'%' IDENTIFIED BY '$($secret.MYSQL_ROOT_PASSWORD)';"
                $sql | docker exec -i "rotate-$id" mysql -uroot *> $null
                if ($LASTEXITCODE) { throw 'MySQL rotation failed on clone' }
            } finally { Invoke-Engine stop "rotate-$id"; Invoke-Engine rm "rotate-$id" }
        }
        [IO.File]::WriteAllText("$vault\initial-$id",$secret.ADMIN_PASSWORD,$utf8)
        $config += 'SECURITY_SCHEMA=1','ADMIN_BOOTSTRAP_ENABLED=true'
    }
    $config = @($config | Where-Object { $_ -notmatch '^GEOMINE_OPERATION=' })
    Save-Config ($config + "MYSQL_VOLUME=$db","MINIO_VOLUME=$objects","GEOMINE_OPERATION=$id")
    if ($restore) { Write-Host 'Restore prepared. Run start-docker.bat rebuild or storage.ps1 Rollback.' }
    elseif (!$PendingStartup) { Remove-Item -LiteralPath $journal -Force }
} catch {
    Undo-Storage
    throw
}
