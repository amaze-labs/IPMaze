# Stands in for the DhcpServer module: runs the real collector against the
# data of the JSON file in $env:FAKE_DHCP, one key per server.
param([string]$Collector, [string]$OutputDirectory, [string]$Servers, [switch]$IncludeLeases)

$fake = Get-Content -LiteralPath $env:FAKE_DHCP -Raw -Encoding UTF8 | ConvertFrom-Json

function Get-FakeServer($Name) {
    if (-not $Name) { $Name = 'localhost' }
    $server = $fake.PSObject.Properties[$Name]
    if (-not $server) { throw "RPC server unavailable: $Name" }
    $server.Value
}
function Get-FakeScope($Name, $Id) { (Get-FakeServer $Name).scopes | Where-Object { $_.id -eq $Id } }
function New-Options($Options) {
    if (-not $Options) { return }
    foreach ($p in $Options.PSObject.Properties) {
        [pscustomobject]@{ OptionId = [int]$p.Name; Name = "option $($p.Name)"; Value = @($p.Value) }
    }
}
function Get-DhcpServerv4Scope {
    [CmdletBinding()] param($ComputerName)
    foreach ($s in (Get-FakeServer $ComputerName).scopes) {
        [pscustomobject]@{
            ScopeId = $s.id; SubnetMask = $s.mask; Name = $s.name; Description = $s.description
            State = 'Active'; StartRange = $s.start; EndRange = $s.end; LeaseDuration = (New-TimeSpan -Days 8)
        }
    }
}
function Get-DhcpServerv4OptionValue {
    [CmdletBinding()] param($ComputerName, $ScopeId)
    if ($ScopeId) { New-Options (Get-FakeScope $ComputerName $ScopeId).options }
    else { New-Options (Get-FakeServer $ComputerName).options }
}
function Get-DhcpServerv4ExclusionRange {
    [CmdletBinding()] param($ComputerName, $ScopeId)
    foreach ($x in (Get-FakeScope $ComputerName $ScopeId).exclusions) {
        if ($x) { [pscustomobject]@{ StartRange = $x[0]; EndRange = $x[1] } }
    }
}
function Get-DhcpServerv4Reservation {
    [CmdletBinding()] param($ComputerName, $ScopeId)
    if ((Get-FakeScope $ComputerName $ScopeId).fail) {
        # Non-terminating, as a real cmdlet's: it stops only if the caller asked.
        $ErrorActionPreference = 'Continue'
        if ($PSBoundParameters.ContainsKey('ErrorAction')) { $ErrorActionPreference = $PSBoundParameters['ErrorAction'] }
        Write-Error 'access denied'
        return
    }
    foreach ($r in (Get-FakeScope $ComputerName $ScopeId).reservations) {
        if ($r) { [pscustomobject]@{ IPAddress = $r.ip; ClientId = $r.mac; Name = $r.name; Description = $r.description } }
    }
}
function Get-DhcpServerv4Lease {
    [CmdletBinding()] param($ComputerName, $ScopeId)
    foreach ($l in (Get-FakeScope $ComputerName $ScopeId).leases) {
        if ($l) { [pscustomobject]@{ IPAddress = $l.ip; ClientId = $l.mac; HostName = $l.name; AddressState = $l.state } }
    }
}

$arguments = @{ OutputDirectory = $OutputDirectory; IncludeLeases = $IncludeLeases }
if ($Servers) { $arguments.ComputerName = $Servers -split ',' }
& $Collector @arguments
exit $LASTEXITCODE
