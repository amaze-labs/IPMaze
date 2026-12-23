# Public addresses Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One record and one list for every public IP address of a site, in place of `Site.public_subnet` and
`Uplink.public_address` (#610).

**Architecture:** A table `public_address`; one module of rules (`backend/routers/_public_addresses.py`) behind the new
endpoint, the line / interface / VIP routes, the two old fields and the importer; one composer
(`backend/routers/_public_address_rows.py`) behind the site, host and appliance overviews. The SPA draws what the
composer returns and never derives it again.

**Tech Stack:** FastAPI, SQLModel, Alembic (SQLite and PostgreSQL); React 19, TypeScript, HeroUI 3, TanStack Query, zod.

**Spec:** `docs/superpowers/specs/2026-12-23-public-addresses-design.md`

## Global Constraints

- An upgrade, an import or a save from an old client never loses, rewrites or invents an address.
- The previous version keeps working on the migrated database (a rolling update) and an open tab of the previous app
  keeps working against the new API: no field it requires goes away, no closed set it parses gets a new value.
- Every new field the SPA parses has a default: the offline copy may hold answers of the previous version.
- Same schema and same behaviour on SQLite and PostgreSQL. The migration uses `sa.table`, never `models.py`; no commit,
  no PRAGMA.
- Every UI string goes through i18next, in all six languages. No new runtime dependency.
- Invented data only, from the documentation ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`,
  `2001:db8::/32`).

## Review Focus

1. The same address typed another way (`2001:DB8:0::1`, `198.51.100.25/32`, spaces around it): one record.
2. Two requests that record, take or use the same address at the same moment: one wins, the other gets the 409.
3. A line's subnet, a registered network inside it and an IP inside both: each value on one row, counted once.
4. A save from an old client, its field absent, null, empty, unchanged or changed: nothing is deleted, and a change the
   old field can't express is the 409.
5. A value that is not an address, kept by the migration: every read, the export and the import still work.

## Contract

### Values

Trimmed; an IP compressed; `/32` and `/128` are the IP; a subnet by its network address; at most `SUBNET_MAX`. Host bits
(`198.51.100.25/30`) are a 422 on the endpoint and in the lists; the old fields, the import of an older document and the
migration split them into the subnet and the IP.

### Table `public_address`

`address`, `site_id` / `uplink_id` (CASCADE; exactly one, `ck_public_address_site_or_uplink`), `interface_id` / `vip_id`
(SET NULL; at most one, `ck_public_address_one_holder`), `description`, and what every resource has (`user_id`,
`tenant_id`, `created_by_token_id`, timestamps). In `OWNED_MODELS`. No unique constraint: "once per site" is a rule of
the API, checked under a lock.

An address's site is `site_id`, or its line's: the appliance's site; on a router host, the site of the interface's
network, else the host's derived one. One function says where a line is, for the overview's list and for its addresses.
An interface with no network votes in `derive_host_sites` with the site of its public addresses; one that comes in on a
router host's line votes with the site that networks alone give that line, so there is no circle.

### `/api/public-addresses`

`GET` (optional `site_id`, its lines' included), `GET /{address_id}`, `POST` 201, `PUT /{address_id}` (omitted keeps,
null holder = nobody; a `site_id` clears `uplink_id` and the reverse; a holder set here is a move), `DELETE` 200 with a
`message`, like VIPs.

- `PublicAddressCreate`: `address`, `site_id?`, `uplink_id?`, `interface_id?`, `vip_id?`, `description?`.
- `PublicAddressRead`: those, plus `id`, `derived_site_id`, `user_id`, `tenant_id`, `created_by_token_id`, `created_at`,
  `updated_at`.

### `public_addresses: list[str]`

Written on a line's PUT and on interface / VIP create and update: replaces the set, omitted keeps it. Read on
`UplinkRead`, `SiteUplink`, `InterfaceRead`, `OverviewInterface`, `VipRead` and `SiteRead` (all that comes in at the
site). A line's list holds the machines' addresses too: a save sends them back.

| Written on | Value | Result |
|---|---|---|
| a line | already on it | stays, holder and note kept |
| | at the site, on no line | moves to the line, holder and note kept |
| | on another line of the site | 409 `public_address_on_line` |
| | taken off | deleted |
| an interface or a VIP | already its own | stays |
| | at its site, on nobody | assigned |
| | on another machine or VIP | 409 `public_address_on_interface` / `_on_vip` |
| | not recorded | recorded on the site's line whose subnet contains it when exactly one does, else at the site |
| | no site to record it at | 422 `public_address_no_site` |
| | taken off | stays, not assigned |

An interface's site is its network's, else its host's derived one; a VIP's is its network's. A bond's member is a 422:
its device row has the address. The addresses of an interface that joins a bond follow the interface's own IP.

### One owner

Inside a network registered at the same site, a recorded IP is a used address: next IP, usage, the address list, the site
overview, `find_ip_collision_in_network`; counted once. Its owner is the interface or VIP that has it; with nobody set,
the line's router (any of its interfaces, the appliance's management IP, the VIP of its cluster or of the line's own
network); on no line, nobody. Written by the owner, as its IP or as a public address, it is accepted in both orders; by
anyone else 409, `ip_used_by_public_address` or the existing `ip_used_by_*`. On nobody and on no line, the interface or
VIP that takes it as its own IP gets it. A reservation on it is consumed. On a network's own, broadcast or gateway
address it is accepted, and that row keeps its kind and its count.

In `GET /api/networks/{id}/addresses` it has the kind of its owner (`host`, `vip`, `appliance`), `reservation` when
nobody has it, and the new nullable `public_address_id`. No new kind, no new count.

### Old fields

`Uplink.public_address` acts on the line's records, `Site.public_subnet` on those the site has on no line: neither
changes what the other field said.

| Sent | Result |
|---|---|
| absent, null, empty | no change |
| a value recorded at the site | no change; written on a line and on no line yet, it moves to that line; on another line, 409 `public_address_on_line` |
| another value, none recorded | recorded (a site's: by step 2 of the migration) |
| another value, one recorded and no machine has it | that record takes the value |
| another value, otherwise | 409 `public_address_use_list` |

`UplinkRead` and `SiteUplink` keep `public_address` (deprecated: the first value or null). `SiteRead` loses
`public_subnet`.

### Read models

```
PublicAddressRow {
  id: uuid | null            # null = a registered network, not a record
  address: str
  depth: int                 # 0 = top; n + 1 = inside the previous row of depth n; within the list it is in
  uplink_id: uuid | null     # the line it is recorded on
  listed_uplink_id: uuid | null   # the line it is listed with: its own, or the one whose subnet contains it
  derived_site_id: uuid | null
  holder: null | { kind: "interface" | "vip", id, name, label: str | null, host_id: uuid | null,
                   site_id: uuid | null, site_name: str | null }   # name = hostname, label = the interface's
  network_id: uuid | null    # the registered network with this value
  network_used: int | null
  description: str | null
  private: bool
  seen: bool                 # the narrowest row equal to, or containing, the IP the agent reports
}
```

- `SiteOverview` gets `main_public_address: str | null`, `more_public_addresses: int`, `public_addresses: Row[]`,
  `detected: { address, at, covered } | null` (drawn as a row only when not `covered`).
- `SiteUplink` gets `id` and `public_addresses`. `OverviewInterface` gets `public_addresses: list[str]`.
- `HostOverview` and `ApplianceOverview` get `public_addresses: Row[]`: the rows listed with their own lines, and what
  the host's interfaces have.
- Order and the site's address: section 4 of the spec. `GET /api/sites/overview` loads everything once, not per site.

### Errors

404 `public_address_not_found`. 422 `public_address_invalid`, `public_address_host_bits` {address, subnet, ip},
`public_address_place_required`, `public_address_one_holder`, `public_address_on_bond_member`, `public_address_no_site`.
409 `public_address_at_site` {address, site}, `public_address_on_line` {address, line}, `public_address_on_interface`
{address, host, interface}, `public_address_on_vip` {address, vip}, `public_address_use_list` {field},
`ip_used_by_public_address` {ip}. `line` is the carrier, else router and port.

### Document

`public_addresses: [{ address, site_ref | uplink_ref, interface_ref | vip_ref, description }]`; an uplink gets an
optional `_ref`. An export no longer writes `public_subnet` and `public_address`; an import still reads them, by the
migration's rules.

### SPA

```ts
// api/schemas.ts: PublicAddress, PublicAddressCreate, PublicAddressUpdate, PublicAddressRow, SiteUplink
// api/endpoints/publicAddresses.ts; no list: the overviews carry the rows
createPublicAddress(input); updatePublicAddress(id, input); deletePublicAddress(id)
// lib/publicAddresses.ts
invalidatePublicAddresses(queryClient)
parsePublicAddress(text): string[] | null             // [value], [subnet, ip] for host bits, null = not an address
addressContains(outer, inner): boolean; isPrivateAddress(address): boolean
extraPublicAddresses(ip, addresses): string[]         // without the one that is its own IP
publicAddressesText(addresses): string | null         // `198.51.100.24/30 +1`
// lib/publicAddressHint.ts
usePublicAddressSite(siteId); publicAddressHint(value, { site, on, self, listed }, entered): { tone, text } | null
// components/common
<PublicAddressesSection uplinks rows detected? siteId? hostId? onSelectPort? />   // replaces UplinksSection
<PublicAddressesField value onChange on siteId self? isDisabled? />               // chips, with the hint
<PublicAddressHint value context entered? />
```

A write of an address, a line, an interface or a VIP invalidates `["sites"]`, `["hosts"]`, `["appliances"]`,
`["networks"]`, `["interfaces"]`, `["vips"]`. Texts shared by the three components are in the `publicAddresses` catalog.

## Tasks

### Task 1: table, migration, rules, API, export / import, old fields

**Files:** `backend/models.py`, `backend/alembic/versions/*_public_address_610.py`, `backend/alembic/env.py`,
`backend/routers/_public_addresses.py`, `backend/routers/public_addresses.py`, `backend/routers/{interfaces,vips,
appliances,sites,bonds,networks,transfer}.py`, `backend/routers/{_ip_validation,_host_site}.py`, `backend/api_errors/*`.

- [ ] `tests/test_public_addresses.py`: every row of the two tables above; the owner rule in both orders; each error code;
  the scope (another user's site, line, interface, VIP: 404); Review Focus 1, 3 and 4.
- [ ] `tests/test_migrations_keep_rows.py`: a populated database with `198.51.100.25/30`, an IPv6 subnet, `10.0.0.1`,
  `not-an-address`, a site subnet equal to, holding and inside its line's address, and one that matches two lines; every
  old value is found again; a failed check leaves the old columns as they were; the previous version's `SELECT` on `site`
  and `uplink` runs, its write of an address fails; down and up again.
- [ ] `tests/test_concurrent_writes.py`: Review Focus 2, for two records, a record against an interface's IP, and two
  machines that take one address.
- [ ] Export → import → export is identical; an older document gives what the migration gives, on the same values.
- [ ] `uv run pytest`, `alembic upgrade head` and `alembic check` on both databases.

### Task 2: the composed list, networks count the addresses

**Files:** `backend/routers/_public_address_rows.py`, `backend/routers/{site_overview,host_overview,appliance_overview,
inventory,topology,networks,_mesh}.py`.

- [ ] `tests/test_public_address_rows.py`: same value from two sources is one row; nesting, order, `+N`; `seen` on the
  narrowest row; `covered`; a router with no site; a machine at another site; Review Focus 5.
- [ ] The four loaders of used addresses agree on one network; a machine with only a public address has its site in the
  five callers of `derive_host_sites`.

### Task 3: section, dialog, forms, cards, search

**Files:** the components above, the site, host, appliance, VIP and network pages and forms, `/gaps`, the global search,
`lib/offlinePrefetch.ts`, the catalogs.

- [ ] `npm run typecheck`, the i18n and accent checks, `npm run build`.
- [ ] In a browser: a site with nothing, one line, many lines, a cloud site; phone width; a viewer; the offline copy.

### Task 4: drawings and sheet

**Files:** `frontend/src/lib/infra/{logical,sheet,path,cabling,routing}.ts`.

- [ ] A line's cloud names its addresses; the sheet's way out is the site's address; nothing overlaps or is cut.

### Task 5: demo, screenshots, docs

- [ ] `docs/demo-workspace.json` through the app: several addresses on one line, one on a machine behind it, a cloud VM, a
  subnet, one on a VIP, one not assigned, one on no line. `tests/test_demo_workspace.py`.
- [ ] `docs/api.md`, `backend/llms.txt`, the three `CLAUDE.md`, `docs/images/` where a screenshot changed.
- [ ] Every check of `pull-request.yml`, locally.
