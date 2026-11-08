# Mesh VPNs by hand — design

**Date:** 2026-11-08
**Status:** draft. A builder review is done, and its points are settled as
M11–M15. Waiting for approval.
**Builds on:** `2026-09-08-overlay-model-design.md` (the overlay model, D1–D12).
That spec already makes manual overlays first-class (D10) and lets an overlay
own a Network for its range (D6). This one makes both usable from the SPA, and
removes the Site that D6's Network was forced to have.

---

## 1. Why

A homelab with several sites usually connects them in one of two ways:

- **Point-to-point tunnels** between two public addresses. IPMaze already
  records these (`SiteVpn`, the "Site-to-site VPNs" row).
- **A mesh** (NetBird, Tailscale, ZeroTier, hand-written WireGuard). Each site
  has one or more **routing peers**: hosts with an interface on the mesh
  (`wt0` · `100.92.14.3`). Through them the site **exposes** whole subnets
  (`subnet-a` → `10.10.0.0/16`) and single named resources
  (`k3s api` → `10.0.0.25/32`). Every site reaches every other one through
  the mesh, not through pairs of tunnels.

Today a mesh can only reach IPMaze through the NetBird sidecar. The SPA cannot
write overlays. The operator can't record a mesh by hand, and can't record
one from any other product.

There are also two faults in the current model:

1. **A mesh has no site, but its Network must have one.** `Network.site_id`
   is required. The NetBird sidecar asks for `NETBIRD_OVERLAY_SITE` only to
   park the mesh range somewhere.
2. **A hand-made mesh reads as "down".** A route set's state comes from
   `overlay_member.connected`. Nobody maintains that flag on manual rows, so
   every manual route set reports `down`.

## 2. Goals, non-goals, anti-goals

**Goals**

- Record a mesh by hand, for any technology. Each site in it has routing
  peers and named exposed entries.
- Give each routing peer a real interface on the mesh, with a real mesh
  address. Next-ip, collisions, `IpHint` and the address list keep working.
- Model the mesh range as a special kind of network: it has no site, and it
  is kept out of every rule meant for site networks.
- Manage a site's connections in one place: the site page's Links section
  holds both tunnels and meshes.

**Non-goals (this round)**

- Users' laptops and phones on the mesh (`user_device` members). The model
  keeps them; the SPA doesn't list or edit them.
- Live state for a manual mesh, ACLs, DNS, keys.
- `hub_spoke` from the SPA. The API keeps it, the forms offer only mesh.
- IPv6 (same limit as the rest of IPMaze).

**Anti-goals: these would make the result a failure even if it works**

- A mesh network that leaks into site logic: a host losing its Site, the Home
  "free addresses" count inflated by a /10, a Gaps line, a column on the IP
  sheet.
- Hand edits to a mesh an integration maintains. The next sync would
  overwrite them silently.
- Any branch on `Overlay.provider` in core (overlay D8 still holds).

## 3. Decisions

| # | Decision | Rejected |
|---|---|---|
| M1 | `Network.kind`, a CLOSED set: `site` (default) and `mesh`. A `mesh` network has `site_id` NULL and no `gateway`, DHCP range or `dhcp_dns`, `vlan` or `wifi_id`. A `site` network requires `site_id`. One check, on create, update and import. | A separate table for the mesh range: `wt0` could then no longer be an ordinary Interface. A site-less network without a kind: every reader would have to guess what NULL means. |
| M2 | A mesh network **belongs to exactly one overlay**, and is created, changed and deleted only through that overlay. `POST /api/overlays` with `subnet` and no `network_id` creates the mesh network and links it in the same transaction. Changing the overlay's `subnet` changes the network's subnet (409 if an address would fall outside it). Deleting the overlay deletes its mesh network and, through the existing cascade, the interfaces on it. `POST /api/networks` with `kind: mesh` is refused (422); `PUT /api/networks/{id}` on a mesh network accepts only `description`; `DELETE` is a 409 that points at the overlay. | A mesh network created first on its own and then linked: there would be two ways to make one, and one of them would leave orphans. |
| M3 | A network is kept out of site rules when it is **kind `mesh` OR referenced by an `overlay.network_id`** (see §5). The second half only covers legacy links (M12). One helper decides it, used everywhere the `overlay_network_ids` set is built today. Overlay D11 becomes "a mesh network, or a network linked as an overlay's range, is never part of a host's Site derivation". | The id-set rule alone: a mesh network not yet linked would vote `None` and empty a host's Site (sidecar race, §7). |
| M4 | An exposed entry is an `overlay_route` row and gets an optional `name` (`NAME_MAX`). Each row still holds ONE CIDR. A named resource with two addresses is two rows with the same name, and the UI shows them together. | A resource table with an address list: it would duplicate route storage and break the per-router fan-out of overlay D7. |
| M5 | A route set is **`untracked`** when none of its router members has ever reported, i.e. every one has `last_seen` NULL. The state is then `null`, and the UI says "state not tracked", as it already does for a `SiteVpn`. Otherwise up / degraded / down are derived as today. | Keying it on `external_source`: a user's own script that maintains `connected` / `last_seen` through the API would lose its state. Keeping `down`: a manual mesh would look broken. |
| M6 | The routing peers of a site are **derived**: the overlay's router members whose Host derives to that site (`derive_host_sites`), plus the members that route an entry placed at that site. Nothing new is stored. | Adding `overlay_member.site_id`: a Host's Site is already derived, and storing it a second time would let the two drift. |
| M7 | One write for a site's part of a mesh: `PUT /api/overlays/{id}/sites/{site_id}` (§6). It brings the site's router members, their mesh interfaces and its routes to the state sent, in one transaction. `DELETE` on the same path removes the site's routes and its router members, and **keeps** their interfaces. An overlay with `external_source` set is a 409 on both. | A sequence of member, route and interface calls from the SPA: a failure halfway would leave half a mesh. |
| M8 | A router of an overlay that owns a network must have an interface on that network. The endpoint in M7 enforces it, creating the interface when it is given a `name` + `ip` instead of an existing interface. The generic member CRUD does not enforce it, so the NetBird sidecar's member-then-interface order keeps working. | Enforcing it in the generic CRUD: it breaks the sidecar's write order. |
| M9 | Migration: every Network referenced by an `overlay.network_id` becomes `kind = mesh` with `site_id` NULL, and its gateway, DHCP, VLAN and Wi-Fi are cleared. Import applies the same rule to a backup's `network_ref`, so an old backup restores into the new shape. | Leaving existing overlay networks on their site: the fault this spec exists to fix would stay. |
| M10 | A VIP, an appliance's management IP and a reservation can't sit on a mesh network (422). The mesh range holds peers' interfaces only. | Allowing them: each would pull a mesh network into a site-only read model (VIP list by site, management picker by site). |
| M11 | `overlay.subnet` becomes the **range** and mirrors the mesh network's subnet. `PUT` with a `subnet` on an overlay that has no network creates the mesh network (409 `overlay_ip_on_members` while a member still carries `overlay_ip`, D6). `PUT` with `subnet: null` on an overlay that owns one is a 409: delete the mesh instead. `network_id` in a create or update is accepted only when it names a mesh network no other overlay owns (otherwise 422 `overlay_network_not_mesh`). An overlay can therefore no longer be linked to a site network. | Converting a linked site network on the fly: a hidden change of kind on a network the operator uses. |
| M12 | M9 converts only a **clean** network: exactly one overlay points at it, and it carries no VIP, appliance management IP, reservation, DHCP interface, or Wi-Fi client. Its own gateway, DHCP range, VLAN and `wifi_id` are cleared. A route's `network_id` pointing at it is set NULL. An unclean network stays a `site` network. Such a **legacy link** keeps today's behaviour, because the site-rule exclusion is "kind `mesh` OR referenced by `overlay.network_id`". Each conversion and each skip is logged. The migration creates no network for an overlay that has a `subnet` but no `network_id`; M11's `PUT` does that later. When the two subnets differ, the network's subnet wins and is copied to the overlay. Import applies the same rule. Nothing is deleted. | Deleting or detaching the rows that break the mesh rules: a one-way loss of user data in a migration. |
| M13 | **Mesh networks are exempt from subnet uniqueness.** Tailscale and Headscale both default to `100.64.0.0/10`, and one homelab can run both. The unique-subnet index and the check in `routers/networks.py` apply only to `kind = site`. Address collisions are already per network. The sidecar finds its mesh network through its overlay's `network_id`, not by subnet. | One range per scope: it would block a real setup. |
| M14 | A routing peer's Host must **derive to the site** in `PUT …/sites/{site_id}` (422 `mesh_router_wrong_site`). A host with no site, or one split across two sites, has to get a site network first. `DELETE …/sites/{site_id}` follows the same rule as a router dropped by `PUT`: the member row goes only when it routes nothing at another site, and the interface stays. | Accepting any host: the router would vanish from the site's own read model (M6) as soon as it routes nothing there. |
| M15 | State is reported per **entry** (one name = one or more route sets). The mesh row's `state` is the worst of its entries' states (down > degraded > up), ignoring untracked entries; it is `null` when every entry is untracked or the site exposes nothing. `redundant` is per entry. The row says how many routers the site has. | One state per CIDR shown flat: a resource with two addresses would read as two links. |

## 4. Data model changes

- `network.kind` VARCHAR(8), NOT NULL, server default `site`.
- `network.site_id` becomes nullable. This is a batch `alter_column`, which
  rebuilds the table. Follow the foreign-keys-off rule in `alembic/env.py`;
  `tests/test_migrations_keep_rows.py` must still pass.
- `overlay_route.name` VARCHAR(120), nullable.
- One overlay per mesh network (M2) is enforced in code, on create and on
  update (M11). There is no unique index, because a legacy link (M12) may
  share one network between two overlays.
- The unique-subnet indexes (`uq_network_personal_subnet` and the tenant
  one) gain `kind = 'site'` in their `WHERE` clause (M13).
- Data migration M9, in the same revision.
- `models.py`:
  - `NETWORK_KINDS` with a validator.
  - `NetworkRead.site_id: Optional[UUID]`; `NetworkCreate.site_id` becomes
    optional, and the M1 check requires it for `site`.
  - `OverlayRouteBase.name`.

## 5. Where a mesh network must not count (M3)

Each of these is a "skip `kind == mesh`" or a nullable type. The references
come from a sweep of `main` at `c1749d4`.

**Backend**

- `routers/_host_site.py` `derive_host_sites`: skip through the M3 helper.
- `routers/inventory.py`: same skip. The same goes for `site_overview.py`,
  `host_overview.py` and `topology.py`, which build the `overlay_network_ids`
  set; each one calls the M3 helper instead.
- `routers/host_overview.py:63`: `OverviewNetwork.site_id` becomes Optional.
  This fixes the 500 on `/api/hosts/overview`.
- `routers/topology.py`:
  - :233 guard `None` (KeyError at :350);
  - :362 and :426 send no `"None"` grouping hint.
- `routers/networks.py`: the M1 / M2 rules on create, update and delete.
- `routers/overlays.py`: M2 on create, update and delete; `name` on routes;
  M5 through `_overlay_state.py`.
- `routers/_overlay_state.py`: add the `untracked` state (M5).
  `site_overview.py` and `topology.py` both read it.
- `routers/transfer.py`:
  - `NetworkIn.kind` (default `site`); `site_ref` becomes Optional, and the
    M1 check applies;
  - export writes `kind`;
  - import applies M9 to `network_ref`;
  - `overlay_route.name` goes out and comes back.
- `routers/workspace.py`: `delete_personal_workspace` also deletes overlays
  and mesh networks. They are no longer removed by the Site cascade.
- `routers/vips.py`, `routers/appliances.py`, `routers/reservations.py`: M10.
- `backend/llms.txt:20` (pinned by `tests/test_openapi.py`): "a site takes
  its networks" becomes "a site takes its site networks; a mesh network goes
  with its overlay". Add one line on the mesh kind next to the overlay line
  (:52).
- `backend/CLAUDE.md`: the overlay gotcha now uses the kind rule.

**Frontend**

- `api/schemas.ts`:
  - `NetworkSchema` (:413) gets `site_id` nullable and `kind`;
  - `HostOverviewNetworkSchema` (:1264) gets `site_id` nullable;
  - `OverlayRouteSchema` gets `name`;
  - the site overview gets the mesh read model (§6).
  - Without this, one mesh network crashes every list (Zod).
- Kept out by kind:
  - Home: the address space, its counters and the network counter
    (`components/home/parts.tsx:140–144`, `HomePage.tsx:151`);
  - `lib/gaps.ts` `hostNoSite`;
  - the Networks page "N networks in X sites" (`NetworksPage.tsx:199`);
  - the VIP list's site groups.
- `HostFormModal.tsx:690–712`: the "site move" guard ignores mesh networks.
  Today adding `wt0` offers to **detach the host's LAN interfaces**.
- `ApplianceFormModal.tsx:160/176` and `VipFormModal.tsx`: mesh networks are
  not offered (M10).
- `NetworkFormModal.tsx`: never opened on a mesh network. The mesh's own
  edit replaces it.
- Network pickers (interface, bond):
  - a mesh network reads `mesh · <overlay name>` where pickers today show
    the site;
  - the many `siteNameById.get(n.site_id)` calls become typecheck errors
    once the type is nullable, and each needs a null branch.
- The Networks list pane (`NetworkListPane.tsx:118–155`): mesh networks form
  their own **Mesh** group, last, whatever the sort (§8).

## 6. API

**Overlay** (existing, extended):

- `POST /api/overlays {name, provider, subnet?, description?}`. With
  `subnet` and no `network_id`, core creates the mesh network (M2). Passing
  both is a 422.
- `PUT /api/overlays/{id}`: a `subnet` change moves the network (409
  `mesh_address_outside` when an interface would fall outside it).
- `DELETE /api/overlays/{id}`: also deletes the mesh network, and with it
  the interfaces on it. The docstring at `overlays.py:156` changes.

**A site's part of a mesh** (new, M7):

```
PUT /api/overlays/{overlay_id}/sites/{site_id}
{
  "routers": [
    {"host_id": "…", "interface_id": "…"},                  // existing iface on the mesh network
    {"host_id": "…", "interface": {"name": "wt0", "ip": "100.92.14.3"}}   // created
  ],
  "entries": [
    {"name": "subnet-a", "subnet": "10.10.0.0/16"},
    {"name": "k3s api",  "subnet": "10.0.0.25/32"}
  ]
}
→ 200, the site's mesh read model (below)
DELETE /api/overlays/{overlay_id}/sites/{site_id} → 200
```

Rules:

- 404s for an overlay, site, host or interface outside the caller's scope.
- 422 `mesh_router_wrong_site` when a router's Host doesn't derive to this
  site (M14).
- 409 `overlay_managed_by_integration` when `external_source` is set.
- 422 when the overlay owns no network.
- 422 when an `interface_id` is not on the mesh network or not on that host.
- The created interface goes through the ordinary interface validation:
  collisions, `consume_reservation`, `addressing: static`.
- A router member is found by `(overlay, host)` or created with
  `kind: server`, `is_router: true` and `name` = the hostname.
- Routes are reconciled to `entries × routers` for this site:
  - `network_id` is set on an exact CIDR match with a network of the site
    (overlay D5);
  - `metric` is left at its default.
- A router that is no longer listed loses its routes at this site. Its
  member row is deleted only when it routes nothing elsewhere. Its interface
  is kept (M7).
- `require_write` applies. A tenant token follows the usual rules, since
  this is data, not administration.

**Site overview**: a new `meshes` list. It replaces `overlay_routes` as what
the Links section draws. `overlay_routes` stays in the response for API
callers.

```
meshes: [{
  overlay_id, name, provider, subnet, network_id, external_source,
  routers: [{member_id, host_id, hostname, interface_label, ip}],  // M6
  entries: [{name, subnets: [..], network_ids: [..],               // grouped by name (M4)
             state: "up" | "degraded" | "down" | null, redundant: bool}],  // M5, M15
  peer_site_ids: [..],
  state: "up" | "degraded" | "down" | null    // worst of the entries; null = untracked (M15)
}]
```

**Mesh detail**: the Networks pane (§8) reads `GET /api/overlays/{id}` plus
a new `GET /api/overlays/{id}/sites`, which returns the same per-site shape
for every site. Add both to `lib/offlinePrefetch.ts`.

## 7. NetBird sidecar

It keeps working unchanged through the migration: its subnet-only lookup
(`reconcile.py:172`) finds the converted network. Run against a new core on a
fresh install, an OLD sidecar would try to link a site network it just
created; M11 refuses that link with a 422, and the sidecar logs it and falls
back to member addresses. Sidecar and core ship in the same release, so
this only happens during an upgrade. In the same project:

- `_ensure_mesh_network` sends `subnet` on the overlay and lets core create
  the mesh network (M2, M11), instead of `POST /api/networks` followed by
  `PUT overlay`. It then reads the network back through `overlay.network_id`,
  not through a subnet lookup (M13). This also closes the window between
  those two writes (M3).
- `NETBIRD_OVERLAY_SITE` is deprecated: it is accepted, ignored, and logged
  once. `NETBIRD_OVERLAY_SUBNET` alone turns interfaces on. Update the
  all-or-nothing rule (`config.py:145`), `--check`, the README and
  `.env.example`.
- Its overlay is integration-owned, so the SPA shows it read-only (M7).

## 8. The SPA

**Site page, Links section**: the one place for a site's connections.

- Its rows are the `SiteVpn`s plus one row per mesh. A mesh row shows:
  - name and technology;
  - routers (`hostname · wt0 · 100.92.14.3`, redundancy when there are 2+);
  - entries (`name · CIDR`, a name with several CIDRs on one line);
  - peer sites;
  - the state, or "state not tracked".
- Actions on a manual mesh: Edit (the dialog below, prefilled) and Leave (a
  confirm saying the interfaces stay). An integration mesh has no actions
  and shows `SyncGlyph`.
- The add row keeps the VPN fields and gains a **Join a mesh** button.
- The VPN section leaves `SiteFormModal`. The Edit modal keeps location,
  uplink and speedtest.

**The Join / Edit dialog** (`Modal`, sections):

1. **Mesh**: pick an existing manual mesh, or "New mesh" with name,
   technology (free text, suggestions NetBird / Tailscale / ZeroTier /
   WireGuard) and range (CIDR).
2. **Routing peers**: pick hosts of this site. For each one:
   - if the host already has an interface on the mesh network, use it;
   - otherwise it is a new row `wt0` + an IP prefilled from
     `next-ip` (editable, with `IpHint`).
3. **Exposed**: rows of name + CIDR. Chips offer the site's networks for a
   one-click add.

Save is the single `PUT` (M7). Errors arrive as a toast, the usual handler.

**Networks page**:

- Mesh networks form a **Mesh** group at the end of the list pane.
- Selecting one opens a mesh pane instead of the network pane:
  - header: name, technology, range;
  - one block per site with its routers and entries;
  - the existing address list for the range, with no map above a /16, as
    today;
  - Edit mesh (name, technology, range, description) and the `danger-soft`
    Delete. Its confirm says the peers' mesh interfaces go with it.
- No "Add network" path ever creates a mesh.

**Wording**: new keys in the `sites` and `networks` namespaces, English
source (the other languages may lag). Every string goes through i18next.

## 9. Testing

**Backend** (pytest):

- the M1 matrix;
- the M2 lifecycle: create, move the range (409 case), delete with its
  interfaces;
- the M3 regressions:
  - a LAN + mesh host keeps its Site;
  - `/api/hosts/overview` and `/api/topology` with a mesh interface;
- M5: untracked vs down;
- M7 / M8:
  - create and reuse an interface;
  - reconcile on a second `PUT`;
  - leave;
  - an integration overlay → 409;
  - scope 404s;
  - a viewer token → 403;
- M9: migration on a populated database (`test_migrations_keep_rows`), and
  an import of an old backup;
- M10;
- export round-trip with `kind` and the route `name`.

Also `alembic check`.

**Sidecar**: unit tests for the new `_ensure_mesh_network`, and for the
deprecated variable.

**Frontend**: `npm run typecheck`, then a browser walk-through at 1440 and on
a phone:

1. create a mesh from a site;
2. add two peers, one of them reusing an existing `wt0`;
3. expose a subnet and a named /32;
4. join it from a second site;
5. see both sites' rows;
6. open the mesh in Networks;
7. leave;
8. delete.

Check that Home, Gaps and the Hosts site grouping ignore the mesh.

## 10. Builder's calls

These are left to the builder:

- the exact read-model field names;
- component names and layout inside the sections;
- how `next-ip` is fetched for several new peers at once (one call per row
  is fine; two new rows must not be offered the same address);
- the commit split. Suggested order:
  1. migration + backend rules;
  2. the site endpoint + read model;
  3. the sidecar;
  4. SPA schemas + the exclusions;
  5. the Links section + dialog;
  6. the Networks mesh pane;
  7. docs.
