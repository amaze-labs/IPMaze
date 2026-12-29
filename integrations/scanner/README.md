# IPMaze network scanner

Scans your networks with ARP, ping and TCP, compares what answers with what IPMaze
records, and writes the differences in its log. It **only reads** from IPMaze:
nothing there ever changes. You read the report and correct the inventory; the
next cycle no longer finds the difference.

It doesn't look for open services or listen passively.

Image: `ghcr.io/amaze-labs/ipmaze-scanner:latest` (or a release version, e.g.
`:1.2.3`), published by the **Release** workflow. A static Go binary on Alpine,
for `linux/amd64` and `linux/arm64`.

## Where to run it

**Inside the segment if you can**: there the scanner sees everything. Behind a
router it sees only the addresses that answer a ping or accept a TCP connection.
The method is chosen for each network, and the report says it:

| | `method=arp` | `method=ping` |
| --- | --- | --- |
| When | This machine has an address in the network | It has none: the network is behind a router |
| Finds | Every device that is on, whatever its firewall | Only the devices that answer a ping, or accept a connection on one of `SCAN_TCP_PORTS`, and only if the routers and firewalls on the way let it through |
| Tells | Which device it is, by its MAC: one that moved, one in another's place, two with the same address | Only that somebody is at the address, not who |
| DHCP pool | A recorded DHCP device is recognized by its MAC | Nothing tells it from a stranger: unrecorded addresses there are only counted (`leases`) |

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
know. A Docker host can't be reached from its own macvlan containers, so if it is
recorded in that network it is always `did not answer`. And the container has an
address and a MAC of its own there: `not recorded, local MAC`, until you record it.

On Docker's default network the container has no address on yours, so **every**
network is scanned as one behind a router: fine if all of them are, otherwise a
weaker scan.

`NET_RAW` is what ARP and ping need. The scanner runs as uid 1000 and gets it
from a capability on its binary, so **don't set `no-new-privileges`**: it can
disable that, and then no network can be scanned. Without `NET_RAW` the
container doesn't start, and Docker only says
`exec /usr/local/bin/ipmaze-scanner: operation not permitted`.

## A cycle

Every `SCAN_INTERVAL_SECONDS` (default an hour) it reads IPMaze, then for each
network asks every usable address by ARP (twice for the silent ones), pings
those that answered, compares and writes the report. Behind a router it pings
every usable address, twice for the silent ones, then tries those still silent
[by TCP](#devices-that-ignore-the-ping). A network is the one with
that subnet at `IPMAZE_SITE_ID`.

An interface with an address in the network but no link, no MAC, or down, is an
error for that network, never a scan by ping in its place. So is an address that
goes away once the scanner has seen it there, on an interface it could use or not
(some systems drop it with the link):
`this machine no longer has an address in 10.20.0.0/24`. After a restart, or with
`SCAN_RUN_ONCE`, the scanner can't know that it had one, and scans by ping:
`method` in the summary shows it. If you moved the machine off the network on
purpose, restart the scanner.

What counts is the subnet as you list it. A machine whose own address is outside
it scans it by ping even when a wider mask puts both on one segment: at
`10.20.0.5/16`, `10.20.5.0/24` is scanned by ping. There the system adds ARP
requests of its own to the pings, so `SCAN_RATE` isn't a ceiling: set it lower.

### Devices that ignore the ping

Many devices, and the firewalls before them, drop a ping and still serve a page.
So on a network behind a router every address that stayed silent, recorded or
not, is also tried by TCP, on each port of `SCAN_TCP_PORTS` (default `443,80,22`)
in that order, until it accepts on one. Such an address counts like one that
answered the ping, and its lines say the `port`.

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
- When the scanner itself can't start any (no route, too many open files), it
  says `tcp failed` and writes the report with what it had found.

On its own segment it isn't needed: ARP already finds every device.

## The report

One summary per network and cycle, then one line per finding:

```
level=INFO msg="scan done" network=10.20.0.0/24 method=arp answered=41 match=38 differences=3 silent=5
level=WARN msg="not recorded" network=10.20.0.0/24 ip=10.20.0.57 mac=00:00:5E:00:53:57 pool=outside ping=yes
level=WARN msg="address changed" network=10.20.0.0/24 ip=10.20.0.18 mac=00:00:5E:00:53:18 device=nas-01 recorded=10.20.0.15 ping=yes
level=INFO msg="scan done" network=10.20.1.0/24 method=ping answered=20 match=12 leases=7 differences=1 silent=3
level=WARN msg="not recorded" network=10.20.1.0/24 ip=10.20.1.57 pool=outside port=443
```

`leases`, only with `method=ping`, counts the addresses that answered inside the
DHCP pool and that nobody has recorded: they may well be the leases of recorded
DHCP devices. There, lines have no `mac` and no `ping`: answering the ping is how
the address was seen, unless `port` says that it accepted a TCP connection on
that one.

`device` is who the MAC (or the silent address) is recorded on; `owner` is who
the address is recorded on, left out when that is `device`. With a MAC nobody
has recorded there is only `owner` (`MAC missing`, `different device`). For a
reserved address `owner` is what it is kept for, when the token may read it.
`ping=no` only says the device didn't answer a ping. The scanner's own address
is compared like any other but not pinged, so its line has no `ping`.

When an address answered and `device` is empty, the line also says who it may be:

```
level=WARN msg="not recorded" network=10.20.0.0/24 ip=10.20.0.57 mac=00:00:5E:00:53:57 pool=outside vendor="Example Devices, Inc." name=printer-02.lan ping=yes
```

- `vendor` is who made the network card, from the MAC, so only with `method=arp`.
  A MAC made up by software has none. An `IP conflict` has it even with a
  `device`, which may be only one of those in it: one per MAC, in the same order,
  `unknown` where the list has none. The list is in the image and is as old as
  the release; `vendors` in the first line of the log says how many it has.
- `name` is the reverse DNS name of the address. The DNS server asked is the
  machine's own (the container's, on a Docker network): the private addresses of
  the unknown devices are sent to it, and it only knows them if it is the
  network's. Most often the name is what the device said of itself to the DHCP
  server: a hint, not a proof. `SCAN_DNS=false` turns it off.

A finding is written when it first appears, or when its level, `mac`, `device`,
`owner` or `recorded` changes. The same one is written again only if it comes back
after 24 hours without it (two intervals when that is longer). This is kept in
memory: a restart writes the whole list.

| Finding | Level | It means | What to do |
| --- | --- | --- | --- |
| `not recorded` | WARN | An address and a MAC nobody has. `pool` says whether it is in the DHCP pool. With `method=ping`, an address nobody has outside the pool; INFO when IPMaze has no pool for the network (`pool=unknown`), because it may be a lease | Find the device and record it |
| `not recorded, local MAC` | INFO | The same, with a MAC made up by software: a virtual machine or container (see `hint`), or a phone using a random one | Record it if it should be there |
| `address changed` | WARN | A recorded device answers here, not at its recorded address (`recorded`) | Correct the address, or give the device the recorded one |
| `additional address` | INFO | A recorded device answers at its address and at this one too | Record the second address if it is meant to be there |
| `address not recorded` | INFO | A recorded device with no address on this network answers here | Record the address |
| `different device` | WARN | The address is recorded on one device, another answers | See which of the two is right: the address, or the MAC recorded |
| `MAC missing` | INFO | The recorded device has no MAC for this address | Copy the MAC into IPMaze, after checking it is that device |
| `reserved but in use` | WARN | An address kept for later answers | Record the device, or take it off that address |
| `IP conflict` | WARN | Two or more MACs answer for one address | Find who has the same address and move it |
| `one MAC on many addresses` | WARN | One MAC answers on 10 or more unrecorded addresses: a router doing proxy ARP. `addresses` is how many, `ip` the lowest of them | Turn proxy ARP off on the router if you don't want it |
| `did not answer` | INFO | A recorded address stayed silent | Nothing by itself: it is **not** "gone". The device may be off or asleep. With `method=ping` it says even less: the device, or a firewall before it, may ignore the ping and have none of `SCAN_TCP_PORTS` open |
| `nothing answered` | WARN | Only with `method=ping`: nobody answered, or only the gateway while a recorded address stayed silent (`answered=1`: a router answers for itself even when its firewall drops the rest), so the network's `did not answer` lines are left out. It counts neither in `differences` nor in `silent` | Look for a firewall that drops everything, or a missing route |
| `every address answered` | WARN | Only with `method=ping`: at least 95 % of the addresses asked answered (a few replies may be lost; on a small network it takes all of them), 10 or more of them nobody's. It is then the network's only finding. `addresses` is how many answered | Look for a firewall or a VPN that answers the ping, or accepts connections, for everybody: this scan says nothing about the network |

With `method=ping` only `not recorded`, `reserved but in use`, `did not answer`,
`nothing answered` and `every address answered` are possible: the others need the
MAC.

`SCAN_LOG_LEVEL=WARN` hides the `INFO` findings and the summary.

The devices in order are only counted (`match`). To see everything that answered,
set `SCAN_LOG_LEVEL=DEBUG`: every scan then also writes one `found` line per
address, the recorded ones and the others. It names the `device` and the `owner`
as the address's finding does, or only the `device` when all is in order. With
neither, no device has it (the gateway's address, too, when it is on none), or
the token doesn't show whose it is. With `method=ping` an address with
`pool=inside` may also be a recorded DHCP device's: without the MAC nothing
tells which:

```
level=DEBUG msg=found network=10.20.0.0/24 ip=10.20.0.10 mac=00:00:5E:00:53:0A device=nas-02 ping=yes
level=DEBUG msg=found network=10.20.0.0/24 ip=10.20.0.11 mac=00:00:5E:00:53:0B owner=nas-03 ping=yes
level=DEBUG msg=found network=10.20.1.0/24 ip=10.20.1.150 pool=inside
```

DHCP devices have no recorded address, so their silence isn't reported.

Two limits:

- On a small segment, or a fully recorded one, a router doing proxy ARP may
  have fewer than 10 addresses to answer on: it then shows as `IP conflict`,
  `different device` and `additional address` lines.
- A device whose firewall ignores the ping is still found by ARP, but behind a
  router only if it accepts a connection on one of `SCAN_TCP_PORTS`.

## Token

A **read-only** token is enough: a personal `ipmz_…` one from *Settings → API
tokens*, or a workspace service account's `ipmzt_…`. A personal token on a
shared workspace also needs the workspace's id:

```
IPMAZE_EXTRA_HEADERS={"X-Tenant-ID":"<workspace id>"}
```

A token with no limits works, and so does the *Monitoring* purpose. To limit it
further, it must read the hosts area and:

| Area | Properties |
| --- | --- |
| networks | `subnet`, `site_id`, `gateway`, `dhcp_start`, `dhcp_end`, `addresses` |
| interfaces | `host_id`, `ip`, `mac`, `addressing`, `network_id` |
| appliances | `management_ip`, `management_mac`, `network_ids`, `addresses` |
| ports | `mac` |
| lines, only when the scanned network itself is public | `public_addresses`, `interface_id`, `port_id`, `appliance_id` |

Names are optional (`hosts.hostname`, `appliances.name`, `vips.hostname` with
`vips.ip`): without them an alias or the id is shown (a VIP's id needs
`vips.ip` too). So is what a reserved address is kept for: `reservations.note`, or
`lines.description` for a public address nobody has. Without it the line has no
`owner`; the *Monitoring* purpose hides both. When a property that is needed is
missing, the cycle fails with an error naming it.

## Sensitive networks

- `SCAN_RATE` lowers the packets sent per second, and the connections.
- `SCAN_EXCLUDE` lists addresses never probed.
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
| `SCAN_EXCLUDE` | none | Addresses or CIDRs, never probed nor reported |
| `SCAN_INTERVAL_SECONDS` | `3600` | Between two cycles, 60 to 604800 |
| `SCAN_RATE` | `50` | Packets a second, 1 to 1000, ARP and ping together. On its own segment a ping counts as two, because the system may send an ARP request before it. Also the TCP connections started a second |
| `SCAN_PING` | `true` | `false`: ARP only, and a network behind a router fails |
| `SCAN_TCP_PORTS` | `443,80,22` | Behind a router, the ports tried on what doesn't answer the ping, in this order: 1 to 65535, no duplicates, at most 10. `off` for none. See [above](#devices-that-ignore-the-ping) |
| `SCAN_DNS` | `true` | `false`: no reverse DNS, so no `name` on unknown devices |
| `SCAN_RUN_ONCE` | `false` | One cycle, then exit 0 (done) or 1 (something failed). A ping that fails after the ARP doesn't count: the report is written and a warning says it |
| `SCAN_HTTP_TIMEOUT_SECONDS` | `20` | One request to IPMaze, 1 to 604800 |
| `SCAN_LOG_LEVEL` | `INFO` | `DEBUG` (also every address that answered), `INFO`, `WARN`, `ERROR` |

A configuration error (a missing or invalid variable) exits with code 2 and
names the variable.

## Develop

```sh
cd integrations/scanner
go vet ./... && go test ./...
docker build -t ipmaze-scanner .
```

Standard library only. The tests never touch a real network.
