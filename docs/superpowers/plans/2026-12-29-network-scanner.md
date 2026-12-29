# Network scanner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a sidecar that scans a segment with ARP and ping, compares it with IPMaze and logs the differences, writing nothing.

**Architecture:** one Go binary in `integrations/scanner/`. Reading IPMaze, probing the network and comparing are separate files; `compare.go` is pure (no I/O, no clock), so every row of the spec's table is a unit test. The raw sockets sit behind a small interface, in one Linux-only file.

**Tech Stack:** Go (`go 1.24` in `go.mod`, the builder image of `integrations/position/Dockerfile`), standard library only, Alpine runtime image.

**Spec:** `docs/superpowers/specs/2026-12-29-network-scanner-design.md`

## Global Constraints

- Standard library only; `CGO_ENABLED=0`; `linux/amd64` and `linux/arm64`.
- Only `GET` requests to IPMaze. The core (`backend/`, `frontend/`) doesn't change.
- Never log the token or a header's value.
- Finding names, levels, variables and defaults exactly as in the spec.
- Everything in the repository in English, with invented data only: `10.20.0.0/24`, `site-a`, `nas-01`, MACs in `00:00:5E:00:53:xx`.
- Branch `feat/network-scanner`, local: **no push, no PR, no comment on the issue** until asked. Every commit carries `Refs #595` and `Co-authored-by: Claude <noreply@anthropic.com>`.
- Never scan a real network while testing: only a throwaway Docker network.

## Review Focus

1. A router doing proxy ARP answers for the whole subnet: one line, not 200 (Task 3).
2. A limited token hides the MACs: the cycle fails and says so, never "MAC missing" for every host (Task 2).
3. IPMaze is down or answers a login page from a gateway: the cycle is skipped, the agent stays up (Tasks 2 and 5).
4. A host with two interfaces on one network answers with both MACs: no IP conflict (Task 3).
5. A phone that comes and goes: not a new line every hour (Task 5).

## Files

| File | Holds |
|---|---|
| `main.go` | logging, signals, the loop, exit codes |
| `config.go` | `env`, `config`, `loadConfig`, extra headers (taken from `integrations/position/main.go`) |
| `inventory.go` | the API client and `inventory`, what IPMaze records about one network |
| `compare.go` | `compare` and `compareRouted`: the spec's two tables |
| `probe.go` | ARP and ICMP packets, `sweep`, `pingAll` |
| `probe_linux.go` | the raw sockets |
| `report.go` | what is written, and when again |

Each has its `_test.go`, except `probe_linux.go` (covered by Task 7).

---

### Task 1: Configuration

**Files:** create `integrations/scanner/{go.mod,config.go,config_test.go}`, `LICENSE` (copy of `integrations/position/LICENSE`).

**Produces:**

```go
type config struct {
	ipmazeURL, siteID, token string
	extraHeaders             map[string]string
	networks, exclude        []netip.Prefix // a single excluded address is a /32
	interval, httpTimeout    time.Duration
	rate                     int
	ping, runOnce            bool
}
type configError struct{ key, msg string }
func loadConfig(get env) (config, error)
func (c config) targets(n netip.Prefix) []netip.Addr // usable addresses less exclude
```

- [ ] Tests, table-driven on `loadConfig`:
  - nothing set → `configError` whose key names `IPMAZE_URL`, `IPMAZE_SITE_ID`, `IPMAZE_TOKEN` and `SCAN_NETWORKS`;
  - the four set → interval 1 h, rate 50, ping true, runOnce false, HTTP timeout 20 s;
  - refused, naming the variable: `SCAN_NETWORKS` = `10.20.0.5/24` (host bits), `10.20.0.0/19`, `10.20.0.0/31`, `fd00::/64`, `10.20.0.0/24,10.20.0.0/24` (twice); `SCAN_RATE` = `0`, `1001`; `SCAN_INTERVAL_SECONDS` = `59`; `SCAN_PING` = `maybe`; a site id that isn't a UUID;
  - spaces around the commas and a trailing comma are accepted;
  - `targets(10.20.0.0/29)` excluding `10.20.0.2` → `.1 .3 .4 .5 .6`.
- [ ] `cd integrations/scanner && go test ./...` fails to build, implement, passes with `go vet ./...`.
- [ ] Commit `feat(scanner): configuration`.

### Task 2: What IPMaze records

**Files:** create `inventory.go`, `inventory_test.go`.

**Consumes:** `config`.

**Produces:**

```go
type mac [6]byte
func parseMAC(s string) (mac, error)
func (m mac) String() string // 00:00:5E:00:53:01
func (m mac) local() bool    // m[0]&0x02 != 0

type device struct {
	id, name string // name falls back to the id
	macs     map[mac]bool
	dhcp     bool // a DHCP interface on this network
	addrs    map[netip.Addr]recorded // its addresses on this network
}
type recorded struct {
	mac        *mac // of this very address; nil = not recorded
	macUnknowable bool // a further appliance address with no port
}
type owner struct {
	kind     string // host, appliance, vip, reservation, gateway, hidden
	name     string
	deviceID string // host and appliance only
}
type inventory struct {
	network            netip.Prefix
	dhcpStart, dhcpEnd netip.Addr // zero = no pool recorded
	owners             map[netip.Addr]owner
	devices            map[string]*device
}
type client struct { /* config, *http.Client */ }
func newClient(c config) *client
type snapshot struct { /* the three answers read once per cycle */ }
func (c *client) load(ctx context.Context) (snapshot, error)
func (c *client) inventory(ctx context.Context, s snapshot, n netip.Prefix) (inventory, error)
```

Field sources: host MACs from `interfaces[].mac` of `/api/hosts/overview`; appliance MACs from `management_mac` and `ports[].mac` of `/api/appliances/overview`; addresses from `interfaces[]`, `management_ip` / `management_network` and `addresses[]` (`port_id` → that port's MAC); owners from the `AddressRow`s, the `reserved` kind left out, a withheld `kind` → `hidden`.

- [ ] Tests against `httptest.Server` with small hand-written answers:
  - two networks `10.20.0.0/24` at two sites → the one of `IPMAZE_SITE_ID`; none, or two at that site → an error naming the subnet; a `mesh` network is never picked;
  - a host with an interface on another network keeps that MAC in `macs` and not that address in `addrs`; one with a `dhcp` interface here has `dhcp` true;
  - an appliance: management address with its MAC, a further one with a port that has a MAC, a further one with no port (`macUnknowable`);
  - `_withheld` containing `mac` on an interface → an error containing `interfaces.mac`; the same for `ip`, `addressing`, `network` / `host_id`, `management_mac`, `management_ip`, and `subnet`, `site_id`, `dhcp_start`, `dhcp_end` on a network; `hostname` withheld → no error, the id as name;
  - status 401, status 200 with an HTML body, and a redirect to another host → an error each, the redirect not followed, the token in none of the messages;
  - the extra headers and `Authorization` are sent, every request is a `GET`.
- [ ] Red, implement (bodies up to 64 MiB; `CheckRedirect` returns `http.ErrUseLastResponse`), green, vet.
- [ ] Commit `feat(scanner): read what IPMaze records about a network`.

### Task 3: The comparison

**Files:** create `compare.go`, `compare_test.go`.

**Consumes:** `inventory`, `device`, `owner`, `mac`.

**Produces:**

```go
type sighting struct {
	macs []mac // distinct, in the order they came
	ping *bool // nil = not asked
}
type finding struct {
	kind     string // the spec's words: "address changed", "did not answer", …
	level    slog.Level
	ip       netip.Addr
	macs     []mac
	ping     *bool
	device   string   // who the MAC or the silent address is recorded on
	owner    string   // who the address is recorded on, when somebody else
	recorded []netip.Addr
	pool     string // inside, outside, unknown; "" = doesn't apply
	hint     string
	count    int // addresses, for "one MAC on many addresses"
}
type result struct {
	answered, matched int
	findings          []finding // by address
}
func compare(inv inventory, targets []netip.Addr, seen map[netip.Addr]sighting) result
```

- [ ] One subtest per row 1–15 of the spec's table, named after it, each asserting kind, level and the names or addresses in the finding. And:
  - 9 unrecorded addresses on one MAC → 9 findings; 10 → one, `count` 10, also when the MAC is a recorded router's; the same MAC next to a recorded host's own on that host's address → match;
  - a host whose two interfaces are on this network answers with both MACs → match; a bond's member MAC on the bond's address → match;
  - row 12 when the recorded address answers with somebody else's MAC → still `address changed`;
  - a MAC on two devices, one of them with DHCP here → match; neither → `address not recorded` naming both;
  - `pool` at `dhcp_start`, at `dhcp_end`, one past it, and with no pool;
  - `52:54:00:…` and `02:42:…` → the hint; `DA:…` → no hint;
  - silent: a recorded address not in `targets` gives nothing; a DHCP device gives nothing; a silent gateway on nobody and a silent reservation give nothing.
- [ ] Red, implement, green, vet.
- [ ] Commit `feat(scanner): compare what answers with what is recorded`.

### Task 4: Probing

**Files:** create `probe.go`, `probe_test.go`, `probe_linux.go`.

**Produces:**

```go
type link interface {
	own() map[netip.Addr]mac // this machine's addresses on the network
	requestARP(target netip.Addr) error
	replies() <-chan arpReply // closed by close, and when reading fails
	err() error               // why reading failed; only once replies is closed
	close() error
}
type arpReply struct{ ip netip.Addr; mac mac }
type pinger interface {
	echo(target netip.Addr, seq uint16) error
	answers() <-chan netip.Addr // closed by close, and when reading fails
	err() error                 // why reading failed; only once answers is closed
	close() error
}
func openLink(n netip.Prefix) (link, error)     // probe_linux.go
func openPinger(n netip.Prefix) (pinger, error) // probe_linux.go
func sweep(ctx context.Context, l link, targets []netip.Addr, rate int, wait time.Duration) (map[netip.Addr][]mac, error)
func pingAll(ctx context.Context, p pinger, targets []netip.Addr, rate int, wait time.Duration) (map[netip.Addr]bool, error)
func encodeARPRequest(srcIP netip.Addr, src mac, target netip.Addr) []byte
func decodeARPReply(b []byte) (arpReply, bool)
func encodeEcho(id, seq uint16) []byte
```

Sockets, with `syscall` only: ARP on `AF_PACKET` / `SOCK_DGRAM` / `ETH_P_ARP`, bound to the interface that has an address in `n`; ping on `net.ListenPacket("ip4:icmp", self)`. No interface there → `no interface of this machine has an address in 10.20.0.0/24`. `EPERM` → a message naming `NET_RAW`.

- [ ] Tests:
  - `encodeARPRequest` byte for byte (28 bytes, operation 1); `decodeARPReply` reads a reply padded to 46 bytes and refuses a request, a short frame, a wrong protocol type, a zero or a multicast sender MAC;
  - `encodeEcho`: type 8, a checksum that sums to `0xffff`;
  - `sweep` with a fake link: the second pass asks only the silent ones; two MACs for one address are both kept, a repeated one once; replies for addresses not in `targets` are dropped; `self` is in the result only if it is a target; a cancelled context returns its error promptly;
  - rate: 20 targets that all answer at 100 a second take at least 180 ms.
- [ ] Red, implement, green, `go vet` for both `GOARCH=amd64` and `arm64`.
- [ ] Commit `feat(scanner): ARP and ping`.

### Task 5: Report and loop

**Files:** create `report.go`, `report_test.go`, `main.go`, `main_test.go`.

**Consumes:** everything above.

**Produces:**

```go
type reporter struct { log *slog.Logger; now func() time.Time; last map[string]time.Time }
func (r *reporter) write(n netip.Prefix, res result)
type agent struct { c config; api *client; rep *reporter; openLink func(netip.Prefix) (link, error); openPinger func(netip.Prefix) (pinger, error); wait time.Duration }
func (a *agent) cycle(ctx context.Context) error // errors.Join of what failed; the other networks still done
```

A finding's key is network, kind, address and MACs, never `ping`. `last` is refreshed each time it is found; it is written when absent or older than 24 h.

- [ ] Tests:
  - the summary and the two lines of the spec's sample, attribute by attribute;
  - the same result twice → the findings once, the summary twice; back after 23 h → nothing, after 25 h → again;
  - `cycle` with fakes: IPMaze failing → an error, no probe opened; the first of two networks failing → the second is still reported and the error names the first; `SCAN_PING=false` → no pinger opened and no `ping=`; ping failing to open → the report is still written, a warning says so;
  - a device name holding a line break stays on one log line.
- [ ] Red, implement. `main` follows `integrations/position/main.go`: exit 2 on a configuration error, the warning for `http://`, `SCAN_RUN_ONCE` exits 1 if anything failed, SIGTERM ends a sweep at once. Green, vet.
- [ ] Commit `feat(scanner): report the differences on a schedule`.

### Task 6: Image, checks and docs

**Files:**
- Create `integrations/scanner/{Dockerfile,.env.example,README.md}`, `.github/workflows/verify-scanner.yml`.
- Modify `.github/what-to-check.json`, `.github/workflows/checks.yml` (job and `needs`), `.github/workflows/release.yml` (the comment that counts the images), both forms in `.github/ISSUE_TEMPLATE/` ("Network scanner"), `README.md`, `docs/README.md`, `docs/development.md` (list and "four"), `SECURITY.md`, `THIRD-PARTY-NOTICES.md` if it lists the position agent's image, `CLAUDE.md` ("all four images"), `integrations/CLAUDE.md`.

- [ ] `Dockerfile` as the position agent's, plus `setcap cap_net_raw=ep` on the binary in a stage of its own, copied into the runtime image; `USER 1000`.
- [ ] `verify-scanner.yml` from `verify-position.yml`. Smoke tests: no configuration → exit 2 naming `IPMAZE_URL` and `SCAN_NETWORKS`; `SCAN_NETWORKS=10.20.0.0/8` → exit 2 naming it.
- [ ] `README.md`: what it does and doesn't, how to run it (`docker run` and compose: `network_mode: host`, `cap_drop: [ALL]`, `cap_add: [NET_RAW]`, `read_only: true`, and why not `no-new-privileges`), the variables, every finding with what to do about it, the token and the properties a limited one must read, `X-Tenant-ID` through `IPMAZE_EXTRA_HEADERS` for a personal token on a shared workspace, turning the ping off and lowering the rate on sensitive networks.
- [ ] `.github/scripts/what-changed.test.sh` passes; the image builds; both smoke tests by hand.
- [ ] Commit `feat(scanner): image, checks and documentation`.

### Task 7: The whole thing, on a throwaway network

Nothing here is committed except fixes and what the README got wrong.

- [ ] A backend on a temporary database in the scratchpad with an invented site, network `10.20.0.0/24` and token; a Docker network with that subnet (another invented one if this machine already routes it); small containers with chosen `--mac-address` for rows 5, 6 or 7, 8, 10, 12, 14 and 15; the scanner attached to that network (no host networking), `SCAN_RUN_ONCE=true`.
- [ ] Each expected line is there and no other. Fix one record in IPMaze: its line is gone in the next run.
- [ ] A container that drops ICMP still appears, with `ping=no`. Without `NET_RAW` the message is understandable, or the README explains the one Docker gives.
- [ ] A limited token with exactly the README's properties gives the same report; without `interfaces.mac` it exits 1 naming it.
- [ ] Stop and remove every container, network, process and temporary file started here.
- [ ] `go vet` and `go test` once more in the Dockerfile's builder image; commit what changed, `fix(scanner): …`.

### Task 8: Networks behind a router, by ping

In the request from the start, left out of the design by mistake.

**Files:** modify `compare.go`, `probe.go`, `probe_linux.go`, `main.go`, `report.go`, `inventory.go` and their tests; the spec, `README.md`, `.env.example`, `integrations/CLAUDE.md`, the root `README.md`.

**Produces:**

```go
var errNoInterface error // from openLink: behind a router, so ping alone
func openRoutedPinger() (pinger, error) // the source address is the system's choice
func pingAll(ctx context.Context, p pinger, targets []netip.Addr, passes int, gap, wait time.Duration) (map[netip.Addr]bool, error)
func compareRouted(inv inventory, targets []netip.Addr, answered map[netip.Addr]bool) result
type result struct { method string; answered, matched, leases int; findings []finding }
```

- [x] Tests:
  - one subtest per row of the spec's second table, the pool's two ends, `nothing answered` alone when nobody does, `every address answered` when all do;
  - the method: no interface → ping; no link, down, no MAC or no socket → an error, never the ping; `SCAN_PING=false` → `10.20.0.0/24 is behind a router and SCAN_PING is false`;
  - the second pass asks only the silent ones; a reply from another address than the one asked doesn't count;
  - a ping gets the time of two packets on a local segment, of one behind a router;
  - an address that goes away between two cycles → an error, never the ping;
  - `method` right after `network` in the summary, `leases` only with `method=ping`.
- [x] Red, implement, green, vet for both architectures.
- [x] On throwaway Docker networks: a router container between two bridges, the scanner on the first, devices on the second, one dropping ICMP. Nothing but ICMP goes to the second network, within the rate.
- [x] Commit `feat(scanner): networks behind a router, by ping`.
