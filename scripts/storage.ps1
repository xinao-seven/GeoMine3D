param([Parameter(Mandatory)][ValidateSet('Initialize','Backup','Restore','Finalize')]$Action, [string]$Snapshot)
$ErrorActionPreference = 'Stop'
$backend = Join-Path $PSScriptRoot '..\backend-java'
$file = Join-Path $backend '.env'
$vault = Join-Path $backend '.recovery'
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
    if (Test-Path $file) {
        Protect-PrivatePath $file
        [IO.File]::Replace($temp,$file,(Join-Path $vault ([guid]::NewGuid().ToString())))
    } else { [IO.File]::Move($temp,$file) }
    Protect-PrivatePath $file
}
function Start-OriginalStack {
    Invoke-Engine start geomine3d-java-mysql geomine3d-java-minio
    foreach ($service in 'mysql','minio','app','web') {
        if ($service -in 'app','web') { Invoke-Engine start "geomine3d-java-$service" }
        $ready = $false
        for ($attempt = 0; $attempt -lt 90; $attempt++) {
            $health = docker inspect --format '{{.State.Health.Status}}' "geomine3d-java-$service"
            if ($LASTEXITCODE) { throw 'Cannot inspect service health' }
            if ($health -eq 'healthy') { $ready = $true; break }
            Start-Sleep -Seconds 2
        }
        if (!$ready) { throw "Recovery health timeout ($service)" }
    }
}
function New-Snapshot {
    $dir = (New-Item -Type Directory -Path (Join-Path $vault ([guid]::NewGuid().ToString()))).FullName
    $containers = docker inspect geomine3d-java-mysql geomine3d-java-minio | ConvertFrom-Json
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
    Invoke-Engine pull alpine:3.21.5
    try {
        Invoke-Engine stop geomine3d-java-web geomine3d-java-app
        Invoke-Engine exec geomine3d-java-mysql sh -ec 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqldump -uroot --single-transaction --routines --events --databases geomine3d > /tmp/backup.sql'
        Invoke-Engine cp geomine3d-java-mysql:/tmp/backup.sql "$dir\mysql.sql"
        Invoke-Engine exec geomine3d-java-mysql rm /tmp/backup.sql
        Invoke-Engine stop -t 120 geomine3d-java-minio geomine3d-java-mysql
        Invoke-Engine run --rm --network none -v "${mysql}:/db:ro" -v "${minio}:/objects:ro" -v "${dir}:/out" alpine:3.21.5 sh -ec 'tar cf /out/db.tar -C /db . && tar cf /out/objects.tar -C /objects .'
        Get-FileHash -LiteralPath @(Get-ChildItem $dir -File | Select-Object -ExpandProperty FullName) -Algorithm SHA256 | ForEach-Object { "$($_.Hash) $(Split-Path $_.Path -Leaf)" } | Set-Content "$dir\manifest" -Encoding ASCII
        Write-Host "Protected backup $(Split-Path $dir -Leaf)"
        return $dir
    } catch {
        Start-OriginalStack
        throw
    }
}
if ($env:GEOMINE_PREFIX -and $env:GEOMINE_PREFIX -ne 'geomine3d-java') { throw 'Unsupported stack prefix' }
New-Item -Type Directory -Path $vault -Force | Out-Null
Protect-PrivatePath $vault
$config = @()
if (Test-Path $file) { Protect-PrivatePath $file; $config = @(Get-Content $file -Encoding UTF8) }
if ($Action -eq 'Finalize') {
    if ($config -contains 'ADMIN_BOOTSTRAP_ENABLED=true') {
        Save-Config (@($config | Where-Object { $_ -notmatch '^ADMIN_' }) + 'ADMIN_BOOTSTRAP_ENABLED=false')
    }
    return
}
if ($Action -eq 'Backup') {
    $dir = New-Snapshot
    Start-OriginalStack
    Write-Host "Snapshot $(Split-Path $dir -Leaf)"
    return
}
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
    if ($volumes -match '^geomine-(db|objects)-' -or $config -match '^(MYSQL_VOLUME|MINIO_VOLUME|SECURITY_SCHEMA)=.+') {
        throw 'Existing managed storage detected; restore config before continuing'
    }
    $known = @(docker ps -a --filter name=geomine3d-java-mysql --format '{{.Names}}')
    if ($LASTEXITCODE) { throw 'Cannot inspect deployment' }
    if ($known -contains 'geomine3d-java-mysql' -or $volumes -match '^geomine3d-java_(mysql|minio)-data$') { $Snapshot = New-Snapshot }
} else {
    if (!$Snapshot) { throw 'Specify snapshot directory' }
    $Snapshot = (Resolve-Path $Snapshot).Path
    if (@(Get-Content "$Snapshot\manifest").Count -ne 7) { throw 'Incomplete snapshot' }
    $config = @(Get-Content "$Snapshot\config" -Encoding UTF8)
}
$id = [guid]::NewGuid().ToString('N')
$db = "geomine-db-$id"
$objects = "geomine-objects-$id"
Invoke-Engine volume create $db
Invoke-Engine volume create $objects
if ($Snapshot) {
    foreach ($entry in Get-Content "$Snapshot\manifest") {
        $hash,$name = $entry.Split(' ')
        if ((Get-FileHash "$Snapshot\$name").Hash -ne $hash) { throw 'Backup checksum mismatch' }
    }
    Invoke-Engine run --rm --network none -v "${db}:/db" -v "${objects}:/objects" -v "${Snapshot}:/in:ro" alpine:3.21.5 sh -ec 'tar xf /in/db.tar -C /db && tar xf /in/objects.tar -C /objects'
}
$config = @($config | Where-Object { $_ -notmatch '^(MYSQL|MINIO)_VOLUME=' })
if ($config -notcontains 'SECURITY_SCHEMA=1') {
    $config = @($config | Where-Object { $_ -match '^VITE_JAVA_(PROJECT_ID|VERSION_ID|API_BASE)=' })
    $secret = @{}
    foreach ($key in 'MYSQL_ROOT_PASSWORD','MYSQL_PASSWORD','MINIO_ROOT_USER','MINIO_ROOT_PASSWORD','MINIO_ACCESS_KEY','MINIO_SECRET_KEY','REDIS_PASSWORD','JWT_SECRET','ADMIN_PASSWORD') {
        $secret[$key] = New-RandomValue
        if ($key -in 'MINIO_SECRET_KEY','MINIO_ROOT_PASSWORD') { $secret[$key] = $secret[$key].Substring(0,40) }
        if ($key -in 'MINIO_ROOT_USER','MINIO_ACCESS_KEY') { $secret[$key] = $secret[$key].Substring(0,20) }
        $config += "$key=$($secret[$key])"
    }
    if ($Snapshot) {
        $image = Get-Content "$Snapshot\image"
        Invoke-Engine run -d --network none --name "rotate-$id" -v "${db}:/var/lib/mysql" --env-file "$Snapshot\mysql.env" $image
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
Save-Config ($config + "MYSQL_VOLUME=$db","MINIO_VOLUME=$objects")
