# NetBird integration — design

**Date:** 2026-09-08
**Status:** approved design
**Scope:** `integrations/netbird/` only. The overlay tables, API and topology
edges it writes to are core, already built — see
`docs/superpowers/specs/2026-09-08-overlay-model-design.md`.

---

## 1. What it is

A standalone sidecar that mirrors **one NetBird account** into IPMaze:
peers become overlay members (and, for servers, Hosts), and the subnets
NetBird's routing peers advertise become overlay routes placed at the
Site they serve.

It is **account-wide**: one container, no `IPMAZE_SITE_ID`. NetBird spans
every location, so binding the container to a single Site would mean one
container per Site all reading the same account.

It follows the `integrations/omada/` shape exactly — same module layout,
same `--check` / `DRY_RUN` / `RUN_ONCE` / `SYNC_INTERVAL_SECONDS`
contract, same `external_source` ownership rule, its own image and
workflow. Nothing here belongs in core.

## 2. What core refuses to know, and this owns

Core stores resolved facts and validates invariants; every rule below is
NetBird-specific and therefore lives here (overlay spec D8):

| Rule | Section |
|---|---|
| Turning a NetBird location label into an IPMaze `site_id` | §5 |
| Matching a peer to an existing Host, and the `wt0` interface | §6 |
| Deciding which peers are servers and which are user devices | §7 |
| When an advertised CIDR may become a Network | §8 |

## 3. Configuration

Env only, fail-fast, all problems reported in one message (omada's
`ConfigError` pattern).

**Required**

| Var | Notes |
|---|---|
| `IPMAZE_URL` | e.g. `https://ipmaze.example.com` |
| `IPMAZE_TOKEN` | `ipmz_` (user) or `ipmzt_` (tenant service account) |
| `NETBIRD_TOKEN` | NetBird PAT or service-user token |

**Optional**

| Var | Default | Notes |
|---|---|---|
| `NETBIRD_API_URL` | `https://api.netbird.io` | set for self-hosted |
| `IPMAZE_TENANT_ID` | — | user tokens only; refused with `ipmzt_` |
| `OVERLAY_NAME` | `netbird` | the `overlay.name` this instance owns |
| `EXTERNAL_SOURCE` | `netbird` | ownership tag on every row it writes |
| `NETBIRD_OVERLAY_SITE` | — | Site **name** holding the mesh Network (§6) |
| `NETBIRD_OVERLAY_SUBNET` | — | the mesh CIDR, e.g. `100.64.0.0/10` |
| `NETBIRD_OVERLAY_INTERFACE` | `wt0` | interface name for the mesh address |
| `NETBIRD_SYNC_USER_DEVICES` | `true` | mirror user devices at all (§7) |
| `SYNC_INTERVAL_SECONDS` | `300` | min 60 |
| `SYNC_DELETE` | `true` | prune rows it owns that NetBird no longer has |
| `DRY_RUN` | `false` | plan only, write nothing |
| `RUN_ONCE` | `false` | single cycle, for cron / CronJob |
| `NETBIRD_VERIFY_TLS` | `true` | self-hosted with a private CA |
| `LOG_LEVEL` | `INFO` | |

`NETBIRD_OVERLAY_SITE` and `NETBIRD_OVERLAY_SUBNET` are **all-or-nothing**:
one without the other is a config error, because half of the pair cannot
produce an interface and silently degrading would hide the mistake.

## 4. What it reads from NetBird

`Authorization: Token <token>` on every call.

| Endpoint | Used for |
|---|---|
| `GET /api/peers` | members: name, hostname, ip, connected, last_seen, version, groups, user_id |
| `GET /api/groups` | expanding a router's `peer_groups` into peer ids |
| `GET /api/networks` | the routed networks and their name (a Site-name candidate) |
| `GET /api/networks/{id}/resources` | the advertised addresses |
| `GET /api/networks/{id}/routers` | which peers advertise them, with metric / masquerade / enabled |

**Only resources of `type: "subnet"` become routes.** `host` and `domain`
resources are skipped with one INFO line each — IPMaze has no concept
they map onto. The legacy `GET /api/routes` API is **not** read; this
integration targets NetBird's Networks model. A deployment still using
legacy routes gets no routes and a WARN saying so.

## 5. Site resolution

`overlay_route.site_id` is required and core will not guess it. Order,
first hit wins:

1. **Routing peer's groups.** Each group name of the advertising peer is
   compared case-insensitively to IPMaze Site names. Exactly one match
   wins.
2. **NetBird network name**, in two passes:
   a. exact, case-insensitive;
   b. **`-`-boundary prefix**: the longest Site name that the network
      name starts with, followed by `-`. So `azzate-net` → `azzate`,
      `oracle-vcn` → `oracle`. The suffix is not constant in practice,
      which is why this is a prefix rule and not a configurable suffix.
3. **No match, or more than one at the same precedence** → the route is
   **skipped** with one WARN naming the NetBird object and the
   candidates. Never guess; never auto-create a Site.

Ambiguity skips one route, never the cycle: a single badly-named network
must not stop the rest of the mesh from syncing.

## 6. Peers and Hosts — never duplicate

For a peer classified as a **server** (§7):

1. **Match** against existing in-scope Hosts, case-insensitively, on
   `peer.hostname` first and then `peer.name`.
2. **On a match, reuse that Host.** Add the mesh interface
   (`NETBIRD_OVERLAY_INTERFACE`, default `wt0`) on the mesh Network with
   the peer's overlay IP, if it is not already there. **Do not** create a
   Host, and **do not** modify the Host's own fields — a pre-existing Host
   is the operator's, and this integration owns only the interface it adds
   and the member row.
3. **On no match**, create a Host under `EXTERNAL_SOURCE`, then the
   interface.
4. **Never** rename, re-kind or delete a Host whose `external_source` is
   NULL or another integration's.

The interface step requires a Network, because IPMaze refuses an IP
without one. That Network is the one named by `NETBIRD_OVERLAY_SITE` +
`NETBIRD_OVERLAY_SUBNET`, created by this integration if missing and
linked as `overlay.network_id` — which is exactly what makes core exclude
it from a host's Site derivation, so an azzate server that gains a `wt0`
keeps its real Site.

**With those two vars unset**, no Network and no interface are created,
and the peer's address is written to `overlay_member.overlay_ip` instead.
Everything else behaves identically.

## 7. Servers vs user devices

NetBird tells them apart by provenance: a peer registered from a **setup
key** has no `user_id`; a peer a person enrolled carries theirs.

| NetBird peer | `kind` | Host | `is_router` allowed |
|---|---|---|---|
| `user_id` empty | `server` | matched or created (§6) | yes |
| `user_id` set | `user_device` | **none** | no |

A user device is therefore a member with no Host: visible in the overlay,
absent from the Host inventory, contributing no Site, and leaving no
orphan behind when someone changes laptop. `NETBIRD_SYNC_USER_DEVICES=false`
drops them entirely.

A user-registered peer that NetBird lists as a routing peer is a
contradiction core would reject (`is_router` needs a Host). It is
mirrored as a `user_device` **without** `is_router`, its routes are
skipped, and one WARN says so — the alternative, filing someone's laptop
as infrastructure, is worse.

## 8. Advertised subnet → Network

For an advertised CIDR at a resolved Site, in order:

1. An in-scope Network at that Site with the **same** CIDR → link it.
2. The CIDR **contains** one or more in-scope Networks at that Site → it
   is a summary route. Store the route with `network_id = NULL` and
   **create nothing**. This is the `10.10.0.0/16`-for-azzate case and the
   common one; creating the `/16` would pollute IPAM and distort
   subnet-usage.
3. Matches nothing and contains nothing → create the Network at that Site
   under `EXTERNAL_SOURCE` and link it.

Containment is core's job at read time; this integration only decides
whether to create.

## 9. Reconciliation

One cycle: read NetBird → build the desired state → diff against what
IPMaze holds **under this `external_source`** → apply.

Order (creates), reverse for deletes:
`overlay` → mesh `network` → `host`s → `interface`s → `member`s → `route`s

- Rows are matched by `external_id`: peer id for members and hosts,
  `<network id>:<resource id>:<router peer id>` for routes, the overlay
  name for the overlay itself.
- **Only rows carrying this `external_source` are ever updated or
  deleted.** A row with `external_source` NULL is the operator's and is
  left alone even when it collides by name — the one exception being the
  interface added to a matched Host in §6, which is this integration's own
  row on someone else's Host.
- `SYNC_DELETE=false` keeps orphans, for a first cautious run.
- `DRY_RUN=true` logs the same summary and writes nothing.
- Each cycle logs `+created ~updated -deleted (skipped N)` per type.
- A transient failure logs and retries next cycle; the loop never crashes.
  Only a fatal auth (401/403) or config error exits non-zero.

Exit codes, matching omada: `0` ok · `1` fatal runtime/auth · `2` config.

## 10. `--check`

Validates config, then authenticates to **both** ends and writes nothing:
NetBird (`GET /api/peers`, plus a count of networks) and IPMaze
(`/health`, `/api/version`, and a scoped overlay list to prove the token
is accepted). Also reports whether `NETBIRD_OVERLAY_SITE` resolves to a
real Site, since a typo there silently costs every interface.

## 11. Testing

`python -m unittest discover -s tests`, mirroring omada's approach — a
fake IPMaze and pure-function tests, no live endpoints:

1. **Site resolution** — group match; exact network name; `azzate-net` →
   `azzate` and `oracle-vcn` → `oracle`; ambiguity skips; no match skips.
2. **Classification** — setup-key peer → `server`; user peer →
   `user_device`; a user peer listed as a router loses `is_router` and its
   routes.
3. **Host matching** — an existing Host is reused and never modified; a
   new one is created only for an unmatched server; a Host with
   `external_source` NULL is never deleted.
4. **Subnet policy** — exact match links; supernet stores NULL and
   creates nothing; unknown CIDR creates.
5. **Router expansion** — `peer_groups` expands to one route per peer, so
   a redundant pair reaches core as two rows.
6. **Reconcile** — idempotence (a second cycle is a no-op); deletes touch
   only owned rows; `SYNC_DELETE=false` keeps them; `DRY_RUN` writes
   nothing.
7. **Config** — required vars; the overlay site/subnet pair is
   all-or-nothing; `IPMAZE_TENANT_ID` refused with an `ipmzt_` token.

## 12. Out of scope

- **NetBird writes.** Read-only against NetBird; it never creates peers,
  networks or policies.
- **Policies / ACLs / DNS / setup keys.** No IPMaze concept maps to them.
- **Legacy `/api/routes`.** §4.
- **`host` / `domain` resources.** §4.
- **IPv6.** IPMaze validates IPv4; a peer's `ipv6` is not recorded.
- **Multiple accounts per container.** Run one container per account,
  each with its own `OVERLAY_NAME` and `EXTERNAL_SOURCE`.

## 13. Implementation checklist

Mirrors `integrations/omada/` file for file.

- [ ] `integrations/netbird/{pyproject.toml,README.md,.env.example,.gitignore,Dockerfile}`
- [ ] `netbird_sync/{__init__,logging_config,config}.py`
- [ ] `netbird_sync/netbird_client.py` — §4 reads, `Token` auth, retries
- [ ] `netbird_sync/ipmaze_client.py` — overlays/members/routes + hosts,
      interfaces, networks, sites
- [ ] `netbird_sync/mapping.py` — §5 resolution, §7 classification, §8
      policy, desired state
- [ ] `netbird_sync/reconcile.py` — §9
- [ ] `netbird_sync/__main__.py` — `--check` (§10) + loop
- [ ] `tests/` — §11
- [ ] `.github/workflows/build-netbird-test.yml` — copy of the omada
      workflow with its own image name, context, cache scope and
      digest-artifact name
- [ ] `CLAUDE.md` — add to the `integrations/` section
