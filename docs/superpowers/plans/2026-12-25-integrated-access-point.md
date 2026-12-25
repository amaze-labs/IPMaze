# Router with an integrated access point: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a router can be marked as having an integrated access point, then broadcasts Wi-Fis, takes clients and is drawn with its radio.

**Architecture:** one boolean, `NetworkAppliance.integrated_ap`; the kind stays `router`. One predicate, `broadcasts()`, in the backend and its twin in the SPA, replaces `kind == "ap"` only where the question is about the radio. The panel's radio icon is one component, used by routers and access points.

**Tech stack:** FastAPI, SQLModel, Alembic (SQLite batch mode), React 19, TypeScript, HeroUI 3, Tailwind 4, Excalidraw drawings.

**Spec:** `docs/superpowers/specs/2026-12-25-integrated-access-point-design.md`

## Global constraints

- `integrated_ap`: routers only, never virtual, false by default; omitted on an update it is kept. Judged on the row the save would leave.
- `kind == "ap"` stays for: port 0, the appliance's own `poe_needed`, the empty panel, having a wireless uplink.
- With the option off, a router's API answers (but for the new field) and its pages are what they are today.
- Every error goes through `backend/api_errors/`; its text also in the six `errors.json`. No literal UI text: `en`, `it`, `de`, `fr`, `es`, `pt`.
- Never the word "mesh" for a wireless uplink. Only invented data, in tests and in the demo.
- Commits reference `Refs #630`.

## Review focus

1. One save that turns Virtual off and the radio on, and the reverse: accepted (Task 1).
2. A save of a router with a radio that names neither `integrated_ap` nor `wifi_ids` (a rename from a script): both kept (Task 1).
3. Turning the radio off while clients only roam on its SSID: accepted, the clients stay on the Wi-Fi (Task 1).
4. A router with a radio and no cable at all: still drawn once in Cabling, with its clients (Task 4).
5. An export made before this change: imports, every router with `integrated_ap` false (Task 2).

---

### Task 1: the field and its rules

**Files:** modify `backend/models.py` (NetworkApplianceBase, Update, `validate_virtual` neighbourhood), `backend/routers/appliances.py` (create ~463, update ~566-670), `backend/routers/_iface_wifi.py:238`, `backend/routers/host_overview.py:225`, `backend/routers/appliance_overview.py`, `backend/api_errors/{appliances,validation}.py`, `frontend/src/i18n/locales/*/errors.json`; create the Alembic migration and `backend/tests/test_integrated_ap.py`.

**Interfaces, produced:**
- `NetworkAppliance.integrated_ap: bool`, NOT NULL, server default `"0"`; in create, update (`Optional`, `schema_doc.NOT_NULL`), read and the overview.
- `models.broadcasts(appliance) -> bool` (`kind == "ap" or integrated_ap`), and `models.broadcasting()`, the same as a SQL clause on `NetworkAppliance`.
- `models.validate_integrated_ap(kind: str, integrated_ap: bool, virtual: bool) -> None`.
- Errors: `integrated_ap_router_only` (422, "Only a router can have an integrated access point"), `integrated_ap_virtual` (422, "A virtual router has no integrated access point"). `wifi_ap_only` becomes "Only an access point, or a router with an integrated one, can broadcast Wi-Fi"; `wifi_ap_not_ap` "Only an access point, or a router with an integrated one, carries a Wi-Fi".

- [ ] **Step 1: write the failing tests** in `test_integrated_ap.py`, with the `api` fixtures of `test_interface_wifi.py`:
  - `test_a_router_with_it_broadcasts_and_takes_clients`: create with `integrated_ap: true, wifi_ids: [w]` is 201; an interface joins it by name; the appliance overview has the Wi-Fi and the client with `pinned: true`, the host overview names it in `interfaces[].wifi.aps`, the Wi-Fi overview in its access points; its ports hold no port 0.
  - `test_routers_only`: `switch` and `ap` with it, on create and on update, 422 `integrated_ap_router_only`.
  - `test_never_with_virtual`: both true on create; each one added to the other on update: 422 `integrated_ap_virtual`.
  - `test_one_save_swaps_it_with_virtual`: `{virtual: false, integrated_ap: true}` and `{integrated_ap: false, virtual: true}`: 200.
  - `test_an_edit_that_does_not_name_it_keeps_it`: PUT `{model}` keeps `integrated_ap` and `wifi_ids`.
  - `test_without_it_a_router_broadcasts_nothing`: `wifi_ids` on a plain router, or with `integrated_ap: false` in the same save: 422 `wifi_ap_only`.
  - `test_turning_it_off_removes_its_wifis`: `wifi_ids == []` after; a roaming client keeps its `wifi_id`.
  - `test_not_turned_off_under_a_client_that_joins_it`: 409 `ap_clients_pinned_wifi`, and nothing changed.
  - `test_it_keeps_the_rules_of_a_router`: `poe_needed` and `wireless_uplink_id` on it 422 as today, a WAN port with a line works.
- [ ] **Step 2:** `cd backend && uv run pytest tests/test_integrated_ap.py -q`: all fail.
- [ ] **Step 3: implement.** Turning it off goes through the block that replaces the Wi-Fi set, as an empty set, so the check on joined clients is the one that exists. Judge the merged row once, before anything is written.
- [ ] **Step 4: migration**, autogenerated on a scratch database, reviewed, with a downgrade; `uv run alembic check` clean.
- [ ] **Step 5:** `uv run pytest -q`: all pass. Commit `feat: record a router with an integrated access point`.

### Task 2: wireless uplink to a router, export and import

**Files:** modify `backend/routers/_wireless_uplink.py`, `backend/routers/appliances.py` (`_hold_appliance`, update), `backend/routers/transfer.py` (~2224, 2242, 2551, the appliance row in and out), `backend/api_errors/`; test `test_integrated_ap.py`, `test_wireless_uplink.py`, `test_concurrent_writes.py`.

**Interfaces:** consumes `broadcasts`, `validate_integrated_ap`. Produces error `integrated_ap_has_uplinks` (409, "{count} access points are uplinked to this router over the air: move them first", singular handled like `ap_clients_pinned_wifi`).

- [ ] **Step 1: failing tests**
  - `test_an_access_point_goes_through_the_router`: ap-1 uplinked to the router, ap-2 to ap-1. ap-2's `wireless_path` is `["ap-1", "gw"]`, `wireless_path_peer` null, the router's `wireless_aps` lists ap-1 with ap-2 behind it, `/api/topology` has both `wireless` edges.
  - `test_not_to_a_router_without_it`: 422 `wireless_uplink_ap_only`.
  - `test_not_turned_off_under_an_uplink`: 409 `integrated_ap_has_uplinks`.
  - Concurrent: an uplink being saved (edit and create) while the radio is turned off: never both.
  - `test_a_backup_brings_it_back`: export, import into an empty scope, export again: the same, the uplink and the joined client included.
  - `test_a_document_without_the_field_still_imports`: false.
  - Import refuses, 422 and nothing written: it on a switch, on a virtual router, Wi-Fis on a plain router, a client or an uplink on a plain router.
- [ ] **Step 2:** run them: they fail.
- [ ] **Step 3: implement.** The upstream router is locked after the access points and read again, on create too; the loop check needs no change, since a router has no uplink of its own.
- [ ] **Step 4:** `uv run pytest -q` passes. Commit `feat: uplink an access point to a router over the air`.

### Task 3: form, cards, front panel, detail page, dialogs

**Files:** modify `frontend/src/api/schemas.ts`, `lib/appliances.ts`, `components/appliances/{ApplianceFormModal,ApplianceCard,FrontPanel,PortInspector,ConnectPortModal,parts}.tsx`, `components/bonds/ConnectInterfaceModal.tsx`, `pages/{ApplianceDetailsPage,AppliancesPage}.tsx`, the six `appliances.json`; create `components/appliances/RadioBadge.tsx`.

**Interfaces, produced:** `broadcasts(a: Pick<ApplianceOverview, "kind" | "integrated_ap">): boolean` in `lib/appliances.ts`; `<RadioBadge appliance size="sm" | "lg" selected? onSelect? />`.

The look was approved on a prototype: the measures below, with the app's tokens.

- [ ] **Step 1: schema and predicate**; replace `kind === "ap"` with it in `ConnectInterfaceModal:143`, `ConnectPortModal:140` and the radio parts of the detail page (count, sentence, Broadcasts, Wi-Fi clients, uplinks behind it). The Uplink section stays for `kind === "ap"`.
- [ ] **Step 2: form.** ModalSection "Integrated access point", routers only, with the Wi-Fi picker the access point's form uses. It and Virtual disable each other with a sentence saying why. Changing the type in a new appliance drops it. Off sends `integrated_ap: false` and no `wifi_ids`.
- [ ] **Step 3: badge.** 30 px (`lg`) and 18 px (`sm`) circle, orange border and tint over an opaque ground, centred on the panel's top right corner. The panel's right padding grows so no port goes under it. `lg` is a button when `onSelect` is given, `aria-pressed`, visible focus, name "Wi-Fi: home-wifi (3 clients), …"; `sm` is decorative, since the card lists the SSIDs. A horizontally scrolling panel must not clip it or scroll it away.
- [ ] **Step 4: inspector and legend.** The radio is a selection of its own beside the ports: title, each SSID with its count, "Edit Wi-Fis" for who can write. "radio" in the legend.
- [ ] **Step 5: card and list.** Chips Router and AP, SSIDs, small badge. The AP filter and its count use `broadcasts`; the sort doesn't change. An access point with only its uplink keeps no panel.
- [ ] **Step 6:** `npm run typecheck && npm run build` pass. In the browser, light and dark, 1440 and 390 px: router on, off and virtual, access point with ports and without, a 48-port panel; keyboard reaches the badge; no console error, no sideways scroll.
- [ ] **Step 7:** commit `feat: show the radio on routers and access points`.

### Task 4: Infrastructure drawings

**Files:** modify `frontend/src/lib/infra/{cabling,logical,path}.ts`, and the Sheet view if it reads the kind.

- [ ] **Step 1: Cabling.** `siteAps` uses `broadcasts`. Line 210 keeps `kind !== "ap"`. A router's box holds the dashed Wi-Fi box like an access point's, its uplinked access points hang off it. One with no cable is drawn once, with its clients.
- [ ] **Step 2: Logical.** The circled radio mark at the top right of the router's disc and its SSIDs under the name, after the address; the label's width counts them.
- [ ] **Step 3: Path.** A wireless client's hop is the router itself, one box: never the router twice, never a wire from it to itself. The same through an access point uplinked to it.
- [ ] **Step 4: check** in the browser, with one site for each: clients that join by name, that roam between the router and an access point, a router with no cable, an access point uplinked to it. No text over a line or a box. Sites with no such router are drawn exactly as before.
- [ ] **Step 5:** typecheck and build pass. Commit `feat: draw a router's own Wi-Fi in the Infrastructure views`.

### Task 5: demo, documentation

**Files:** `docs/demo-workspace.json`, `backend/tests/test_demo_workspace.py`, `docs/images/`, `docs/api.md`, `backend/llms.txt`, `CLAUDE.md`, `frontend/CLAUDE.md`, the #580 design.

- [ ] **Step 1: failing test** `test_a_router_with_an_integrated_access_point`: the demo has one, with a client that joins it by name, one that roams on its Wi-Fi, and an access point uplinked to it over the air.
- [ ] **Step 2: demo**, by CLAUDE.md rule 5: import into an empty workspace of an account `demo`, add the case in the app, export, replace the file. Existing rows unchanged: check with a diff by `_ref` and name.
- [ ] **Step 3: screenshots** in `docs/images/` retaken at 1440×900 from the demo, only those the change shows on.
- [ ] **Step 4: documentation.** `llms.txt` and `docs/api.md`: the field, its rules, its errors. `CLAUDE.md`, domain model: one bullet, and the wireless uplink one corrected. In the #580 design, the non-goal about routers points to this one.
- [ ] **Step 5:** `uv run pytest -q`, `uv run alembic check`, `npm run typecheck && npm run build`. Commits `docs: …`.
