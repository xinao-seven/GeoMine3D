# Windows PowerShell 5.1 regression test. Only local Git repositories and a stub deploy script.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..").Path
$fixture = Join-Path $root ('backend-java\target\checkout-test-' + [guid]::NewGuid().ToString('N'))
$source = Join-Path $fixture 'source'
$checkout = Join-Path $fixture 'checkout'
$step = Join-Path $fixture 'step.ps1'
New-Item -Type Directory -Path "$source\scripts" -Force | Out-Null
$workflow = Get-Content "$root\.github\workflows\ci-cd.yml" -Raw -Encoding UTF8
$body = [regex]::Match($workflow, '(?ms)^          # NOTE: Keep this inline PowerShell.*?(?=^      - name: Show deploy record)').Value
if (!$body -or $body -match '[^\x00-\x7f]') { throw 'Missing or non-ASCII deploy step' }
# Replace only the nested deployment process. Never execute a real deployment.
@'
param($FixtureDir, $FixtureSha)
$env:DEPLOY_REPO_DIR = $FixtureDir
$env:DEPLOY_PROXY = ''
$env:GITHUB_SHA = $FixtureSha
function powershell.exe {
    param($File, $ExpectedSha, $RepoDir)
    if ($File -ne "$FixtureDir\scripts\ci-deploy.ps1" -or $ExpectedSha -ne $FixtureSha -or $RepoDir -ne $FixtureDir) {
        throw 'Unexpected deployment arguments'
    }
    Set-Content "$RepoDir\called" $ExpectedSha
    $global:LASTEXITCODE = 0
}
'@ | Set-Content $step -Encoding ASCII
Add-Content $step $body -Encoding ASCII
Set-Content "$source\scripts\ci-deploy.ps1" 'exit 2' -Encoding ASCII
function Invoke-LocalGit {
    $ErrorActionPreference = 'Continue'
    $out = & git -c user.name=Fixture -c user.email=fixture@example.invalid @args 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'Local fixture setup failed' }
    return $out
}
function Invoke-Step {
    $ErrorActionPreference = 'Continue'
    & powershell.exe -NoProfile -File $step $checkout $sha *> $log
    return $LASTEXITCODE
}
Invoke-LocalGit init -q -b dev $source
Invoke-LocalGit -C $source add scripts/ci-deploy.ps1
Invoke-LocalGit -C $source commit -qm first
Invoke-LocalGit clone -q $source $checkout
Invoke-LocalGit -C $checkout checkout -qb other
Set-Content "$checkout\untracked" 'keep'
Invoke-LocalGit -C $source commit --allow-empty -qm second
$sha = Invoke-LocalGit -C $source rev-parse HEAD
$log = Join-Path $fixture 'success.log'
if ((Invoke-Step) -ne 0) { throw "Fetch progress interrupted checkout. See $log" }
if ((Invoke-LocalGit -C $checkout branch --show-current) -ne 'dev' -or
    (Invoke-LocalGit -C $checkout rev-parse HEAD) -ne $sha -or
    (Get-Content "$checkout\called") -ne $sha -or (Get-Content "$checkout\untracked") -ne 'keep') {
    throw 'Unexpected checkout or stub invocation'
}
Invoke-LocalGit -C $checkout remote set-url origin "$fixture\missing"
$log = Join-Path $fixture 'failure.log'
if ((Invoke-Step) -eq 0 -or !(Select-String -Path $log -SimpleMatch 'git fetch origin dev failed (exit=')) {
    throw 'Non-zero Git exit was not reported'
}
Write-Host 'Local fetch, checkout, reset, HEAD, untracked file, deploy stub and failure handling passed.'
