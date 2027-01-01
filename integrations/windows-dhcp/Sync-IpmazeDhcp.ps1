<#
.SYNOPSIS
  Writes the snapshots of Export-IpmazeDhcp.ps1 into IPMaze.

.DESCRIPTION
  Scopes become networks, reservations become hosts with a `reserved`
  interface, and (optionally) active leases become hosts with a `dhcp`
  interface. Names that match applianceByName become routers, switches or
  access points instead, and roleByName sets a host's role. The same subnet at
  two sites is two networks. It writes only rows whose external_source is its
  own, and never deletes a network. Runs on Windows PowerShell 5.1 or PowerShell 7.

.PARAMETER ConfigPath
  JSON configuration, see config.example.json.

.PARAMETER SnapshotPath
  Folder of snapshots. Overrides snapshotPath of the configuration.

.PARAMETER TokenFile
  A SecureString saved with Export-Clixml, used when IPMAZE_TOKEN is not set.

.PARAMETER DryRun
  Say what would change; write nothing.

.PARAMETER Prune
  Delete the hosts and appliances this script created whose reservation (or
  lease) is gone, and make a host that applianceByName now matches again as an
  appliance. Without it nothing is deleted.

.PARAMETER Force
  Let -Prune delete more than half of what this script owns.

.EXAMPLE
  .\Sync-IpmazeDhcp.ps1 -ConfigPath .\config.json -DryRun
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$ConfigPath,
    [string]$SnapshotPath,
    [string]$TokenFile,
    [switch]$DryRun,
    [switch]$Prune,
    [switch]$Force
)

Set-StrictMode -Version 1
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$script:Stats = [ordered]@{ created = 0; updated = 0; deleted = 0; skipped = 0; warnings = 0; errors = 0 }

function Write-Log([string]$Message, [string]$Level = 'INFO') {
    if ($Level -eq 'WARN') { $script:Stats.warnings++ }
    if ($Level -eq 'ERROR') { $script:Stats.errors++ }
    Write-Host ('{0} {1,-5} {2}' -f [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ'), $Level, $Message)
}

function Stop-Config([string]$Message) {
    Write-Log "configuration: $Message" 'ERROR'
    exit 2
}

# A property that may be absent, of an object read from JSON.
function Get-Prop($Object, [string]$Name, $Default = $null) {
    if ($null -eq $Object) { return $Default }
    $property = $Object.PSObject.Properties[$Name]
    if ($null -eq $property -or $null -eq $property.Value) { return $Default }
    return $property.Value
}

# ---- addresses ---------------------------------------------------------

function ConvertTo-IpNumber([string]$Address) {
    if ($Address -notmatch '^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$') { return $null }
    $bytes = [Net.IPAddress]::Parse($Address).GetAddressBytes()
    [Array]::Reverse($bytes)
    return [long][BitConverter]::ToUInt32($bytes, 0)
}

function ConvertFrom-IpNumber([long]$Number) {
    return '{0}.{1}.{2}.{3}' -f (($Number -shr 24) -band 255), (($Number -shr 16) -band 255), (($Number -shr 8) -band 255), ($Number -band 255)
}

function Get-Subnet([string]$Address, [string]$Mask) {
    $ip = ConvertTo-IpNumber $Address
    $m = ConvertTo-IpNumber $Mask
    if ($null -eq $ip -or $null -eq $m) { return $null }
    $inverse = [long]4294967295 - $m
    if (($inverse -band ($inverse + 1)) -ne 0) { return $null }
    $prefix = ([Convert]::ToString($m, 2) -replace '0', '').Length
    $network = $ip -band $m
    return [pscustomobject]@{
        Cidr      = "$(ConvertFrom-IpNumber $network)/$prefix"
        Network   = $network
        Broadcast = $network + $inverse
        Prefix    = $prefix
    }
}

function Test-HostAddress($Subnet, [string]$Address) {
    $n = ConvertTo-IpNumber $Address
    if ($null -eq $n) { return $false }
    if ($Subnet.Prefix -ge 31) { return ($n -ge $Subnet.Network -and $n -le $Subnet.Broadcast) }
    return ($n -gt $Subnet.Network -and $n -lt $Subnet.Broadcast)
}

function ConvertTo-Mac([string]$ClientId) {
    $hex = ($ClientId -replace '[-:. ]', '').ToUpperInvariant()
    if ($hex -notmatch '^[0-9A-F]{12}$') { return $null }
    return ($hex -replace '(..)(?!$)', '$1:')
}

# ---- text --------------------------------------------------------------

function Limit-Text([string]$Text, [int]$Length) {
    $clean = ($Text -replace '[\x00-\x1F\x7F]+', ' ').Trim()
    if ($clean.Length -gt $Length) { $clean = $clean.Substring(0, $Length).Trim() }
    return $clean
}

function Get-HostName([string]$Name, [string]$Fallback) {
    $text = Limit-Text $Name 255
    if (-not $text) { return $Fallback }
    # printer01.corp.example -> printer01; "1st.floor printer" is left alone.
    if ($text -match '^([A-Za-z0-9_-]*[A-Za-z_-][A-Za-z0-9_-]*)(\.[A-Za-z0-9_-]+)+\.?$') { $text = $Matches[1] }
    return Limit-Text $text 64
}

# ---- IPMaze API ----------------------------------------------------------

function Get-ErrorText($ErrorRecord) {
    $status = $null
    $response = $ErrorRecord.Exception.PSObject.Properties['Response']
    if ($response -and $response.Value) { $status = [int]$response.Value.StatusCode }
    $detail = $ErrorRecord.Exception.Message
    if ($ErrorRecord.ErrorDetails -and $ErrorRecord.ErrorDetails.Message) {
        try {
            $body = $ErrorRecord.ErrorDetails.Message | ConvertFrom-Json
            $value = Get-Prop $body 'detail'
            if ($value -is [string]) { $detail = $value }
            elseif ($null -ne $value) { $detail = (@($value) | ForEach-Object { "$($_.msg) ($($_.type))" }) -join '; ' }
        }
        catch { $detail = $ErrorRecord.Exception.Message }
    }
    if ($status) { return "HTTP ${status}: $detail" }
    return $detail
}

function Invoke-Ipmaze([string]$Method, [string]$Path, $Body) {
    $request = @{
        Uri                = $script:BaseUrl + $Path
        Method             = $Method
        Headers            = $script:Headers
        UseBasicParsing    = $true
        # A followed redirect would send the token to another server.
        MaximumRedirection = 0
        TimeoutSec         = 60
    }
    if ($null -ne $Body) {
        $json = ConvertTo-Json -InputObject $Body -Depth 6
        # Bytes: Windows PowerShell would otherwise send a string as Latin-1.
        $request.Body = [Text.Encoding]::UTF8.GetBytes($json)
        $request.ContentType = 'application/json; charset=utf-8'
    }
    $response = Invoke-WebRequest @request
    if ([int]$response.StatusCode -ge 300) { throw "HTTP $([int]$response.StatusCode): redirect not followed, check ipmazeUrl" }
    # Read as UTF-8: Windows PowerShell guesses Latin-1.
    $text = [Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray())
    if ($text.TrimStart() -notmatch '^[\[\{]') { throw 'the answer is not JSON: check ipmazeUrl, or the gateway in front of IPMaze' }
    $data = $text | ConvertFrom-Json
    return $data
}

# A change to IPMaze. Returns the answer, or $null on a dry run.
function Invoke-Change([string]$Method, [string]$Path, $Body, [string]$What, [string]$Counter) {
    if ($DryRun) {
        Write-Log "dry run: would $What"
        $script:Stats[$Counter]++
        return $null
    }
    $result = Invoke-Ipmaze $Method $Path $Body
    Write-Log $What
    $script:Stats[$Counter]++
    return $result
}

# A quoted "false" is a true string: refuse anything but a JSON boolean.
function Get-Switch([string]$Name) {
    $value = Get-Prop $config $Name $false
    if ($value -isnot [bool]) { Stop-Config "$Name must be true or false, without quotes" }
    return $value
}

# ---- configuration -------------------------------------------------------

try { $config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json }
catch { Stop-Config "cannot read ${ConfigPath}: $($_.Exception.Message)" }

$script:BaseUrl = $env:IPMAZE_URL
if (-not $script:BaseUrl) { $script:BaseUrl = Get-Prop $config 'ipmazeUrl' }
if (-not $script:BaseUrl) { Stop-Config 'set ipmazeUrl or IPMAZE_URL' }
$script:BaseUrl = $script:BaseUrl.TrimEnd('/')
if ($script:BaseUrl -notmatch '^https?://') { Stop-Config 'ipmazeUrl must start with https://' }
if ($script:BaseUrl -match '^http://') { Write-Log 'ipmazeUrl is http://: the token travels unencrypted. Use https://' 'WARN' }

$token = $env:IPMAZE_TOKEN
if (-not $token -and $TokenFile) {
    try {
        $secure = Import-Clixml -LiteralPath $TokenFile
        $token = (New-Object Net.NetworkCredential('', $secure)).Password
    }
    catch { Stop-Config "cannot read the token file (it opens only for the account and computer that made it)" }
}
if (-not $token) { Stop-Config 'set IPMAZE_TOKEN, or pass -TokenFile' }
$token = $token.Trim()
if ($token -notmatch '^ipmzt?_[A-Za-z0-9_-]+$') { Stop-Config 'the token is not an IPMaze API token (ipmz_... or ipmzt_...)' }

$script:Headers = @{}
if ($env:IPMAZE_EXTRA_HEADERS) {
    try {
        foreach ($property in ($env:IPMAZE_EXTRA_HEADERS | ConvertFrom-Json).PSObject.Properties) {
            if ($property.Name -in @('Authorization', 'X-Tenant-ID', 'Content-Type')) { Stop-Config "IPMAZE_EXTRA_HEADERS may not set $($property.Name)" }
            $script:Headers[$property.Name] = [string]$property.Value
        }
    }
    catch { Stop-Config 'IPMAZE_EXTRA_HEADERS is not a JSON object of headers' }
}
$script:Headers['Authorization'] = "Bearer $token"
$tenant = Get-Prop $config 'tenantId'
if ($tenant) { $script:Headers['X-Tenant-ID'] = [string]$tenant }

# 0 is "the system decides"; adding to it would narrow it to TLS 1.2 alone.
if ([int][Net.ServicePointManager]::SecurityProtocol -ne 0) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
}

$source = [string](Get-Prop $config 'externalSource' 'windows-dhcp')
if ($source.Length -gt 32) { Stop-Config 'externalSource is at most 32 characters' }
if (-not $SnapshotPath) { $SnapshotPath = Get-Prop $config 'snapshotPath' }
if (-not $SnapshotPath) { Stop-Config 'set snapshotPath or pass -SnapshotPath' }
if (-not (Test-Path -LiteralPath $SnapshotPath -PathType Container)) { Stop-Config "no snapshot folder $SnapshotPath" }
$maxAge = [double](Get-Prop $config 'maxSnapshotAgeHours' 48)
$syncLeases = Get-Switch 'includeLeases'
$pruning = [bool]$Prune -or (Get-Switch 'prune')
$include = @(Get-Prop $config 'includeScopes' @())
$exclude = @(Get-Prop $config 'excludeScopes' @())
$scopeSettings = Get-Prop $config 'scopes'
$servers = @(Get-Prop $config 'servers' @())

# {"regex": "value"} on the host name, case-insensitive, the first match wins.
function Get-Rules([string]$Name, [string]$Alias, [string[]]$Allowed) {
    $map = Get-Prop $config $Name (Get-Prop $config $Alias)
    if ($null -eq $map) { return }
    if ($map -isnot [pscustomobject]) { Stop-Config "$Name must be an object of `"regex`": `"value`"" }
    foreach ($property in $map.PSObject.Properties) {
        $value = ([string]$property.Value).ToLowerInvariant()
        if ($value -in @('access point', 'access_point')) { $value = 'ap' }
        if ($value -notin $Allowed) { Stop-Config "${Name}: '$($property.Value)' is not one of $($Allowed -join ', ')" }
        try { $regex = New-Object Text.RegularExpressions.Regex($property.Name, [Text.RegularExpressions.RegexOptions]::IgnoreCase) }
        catch { Stop-Config "${Name}: '$($property.Name)' is not a regular expression" }
        [pscustomobject]@{ Regex = $regex; Value = $value }
    }
}
$applianceRules = @(Get-Rules 'applianceByName' 'appliance_by_name' @('router', 'switch', 'ap'))
$roleRules = @(Get-Rules 'roleByName' 'role_by_name' @('server', 'storage', 'power', 'workstation', 'printer', 'media', 'surveillance', 'smart_home', 'mobile', 'other'))
Write-Log "name rules read: $($applianceRules.Count) for appliances, $($roleRules.Count) for host roles"
if ($applianceRules.Count -eq 0) { Write-Log 'no applianceByName in the configuration: every device is recorded as a host' }
if ($servers.Count -eq 0) { Stop-Config 'list at least one server in servers' }
foreach ($server in $servers) {
    if (-not (Get-Prop $server 'name')) { Stop-Config 'every entry of servers needs a name' }
}

# ---- snapshots -------------------------------------------------------------

$snapshots = @{}
foreach ($file in @(Get-ChildItem -LiteralPath $SnapshotPath -Filter '*.json' -File)) {
    try {
        $snapshot = Get-Content -LiteralPath $file.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
        if ((Get-Prop $snapshot 'format') -ne 'ipmaze-windows-dhcp' -or (Get-Prop $snapshot 'version') -ne 1) { continue }
        $when = $snapshot.collectedAt
        # PowerShell 7 reads the date as a DateTime, 5.1 leaves a string.
        if ($when -isnot [DateTime]) {
            $when = [DateTime]::Parse($when, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)
        }
        $snapshot | Add-Member -NotePropertyName when -NotePropertyValue $when.ToUniversalTime()
        $key = ([string]$snapshot.server).ToLowerInvariant()
        if (-not $snapshots.ContainsKey($key) -or $snapshots[$key].when -lt $snapshot.when) { $snapshots[$key] = $snapshot }
    }
    catch { Write-Log "unreadable snapshot $($file.Name): $($_.Exception.Message)" 'WARN' }
}

$complete = $true
$usable = New-Object System.Collections.Generic.List[object]
foreach ($server in $servers) {
    $key = ([string]$server.name).ToLowerInvariant()
    if (-not $snapshots.ContainsKey($key)) {
        Write-Log "no snapshot for server $($server.name)" 'WARN'
        $complete = $false
        continue
    }
    $snapshot = $snapshots[$key]
    $age = ([DateTime]::UtcNow - $snapshot.when).TotalHours
    if ($age -gt $maxAge) {
        Write-Log ('snapshot of {0} is {1:N0} hours old (limit {2}): not used' -f $server.name, $age, $maxAge) 'WARN'
        $complete = $false
        continue
    }
    if (-not (Get-Prop $snapshot 'complete' $false)) {
        Write-Log "snapshot of $($server.name) has collection errors: $((@($snapshot.errors)) -join '; ')" 'WARN'
        $complete = $false
    }
    $usable.Add([pscustomobject]@{ Server = $server; Data = $snapshot })
}
if ($usable.Count -eq 0) {
    Write-Log 'no usable snapshot: nothing to do' 'ERROR'
    exit 1
}

# ---- what IPMaze should hold -----------------------------------------------

function Get-OptionValues($Scope, $ServerOptions, [int]$Id) {
    foreach ($list in @(@($Scope.options), @($ServerOptions))) {
        foreach ($option in $list) {
            if ($null -ne $option -and [int]$option.id -eq $Id) { return @($option.values) }
        }
    }
    return @()
}

# By subnet AND site: private ranges repeat, and IPMaze holds one per site.
$desired = [ordered]@{}
$protected = @{}    # subnets whose hosts -Prune must leave alone

foreach ($item in $usable) {
    $data = $item.Data
    $name = [string]$item.Server.name
    foreach ($scope in @($data.scopes)) {
        if ($null -eq $scope) { continue }
        $subnet = Get-Subnet $scope.scopeId $scope.subnetMask
        if ($null -eq $subnet) { Write-Log "${name}: invalid scope $($scope.scopeId)" 'WARN'; continue }
        $cidr = $subnet.Cidr
        if (($include.Count -gt 0 -and $include -notcontains $cidr) -or $exclude -contains $cidr) {
            $protected[$cidr] = $true
            continue
        }
        $settings = Get-Prop $scopeSettings $cidr
        $site = Get-Prop $settings 'site' (Get-Prop $item.Server 'site')
        if (-not $site) {
            Write-Log "${cidr}: no site: set one on server $name or under scopes" 'WARN'
            $protected[$cidr] = $true
            continue
        }
        $place = "$cidr|$site"
        if (-not $desired.Contains($place)) {
            $desired[$place] = [pscustomobject]@{
                Cidr = $cidr; Subnet = $subnet; Site = [string]$site; Vlan = (Get-Prop $settings 'vlan')
                Name = ''; Start = $null; End = $null; Gateway = $null; Dns = @(); Notes = [ordered]@{}
                Exclusions = [ordered]@{}; Servers = New-Object System.Collections.Generic.List[string]
                Active = $false; Reservations = [ordered]@{}; Leases = [ordered]@{}
            }
        }
        $net = $desired[$place]
        $net.Servers.Add($name)
        if ([string]$scope.state -eq 'Active') { $net.Active = $true }
        if (-not $net.Name) {
            $net.Name = Limit-Text $scope.name 200
            if ($scope.description) { $net.Name = Limit-Text "$($net.Name) - $($scope.description)" 300 }
        }

        # The pool. Failover partners report the same one; a split scope two parts.
        $start = ConvertTo-IpNumber $scope.startRange
        $end = ConvertTo-IpNumber $scope.endRange
        if ($null -ne $start -and $null -ne $end -and $start -le $end -and $start -ge $subnet.Network -and $end -le $subnet.Broadcast) {
            if ($null -eq $net.Start -or $start -lt $net.Start) { $net.Start = $start }
            if ($null -eq $net.End -or $end -gt $net.End) { $net.End = $end }
        }

        $router = @(Get-OptionValues $scope $data.serverOptions 3) | Select-Object -First 1
        if ($router -and (Test-HostAddress $subnet $router)) {
            if ($net.Gateway -and $net.Gateway -ne $router) { Write-Log "${cidr}: servers give different routers; keeping $($net.Gateway)" 'WARN' }
            else { $net.Gateway = [string]$router }
        }
        $dns = @(Get-OptionValues $scope $data.serverOptions 6 | Where-Object { $null -ne (ConvertTo-IpNumber $_) -and $_ -ne '0.0.0.0' })
        if ($dns.Count -gt 0 -and @($net.Dns).Count -eq 0) { $net.Dns = $dns }

        # Options IPMaze has no field for go into the description.
        foreach ($pair in @(@(15, 'domain'), @(42, 'NTP'), @(66, 'TFTP'), @(67, 'boot file'))) {
            $values = @(Get-OptionValues $scope $data.serverOptions $pair[0])
            if ($values.Count -gt 0 -and -not $net.Notes.Contains($pair[1])) { $net.Notes[$pair[1]] = $values -join ', ' }
        }
        $lease = [long](Get-Prop $scope 'leaseDurationSeconds' 0)
        if ($lease -gt 0 -and -not $net.Notes.Contains('lease')) {
            $net.Notes['lease'] = [TimeSpan]::FromSeconds($lease).ToString()
        }
        foreach ($range in @($scope.exclusions)) {
            if ($null -ne $range) { $net.Exclusions["$($range.start)-$($range.end)"] = $true }
        }

        foreach ($r in @($scope.reservations)) {
            if ($null -eq $r) { continue }
            if (-not (Test-HostAddress $subnet $r.ip)) { Write-Log "${cidr}: reservation $($r.ip) is not a host address of the subnet" 'WARN'; continue }
            $mac = ConvertTo-Mac $r.clientId
            if ($net.Reservations.Contains([string]$r.ip)) {
                if ($net.Reservations[[string]$r.ip].Mac -ne $mac) { Write-Log "${cidr}: servers reserve $($r.ip) for different clients; keeping the first" 'WARN' }
                continue
            }
            $key = $r.ip
            if ($mac) { $key = $mac }
            if (@($net.Reservations.Values | Where-Object { $_.Id -eq "$cidr|$key" }).Count -gt 0) {
                Write-Log "${cidr}: $key is reserved at two addresses; $($r.ip) is left out" 'WARN'
                continue
            }
            $net.Reservations[[string]$r.ip] = [pscustomobject]@{
                Ip = [string]$r.ip; Mac = $mac; Id = "$cidr|$key"; Name = [string]$r.name
                Description = [string]$r.description
            }
        }
        foreach ($l in @($scope.leases)) {
            if ($null -eq $l) { continue }
            $mac = ConvertTo-Mac $l.clientId
            if ($mac -and -not $net.Leases.Contains($mac)) {
                $net.Leases[$mac] = [pscustomobject]@{ Mac = $mac; Id = "lease|$cidr|$mac"; Name = [string]$l.hostName }
            }
        }
    }
}

$sitesOf = @{}           # subnet -> the sites DHCP has it at
foreach ($net in @($desired.Values)) { $sitesOf[$net.Cidr] = @($sitesOf[$net.Cidr] | Where-Object { $_ }) + $net.Site }
foreach ($cidr in @($sitesOf.Keys)) {
    if ($sitesOf[$cidr].Count -gt 1) {
        Write-Log "${cidr}: on servers of different sites ($($sitesOf[$cidr] -join ', ')), so a network at each. If they are failover partners, give it one site under scopes"
    }
}

# ---- what IPMaze holds -------------------------------------------------------

try {
    $sites = @(Invoke-Ipmaze 'GET' '/api/sites')
    $networks = @(Invoke-Ipmaze 'GET' '/api/networks')
    $hosts = @(Invoke-Ipmaze 'GET' '/api/hosts/overview')
    $applianceRows = @(Invoke-Ipmaze 'GET' '/api/appliances/overview')
}
catch {
    Write-Log "cannot read IPMaze: $(Get-ErrorText $_)" 'ERROR'
    exit 1
}

$siteNetworks = @{}      # subnet -> its networks, a mesh's range left out
foreach ($n in $networks) {
    if ($n -and $n.kind -ne 'mesh') { $siteNetworks[$n.subnet] = @($siteNetworks[$n.subnet] | Where-Object { $_ }) + $n }
}

# The networks of a record of ours that have the subnet its external_id names.
function Get-HomeNetworks($Row) {
    $parts = ([string]$Row.external_id) -split '\|'
    $cidr = $parts[0]
    if ($cidr -eq 'lease') { $cidr = $parts[1] }
    # An appliance has a management network, a host those of its interfaces.
    if ($Row.PSObject.Properties['hostname']) { $all = @($Row.interfaces | Where-Object { $_ } | ForEach-Object { $_.network }) }
    else { $all = @($Row.management_network) }
    return @($all | Where-Object { $_ -and $_.subnet -eq $cidr } | ForEach-Object { [string]$_.id })
}

# An external_id says the subnet and the device, not the site: the same one may
# be at two. So ours are filed by network, or, moved out of it by hand, by site.
function Add-Own($Map, $Row) {
    $places = @(Get-HomeNetworks $Row)
    if ($places.Count -eq 0) { $places = @("site:$($Row.site_id)", '') }
    foreach ($place in $places) {
        $key = "$place|$($Row.external_id)"
        if (-not $Map.ContainsKey($key)) { $Map[$key] = $Row }
    }
}

function Find-Own($Map, $Net, $Network, [string]$Id) {
    $places = @([string]$Network.id, "site:$($Network.site_id)")
    # With the subnet in one place only, there is no doubt whose it is.
    if (@($sitesOf[$Net.Cidr]).Count -le 1 -and @($siteNetworks[$Net.Cidr]).Count -le 1) { $places += '' }
    foreach ($place in $places) {
        if ($Map.ContainsKey("$place|$Id")) { return $Map["$place|$Id"] }
    }
    return $null
}

$ownHosts = @{}          # where it is | external_id -> host
$interfacesByNetwork = @{}
foreach ($h in $hosts) {
    if ($null -eq $h) { continue }
    if ($h.external_source -eq $source -and $h.external_id) { Add-Own $ownHosts $h }
    foreach ($i in @($h.interfaces)) {
        if ($null -eq $i -or $null -eq $i.network) { continue }
        $nid = [string]$i.network.id
        if (-not $interfacesByNetwork.ContainsKey($nid)) { $interfacesByNetwork[$nid] = New-Object System.Collections.Generic.List[object] }
        $interfacesByNetwork[$nid].Add([pscustomobject]@{ HostId = [string]$h.id; Data = $i })
    }
}
$appliances = New-Object System.Collections.Generic.List[object]
$ownApps = @{}           # where it is | external_id -> appliance
foreach ($a in $applianceRows) {
    if ($null -eq $a) { continue }
    $appliances.Add($a)
    if ($a.external_source -eq $source -and $a.external_id) { Add-Own $ownApps $a }
}
$claimed = @{}           # id of a record of ours that DHCP still has
$ownIds = @{}
foreach ($h in @($ownHosts.Values)) { $ownIds[[string]$h.id] = $true }

# ---- networks ------------------------------------------------------------------

$taken = @{}             # id of a network of IPMaze that is a scope of this run

# The network of IPMaze a scope is, or none: the one at its site. Failing that,
# ours at a site where DHCP has the subnet no more: the scope was given another.
function Select-Network($Net, [string]$SiteId) {
    $same = @($siteNetworks[$Net.Cidr] | Where-Object { $_ -and -not $taken.ContainsKey([string]$_.id) })
    $here = @($same | Where-Object { $_.site_id -eq $SiteId })
    if ($here.Count -gt 0) {
        # A cloud site's virtual network may have the subnet too.
        return @(
            @($here | Where-Object { $_.external_source -eq $source })
            @($here | Where-Object { -not $_.cloud_network_id })
            $here
        ) | Select-Object -First 1
    }
    $elsewhere = @($sites | Where-Object { $_ -and $sitesOf[$Net.Cidr] -contains $_.name } | ForEach-Object { [string]$_.id })
    $left = @($same | Where-Object { $_.external_source -eq $source -and $elsewhere -notcontains [string]$_.site_id })
    if ($left.Count -eq 0) { return $null }
    if (-not $complete -or $protected.ContainsKey($Net.Cidr)) {
        # It may be the scope of the server that is missing.
        throw "ours is at another site than $($Net.Site), and not every server was read: can't tell if it moved, nothing is written"
    }
    if ($left.Count -eq 1) { return $left[0] }
    return $null
}

function Sync-Network($Net) {
    $matching = @($sites | Where-Object { $_ -and $_.name -eq $Net.Site })
    if ($matching.Count -ne 1) {
        Write-Log "$($Net.Cidr): $($matching.Count) sites are named '$($Net.Site)'; create it (or rename) in IPMaze" 'WARN'
        return $null
    }
    $notes = @($Net.Name)
    foreach ($label in $Net.Notes.Keys) { $notes += "${label}: $($Net.Notes[$label])" }
    if ($Net.Exclusions.Count -gt 0) { $notes += "exclusions: $(@($Net.Exclusions.Keys) -join ', ')" }
    $notes += "DHCP: $(@($Net.Servers | Select-Object -Unique) -join ', ')"
    if (-not $Net.Active) { $notes += 'inactive' }

    $want = [ordered]@{
        description = Limit-Text (@($notes | Where-Object { $_ }) -join '; ') 500
        site_id     = [string]$matching[0].id
    }
    if ($null -ne $Net.Start) {
        $want.dhcp_start = ConvertFrom-IpNumber $Net.Start
        $want.dhcp_end = ConvertFrom-IpNumber $Net.End
    }
    # Sent only when DHCP has a value: a gateway typed in IPMaze is not erased.
    if ($Net.Gateway) { $want.gateway = $Net.Gateway }
    if (@($Net.Dns).Count -gt 0) { $want.dhcp_dns = @($Net.Dns) }
    if ($null -ne $Net.Vlan) { $want.vlan = [int]$Net.Vlan }

    $current = Select-Network $Net $want.site_id
    if ($null -eq $current) {
        $body = [ordered]@{ subnet = $Net.Cidr; external_source = $source; external_id = $Net.Cidr }
        foreach ($k in $want.Keys) { $body[$k] = $want[$k] }
        $created = Invoke-Change 'POST' '/api/networks' $body "create network $($Net.Cidr) at $($Net.Site)" 'created'
        if ($created) { return $created }
        return [pscustomobject]@{ id = $null; site_id = $want.site_id; gateway = $Net.Gateway }
    }

    $changes = [ordered]@{}
    foreach ($k in $want.Keys) {
        $have = Get-Prop $current $k
        if ((@($have) -join ',') -cne (@($want[$k]) -join ',')) { $changes[$k] = $want[$k] }
    }
    if ($changes.Count -eq 0) { return $current }
    if ($current.external_source -ne $source) {
        # Typed by a person, or another tool's: reported, never written.
        $differs = @($changes.Keys | Where-Object { $_ -ne 'description' })
        if ($differs.Count -gt 0) { Write-Log "$($Net.Cidr): not ours, left as it is (differs from DHCP: $($differs -join ', '))" }
        return $current
    }
    # The two ends of the pool are checked together.
    if ($changes.Contains('dhcp_start') -or $changes.Contains('dhcp_end')) {
        $changes.dhcp_start = $want.dhcp_start
        $changes.dhcp_end = $want.dhcp_end
    }
    $updated = Invoke-Change 'PUT' "/api/networks/$($current.id)" $changes "update network $($Net.Cidr): $(@($changes.Keys) -join ', ')" 'updated'
    if ($updated) { return $updated }
    return $current
}

# ---- reservations and leases -----------------------------------------------------

# How the log names a device: always what it is, and its type or role.
function Format-Host([string]$Name, [string]$Role) {
    if (-not $Role) { $Role = 'not set' }
    return "host $Name, role $Role"
}

function Format-Appliance([string]$Name, [string]$Kind) {
    return "appliance $Name, type $Kind"
}

# What the rules make of a name: an appliance (Kind), or a host and its Role.
# $Name is '' for a client DHCP has no name for: no rule is tried on it.
function Get-Class([string]$Name) {
    if ($Name) {
        foreach ($rule in $applianceRules) {
            if ($rule.Regex.IsMatch($Name)) { return [pscustomobject]@{ Kind = $rule.Value; Role = $null } }
        }
        foreach ($rule in $roleRules) {
            if ($rule.Regex.IsMatch($Name)) { return [pscustomobject]@{ Kind = $null; Role = $rule.Value } }
        }
    }
    $role = $null
    if ($roleRules.Count -gt 0) { $role = 'other' }
    return [pscustomobject]@{ Kind = $null; Role = $role }
}

# A host somebody has worked on since: deleting it would lose that work. What
# is looked at here goes in $signs too.
function Test-Curated($HostRow) {
    if ($HostRow.ssh_options -or @($HostRow.bonds | Where-Object { $_ }).Count -gt 0) { return $true }
    if (@($HostRow.labels).Count -gt 0 -or $HostRow.cluster -or @($HostRow.parent_host_ids).Count -gt 0) { return $true }
    # A role the rules would not have given was chosen by a person.
    if ($HostRow.role -and $HostRow.role -ne 'other' -and $HostRow.role -ne (Get-Class $HostRow.hostname).Role) { return $true }
    if ($HostRow.kind -ne 'physical') { return $true }
    if (@($HostRow.guest_ids).Count -gt 0 -or @($HostRow.appliances).Count -gt 0) { return $true }
    if (@($HostRow.interfaces).Count -gt 1 -or @($HostRow.public_addresses).Count -gt 0) { return $true }
    foreach ($i in @($HostRow.interfaces)) {
        if ($i -and ($i.cabled_to -or $i.wifi -or $i.uplink -or @($i.bridges).Count -gt 0)) { return $true }
        if ($i -and ($i.addressing -in @('static', 'none') -or $i.name -or $i.tagged -or $i.poe_needed -or $i.media -or $i.speed)) { return $true }
    }
    return $false
}

function Test-CuratedAppliance($Row) {
    if ($Row.model -or $Row.panel_layout -or $Row.virtual -or $Row.integrated_ap -or $Row.poe_needed -or -not $Row.managed) { return $true }
    foreach ($list in @('addresses', 'public_addresses', 'wifis', 'wifi_clients', 'wireless_path', 'wireless_aps', 'bonds', 'parent_host_ids')) {
        if (@($Row.$list | Where-Object { $null -ne $_ }).Count -gt 0) { return $true }
    }
    # An access point is born with its uplink port; anything more was added.
    $ports = @($Row.ports | Where-Object { $null -ne $_ })
    $born = 0
    if ($Row.kind -eq 'ap') { $born = 1 }
    if ($ports.Count -gt $born) { return $true }
    return (@($ports | Where-Object { $_.peer -or $_.uplink -or $_.speed -or $_.untagged_vlan -or $_.tagged_vlans }).Count -gt 0)
}

$signs = @{
    host      = @('labels', 'cluster', 'parent_host_ids', 'role', 'kind', 'guest_ids', 'appliances', 'interfaces', 'public_addresses', 'ssh_options', 'bonds')
    interface = @('cabled_to', 'wifi', 'uplink', 'bridges', 'addressing', 'name', 'tagged', 'poe_needed', 'media', 'speed')
    appliance = @('model', 'panel_layout', 'virtual', 'integrated_ap', 'poe_needed', 'managed', 'addresses', 'public_addresses', 'wifis',
        'wifi_clients', 'wireless_path', 'wireless_aps', 'bonds', 'parent_host_ids', 'ports')
    port      = @('peer', 'uplink', 'speed', 'untagged_vlan', 'tagged_vlans')
}

# A token with limits, or kept to some sites, gets null for what it may not
# read, and the field's name in _withheld: null there is not "nothing recorded".
function Test-Hidden($Row, [string]$What) {
    return (@($Row._withheld | Where-Object { $_ -and $signs[$What] -contains $_ }).Count -gt 0)
}

# Why a record of ours must not be deleted, or $null.
function Get-KeepReason($Row) {
    $isHost = [bool]$Row.PSObject.Properties['hostname']
    if ($isHost) { $hidden = (Test-Hidden $Row 'host') -or @($Row.interfaces | Where-Object { $_ -and (Test-Hidden $_ 'interface') }).Count -gt 0 }
    else { $hidden = (Test-Hidden $Row 'appliance') -or @($Row.ports | Where-Object { $_ -and (Test-Hidden $_ 'port') }).Count -gt 0 }
    if ($hidden) { return "this token can't see all of it, so not whether it was edited" }
    if ($isHost) { $curated = Test-Curated $Row } else { $curated = Test-CuratedAppliance $Row }
    if ($curated) { return 'it was edited in IPMaze' }
    return $null
}

# Which of our host's interfaces is the one this record describes.
function Select-Interface($HostRow, [string]$NetworkId, $Record) {
    $here = @($HostRow.interfaces | Where-Object { $_ -and $_.network -and $_.network.id -eq $NetworkId })
    $match = @($here | Where-Object { $Record.Mac -and $_.mac -eq $Record.Mac })
    if ($match.Count -eq 0) { $match = @($here | Where-Object { $Record.Ip -and $_.ip -eq $Record.Ip }) }
    if ($match.Count -eq 0) { $match = @($here | Where-Object { $_.addressing -in @('reserved', 'dhcp') -and -not $_.mac }) }
    if ($match.Count -gt 0) { return $match[0] }
    return $null
}

function Get-ReservationText($Record) {
    $parts = @()
    if ($Record.Description) { $parts += $Record.Description }
    if ($Record.Name -match '\.' -and (Get-HostName $Record.Name '') -ne $Record.Name) { $parts += $Record.Name }
    return Limit-Text ($parts -join '; ') 500
}

# Creates or updates the host and its interface. $HostRow is ours, or $null.
function Set-HostRecord($HostRow, [string]$NetworkId, $Want, [string]$What) {
    $newHost = $false
    if ($null -ne $HostRow) {
        $existing = Select-Interface $HostRow $NetworkId $Want
        if ($existing -and $existing.addressing -in @('static', 'none')) {
            Write-Log "$(Format-Host $HostRow.hostname $HostRow.role): its interface was set to $($existing.addressing) in IPMaze; left as it is" 'WARN'
            return
        }
    }
    if ($null -eq $HostRow) {
        $body = [ordered]@{
            hostname = $Want.Hostname; description = $Want.Description
            external_source = $source; external_id = $Want.Id
        }
        if ($Want.Role) { $body.role = $Want.Role }
        $label = Format-Host $Want.Hostname $Want.Role
        $made = Invoke-Change 'POST' '/api/hosts' $body "create $label ($What)" 'created'
        if (-not $made) { return }
        $newHost = $true
        $hostId = [string]$made.id
        $claimed[$hostId] = $true
        $interface = $null
    }
    else {
        $hostId = [string]$HostRow.id
        $changes = [ordered]@{}
        if ($HostRow.hostname -cne $Want.Hostname) { $changes.hostname = $Want.Hostname }
        if ($Want.Description -and [string]$HostRow.description -cne $Want.Description) { $changes.description = $Want.Description }
        if ($HostRow.external_id -cne $Want.Id) { $changes.external_id = $Want.Id }
        # A role is filled in, or refined from 'other'; one a person chose stays.
        $role = $HostRow.role
        if ($Want.Role -and (-not $role -or ($role -eq 'other' -and $Want.Role -ne 'other'))) { $changes.role = $role = $Want.Role }
        $label = Format-Host $Want.Hostname $role
        if ($changes.Count -gt 0) {
            Invoke-Change 'PUT' "/api/hosts/$hostId" $changes "update $label ($What): $(@($changes.Keys) -join ', ')" 'updated' | Out-Null
        }
        $interface = Select-Interface $HostRow $NetworkId $Want
    }

    $fields = [ordered]@{ addressing = $Want.Addressing; ip = $Want.Ip }
    if ($Want.Mac) { $fields.mac = $Want.Mac }
    if ($null -eq $interface) {
        $body = [ordered]@{ host_id = $hostId; network_id = $NetworkId }
        foreach ($k in $fields.Keys) { $body[$k] = $fields[$k] }
        try {
            # A new host and its interface are one device: one line, counted once.
            if ($newHost) { Invoke-Ipmaze 'POST' '/api/interfaces' $body | Out-Null }
            else { Invoke-Change 'POST' '/api/interfaces' $body "add interface to $label ($What)" 'created' | Out-Null }
        }
        catch {
            # No host is left behind without the address it was made for.
            if ($newHost) {
                Invoke-Ipmaze 'DELETE' "/api/hosts/$hostId" | Out-Null
                $script:Stats.created--
            }
            throw
        }
        return
    }
    $changes = [ordered]@{}
    foreach ($k in $fields.Keys) {
        if ([string](Get-Prop $interface $k) -cne [string]$fields[$k]) { $changes[$k] = $fields[$k] }
    }
    if ($changes.Count -gt 0) {
        Invoke-Change 'PUT' "/api/interfaces/$($interface.id)" $changes "update interface of $label ($What)" 'updated' | Out-Null
    }
}

# Another appliance by this name: IPMaze holds a name once.
function Get-Namesake([string]$Name, [string]$Id) {
    return @($appliances | Where-Object { $_.name -eq $Name -and [string]$_.id -ne $Id }) | Select-Object -First 1
}

# Creates or updates an appliance. $Row is ours, or $null.
function Set-ApplianceRecord($Row, $Network, $Want, [string]$What) {
    $id = ''
    if ($Row) { $id = [string]$Row.id }
    $name = $Want.Hostname
    $other = Get-Namesake $name $id
    if ($other -and $other.external_source -ne $source) {
        Write-Log "$(Format-Appliance $name $Want.Kind) ($What): that name is already documented in IPMaze, left as it is"
        $script:Stats.skipped++
        return
    }
    if ($other) {
        # Two of ours, say two cards of one device, or one at each site.
        $suffix = $Want.Mac
        if ($Want.Ip) { $suffix = $Want.Ip }
        if ([string]$other.site_id -ne [string]$Network.site_id) {
            $at = Limit-Text (@($sites | Where-Object { $_ -and $_.id -eq $Network.site_id } | ForEach-Object { $_.name }) -join '') 60
            if (Get-Namesake "$name ($at)" $id) { $suffix = "$at, $suffix" } else { $suffix = $at }
        }
        $name = "$name ($suffix)"
    }

    if ($null -eq $Row) {
        $body = [ordered]@{
            kind = $Want.Kind; name = $name; site_id = [string]$Network.site_id
            description = $Want.Description; management_network_id = [string]$Network.id
            external_source = $source; external_id = $Want.Id
        }
        if ($Want.Ip) { $body.management_ip = $Want.Ip }
        if ($Want.Mac) { $body.management_mac = $Want.Mac }
        $made = Invoke-Change 'POST' '/api/appliances' $body "create $(Format-Appliance $name $Want.Kind) ($What)" 'created'
        if ($made) { $claimed[[string]$made.id] = $true }
        $appliances.Add([pscustomobject]@{ id = [string](Get-Prop $made 'id' ''); name = $name; external_source = $source; site_id = [string]$Network.site_id })
        return
    }

    if ($Want.Kind -and $Row.kind -ne $Want.Kind) {
        Write-Log "$(Format-Appliance $Row.name $Row.kind): the rules say $($Want.Kind) and IPMaze can't change that; delete it there to have it made again" 'WARN'
    }
    $changes = [ordered]@{}
    if ($Row.name -cne $name) { $changes.name = $name }
    if ($Want.Description -and [string]$Row.description -cne $Want.Description) { $changes.description = $Want.Description }
    if ($Row.external_id -cne $Want.Id) { $changes.external_id = $Want.Id }
    if ([string]$Row.site_id -ne [string]$Network.site_id) { $changes.site_id = [string]$Network.site_id }
    # A management address a person moved to another network, or took away with
    # "unmanaged", is theirs.
    $current = Get-Prop $Row 'management_network'
    if ($Row.managed -and (-not $current -or [string]$current.id -eq [string]$Network.id)) {
        if (-not $current) { $changes.management_network_id = [string]$Network.id }
        if ($Want.Ip -and [string]$Row.management_ip -ne $Want.Ip) { $changes.management_ip = $Want.Ip }
        if ($Want.Mac -and [string]$Row.management_mac -ne $Want.Mac) { $changes.management_mac = $Want.Mac }
    }
    if ($changes.Count -gt 0) {
        Invoke-Change 'PUT' "/api/appliances/$id" $changes "update $(Format-Appliance $name $Row.kind) ($What): $(@($changes.Keys) -join ', ')" 'updated' | Out-Null
        $Row.name = $name
    }
}

function New-Want($Record, [string]$Fallback, [string]$Addressing, [string]$Description) {
    $class = Get-Class (Get-HostName $Record.Name '')
    return [pscustomobject]@{
        Id = $Record.Id; Hostname = Get-HostName $Record.Name $Fallback; Description = $Description
        Addressing = $Addressing; Ip = $Record.Ip; Mac = $Record.Mac; Kind = $class.Kind; Role = $class.Role
    }
}

# Ours, to be written: decides between host and appliance, and frees what moves.
# Returns $false when the old record could not be cleared away.
function Initialize-Write($Item, [string]$NetworkId) {
    $want = $Item.Want
    if ($Item.Host -and $want.Kind) {
        # The rules now call this host an appliance. Its name may be one its
        # client chose, so it is replaced only when this run may delete, and
        # nobody worked on it.
        $keep = Get-KeepReason $Item.Host
        if (-not $keep -and -not $pruning) { $keep = 'only -Prune deletes it to make it again' }
        if ($keep) {
            Write-Log "$(Format-Host $Item.Host.hostname $Item.Host.role): the rules say $($want.Kind), but it stays a host: $keep" 'WARN'
            $want.Kind = $null
        }
        elseif (Get-Namesake $want.Hostname '') {
            $want.Kind = $null
            Write-Log "$(Format-Host $Item.Host.hostname $Item.Host.role): an appliance already has this name; it stays a host" 'WARN'
        }
        else {
            try { Invoke-Change 'DELETE' "/api/hosts/$($Item.Host.id)" $null "delete $(Format-Host $Item.Host.hostname $Item.Host.role), to be made an appliance of type $($want.Kind)" 'deleted' | Out-Null }
            catch { Write-Log "delete $($Item.Host.hostname): $(Get-ErrorText $_)" 'ERROR'; return $false }
            $Item.Host = $null
        }
    }
    if ($Item.Host) {
        $interface = Select-Interface $Item.Host $NetworkId $want
        if ($interface -and $interface.addressing -eq 'reserved' -and $interface.ip -ne $want.Ip -and $want.Ip) {
            try {
                Invoke-Change 'PUT' "/api/interfaces/$($interface.id)" ([ordered]@{ addressing = 'dhcp'; ip = $null }) "release $($interface.ip)" 'updated' | Out-Null
                $interface.addressing = 'dhcp'
                $interface.ip = $null
            }
            catch { Write-Log "cannot release $($interface.ip): $(Get-ErrorText $_)" 'ERROR' }
        }
    }
    $app = $Item.Appliance
    if ($app -and $app.management_ip -and $want.Ip -and $app.management_ip -ne $want.Ip -and
        $app.management_network -and [string]$app.management_network.id -eq $NetworkId) {
        try {
            Invoke-Change 'PUT' "/api/appliances/$($app.id)" ([ordered]@{ management_ip = $null }) "release $($app.management_ip)" 'updated' | Out-Null
            $app.management_ip = $null
        }
        catch { Write-Log "cannot release $($app.management_ip): $(Get-ErrorText $_)" 'ERROR' }
    }
    return $true
}

function Sync-Records($Net, $Network) {
    $networkId = [string]$Network.id
    $reservations = @($Net.Reservations.Values)
    $leases = @()
    if ($syncLeases) { $leases = @($Net.Leases.Values) }
    $mineHost = @{}
    $mineApp = @{}

    # A record of ours is matched first by its key, then by its address (the
    # card was replaced), then by the lease it was before being reserved.
    foreach ($r in $reservations) {
        $app = Find-Own $ownApps $Net $Network $r.Id
        if ($app) { $mineApp[$r.Id] = $app; $claimed[[string]$app.id] = $true; continue }
        $own = Find-Own $ownHosts $Net $Network $r.Id
        if ($own) { $mineHost[$r.Id] = $own; $claimed[[string]$own.id] = $true }
    }
    foreach ($r in $reservations) {
        if ($mineHost.ContainsKey($r.Id) -or $mineApp.ContainsKey($r.Id)) { continue }
        foreach ($own in @($ownApps.Values)) {
            if ($claimed.ContainsKey([string]$own.id) -or $own.external_id -like 'lease|*') { continue }
            # A new card, not a new device: an appliance keeps its type for ever,
            # so only the same name, or a name of the same type, takes it over.
            $short = Get-HostName $r.Name ''
            if ($own.name -ne $short -and (Get-Class $short).Kind -ne $own.kind) { continue }
            if ($own.management_network -and [string]$own.management_network.id -eq $networkId -and $own.management_ip -eq $r.Ip) {
                $mineApp[$r.Id] = $own; $claimed[[string]$own.id] = $true; break
            }
        }
        if ($mineApp.ContainsKey($r.Id)) { continue }
        foreach ($own in @($ownHosts.Values)) {
            if ($claimed.ContainsKey([string]$own.id) -or $own.external_id -like 'lease|*') { continue }
            if (@($own.interfaces | Where-Object { $_ -and $_.network -and $_.network.id -eq $networkId -and $_.ip -eq $r.Ip }).Count -gt 0) {
                $mineHost[$r.Id] = $own; $claimed[[string]$own.id] = $true; break
            }
        }
        if ($mineHost.ContainsKey($r.Id) -or -not $r.Mac) { continue }
        $leaseId = "lease|$($Net.Cidr)|$($r.Mac)"
        $app = Find-Own $ownApps $Net $Network $leaseId
        if ($app) { $mineApp[$r.Id] = $app; $claimed[[string]$app.id] = $true; continue }
        $own = Find-Own $ownHosts $Net $Network $leaseId
        if ($own) { $mineHost[$r.Id] = $own; $claimed[[string]$own.id] = $true }
    }

    $interfaces = @()
    if ($interfacesByNetwork.ContainsKey($networkId)) { $interfaces = @($interfacesByNetwork[$networkId].ToArray()) }
    # Appliances that are not ours, by the card they are managed on.
    $applianceMacs = @($appliances | Where-Object {
            $_.external_source -ne $source -and $_.management_network -and [string]$_.management_network.id -eq $networkId -and $_.management_mac
        } | ForEach-Object { $_.management_mac })
    $holders = @{}
    if ($networkId -and $reservations.Count -gt 0) {
        foreach ($row in @(Invoke-Ipmaze 'GET' "/api/networks/$networkId/addresses")) {
            # Interfaces are judged below; the gateway row is nobody's. Of the
            # appliances, our own management addresses are judged below too.
            if ($row.kind -in @('vip', 'member', 'reservation') -or $row.public_address_id) { $holders[[string]$row.ip] = [string]$row.kind }
            elseif ($row.kind -eq 'appliance') {
                $ours = @($ownApps.Values | Where-Object { [string]$_.id -eq [string]$row.appliance_id -and $_.management_ip -eq $row.ip })
                if ($ours.Count -eq 0) { $holders[[string]$row.ip] = 'appliance' }
            }
        }
    }

    $write = New-Object System.Collections.Generic.List[object]
    foreach ($r in $reservations) {
        $ownHost = $mineHost[$r.Id]
        $ownApp = $mineApp[$r.Id]
        $want = New-Want $r ('dhcp-' + $r.Ip.Replace('.', '-')) 'reserved' (Get-ReservationText $r)
        # The gateway is an appliance's to have, never a host's.
        if (-not $want.Kind -and -not $ownApp -and $Network.gateway -and $r.Ip -eq $Network.gateway) {
            Write-Log "$($Net.Cidr): reservation $($r.Ip) is the gateway, which IPMaze keeps for the router (see applianceByName)" 'WARN'
            continue
        }
        $ownId = ''
        if ($ownHost) { $ownId = [string]$ownHost.id }
        if ($ownApp) { $ownId = [string]$ownApp.id }
        # A record of ours that DHCP no longer has still sits on the address: free it.
        if ($complete) {
            foreach ($stale in @($interfaces | Where-Object { $_.Data.ip -eq $r.Ip -and $_.Data.addressing -eq 'reserved' -and $_.HostId -ne $ownId })) {
                if ($claimed.ContainsKey($stale.HostId) -or -not $ownIds.ContainsKey($stale.HostId)) { continue }
                try {
                    Invoke-Change 'PUT' "/api/interfaces/$($stale.Data.id)" ([ordered]@{ addressing = 'dhcp'; ip = $null }) "release $($r.Ip), reserved for another client now" 'updated' | Out-Null
                    $stale.Data.addressing = 'dhcp'
                    $stale.Data.ip = $null
                }
                catch { Write-Log "$($Net.Cidr): cannot release $($r.Ip): $(Get-ErrorText $_)" 'ERROR' }
            }
            foreach ($stale in @($ownApps.Values)) {
                if ($claimed.ContainsKey([string]$stale.id) -or $stale.management_ip -ne $r.Ip -or
                    -not $stale.management_network -or [string]$stale.management_network.id -ne $networkId) { continue }
                try {
                    Invoke-Change 'PUT' "/api/appliances/$($stale.id)" ([ordered]@{ management_ip = $null }) "release $($r.Ip), reserved for another client now" 'updated' | Out-Null
                    $stale.management_ip = $null
                }
                catch { Write-Log "$($Net.Cidr): cannot release $($r.Ip): $(Get-ErrorText $_)" 'ERROR' }
            }
        }
        $new = -not $ownHost -and -not $ownApp
        $other = @($interfaces | Where-Object {
                $_.HostId -ne $ownId -and -not $claimed.ContainsKey($_.HostId) -and
                ($_.Data.ip -eq $r.Ip -or ($new -and $r.Mac -and $_.Data.mac -eq $r.Mac))
            })
        if ($holders.ContainsKey($r.Ip) -or $other.Count -gt 0 -or ($new -and $r.Mac -and $applianceMacs -contains $r.Mac)) {
            # Writing it would duplicate a device, or consume a hand-made reservation.
            if ($want.Kind) { $label = Format-Appliance $want.Hostname $want.Kind }
            else { $label = Format-Host $want.Hostname $want.Role }
            Write-Log "$($Net.Cidr): $label ($($r.Ip)) is already documented in IPMaze, left as it is"
            $script:Stats.skipped++
            continue
        }
        $write.Add([pscustomobject]@{ Want = $want; Host = $ownHost; Appliance = $ownApp; What = "reserved $($r.Ip)" })
    }

    $reservedMacs = @($reservations | ForEach-Object { $_.Mac } | Where-Object { $_ })
    foreach ($l in $leases) {
        if ($reservedMacs -contains $l.Mac) { continue }
        $ownHost = $null
        $ownApp = Find-Own $ownApps $Net $Network $l.Id
        if ($ownApp) { $claimed[[string]$ownApp.id] = $true }
        else {
            $ownHost = Find-Own $ownHosts $Net $Network $l.Id
            if ($ownHost) { $claimed[[string]$ownHost.id] = $true }
        }
        if (-not $ownHost -and -not $ownApp -and
            (@($interfaces | Where-Object { $_.Data.mac -eq $l.Mac }).Count -gt 0 -or $applianceMacs -contains $l.Mac)) {
            $script:Stats.skipped++
            continue
        }
        # IPMaze records no address for a lease: it moves.
        $record = [pscustomobject]@{ Id = $l.Id; Name = $l.Name; Mac = $l.Mac; Ip = $null }
        $want = New-Want $record ('dhcp-' + $l.Mac.Replace(':', '').ToLowerInvariant()) 'dhcp' ''
        $write.Add([pscustomobject]@{ Want = $want; Host = $ownHost; Appliance = $ownApp; What = 'lease' })
    }

    # Everything that moves or changes kind first: two reservations may have
    # swapped addresses.
    $ready = @($write | Where-Object { Initialize-Write $_ $networkId })

    foreach ($item in $ready) {
        $want = $item.Want
        $asAppliance = $item.Appliance -or (-not $item.Host -and $want.Kind)
        try {
            if ($asAppliance) { Set-ApplianceRecord $item.Appliance $Network $want $item.What }
            else { Set-HostRecord $item.Host $networkId $want $item.What }
        }
        catch { Write-Log "$($Net.Cidr): $($item.What) $($want.Hostname): $(Get-ErrorText $_)" 'ERROR' }
    }
}

foreach ($net in @($desired.Values)) {
    try {
        $network = Sync-Network $net
        if ($null -eq $network) { $protected[$net.Cidr] = $true; continue }
        if ($network.id) { $taken[[string]$network.id] = $true }
        Sync-Records $net $network
    }
    catch {
        Write-Log "$($net.Cidr): $(Get-ErrorText $_)" 'ERROR'
        $protected[$net.Cidr] = $true
    }
}

foreach ($n in $networks) {
    if ($n -and $n.external_source -eq $source -and -not $taken.ContainsKey([string]$n.id) -and -not $protected.ContainsKey($n.subnet) -and $complete) {
        $at = @($sites | Where-Object { $_ -and $_.id -eq $n.site_id } | ForEach-Object { $_.name }) -join ''
        Write-Log "network $($n.subnet) at $at is on no DHCP server any more; its hosts are not pruned, delete them in IPMaze if it is gone"
    }
}

# ---- pruning -------------------------------------------------------------------------

if ($pruning) {
    $scopeCount = $desired.Count
    if (-not $complete) { Write-Log 'prune skipped: a server has no fresh, complete snapshot' 'WARN' }
    elseif ($scopeCount -eq 0) { Write-Log 'prune skipped: the snapshots hold no scope' 'WARN' }
    elseif ($script:Stats.errors -gt 0) { Write-Log 'prune skipped: there were errors above' 'WARN' }
    else {
        $leasesKnown = $syncLeases -and @($usable | Where-Object { -not (Get-Prop $_.Data 'includesLeases' $false) }).Count -eq 0
        $owned = @(
            @($hosts | Where-Object { $_ -and $_.external_source -eq $source })
            @($appliances | Where-Object { $_.external_source -eq $source -and $_.PSObject.Properties['kind'] })
        )
        $stale = @(foreach ($h in $owned) {
                if ($claimed.ContainsKey([string]$h.id)) { continue }
                $parts = ([string]$h.external_id) -split '\|'
                $isLease = $parts[0] -eq 'lease'
                $cidr = $parts[0]
                if ($isLease) { $cidr = $parts[1] }
                # Only subnets this run read: another job, or a server no longer
                # listed, may own the rest.
                if (-not $sitesOf.ContainsKey($cidr) -or $protected.ContainsKey($cidr)) { continue }
                # The same subnet at a site this run did not read is not its own either.
                $at = @(Get-HomeNetworks $h)
                if ($at.Count -eq 0) { $at = @($siteNetworks[$cidr] | Where-Object { $_ } | ForEach-Object { [string]$_.id }) }
                if (@($at | Where-Object { -not $taken.ContainsKey($_) }).Count -gt 0) { continue }
                if ($isLease -and -not $leasesKnown) { continue }
                $h
            })
        if ($stale.Count -gt 5 -and $stale.Count -gt $owned.Count / 2 -and -not $Force) {
            Write-Log "prune skipped: it would delete $($stale.Count) of $($owned.Count) records. Check the snapshots, then use -Force" 'ERROR'
        }
        else {
            foreach ($h in $stale) {
                # An appliance has a name, a host a hostname.
                if ($h.PSObject.Properties['hostname']) {
                    $label = Format-Host $h.hostname $h.role; $path = "/api/hosts/$($h.id)"
                }
                else {
                    $label = Format-Appliance $h.name $h.kind; $path = "/api/appliances/$($h.id)"
                }
                $keep = Get-KeepReason $h
                if ($keep) {
                    Write-Log "$label is gone from DHCP but kept: $keep" 'WARN'
                    continue
                }
                try { Invoke-Change 'DELETE' $path $null "delete $label ($($h.external_id))" 'deleted' | Out-Null }
                catch { Write-Log "delete ${label}: $(Get-ErrorText $_)" 'ERROR' }
            }
        }
    }
}

$summary = @(foreach ($k in $script:Stats.Keys) { "$k=$($script:Stats[$k])" }) -join ' '
Write-Log "done: $summary"
if ($script:Stats.errors -gt 0) { exit 1 }
exit 0
