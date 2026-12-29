# Cloud components: implementation plan

**Goal:** record and draw what the provider runs at a cloud site (#717).

**Spec:** `docs/superpowers/specs/2026-12-29-cloud-appliances-design.md`. Read it first: this plan only adds the names and the order.

## Global constraints

- Branch `feat/cloud-appliances`. Commits `type: subject` with `Refs #717` in the body, no co-author line. Nobody but the coordinator pushes.
- No provider's name in the code; nothing branches on a provider. Only invented data (`10.60.0.0/16`, `203.0.113.0/24`).
- One additive migration, valid on SQLite and PostgreSQL. An API call, an export or a page that worked before works the same.
- Nothing is dropped behind the user: a change that would leave something wrong is a 409 that says what to undo.
- UI text only in the i18n catalogs, in all six languages.

## Names

| Where | Name |
|---|---|
| `models.py` | `CLOUD_APPLIANCE_KINDS = {"vnet", "igw", "natgw", "vpngw", "lb"}`, `BOX_APPLIANCE_KINDS = {"router", "switch", "ap"}`, `ALLOWED_APPLIANCE_KINDS` = both; `is_cloud_kind(kind) -> bool` |
| `NetworkAppliance` | `ranges` (JSON list of IPv4 subnets, NULL unless `vnet`), `cloud_network_id` (FK same table, SET NULL) |
| `Site` | `region`, `zone` (text, NULL = not recorded, blank stored as NULL, `NAME_MAX`), also in create, update, read and export |
| `Network` | `cloud_network_id` (FK appliance, SET NULL; the `vnet` it is in, chosen, never derived), `way_out_id` (FK appliance, SET NULL), `no_way_out` (bool, default false) |
| `PublicAddress` | `appliance_id` (FK appliance, SET NULL), in the one-holder CHECK |
| Appliance create / update | `ranges` (optional), `subnet_ids` (a `vnet`'s, set, omitted or null keeps), `cloud_network_id`, `public_addresses` (set, omitted or null keeps), `way_out_network_ids` (same) |
| Appliance overview | `ranges`, `cloud_network` `{id, name}`, `subnets` (a `vnet`'s), `way_out_of` (a gateway's), `public_addresses`, `tunnels` (sites whose VPN ends on it) |
| Site overview, each network | `cloud_network` `{id, name}`, `way_out` `{id, name, kind}`, `no_way_out` |
| Export | `ranges`, `cloud_network_ref`; `way_out_ref`, `no_way_out`; `appliance_ref` on a public address |
| Rules, one module | `backend/routers/_cloud.py`: shared by the appliance, network, site and import routes |
| SPA, where a region is | `frontend/src/lib/cloudRegions.ts`: `CLOUD_REGIONS` (code, city, lat, lon), `regionPlaces(region) -> places` (none, one, or several when the code is ambiguous). `sitePosition(site)` in `lib/siteFormat.ts` stays the one rule: it returns `{lat, lon, estimated, place}` or null |
| SPA rules, one module | `frontend/src/lib/cloud.ts`: `isCloudKind`, `cloudNetworkOf(network, appliances)`, `wayOutOf(network, appliances)` |

Error codes: `cloud_site_required` 422, `site_cloud_in_use` 409, `appliance_kind_cloud` 409, `appliance_cloud_field` 422 (a field its kind can't have, named), `appliance_cloud_port` 409 (port, bond, cable), `cloud_subnet_outside` 422 (a subnet outside the ranges of its `vnet`), `cloud_network_invalid` 422 (not a `vnet`, or of another site), `way_out_invalid` 422 (wrong kind or site), `way_out_other_network` 422, `way_out_both` 422, `cloud_component_in_use` 409 (it changes site while a component or a subnet names it).

## Tasks, one writer at a time

### 1. Backend

- [ ] Migration, models, `_cloud.py`, routes, overviews, topology, search, export and import.
- [ ] `Site.region` and `Site.zone`, in the same migration: create, update, read, export, import, the token catalog (kind `location`, closed for a token limited before), `llms.txt` (the coordinates are always exact, the estimate is the app's), `tests/test_site_position.py`: each alone, both, cleared, blank, kept when `cloud` goes off, there and back through export, a document without them.
- [ ] Every place that reads "not an access point" or "not a switch" as "a router" is checked against the five new kinds (list: `rg "\.kind" backend`).
- [ ] Token limits: catalog, writes, answers. A token limited before this change doesn't get the new fields.
- [ ] `backend/llms.txt`, the domain bullet in `CLAUDE.md`, `docs/api.md` where it lists what a token can be given.
- [ ] `tests/test_cloud_components.py`: each code above; every kind created, read, exported and imported again; the import of a document without the new keys; two virtual networks with a range in common; a subnet in none; a public address moved from a machine to a NAT gateway and back; a component deleted while its address stays at the site; the scope of another user or workspace on every new id; a tunnel matched by a VPN's address; a limited token on every new field.
- [ ] The demo gets its examples in task 4: until then only `test_demo_workspace.py` may fail.

### 2. Pages and forms

- [ ] `api/schemas.ts`, `lib/cloud.ts`, kind names and icons.
- [ ] Appliance form: at a cloud site the type tiles, only the fields of the type, subnets that go out through it. Elsewhere unchanged.
- [ ] Site form as in section 7 of the spec, with `Segmented` for the choice; at 390 px the features are one column.
- [ ] `lib/cloudRegions.ts`: every row checked against the provider's own documentation, codes used twice included. `sitePosition` gives the estimate only for a cloud site with no coordinates; every reader of it goes through it, `HomePage.tsx` too (it reads `s.latitude` itself today), and says when it is estimated: Home map, site card, detail header, Location section, the site pickers.
- [ ] Internet speed as in section 8 of the spec: `SiteFactTiles`, `SiteBandwidthSection`, `SiteCard` (`linkLine` in `lib/siteFormat.ts`), and the agent's intro in the site form. One function, `measuredFrom(site, overview)` in `lib/cloud.ts`, answers a machine, a gateway or null. The IP belongs to the measurement when `public_ip_updated_at` equals the speedtest's `measured_at`: the agent's report writes both with one clock reading.
- [ ] Network form: way out, only at a cloud site.
- [ ] Site page: the five sections of the spec, in the render's order. Component page without ports and panel. Appliances list and filters. Token window: the new fields.
- [ ] `npm run typecheck`, `npm run build`, the page seen at 1440 and 390 px.

### 3. Infrastructure

- [ ] Logical for a cloud site as in the render, with the mesh line that ends on the routing machine, and a cloud site next to physical ones.
- [ ] Cabling: the message with "Open Logical"; with all sites, those with hardware only.
- [ ] Path: machine, subnet, way out, Internet. Sheet: the components. `routerOf`: the virtual network, after the recorded owners of the gateway address.

### 4. Documentation and demo

- [ ] The demo through the app: all five kinds, the three ways out, an address on each kind that has one, a machine at the cloud site routing for the mesh. Then the small demo.
- [ ] The demo also gets a region and a zone on Cloud EU, matching its coordinates, and a second cloud site with a region only, placed by the estimate.
- [ ] `integrations/speedtest/README.md`: what it measures at a cloud site, one agent for each.
- [ ] Guides, and the screenshots that change.

### 5. Final review, read-only

## Review focus

- A site with `cloud` on and no component, as all are today: same page as before, plus the empty "Cloud network" card.
- A machine with a public address in a subnet with no way out recorded: shown, never called wrong.
- A router and components at the same cloud site: `routerOf` keeps answering with the recorded owner first.
- A mesh and a provider's VPN to the same site: two links, neither hidden.
- A site with coordinates and a region that is elsewhere: the coordinates win, nothing is corrected.
- `eu-west-1` typed and saved without choosing a city: saved as typed, no position, the form says why.
- A limited token that doesn't read the coordinates or the region: the token preview and the pages never show an estimate that gives the place away.
- A speedtest at a cloud site, then a newer reported IP from `PUT …/public-ip`: no machine is named.
- An older client that updates an appliance or a network without the new fields: they stay.
