#Requires -RunAsAdministrator
param([Parameter(Mandatory)][string]$Subnet)
$ErrorActionPreference = 'Stop'
$address,$prefix = $Subnet.Split('/')
if ($Subnet -notmatch '^\d+\.\d+\.\d+\.\d+/\d+$' -or [int]$prefix -lt 8 -or [int]$prefix -gt 32) { throw 'Specify a LAN IPv4 CIDR' }
$bytes = [Net.IPAddress]::Parse($address).GetAddressBytes()
[array]::Reverse($bytes)
$size = [math]::Pow(2,32-[int]$prefix)
$start = [math]::Floor([BitConverter]::ToUInt32($bytes,0)/$size)*$size
function Format-Address([uint32]$number) {
    $octets = [BitConverter]::GetBytes($number)
    [array]::Reverse($octets)
    return ($octets -join '.')
}
if ($start -lt $size -or $start+$size -ge 4294967295) { throw 'Invalid range' }
$deny = @("0.0.0.0-$(Format-Address ($start-1))","$(Format-Address ($start+$size))-255.255.255.255",'::/0')
if (Get-NetFirewallProfile | Where-Object Enabled -ne True) { throw 'Enable Windows Firewall on all profiles' }
$group = 'GeoMine3D-LAN'
$old = Get-NetFirewallRule -Group $group -ErrorAction SilentlyContinue
$base = @{ Group=$group; Direction='Inbound'; Protocol='TCP'; Enabled='True' }
New-NetFirewallRule @base -DisplayName 'GeoMine internal' -Action Block -LocalPort 18080,3306,6379,9000,9001 | Out-Null
New-NetFirewallRule @base -DisplayName 'GeoMine other networks' -Action Block -LocalPort 80 -RemoteAddress $deny | Out-Null
New-NetFirewallRule @base -DisplayName 'GeoMine public profile' -Action Block -LocalPort 80 -Profile Public | Out-Null
New-NetFirewallRule @base -DisplayName 'GeoMine HTTP' -Action Allow -LocalPort 80 -Profile Domain,Private -RemoteAddress $Subnet | Out-Null
if ($old) { $old | Remove-NetFirewallRule }
Write-Host "GeoMine HTTP 80 restricted to $Subnet on Domain/Private"
