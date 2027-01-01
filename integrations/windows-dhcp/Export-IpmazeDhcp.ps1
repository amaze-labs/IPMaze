<#
.SYNOPSIS
  Collects IPv4 scopes, options and reservations from Windows DHCP servers into
  one JSON snapshot per server, for Sync-IpmazeDhcp.ps1.

.DESCRIPTION
  Read-only on DHCP, and it never talks to IPMaze: run it wherever the DHCP
  server can be reached (on the server itself, or on a management host with the
  DhcpServer RSAT module), then carry the files to wherever IPMaze is reachable.
  Runs on Windows PowerShell 5.1 (Windows Server 2019) with no extra software.
  Reading needs membership of the server's "DHCP Users" group, nothing more.

.PARAMETER ComputerName
  DHCP servers to read. Omit on a DHCP server to read the local one.

.PARAMETER OutputDirectory
  Folder for the snapshots, dhcp-<server>.json. Default: .\snapshots

.PARAMETER IncludeLeases
  Also collect active dynamic leases.

.EXAMPLE
  .\Export-IpmazeDhcp.ps1 -ComputerName dhcp01,dhcp02 -OutputDirectory D:\dhcp
#>
[CmdletBinding()]
param(
    [string[]]$ComputerName,
    [string]$OutputDirectory = (Join-Path (Get-Location).Path 'snapshots'),
    [switch]$IncludeLeases
)

$ErrorActionPreference = 'Stop'

if (-not (Get-Command Get-DhcpServerv4Scope -ErrorAction SilentlyContinue)) {
    try { Import-Module DhcpServer }
    catch {
        Write-Host 'ERROR: the DhcpServer module is missing. On a management server: Install-WindowsFeature RSAT-DHCP'
        exit 2
    }
}

function ConvertTo-OptionList($Options) {
    foreach ($option in @($Options)) {
        if ($null -eq $option) { continue }
        [ordered]@{
            id     = [int]$option.OptionId
            name   = [string]$option.Name
            values = @(@($option.Value) | ForEach-Object { [string]$_ })
        }
    }
}

function Get-ScopeData($Scope, $Target) {
    $id = $Scope.ScopeId.ToString()
    $data = [ordered]@{
        scopeId              = $id
        subnetMask           = $Scope.SubnetMask.ToString()
        name                 = [string]$Scope.Name
        description          = [string]$Scope.Description
        state                = [string]$Scope.State
        startRange           = $Scope.StartRange.ToString()
        endRange             = $Scope.EndRange.ToString()
        leaseDurationSeconds = [long]$Scope.LeaseDuration.TotalSeconds
        options              = @(ConvertTo-OptionList (Get-DhcpServerv4OptionValue @Target -ScopeId $id))
        exclusions           = @(
            foreach ($range in @(Get-DhcpServerv4ExclusionRange @Target -ScopeId $id)) {
                if ($null -eq $range) { continue }
                [ordered]@{ start = $range.StartRange.ToString(); end = $range.EndRange.ToString() }
            }
        )
        reservations         = @(
            foreach ($r in @(Get-DhcpServerv4Reservation @Target -ScopeId $id)) {
                if ($null -eq $r) { continue }
                [ordered]@{
                    ip          = $r.IPAddress.ToString()
                    clientId    = [string]$r.ClientId
                    name        = [string]$r.Name
                    description = [string]$r.Description
                }
            }
        )
        leases               = @()
    }
    if ($IncludeLeases) {
        $data.leases = @(
            foreach ($lease in @(Get-DhcpServerv4Lease @Target -ScopeId $id)) {
                # 'Active' only: the reservation states are the reservations above.
                if ($null -eq $lease -or [string]$lease.AddressState -ne 'Active') { continue }
                [ordered]@{
                    ip       = $lease.IPAddress.ToString()
                    clientId = [string]$lease.ClientId
                    hostName = [string]$lease.HostName
                }
            }
        )
    }
    return $data
}

New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
$OutputDirectory = (Resolve-Path -LiteralPath $OutputDirectory).ProviderPath

# `powershell.exe -File` (a scheduled task) hands "a,b" over as one string.
$targets = @($ComputerName | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($targets.Count -eq 0) { $targets = @('') }
$failed = $false

foreach ($server in $targets) {
    # No -ComputerName for the local server: it needs no remote management.
    # ErrorAction on each call: the DhcpServer cmdlets are module functions, which
    # do not see this script's $ErrorActionPreference. A failed query must fail.
    $target = @{ ErrorAction = 'Stop' }
    $serverName = [Environment]::MachineName
    if ($server) {
        $target.ComputerName = $server
        $serverName = $server
    }
    try {
        $scopes = @(Get-DhcpServerv4Scope @target)
        $serverOptions = @(ConvertTo-OptionList (Get-DhcpServerv4OptionValue @target))
    }
    catch {
        # Nothing is written: the previous snapshot stays and grows stale.
        Write-Host "ERROR: ${serverName}: $($_.Exception.Message)"
        $failed = $true
        continue
    }

    $errors = New-Object System.Collections.Generic.List[string]
    $collected = New-Object System.Collections.Generic.List[object]
    foreach ($scope in $scopes) {
        if ($null -eq $scope) { continue }
        try { $collected.Add((Get-ScopeData $scope $target)) }
        catch {
            $errors.Add("scope $($scope.ScopeId): $($_.Exception.Message)")
            Write-Host "ERROR: ${serverName}: $($errors[$errors.Count - 1])"
            $failed = $true
        }
    }

    $snapshot = [ordered]@{
        format        = 'ipmaze-windows-dhcp'
        version       = 1
        server        = $serverName
        collectedAt   = [DateTime]::UtcNow.ToString('o')
        includesLeases = [bool]$IncludeLeases
        complete      = ($errors.Count -eq 0)
        errors        = @($errors.ToArray())
        serverOptions = $serverOptions
        scopes        = @($collected.ToArray())
    }

    $file = Join-Path $OutputDirectory ('dhcp-' + ($serverName -replace '[^A-Za-z0-9._-]', '_').ToLowerInvariant() + '.json')
    $temp = "$file.tmp"
    $json = ConvertTo-Json -InputObject $snapshot -Depth 10
    [IO.File]::WriteAllText($temp, $json, (New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $temp -Destination $file -Force
    Write-Host "${serverName}: $($collected.Count) scope(s) written to $file"
}

if ($failed) { exit 1 }
exit 0
