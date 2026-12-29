# IPMaze network scanner

Scans the network segment it stands on with ARP and ping, compares what
answers with what IPMaze records, and writes the differences in its log. It
**only reads** from IPMaze: nothing there ever changes. You read the report and
correct the inventory; the next cycle no longer finds the difference.

It doesn't look past a router (MACs can't be seen from there), read names, scan
ports or listen passively.

Image: `ghcr.io/amaze-labs/ipmaze-scanner:latest` (or a release version, e.g.
`:1.2.3`), published by the **Release** workflow. A static Go binary on Alpine,
for `linux/amd64` and `linux/arm64`.

## Where to run it

On a machine with an interface on the segment, **one scanner per segment**. It
needs Docker on Linux: with Docker Desktop, the `host` network is a virtual
machine's, not yours. A machine on several VLANs, with an address on each, can
list several networks in one scanner.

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

A macvlan network on the segment works too, instead of `host`.

`NET_RAW` is what ARP and ping need. The scanner runs as uid 1000 and gets it
from a capability on its binary, so **don't set `no-new-privileges`**: it can
disable that, and then no network can be scanned. Without `NET_RAW` the
container doesn't start, and Docker only says
`exec /usr/local/bin/ipmaze-scanner: operation not permitted`.

## A cycle

Every `SCAN_INTERVAL_SECONDS` (default an hour) it reads IPMaze, then for each
network asks every usable address by ARP (twice for the silent ones), pings
those that answered, compares and writes the report. A network is the one with
that subnet at `IPMAZE_SITE_ID`, and this machine needs an address in it.

## The report

One summary per network and cycle, then one line per finding:

```
level=INFO msg="scan done" network=10.20.0.0/24 answered=41 match=38 differences=3 silent=5
level=WARN msg="not recorded" network=10.20.0.0/24 ip=10.20.0.57 mac=00:00:5E:00:53:57 pool=outside ping=yes
level=WARN msg="address changed" network=10.20.0.0/24 ip=10.20.0.18 mac=00:00:5E:00:53:18 device=nas-01 recorded=10.20.0.15 ping=yes
```

`device` is who the MAC (or the silent address) is recorded on; `owner` is who
the address is recorded on, left out when that is `device`. With a MAC nobody
has recorded there is only `owner` (`MAC missing`, `different device`).
`ping=no` only says the device didn't answer a ping. The scanner's own address
is compared like any other but not pinged, so its line has no `ping`.

A finding is written when it first appears, and again only if it comes back
after 24 hours without it (two intervals when that is longer). This is kept in
memory: a restart writes the whole list.

| Finding | Level | It means | What to do |
| --- | --- | --- | --- |
| `not recorded` | WARN | An address and a MAC nobody has. `pool` says whether it is in the DHCP pool | Find the device and record it |
| `not recorded, local MAC` | INFO | The same, with a MAC made up by software: a virtual machine or container (see `hint`), or a phone using a random one | Record it if it should be there |
| `address changed` | WARN | A recorded device answers here, not at its recorded address (`recorded`) | Correct the address, or give the device the recorded one |
| `additional address` | INFO | A recorded device answers at its address and at this one too | Record the second address if it is meant to be there |
| `address not recorded` | INFO | A recorded device with no address on this network answers here | Record the address |
| `different device` | WARN | The address is recorded on one device, another answers | See which of the two is right: the address, or the MAC recorded |
| `MAC missing` | INFO | The recorded device has no MAC for this address | Copy the MAC into IPMaze, after checking it is that device |
| `reserved but in use` | WARN | An address kept for later answers | Record the device, or take it off that address |
| `IP conflict` | WARN | Two or more MACs answer for one address | Find who has the same address and move it |
| `one MAC on many addresses` | WARN | One MAC answers on 10 or more unrecorded addresses: a router doing proxy ARP | Turn proxy ARP off on the router if you don't want it |
| `did not answer` | INFO | A recorded address stayed silent | Nothing by itself: it is **not** "gone". The device may be off or asleep |

`SCAN_LOG_LEVEL=WARN` hides the `INFO` findings and the summary.

DHCP devices have no recorded address, so their silence isn't reported.

Two limits:

- On a small segment, or a fully recorded one, a router doing proxy ARP may
  have fewer than 10 addresses to answer on: it then shows as `IP conflict`,
  `different device` and `additional address` lines.
- A device whose firewall ignores ping is still found, by ARP.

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
| lines, only when the scanned segment itself is public | `public_addresses`, `interface_id`, `port_id`, `appliance_id` |

Names are optional (`hosts.hostname`, `appliances.name`, `vips.hostname` with
`vips.ip`): without them an alias or the id is shown (a VIP's id needs
`vips.ip` too). When a property that is needed is missing, the cycle fails with
an error naming it.

## Sensitive networks

- `SCAN_RATE` lowers the packets sent per second.
- `SCAN_EXCLUDE` lists addresses never probed.
- `SCAN_PING=false` turns the ping off.

ARP requests are still active probes: **on a network where nothing may be
probed, don't run it**.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `IPMAZE_URL` | required | Base URL of IPMaze |
| `IPMAZE_SITE_ID` | required | UUID of the site this segment is at |
| `IPMAZE_TOKEN` | required | See [Token](#token) |
| `SCAN_NETWORKS` | required | CIDRs separated by commas, IPv4, `/20` to `/30`: network addresses, no host bits |
| `IPMAZE_EXTRA_HEADERS` | none | Headers for the IPMaze requests, one line of JSON, e.g. the credentials of an access gateway (as in the [speedtest agent](../speedtest/README.md)). `Authorization`, `Content-Type`, `Host` and `Content-Length` are refused; values are never logged |
| `SCAN_EXCLUDE` | none | Addresses or CIDRs, never probed nor reported |
| `SCAN_INTERVAL_SECONDS` | `3600` | Between two cycles, 60 to 604800 |
| `SCAN_RATE` | `50` | Packets a second, 1 to 1000, ARP and ping together |
| `SCAN_PING` | `true` | |
| `SCAN_RUN_ONCE` | `false` | One cycle, then exit 0 (done) or 1 (something failed). A ping that fails doesn't count: the report is written and a warning says it |
| `SCAN_HTTP_TIMEOUT_SECONDS` | `20` | One request to IPMaze, 1 to 604800 |
| `SCAN_LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARN`, `ERROR` |

A configuration error (a missing or invalid variable) exits with code 2 and
names the variable.

## Develop

```sh
cd integrations/scanner
go vet ./... && go test ./...
docker build -t ipmaze-scanner .
```

Standard library only. The tests never touch a real network.
