# Run without elevation. Preview and WhatIf never install firewall rules.
$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot 'configure-firewall.ps1'
foreach ($case in @(
    @{ Cidr='10.4.61.128/25'; Before='10.4.61.127'; After='10.4.62.0' }
    @{ Cidr='192.168.50.0/24'; Before='192.168.49.255'; After='192.168.51.0' }
    @{ Cidr='10.4.61.152/32'; Before='10.4.61.151'; After='10.4.61.153' }
)) {
    $rule = & $scriptPath -Subnet $case.Cidr -Preview
    $ranges = $rule.RemoteAddress
    if ($rule.Action -ne 'Block' -or $rule.LocalPort -ne 80 -or $rule.Direction -ne 'Inbound' -or
        $rule.Protocol -ne 'TCP' -or $rule.Group -ne 'GeoMine3D-LAN' -or
        $ranges -isnot [string[]] -or $ranges.Count -ne 3 -or
        $ranges[0] -ne "0.0.0.0-$($case.Before)" -or $ranges[1] -ne "$($case.After)-255.255.255.255") {
        throw "Invalid IPv4 complement or rule parameters for $($case.Cidr)"
    }
    $ends = $ranges[2].Split('-')
    if ($ends.Count -ne 2 -or [ipaddress]$ends[0] -ne [ipaddress]::IPv6Any -or
        [BitConverter]::ToString(([ipaddress]$ends[1]).GetAddressBytes()) -ne (('FF-' * 15) + 'FF')) {
        throw 'Expected the entire IPv6 address range'
    }
    NetSecurity\New-NetFirewallRule @rule -WhatIf
}
Write-Host 'Firewall range and parameter checks passed. No rules applied.'
