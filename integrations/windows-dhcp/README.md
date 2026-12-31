# Windows DHCP sync

Keeps IPMaze in step with the IPv4 scopes and reservations of one or more
Windows DHCP servers. Two PowerShell scripts, no container, nothing to install
beyond what Windows Server 2019 ships:

| Script | Runs on | Needs |
| --- | --- | --- |
| [`Export-IpmazeDhcp.ps1`](Export-IpmazeDhcp.ps1) | the DHCP server, or a management host | the `DhcpServer` module; no access to IPMaze |
| [`Sync-IpmazeDhcp.ps1`](Sync-IpmazeDhcp.ps1) | any host that reaches IPMaze | an API token; no access to DHCP |

The collector writes one JSON file per DHCP server. The sync reads a folder of
those files. How they get there is yours to choose:

- **Everything on one host**: run both, one after the other.
- **Remote DHCP servers**: run the collector on a management host with
  `-ComputerName`, then the sync.
- **Segmented or offline networks**: run the collector inside, carry the files
  out (file share, one-way transfer, removable media) into the sync's folder.

## What goes where

| Windows DHCP | IPMaze |
| --- | --- |
| Scope | Network: subnet, DHCP pool, site |
| Option 3 (router), or the server's | Gateway |
| Option 6 (DNS), or the server's | DHCP DNS servers |
| Scope name and description, options 15, 42, 66, 67, lease time, exclusions | Network description (IPMaze has no field for them) |
| Reservation | Host, with a `reserved` interface: address and MAC. Or an appliance, by its name (below) |
| Active lease (optional) | Host, with a `dhcp` interface: MAC only, IPMaze records no leased address |

Not collected: IPv6 scopes (IPMaze is IPv4), other options, policies,
reservation-level options, superscopes, MAC filters.

A scope served by two servers of one site (failover, or a split scope) is one
network: the pool covers both ranges. On servers of **different sites** the same
subnet is two networks, one at each, with their own hosts. If those servers are
failover partners, give the scope one `site` under `scopes`.

## Appliances and roles by name

DHCP doesn't say what a device is, so two optional maps of
`{"regex": "value"}` in the configuration decide from its name:

```json
"applianceByName": { "^(sw|switch)([-_0-9]|$)": "switch" },
"roleByName": { "(printer|^hp|^brother|^epson)": "printer" }
```

| Key | A match makes | Values |
| --- | --- | --- |
| `applianceByName` | an appliance instead of a host | `router`, `switch`, `ap` (or `access point`) |
| `roleByName` | a host with that role | `server`, `storage`, `power`, `workstation`, `printer`, `media`, `surveillance`, `smart_home`, `mobile`, `other` |

- The expression is matched, ignoring case, against the name without its domain
  (`printer01`, not `printer01.corp.example`). The first match wins, and
  `applianceByName` is tried first. A backslash is written twice in JSON.
- With `roleByName` set, a host nothing matches gets `other`. A client with no
  name matches nothing.
- `role_by_name` and `appliance_by_name` are accepted too, so the rules of
  [unifi-ipmaze-sync](https://github.com/sapereaud33/unifi-ipmaze-sync) paste in.
- Order specific rules first, and anchor short ones: `esp` also matches
  `despatch-pc`.
- An appliance gets its name, management address and MAC, at the network's site.
  No model or ports (an access point has its uplink port). It may hold the
  gateway address, which a host may not. From a lease it gets the MAC only.

Changing the rules later:

- A role is filled in where there is none, or where it is `other`. A role you
  chose in IPMaze stays.
- A synced host that now matches `applianceByName` stays a host, with a warning,
  until a run with `-Prune` **deletes it and makes it again as an appliance**,
  unless you worked on it. Use `-DryRun` first. A client can choose the name in
  its lease, so with `includeLeases` keep these expressions strict.
- An appliance never becomes a host, nor changes type: IPMaze can't change it.
  Delete it there and the next run makes it again.

## Set it up

1. In IPMaze, create the **sites**, then an API token: `read-write`, or a
   workspace's `manager` service token (`ipmzt_...`). Leave it without limits,
   or let it at least read and write sites, networks, hosts, interfaces and
   appliances, private addresses included: the "Sync" preset can't create
   networks. `-Prune` keeps every record the token can't see all of, so to
   delete it has to read the other areas too.

2. Copy the scripts to the host, say `C:\IPMazeDhcp`, and unblock them if they
   came from a download:

   ```powershell
   Get-ChildItem C:\IPMazeDhcp\*.ps1 | Unblock-File
   ```

3. Collect. The account needs to be in the DHCP server's **DHCP Users** group
   (read-only). On a management host, first `Install-WindowsFeature RSAT-DHCP`.

   ```powershell
   # on a DHCP server
   .\Export-IpmazeDhcp.ps1 -OutputDirectory C:\IPMazeDhcp\snapshots

   # from a management host
   .\Export-IpmazeDhcp.ps1 -ComputerName dhcp01.example.com,dhcp02.example.com -OutputDirectory C:\IPMazeDhcp\snapshots
   ```

4. Copy [`config.example.json`](config.example.json) to `config.json` and edit
   it. A server's `name` is the one given to `-ComputerName`, or the computer
   name (without domain) when the collector runs on the server itself.

5. Give the sync its token, either in `IPMAZE_TOKEN` or in a file encrypted for
   one account on one computer. Make the file **as the account that will run
   the sync**:

   ```powershell
   Read-Host -AsSecureString 'IPMaze token' | Export-Clixml C:\IPMazeDhcp\token.xml
   ```

6. Look before writing, then run it:

   ```powershell
   .\Sync-IpmazeDhcp.ps1 -ConfigPath .\config.json -TokenFile .\token.xml -DryRun
   .\Sync-IpmazeDhcp.ps1 -ConfigPath .\config.json -TokenFile .\token.xml
   ```

### Scheduled task

Run as a dedicated service account. Restrict the folder to it and to
administrators, first: whoever can change the scripts or the configuration can
use the token, and whoever can write a snapshot decides what is written to
IPMaze.

```powershell
# S-1-5-32-544 and S-1-5-18: Administrators and SYSTEM, in any language
icacls C:\IPMazeDhcp /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' 'EXAMPLE\svc-ipmaze:(OI)(CI)M'
```

Then the task. Repeat for the sync script, a little later.

```powershell
$script = "& 'C:\IPMazeDhcp\Export-IpmazeDhcp.ps1' -OutputDirectory 'C:\IPMazeDhcp\snapshots' *>> 'C:\IPMazeDhcp\export.log'; exit `$LASTEXITCODE"
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -Command `"$script`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Hours 1)
$account = Get-Credential 'EXAMPLE\svc-ipmaze'
Register-ScheduledTask -TaskName 'IPMaze DHCP export' -Action $action -Trigger $trigger -User $account.UserName -Password $account.GetNetworkCredential().Password
```

## Configuration

| Key | Default | |
| --- | --- | --- |
| `ipmazeUrl` | | Or `IPMAZE_URL`. Use `https` |
| `snapshotPath` | | Or `-SnapshotPath` |
| `servers` | | `name` and `site` (an existing IPMaze site) of each DHCP server |
| `scopes` | | Per subnet (`10.20.30.0/24`): `site`, `vlan`, for every server that has it. A subnet at two sites with different VLANs: leave it out and type them in IPMaze |
| `includeScopes` / `excludeScopes` | all / none | Lists of subnets |
| `applianceByName` / `roleByName` | none | See [above](#appliances-and-roles-by-name) |
| `includeLeases` | `false` | Also needs `-IncludeLeases` on the collector |
| `prune` | `false` | The same as `-Prune` |
| `maxSnapshotAgeHours` | `48` | An older snapshot is not used |
| `tenantId` | | A shared workspace's id, for a personal token |
| `externalSource` | `windows-dhcp` | Marks the rows as this sync's |

The environment may also set `IPMAZE_EXTRA_HEADERS`, a one-line JSON object of
headers for an access gateway in front of IPMaze. A proxy and a private CA are
the ones Windows is configured with.

Exit codes: `0` done, `1` something failed (read the log), `2` configuration.

## What it owns, and what it leaves alone

The rows it creates carry `external_source`. On those it keeps the network's
pool, gateway, DNS, VLAN (when configured), site and description, and each
host's or appliance's name, address, MAC and description **in step with DHCP:
edit them in DHCP**. An empty description or a missing option erases nothing.

- A network, host, appliance or reservation that a person or another tool made is never
  changed. Reservations are added inside an existing network of the same subnet
  and site; an address already documented there is skipped.
- An interface you set to `static` or `none` in IPMaze is left as it is.
- **Networks are never deleted.** A scope that is gone is only reported.
- Appliance names are unique in IPMaze. One already documented by that name is
  skipped, and two of the sync's own get the site or the address after the name.
- Hosts and appliances are deleted only with `-Prune`, and only when every
  configured server has a fresh, complete snapshot, the record's subnet is in one
  of them, the token can see the whole record, and you haven't worked on it since
  (labels, cluster, a role of your own, SSH options, model, ports, a port's type
  or speed, Wi-Fi, a cable, a second interface and the like). Editing only its
  name or description does not count. Deleting more than half of its records (and
  more than five) also takes `-Force`.

Run one sync per workspace. If you must run two, give each its own
`externalSource` and don't let them share a subnet at the same site.

Snapshots list your devices, addresses and MACs: store and move them as you
would an export of IPMaze. The sync trusts what they say.

## Tests

With PowerShell and [uv](https://docs.astral.sh/uv/) installed, from this
folder. They start this repository's backend on a scratch database and run the
real scripts against it, with stand-ins for the DHCP cmdlets:

```bash
uv run --project ../../backend python -m unittest discover -s tests
```

## License

GNU Affero General Public License v3.0 or later: see [LICENSE](LICENSE).
