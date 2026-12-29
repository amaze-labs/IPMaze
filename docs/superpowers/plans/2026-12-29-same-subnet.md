# The same subnet in two places: implementation plan

**Goal:** a subnet is unique in its place, no longer in the whole workspace (#724).

**Spec:** `docs/superpowers/specs/2026-12-29-same-subnet-design.md`. Read it first.

## Global constraints

- Branch `feat/same-subnet`. Commits `type: subject`, `Refs #724`, no co-author line.
- Only invented data; no provider named. UI text in the catalogs, in all nine languages.
- Lock order: workspace, Wi-Fis, sites, networks. SQLite and PostgreSQL.

## Names

| Where | Name |
|---|---|
| `backend/routers/_subnet_place.py` | `refuse_subnet_twice(session, networks)`: flushes, 409 `subnet_exists` (`subnet`) when another site network has the same subnet, site and `cloud_network_id`. The caller holds the site |
| `backend/routers/overlay_sites.py` | `site_nets`: only the subnets one network has |
| `frontend/src/lib/networks.ts` | `repeatedSubnets(networks) -> Set<string>` |
| `frontend/src/lib/useSubnetLabel.ts` | `useSubnetLabel() -> (network) => string or undefined`: the place, only when the subnet is repeated |
| `frontend/src/lib/ipSearch.ts` | `findOwningNetworks(ip, networks) -> Network[]`: longest prefix in each place |
| `frontend/src/lib/siteSearch.ts` | `findSitesForIp(...) -> SiteIpHit[]` |

## Tasks

1. **The rule.** Tests first (`backend/tests/test_subnet_place.py`): every row of the spec's table, in Personal and in a workspace, on create, update of each field, and from the virtual network's side; a swap in one save; a legacy duplicate renamed; a deleted virtual network. Then the helper, `networks.py`, `set_cloud_subnets`, the model without the index, the migration. Concurrent writes: Personal too.
2. **Import and conversion.** Same rule on the document, export and import round trip with repeated subnets, `tenant_duplicate_subnets` and its scan removed.
3. **Lookups by subnet.** `overlay_sites.py`, `_public_address_rows.py`, topology, each with a test holding two networks of the same subnet at one site.
4. **SPA.** Search, the label where a subnet stands alone, the supernets of a site, the mesh dialog's chips; `subnet_exists` reworded in nine languages.
5. **Demo and docs.** One repeated subnet through the app, small demo cut again, `CLAUDE.md`, `llms.txt`, `docs/api.md`.
6. **Checks.** Full suite, `alembic check`, down and up with and without duplicates, PostgreSQL 17, typecheck, build, browser walk-through. Then the diff is shown before the PR.
