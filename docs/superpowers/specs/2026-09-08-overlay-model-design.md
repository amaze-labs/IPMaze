# Overlay model — design

**Date:** 2026-09-08
**Status:** approved design, not yet implemented
**Scope:** IPMaze core only (backend). Provider integrations and the SPA
view are separate sub-projects with their own specs.

---

## 1. Why

IPMaze models physical infrastructure: Sites contain Networks, Networks
contain Hosts (via Interfaces), and `SiteVpn` records a hand-drawn
site-to-site tunnel between exactly two endpoints. It has no way to
express an **overlay** — a virtual network laid over the physical one,
where nodes reach each other independently of the underlying topology and
some nodes route a whole site's address space on everyone else's behalf.

That shape is everywhere in a homelab: WireGuard, Tailscale, NetBird,
ZeroTier, Nebula, an IPsec hub-and-spoke between branch routers, a
provider's SD-WAN. They differ in control plane and marketing, not in
what an operator needs to record:

> a named overlay, the nodes in it, and which of those nodes route which
> subnets for which site.

**This spec models exactly that and nothing more.** No table, column,
endpoint or edge here is specific to any product. `provider` is a free
string; NetBird is the first integration to fill these tables, not the
thing they are designed around. §14 maps four unrelated technologies onto
the same three tables as evidence.

Everything is equally usable **by hand**: an operator with a WireGuard
mesh they configured themselves creates the overlay, its members and its
routes in the SPA and gets the same view, with no integration involved
(§12).

The user-visible goal is **a view of the site-to-site connection flow**:
which sites an overlay joins, which node at each site routes for it,
whether that routing is redundant, and which of the site's real subnets
are reachable across it.

### Three facts from a real deployment

Checked against a live account, which surfaced three constraints that
would each have broken a naive model. All three are stated in
provider-neutral terms because all three are general.

1. **An advertised address is usually a site supernet, not a Network.**
   The overlay advertises `10.10.0.0/16` for a site; IPMaze holds
   `10.10.100.0/24`, `10.10.200.0/24` … *inside* that range and does not
   hold the `/16` at all. Any router that summarises — most of them —
   behaves this way, so a route cannot be a foreign key to one Network.
2. **Names in the control plane are not IPMaze Site names.** Whatever the
   provider calls a location needs normalising before it can find the Site
   it means, and no single rule works everywhere. Core therefore stores a
   resolved `site_id` and never resolves names itself (§5).
3. **The node is usually already in IPMaze.** A server running the overlay
   agent is a Host the operator entered long ago. The overlay adds an
   *interface* to it — it must never create a second Host for a machine
   already on file (§6).

---

## 2. Decisions

Settled during brainstorming. Each records the rejected alternative, so a
future reader need not re-litigate it.

| # | Decision | Rejected alternative |
|---|---|---|
| D1 | A new first-class overlay concept in core, with its own tables, API and topology edges. | Reusing / extending `SiteVpn`. |
| D2 | `SiteVpn` is left **completely untouched** — no migration, no new columns. Hand-drawn point-to-point tunnels and overlays coexist as separate edge kinds. | Folding `SiteVpn` into the overlay; adding `external_source` to it. |
| D3 | Overlay tables are a **thin graph over existing rows**: a node that is real infrastructure is an existing `Host`, an exactly-matched advertised subnet is an existing `Network`. | A self-contained mirror that duplicates Host; storing precomputed site-to-site links. |
| D4 | The site-to-site flow is **derived at read time** in `topology.py` and never stored. | Persisting site pairs at sync time (goes stale). |
| D5 | `overlay_route.network_id` is **optional**, set only on an exact CIDR match. The advertised CIDR is stored as a string alongside a required `site_id`. | Requiring `network_id` — impossible for a summarised supernet the operator does not model. |
| D6 | An overlay **may own a Network** (`overlay.network_id`) for its own address range. When it does, a member's address lives on a normal `Interface` on that Network; when it does not, on `overlay_member.overlay_ip`. The two are mutually exclusive and core enforces it. | Never modelling the range (blocks the `wt0` interface); always requiring it (forces a Site on hand-made overlays). |
| D7 | **Redundant routers** are N `overlay_route` rows sharing `(overlay_id, subnet, site_id)`. No HA table, no `primary` flag: the active path is derived. | A `router_group` table; an `is_primary` boolean; one route row holding a list of nodes. |
| D8 | **Core is provider-agnostic.** It never knows a vendor's object names, matching rules or API. It stores resolved facts and validates invariants; every provider-specific rule lives in that provider's integration. | Encoding one vendor's conventions in core so integrations get thinner. |
| D9 | `overlay.topology` (`mesh` \| `hub_spoke`) drives site-edge derivation. | Hardcoding any-to-any, which silently mis-draws every hub-and-spoke overlay. |
| D10 | **Manual rows are first-class**, not a degraded mode: full CRUD, `external_source IS NULL`, and integrations may never touch them. | Treating the tables as integration-owned with a read-only SPA. |
| D11 | An overlay Network is **excluded from a host's site derivation** in `topology.py`. | Letting it count, which silently blanks the Site of every host that joins an overlay (§7.1). |
| D12 | `overlay_member.host_id` is **nullable**, and a member carries its own `name` and `kind` (`server` \| `user_device` \| `unknown`). Roaming personal devices join an overlay without entering the Host inventory. | Requiring a Host per node, which files every phone and laptop as infrastructure. |

### On D6 and the Bond rule

CLAUDE.md forbids `ip` / `network_id` columns on `Bond`: a bond must go
through its device `Interface` row so IP uniqueness, next-ip, topology and
export keep working. D6 honours that rule rather than dodging it —
**whenever there is a Network to hang an interface on, the address lives
on the interface**, exactly as a bond's does.

`overlay_ip` is the escape hatch for the case the Bond rule never faced:
an overlay whose range is modelled nowhere, because `Interface` refuses to
hold an IP without a `network_id` ("no network ⇒ no IP",
`routers/interfaces.py:30`). It is informational — not unique-checked, not
feeding next-ip, absent from subnet-usage — and core rejects a member that
sets it while its overlay owns a Network (§3.2). The two never coexist, so
there is nothing to drift.

---

## 3. Data model

Three new tables. **One existing behaviour changes** (D11, §7.1); no
existing table is modified.

All three carry the standard ownership/audit quintet used by every owned
resource (`user_id` nullable, `tenant_id` nullable, `created_by_token_id`
nullable `SET NULL`, `created_at`, `updated_at` as `UtcDateTime`) and the
generic external-ownership pair (`external_source` max 32 indexed,
`external_id` max 128), so an integration claims only its own rows and
never touches manually-created ones.

Vocabulary is deliberately generic: a **member** is a node in the overlay
(a "peer" in WireGuard-derived products, a "device" or "client"
elsewhere); a **router** is a member that advertises subnets (a "routing
peer", "subnet router", "exit node", "gateway").

### 3.1 `overlay`

One overlay network.

| Column | Type | Notes |
|---|---|---|
| `id` | UUID PK | |
| `name` | str(NAME_MAX) | |
| `provider` | str(32) | free string — `netbird`, `tailscale`, `wireguard`, `ipsec`, `manual`, … |
| `topology` | str(16) default `mesh` | `mesh` \| `hub_spoke` (D9) |
| `description` | str(DESCRIPTION_MAX) nullable | |
| `subnet` | str(SUBNET_MAX) nullable | the overlay's own address range, informational |
| `network_id` | UUID FK → `network.id` nullable `SET NULL` | the Network carrying member addresses (D6) |
| `external_source` / `external_id` | | |
| scope quintet | | |

Indexes: the two partial unique indexes on name that `Host` uses —
`uq_overlay_personal_name` on `(user_id, name)` where `tenant_id IS NULL`,
`uq_overlay_tenant_name` on `(tenant_id, name)` where `tenant_id IS NOT
NULL` — plus `ix_overlay_external` on `(external_source, external_id)`.

`provider` is **not** validated against an allowlist. A closed set would
need extending in core for every new technology, which is the coupling D8
forbids. It is a label for grouping and display.

`topology` **is** validated against its two values, because it changes how
edges are derived (§7). `mesh` means any-to-any — the default, and the
case for every WireGuard-derived overlay. `hub_spoke` means members reach
each other only through a router, the case for classic IPsec branch
networks.

`network_id`, when set, is the Network whose subnet is the overlay's
range. Setting it is what enables per-member interfaces (D6) and what
makes D11 possible: core can only exclude an overlay Network from site
derivation if it knows which Network that is. The Network itself is an
ordinary row and must live at some Site — which Site is cosmetic, since
D11 stops it from influencing anything.

### 3.2 `overlay_member`

A node's membership in an overlay.

| Column | Type | Notes |
|---|---|---|
| `id` | UUID PK | |
| `overlay_id` | UUID FK → `overlay.id` CASCADE | |
| `host_id` | UUID FK → `host.id` nullable CASCADE | the node's inventory row, when it has one (D12) |
| `name` | str(NAME_MAX) | label; for a member with a Host, normally the hostname |
| `kind` | str(16) default `unknown` | `server` \| `user_device` \| `unknown` (D12) |
| `overlay_ip` | str(IP_MAX) nullable | address, **only** when the overlay owns no Network (D6) |
| `is_router` | bool default False | advertises subnets / is a hub |
| `connected` | bool default False | last known state; `False` when unknown |
| `last_seen` | UtcDateTime nullable | |
| `client_version` | str(32) nullable | overlay agent version, when known |
| `external_source` / `external_id` | | |
| scope quintet | | |

Indexes: `uq_overlay_member_host` unique on `(overlay_id, host_id)` where
`host_id IS NOT NULL` (a partial index — a host joins a given overlay
once, while any number of hostless members coexist);
`ix_overlay_member_external`.

Validation:

- `kind` must be one of the three values, else 422. The set is closed
  because behaviour depends on it; it is about the node's *role*, not any
  vendor's taxonomy, and `unknown` is always available.
- `overlay_ip` is a 422 when the member's overlay has `network_id` set —
  the address belongs on the interface there (D6).
- `is_router` is a 422 on a member with no `host_id`: a router advertises
  a site's subnets, so it is by definition infrastructure the operator
  has on file. Roaming devices do not route.

`host_id` is nullable (D12) so that personal devices — laptops, phones,
whatever wanders — join the overlay without being filed as infrastructure.
A member with a Host is real inventory and inherits its Site derivation; a
member without one is just a node in the mesh with a name. Deleting the
Host removes the membership.

`connected`, `last_seen` and `client_version` are optional liveness hints,
refreshed by whichever integration owns the row and left at their defaults
for hand-made overlays. They are deliberately the only status fields: the
view needs "is this path alive", not a metrics store.

### 3.3 `overlay_route`

One row per *(advertised subnet, advertising member)* pair.

| Column | Type | Notes |
|---|---|---|
| `id` | UUID PK | |
| `overlay_id` | UUID FK → `overlay.id` CASCADE | |
| `subnet` | str(SUBNET_MAX) | the advertised CIDR, e.g. `10.10.0.0/16` |
| `site_id` | UUID FK → `site.id` CASCADE | where the subnet physically lives |
| `network_id` | UUID FK → `network.id` nullable `SET NULL` | set only on an **exact** CIDR match |
| `router_member_id` | UUID FK → `overlay_member.id` CASCADE | the member advertising it |
| `metric` | int default 9999 | 1–9999, lower wins |
| `masquerade` | bool default True | source-NAT at the router |
| `enabled` | bool default True | |
| `external_source` / `external_id` | | |
| scope quintet | | |

Indexes: `uq_overlay_route` unique on `(overlay_id, subnet,
router_member_id)`; `ix_overlay_route_external`.

Validation (model level):

- `subnet` normalises through the same `_normalize_ipv4_subnet` helper
  Network uses; a non-CIDR is a 422.
- `metric` must be 1–9999 — wide enough that no provider has to rescale.

Validation (router level, needing the session):

- `site_id`, `network_id` and `router_member_id` all resolve through
  `scoped_get`, so a cross-scope UUID is a 404, never a leak.
- When `network_id` is given, `network.subnet` must equal `subnet` and
  `network.site_id` must equal `site_id`, else 422. This keeps "exact
  match only" (D5) true in the database rather than by convention.
- `router_member_id` must belong to the same `overlay_id`, else 422, and
  its member must have `is_router` true, else 422.

#### Redundant routers (D7)

Two nodes routing the same subnet — for redundancy, load sharing, or just
two paths into a site — need no extra structure: they are **N rows sharing
`(overlay_id, subnet, site_id)`**, one per advertising member. The unique
index is on `router_member_id`, so the rows coexist by construction. It is
also how a single control-plane object bound to a *group* of routers is
recorded: the integration expands it to one row per member.

The **redundancy set** is that group key, and everything about it is
derived, never stored:

- **Redundant** — a set of size > 1.
- **Active path** — among rows that are `enabled` *and* whose
  `router_member.connected` is true: lowest `metric` wins, ties broken by
  `router_member_id` ascending so any two readers agree. Equal metrics are
  a legitimate active/active set; the tiebreak picks a representative to
  label, it does not claim the others are idle.
- **Degraded** — a set of more than one with exactly one usable row.
- **Down** — no usable row.

Nothing is written when a router drops: only `overlay_member.connected`
and `last_seen` move, and every answer above follows from them. This is D4
applied to failover — persisting "which router is active" would be stale
the moment it reconnects. For a hand-made overlay where nobody maintains
`connected`, the set reports `down`; an operator who cares sets the flag,
and one who does not still gets the routes and the site edges.

Keeping `site_id` in the group key also keeps placement unambiguous: the
same CIDR advertised from two different Sites (overlapping RFC1918 across
branches is real) is two independent sets, not a conflict. Core does not
reject it.

---

## 4. Servers and user devices (D12)

An overlay mixes two populations that an operator thinks about very
differently:

- **Servers** — the NAS, the hypervisor, the branch router. Long-lived,
  already in the Host inventory, often routing a site's subnets.
- **User devices** — laptops, phones, tablets. Numerous, transient, tied
  to a person rather than a place, and *not* infrastructure. Filing them
  as Hosts inflates the inventory, pollutes hostname uniqueness, and
  leaves a trail of orphans as people change devices.

`kind` records which is which, and nullable `host_id` lets the second
group exist as members only. The resulting rules:

| | `kind` | `host_id` | `is_router` | In Host inventory |
|---|---|---|---|---|
| Server | `server` | required in practice | may be true | yes |
| User device | `user_device` | normally NULL | must be false | no |
| Unclassified | `unknown` | either | follows `host_id` | either |

Core enforces only the invariant that matters (`is_router` needs a
`host_id`, §3.2). It does **not** force `kind: "server"` to carry a Host
or `user_device` to lack one — an operator who genuinely wants a laptop in
the inventory is not wrong, and a provider that cannot tell the two apart
reports `unknown` rather than guessing. Which population an integration
files as Hosts is that integration's documented policy (§6).

Topology surfaces `kind` on every member edge, so the SPA can split the
two lists — and a user device without a Host produces no host node at all,
which is exactly the intent.

---

## 5. What core does not do (D8)

Core stores **resolved** facts. It never performs, and must never grow,
any of the following:

- **Name resolution.** `overlay_route.site_id` is a UUID the caller
  supplies. Core validates that the Site exists and is in scope, nothing
  more. How a vendor's location label becomes a Site is that integration's
  problem, because the rule differs per product and per operator.
- **Host matching.** Deciding that a control-plane node *is* an existing
  Host is integration policy (§6). Core sees only the resulting `host_id`.
- **Vendor API access.** Core never calls a control plane: no credentials,
  no base URL, no client.
- **Provider-conditional behaviour.** No `if provider == "…"` anywhere.
  Every route, edge and validation behaves identically whatever the
  `provider` string says.
- **Auto-creating Sites.** An unresolvable location is the integration's
  problem to log and skip.

The contract in the other direction — what an integration must uphold — is
small and provider-neutral:

1. Resolve every route to an existing in-scope `site_id`; skip and log
   what you cannot resolve rather than guessing or inventing a Site.
2. Claim rows only through your own `external_source`, and never modify or
   delete a row whose `external_source` is NULL or another integration's
   (D10).
3. Follow the Host rule in §6 and the subnet rule in §6.2.
4. Expand a control-plane object binding several routers into one row per
   router, so redundancy is visible (§3.3).

---

## 6. Integration contract for existing rows

Provider-neutral rules every integration follows. They are specified here,
not in core, because core cannot enforce them — but an integration that
breaks them corrupts the operator's inventory.

### 6.1 Never duplicate a Host

A node that corresponds to a machine already in IPMaze **must reuse that
Host**. The integration:

1. Matches the node against existing in-scope Hosts (by hostname,
   case-insensitively, unless it has something better).
2. On a match, **adds an interface** to that Host — named after the
   overlay's device (`wt0`, `tailscale0`, `wg0`, whatever the provider
   uses), on the overlay's Network, carrying the node's overlay address —
   and creates the `overlay_member` pointing at that Host. It does **not**
   create a Host, and it does **not** touch the Host's existing rows.
3. On no match, and only for a node it files as infrastructure (§4),
   creates a Host under its own `external_source`, then the interface.
4. Never renames, re-kinds or deletes a Host whose `external_source` is
   NULL. A pre-existing Host is the operator's; the integration owns only
   the interface it added and the member row.

This is the difference between an overlay that annotates the operator's
inventory and one that clones it. An overlay Network must exist for step 2
(`Interface` refuses an IP without a `network_id`), which is what
`overlay.network_id` is for; an integration that does not create one falls
back to `overlay_member.overlay_ip` and adds no interface.

### 6.2 Advertised subnet ↔ Network

For an advertised CIDR at a resolved Site, in order:

1. An in-scope Network at that Site with the **same** CIDR → link it
   (`network_id` set).
2. Otherwise, if the advertised CIDR **contains** one or more in-scope
   Networks at that Site → it is a summary route. Store the route with
   `network_id = NULL`. **Do not create a Network.**
3. Otherwise (matches nothing, contains nothing) → the subnet is genuinely
   unknown to IPMaze; the integration may create the Network at that Site
   under its own `external_source` and link it, or leave `network_id`
   NULL. Both are valid; creating is friendlier, and either way the route
   is stored.

Rule 2 is what makes the model usable against real routers. Creating a
`/16` Network alongside the operator's `/24`s would pollute IPAM, distort
subnet-usage and invent a row nobody asked for.

Core's share is only the D5 invariant it enforces on write (`network_id`
must be an exact, same-Site match). Containment is never stored — it is
recomputed at read time (§7), so a `/24` added tomorrow appears under the
`/16` immediately, with no resync.

---

## 7. Topology

`GET /api/topology` gains one node type, three edge kinds, and one change
to existing behaviour. Reads stay batched — three more `_all()` SELECTs,
membership computed in memory, no N+1 — and the endpoint remains
read-only.

### 7.1 The one behaviour change (D11)

`_host_site()` (`topology.py:272-278`) derives a host's Site from its
interfaces' networks and returns `None` unless they agree on exactly one
Site. An overlay Network lives at one arbitrary Site, so once §6.1 gives
an azzate server a `wt0` interface there, that host's interfaces span two
Sites and **its Site silently becomes `None`** — in the graph, in every
site-focused view, for every host that joins an overlay.

So `_host_site()` must skip interfaces whose `network_id` is any overlay's
`network_id`. The overlay Network is a virtual address space, not a
location, and must not vote on where a machine is. This is the only
existing behaviour this spec changes, and it is load-bearing: without it
§6.1 makes the topology worse, not better.

The Network node itself still appears, at whatever Site it was created in,
with `overlay: true` in its `data` so the SPA can render it apart from
real site networks.

### 7.2 Nodes and edges

**Node** `overlay` — `id` is `overlay:<uuid>`, `label` is the name,
`site_id` is `None` (an overlay belongs to no single site), `data` carries
`provider`, `topology`, `subnet` and member/route counts.

A member with no `host_id` (D12) produces **no** node — only its edge
carries it, with `name` and `kind` in `data`, so the SPA can list user
devices without them cluttering the graph as phantom hosts.

| kind | layer | source → target | data |
|---|---|---|---|
| `overlay-member` | `logical` | `host:<id>` → `overlay:<id>` | `name`, `kind`, `overlay_ip`, `is_router`, `connected`, `last_seen`, `client_version` |
| `overlay-route` | `logical` | `overlay:<id>` → `network:<id>` | `subnet`, `exact`, `redundant`, `state`, `active_router_member_id`, `routers[]` |
| `overlay` | `site` | `site:<a>` → `site:<b>` | `overlay_id`, `overlay_name`, `provider`, `topology`, `subnets_at_source`, `subnets_at_target` |

`overlay_ip` in member-edge data is the effective address: the member's
`overlay_ip` column, or the IP of its interface on the overlay's Network
when the overlay owns one (D6). One field, whichever way the address is
stored.

**Route edges are per redundancy set, not per row (D7).** Routes are
grouped by `(overlay_id, subnet, site_id)`, so two members advertising the
same `/16` produce **one** edge, not two parallel ones:

```jsonc
{
  "subnet": "10.10.0.0/16",
  "exact": false,
  "redundant": true,                       // set size > 1
  "state": "up",                           // up | degraded | down
  "active_router_member_id": "<uuid>",     // lowest metric among usable
  "routers": [                             // metric asc, then member id
    { "member_id": "<uuid>", "host_id": "<uuid>", "metric": 100,
      "masquerade": true, "enabled": true, "connected": true },
    { "member_id": "<uuid>", "host_id": "<uuid>", "metric": 200,
      "masquerade": true, "enabled": true, "connected": false }
  ]
}
```

`state` is `up` when every row in the set is usable, `degraded` when some
are, `down` when none are. A single-router route is a set of one:
`redundant: false`, with `state` still reporting whether that path is
alive.

**Fan-out.** Each set produces one edge to its exactly-matched Network
when `network_id` is set (`exact: true`), **and** one edge to every
in-scope Network at `site_id` whose subnet is contained in the set's
`subnet` (`exact: false`). So a summarised `/16` draws an edge to each
real `/24` behind it — the operator sees the flow reach actual networks,
not an abstract supernet. A set matching and containing nothing draws no
network edge and stays visible through its site edge.

**Site-to-site derivation.** For each overlay, collect its participating
sites: those with at least one member that has a Host resolving to a Site,
or at least one route (via `route.site_id`). Hostless members contribute
no site, which is correct — a roaming laptop is not a location. Then, by
`topology` (D9):

- **`mesh`** — one edge per unordered pair of distinct participating
  sites. An overlay is any-to-any, so n sites give n(n−1)/2 edges.
- **`hub_spoke`** — hub sites are those with a member where `is_router` is
  true. One edge from each hub to every non-hub participating site, plus
  one edge per pair of hubs. Spokes get no edge to each other, which is
  the whole point of the distinction. A `hub_spoke` overlay with no router
  degenerates to no site edges — correct, and visible.

`subnets_at_source` / `subnets_at_target` carry each end's redundancy sets
as `{subnet, redundant, state, router_count}`, so a site edge shows at a
glance that a site is reachable but running on its last router, without a
second request.

Existing focus modes still apply: `?site_id=` keeps overlays touching that
site (pulling in the peer sites its edges need, exactly as the `SiteVpn`
branch already does); `?network_id=` keeps overlays with a route edge to
that network.

---

## 8. API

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
GET    /api/overlays/{id}/members  ?kind=         200
PUT    /api/overlays/{id}/members/{member_id}     200
DELETE /api/overlays/{id}/members/{member_id}     200

POST   /api/overlays/{id}/routes                  201
GET    /api/overlays/{id}/routes   ?site_id=      200
PUT    /api/overlays/{id}/routes/{route_id}       200
DELETE /api/overlays/{id}/routes/{route_id}       200
```

Members and routes are nested because neither exists outside an overlay
and both are always listed per-overlay. `?kind=` on the member list is
what lets the SPA render servers and user devices as two lists (§4).

Every field is settable by an ordinary caller (D10): the SPA and an
integration use the same endpoints with the same validation. An operator
hand-building a WireGuard overlay sets `provider: "wireguard"` and leaves
`external_source` NULL, which is what protects the rows from every
integration.

Deleting an overlay cascades to its members and routes. Deleting a member
cascades to the routes it advertises — losing the advertising node means
losing the path, which is the truth. Deleting the overlay does **not**
delete its Network: that is an ordinary Network the operator may have
other uses for, so the FK is `SET NULL`.

Per CLAUDE.md's HTTP status discipline the three creates answer `201`, and
`tests/test_status_codes.py` — which pins the exact create-set from
`/openapi.json` — is updated in the same commit.

---

## 9. Export / import

`transfer.py` gains three collections, serialised with local `_ref`
strings and no UUIDs, like every other resource:

```jsonc
"overlays":        [{ "_ref": "o_0", "name": "…", "provider": "…",
                      "topology": "mesh", "description": "…",
                      "subnet": "…", "network_ref": "n_9" }],
"overlay_members": [{ "_ref": "om_0", "overlay_ref": "o_0",
                      "host_ref": "h_3", "name": "…", "kind": "server",
                      "overlay_ip": "…", "is_router": true,
                      "connected": true, "last_seen": "…",
                      "client_version": "…" }],
"overlay_routes":  [{ "overlay_ref": "o_0", "subnet": "…",
                      "site_ref": "s_1", "network_ref": "n_7",
                      "router_member_ref": "om_0", "metric": 100,
                      "masquerade": true, "enabled": true }]
```

`overlay_members` needs its own `_ref` because routes reference it, and
`host_ref` is nullable (D12). `external_source` / `external_id` are **not**
exported — consistent with the existing rule that an import creates rows
owned by the importing user. A re-imported overlay is a manual copy, and
no integration will claim or delete it.

Import order (appended to the existing chain, after hosts and networks so
the FK targets exist): `overlays` → `overlay_members` → `overlay_routes`.
Each list is capped by `_IMPORT_LIST_MAX`. A route with a null
`network_ref`, or a member with a null `host_ref`, imports fine; a ref
that does not resolve is a 422 naming it, matching how the importer
already reports a dangling `network_ref`.

---

## 10. Migration

One Alembic revision, autogenerated against a freshly migrated scratch DB
then reviewed by hand:

- SQLite **batch mode** (already configured in `alembic/env.py`).
- FK constraints named `fk_<table>_<col>_<reftable>`, e.g.
  `fk_overlay_route_router_member_id_overlay_member`. SQLite batch mode
  cannot drop an unnamed constraint, so this is not cosmetic.
- `import db_types` at the top — all three tables carry `UtcDateTime`
  columns and the Alembic template does not add the import.
- The member uniqueness index is **partial** (`WHERE host_id IS NOT
  NULL`), so it needs `sqlite_where` / `postgresql_where`, exactly as the
  existing per-scope name indexes do.
- `uv run alembic check` must then report "No new upgrade operations
  detected".

Three new tables, no data migration, no change to any existing table:
downgrade is three `drop_table`s.

---

## 11. Testing

New `backend/tests/test_overlays.py`, using the existing harness (real
Alembic chain once per session, every table truncated between tests):

1. **CRUD** — create/read/update/delete for all three resources; `201` on
   creates; nested list endpoints return only that overlay's rows;
   `?kind=` filters members.
2. **Scope isolation** — a second user's overlay is invisible to the
   first; `GET`/`PUT`/`DELETE` on its UUID answer `404`, never `403`.
   Tenant scope sees every member's rows; an `ipmzt_` service token
   creates rows with `user_id IS NULL` and `created_by_token_id` set.
3. **Cross-resource scope** — a route naming another user's `site_id`,
   `network_id` or `router_member_id` answers `404`; so does an overlay
   naming another user's `network_id`.
4. **Validation** — `network_id` whose subnet differs from `subnet` → 422;
   whose `site_id` differs → 422; `router_member_id` from another overlay
   → 422; from a member with `is_router` false → 422; `metric` out of
   range → 422; malformed CIDR → 422; unknown `topology` → 422; unknown
   `kind` → 422; `overlay_ip` on a member whose overlay owns a Network →
   422; `is_router` on a hostless member → 422; an arbitrary `provider`
   string → **accepted** (D8).
5. **Cascade** — deleting the overlay removes members and routes but
   leaves its Network; deleting the Host removes the member and its
   routes; deleting the linked Network nulls `network_id` and leaves the
   route.
6. **Host site derivation (D11)** — the regression test that matters: a
   host with `eth0` on a site network **and** `wt0` on the overlay Network
   still reports that site, where today it would report `None`. Also: a
   host on two *real* site networks still reports `None` (the existing
   ambiguity rule is untouched), and the overlay Network node carries
   `overlay: true`.
7. **Topology, mesh** — a `/16` route at a site with two `/24`s inside it
   yields one `overlay-route` edge per `/24` with `exact: false`, plus the
   exact edge when a matching Network exists; three participating sites
   yield exactly three `overlay` site-edges; `?site_id=` keeps the peer
   sites.
8. **Topology, hub_spoke (D9)** — with one router site and two spokes, the
   spokes get an edge to the hub and **none to each other**; the same
   fixture as `mesh` yields three edges instead of two, proving `topology`
   drives it; `hub_spoke` with no router yields no site edges.
9. **Redundancy (D7)** — two members advertising the same subnet at the
   same site collapse into **one** edge with `redundant: true` and both
   entries in `routers[]` ordered by metric; disconnecting the
   lower-metric member moves `active_router_member_id` and flips `state`
   to `degraded`; disabling both gives `state: "down"` with the edge still
   present; the same CIDR from two different Sites stays two independent
   sets; a single-router route reports `redundant: false`.
10. **Servers vs user devices (D12)** — a hostless `user_device` member
    produces a member edge with its `name`/`kind` and **no** host node,
    contributes no participating site, and does not collide with another
    hostless member of the same overlay; a `server` member with a Host
    behaves as in 7.
11. **Manual path (D10)** — an overlay with no `external_source`, no
    Network, `overlay_ip` set on its members and `connected` never set,
    still produces member edges, route edges with `state: "down"`, and
    correct site edges. This is the hand-built WireGuard case and must
    never regress.
12. **Export/import round-trip** — export a populated overlay including a
    redundancy set, a hostless member and a linked Network; import as a
    second user; assert the graph is identical and `external_source` did
    not survive.
13. **Status codes** — `tests/test_status_codes.py` passes with the three
    new creates added to its expected set.

---

## 12. Manual use (D10)

A hand-built overlay is not a second-class citizen. An operator running
WireGuard from hand-written configs can, in the SPA:

- create an overlay (`provider: "wireguard"`, `topology: "mesh"`),
- add each machine as a member — with a Host for the servers, without one
  for the laptops,
- mark the boxes that carry site traffic `is_router`,
- add a route per site supernet, pointing at the Site it serves,

and get the same site-to-site view an integration would produce. The only
difference is that `connected` / `last_seen` stay at their defaults unless
something updates them.

Because those rows have `external_source IS NULL`, **no integration will
ever modify or delete them** — the same protection Network, Host and
NetworkAppliance already give manually-created rows. An operator can run
an integration for one overlay and keep another by hand in the same
instance, and the two never interact.

---

## 13. Out of scope

- **Any vendor API access.** Core never talks to a control plane (D8).
- **Provider integrations** — each is its own sub-project and spec.
- **The SPA view** — its own spec. This design gives it everything through
  `/api/topology` and the overlay endpoints; no further backend work
  should be needed.
- **Access policies / ACLs / DNS / key management.** Overlay products
  expose them; IPMaze has no concept they map onto, and site edges here
  describe *routing* reachability, not what a policy permits. YAGNI.
- **Non-subnet advertisements** (single hosts, domain-based routes). Only
  CIDR routes are modelled; an integration skips the rest with a log line.
- **Historical status.** `connected` / `last_seen` are current-state only:
  no time series, no retention (contrast the speedtest integration, which
  owns its own history table).
- **IPv6.** `subnet` and `overlay_ip` reuse the IPv4 validators every
  other IPMaze address uses. Lifting that is a repo-wide change, not an
  overlay one — and it does mean an overlay's IPv6 addresses are not
  recorded.
- **`SiteVpn`** — untouched (D2).

---

## 14. Provider mappings (informative)

Evidence that the model is not shaped around one product. None of this is
implemented in core; it is what each integration would do.

| | `overlay` | member `kind` | `is_router` | `overlay_route` | interface |
|---|---|---|---|---|---|
| **NetBird** | one per account, `provider: netbird`, `topology: mesh` | peers registered by a user → `user_device`; setup-key peers → `server` | peers listed as network routers | one per (subnet resource × routing peer), expanded from router groups | `wt0` |
| **Tailscale** | one per tailnet, `topology: mesh` | tagged devices → `server`; user-owned → `user_device` | devices advertising routes | one per advertised route × device | `tailscale0` |
| **Plain WireGuard** | one per mesh, hand-made | operator's call | peers with `AllowedIPs` beyond a /32 | one per `AllowedIPs` prefix × peer | `wg0` |
| **IPsec hub-and-spoke** | one per VPN domain, `topology: hub_spoke` | all `server` | the hub(s) | one per encryption-domain subnet × terminating router | n/a |

Only the first row has an integration planned. The rest cost core nothing,
which is the test D8 has to pass.

---

## 15. Follow-on sub-projects

1. **`integrations/netbird/`** — an account-wide sidecar (one container,
   no `IPMAZE_SITE_ID`), configured with a NetBird token and an IPMaze
   `ipmz_`/`ipmzt_` token, maintaining one `overlay` row plus its members
   and routes. Follows the `omada` integration's shape: `--check`,
   `DRY_RUN`, `RUN_ONCE`, `SYNC_INTERVAL_SECONDS`, `external_source`
   ownership, its own image and workflow under `integrations/`.
   **It owns every NetBird-specific rule**, in particular:
   - Site name resolution — peer groups first, then the NetBird network
     name, exact then on a `-` boundary so `azzate-net` finds `azzate` and
     `oracle-vcn` finds `oracle`, skipping on ambiguity.
   - Host matching and the `wt0` interface (§6.1).
   - Classifying peers into `server` / `user_device` (§4).
   - The subnet policy (§6.2).

   None of that appears in core.
2. **SPA overlay view** — renders the site edges and route fan-out, splits
   servers from user devices, and provides the create/edit forms that make
   §12 real.
