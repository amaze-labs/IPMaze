# VLANs on appliance ports: corrected plan

**Status:** implemented. It corrects the contributor's plan for #632 (`2026-12-24-appliance-port-tagging`, on their branch) after checking it against `main` at `d9db6e4b`.

**Goal:** record which VLANs an appliance port carries, untagged and tagged, and carry them in the page, the API, export and import (points 1 to 3 of #632). Finding a free port for a VLAN (point 4) is a second pull request, so the description says `Refs #632`.

## What changes from the first plan

| First plan | Here | Why |
|---|---|---|
| `tagged_vlans` is a JSON list of ids | one text of ids and ranges, `20,30,60-65` | the importer counts every item of a list as a row: 12 ports with 1-4094 took the demo to 50,139 rows, over the default `MAX_IMPORT_ROWS` of 50,000, so the workspace could not restore its own backup |
| a VLAN can't be both untagged and tagged (`port_vlan_both`) | allowed | ingress (PVID) and egress tagging are two settings on many devices; IPMaze records what the port has |
| a group save replaces the tagged VLANs | it adds, removes or sets | typing 40 on ports that differ would have erased the others, and a field that differs could not be cleared |
| LAGs not mentioned | Edit port saves on every port of the LAG | a switch gives the VLANs to the LAG, not to one member |
| names from the site's networks on every port | none on a WAN port | the provider chooses that number; the same one at home is another VLAN |
| fields on every physical port | not on an unmanaged appliance, nor on a cellular port | they have no VLANs to set |
| the token registries not mentioned | both updated | a field or a route without its line is closed to a limited token, and the tests fail |

Kept as they were: plain ids with no link to a network, empty means "not recorded", nothing compared with the far end of the cable, no VLANs on a virtual appliance's port.

## Rules

- `AppliancePort.untagged_vlan`: `Optional[Vlan]`. `AppliancePort.tagged_vlans`: `Optional[str]`, nullable, max 1000 characters. Null = not recorded, for both.
- The stored text is canonical: ids 1 to 4094, sorted, no repeats, neighbours joined (`20,21,22` becomes `20-22`), no spaces. An empty text is null. One type, `VlanRanges` in `models.py`, reads and normalizes it for create, update, the group save and the import. A malformed text or a backwards range is a 422 `vlan_ranges_invalid`; an id outside 1 to 4094 is `vlan_out_of_range`, as today.
- `1-4094` is "All VLANs" in the UI, the ones added later included. It is not a flag of its own.
- The same VLAN may be in both fields. The form says so in a neutral line and saves; with "All VLANs" it says nothing, since that is the usual trunk.
- LAG: `PUT …/ports/{port_id}` takes `whole_bond: true`, which writes the VLANs sent on every member in the same transaction (same shape as `remove_uplink`). Without it only that port changes: a script is never refused, and two members may differ. The UI always sends it on a member, and a group selection that holds one member of a LAG includes the others and says so.
- WAN: the SPA shows ids alone on a port with role `wan`, and offers none of the site's VLANs there.
- Unmanaged appliance and cellular port (`LTE` / `5G`): the UI shows no VLAN fields, unless something is recorded, so that it can be cleared. The API does not refuse them and nothing is dropped behind the user.
- Virtual appliance's port: 409 `port_virtual`; an appliance that becomes virtual loses them with speed, media and PoE (`write_placement`).
- `PUT /api/appliances/{id}/ports-vlans`: `port_ids`, `untagged_vlan` (omitted keeps, null clears) and at most one of `tagged_vlans` (sets, null clears), `add_tagged`, `remove_tagged` (more than one: 422). All or nothing, under `_held_appliance`, so adding to a set can't lose a VLAN saved meanwhile. A port of another appliance is a 404, a virtual appliance a 409 `appliance_virtual`.

## Task 1: fields, rule, routes

**Files:** `backend/models.py`, a migration, `backend/api_errors/{validation,appliances}.py`, `backend/routers/{appliances,appliance_overview,_appliance_placement}.py`, `backend/token_limits.py`, `backend/token_writes.py`, `frontend/src/i18n/locales/*/errors.json`; tests `test_port_vlans.py`, `test_migrations_keep_rows.py`, `test_virtual_appliance.py`.

- [ ] Tests, text: `30, 20,20` reads back `20,30`; `20,21,22` reads back `20-22`; `1-4094` stays; `""` is null; `0`, `4095`, `30-20`, `a`, `1-` are 422.
- [ ] Tests, port: a new one reads null and null; an omitted field stays, null clears; the same VLAN in both is saved; an id with no network is saved.
- [ ] Tests, LAG: `whole_bond` writes every member and no other port; without it only one changes; on a port in no LAG it changes that port alone.
- [ ] Tests, group: add keeps what each port has; remove 30 from `20-40` leaves `20-29,31-40`; set replaces; null clears ports that differ; two of the three together are 422; one port of another appliance is 404 with nothing written.
- [ ] Tests, cable: a port on VLAN 10 and a host on a VLAN 20 network save in any order.
- [ ] Tests, virtual: 409 on the port and on the group; becoming virtual clears both.
- [ ] Migration: two nullable columns, nothing filled in. `down_revision` is the head when the branch starts (`b5d8c2f4a917`, #739): check again before the PR.
- [ ] Tokens: `untagged_vlan` and `tagged_vlans` in the `ports` details, in both `_PORT` tables and in the overview's shape; `whole_bond` and `ports-vlans` in `token_writes.py`; both fields in what `virtual` clears.
- [ ] `uv run alembic check`, `uv run python -m api_errors export`, tests.

## Task 2: export and import

**Files:** `backend/routers/transfer.py`, `test_port_vlans.py`.

- [ ] Both keys on every row of `appliance_ports`; a document without them imports as null; the same VLAN in both imports; a bad text is a 422 naming the row, with the workspace unchanged.
- [ ] A document with 48 ports on `1-4094` counts no more rows than one without VLANs, and imports.

## Task 3: the page

**Files:** `frontend/src/api/{schemas,endpoints/appliances}.ts`, `frontend/src/lib/vlans.ts`, `frontend/src/components/appliances/{PortVlans,AppliancePortFormModal,PortInspector,FrontPanel}.tsx`, `frontend/src/pages/ApplianceDetailsPage.tsx`, English catalog.

- [ ] `lib/vlans.ts`: parse and format the text, and `siteVlans(networks, siteId)`, the one place a VLAN gets its name. Two networks of the site on one VLAN give both names; a long description is truncated, not wrapped.
- [ ] The page asks for `["networks"]` always: today it does only while wiring, and the names are needed in the tooltip.
- [ ] Edit port: two fields under a hairline, chips through `ChipInput` (neutral, never the accent), the site's VLANs and "All VLANs" one press away.
- [ ] Inspector and tooltip: ids with names; "Not recorded" when both are null.
- [ ] Group: Untagged says "They differ" and is left alone until changed or cleared; Tagged has Add, Remove, Set, and a line says what Apply will do.
- [ ] All nine catalogs, following the glossary in `frontend/src/i18n/README.md`.

## Task 4: demo, documents, checks

- [ ] Demo, made in the app: untagged only, both, tagged only, "All VLANs", the same VLAN in both, a WAN port with the provider's VLAN, a LAG, not recorded, an id with no network. Then `uv run python -m tests.small_demo`.
- [ ] `llms.txt` (`ports-vlans` too), `CLAUDE.md`, `docs/api.md`; the README screenshots that show it.
- [ ] Whole backend suite, typecheck, build; the page in a browser, light and dark, desktop and phone.
