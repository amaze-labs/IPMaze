# Overlay model — design

**Date:** 2026-09-08
**Status:** approved design, not yet implemented
**Scope:** IPMaze core only (backend). The NetBird integration and the SPA
view are separate sub-projects with their own specs.

---

## 1. Why

IPMaze models physical infrastructure: Sites contain Networks, Networks
contain Hosts (via Interfaces), and `SiteVpn` records a hand-drawn
site-to-site tunnel. It has no way to express a **mesh overlay** — a
WireGuard-style network where every node reaches every other node, some
nodes advertise subnets on behalf of a whole site, and membership is
managed by an external control plane.

The immediate driver is a NetBird integration, but nothing in this design
is NetBird-specific. `provider` is a free string; a Tailscale or plain
WireGuard integration would use the same tables.

The user-visible goal is **"a good view of the site-to-site connection
flow"**: which sites are meshed together, which peer at each site routes
for it, and which of the site's real subnets are reachable across the
mesh.

### The shape of a real deployment

The reference setup (from the operator's NetBird account) is:

| NetBird Network | Resources | Routing peers | Advertised address |
|---|---|---|---|
| `azzate-net`    | 1 | 1 | `10.10.0.0/16` |
| `cerro-net`     | 1 | 1 | that site's supernet |
| `habanera-net`  | 1 | 1 | that site's supernet |
| `oracle-vcn`    | 1 | 1 | that VCN's supernet |

Two facts from this drive the whole design:

1. **An advertised address is a site supernet, not a Network.** NetBird
   advertises `10.10.0.0/16` for the azzate site. IPMaze holds
   `10.10.100.0/24`, `10.10.200.0/24`, … *inside* that range and does not
   hold the `/16` itself. An overlay route therefore cannot be modelled as
   a foreign key to one Network.
2. **NetBird network names are not Site names.** `azzate-net` and
   `oracle-vcn` need normalising before they can find the Site they mean,
   and the suffix is not constant.

---

## 2. Decisions

These were settled during brainstorming. Each records the alternative that
was rejected, so a future reader does not have to re-litigate it.

| # | Decision | Rejected alternative |
|---|---|---|
| D1 | A new first-class overlay concept in core, with its own tables, API and topology edges. | Reusing / extending `SiteVpn`. |
| D2 | `SiteVpn` is left **completely untouched** — no migration, no new columns. Hand-drawn tunnels and mesh overlays coexist as separate edge kinds. | Folding `SiteVpn` into the overlay; adding `external_source` to it. |
| D3 | Overlay tables are a **thin graph over existing rows**: a peer is an existing `Host`, an exactly-matched advertised subnet is an existing `Network`. Overlay tables add only what those cannot express. | A self-contained mirror that duplicates Host; storing precomputed site-to-site links. |
| D4 | The site-to-site flow is **derived at read time** in `topology.py` and never stored. | Persisting site pairs at sync time (goes stale). |
| D5 | `overlay_route.network_id` is **optional**, set only on an exact CIDR match. The advertised CIDR is stored as a string alongside a required `site_id`. | Requiring `network_id` — impossible for a supernet the operator does not model. |
| D6 | The mesh CIDR gets **no Network and no Site**. `overlay_member.overlay_ip` holds the peer's mesh address. | A dedicated "NetBird" Site holding a mesh Network with a per-peer Interface. |
| D7 | **HA routing peers** are N `overlay_route` rows sharing `(overlay_id, subnet, site_id)`. No HA table, no `primary` flag: the active path is derived. | A `router_group` table; an `is_primary` boolean; one route row holding a list of peers. |

### On D6 and the Bond rule

CLAUDE.md forbids putting `ip` / `network_id` columns on `Bond`: a bond
must go through its device `Interface` row so IP uniqueness, next-ip,
topology and export keep working. `overlay_member.overlay_ip` is not a
violation of that rule, it is outside its premise:

- A bond's IP **is** a device address on a Site's Network, so a device row
  exists to go through.
- A mesh IP is assigned by NetBird from a range that exists at no Site,
  overlaps no IPMaze Network, and is not IPAM-managed by the operator.
  There is no Interface to carry it without first inventing a Site.

`overlay_ip` is consequently informational: it is **not** unique-checked
against Interface IPs, never feeds next-ip, and never appears in
subnet-usage. Should a future operator want mesh IPs as real IPAM rows,
they model the mesh range as a Network themselves and give the peer Host a
normal Interface — the overlay tables neither require nor prevent it.

---

## 3. Data model

Three new tables. **No existing table is modified.**

All three carry the standard ownership/audit quintet used by every owned
resource (`user_id` nullable, `tenant_id` nullable, `created_by_token_id`
nullable `SET NULL`, `created_at`, `updated_at` as `UtcDateTime`) and the
generic external-ownership pair (`external_source` max 32 indexed,
`external_id` max 128), so an integration claims only its own rows and
never touches manually-created ones.

### 3.1 `overlay`

One mesh.

| Column | Type | Notes |
|---|---|---|
| `id` | UUID PK | |
| `name` | str(NAME_MAX) | |
| `provider` | str(32) | free string, e.g. `netbird` |
| `description` | str(DESCRIPTION_MAX) nullable | |
| `subnet` | str(SUBNET_MAX) nullable | the mesh CIDR, informational (D6) |
| `external_source` / `external_id` | | |
| scope quintet | | |

Indexes: the two partial unique indexes on name that `Host` uses —
`uq_overlay_personal_name` on `(user_id, name)` where `tenant_id IS NULL`,
`uq_overlay_tenant_name` on `(tenant_id, name)` where `tenant_id IS NOT
NULL` — plus `ix_overlay_external` on `(external_source, external_id)`.

`subnet` is validated as a CIDR when present but is **not** required to
match anything; it exists so the SPA can label the mesh.

### 3.2 `overlay_member`

A peer's membership in a mesh.

| Column | Type | Notes |
|---|---|---|
| `id` | UUID PK | |
| `overlay_id` | UUID FK → `overlay.id` CASCADE | |
| `host_id` | UUID FK → `host.id` CASCADE | the peer's inventory row |
| `overlay_ip` | str(IP_MAX) nullable | mesh address (D6) |
| `is_router` | bool default False | peer advertises subnets |
| `connected` | bool default False | last known control-plane state |
| `last_seen` | UtcDateTime nullable | |
| `client_version` | str(32) nullable | |
| `external_source` / `external_id` | | |
| scope quintet | | |

Indexes: `uq_overlay_member` unique on `(overlay_id, host_id)` — a host
joins a given mesh once; `ix_overlay_member_external`.

`host_id` is required: peers become Hosts, so the membership always has an
inventory row to hang off. Deleting the Host removes the membership.

`connected` / `last_seen` / `client_version` are **volatile status**,
refreshed on every sync. They are deliberately the only status fields —
the mesh view needs "is this link alive", not a metrics store.

### 3.3 `overlay_route`

One row per *(advertised subnet, advertising peer)* pair. NetBird routers
that use `peer_groups` produce one row per peer in the group, which is
exactly right: each is an independent path.

| Column | Type | Notes |
|---|---|---|
| `id` | UUID PK | |
| `overlay_id` | UUID FK → `overlay.id` CASCADE | |
| `subnet` | str(SUBNET_MAX) | the advertised CIDR, e.g. `10.10.0.0/16` |
| `site_id` | UUID FK → `site.id` CASCADE | where the subnet physically lives |
| `network_id` | UUID FK → `network.id` nullable `SET NULL` | set only on an **exact** CIDR match |
| `router_member_id` | UUID FK → `overlay_member.id` CASCADE | the peer advertising it |
| `metric` | int default 9999 | 1–9999, lower wins |
| `masquerade` | bool default True | |
| `enabled` | bool default True | |
| `external_source` / `external_id` | | |
| scope quintet | | |

Indexes: `uq_overlay_route` unique on `(overlay_id, subnet,
router_member_id)`; `ix_overlay_route_external`.

#### High availability (D7)

NetBird makes a route highly available by giving the same network more
than one routing peer — several routers, or one router bound to
`peer_groups`. That needs no extra structure here: it is **N rows sharing
`(overlay_id, subnet, site_id)`**, one per advertising peer. The unique
index is on `router_member_id`, so the rows coexist by construction.

The **HA set** is that group key, and everything about it is derived,
never stored:

- **Redundant** — a set of size > 1.
- **Active path** — among rows that are `enabled` *and* whose
  `router_member.connected` is true: lowest `metric` wins, ties broken by
  `router_member_id` ascending so any two readers agree. Equal metrics are
  a legitimate active/active set; the tiebreak picks a representative to
  label, it does not claim the others are idle.
- **Degraded** — exactly one usable row in a set of more than one.
- **Down** — no usable row.

Nothing is written when a peer drops. Only `overlay_member.connected` and
`last_seen` move on the next sync, and every answer above follows from
them. This is D4 applied to failover: persisting "which peer is active"
would be stale the moment a peer reconnects.

Keeping `site_id` in the group key also keeps placement unambiguous — the
same CIDR advertised from two different Sites (overlapping RFC1918 across
branches is real) is two independent HA sets, not a conflict. Core does
not reject it.

Validation (model level):

- `subnet` normalises through the same `_normalize_ipv4_subnet` helper
  Network uses; a non-CIDR is a 422.
- `metric` must be 1–9999.

Validation (router level, needing the session):

- `site_id`, `network_id` and `router_member_id` all resolve through
  `scoped_get`, so a cross-scope UUID is a 404, never a leak.
- When `network_id` is given, `network.subnet` must equal `subnet` and
  `network.site_id` must equal `site_id` — otherwise 422. This is what
  keeps "exact match only" true in the database rather than by convention.
- `router_member_id` must belong to the same `overlay_id` — otherwise 422.

---

## 4. Site placement and name resolution

`overlay_route.site_id` is what makes the site-to-site view possible, and
it is resolved by the **integration**, not by core. Core only enforces that
the site exists and is in scope. The rule is specified here because it is
part of the contract every overlay integration must honour.

Resolution order, first hit wins ("groups win"):

1. **Peer group → Site.** Each of the routing peer's group names is
   matched case-insensitively against Site names. Exactly one match wins.
2. **Overlay network name → Site.** Failing that, the NetBird Network's
   name is matched, in two passes:
   a. exact, case-insensitive (`azzate` → Site "azzate");
   b. **prefix**, case-insensitive, on a `-`-separated boundary:
      `azzate-net` → Site "azzate", `oracle-vcn` → Site "oracle".
3. **No match, or more than one match at the same precedence** → the route
   is skipped, and one WARN line naming the NetBird object and the
   candidates is logged. Never guess, never auto-create a Site.

The prefix pass exists because real NetBird networks carry a suffix that
is not constant (`-net`, `-vcn`). Matching the longest Site name that is a
`-`-boundary prefix avoids a config knob per suffix.

Ambiguity is a skip, not an error: one badly named network must not stop
the rest of the mesh from syncing.

---

## 5. Advertised subnet ↔ Network

The rule the integration follows for an advertised CIDR at a resolved Site:

1. An in-scope Network at that Site with the **same** CIDR → link it
   (`network_id` set).
2. Otherwise, if the advertised CIDR **contains** one or more in-scope
   Networks at that Site → it is a supernet. Store the route with
   `network_id = NULL`. **Do not create a Network.** This is the azzate
   `/16` case and the common one.
3. Otherwise (matches nothing, contains nothing) → create the Network at
   that Site with the integration's `external_source`, then link it.

Rule 2 is the correction that makes the design usable: creating a `/16`
Network alongside the operator's `/24`s would pollute IPAM, distort
subnet-usage and invent a row nobody asked for.

Containment is never stored. It is recomputed at read time (§6) so that a
`/24` added tomorrow shows up under the `/16` immediately, with no resync.

---

## 6. Topology

`GET /api/topology` gains one node type and three edge kinds. Reads stay
batched — three more `_all()` SELECTs, membership computed in memory, no
N+1 — and the endpoint remains read-only.

**Node** `overlay` — `id` is `overlay:<uuid>`, `label` is the name,
`site_id` is `None` (a mesh belongs to no single site), `data` carries
`provider`, `subnet`, and member/route counts.

**Edges**

| kind | layer | source → target | data |
|---|---|---|---|
| `overlay-member` | `logical` | `host:<id>` → `overlay:<id>` | `overlay_ip`, `is_router`, `connected`, `last_seen`, `client_version` |
| `overlay-route` | `logical` | `overlay:<id>` → `network:<id>` | `subnet`, `exact` (bool), `ha`, `state`, `active_router_member_id`, `routers[]` |
| `overlay` | `site` | `site:<a>` → `site:<b>` | `overlay_id`, `overlay_name`, `provider`, `subnets_at_source`, `subnets_at_target` |

**`overlay-route` edges are per HA set, not per row (D7).** Routes are
first grouped by `(overlay_id, subnet, site_id)`, so two peers advertising
the azzate `/16` in HA produce **one** edge, not two parallel ones. Each
edge carries the whole set:

```jsonc
{
  "subnet": "10.10.0.0/16",
  "exact": false,
  "ha": true,                              // set size > 1
  "state": "up",                           // up | degraded | down
  "active_router_member_id": "…",          // lowest metric among usable
  "routers": [                             // metric asc, then member id
    { "member_id": "…", "host_id": "…", "metric": 100,
      "masquerade": true, "enabled": true, "connected": true },
    { "member_id": "…", "host_id": "…", "metric": 200,
      "masquerade": true, "enabled": true, "connected": false }
  ]
}
```

`state` is `up` when every row in the set is usable (`enabled` and its
member `connected`), `degraded` when some but not all are, `down` when
none are. A single-peer route is simply a set of one: `ha: false`, and
`state` still says whether that one path is alive.

**Fan-out.** Each HA set produces:

- one edge to its exactly-matched Network when `network_id` is set
  (`exact: true`); **and**
- one edge to every in-scope Network at `site_id` whose subnet is
  contained in the set's `subnet` (`exact: false`).

So the azzate `/16` draws an edge to each real `/24` behind it — the
operator sees the flow reach actual networks, not an abstract supernet.
A set matching and containing nothing draws no network edge; it is still
visible through its site-to-site edge.

**Site-to-site derivation.** For each overlay, collect the set of sites
that have at least one member (via `member → host → interface → network →
site`, the same derivation `TopoNode.site_id` already uses for a host) or
at least one route (via `route.site_id`). Emit one edge per unordered pair
of distinct sites in that set. A mesh is a mesh: n sites give n(n−1)/2
edges, and `subnets_at_source` / `subnets_at_target` carry the advertised
CIDRs at each end so the SPA can label the direction of the flow without a
second request. Each entry there is an HA set, not a row —
`{subnet, ha, state, router_count}` — so a site edge can show at a glance
that azzate is reachable but running on its last router.

Existing focus modes still apply: `?site_id=` keeps overlays that touch
that site (and pulls in the peer sites needed for its edges, exactly as
the `SiteVpn` branch already does); `?network_id=` keeps overlays with a
route edge to that network.

---

## 7. API

New router `backend/routers/overlays.py`, mounted in `main.py`, following
`site_vpns.py` exactly: `APIRouter(dependencies=[Depends(get_context)])`,
`require_write(ctx)` on every mutation, `scoped_get` for every lookup and
every cross-resource reference, `owner_fields(ctx)` on create.

```
POST   /api/overlays                              201
GET    /api/overlays            ?provider=        200
GET    /api/overlays/{id}                         200
PUT    /api/overlays/{id}                         200
DELETE /api/overlays/{id}                         200

POST   /api/overlays/{id}/members                 201
GET    /api/overlays/{id}/members                 200
PUT    /api/overlays/{id}/members/{member_id}     200
DELETE /api/overlays/{id}/members/{member_id}     200

POST   /api/overlays/{id}/routes                  201
GET    /api/overlays/{id}/routes  ?site_id=       200
PUT    /api/overlays/{id}/routes/{route_id}       200
DELETE /api/overlays/{id}/routes/{route_id}       200
```

Members and routes are nested because neither exists outside an overlay
and both are always listed per-overlay by the sync loop.

Deleting an overlay cascades to its members and routes. Deleting a member
cascades to the routes it advertises — losing the advertising peer means
losing the path, which is the truth.

Per CLAUDE.md's HTTP status discipline, the six creates answer `201`, and
`tests/test_status_codes.py` — which pins the exact create-set from
`/openapi.json` — is updated in the same commit.

---

## 8. Export / import

`transfer.py` gains three collections, serialised with local `_ref`
strings and no UUIDs, like every other resource:

```jsonc
"overlays":        [{ "_ref": "o_0", "name": …, "provider": …,
                      "description": …, "subnet": … }],
"overlay_members": [{ "_ref": "om_0", "overlay_ref": "o_0",
                      "host_ref": "h_3", "overlay_ip": …, "is_router": …,
                      "connected": …, "last_seen": …,
                      "client_version": … }],
"overlay_routes":  [{ "overlay_ref": "o_0", "subnet": …,
                      "site_ref": "s_1", "network_ref": "n_7" | null,
                      "router_member_ref": "om_0", "metric": …,
                      "masquerade": …, "enabled": … }]
```

`overlay_members` needs its own `_ref` because routes reference it.
`external_source` / `external_id` are **not** exported — consistent with
the existing rule that an import creates rows owned by the importing user;
a re-imported overlay is a manual copy, and the integration will not claim
or delete it.

Import order (appended to the existing chain, after hosts and networks so
the FK targets exist): `overlays` → `overlay_members` → `overlay_routes`.
Each list is capped by `_IMPORT_LIST_MAX`. A route whose `network_ref` is
null imports fine; one whose refs do not resolve is a 422 naming the ref,
matching how the importer already reports a dangling `network_ref`.

---

## 9. Migration

One Alembic revision, autogenerated against a freshly migrated scratch DB
and then reviewed by hand:

- SQLite **batch mode** (already configured in `alembic/env.py`).
- FK constraints named `fk_<table>_<col>_<reftable>`, e.g.
  `fk_overlay_route_router_member_id_overlay_member`. SQLite batch mode
  cannot drop an unnamed constraint, so this is not cosmetic.
- `import db_types` at the top — three tables carry `UtcDateTime` columns
  and the Alembic template does not add the import.
- `uv run alembic check` must report "No new upgrade operations detected"
  afterwards.

Three new tables, no data migration, no change to any existing table:
downgrade is three `drop_table`s.

---

## 10. Testing

New `backend/tests/test_overlays.py`, using the existing harness (real
Alembic chain once per session, every table truncated between tests):

1. **CRUD** — create/read/update/delete for all three resources; `201` on
   creates; nested list endpoints return only that overlay's rows.
2. **Scope isolation** — a second user's overlay is invisible to the
   first; `GET`/`PUT`/`DELETE` on its UUID answer `404`, never `403`.
   Tenant scope sees every member's rows; an `ipmzt_` service token
   creates rows with `user_id IS NULL` and `created_by_token_id` set.
3. **Cross-resource scope** — a route naming another user's `site_id`,
   `network_id` or `router_member_id` answers `404`.
4. **Route validation** — `network_id` whose subnet differs from `subnet`
   → 422; whose `site_id` differs → 422; `router_member_id` from another
   overlay → 422; `metric` out of range → 422; malformed CIDR → 422.
5. **Cascade** — deleting the overlay removes members and routes; deleting
   the Host removes the member and its routes; deleting the linked Network
   nulls `network_id` and leaves the route.
6. **Topology** — a `/16` route at a site with two `/24`s inside it yields
   one `overlay-route` edge per `/24` with `exact: false`, plus the exact
   edge when a matching Network exists; two sites with members yield
   exactly one `overlay` site-edge; `?site_id=` focus keeps the peer site.
7. **HA (D7)** — two members advertising the same subnet at the same site
   collapse into **one** edge with `ha: true` and both entries in
   `routers[]`, ordered by metric; disconnecting the lower-metric peer
   moves `active_router_member_id` to the other and flips `state` to
   `degraded`; disabling both gives `state: "down"` with the edge still
   present; the same CIDR advertised from two different Sites stays two
   independent sets with their own edges; a single-peer route reports
   `ha: false`.
8. **Export/import round-trip** — export a populated overlay including an
   HA set, import it as a second user, assert the graph is identical and
   that `external_source` did not survive.
9. **Status codes** — `tests/test_status_codes.py` still passes with the
   six new creates added to its expected set.

---

## 11. Out of scope

Deliberately excluded from this sub-project:

- **NetBird API access of any kind.** Core never talks to a control plane;
  it stores what an integration pushes.
- **The `integrations/netbird/` sidecar** — its own spec. It owns config,
  the NetBird client, name resolution (§4), the subnet rule (§5) and
  reconciliation.
- **The SPA view** — its own spec. This design gives it everything it
  needs through `/api/topology` and the overlay endpoints; no further
  backend work should be required.
- **Policies / ACLs / DNS / setup keys.** NetBird exposes them; IPMaze has
  no concept they map onto. YAGNI.
- **NetBird resources of type `host` and `domain`.** Only `subnet`
  resources become routes. Others are skipped with a log line.
- **Historical status.** `connected` / `last_seen` are current-state only.
  No time series, no retention (contrast the speedtest agent, which owns
  its own history table).
- **`SiteVpn`** — untouched (D2).

---

## 12. Follow-on sub-projects

1. **`integrations/netbird/`** — an account-wide sidecar (one container,
   no `IPMAZE_SITE_ID`), configured with a NetBird token and an IPMaze
   `ipmz_`/`ipmzt_` token, mirroring peers → Hosts, advertised subnets →
   routes, and maintaining one `overlay` row. Follows the `omada`
   integration's shape: `--check`, `DRY_RUN`, `RUN_ONCE`,
   `SYNC_INTERVAL_SECONDS`, `external_source` ownership, its own image and
   workflow under `integrations/`. It emits **one route row per routing
   peer** — expanding a NetBird router bound to `peer_groups` into a row
   per peer — which is what makes an HA set (D7) appear without core
   knowing anything about NetBird, and sets `is_router` on those members.
2. **SPA site-to-site flow view** — renders the `overlay` site-edges and
   the route fan-out.
