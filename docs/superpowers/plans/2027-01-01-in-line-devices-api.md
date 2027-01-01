# In-line Devices: API and the rest — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** steps 4–7 of the design: the in-line devices stored, served, drawn and editable, with a demo, documentation and nine languages.

**Architecture:** two tables (`in_line_device`, `in_line_step`) beside the cables, which don't change. One module, `routers/_in_line.py`, holds every rule and the one reader of paths; the overviews, the topology and the export call it. The pages of `2026-12-31-in-line-devices-web.md` get their route once the API answers.

**Tech Stack:** FastAPI, SQLModel, Alembic; React 19, TanStack Query, HeroUI 3.

**Spec:** `docs/superpowers/specs/2026-12-31-in-line-devices-design.md`

## Global Constraints

- Everything stays on `feat/in-line-devices`; nothing of the web app reaches `main` before the API works. Commits `Refs #749`; the last PR closes #749, #640, #651 and #653.
- `positions` 1 to 144; at most 16 steps in a path; a device once on a path; one cable per position.
- A modem or an ONT only on a line, an injector only on a cable. `poe_standard` only on an injector.
- A path is read and written as seen from the end in the request.
- Every error is a registry entry (`api_errors/in_line.py`), every request list has a `max_length`, a growing list of ids goes through `ids_in`.
- A hidden step (#742) says only that it is there.
- Invented data only.

## Review Focus

- A host link stored the other way round: the path written from either interface reads in order from both (Task 2).
- A save of the same path, or one that only reorders it: no 409 against itself (Task 2).
- An access point behind two injectors, and one whose injector has no standard recorded (Task 3).
- An import whose cable is dropped with a warning: its path goes with it and frees nothing else (Task 5).
- A device of the page's site taken to 1 position while position 1 is in use: the step stays and loses its number (Task 2).

---

### Task 1: Tables

**Files:** `backend/models.py`, `backend/alembic/versions/20270101_*_in_line_devices_749.py`, `backend/site_reach.py`, `backend/site_rows.py`, `backend/tests/site_reach_reference.py`, `backend/routers/counts.py`, `backend/routers/workspace.py`

**Produces:** `IN_LINE_KINDS`, `LINE_ONLY_KINDS = {"modem", "ont"}`, `CABLE_ONLY_KINDS = {"poe_injector"}`, `IN_LINE_POSITIONS_MAX = 144`, `PATH_MAX = 16`; `InLineDevice` (in `OWNED_MODELS`), `InLineStep(device_id, position, appliance_link_id, host_link_id, uplink_id, step)`; `InLineDeviceCreate / Update / Read`, `PathStepIn(device_id, position | None)`, `PathStep(device_id, name, kind, position)`.

- [x] Models, with the unique name per scope as on `network_appliance`, and the CHECK on the one cable of a step (`positions` and `kind` are checked by the API and the import, like every closed set)
- [x] Migration; on PostgreSQL the triggers of the pages' one (#639), for `in_line_device`: a converted workspace, a deleted account
- [x] `KINDS`: a device is at its site; a step goes with its device (`of="device_id"`) and touches its device and its cable. `WAYS`: from the site to its devices. The same in the reference rules
- [x] `in_line_devices` in `GET /api/counts`; the device in convert-to-tenant / -personal
- [x] `alembic check` clean; `test_site_reach*.py`, `test_counts.py`, `test_migrations_keep_rows.py` pass; commit

### Task 2: Rules and routes

**Files:** create `backend/routers/_in_line.py`, `backend/routers/in_line_devices.py`, `backend/api_errors/in_line.py`, `backend/tests/test_in_line.py`; modify `routers/appliances.py`, `routers/host_links.py`, `routers/interfaces.py`, `routers/_public_addresses.py`, `main.py`

**Produces:**
- `set_path(session, ctx, cable: ApplianceLink | HostLink | Uplink, path: list[PathStepIn], *, turned: bool) -> None`: holds the devices by id, then checks, then writes only what changes
- `load_paths(session, cables) -> dict[UUID, list[PathStep]]`: in stored order, by the cable's id; a hidden device's step has its id and nothing else, and `site_answers.py` takes the id away
- `PUT /api/appliances/{appliance_id}/ports/{port_id}/link/path`, `PUT /api/interfaces/{interface_id}/link/path`, body and answer `{path}`; `path` on the two connects and on a line's PUT

- [x] Tests first: the four rules on kinds, position required / refused / out of range, taken (409 naming the device and the position), device twice, 17 steps, device of another workspace (404), turned paths for both kinds of cable and for a line, same path saved twice, reorder, empty list, null on a line keeps it, disconnect and delete of a port free the positions, delete of a device leaves the cable
- [x] Device rules: name taken, site or kind changed in use, `positions` below the highest in use, `poe_standard` on another kind, a port that becomes cellular while its line has a path
- [x] `test_concurrent_writes.py`: two cables to one position; a path and a device that shrinks
- [x] Implement; the whole suite but the tables of Tasks 3–5 passes; commit

### Task 3: Reads

**Files:** `routers/appliance_overview.py`, `host_overview.py`, `site_overview.py`, `topology.py`, `_poe.py`, `in_line_devices.py`, tests beside each

**Produces:** `path` on `OverviewPort`, `OverviewInterface`, `UplinkRead`, `SiteUplink` and the topology's cable edges; `poe_injector: {id, name, poe_standard} | null` on the end that takes PoE; `supply(path) -> Injector | None | UNKNOWN` in `_poe.py`; `GET /api/in-line-devices/overview?device_id=` with `used` and `passes[]` (`position, a, b, uplink, path, powers`).

- [x] Tests: nearest injector wins from each end; no standard recorded is `powered`; the far port's `poe_out` is null; a hidden step before any injector makes the state null (not known); a host-to-host cable through an injector powers the end that needs it
- [x] Implement; `test_ids_in.py` and the query-count tests pass; commit

### Task 4: Who sees and writes what

**Files:** `site_answers.py` (`SAID_WITH["device_id"]`), `site_routes.py`, `token_limits.py`, `token_writes.py`, their tests

- [x] Area `in_line`: names `name`; notes `description`; ids `model`; details `kind positions poe_standard`; links `site_id`. A cable's path needs `ports.links` and the area, a line's the line's property and the area; `used` and `passes` need both. The PoE state needs the injector's standard too
- [x] Writing a path needs to read the area (it replaces the set); deleting a device needs the cables and the lines too
- [x] Sites: a step at a hidden site keeps its place and says nothing; a position taken by a hidden cable is in `used` with no pass; a limited member can't take the device off a cable of another site
- [x] `test_token_limits.py`, `test_token_writes.py`, `test_site_*.py`, `test_authorization_matrix.py` pass; commit

### Task 5: Export, import, links, demo

**Files:** `routers/transfer.py`, `routers/_import_document.py`, `page_links.py`, `openapi_examples.py`, `llms.txt`, `docs/demo-workspace.json`, `docs/demo-workspace-small.json`, tests

- [x] `in_line_devices` (`_ref` `il_N`, `site_ref`), `path: [{device_ref, position}]` on `appliance_links`, `host_links`, `uplinks`; a host link the import turns round turns its path
- [x] `ipmaze:in-line-device/<id>`
- [x] The demo, through the app: each kind once, a panel of 24 with several cables, a socket after it, an injector before an access point with and without a standard, a modem and an ONT on a line, a host-to-host cable with a path; then the small copy
- [x] The whole backend suite and the API contract pass; commit

### Task 6: The pages get their route

**Files:** `frontend/src/api/schemas.ts` (`device_id` in a step, nullable fields), `lib/inLine.ts`, `lib/infra/cabling.ts`, `App.tsx`, `Sidebar.tsx`, `vite.config.ts` (`SPA_ROUTES`), `lib/offlinePrefetch.ts`, `scripts/check-offline-fill.mjs`, global search, `MentionsSection`, `lib/pageLinks.ts`, `lib/counts.ts`, the token limits texts

- [ ] Walk through in the browser against the real API: list, form, page, search, offline copy, a viewer; commit

### Task 7: Connect, ports, interfaces

- [x] "Passes through" in the connect dialogs, "Edit path" on a cable, the path under "Connected to" and next to each device in the lists, the injector in the PoE texts, "Take off the cable" in a position; each against the frames on the canvas
- [x] Cabling drawn from the demo's real paths, light and dark; commit

### Task 8: Internet lines

- [x] The path in the line's form and panel; a modem shown instead of "no cable to the modem recorded"; the drawing's line tags from real data; commit

### Task 9: Finish

- [ ] `docs/`, `README.md` where it lists what is recorded, `CLAUDE.md` domain model, `frontend/CLAUDE.md`, the nine languages (`i18n-coverage`), the README screenshots the demo changes
- [ ] Every item of the design's "Done when" tried on the built image; then the pull request
