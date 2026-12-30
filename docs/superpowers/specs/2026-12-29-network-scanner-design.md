# Network scanner — design (#595)

Reading IPMaze, the comparison, the report in the log and the token below are no
longer the scanner's: it reads nothing, sends IPMaze what answered with a
read-write token of the Scanner purpose, and IPMaze compares. See
[`2026-12-29-scan-results-design.md`](2026-12-29-scan-results-design.md).

First version: it finds what answers on the networks it is given, compares it
with IPMaze and writes the differences in its log. It changes nothing in IPMaze.

## Why

Everything in IPMaze is typed by hand, and afterwards nothing says when the
inventory and the network no longer agree. Before letting a scan write
anything, we want to see how well the matching works on real networks.

## Goals

- A scanner on the segment sees everything; one behind a router still sees which
  addresses answer a ping or accept a TCP connection. It only makes outbound HTTP(S) calls to the API, so
  IPMaze never needs to reach the networks.
- A report a person can act on: few lines, each one a real difference.
- Silence is never reported as absence.

## Non-goals

- Writing to IPMaze, or any change to the core.
- mDNS names, passive discovery, port scans: the few ports tried by TCP only tell
  whether somebody is there.
- Comparing names: the DNS name of an unknown device is a hint for a person.
- First / last seen, the scanner's own status in IPMaze.

## Approaches

**A — our own ARP and ping, Go standard library.** One static binary like the
speedtest and position agents, every reply seen, the rate ours to hold. We
write two small packet formats ourselves. ARP doesn't cross a router: there a
ping, or a TCP connection, still tells which addresses are in use.

**B — run `nmap` or `arp-scan`.** Less code, but another program in the image,
its licence to carry, and its text output to parse. Rejected.

**C — let the kernel resolve and read its ARP table.** No raw socket for ARP,
but the table keeps one MAC per address, so an IP conflict is invisible, and
the ping needs the capability anyway on the host's network. Rejected.

**Chosen: A.**

## A cycle

The method is chosen for each network: this machine has an interface with an
address in it → ARP; none → ping, then TCP for the silent ones, the
network is behind a router. An interface that has an address there and can't be used (no link, down,
no MAC, no ARP socket) is an error for that network: a pulled cable must not turn
into a weaker scan. Some systems drop the address with the link, so a network where
the scanner has once found an address of this machine, on an interface it could use
or not, is an error too when the address is gone:
`this machine no longer has an address in 10.20.0.0/24`. A failure to read the
interfaces says nothing about where the machine is, and marks no network. This is kept in memory: a
restart, or `SCAN_RUN_ONCE`, can't know it.

1. Read IPMaze: `GET /api/networks`, `/api/hosts/overview`,
   `/api/appliances/overview`, and `/api/networks/{id}/addresses` for each
   scanned network, just before its sweep. If one of the first three fails, the
   cycle is skipped: nothing is scanned. If a network's addresses can't be read,
   that network isn't scanned and the others go on.
2. For each network this machine is on: ARP requests to every usable address
   less `SCAN_EXCLUDE`, at `SCAN_RATE` packets a second; a second pass for the
   silent ones; 2 seconds of waiting after each pass.
   With `SCAN_PING` and `SCAN_LOG_LEVEL=DEBUG`, one ICMP echo to each address that
   answered. It only adds `ping=yes|no` to a `found` line, so without those lines
   nobody is pinged: a device that ignores it is still there. The kernel
   may send an ARP request of its own before an echo, so each counts as two
   packets: at `SCAN_RATE` it gets the time of two.
3. For each network behind a router: one ICMP echo to every usable address less
   `SCAN_EXCLUDE`, at `SCAN_RATE`; a second pass for the silent ones, because the
   first packet is often lost while the router resolves; the same wait after each.
   The source address is the system's choice, by its routes. A reply counts only
   from the very address asked. With `SCAN_PING=false` the network fails:
   `10.20.0.0/24 is behind a router and SCAN_PING is false`.
   Then TCP, for the devices that ignore a ping: every address still silent,
   recorded or not, is tried on each of `SCAN_TCP_PORTS`, in that order, one pass
   per port, each only on the addresses the one before left silent. Connections
   start at `SCAN_RATE` a second and get 1 second each. Only a completed one
   counts, and it is closed at once with nothing sent. A refusal (RST) doesn't:
   some firewalls send one in the target's place, for every address. When this
   machine could start no connection of a pass (no route, too many open files),
   that is not silence: the network fails with `tcp failed` and nothing of it is
   sent. Not on a local segment, where ARP already finds every device, whatever
   its firewall.
4. Compare, then write the report.

A network is found by its subnet **and** `IPMAZE_SITE_ID`: the same subnet may
be recorded at two sites (#724). No match, or more than one, is an error for
that network and the others go on; the first also says what to check,
`IPMAZE_SITE_ID` and `X-Tenant-ID`. Every address the machine has in the network
counts as seen, with that interface's MAC (it doesn't answer its own ARP).

## Comparison

A device is a host or an appliance. Its MACs are all the ones recorded on it: a
host's interfaces, an appliance's management MAC and its ports'. VLANs, bridges
and bonds share a MAC, so the comparison is by device, never by interface.

For each address that answered, the first row that applies:

| # | Seen | Finding | Level |
|---|---|---|---|
| 1 | one MAC on 10 or more addresses nobody has recorded | `one MAC on many addresses` (one line: a router doing proxy ARP) | WARN |
| 2 | the address is a VIP's, or its owner is hidden from the token | match: a VIP's MAC follows the failover | |
| 3 | two or more MACs, not all of one device | `IP conflict` | WARN |
| 4 | the address is reserved | `reserved but in use` | WARN |
| 5 | the address is a device's, the MAC is one of that device's | match | |
| 6 | the address is a device's, the MAC is another recorded device's | `different device`, naming both | WARN |
| 7 | the address is a device's with a MAC recorded, the MAC is unknown | `different device` | WARN |
| 8 | the address is a device's with no MAC recorded, the MAC is unknown | `MAC missing` | INFO |
| 9 | the address is the recorded gateway, on nobody | match | |
| 10 | nobody's address, a device with a DHCP interface on this network | match, whatever the address | |
| 11 | nobody's address, a device whose recorded address here answers too | `additional address` | INFO |
| 12 | nobody's address, a device whose recorded addresses here are silent | `address changed` | WARN |
| 13 | nobody's address, a device with no address recorded here | `address not recorded` | INFO |
| 14 | nobody's address, unknown MAC, locally administered | `not recorded, local MAC` | INFO |
| 15 | nobody's address, unknown MAC | `not recorded` | WARN |

- A MAC caught by row 1 is then ignored everywhere but on its own device's
  addresses, on VIPs and on the network's recorded gateway: a router answering
  for others is no conflict with them. Kept on the gateway, it still shows a
  router whose MAC is missing or old. Two MACs on the gateway are a conflict
  even when one is a proxy's.
- An address left with no MAC after row 1 counts as silent.
- 6 names every device the MAC is recorded on.
- 4 says in `owner` what the address is kept for: the reservation's note, or the
  description of a public address nobody has.
- "A MAC recorded" in 7 and 8 is the one of **that address**: the interface's,
  the management MAC, the port's a further address names. A router's further
  address with no port, or a public address recorded on a device, has nowhere
  to record one, so an unknown MAC there is a match, not 8.
- In 11 and 12, a recorded address counts as answering only with a MAC of the
  device; one that wasn't probed counts as answering.
- An address named in an `address changed` gets no `did not answer`.
- A MAC recorded on several devices: 5 and 10 hold if they do for any of them;
  otherwise 13, naming all.
- 14 and 15 say `pool=inside`, `outside` or `unknown` (no pool recorded). 14
  adds `hint="virtual machine or container"` for `52:54:00` and `02:42`; any
  other local MAC may be a phone's random one.
- A recorded address (host, appliance, VIP) that was probed and stayed silent is
  `did not answer`, INFO. Never "missing". DHCP devices have no address, so
  their silence isn't reported.

Behind a router no MAC is seen, so only addresses are compared, by a table of its
own. An address that accepted a TCP connection counts as one that answered the
ping. The first row that applies:

| Seen | Finding | Level |
|---|---|---|
| the address is somebody's (host, appliance, VIP, gateway, hidden) | match, by address only | |
| the address is reserved | `reserved but in use` | WARN |
| nobody's address, inside the DHCP pool | none, counted in `leases`: it may be a recorded DHCP device, nothing tells | |
| nobody's address, outside the pool | `not recorded`, `pool=outside` | WARN |
| nobody's address, no pool recorded | `not recorded`, `pool=unknown` | INFO |
| a recorded address (host, appliance, VIP) that stayed silent | `did not answer` | INFO |

- These lines have no `mac`, and no `ping`: answering it is how they were seen.
  The ones about an address found by TCP say on which port, `port=443`.
- When nobody answered, or only the gateway while a recorded address stayed
  silent, there is no `did not answer`, only one `nothing answered`, WARN: a
  firewall or a missing route is likelier than an empty network, and a router
  answers for its own address even when it drops what it forwards. The summary's
  `answered=1` tells the two apart. A network with no recorded gateway has only
  the first case. With every address excluded nothing was asked, and there is none.
- When at least 95 % of the addresses asked answered, rounded up, and 10 or more
  of them are nobody's (the leases too), one `every address answered`, WARN, takes
  the place of every other finding of the network: some firewalls and VPNs answer
  every ping, or accept every connection, and then the scan tells nothing about any address. Not all of them,
  because a reply may be lost; a /28 still needs its 14. It says how many answered
  in `addresses` and counts as one difference.

Whoever reads the report corrects IPMaze; the next cycle no longer finds the
difference.

## Report

`log/slog` text on stderr, like the other agents. One summary per network per
cycle, INFO:

```
level=INFO msg="scan done" network=10.20.0.0/24 method=arp answered=41 match=38 differences=3 silent=5
level=WARN msg="not recorded" network=10.20.0.0/24 ip=10.20.0.57 mac=00:00:5E:00:53:57 pool=outside ping=yes
level=WARN msg="address changed" network=10.20.0.0/24 ip=10.20.0.18 mac=00:00:5E:00:53:18 device=nas-01 recorded=10.20.0.15 ping=yes
level=INFO msg="scan done" network=10.20.1.0/24 method=ping answered=20 match=12 leases=7 differences=1 silent=3
level=WARN msg="not recorded" network=10.20.1.0/24 ip=10.20.1.57 pool=outside port=443
```

`method` is `arp` or `ping`, which TCP is part of; only `ping` has `leases`. `differences` counts the
findings of the tables; `silent` the `did not answer`; `nothing answered` is in
neither.
A finding is written when it first appears, and again only if it comes back
after 24 hours without it, or after two intervals when that is longer. One with
another MAC, level, `device`, `owner` or `recorded` is another finding, so with
`SCAN_LOG_LEVEL=WARN` an INFO that becomes a WARN is seen; `ping`, `port`, `pool`, `hint`
and, in the findings about many addresses, which and how many they are don't
count. This is kept in memory: a restart, or `SCAN_RUN_ONCE`, writes the whole list.

With `SCAN_LOG_LEVEL=DEBUG` every address that answered, a match or not, also gets
a `found` line, at every scan: `ip`, `mac`, `ping`, and the `device` and `owner`
its finding has (of a match, the `device` when known): an address IPMaze records
must not look like a stranger's once its finding is no longer written. Behind a
router, also `pool=inside` for a lease, and `port` when it was found by TCP.
Without `DEBUG` the matches are only counted.

A line about an address that answered and whose `device` is empty also says who
it may be, after `hint`:

```
level=WARN msg="not recorded" network=10.20.0.0/24 ip=10.20.0.57 mac=00:00:5E:00:53:57 pool=outside vendor="Example Devices, Inc." name=printer-02.lan ping=yes
```

- `vendor`: who made the network card, from the MAC, so by ARP only; never for a
  local MAC, which no maker gave. An `IP conflict` has it whatever `device` says,
  because that may name only one of them: one per MAC, in the order of `mac`,
  joined by ` | `, `unknown` where there is none, and no attribute when none is
  known. `one MAC on many addresses` has it too: it is the router's.
- `name`: the reverse DNS name from the system's resolver, without the final dot;
  of several, the first in alphabetical order. Asked only for the lines about to
  be written, after the scan: at most 10 at a time, 2 seconds each and 10 for a
  whole network, the findings before the `found` lines, which come back at every
  scan. When no name comes in time the line has no `name`, nothing else; one that
  comes with an error, about another record of the address, is good. A name is what a DHCP client says of itself: it is cut at 253
  characters, logged as text and never compared with IPMaze. Not on `one MAC on
  many addresses`, which is about no address in particular.
- Neither is part of what makes a finding the same.

The makers are Alpine's `hwdata-net`, the IEEE's list of 24-bit prefixes, cut to
the lines we read and put in the image: never fetched from the IEEE, whose site
refuses automated clients. The prefixes the IEEE keeps to divide among several
makers count as unknown. Without the file the scanner works, with no `vendor`;
`vendors` in the `starting` line says how many it has.

## Token

A read-only token that reads the scanned data. A limited token (#688) returns a
hidden field as `null` and names it in `_withheld`: taken for "not recorded", it
would turn into false findings. So a field the comparison needs that is withheld
fails the cycle with an error naming it. A hidden or aliased **name** is fine:
the alias is shown, or the id. So is what a reserved address is kept for: `owner`
is then left out. The README lists the properties to allow.

## Configuration

| Variable | Default | |
|---|---|---|
| `IPMAZE_URL` | required | |
| `IPMAZE_SITE_ID` | required | the site the networks are at |
| `IPMAZE_TOKEN` | required | |
| `SCAN_NETWORKS` | required | CIDRs separated by commas, IPv4, `/20` to `/30` |
| `IPMAZE_EXTRA_HEADERS` | none | as in the other agents (#497) |
| `SCAN_EXCLUDE` | none | addresses or CIDRs, never probed nor reported |
| `SCAN_INTERVAL_SECONDS` | `3600` | at least 60 |
| `SCAN_RATE` | `50` | packets a second, 1 to 1000, ARP and ping together, and TCP connections started a second; on a local segment a ping counts as two |
| `SCAN_PING` | `true` | `false`: a network behind a router fails |
| `SCAN_TCP_PORTS` | `443,80,22` | tried behind a router on what doesn't answer the ping: 1 to 65535, no duplicates, at most 10; `off` for none |
| `SCAN_DNS` | `true` | `false`: no reverse DNS, so no `name` |
| `SCAN_RUN_ONCE` | `false` | one cycle, then exit: 0 done, 1 anything failed. A ping that fails after the ARP doesn't count: the report is written and a warning says it |
| `SCAN_HTTP_TIMEOUT_SECONDS` | `20` | |
| `SCAN_LOG_LEVEL` | `INFO` | |

A configuration error exits 2 and names the variable, all the missing ones at
once.

## Container

`integrations/scanner/`, image `ghcr.io/amaze-labs/ipmaze-scanner`. It needs an
interface on the segment (`network_mode: host`, or a macvlan network), or just a
route to a network behind a router, and `NET_RAW` in both cases. It runs as uid 1000 with `cap_net_raw=ep` on the binary, so the
example drops every other capability and must not set `no-new-privileges`, which
can disable it. The image is published with the others from the next release.

## Changed after the conversation

- `IPMAZE_SITE_ID` is required: a subnet alone stopped being unique (#724).
- Withheld fields stop the cycle (#688).
- Routed networks by ping were in the request and had been left out by mistake:
  they are in, with a comparison of their own.
- Row 1 (proxy ARP) and rows 13 and 14's hint were added while writing.
- TCP behind a router was added after a test on a real network, where recorded
  addresses with port 443 open showed as `did not answer`: their firewalls drop
  the ping.
- `name` and `vendor` were added after the same test: an address and a MAC alone
  don't tell a person which device to look for.
