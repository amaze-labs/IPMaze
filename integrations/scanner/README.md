# IPMaze network scanner

Scans your networks with ARP, ping and TCP and sends IPMaze what answered. IPMaze
shows how that differs from what it records, on the network's page: a device
nobody has recorded, one that changed address, a MAC that is missing. **Nothing is
recorded by itself**: a person decides about each difference. The scanner reads
nothing from IPMaze, and needs a version of IPMaze that takes scans.

It doesn't look for open services or listen passively.

Image: `ghcr.io/amaze-labs/ipmaze-scanner:latest` (or a release version, e.g.
`:1.2.3`), published by the **Release** workflow. A static Go binary on Alpine,
for `linux/amd64` and `linux/arm64`.

## Where to run it

**Inside the segment if you can**: there the scanner sees everything. Behind a
router it sees only the addresses that answer a ping or accept a TCP connection.
The method is chosen for each network, and the log and IPMaze say it:

| | `method=arp` | `method=ping` |
| --- | --- | --- |
| When | This machine has an address in the network | It has none: the network is behind a router |
| Finds | Every device that is on, whatever its firewall | Only the devices that answer a ping, or accept a connection on one of `SCAN_TCP_PORTS`, and only if the routers and firewalls on the way let it through |
| Tells | Which device it is, by its MAC: one that moved, one in another's place, two with the same address | Only that somebody is at the address, not who |
| DHCP pool | A recorded DHCP device is recognized by its MAC | Nothing tells it from a stranger |

One scanner can list several networks, of both kinds: a machine on several VLANs
with an address on each, and the others through its router. All of them are at the
one site of `IPMAZE_SITE_ID`.

It needs Docker on Linux: with Docker Desktop, the `host` network is a virtual
machine's, not yours.

## Run

Copy [`.env.example`](.env.example) to `scanner.env` and fill it in.

```sh
docker run -d --name ipmaze-scanner --restart unless-stopped \
  --network host --cap-drop ALL --cap-add NET_RAW --read-only \
  --env-file ./scanner.env \
  ghcr.io/amaze-labs/ipmaze-scanner:latest
```

Or with Compose:

```yaml
services:
  ipmaze-scanner:
    image: ghcr.io/amaze-labs/ipmaze-scanner:latest
    restart: unless-stopped
    network_mode: host
    cap_drop: [ALL]
    cap_add: [NET_RAW]
    read_only: true
    env_file: ./scanner.env
```

A macvlan network on the segment works too, instead of `host`, with two things to
know. A Docker host can't be reached from its own macvlan containers, so it never
answers there. And the container has an address and a MAC of its own, which IPMaze
shows as not recorded until you record it.

On Docker's default network the container has no address on yours, so **every**
network is scanned as one behind a router: fine if all of them are, otherwise a
weaker scan.

`NET_RAW` is what ARP and ping need. The scanner runs as uid 1000 and gets it
from a capability on its binary, so **don't set `no-new-privileges`**: it can
disable that, and then no network can be scanned. Without `NET_RAW` the
container doesn't start, and Docker only says
`exec /usr/local/bin/ipmaze-scanner: operation not permitted`.

## A cycle

Every `SCAN_INTERVAL_SECONDS` (default an hour), for each network, it asks every
usable address by ARP (twice for the silent ones) and sends IPMaze what answered.
Behind a router it pings every usable address, twice for the silent ones, then
tries those still silent [by TCP](#devices-that-ignore-the-ping). The network in
IPMaze is the one with that subnet at `IPMAZE_SITE_ID`: none, or more than one, is
an error.

What is sent, for each address that answered: its MACs and who made each card
(only by ARP, at most 8 an address), the name the reverse DNS has for it, and the
port that accepted when TCP found it. Also the subnet, the method, the exclusions
of `SCAN_EXCLUDE` that fall in the network, and `SCAN_INTERVAL_SECONDS`, so that
IPMaze can tell when a scan is old (not with `SCAN_RUN_ONCE`). It takes the place
of that network's last scan.

A network that couldn't be scanned, or only in part, sends nothing: IPMaze keeps
the last scan, and the reason is in the log. That is also so when the link goes
while it is scanned: the interface that lost it or, behind a router, the one that
holds the address the scan leaves from. A link that drops and comes back in the
meantime goes unnoticed, and so does any when that address is on the loopback. A
report that fails is dropped, not queued: the next cycle sends a new one.

An interface with an address in the network but no link, no MAC, or down, is an
error for that network, never a scan by ping in its place. So is an address that
goes away once the scanner has seen it there, on an interface it could use or not
(some systems drop it with the link):
`this machine no longer has an address in 10.20.0.0/24`. After a restart, or with
`SCAN_RUN_ONCE`, the scanner can't know that it had one, and scans by ping:
`method` in the log shows it. If you moved the machine off the network on
purpose, restart the scanner.

What counts is the subnet as you list it. A machine whose own address is outside
it scans it by ping even when a wider mask puts both on one segment: at
`10.20.0.5/16`, `10.20.5.0/24` is scanned by ping. There the system adds ARP
requests of its own to the pings, so `SCAN_RATE` isn't a ceiling: set it lower.

### Devices that ignore the ping

Many devices, and the firewalls before them, drop a ping and still serve a page.
So on a network behind a router every address that stayed silent is also tried by TCP, on each port of `SCAN_TCP_PORTS` (default `443,80,22`)
in that order, until it accepts on one. Such an address counts like one that
answered the ping, and is sent with the `port`.

- Only a completed connection counts. A refusal doesn't, because some firewalls
  send one for every address: a device that is on, ignores the ping and has none
  of these ports open stays silent.
- The connection is closed at once and nothing is sent. The device sees it
  anyway: an SSH server, or an intrusion detector, may log one from the scanner
  at every cycle. To leave port 22 out, set `SCAN_TCP_PORTS=443,80`; `off` turns
  all of it off.
- It makes the scan longer: the silent addresses × the ports ÷ `SCAN_RATE`, in
  seconds. A silent `/24` takes about 15 seconds more, at 50 a second with three
  ports.
- When the scanner itself can't start any of a pass (no route, too many open
  files), that network fails with `tcp failed` and nothing is sent. On a machine
  that can't open connections set `SCAN_TCP_PORTS=off`.

On its own segment it isn't needed: ARP already finds every device.

## The log

The differences are in IPMaze, on the network's page. The log says what was
scanned and what failed:

```
level=INFO msg="scan done" network=10.20.0.0/24 method=arp answered=41
level=ERROR msg="scan failed" network=10.20.1.0/24 error="the token can't report a scan: make one for the Scanner purpose (POST /api/sites/…/agent/scan: IPMaze answered 403: …)"
```

`scan done` is written once IPMaze has taken the report. With
`SCAN_LOG_LEVEL=DEBUG` it is followed by one `found` line for each address that
answered:

```
level=DEBUG msg=found network=10.20.0.0/24 ip=10.20.0.57 mac=00:00:5E:00:53:57 vendor="Example Devices, Inc." name=printer-02.lan ping=yes
level=DEBUG msg=found network=10.20.1.0/24 ip=10.20.1.57 port=443
```

- `mac` and `vendor`, only with `method=arp`. `vendor` is who made the network
  card; a MAC made up by software has none. With several MACs there is one vendor
  per MAC, in the same order, `unknown` where the list has none. The list is in
  the image and is as old as the release; `vendors` in the first line of the log
  says how many it has.
- `name` is the reverse DNS name of the address. The DNS server asked is the
  machine's own (the container's, on a Docker network): the private addresses of
  every device that answered are sent to it, and it only knows them if it is the
  network's. Most often the name is what the device said of itself to the DHCP
  server: a hint, not a proof. `SCAN_DNS=false` turns it off.
- `ping`, only with `method=arp`: whether the device answered a ping. It is only
  in the log, not sent, so the devices of the scanner's own segment are pinged
  only with `DEBUG`. The scanner's own address isn't pinged.

| Error | What to do |
| --- | --- |
| `the token can't report a scan` | Make a token for the Scanner purpose, see [Token](#token) |
| `the token has no access to the workspace of X-Tenant-ID` | Take `X-Tenant-ID` out of `IPMAZE_EXTRA_HEADERS`: it isn't needed |
| `was lost during the scan` | Check the cable or the Wi-Fi of the scanner's machine |
| `tcp failed` | On a machine that can't open connections, `SCAN_TCP_PORTS=off` |
| `this IPMaze doesn't take scans` | Update IPMaze |
| `no network with this subnet at the site` | Check `SCAN_NETWORKS` and `IPMAZE_SITE_ID` |
| `no such site, or the token has no access to it` | Check `IPMAZE_SITE_ID`, and that the site is yours or in a workspace of the token's: a service account's is its own, a personal token's are those you are a member of |
| `recorded more than once at the site` | A scan can't tell which of the two it is of |
| `the scan is bigger than IPMaze accepts` | Raise `MAX_BODY_BYTES` on IPMaze (or the limit of the proxy before it), or scan smaller networks |

Two limits of a scan:

- A router doing proxy ARP answers for addresses nobody has.
- A device whose firewall ignores the ping is still found by ARP, but behind a
  router only if it accepts a connection on one of `SCAN_TCP_PORTS`.

## Token

A **read-write** token of the **Scanner** purpose: it can report a scan and
nothing else. Make a personal `ipmz_…` one in *Settings → API tokens*, or a
workspace service account's `ipmzt_…` one with the role `manager`. A token with no
limits works too, but could change everything.

A service account can also be
[kept to its site](../../docs/authentication.md#service-tokens-kept-to-some-sites):
with both choices it reports there and nowhere else.

A personal token also reports for a site of a shared workspace, where you are an
admin or a manager. It needs no `X-Tenant-ID` header: the site says which
workspace it is.

## Sensitive networks

- `SCAN_RATE` lowers the packets sent per second, and the connections.
- `SCAN_EXCLUDE` lists addresses never probed. IPMaze is told which they are, and
  takes at most 100 entries for one network: put neighbouring addresses in a CIDR.
- `SCAN_PING=false` turns the ping off. A network behind a router then can't be
  scanned, and fails.
- `SCAN_TCP_PORTS=off` opens no connection.

ARP requests, pings and connections are active probes: **on a network where nothing may be
probed, don't run it**.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `IPMAZE_URL` | required | Base URL of IPMaze |
| `IPMAZE_SITE_ID` | required | UUID of the site the networks are at |
| `IPMAZE_TOKEN` | required | See [Token](#token) |
| `SCAN_NETWORKS` | required | CIDRs separated by commas, IPv4, `/20` to `/30`: network addresses, no host bits. The ones this machine has no address in are scanned by ping and TCP |
| `IPMAZE_EXTRA_HEADERS` | none | Headers for the IPMaze requests, one line of JSON, e.g. the credentials of an access gateway (as in the [speedtest agent](../speedtest/README.md)). `Authorization`, `Content-Type`, `Host` and `Content-Length` are refused; values are never logged |
| `SCAN_EXCLUDE` | none | Addresses or CIDRs, never probed. At most 100 entries in one network, and never every address of one |
| `SCAN_INTERVAL_SECONDS` | `3600` | Between two cycles, 60 to 604800. Sent with each report |
| `SCAN_RATE` | `50` | Packets a second, 1 to 1000, ARP and ping together. On its own segment a ping (only with `DEBUG`) counts as two, because the system may send an ARP request before it. Also the TCP connections started a second |
| `SCAN_PING` | `true` | `false`: ARP only, and a network behind a router fails. On its own segment the scanner pings only with `SCAN_LOG_LEVEL=DEBUG` |
| `SCAN_TCP_PORTS` | `443,80,22` | Behind a router, the ports tried on what doesn't answer the ping, in this order: 1 to 65535, no duplicates, at most 10. `off` for none. See [above](#devices-that-ignore-the-ping) |
| `SCAN_DNS` | `true` | `false`: no reverse DNS, so no names are sent |
| `SCAN_RUN_ONCE` | `false` | One cycle, then exit 0 (done) or 1 (something failed: a network not scanned, or a report not taken). A ping that fails after the ARP doesn't count: the scan is sent and a warning says it |
| `SCAN_HTTP_TIMEOUT_SECONDS` | `20` | One request to IPMaze, 1 to 604800 |
| `SCAN_LOG_LEVEL` | `INFO` | `DEBUG` (also every address that answered, and on its own segment whether it answers a ping), `INFO`, `WARN`, `ERROR` |

A configuration error (a missing or invalid variable) exits with code 2 and
names the variable.

## Develop

```sh
cd integrations/scanner
go vet ./... && go test ./...
docker build -t ipmaze-scanner .
```

Standard library only. The tests never touch a real network.
