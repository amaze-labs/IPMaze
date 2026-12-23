# DHCP reservations — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record that an interface on DHCP always gets the same address, and show it apart from a static address and from a dynamic lease.

**Architecture:** `reserved` becomes a fourth value of the closed set `Interface.addressing`. Its rules live in `validate_interface_placement` and the importer; the network read models say which hosts are reserved. In the SPA it is a second choice under DHCP, "Lease".

**Tech Stack:** FastAPI + SQLModel, pytest via `uv`; React 19 + TypeScript + HeroUI 3 + Tailwind 4, react-i18next; Python unittest for the MazeDNS sync.

**Spec:** `docs/superpowers/specs/2026-12-24-dhcp-reservation-design.md` (read it first). Issue: #607.

## Global Constraints

- Branch `feat/dhcp-reservation`; every commit body has `Refs #607`. The PR is opened only when the owner says so.
- No schema migration: `addressing` is already `max_length=8`.
- `dhcp` still forbids an `ip`. `reserved` is only ever explicit, never inferred.
- Everything invented: `10.20.0.0/24`, `ws-01`; nothing from a real network.
- Every UI string in `en`, `it`, `de`, `fr`, `es`, `pt`, following the glossary in `frontend/src/i18n/README.md`. In the UI it is a "DHCP reservation", written whole.
- Error codes: `reserved_requires_network`, `reserved_requires_ip`, `import_reserved_requires_network`, `import_reserved_requires_ip`, all 422.

## Review Focus

1. **A static address in the pool turned into a reservation in the form**: the address typed before is still there after Static → DHCP → Reserved. Task 4.
2. **A new host whose reserved row has no address**: refused before the host is created, not after. Task 4.
3. **A script that clears the `ip` of a reserved interface**: 422, the row unchanged. Task 1.
4. **A reserved address outside the pool, or on a network with none**: accepted, counted once, `used + free + dhcp_free == usable`. Task 2.
5. **A large network, drawn as /24 blocks, and a gateway set onto a reserved address**: the map still draws both. Task 5.

---

### Task 1: The rule

**Files:** `backend/models.py`, `backend/routers/{_ip_validation,interfaces,bonds,transfer}.py`, `backend/api_errors/{networks,transfer}.py`, `frontend/src/i18n/locales/*/errors.json`; tests `backend/tests/test_interface_addressing.py`, `backend/tests/test_bonds.py`.

**Produces:** the value `"reserved"` in `ALLOWED_INTERFACE_ADDRESSING`, and the four error codes.

- [ ] Tests: create with network and ip is 201 and reads back; without a network, without an ip: 422 with the code; the gateway, an address outside the subnet: 422; an address already used, by either side: 409; two reserved interfaces on two addresses coexist; inside the pool, outside it, no pool: 201; it consumes an `IpReservation`.
- [ ] Tests: `PUT {"ip": other}` keeps `reserved`; `PUT {"ip": null}` is 422 `reserved_requires_ip`; a rename keeps it; `reserved` → `dhcp` with `ip: null` and `static` → `reserved` with no `ip` sent are 200.
- [ ] Tests: export and import round trip; import of a reserved row without network or ip is 422; a legacy overlay network with a reserved interface doesn't become a mesh, as with `dhcp`.
- [ ] Tests: a bond whose device is `reserved` keeps it when renamed and when its address changes; taking the address away gives `none`.
- [ ] Run them: they fail. Implement. Run `uv run python -m api_errors export`, translate the four codes. Run them: they pass.
- [ ] Commit `feat: record an interface on a DHCP reservation, with its address`.

### Task 2: The network read models

**Files:** `backend/routers/networks.py`, `backend/tests/test_network_usage.py`.

**Produces:** `NetworkUsage.dhcp_reserved: int` (a part of `hosts`), `AddressRow.addressing: Optional[str]` (host rows only).

- [ ] Tests: one static, one reserved in the pool, one reserved outside, one `dhcp`: `hosts == 3`, `dhcp_reserved == 2`, `dhcp_clients == 1`, and the sum of the spec; the addresses carry `static` / `reserved`, null on the gateway and on a VIP.
- [ ] Fail, implement, pass. Commit `feat: tell DHCP reservations apart on a network's usage and addresses`.

### Task 3: Who publishes an address

**Files:** `backend/routers/inventory.py`, `backend/tests/test_inventory.py`, `integrations/mazedns/{mazedns_sync/mapping.py,tests/test_mapping.py,README.md}`, `integrations/CLAUDE.md`, `frontend/CLAUDE.md`, `docs/api.md`.

- [ ] Tests, both sides: a host with `dhcp` first and `reserved` second is published by the reserved address; the order between `static` and `reserved` is the host's own.
- [ ] Fail, implement (`addressing in ("static", "reserved")`), pass. Update the texts that say "first static address". Commit `feat: publish DHCP reservations in the inventories and MazeDNS`.

### Task 4: The forms

**Files:** `frontend/src/api/schemas.ts`, `components/interfaces/{InterfaceFormModal,LeaseHint}.tsx`, `components/hosts/HostFormModal.tsx`, `components/networks/IpHint.tsx`, i18n `hosts`, `validation`.

**Produces:** `AddressingSchema` with `"reserved"`; `hasOwnIp(a: Addressing): boolean` in `schemas.ts` (`static` or `reserved`); `IpHintSelf.reserved?: boolean`; keys `ifaceForm.lease.{label,dynamic.label,dynamic.hint,reserved.label,reserved.hint}`, `ifaceForm.reservedNeedsIp`, `hostForm.reservedNeedsIp`.

- [ ] Mode shows Static / DHCP / No address, DHCP active for both `dhcp` and `reserved`; Lease under it. The IP is required and editable for Reserved, never filled in with the next free one; the last address typed on this network comes back.
- [ ] A new host's row with a missing address stops the save before any request.
- [ ] `IpHint` never mentions the pool for a reserved address.
- [ ] `npm run typecheck`. Commit `feat: choose a dynamic or reserved DHCP lease in the interface forms`.

### Task 5: The network and host pages

**Files:** `components/networks/split/{AddressTable,AddressMap,UtilizationCard}.tsx`, `components/hosts/parts/HostInterfaceCells.tsx`, `styles`, i18n `networks`, `hosts`.

- [ ] A `reserved-split` fill: the host-green triangle over the cell's own pool or free colour, both themes. Legend, readout, "+ DHCP" chip, usage segment, Addressing column, table note, as in the spec.
- [ ] `npm run typecheck && npm run build`. Commit `feat: show DHCP reservations on the network and host pages`.

### Task 6: Demo, documents, checks

**Files:** `docs/demo-workspace.json`, `backend/{llms.txt,openapi_examples.py}`, `CLAUDE.md`, `docs/images/` if one shows it.

- [ ] Two demo reservations, one in the pool and one outside, made through the app as rule 5 says; `test_demo_workspace.py` passes.
- [ ] The addressing rule in `CLAUDE.md` and `llms.txt`.
- [ ] Whole backend suite, MazeDNS tests, typecheck, build; the pages in a browser, light and dark, desktop and phone.
- [ ] A fresh review of the branch; fixes. Commit, push.
