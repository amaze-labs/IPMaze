# IPMaze ↔ NetBird sync

Standalone sidecar that mirrors a **NetBird** account into IPMaze's overlay
model: peers become overlay members (and Hosts, for servers), and the subnets
NetBird's routing peers advertise become overlay routes placed at the Site
they serve. Completely separate from IPMaze core — its own package, image and
lifecycle, exactly like the [`omada`](../omada) sync and the speedtest
[`agent`](../speedtest).

**One container per NetBird ACCOUNT.** Unlike every other IPMaze integration
there is no `IPMAZE_SITE_ID`: a NetBird account spans every physical location,
so this one is account-wide and resolves a Site per route from NetBird's own
labels (see [Site resolution](#site-resolution)).

Every row it creates is tagged with `external_source` (default `netbird`) and
a stable `external_id`. It only ever updates or deletes rows carrying its own
`external_source`, so **manually-created IPMaze data is never touched** — see
[What it will never do](#what-it-will-never-do). A cycle in which NetBird lists
no peers at all deletes nothing (an outage or a token that lost its access
looks exactly like that), and an empty answer where NetBird always sends a
list is an error, not "nothing there".

Image: `ghcr.io/amaze-labs/ipmaze-netbird:latest` (or a release version, e.g.
`:1.2.3`), published by the **Release** workflow on every push to `main`;
`:dev` test builds come from the manual **Build netbird test image** workflow.

## Quick start

```bash
cp .env.example netbird.env       # then edit netbird.env

# 1) Pre-flight: validate config + auth to both ends, write nothing.
docker run --rm --env-file netbird.env \
  ghcr.io/amaze-labs/ipmaze-netbird:latest --check

# 2) Preview the first sync without touching IPMaze.
docker run --rm --env-file netbird.env -e DRY_RUN=true -e RUN_ONCE=true \
  ghcr.io/amaze-labs/ipmaze-netbird:latest

# 3) Run the sync loop for real.
docker run -d --name ipmaze-netbird --env-file netbird.env \
  --restart unless-stopped \
  ghcr.io/amaze-labs/ipmaze-netbird:latest
```

`--check` validates the config, authenticates to NetBird (peers, groups and
networks) and probes IPMaze (`/health`, `/api/version`, sites and a scoped
overlay list). Exit `0` on success, `1` on a
runtime/auth failure, `2` on a config error.

The default runs a **full mirror** every `SYNC_INTERVAL_SECONDS`. Set
`RUN_ONCE=true` for a single cycle (cron / Kubernetes `CronJob`). Each cycle
logs a per-type summary:

```
Sync applied — overlays: +0 ~0 -0 (skipped 1) | networks: … | hosts: +1 ~0 -0 … | members: +4 ~1 -0 … | routes: +2 ~0 -0 …
```

(`+` created · `~` updated · `-` deleted). A transient error is logged and
retried next cycle — the loop never crashes; only a fatal auth (401/403) or
config error exits non-zero.

Local (no Docker):

```bash
cd integrations/netbird
pip install -e .
set -a && source netbird.env && set +a
python -m netbird_sync --check     # or: python -m netbird_sync
python -m unittest discover -s . -t . -p "test_*.py"   # run the tests
```

## What it mirrors

| NetBird | IPMaze |
|---|---|
| the account | one `overlay` (`provider: netbird`, `topology: mesh`) |
| a peer with **no** `user_id` (setup key) | an overlay member `kind: server`, plus a Host |
| a peer **with** a `user_id` (a person enrolled it) | an overlay member `kind: user_device`, **no** Host |
| a network resource of `type: subnet` | one overlay route per advertising routing peer |
| a network router bound to `peer_groups` | one route **per peer** in the group, so redundancy is visible |
| peer `connected` / `last_seen` / `version` | the member's liveness fields |

Routed subnets are read from NetBird's **Networks** model (networks →
resources + routers). The legacy `/api/routes` API is **not** used; a
deployment still on legacy routes gets no routes and a warning saying so.
Resources of type `host` and `domain` are skipped — IPMaze has no concept they
map onto.

## Servers and user devices

NetBird tells the two populations apart by provenance, and so does this sync:
a peer enrolled from a **setup key** has no `user_id` and is infrastructure; a
peer a person enrolled carries theirs.

Only servers become Hosts. A laptop or phone is an overlay member with no
Host — visible in the overlay, absent from your inventory, leaving no orphan
behind when someone changes device. Set `NETBIRD_SYNC_USER_DEVICES=false` to
drop them entirely.

A user-enrolled peer that NetBird lists as a *routing* peer is a
contradiction IPMaze rejects (a router has to be real infrastructure). It is
mirrored as a user device without routes, and one warning says so — enrol it
with a setup key if it really is a gateway.

## Site resolution

Every route needs an IPMaze Site, and IPMaze will not guess one. Order, first
hit wins:

1. **The routing peer's group names**, compared case-insensitively to Site
   names. Name a NetBird group `alpha` and its peers' routes land at the
   `alpha` Site.
2. **The NetBird network name** — exact, then as a `-`-boundary prefix. So
   `alpha-net` finds `alpha` and `cloud-vcn` finds `cloud`; the suffix
   does not have to be consistent.
3. **No match, or more than one at the same precedence** → that route is
   skipped with a warning naming the candidates. Nothing is guessed and no
   Site is ever created.

One badly-named network only skips its own routes; the rest of the mesh still
syncs.

## Advertised subnets

An advertised address is usually a **site supernet** rather than one of your
networks — a router summarising `10.10.0.0/16` for a site where IPMaze holds
`10.10.100.0/24`, `10.10.200.0/24` and so on. So, for each advertised CIDR at
the resolved Site:

| Situation | What happens |
|---|---|
| a Network there has **exactly** that CIDR | the route links it |
| the CIDR **contains** Networks there | summary route: stored with no link, **nothing created** |
| it matches and contains nothing | the Network is created and linked |

IPMaze works out which real networks sit inside a summary route when it draws
the topology, so a `/24` you add tomorrow appears under its `/16` immediately,
with no resync.

## Peer addresses and the `wt0` interface

Set `NETBIRD_OVERLAY_SUBNET` and the sync sends it on the overlay; IPMaze
makes the mesh Network from it — a Network of kind `mesh` that belongs to no
Site — and the sync gives every server peer an interface
(`NETBIRD_OVERLAY_INTERFACE`, default `wt0`) carrying its overlay address, on
the Host you already had, never a duplicate. Changing the variable moves that
Network's range; two meshes may share a range.

Turning the variable on for an install that ran without it moves the addresses
off the member rows onto the interfaces in the same cycle — unless a member row
another tool owns still carries an address: IPMaze refuses the range while it
does, so the sync logs one warning and keeps the addresses on the member rows.

A range change never loses a recorded address. The range moves only once every
server peer reports an address of the new range (not its network or broadcast
address), and once nothing else on the mesh Network stays outside it: only
the sync's own `wt0` rows on peers' hosts step aside, keeping the row, and get
their address back if IPMaze refuses anyway. Otherwise — peers not renumbered
yet, a hand-made interface or a bond, a gone peer with `SYNC_DELETE=false` —
the sync logs one warning naming the addresses in the way, keeps the old range
and runs the rest of the cycle on it, and tries again the next cycle. An
interface is never written with an address outside the range its Network has.

Leave it unset and no Network or interface is created; the addresses are
recorded on the overlay member rows instead. Everything else behaves
identically.

A mesh Network has no Site, so a server at `alpha` that gains a `wt0` keeps its
real Site, and a mesh Network is never linked from a route.

`NETBIRD_OVERLAY_SITE` used to be required next to the subnet. It is
**deprecated and ignored**: setting it only logs one warning at startup, and
you can remove it.

## What it will never do

- **Create a second Host** for a machine IPMaze already knows. A peer is
  matched to an existing Host by hostname (case-insensitively); on a match
  that Host is reused and **nothing on it is modified** — this integration
  owns only the interface it adds and the member row.
- **Make a Host of your gateway.** A peer that is none of your Hosts but has
  the name of one of your appliances — its NetBird hostname or its NetBird
  name, case-insensitively — is a router running the NetBird client: it is
  recorded as that appliance's member, with its NetBird address on the member
  row (an appliance has no interfaces) and no Host of its own. The appliance
  is never modified. A Host this integration created for the peer before the
  appliance existed is removed like a gone peer's.
- **Touch a row it does not own.** Anything with `external_source` unset is
  yours, including Hosts and Networks that collide by name.
- **Create or rename a Site.** An unresolvable location is skipped and logged.
- **Write to NetBird.** Every NetBird call is a `GET`.
- **Create a Network for a summary route** (see above).

## Configuration

| Var | Required | Default | Meaning |
|---|---|---|---|
| `IPMAZE_URL` | yes | — | IPMaze base URL |
| `IPMAZE_TOKEN` | yes | — | `ipmz_` user or `ipmzt_` tenant token, **write** access |
| `NETBIRD_TOKEN` | yes | — | NetBird PAT or service-user token (read is enough) |
| `NETBIRD_API_URL` | no | `https://api.netbird.io` | set for self-hosted |
| `IPMAZE_TENANT_ID` | no | — | user tokens only; refused with `ipmzt_` |
| `OVERLAY_NAME` | no | `netbird` | the overlay row this instance owns |
| `EXTERNAL_SOURCE` | no | `netbird` | ownership tag on every row written |
| `NETBIRD_OVERLAY_SITE` | no | — | **deprecated, ignored** (logs one warning); the mesh Network has no Site |
| `NETBIRD_OVERLAY_SUBNET` | no | — | mesh CIDR, e.g. `100.64.0.0/10`; set, it turns the interfaces on |
| `NETBIRD_OVERLAY_INTERFACE` | no | `wt0` | interface name for the mesh address |
| `NETBIRD_SYNC_USER_DEVICES` | no | `true` | mirror user devices at all |
| `SYNC_INTERVAL_SECONDS` | no | `300` | minimum 60 |
| `SYNC_DELETE` | no | `true` | prune owned rows NetBird no longer has |
| `DRY_RUN` | no | `false` | plan only, write nothing |
| `RUN_ONCE` | no | `false` | single cycle then exit |
| `NETBIRD_VERIFY_TLS` | no | `true` | self-hosted with a private CA |
| `LOG_LEVEL` | no | `INFO` | `DEBUG`/`INFO`/`WARN`/`ERROR` |

## Requirements on the IPMaze side

- An IPMaze version with the overlay model (`/api/overlays`).
- A token with **write** access. A tenant `viewer` token is rejected at
  startup with a clear message.
- The Sites you want routes placed at must already exist, named so that
  [Site resolution](#site-resolution) finds them.

## Design

`docs/superpowers/specs/2026-09-08-netbird-integration-design.md`, and the
core model it writes to in
`docs/superpowers/specs/2026-09-08-overlay-model-design.md`.
