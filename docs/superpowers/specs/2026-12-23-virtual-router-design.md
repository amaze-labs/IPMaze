# A router that runs as a VM

> Superseded by [`2026-12-24-virtual-appliance-design.md`](2026-12-24-virtual-appliance-design.md) before it was released: a router that runs as a VM is a virtual appliance, not a host with a role. Kept for its reasons.

Issues: #584 (role), #590 (gateway address), #597 (Internet line), #598 (drawings).
Status: approved 2026-12-23.

## Intent

Many homelabs run their router or firewall (OPNsense, pfSense, VyOS, OpenWrt) as a VM on a hypervisor. Today
IPMaze can only record a router as an appliance, a physical box with ports. A person with a virtual router has to
choose between a VM that is not a router (no gateway, no Internet line, absent from the drawings) and an appliance
that is not a VM (no node, no HA, no bridges).

After this work a host can be the router of a site: it is recognisable, it owns the gateway address, it has the
Internet line, and every drawing treats it as the router it is.

## Goals

- One device is one record. The VM stays a host and learns to be a router.
- Cover: a single VM router; a CARP / VRRP pair with a VIP on the gateway; a VM behind an ISP router (double NAT);
  a bare-metal firewall recorded as a host; a WAN on a passed-through NIC, on a bridge, on a VLAN, on a bond; a WAN
  whose network is not registered; several lines (failover, balanced); an unknown current node under HA.
- Existing data and existing drawings do not change until someone uses the new role.
- A backup made before or after this work always imports.

## Non-goals

- Several roles per host. A host has one role; a NAS that also routes is recorded as one of the two.
- Firewall rules, NAT tables, routing tables, state of the VRRP pair (who is active is never stored or guessed).
- The appliance card's "uplinked to" line for an appliance cabled to a router host. It stays as it is.
- Converting an appliance router into a host, or the reverse.

What would make it a failure: a drawing that names an active node or an active router nobody recorded; a second
record for the same machine; an upgrade that changes a drawing of a site with no router host.

## Constraints

- The rules of `CLAUDE.md` and `backend/CLAUDE.md`: closed sets, "check, then write" with `lock_row`, one lock
  order, migrations that keep rows, a workspace's own export always imports, `llms.txt` in step, texts in six
  languages, the demo workspace shows every case.
- SQLite and PostgreSQL.
- Builds on PR #593 (`hold_interface`, `RequestSession`), so it starts after that merge.

## Approaches

| | Idea | Trade-off |
|---|---|---|
| **B, chosen** | The host gets the role `router`; its interface may own the gateway and carry the Internet line | One record; VM, HA, bridge, bond and overlay logic keep working. Drawings must learn a second kind of router |
| C | An appliance linked to a host (`host_id`) | Drawings barely change, but two records for one machine: two names, two sites, two sets of addresses to keep in step |
| D | A virtual appliance with a parent node | Repeats placement, HA, bridges and clusters on appliances |

Chosen: the widest coverage, with every check done, over a first step limited to the role.

## 1. Role `router`

- `HOST_ROLES` (`backend/models.py`) and its twin in `frontend/src/api/schemas.ts`: `router` right after `server`.
  `Host.role` is a plain string, so no migration.
- Any host kind can have it, physical or virtual.
- SPA: Lucide `Router` icon, `--role-router` in both themes, label / group / hint in the six catalogs. The role
  picker is shown for VMs too (today physical only). The role glyph appears for a VM wherever it does for a node;
  the VM stays under its node in the tree, in the VM colour. This applies to every role, not only `router`.
- The Ansible inventory gets a `role_router` group with no extra code.

## 2. Gateway address

- An interface may take its network's gateway address when its host has the role `router`.
  `validate_interface_placement` receives the host and passes `allow_gateway=True`; the bond device row follows the
  same rule. VIPs keep the exception they have. Everyone else still gets the 422, with a text that says how to do it.
- Uniqueness does not change: gateway already on an appliance, a VIP or another interface is a 409.
- Moving an interface that holds a gateway from a router host to a host that is not a router is a 422. A move between
  two hosts that are not routers works as today: that address was already tolerated.
- Changing the role away from `router` later does not touch the address: a recorded address is judged only when it
  is written (#554). An interface on the gateway is already a tolerated state, reached by editing the network.
- The importer accepts it already. `next_ip` never proposes the gateway, for a router host either.
- `IpHint` in the interface and bond forms says "this is the gateway" as information on a router host, as an error
  on any other.

## 3. Internet line on an interface

### Data

`uplink` gets `interface_id` (nullable, unique, FK `interface.id`, `ON DELETE CASCADE`); `port_id` becomes nullable.
A CHECK, on both databases, holds exactly one of the two. One migration: existing rows are kept as they are; the
downgrade deletes interface lines, then restores `NOT NULL`.

`kind`, `role`, `carrier`, `public_address` and the subscription are the same fields with the same rules.

### Rules

- Allowed on an interface of a host with role `router`, whatever its addressing (`static`, `dhcp`, `none`), with or
  without a network. A WAN on PPPoE or on an unregistered network is an interface with addressing `none`.
- Not on a bond member: the line belongs to the bond's device interface. An interface with a line can't join a bond.
- Changing the role away from `router` while an interface has a line: 409 `host_has_uplinks`, unless the same save
  says `remove_uplinks` (the pattern of #567 on ports).
- Moving an interface with a line to a host that is not a router: 409.
- Deleting the interface, its host, its bond (for the device interface) or its network deletes the line, as deleting
  a port does; the confirmation dialogs name the line that goes. One exception: a bond's device interface survives
  its network (#557), and its line stays with it.
- **A pair sharing one Internet connection** records the line once, on one VM. The other router hosts of the same
  cluster with an interface on the same network are shown as sharing it: derived, never stored. This needs the WAN
  network to be registered; without it, each VM can carry its own line and two are shown.
- Changing the kind between physical and virtual: no rule.

### API

- `PUT` and `DELETE /api/interfaces/{interface_id}/uplink`, the same body and answers as the port routes. Errors:
  `uplink_needs_router_host` (422), `uplink_on_bond_member` (422), `uplink_not_found` (404).
- `UplinkRead`: `port_id` becomes nullable, `interface_id` is added.
- `SiteUplink`: the appliance and port fields become nullable; `interface_id`, `host_id`, `hostname` and
  `interface_label` (from `interface_label()`) are added. A line's site is the site of its interface's network; without
  one (or on an overlay's range), the host's derived site. With neither it shows on the host's page only. `reported` is
  matched as today.
- Host overview: each interface carries `uplink`.
- Nullable fields that were always set are a change for API clients. Every row about an appliance keeps them set, so
  only a workspace that uses the new feature shows a null. It goes in the release note.

### Concurrency

`PUT …/uplink`, a role change, an interface move and a bond's create / edit (a member joins) each check something the
others write, so all four hold the Host row (`key_share`, so adding an interface isn't blocked) before they read. The
one order becomes: workspace, Wi-Fis, networks, **hosts**, interfaces; `hold_interface` takes the old and the new
host, by id, between the network and the interface when the edit moves it. `backend/CLAUDE.md` states the new order.
Tests race a new line against a role change, a move and a bond join.

### Import and export

`UplinkIn` takes `port_ref` or `interface_ref`, exactly one. The importer checks that the interface exists, that its
host is a router, that it is not a bond member and that it has one line. The locks above keep a stored row from
breaking these rules, so an export always imports. A document without `interface_ref` imports as before.

## 4. Drawings, sheet and site page

**Who is a router**: an appliance with kind `router`, or a host with role `router`.

**Who routes a network**, first match wins:

1. the appliance router whose management IP is the gateway (today's rule);
2. the router host with an interface on the gateway address;
3. the VIP on the gateway: the router hosts of the VIP's cluster. More than one is drawn as a pair, none is active;
4. the site's only router appliance (today's fallback), or its only router host when it has no router appliance; never
   a transit network, one a router host's Internet line stands on: its gateway is the carrier's;
5. "router not recorded".

With no router host, 1, 4 and 5 are exactly what the logical drawing does today. An appliance has one management IP, so
it can own one gateway by address and the site's other networks reach it through 4: a router host added next to it must
not take them away. The other side of it: next to an ISP router, a network whose gateway nobody recorded on the VM goes
to the ISP router until its address is recorded. A VIP belongs to a cluster, not to a host, so the pair comes from the
cluster's members; the model needs the VIPs as a new input.

A router host is part of a site's drawings when its derived site is that one, when it holds the gateway of one of the
site's networks (a firewall with networks at two sites has no derived site), or when it has no derived site and its
Internet line stands on a network of the site: being drawn there for its line does not make it the site's only router.

- **Logical**: a router host is drawn at the routers' level with the router icon and "on `<node>`" ("node not
  recorded" when the placement does not say). Its clouds come from its interface lines. Under it, the switches
  reached through the cables that carry its interfaces. A switch is drawn once: appliance routers take theirs first, as
  today, and a router host behind a switch already drawn is joined to it with a line.
- **Path**: from a client to the host that holds the gateway, through its node's switch, NIC and bridge. A client on
  the same node goes through the bridge and never leaves the node. A pair is two independent paths, like several
  APs. An unknown node stops the path and says so. When the start is the router itself, only its way out is drawn.
  When rules 1 to 5 don't lead to a router host, the drawing keeps today's search (the nearest cabled appliance router).
- **Path, beyond the router host**: its own lines, or the shared one, are its way out. Without any, if exactly one of
  its networks is routed by another router, the path goes on to that one (double NAT). Otherwise "way out not
  recorded". Nothing is guessed among several, and no "WAN" flag is added.
- **Cabling**: the cloud hangs from the node's box (or the host's, on bare metal), labelled with the interface. A
  router VM whose node is unknown gets a box of its own, "node not recorded", so its line is not lost.
- **Sheet**: tag `RTR` on router hosts; "routers" and "Internet lines" include them.
- **Site and host pages**: `UplinksSection` lists interface lines next to port lines, each linked to its device.

## 5. Forms

- `InterfaceFormModal`: a section "Internet line" on a router host's interface, using the fields extracted from
  `AppliancePortFormModal` into one shared component.
- `HostFormModal`: leaving the role `router` with lines asks for confirmation, lists the lines, then sends
  `remove_uplinks`.
- Viewers see the lines and no controls.

## 6. Demo and documents

- Demo, made through the app: a firewall VM on a hypervisor node with a LAN interface on the gateway and a WAN
  interface with a line; and a pair of router VMs in a cluster with a VIP on the gateway of another network. A
  network that already has a router keeps it, so existing screenshots change as little as possible. Retake those
  that do change.
- `CLAUDE.md` (gateway bullet, Internet lines bullet, a router host bullet), `backend/llms.txt`, `docs/api.md`,
  `openapi_examples.py`.

## 7. Checks

| Area | What is tested |
|---|---|
| Migration | up and down with rows kept, `alembic check` clean, the CHECK on SQLite and PostgreSQL |
| Gateway | create, update, move, bond device; router and other roles; gateway already taken; role changed later |
| Line | shared by a pair, every addressing, bond member, bond device, role change with and without `remove_uplinks`, move, cascades from interface, host, bond and network; viewer, token and other workspace refused |
| Concurrency | a new line against a role change, a move and a bond join, on both databases |
| Backup | round trip of each case, an old document, each refusal of the importer |
| API | OpenAPI examples, `llms.txt` routes, Schemathesis |
| Drawings | the demo, plus a workspace for each case in Goals; a site with no router host compared with `main` |
| Frontend | typecheck, build, browser walk-through in light and dark, desktop and phone width, one language besides English |
| Release | image build and smoke test in CI; one review on the final diff |

There is no frontend test runner, so the drawings are checked in the browser.

## 8. Split

One branch and one PR, merged once when everything is in, built in this order:

1. Role `router` (#584).
2. Gateway address (#590).
3. Internet line on an interface: migration, API, import / export, forms, site and host pages (#597).
4. Drawings and sheet (#598).

The demo and the screenshots are done once, at the end. The drawings come last because they need the gateway and the
lines.

## Left to the builder

Component names, the exact wording of texts, the layout distances in the drawings, and whether the shared line form
is one component or a hook with a component.
