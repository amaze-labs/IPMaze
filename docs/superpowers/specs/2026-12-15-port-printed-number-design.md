# A port's place and its printed number — design

## Why

A port has one number today, `AppliancePort.number`, and it does three jobs at
once: it is the port's PLACE on the front panel (the layout's block ranges are
ranges of it, `models.PanelBlock`), the number drawn on its cell
(`FrontPanel.tsx`, `lib/infra/cabling.ts:463`, `lib/infra/path.ts:294`), and
the "N" of its name, "Port N" (`portName` in `frontend/src/lib/ports.ts`).

Real devices don't work that way. The number printed next to a socket is not
its place counted from the left. A typical small router reads, left to right,
`SFP+`, `USB`, then RJ45 `1 2 3 4 | 5 6 7 8`: ten sockets, and the printed
count starts at the first RJ45. SFP+ and USB carry no number at all. To draw
that in IPMaze today, the SFP+ has to be "port 1" and the RJ45 1 becomes
"port 3", or the blocks are typed out of order (`8–8` before `1–7`) to move a
port to the front. The drawing and the device never agree.

The owner wants:

- each port to carry the number printed on the device, or no number;
- the drawing to be arranged by dragging ports: dropping a port ON another
  swaps the two, dropping it BETWEEN two puts it there and the others slide;
- the blocks editor to stop asking for number ranges and to read clearly in
  these terms.

## Goals

- A port's place (where it sits, left to right) and its printed number are two
  separate things. Arranging the drawing never changes a printed number,
  a cable or a setting.
- Printed numbers are set per block ("from N" / "none") and corrected per port
  in Edit port.
- A port with no printed number shows its media on its cell (`SFP+`, `USB`).
- Drag and drop in the layout editor's preview: on a port = swap; between two
  ports = insert; on an empty place = move there.
- The blocks editor describes blocks by how many ports they hold, never by
  number ranges.
- Nothing changes for existing data until someone edits it: every panel looks
  exactly as it does today after the upgrade.
- The API stays compatible: no field changes meaning or type (a `feat:`, minor
  release).

## Non-goals

- Moving a cable to another socket by dragging. That is Connect / Disconnect
  in the port inspector, and it stays there.
- Per-media numbering schemes as a rule on the appliance ("count only RJ45"):
  rejected, vendors differ too much (some continue the count on the cages,
  some start at 0, some number an uplink module separately).
- Port names like `ether1` / `sfp-sfpplus1`: that is the existing `label`.
- Reordering whole blocks by dragging them (ports can be dragged across
  blocks; a block row has no drag handle).

## Anti-goals

- A panel that looks different after the migration.
- A drag that silently changes which printed number a cable is on.
- Typing positions anywhere in the UI.

## Approaches

**A — `number` stays the place, add `printed_number` (chosen).** `number`
keeps its meaning (the place, unique per appliance), so block ranges, holes
(#511), the panel save's `port_numbers` moves (#512), the AP uplink at 0 and
every API client keep working. A new nullable column holds the printed number.
The migration copies `number` into it, so every panel draws the same numbers.
Cost: in the API, `number` is the place and `printed_number` is what people
call "the port number"; the schema descriptions and `llms.txt` say so.

**B — `number` becomes the printed number, add `position`.** The names are
right, but `number` changes meaning and becomes nullable, the unique
constraint moves to a new column, and the panel API's ranges and moves change
meaning. Scripts and backups written against today's API would misread it.
A `feat!:` major release for a naming gain. Rejected.

**C — no new field, derive the printed number by a rule on the appliance.**
Rejected with the non-goal above: a rule can't describe the devices people
actually have, and per-port corrections need a stored value anyway.

## Data model

- `AppliancePort.printed_number: Optional[int]` (`ge=0, le=65535`), nullable.
  NULL means the device prints no number next to that socket. **Unique per
  appliance among the numbered ports** (owner's decision):
  `UniqueConstraint("appliance_id", "printed_number")`. NULLs never collide, in
  SQLite or in PostgreSQL. A device that prints `1 2 3 4` on its cages next to
  RJ45 `1–24` records the cages unnumbered: they are named "SFP+ 1–4" by the
  rule below, which is what the device says.
- `AppliancePort.number` is unchanged: the place, unique per appliance, 0 = an
  AP's intrinsic uplink. Its schema description becomes "the port's place on
  the front panel (left to right, as the layout's blocks lay it out); not the
  number printed on the device — see `printed_number`".
- Alembic migration (batch mode): add the column, then
  `UPDATE appliance_port SET printed_number = number`. The AP intrinsic
  uplink gets it too; it is named "Uplink" whatever its number.
- `alembic check` stays clean.

## API

- `POST …/ports`: `printed_number` optional. **Omitted → equals `number`**,
  so a script that only knows `number` keeps getting today's result. If
  another port of the appliance already prints that number, the port is
  created unnumbered instead: never a 409 for a field the caller didn't send.
  Explicit `null` → no printed number. An explicit value already used → 409
  `port_printed_number_taken` (named like `port_number_taken`). (Tell omitted
  from null with `model_fields_set`.)
- Every write that sets a printed number (port create / update, the
  follow-while-equal rule below, the panel save) refuses a duplicate with
  `port_printed_number_taken`, checked before the first write.
- `PUT …/ports/{id}`: `printed_number` settable (`exclude_unset` as today).
  Changing `printed_number` never changes `number`. Changing `number` without
  sending `printed_number` carries the printed number along **only while the
  two were equal** (a script that renumbers "port 5" to 7 still sees "Port 7").
  Once they differ, or when `printed_number` is sent, they move independently.
  (Builder's call, for API compatibility.) The panel save never applies this
  rule: its moves are places only.
- `POST /api/appliances` with `port_count`: created ports get
  `printed_number = number`.
- `PUT /api/appliances/{id}/panel` gains
  `printed_numbers: [{number, printed_number}]`, keyed by the port's FINAL
  place (after `port_numbers` moves and creates), so it names created ports
  too. Applied last, in the same transaction, in two steps like the place
  moves (clear, then set), so a renumbering never meets the unique constraint
  halfway. A place that is not listed keeps its port's printed number. A port
  created by this save that is not listed gets `printed_number = number` when
  that is free, else none (back-compat for callers that don't send the field).
  A listed place with no port after the save is a 422. A place listed twice is
  a 422. Two ports ending on one printed number is
  `port_printed_number_taken`. The AP intrinsic uplink can't be listed
  (`ap_uplink_fixed`).
- Read models that carry a port for naming carry what the name rule needs:
  `printed_number` and `unnumbered_index` (below). `OverviewPort` (appliance
  overview) gains both. The flat cable shapes that today carry
  `port_number` / `port_label` / `port_role` (appliance overview `PortPeer`
  around `routers/appliance_overview.py:73`, host overview `CabledTo` around
  `routers/host_overview.py:77`) gain `port_printed_number`, `port_media` and
  `port_unnumbered_index`. Site overview uplinks and `GET /api/topology` port
  entries (which already carry `media`) gain `printed_number` and
  `unnumbered_index`.
- `unnumbered_index`: for a port with no printed number, its 1-based rank,
  left to right (by `number`), among the appliance's unnumbered ports of the
  same media (NULL media is one group). It is null when the port is numbered,
  or when it is the only unnumbered port of its media. Labelled ports count in
  the ranking, so naming one never renames the others. The AP intrinsic uplink
  is left out. Computed by ONE backend helper (e.g.
  `routers/_port_name.py`), never stored. Its SPA twin in `lib/ports.ts` is
  only for the layout editor's draft, which has no read model; keep the two in
  step, like `interface_label` / `interfaceLabel`.
- Export / import: ports carry `printed_number`, never `unnumbered_index`
  (derived). A document without the key (every export before this change)
  imports with `printed_number = number`, which is unique by construction.
  Explicit `null` stays null. A document with two ports of one appliance on
  the same printed number is a 422 before any write, with an import error
  naming it, never a database error. Import applies no other rule, as today.
- `llms.txt`: one line saying `number` is the place and `printed_number` the
  device's number (null = none).

## How a port is named and drawn

ONE rule, in `lib/ports.ts` (`portName`, `cabledPortName`, `portTag`):

1. its `label`, when set;
2. "Uplink" for an AP's intrinsic port;
3. "Port N" with N = `printed_number`;
4. no printed number: its media, plus its `unnumbered_index` when it has one
   (`USB`; `SFP+ 1`, `SFP+ 2`);
5. no printed number and no media: "Unnumbered port", plus its index the same
   way (i18n keys).

With printed numbers unique, two ports of one appliance never share a name
unless a user typed the same label twice.

On the panel cell (`FrontPanel`, and the Excalidraw panels in `cabling.ts` /
`path.ts`, which must draw what `FrontPanel` draws): the printed number;
without one, the media in the small mono text the MGMT cell uses (`SFP+`,
`USB`); without either, a muted `·`. MGMT, the cellular pill and the AP
uplink ("UP") keep their current marks.

Lists of ports (inspector, connect dialogs, bond pickers) keep sorting by
`number`, the place: that is the device's physical order.

Edit port (`AppliancePortFormModal`): the read-only place field becomes an
editable **Number** field = `printed_number` (empty = none, whole number
0–65535). The place is not shown: nobody types places any more. For the AP
uplink the field stays read-only, as today. A number another port prints is a
409 toast through the mutation's `conflict` sentence ("Another port of this
appliance is already number N").

Backend error messages that name a port by `number` (`panel_hole_port_connected`,
`panel_port_move_outside_layout`, `port_number_taken`): they mean the place,
which the UI no longer shows. The SPA builds those sentences from the code, so
the builder makes them name the port the way the UI does (its name by the rule
above) where the error carries enough to do so, else keeps the place.

## The layout editor

### The draft model

The editor stops holding blocks as number ranges. Its draft is an ordered list
of blocks, each an ordered list of **slots** plus the block's settings:

```
DraftBlock = {
  slots: Slot[]                     // left to right, in the block's own order
  rows, order, align, gap_after     // as today
  defaults: { speed, media, poe }   // for the ports this block creates, as today
}
Slot = { kind: "port", id, printed: number | null }   // an existing port
     | { kind: "new",  key, printed: number | null }  // created on save
     | { kind: "hole" }                                // an empty place (#511)
```

A pure module (`lib/panelDraft.ts`, or alongside `lib/panelLayout.ts`) owns the
model: building a draft from the ports + the saved layout, the edits below, and
turning it back into a save. `resolvePanel` stays the one resolver for drawing.
The editor feeds it the draft turned into a layout plus the draft's ports with
their draft places and printed numbers, so the preview, the detail page, the
card thumbnail and the drawings still share one geometry.

**From the saved state to a draft:** walk the saved blocks in order. Each place
`first..last` becomes a port slot (the port at that place), a hole (listed in
`holes`), or a new slot (a place with no port: possible after a plain
`PUT /api/appliances/{id}` that only draws). Ports in no block, which only the
API can produce, go into one extra block at the end, so opening and saving the
editor never deletes a port nobody saw. An AP's intrinsic uplink is never a
slot (never moved, numbered or counted): `uplinkOf` reads where the saved
layout puts it, that is first in the block holding place 0 when that block
holds more ("lead"; the editor before #519 laid it out like any copper port,
so a saved AP usually starts at 0), a block of its own, or none. The save draws
it back there. With no saved layout, the draft is
`presetBlocks(…, "default")`.

**From a draft to the save:** places are worked out once, by `planDraft`,
**moving as few ports as possible**. Each block is one contiguous run of
places, never on 0 on an AP (its uplink's) and never such that a port or a port
to create lands on the place of a port the draft dropped (that port is deleted
by staying outside every block, or on an empty place). While every block still
holds its ports where they are (a save that changes nothing, numbers or rows
only, ports to create at a block's end), those places are kept whatever order
the blocks are in: the default drawing puts a management port first. Otherwise
places are walked left to right, strictly increasing: each block starts where
most of its ports already are (ties: the leftmost port's), else after the
previous block. An AP's uplink is drawn first in the block that starts at
place 1, else on its own before every block. Untouched ports keep their
`number`, as with #512, where only dragged ports were renumbered. A switch
numbered from 0, or a layout with gaps between its blocks, stays as it is.
(Revised after implementation, to match `planDraft`.)
`panel_layout` = each block's `first`/`last` and the places of its holes.
`port_numbers` = every existing port whose place changed. `range_defaults` =
each block's place range with its defaults. `printed_numbers` = every port and
new slot with its place and printed number.

### Numbers per block

Each block row has a **Numbers** control, derived from its slots' printed
numbers. **An empty place counts**: it is a socket that is on the device but
not recorded, so its printed number is still on the chassis. That is what
#511 meant by "the ports around it keep theirs".

- every port and new slot null → **None**;
- the slot at index `i` (holes included) carries `N + i` for every port and
  new slot → **From N** (with a number input);
- anything else → **Custom** (shown only in that state, it can't be picked).

Picking **From N** numbers the block's slots `N, N+1, …` in slot order (the
block's own order, so 1 over 2 / 2 over 1 / 1..N are respected), holes
included. A hole receives no stored value: its number is `N + i`, derived.
Picking **None** clears them. Nothing else ever renumbers. A drag or a
correction in Edit port leaves numbers as they are, and the block then reads
**Custom**.

Existing data stays readable: after the migration a block with a hole (the
demo's `fw-colo` 3–6 with 5 empty: printed 3, 4, 6) reads **From 3**, and the
hole shows 5 exactly as it does today.

A hole's cell shows its derived number, muted as today, under From N. Under
None or Custom it shows nothing. The hole's aria label and the selection line
("Empty place {{n}}") use that number when it exists, else an unnumbered
variant.

Printed numbers must stay unique across the whole draft: a From N that
lands on numbers another block uses is allowed while editing, but the
preview's status line shows it as a problem ("Number 5 is used twice"), like
`layoutProblem` does today, and Save stays disabled until it is fixed.

A new slot gets its number when it is created: under From N, `N + i` for its
index (a restored hole gets the number it showed); under None, none; under
Custom, the block's highest printed number + 1 for a count increase, and none
for a restored hole (set it in Edit port). (Builder's call.)

### Blocks by count

The block row loses the `first – last` inputs and shows **[count] ports**
(places, holes included; "· 1 empty" when it has holes). Raising the count
appends new slots at the block's end. Lowering it removes slots from the end.
A removed port slot is deleted on save, behind today's confirm naming every
cable and bond it drops. Minimum 1: the trash button removes a block.

`addBlock` appends a block of 8 (4 for an AP) new slots with the previous
block's defaults and numbering continued. The split "+" between columns splits
a block's slots there; both halves keep the settings and their slots' numbers.

Presets lay out the current slots, ports and new ones in their current order,
into the preset's blocks (runs of the same shape, chunked as today). Holes are
dropped. Each slot keeps its printed number. On an empty appliance a preset
creates N new slots numbered 1..N.

The help paragraph under the blocks becomes two short lines in these terms:
blocks are groups of ports side by side, left to right; the count adds or
removes ports on save; Numbers are the ones printed on the device and a port's
own can be corrected from Edit port.

### Drag and drop

In the preview, with `onMove` replaced by a slot-level `onDrop(from, target)`:

- **Drop on a port or a new slot (its middle third): swap.** The two slots
  exchange places, each keeping its printed number. A port keeps its cable and
  settings. A new slot has no settings of its own: it is created with the
  defaults of whichever block holds it at save time, as `virtual()` draws it
  today. So a new slot dragged into an RJ45 block becomes RJ45. A different
  kind of port is built with its own block, by count. (Builder's call.) Block
  sizes don't change.
- **Drop on the left or right third of a port: insert** before / after it, in
  the block's own order. The slot leaves its block, which shrinks by one; if it
  empties, the block goes. It joins the target's block at that spot, which
  grows by one. Other blocks don't change.
- **Drop on an empty place: move there.** The hole and the slot swap: the port
  takes the empty place and leaves an empty place behind. (Consistent with
  "on = swap".)
- What can be dragged: port and new slots. Never the AP uplink, never a hole.
- Feedback while dragging: the dragged cell dims (as today). The swap target
  gets today's outline. An insert shows a 2px vertical bar in `--color-link`
  centred in the gap on that side of the target. A drop in the small gap
  between two cells, or between blocks, uses the last indicator shown (the
  panel container accepts the drop), so there is no dead zone. Leaving the
  panel clears it.
- Keyboard (selection bar): **Move left / Move right** insert the port one
  step in panel order. From the first slot of a block, Move left joins the
  previous block at its end, and the mirror for Move right. A selected empty
  place offers **Restore port** (today's restore: a new slot there) and
  **Remove place** (the block shrinks by one).
- **Remove** on a selected port keeps today's behaviour: it leaves an empty
  place. It is disabled for a connected port, with the reason shown.

Native HTML5 drag events as today, no new dependency.

## Demo workspace (working rule 5)

Through the app (import into an empty `demo` workspace, edit, export,
replace): one appliance that shows a port with **no printed number** and ports
whose **printed number differs from their place**, as a router laid out
`SFP+ (none) · USB (none) · RJ45 1–8` would. Prefer setting printed numbers on
an existing router's ports over adding rows. `test_demo_workspace.py` must see
both a null and a non-null `printed_number`. If the change shows on a README
screenshot, retake it.

## Docs

- Root `CLAUDE.md`, domain model: a bullet saying `number` is the place and
  `printed_number` the device's number, with the naming rule and the
  "omitted = number" defaults.
- `frontend/CLAUDE.md`, appliances bullet: replace "The number is only its
  PLACE … the read-only number in Edit port" with the new split, the slot
  draft and the drag rules.
- `llms.txt` as above. Every locale for new or changed strings (en source,
  it / de / fr / es / pt).

## Tests

- Backend: migration copies `number`; create with the field omitted (free /
  already printed elsewhere → unnumbered) / null / set / duplicate (409);
  update changes one without the other, follow-while-equal and its 409;
  `port_count` create; panel save `printed_numbers` (applied after moves and
  creates, a swap of two printed numbers in one save, unlisted created port,
  listed place with no port 422, duplicate place 422, duplicate printed number
  refused, AP uplink refused, untouched ports keep their place);
  `unnumbered_index` in each read model (one, two and labelled unnumbered
  ports of a media, NULL media); export carries `printed_number`; import of a
  document without it, with null, and with a duplicate (422). Schemathesis
  contract job stays green.
- Frontend: `npm run typecheck`, `npm run build`. A browser walk-through
  (Playwright, real HTML5 drag) of: swap, insert inside a block, insert across
  blocks (sizes change), drop on an empty place, count up / down, From N /
  None / Custom, Edit port number, a save that round-trips, and the detail
  page + Infrastructure cabling showing printed numbers and `SFP+` / `USB`.

## Delivery

Issue first (rule 3, with an invented device), assigned. Commits by concern:
backend field + API + migration + tests; naming and drawing in the SPA; the
editor's draft model, blocks by count and drag and drop; demo + docs. The last
one `Closes #n`. Commits carry no co-author trailer: the owner's own rule
overrides the project's rule 1 here.

## Left to the builder

- Exact component split inside `PanelLayoutModal` and the name of the draft
  module.
- Hit-zone proportions (thirds) if they feel wrong in the browser; making the
  split "+" handles a drop target while dragging, if the gap targets need it.
- The insert indicator's exact placement in two-row blocks.
- Wording of the new strings, following `src/i18n/README.md`.
