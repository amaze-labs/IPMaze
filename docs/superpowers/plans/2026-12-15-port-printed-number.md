# A port's place and its printed number — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ports carry the number printed on the device apart from their place on the front panel. The layout editor counts blocks in ports, numbers them per block, and arranges ports by dragging: on a port = swap, beside a port = insert, on an empty place = move.

**Architecture:** `AppliancePort.number` stays the place. A nullable, per-appliance-unique `printed_number` is added and copied from `number` by the migration, so nothing changes visually. The backend computes `unnumbered_index` for the name fallback. In the SPA, the layout editor moves from number ranges to a pure slot-based draft module (`lib/panelDraft.ts`). It is turned back into the existing panel-save payload, plus `printed_numbers`.

**Tech Stack:** FastAPI + SQLModel + Alembic (batch mode), pytest via `uv`. React 19 + TypeScript + HeroUI 3 + Tailwind 4, react-i18next, native HTML5 drag events.

**Spec:** `docs/superpowers/specs/2026-12-15-port-printed-number-design.md` (read it first; every task argues from it). Issue: #519.

## Global Constraints

- Worktree `~/ghq/github.com/amaze-labs/IPMaze-port-insert`, branch `feat/port-drag-insert`. Never push.
- Conventional commits; every commit references `#519` in its body (`Refs #519`), the LAST commit ends with `Closes #519`. **No `Co-authored-by` or any attribution trailer** (the owner's rule overrides the repo's rule 1).
- `feat:` only for what a user can now do or see; tests-only `test:`, docs-only `docs:`.
- Nothing from a real network in code, tests, fixtures, commits: invented names only (`sw-core`, `rtr-a`, `site-a`).
- Every UI string through i18next: English key in `frontend/src/i18n/locales/en/<ns>.json`, the same key in `it`, `de`, `fr`, `es`, `pt` (a changed English sentence gets its translations changed too). Plurals `_one`/`_other`, no literal UI text.
- No hardcoded hex in components; accent text is `text-link`; insert indicator colour `bg-link` (`--color-link`).
- `printed_number`: integer `0..65535` or null; unique per appliance among non-null values; error code `port_printed_number_taken` (409, message `"Another port of this appliance is already number {printed_number}"`).
- An AP's intrinsic uplink (kind `ap`, `number` 0, role `uplink`) has `printed_number` NULL, is never in a block, never dragged, never renumbered.
- Backend checks: `cd backend && uv run pytest -q` and `uv run alembic check`. Frontend checks: `cd frontend && npm ci` (first time) then `npm run typecheck` and `npm run build`.

## Review Focus

1. **An existing appliance opened and saved with no change** (holes, numbering from 0, gaps such as 1–24 + 49–52, blocks typed out of order): the save sends no `port_numbers`, no printed number changes, and the panel looks identical. Pinned in Task 6 (`noop save` check) and Task 7 (walk-through step).
2. **Ports outside every saved block** (only the API makes them): the editor opens them in a trailing block, and saving deletes nothing. Pinned in Task 6 (`outside ports` check).
3. **A From N that collides with another block's numbers**: the status line names the duplicate and Save is disabled, so the server's 409 is never the first signal. Pinned in Task 6 (`printedProblem`) and Task 7 (walk-through step).
4. **Renumbering that swaps printed numbers between existing ports in one save** (From 2 on a block that was From 1, with another block at 1): no unique-constraint failure halfway. Pinned in Task 2 (`test_printed_numbers_shift_through_each_other`).
5. **AP editor**: place 0 is never reassigned, the uplink cell can't be dragged or dropped on, and new places start at 1. Pinned in Task 6 (`ap walk` check) and Task 8 (walk-through step).

---

### Task 1: `printed_number` on a port (model, migration, port API)

**Files:**
- Modify: `backend/models.py` — `AppliancePortBase` (~2827), `AppliancePort.__table_args__` (~2840), `AppliancePortUpdate` (~2894)
- Modify: `backend/api_errors/appliances.py` (next to `port_number_taken`, ~25)
- Modify: `backend/routers/appliances.py` — `_default_port` (~199), `create_port` (~490), `update_port` (~532)
- Modify: `backend/appliance_maintenance.py` — `intrinsic_uplink_values` (~25): explicit `"printed_number": None`
- Create: `backend/alembic/versions/20261215_<HHMM>_<rev>_port_printed_number_519.py` (down_revision `68f436f3ea22`)
- Create: `backend/tests/test_port_printed_number.py`
- Modify: `backend/tests/test_migrations_keep_rows.py` (one new test)

**Interfaces:**
- Produces: column `appliance_port.printed_number INTEGER NULL`; constraint `uq_port_appliance_printed_number (appliance_id, printed_number)`; `AppliancePortRead.printed_number: Optional[int]`; error code `port_printed_number_taken`; helper `printed_number_taken(session, appliance_id: UUID, printed: int, exclude_port_id: UUID | None = None) -> bool` in `routers/appliances.py` (used again by Task 2).

- [ ] **Step 1: Write the failing tests** in `backend/tests/test_port_printed_number.py` (helpers `_ports`, `_port` from `tests.test_panel_sync`):

```python
def test_port_count_ports_print_their_number(api):           # sw with ports=3 → printed [1,2,3]
def test_an_ap_uplink_has_no_printed_number(api):            # kind="ap": port number 0 → printed_number is None
def test_create_without_printed_number_takes_the_number(api):  # POST number=9 → printed 9
def test_create_without_it_on_a_taken_number_is_unnumbered(api):
    # PUT port 1 printed_number=9, then POST number=9 (field omitted) → 201, printed None
def test_create_with_null_is_unnumbered(api):                # POST number=9, printed_number=None → None
def test_create_with_a_taken_printed_number_is_409(api):     # POST number=9, printed_number=1 → 409 code port_printed_number_taken
def test_update_printed_number_leaves_the_place(api):        # PUT printed_number=7 → number unchanged, printed 7
def test_update_number_carries_the_printed_number_while_equal(api):
    # port 3 (printed 3): PUT number=10 → printed 10; then PUT printed_number=4; PUT number=11 → printed stays 4
def test_update_number_with_printed_number_sent_moves_independently(api):  # PUT number=10, printed_number=3 → (10, 3)
def test_update_to_a_taken_printed_number_is_409(api):       # PUT printed_number=2 on port 1 → 409, nothing changed
def test_carried_printed_number_that_is_taken_is_409(api):   # port 1 printed 1, port 2 printed 9 → PUT port 1 number=9 → 409
def test_printed_number_bounds(api):                         # -1 and 65536 → 422; None accepted on update
```

Add to `test_migrations_keep_rows.py`, using that file's `_alembic` / `_insert` pattern (upgrade to `68f436f3ea22`, insert a switch with ports 0, 1, 5 and an AP with its uplink at 0 plus a port 1, then `upgrade head`):

```python
def test_printed_number_copies_the_number(tmp_path):
    # switch ports → printed_number == number (0 included: a switch's port 0 is ordinary)
    # AP uplink (number 0, role uplink) → NULL; AP port 1 → 1
```

- [ ] **Step 2: Run them, expect failures**

Run: `cd backend && uv run pytest tests/test_port_printed_number.py tests/test_migrations_keep_rows.py -q`
Expected: FAIL (`printed_number` key missing / column missing).

- [ ] **Step 3: Model.** Add `printed_number: Optional[int] = Field(default=None, ge=0, le=65535, description="The number printed next to the socket on the device; null = none. Unique per appliance among numbered ports. Not the place: see `number`.")` to `AppliancePortBase`. Rewrite `number`'s description as "The port's place on the front panel, left to right as the layout's blocks lay it out (0 = an access point's intrinsic uplink). Not the number printed on the device: see `printed_number`." Add the `UniqueConstraint` to `AppliancePort.__table_args__`. Add the same field to `AppliancePortUpdate`, not in `NOT_NULL`.

- [ ] **Step 4: Migration.** `cd backend && uv run alembic revision --autogenerate -m "port printed number 519"`, then edit it to:
  1. add the column in `batch_alter_table`;
  2. run `UPDATE appliance_port SET printed_number = number WHERE NOT (number = 0 AND role = 'uplink' AND appliance_id IN (SELECT id FROM network_appliance WHERE kind = 'ap'))`;
  3. create the unique constraint in a second batch.

  Downgrade drops both. The module docstring says why the AP uplink stays NULL.

- [ ] **Step 5: API.**
  - `_default_port` sets `printed_number=number`.
  - `create_port`: when `"printed_number" not in payload.model_fields_set`, use `payload.number` if `printed_number_taken(...)` is false, else None. An explicit taken value raises `api_error("port_printed_number_taken", printed_number=…)`.
  - `update_port`:
    - if `"number"` is in `data`, `"printed_number"` is not, and `port.printed_number == port.number`, set `data["printed_number"] = data["number"]`;
    - then a non-null `data["printed_number"]` that differs from the port's own and is taken raises the 409.
  - Register the error in `api_errors/appliances.py`.

- [ ] **Step 6: Run the tests, expect PASS, then the whole suite and the drift check**

Run: `cd backend && uv run pytest -q && uv run alembic check`
Expected: all pass; `No new upgrade operations detected.`

- [ ] **Step 7: Commit**

```bash
git add backend/models.py backend/api_errors/appliances.py backend/routers/appliances.py backend/appliance_maintenance.py backend/alembic/versions/*_port_printed_number_519.py backend/tests/test_port_printed_number.py backend/tests/test_migrations_keep_rows.py
git commit -m "feat(api): a port records the number printed on the device" -m "printed_number, apart from number (the place); copied from it on upgrade, unique per appliance. Refs #519"
```

---

### Task 2: the panel save sets printed numbers

**Files:**
- Modify: `backend/models.py` — new `PanelPrintedNumber`, `AppliancePanelUpdate.printed_numbers` + validator (~3299–3340)
- Modify: `backend/api_errors/appliances.py`
- Modify: `backend/routers/appliances.py` — `update_panel` (~681)
- Create: `backend/tests/test_panel_printed_numbers.py`

**Interfaces:**
- Consumes: `printed_number_taken` and the column from Task 1.
- Produces: request field `printed_numbers: list[{"number": int, "printed_number": int | None}]` (≤ `PANEL_PORTS_MAX`). Error codes: `panel_printed_place_twice` (422, `"Place {number} is listed twice in printed_numbers"`), `panel_printed_place_empty` (422, `"No port ends up on place {number}"`), and `port_printed_number_taken` (409).

- [ ] **Step 1: Write the failing tests** (reuse `_block` / `_save` from `test_panel_holes_and_moves.py`, extended with `printed=[(place, value), …]`):

```python
def test_printed_numbers_apply_after_moves_and_creates(api):
    # sw ports=4; save blocks [1..5], move port@1→place 5 (others shift), printed [(5, 50), (1, None)]
    # → the moved port prints 50, the port now at place 1 prints None, the created port prints its place
def test_unlisted_ports_keep_their_printed_number(api)         # printed 1..4 survive a save that lists none
def test_a_created_port_unlisted_takes_its_place_when_free(api):  # new place 5 → printed 5; if 5 is printed elsewhere → None
def test_printed_numbers_shift_through_each_other(api):
    # sw ports=3 printed 1,2,3; save printed [(1,2),(2,3),(3,1)] → 200 and printed by place == [2,3,1]
def test_a_duplicate_printed_number_is_refused(api)            # [(1,7),(2,7)] → 409 port_printed_number_taken, nothing changed
def test_a_place_listed_twice_is_422(api)                      # → panel_printed_place_twice
def test_a_listed_place_with_no_port_is_422(api)               # place on a hole → panel_printed_place_empty
def test_an_ap_uplink_cant_be_listed(api)                      # AP: [(0, 3)] → 422 ap_uplink_fixed
def test_untouched_ports_keep_their_place_and_number(api)      # save of the same layout + same printed → numbers & printed identical
```

- [ ] **Step 2: Run, expect FAIL**: `cd backend && uv run pytest tests/test_panel_printed_numbers.py -q`

- [ ] **Step 3: Implement.**
  - Add `PanelPrintedNumber(BaseModel)` with `number: int = Field(ge=0, le=65535)` and `printed_number: Optional[int] = Field(ge=0, le=65535)`, and add the list to `AppliancePanelUpdate`. A duplicate `number` raises `invalid("panel_printed_place_twice", number=…)` in the model validator.
  - In `update_panel`, compute the final `printed` map BEFORE any write:
    - existing ports keep theirs;
    - created places get `place` if no final port prints it, else None;
    - listed places override;
    - a listed place that is not a final port is `panel_printed_place_empty`;
    - a listed AP-uplink place is `ap_uplink_fixed`;
    - a duplicate non-null value is `port_printed_number_taken`.
  - After the existing creates, write in two steps (set `printed_number=None` on every port whose value changes, `flush`, then set the final values), like the place moves. Created ports get their value at construction.
  - Update the `AppliancePanelUpdate` docstring.

- [ ] **Step 4: Run all backend tests, expect PASS**: `cd backend && uv run pytest -q`

- [ ] **Step 5: Commit** — `feat(api): the panel save sets printed numbers` with body `Refs #519`.

---

### Task 3: names need `unnumbered_index` — read models

**Files:**
- Create: `backend/routers/_port_name.py`
- Modify: `backend/routers/appliance_overview.py` — `PortPeer` (~62), `OverviewPort` (~92), their construction (~280–360)
- Modify: `backend/routers/host_overview.py` — `CabledTo` (~66) and its construction (~246–270, ~306)
- Modify: `backend/routers/site_overview.py` — `SiteUplink` (~108) and its construction (~366–380)
- Modify: `backend/routers/topology.py` — port dicts (~380)
- Create: `backend/tests/test_port_unnumbered_index.py`

**Interfaces:**
- Produces, in `routers/_port_name.py`:
  - `unnumbered_indexes(ports: Iterable[AppliancePort], kind_of: Mapping[UUID, str]) -> dict[UUID, int]`. It ranks by `number` within `(appliance_id, media)` among ports with `printed_number is None`, leaves out the AP intrinsic uplink, and returns only ports whose group has 2+ members. Labelled ports count.
  - `load_unnumbered_indexes(session, appliance_ids: Iterable[UUID]) -> dict[UUID, int]`: one query for the unnumbered ports of those appliances plus their kinds, then `unnumbered_indexes`.
- Produces fields:
  - `OverviewPort.printed_number: Optional[int]` and `OverviewPort.unnumbered_index: Optional[int]`;
  - `PortPeer` and `CabledTo` gain `port_printed_number`, `port_media`, `port_unnumbered_index` (all `Optional`);
  - `SiteUplink` gains `printed_number` and `unnumbered_index`;
  - topology port dicts gain `"printed_number"` and `"unnumbered_index"`.

- [ ] **Step 1: Write the failing tests**:

```python
def test_a_lone_unnumbered_media_has_no_index(api)        # router: one USB unnumbered → overview port unnumbered_index None
def test_unnumbered_ports_of_a_media_rank_left_to_right(api)
    # three SFP+ ports at places 2, 5, 9, all printed None → indexes 1, 2, 3; a numbered SFP+ → None
def test_labelled_ports_count_in_the_rank(api)            # label the first of the three → still 1, 2, 3
def test_null_media_is_one_group(api)                     # two unnumbered, media None → 1, 2
def test_the_far_port_carries_its_name_parts(api)
    # cable a host interface to an unnumbered SFP+ of rank 2 → host overview cabled_to:
    # port_printed_number None, port_media "SFP+", port_unnumbered_index 2;
    # appliance overview peer of a port cabled to it: same three
def test_site_uplinks_and_topology_carry_them(api)        # WAN port unnumbered with a sibling of its media → both carry index
```

- [ ] **Step 2: Run, expect FAIL**: `cd backend && uv run pytest tests/test_port_unnumbered_index.py -q`

- [ ] **Step 3: Implement.** The appliance overview and topology already hold every port they draw, so they call `unnumbered_indexes` once over them. The host and site overviews call `load_unnumbered_indexes` once with the appliance ids they joined. Never per row.

- [ ] **Step 4: Run all backend tests, expect PASS**: `cd backend && uv run pytest -q`

- [ ] **Step 5: Commit** — `feat(api): read models carry what a port's name needs` with body `Refs #519`.

---

### Task 4: export / import, `llms.txt`, root `CLAUDE.md`

**Files:**
- Modify: `backend/routers/transfer.py` — `AppliancePortIn` (~416), export dict (~908), validation loop (~1724), creation (~2310)
- Modify: `backend/api_errors/transfer.py` — `import_port_printed_number_duplicate` (422, `"{label}: another port of its appliance is already number {printed_number}"`)
- Modify: `backend/llms.txt`, `CLAUDE.md` (Domain model: a new bullet after the port speed/PoE bullet)
- Create: `backend/tests/test_transfer_printed_number.py`

**Interfaces:**
- Consumes: the column (Task 1).
- Produces: export key `appliance_ports[].printed_number`. On import, an absent key → `number` (the AP uplink → None); explicit null stays null.

- [ ] **Step 1: Write the failing tests**:

```python
def test_export_carries_printed_number(api)               # set one to None, one to 42 → exported as such
def test_an_old_document_imports_with_the_number(api, make_client)
    # export, delete "printed_number" from every port row, import into an empty scope → printed == number
def test_null_survives_a_round_trip(api, make_client)
def test_a_duplicate_printed_number_is_422_before_any_write(api, make_client)
    # two ports of one appliance with printed_number 3 → 422 import_port_printed_number_duplicate, scope still empty
```

- [ ] **Step 2: Run, expect FAIL**: `cd backend && uv run pytest tests/test_transfer_printed_number.py -q`

- [ ] **Step 3: Implement.**
  - `AppliancePortIn.printed_number: Optional[int] = Field(default=None, ge=0, le=65535)`, using `model_fields_set` to tell absent from null.
  - The duplicate check per `appliance_ref` goes in the existing validation loop.
  - Creation sets the value.
  - The export dict adds the key.
  - `llms.txt` gets one line on ports: `number` = place, `printed_number` = the device's number, null = none, unique per appliance.
  - The `CLAUDE.md` bullet: the place/printed split, omitted-on-create = `number` when free, follow-while-equal on update, the name rule (label → "Port N" → media + `unnumbered_index` → "Unnumbered port"), and `unnumbered_index` computed once in `routers/_port_name.py` with its SPA twin only for the editor's draft.

- [ ] **Step 4: Run all backend tests, expect PASS** (`test_openapi.py` checks `llms.txt` routes): `cd backend && uv run pytest -q`

- [ ] **Step 5: Commit** — `feat(api): export and import carry printed numbers` with body `Refs #519`.

---

### Task 5: the SPA names and draws ports by their printed number; Edit port edits it

**Files:**
- Modify: `frontend/src/api/schemas.ts` — `AppliancePortSchema` (~1055), `PortPeerSchema` (~1080), `CabledToSchema` (~1371), the site uplink schema (~1597), `AppliancePanelUpdate` (~1279, add `printed_numbers`)
- Modify: `frontend/src/api/endpoints/appliances.ts` — `AppliancePortInput` / update input: `printed_number?: number | null`
- Modify: `frontend/src/lib/ports.ts` — `portName`, `cabledPortName`, `portTag`
- Modify: `frontend/src/components/appliances/FrontPanel.tsx` (~148 cell mark), `frontend/src/lib/infra/cabling.ts` (~463), `frontend/src/lib/infra/path.ts` (~294), and any topology consumer of port numbers found by `grep -rn "\.number" frontend/src/lib/infra`
- Modify: `frontend/src/components/appliances/AppliancePortFormModal.tsx` (~174, ~246–257)
- Modify: `frontend/src/i18n/locales/{en,it,de,fr,es,pt}/appliances.json`

**Interfaces:**
- Consumes: the API fields of Tasks 1–3.
- Produces:
  - `portName(port: Pick<AppliancePort, "number" | "role" | "label" | "printed_number" | "media"> & { unnumbered_index?: number | null }, kind, opts)`;
  - `cabledPortName(c: {port_number; port_label; port_role; port_printed_number; port_media; port_unnumbered_index; appliance_kind}, opts)`;
  - `portTag(port, prefix)` returning label, else `${prefix}${printed_number}`, else the media (+ ` ${unnumbered_index}`), else `·`;
  - `cellMark(port): string | null` in `lib/ports.ts`, the text a cell shows: printed number, else media, else `"·"`. MGMT, cellular and AP uplink are handled by the callers as today.

- [ ] **Step 1: Schemas.** Add `printed_number: z.number().int().nullable().optional()` and `unnumbered_index: z.number().int().nullable().optional()` to `AppliancePortSchema`. Add the three `port_*` fields to `PortPeerSchema` and `CabledToSchema` (`.nullable().optional()`, so an offline copy from before the upgrade still parses), and the two fields to the uplink schema. Add `printed_numbers: z.array(z.object({ number: z.number().int(), printed_number: z.number().int().nullable() })).optional()` to the panel update.

- [ ] **Step 2: Naming.** Implement the rule in `portName` with i18n keys `port.unnumbered` = "Unnumbered port", `port.unnumberedInline` = "unnumbered port", `port.mediaIndexed` = "{{media}} {{n}}"; "Port N" uses `printed_number`. Do the same in `cabledPortName` / `portTag` and add `cellMark`. Change the `portName` doc comment: the number in "Port N" is the printed one, the place is never shown.

- [ ] **Step 3: Cells.** `FrontPanel` shows `cellMark(p)` where it showed `p.number`. An unnumbered port's media renders in the MGMT mark's small mono style (`text-[8px] tracking-wide`). `cabling.ts` and `path.ts` take the same text.

- [ ] **Step 4: Edit port.**
  - Replace the read-only place field with an editable **Number** input bound to `printed_number`: empty = null, whole number 0–65535, inline `ModalError` on a bad value. It stays read-only with `portForm.numberIntrinsic` for the AP uplink.
  - Send `printed_number` only when it changed.
  - Set the mutation's `meta.conflict` to the new key `portForm.numberTaken` = "Another port of this appliance is already number {{n}}".
  - Re-word `portForm.number` = "Number" and `portForm.numberLayout` → `portForm.numberHint` = "As printed on the device. Leave it empty if the port has none."
  - Do this in all six locales.

- [ ] **Step 5: Verify**

Run: `cd frontend && npm ci && npm run typecheck && npm run build`
Expected: no type errors; build ends with the accent-CSS check passing and the same precache entry count as before the change (note it before Step 1).

- [ ] **Step 6: Browser check.** Start the backend and the frontend (`frontend/CLAUDE.md` quick reference), sign in as a fresh local user, create a router with 4 ports, then:
  - in Edit port, clear port 1's number and give port 2 number 7;
  - port 1's cell shows its media (`RJ45`; `·` when it has none) and port 2's shows `7`;
  - a host interface cabled to port 1 shows the media name on the host page;
  - a second unnumbered port of the same media makes them "SFP+ 1" / "SFP+ 2";
  - setting a number already used shows the conflict toast.

- [ ] **Step 7: Commit** — `feat: ports are named and drawn by the number printed on the device` with body `Refs #519`.

---

### Task 6: the editor's draft model (`lib/panelDraft.ts`)

**Files:**
- Create: `frontend/src/lib/panelDraft.ts`
- Create (not committed): `$SCRATCH/panelDraft.check.ts`, where `$SCRATCH` is a scratch directory outside the repository

The repo has no frontend test runner (`CLAUDE.md`). This module is checked with Node 26's built-in type stripping and `node:test`. That only works if `panelDraft.ts` has **type-only imports** (`import type { … }`, never inline `{ type X }`) and no runtime import of `@/` modules: `presetBlocks` and the defaults seeding stay in the modal and come in as parameters.

**Interfaces (produces, all exported from `lib/panelDraft.ts`):**

```ts
export interface Defaults { speed: string; media: string; poe: boolean }
export type Slot =
  | { kind: "port"; id: string; printed: number | null }
  | { kind: "new"; key: string; printed: number | null }
  | { kind: "hole" };
export interface DraftBlock {
  slots: Slot[]; rows: 1 | 2; order: PanelBlock["order"]; align: PanelBlock["align"]; gap_after: boolean; defaults: Defaults;
}
export type Numbering = { kind: "none" } | { kind: "from"; n: number } | { kind: "custom" };
export interface SlotRef { block: number; index: number }
export type DraftPort = Pick<OverviewPort, "id" | "number" | "printed_number" | "role">;

export function draftFromSaved(ports: DraftPort[], blocks: PanelBlock[], kind: ApplianceKind, defaultsFor: (b: PanelBlock) => Defaults, newKey: () => string): DraftBlock[];
export function numberingOf(b: DraftBlock): Numbering;
export function holeNumber(b: DraftBlock, index: number): number | null;   // N + index under From N, else null
export function setNumbering(b: DraftBlock, n: { kind: "none" } | { kind: "from"; n: number }): DraftBlock;
export function setCount(b: DraftBlock, count: number, newKey: () => string): DraftBlock;  // count >= 1
export function splitBlock(blocks: DraftBlock[], block: number, afterIndex: number): DraftBlock[];
export function swapSlots(blocks: DraftBlock[], a: SlotRef, b: SlotRef): DraftBlock[];
export function insertSlot(blocks: DraftBlock[], from: SlotRef, to: SlotRef, side: "before" | "after"): DraftBlock[];
export function moveStep(blocks: DraftBlock[], from: SlotRef, dir: -1 | 1): DraftBlock[];
export function removePort(blocks: DraftBlock[], at: SlotRef): DraftBlock[];          // slot → hole
export function restoreHole(blocks: DraftBlock[], at: SlotRef, newKey: () => string): DraftBlock[];
export function removePlace(blocks: DraftBlock[], at: SlotRef): DraftBlock[];          // hole leaves; empty block leaves
export function regroup(slotsInOrder: Slot[], ranges: PanelBlock[], defaultsFor: (b: PanelBlock) => Defaults): DraftBlock[]; // ranges over 1-based indexes (presets)
export function printedProblem(blocks: DraftBlock[]): number | null;  // first printed number held by 2+ port/new slots
export interface DraftPlan {
  places: Map<string, number>;   // port id or new key → place
  layout: PanelBlock[];           // first/last/holes in places, settings copied
  port_numbers: { port_id: string; number: number }[];
  range_defaults: { first: number; last: number; speed: PortSpeed | null; media: PortMedia | null; poe: boolean }[];
  printed_numbers: { number: number; printed_number: number | null }[];
}
export function planDraft(blocks: DraftBlock[], ports: DraftPort[], kind: ApplianceKind): DraftPlan;
export function unnumberedIndexes(ports: { id: string; number: number; printed_number: number | null | undefined; media: string | null | undefined }[]): Map<string, number>; // twin of routers/_port_name.py; here rather than lib/ports.ts so the scratch checks can load it (lib/ports.ts imports i18n)
```

Algorithms the signatures don't fix (from the spec):
- `draftFromSaved`:
  - each place `first..last` becomes a `port` slot (the port at that place, `printed` from it), a `hole` (listed in `holes`), or a `new` slot (no port there, `printed: place`);
  - ports in no block, minus the AP uplink, go into one trailing block (`rows` 2 if any block has 2 rows and it holds > 1 port, else 1; `order: "columns"`; `align: null`; `gap_after: true`; the previous last block also gets `gap_after: true`).
- `numberingOf`: every port/new slot null → none. For every port/new slot at index `i` (holes counted), `printed === N + i` with `N = first numbered printed − its index`, and `N >= 0` → from N. Otherwise custom. A block of only holes is `none`.
- `setCount` appends `new` slots or drops trailing slots. A new slot's printed number: From N → `N + index`; none → null; custom → max printed in the block + 1, or null if none is numbered.
- `insertSlot` removes from the source; an emptied source block is dropped and the target ref is adjusted. It inserts beside the target slot in the target block. Same block: the index is adjusted after removal.
- `moveStep`: inside a block it is `swapSlots` with the neighbour. At a block edge it moves into the neighbour block (end of the previous / start of the next); an emptied source block is dropped. No-op at the global first/last slot.
- `restoreHole`: From N → `printed: N + index`; otherwise null.
- `planDraft`: one walk over every slot in block order. `prev` starts at 0 on an AP and −1 elsewhere. A port slot keeps `port.number` when it is `> prev`, else takes `prev + 1`; new slots and holes take `prev + 1`; `prev` = the place just assigned. Then:
  - `port_numbers` = ports whose place changed;
  - `range_defaults` = one entry per block over its place span;
  - `printed_numbers` = every port and new slot whose printed number differs from the current value (new slots always).

- [ ] **Step 1: Write the checks** in `$SCRATCH/panelDraft.check.ts` (`import { test } from "node:test"; import assert from "node:assert/strict";` + a relative import of the worktree file by absolute path). One `test(...)` per line, with these exact assertions:
  - **noop save**: switch ports 0–23 except 5 (printed = number), saved blocks `[0..11]` with hole 5 and `[12..23]` → `planDraft(draftFromSaved(...))` has `port_numbers.length === 0` and `printed_numbers.length === 0`. Gapped layout `[1..24]`, `[49..52]` → also 0 moves.
  - **out of order**: saved blocks `[8..8]`, `[1..7]`: port 8 keeps place 8 (first slot, `> prev`). The next slots hold 1..7, all ≤ 8, so they move to places 9..15 (7 moves). Assert exactly those places, and that `printed_numbers` is empty (every printed number unchanged).
  - **outside ports**: blocks `[1..4]`, ports 1..6 → the draft has a 2nd block holding ports 5 and 6, and `planDraft` deletes nothing (the layout covers places 5 and 6).
  - **numbering**: slots `[3, 4, hole, 6]` → `{kind:"from", n:3}`, `holeNumber(b, 2) === 5`; `[1, 3]` → custom; all null → none; `setNumbering(from 1)` on `[x, hole, y]` → printed 1 and 3.
  - **count**: From 1 block of 4, `setCount(6)` → new slots print 5 and 6; none → null; custom `[2, 9]` → 10, 11; `setCount(2)` on 4 → the first two kept.
  - **swap/insert**: blocks `A=[a,b,c]`, `B=[d]`. `swapSlots(a, d)` → `A=[d,b,c]`, `B=[a]`. `insertSlot(d, before b)` → `A=[a,d,b,c]` and B dropped. `insertSlot(a, after c)` → `A=[b,c,a]`. Swap with a hole → the hole is where the port was.
  - **moveStep**: the first slot of B moving left → the end of A, B dropped. The global first slot moving left → unchanged.
  - **printedProblem**: two blocks both From 1 → 1. Distinct → null.
  - **ap walk**: kind `ap`, uplink at 0 outside blocks, saved `[1..4]` → places start at 1 and no slot is ever placed at 0.
  - **unnumberedIndexes**: three SFP+ null at numbers 2, 5, 9 → 1, 2, 3; one USB null → absent.

- [ ] **Step 2: Run, expect FAIL** (module missing)

Run: `node --test $SCRATCH/panelDraft.check.ts`

- [ ] **Step 3: Implement `lib/panelDraft.ts`** per the interfaces and algorithms above, as pure functions that never mutate their inputs.

- [ ] **Step 4: Run the checks and the typecheck, expect PASS**

Run: `node --test $SCRATCH/panelDraft.check.ts && cd frontend && npm run typecheck`

- [ ] **Step 5: Commit** — `refactor(frontend): a slot-based draft model for the layout editor` with body `Refs #519` (no behaviour yet: the module is unused until Task 7).

---

### Task 7: the layout editor on the draft — blocks by count, Numbers, selection bar

**Files:**
- Modify: `frontend/src/components/appliances/PanelLayoutModal.tsx` (most of it)
- Modify: `frontend/src/components/appliances/FrontPanel.tsx` — hole cells: show a `holeLabel` passed in by the editor (derived number or nothing) instead of `h.number`
- Modify: `frontend/src/lib/panelLayout.ts` — drop `moveInLine` and `splitBlock` once unused (keep `resolvePanel`, `presetBlocks`, `panelPlan`, `layoutProblem`, `PANEL_PORTS_MAX`)
- Modify: `frontend/src/i18n/locales/{en,it,de,fr,es,pt}/appliances.json`

**Interfaces:**
- Consumes: everything from Task 6. `presetBlocks` / `resolvePanel` from `lib/panelLayout.ts`.
- Produces for Task 8:
  - inside the modal, a `slotAt(portIdOrKey) → SlotRef` lookup and a `holeAt(place) → SlotRef` lookup over `planDraft(...).places`;
  - FrontPanel props: `holeLabel?: (place: number) => string | null` (null = show nothing) and `holeAriaLabel?: (place: number) => string`.

- [ ] **Step 1: State.** Replace `blocks: DraftBlock[]` (ranges) and `moves` with the Task 6 `DraftBlock[]`.
  - On open, call `draftFromSaved(a.ports, a.panel_layout?.blocks ?? presetBlocks(a.ports, "default"), a.kind, seedDefaults, newKey)`. `seedDefaults` is the existing `seed`/`commonDefaults` logic adapted to take a `PanelBlock`.
  - The preview gets `draftPorts`: the existing ports with `number` from `plan.places` and `printed_number` from their slot, plus virtual ports for new slots (the existing `virtual()`, using the holding block's defaults). Each gets `unnumbered_index` from `unnumberedIndexes(draftPorts)`, so tooltips and the confirm name draft ports as the saved app will. The layout is `plan.layout`, and `newIds` are the new slots' keys.

- [ ] **Step 2: Block rows.**
  - Remove the `first – last` inputs.
  - Add a count input: `layout.block.count` = "Block {{n}} ports", rendered as `[count]` plus `layout.block.portsUnit_one`/`_other` = "port"/"ports", plus `layout.block.empty_one`/`_other` = "· {{count}} empty" when the block has holes. It calls `setCount` and holds a minimum of 1.
  - Add the **Numbers** control: a `SelectInput` "From" / "None", plus "Custom" shown (disabled) only when `numberingOf` says custom, plus a number input visible under From. Keys `layout.block.numbers` = "Block {{n}} numbers", `layout.block.numbersFrom` = "From", `layout.block.numbersNone` = "None", `layout.block.numbersCustom` = "Custom", `layout.block.numbersStart` = "Block {{n}} first number".
  - Rows, order, align, gap, trash and the new-port defaults row stay; "New `<ranges>`" lists the new slots' printed numbers, or `layout.block.newCount` "{{count}} new" when they have none.

- [ ] **Step 3: Actions.**
  - `addBlock` appends 8 new slots (4 on an AP), with the previous block's defaults and numbering continued.
  - The split "+" maps `afterNumber` (a place) to a slot index through `plan.places` and calls `splitBlock`.
  - Presets regroup the current slots in order (holes dropped) through `presetBlocks` on pseudo-ports numbered 1..n, then `regroup`.
  - On an empty appliance a preset creates N new slots numbered 1..N.
  - Selection bar on a port: Move left / Move right → `moveStep` (disabled at the global ends); Remove → `removePort` (disabled when connected, same reasons).
  - Selection bar on a hole: Restore port → `restoreHole`, and Remove place → `removePlace` (new key `layout.selection.removePlace` = "Remove place").
  - The existing preview drag (`onMove`) maps to `swapSlots` until Task 8.

- [ ] **Step 4: Status and save.**
  - The problem line shows `layoutProblem(plan.layout)` (an all-holes block), then `printedProblem` → new key `layout.problem.printedTwice` = "Number {{n}} is used by two ports".
  - Drop `layout.problem.movedOut`, `whole`, `range`, `reversed` and `overlap` from `en` and every locale, since the editor can no longer produce them.
  - Save sends `planDraft(...)`'s `port_numbers`, `range_defaults`, `printed_numbers` and `panel_layout: { blocks: plan.layout }`. The delete confirm still uses `panelPlan(draftPorts, plan.layout, a.kind).removed` and the existing consequences.

- [ ] **Step 5: Copy.** Rewrite these in all six locales:
  - `layout.help` → two short sentences: "Blocks are groups of ports side by side, left to right. The count adds or removes ports on save; Numbers are the ones printed on the device, and a port's own can be corrected from Edit port."
  - `layout.emptyPreview` → "No ports yet. Pick how many and a starting point below, or add a block."
  - `layout.deletedOnSave` / `layout.confirm.body` → name the deleted ports by `portName` (comma list), not by number ranges.
  - Hole labels: `panel.aria.hole` and `layout.selection.hole` use the derived number when it exists, with an unnumbered variant `panel.aria.holeUnnumbered` / `layout.selection.holeUnnumbered` = "Empty place".
  - The API errors that name a port by place (`panel_hole_port_connected`, `panel_port_move_outside_layout`, `port_number_taken`) carry only the place. The new editor can't trigger them: removing a connected port is disabled, and every move lands in a block. Leave their messages as they are (the spec's "else keeps the place").

- [ ] **Step 6: Verify** — `cd frontend && npm run typecheck && npm run build && node --test $SCRATCH/panelDraft.check.ts`

- [ ] **Step 7: Walk-through** (backend + Vite running; import `docs/demo-workspace.json` into an empty workspace of a test account named `demo`):
  - **(a)** Open `fw-colo`'s layout editor and save with no change: the response shows the same `number`s and printed numbers (DevTools: `port_numbers: []`, `printed_numbers: []`) and the panel is identical. Review Focus 1.
  - **(b)** Raise the RJ45 block's count by 1: a dashed port appears, numbered next. Lower it below its real ports: the confirm names them.
  - **(c)** Set a block to From 1 while another block holds 1: the status line says "Number 1 is used by two ports" and Save is disabled. Review Focus 3.
  - **(d)** Remove place on a hole: the block shrinks.

- [ ] **Step 8: Commit** — `feat: the layout editor counts blocks in ports and numbers them per block` with body `Refs #519`.

---

### Task 8: drag and drop — swap, insert between, move onto an empty place

**Files:**
- Modify: `frontend/src/components/appliances/FrontPanel.tsx` — replace `onMove` / `canMove` / `canDrop` and the drag state (~40–70, ~204–228); add hole drop targets; add the container drop
- Modify: `frontend/src/components/appliances/PanelLayoutModal.tsx` — wire the new props
- Modify: `frontend/src/i18n/locales/{en,it,de,fr,es,pt}/appliances.json` — `layout.editHint`

**Interfaces:**
- Consumes: `swapSlots`, `insertSlot` (Task 6), and `slotAt` / `holeAt` (Task 7).
- Produces FrontPanel props (they replace `onMove`, `canMove` and `canDrop`):

```ts
export type PanelDrop =
  | { kind: "swap"; toId: string }
  | { kind: "insert"; toId: string; side: "before" | "after" }
  | { kind: "hole"; place: number };
onDrop?: (fromId: string, drop: PanelDrop) => void;
canDrag?: (port: OverviewPort) => boolean;
canDropOn?: (port: OverviewPort) => boolean;
```

- [ ] **Step 1: Zones.**
  - In a port cell's `onDragOver`, read `e.clientX` against `e.currentTarget.getBoundingClientRect()`: below 1/3 of the width → insert before, above 2/3 → insert after, else swap.
  - Keep `over: PanelDrop | null` in state and update it only when it changes.
  - A cell refused by `canDropOn` sets `over` to null. Hole cells set `{ kind: "hole", place }` (and are drop targets only while a drag is on). The split handles set `over` to null.

- [ ] **Step 2: Drop on the container.**
  - The grid container's `onDragOver` calls `preventDefault()` while a drag is on, so the 4px gaps and the block gaps accept the drop with the last indicator.
  - Its `onDragLeave` clears `over` only when `relatedTarget` is outside the container.
  - Its `onDrop` calls `onDrop(dragId, over)` when `over` is set and differs from the dragged cell, then clears the state.
  - Cells no longer handle `onDrop` themselves.

- [ ] **Step 3: Feedback.**
  - The dragged cell keeps `opacity-40`, and the swap target keeps today's `outline-link` ring.
  - An insert target renders a child `<span aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 rounded-full bg-link" style={{ [side === "before" ? "left" : "right"]: -3 }} />`, centred in the `gap-x-1` gap.
  - A hole target gets the outline.

- [ ] **Step 4: Editor wiring.**
  - `onDrop`:
    - `swap` → `swapSlots(slotAt(from), slotAt(to))`;
    - `insert` → `insertSlot(slotAt(from), slotAt(to), side)`;
    - `hole` → `swapSlots(slotAt(from), holeAt(place))`.
  - `canDrag` = a port or new slot that is in a block (never the AP uplink).
  - `canDropOn` = the same set.
  - `layout.editHint` → "Click a port to move or remove it. Drag it onto another to swap them, or to the side of one to put it there." in all six locales.

- [ ] **Step 5: Verify** — `cd frontend && npm run typecheck && npm run build`

- [ ] **Step 6: Walk-through with real HTML5 drag** (Playwright `page.dragAndDrop` with `targetPosition` at x = 15% / 50% / 85% of the target cell; first confirm a `dragstart` fires by logging it once in the console):
  - swap two RJ45 ports in `fw-colo`;
  - insert an SFP+ between two RJ45 of another block: block counts change by ±1 and the printed numbers travel with the ports;
  - drop onto the empty place;
  - save, then reopen: identical;
  - an AP: the uplink can't be dragged or dropped on, and places start at 1 (Review Focus 5);
  - Move left / right still work from the keyboard.

- [ ] **Step 7: Commit** — `feat: drag a port onto another to swap them, or beside one to put it there` with body `Refs #519`.

---

### Task 9: demo workspace, frontend docs, screenshots, final check

**Files:**
- Modify: `docs/demo-workspace.json` (re-exported through the app, never edited by hand)
- Modify: `backend/tests/test_demo_workspace.py` (one test)
- Modify: `frontend/CLAUDE.md` (the appliances bullets)
- Possibly: `docs/images/appliance.png`, `docs/images/cabling.png` (only if the change shows on them)

- [ ] **Step 1: Write the failing test** in `test_demo_workspace.py`:

```python
def test_ports_numbered_unnumbered_and_off_their_place(doc):
    ports = doc["appliance_ports"]
    assert any(p.get("printed_number") is None and p["number"] != 0 for p in ports)
    assert any(p.get("printed_number") not in (None, p["number"]) for p in ports)
```

Run: `cd backend && uv run pytest tests/test_demo_workspace.py -q` → FAIL (`printed_number` missing; `test_every_field_is_shown_by_some_row` fails too).

- [ ] **Step 2: Re-export the demo through the app.**
  - Import `docs/demo-workspace.json` into an EMPTY workspace of an account named `demo`.
  - On `fw-colo`, through the API or UI:
    - the two SFP+ ports (places 1, 2) → no number;
    - the USB console (place 8) → no number;
    - RJ45 block 3–6 with its hole → From 1 (printed 1, 2, [3], 4);
    - the WAN 2 port at place 7 → 5.
  - Export, and replace `docs/demo-workspace.json` with the export. `exported_by` is `demo`.

- [ ] **Step 3: Run the demo tests, expect PASS** — `cd backend && uv run pytest tests/test_demo_workspace.py -q`

- [ ] **Step 4: Screenshots.** Open the README's `appliance.png` and `cabling.png` and compare them with the same views from the new demo at 1440×900. Retake only the ones that changed (the `fw-colo` panel or its cabling).

- [ ] **Step 5: `frontend/CLAUDE.md`.** In the appliances bullet:
  - replace "The number is only its PLACE: the front-panel cells, the layout ranges, the read-only number in Edit port" with: the place (`number`, never shown) vs the printed number (`printed_number`, drawn on the cell, "Port N", edited in Edit port), and the name rule;
  - describe the editor: the slot draft in `lib/panelDraft.ts` (minimal-move place walk, Numbers per block with holes counted, blocks by count) and the drag rules (thirds: insert / swap / insert; a hole = move there; container drop).

- [ ] **Step 6: Final verification**

Run: `cd backend && uv run pytest -q && uv run alembic check && cd ../frontend && npm run typecheck && npm run build && node scripts/i18n-coverage.mjs`
Expected: all green; the i18n coverage reports no key missing from English and no dropped placeholder.

- [ ] **Step 7: Commit** — `docs: the demo shows unnumbered ports and ports off their place` with body:

```
Refs #511, #512

Closes #519
```
