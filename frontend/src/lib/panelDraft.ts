// The front-panel layout editor's draft (#519): blocks of SLOTS, left to
// right, each a port, a port this save creates, or an empty place. The
// editor works on slots only; places (`AppliancePort.number`) are worked
// out once, on save, by `planDraft`. The printed number lives on the slot,
// with what goes before it (`prefix`, #636), and travels with the port.
//
// Pure functions that never mutate their input. Type-only imports and no
// runtime `@/` import, so the module also loads under Node's type
// stripping for the scratch checks (the repo has no frontend test runner).
import type { ApplianceKind, OverviewPort, PanelBlock, PoeStandard, PortMedia, PortSpeed } from "@/api/schemas";

export interface Defaults {
  speed: string;
  media: string;
  poe: boolean;
  /** Null with `poe` = not recorded (#583). */
  poe_standard: PoeStandard | null;
}

export type FilledSlot =
  | { kind: "port"; id: string; printed: number | null; prefix: string }
  | { kind: "new"; key: string; printed: number | null; prefix: string };

/** An empty place remembers the slot Remove took out of it, so Restore puts
 *  that port back rather than a new one. */
export type Slot = FilledSlot | { kind: "hole"; was?: FilledSlot };

export interface DraftBlock {
  slots: Slot[];
  rows: 1 | 2;
  order: PanelBlock["order"];
  align: PanelBlock["align"];
  gap_after: boolean;
  defaults: Defaults;
}

export type Numbering = { kind: "none" } | { kind: "from"; n: number; prefix: string } | { kind: "custom" };

export interface SlotRef {
  block: number;
  index: number;
}

export type DraftPort = Pick<OverviewPort, "id" | "number" | "printed_number" | "number_prefix" | "role">;

/** Where an access point's built-in uplink (place 0, never a slot) is drawn:
 *  "lead" = first in the block whose slots start at place 1, a block of its
 *  own (as it was saved), or null = in no block, after the last one. */
export type Uplink = null | "lead" | PanelBlock;

const AP_UPLINK = 0;
const PLACE_MAX = 65535;

const isApUplink = (p: { number: number; role?: string }, kind: ApplianceKind | undefined) =>
  kind === "ap" && p.number === AP_UPLINK && p.role === "uplink";

/** A missing printed number (an offline copy from before #519) was the number. */
const printedOf = (p: { number: number; printed_number?: number | null }) =>
  p.printed_number === undefined ? p.number : p.printed_number;

const prefixOf = (p: { number_prefix?: string | null }) => p.number_prefix ?? "";

const numbered = (s: Slot): s is Extract<Slot, { printed: number | null }> => s.kind !== "hole";

/** Every number of the draft with what goes before it. */
const numbersOf = (blocks: DraftBlock[]) =>
  blocks.flatMap((b) => b.slots.flatMap((s) => (numbered(s) && s.printed !== null ? [{ n: s.printed, prefix: s.prefix }] : [])));

const withSlots = (b: DraftBlock, slots: Slot[]): DraftBlock => ({ ...b, slots });

const replaceBlock = (blocks: DraftBlock[], i: number, b: DraftBlock) => blocks.map((x, j) => (j === i ? b : x));

// ---- from the saved panel ------------------------------------------------

/** The draft of a saved layout: every place of every block becomes the port
 *  there, an empty place (`holes`) or a port to create; ports in no block
 *  go into one trailing block. An AP's intrinsic uplink is never a slot:
 *  where it is drawn is `uplinkOf`, and a block that held only it goes. */
export function draftFromSaved(
  ports: DraftPort[],
  blocks: PanelBlock[],
  kind: ApplianceKind,
  defaultsFor: (b: PanelBlock) => Defaults,
  newKey: () => string,
): DraftBlock[] {
  const byNumber = new Map(ports.map((p) => [p.number, p]));
  const placed = new Set<string>();
  const out: DraftBlock[] = blocks.map((b) => {
    const holes = new Set(b.holes ?? []);
    const slots: Slot[] = [];
    for (let n = b.first; n <= b.last; n++) {
      const p = byNumber.get(n);
      if (p && isApUplink(p, kind)) continue;
      if (holes.has(n)) slots.push({ kind: "hole" });
      else if (p) {
        placed.add(p.id);
        slots.push({ kind: "port", id: p.id, printed: printedOf(p), prefix: prefixOf(p) });
      } else slots.push({ kind: "new", key: newKey(), printed: n, prefix: "" });
    }
    return { slots, rows: b.rows, order: b.order, align: b.align, gap_after: b.gap_after, defaults: defaultsFor(b) };
  }).filter((b) => b.slots.length > 0);
  // A port in a hole's place is deleted by the next save, as before: it is
  // not in the draft.
  for (const b of blocks) for (const h of b.holes ?? []) { const p = byNumber.get(h); if (p) placed.add(p.id); }
  const outside = ports
    .filter((p) => !placed.has(p.id) && !isApUplink(p, kind))
    .sort((a, b) => a.number - b.number);
  if (outside.length) {
    if (out.length) out[out.length - 1] = { ...out[out.length - 1], gap_after: true };
    const rows: 1 | 2 = blocks.some((b) => b.rows === 2) && outside.length > 1 ? 2 : 1;
    const span: PanelBlock = {
      first: outside[0].number,
      last: outside[outside.length - 1].number,
      rows,
      order: "columns",
      align: null,
      gap_after: true,
      holes: [],
    };
    out.push({
      slots: outside.map((p) => ({ kind: "port", id: p.id, printed: printedOf(p), prefix: prefixOf(p) })),
      rows,
      order: "columns",
      align: null,
      gap_after: true,
      defaults: defaultsFor(span),
    });
  }
  return out;
}

/** Where the saved layout (or the default drawing) puts an AP's uplink:
 *  the block holding place 0 — "lead" when it holds more (or is the only
 *  block), else that block of its own. The old editor laid it out like any
 *  copper port, so a saved AP usually starts at 0. */
export function uplinkOf(ports: DraftPort[], blocks: PanelBlock[], kind: ApplianceKind): Uplink {
  if (!ports.some((p) => isApUplink(p, kind))) return null;
  const b = blocks.find((x) => x.first <= AP_UPLINK && AP_UPLINK <= x.last);
  if (!b) return null;
  return b.last > AP_UPLINK || blocks.length === 1 ? "lead" : { ...b, holes: [] };
}

// ---- numbers per block ---------------------------------------------------

/** None (no slot numbered), From N (slot i prints N + i after one prefix,
 *  empty places counted), or Custom (anything else). A block of empty places only is None. */
export function numberingOf(b: DraftBlock): Numbering {
  const slots = b.slots.map((s, i) => [s, i] as const).filter(([s]) => numbered(s)) as [
    Extract<Slot, { printed: number | null }>,
    number,
  ][];
  if (slots.every(([s]) => s.printed === null)) return { kind: "none" };
  if (slots.some(([s]) => s.printed === null)) return { kind: "custom" };
  const [s0, i0] = slots[0];
  const n = s0.printed! - i0;
  if (n >= 0 && slots.every(([s, i]) => s.printed === n + i && s.prefix === s0.prefix)) return { kind: "from", n, prefix: s0.prefix };
  return { kind: "custom" };
}

/** The number an empty place stands for under From N (shown muted), else null. */
export function holeNumber(b: DraftBlock, index: number): number | null {
  const num = numberingOf(b);
  return num.kind === "from" ? num.n + index : null;
}

export function setNumbering(b: DraftBlock, n: { kind: "none" } | { kind: "from"; n: number; prefix: string }): DraftBlock {
  return withSlots(
    b,
    b.slots.map((s, i) =>
      numbered(s) ? { ...s, ...(n.kind === "from" ? { printed: n.n + i, prefix: n.prefix } : { printed: null, prefix: "" }) } : s,
    ),
  );
}

/** What goes before the block's numbers (#636): "" = nothing, null = its
 *  ports don't agree (one was dragged in from another block). */
export function prefixOfBlock(b: DraftBlock): string | null {
  const all = new Set(numbersOf([b]).map((x) => x.prefix));
  return all.size > 1 ? null : ([...all][0] ?? "");
}

/** The number block `i` starts from with `prefix`: on from the other blocks
 *  that have it; a prefix of its own starts over, from 1, or from 0 on a
 *  device that counts from 0. */
export function startWith(blocks: DraftBlock[], i: number, prefix: string): number {
  const same = numbersOf(blocks.filter((_, k) => k !== i)).filter((x) => x.prefix === prefix);
  if (same.length) return Math.max(...same.map((x) => x.n)) + 1;
  return numbersOf(blocks).some((x) => x.n === 0) ? 0 : 1;
}

/** Give block `i` a prefix. Under From N the number is proposed again
 *  (`startWith`); numbers corrected by hand stay as they are. */
export function setPrefix(blocks: DraftBlock[], i: number, prefix: string): DraftBlock[] {
  const b = blocks[i];
  return replaceBlock(
    blocks,
    i,
    numberingOf(b).kind === "from"
      ? setNumbering(b, { kind: "from", n: startWith(blocks, i, prefix), prefix })
      : withSlots(b, b.slots.map((s) => (numbered(s) && s.printed !== null ? { ...s, prefix } : s))),
  );
}

// ---- count, split, regroup -----------------------------------------------

/** The number after the block's last one, and its prefix; null = its ports
 *  print none. Custom: on from the last numbered port's prefix. */
export function carryOn(b: DraftBlock): { n: number; prefix: string } | null {
  const num = numberingOf(b);
  if (num.kind === "none") return null;
  if (num.kind === "from") return { n: num.n + b.slots.length, prefix: num.prefix };
  const all = numbersOf([b]);
  const { prefix } = all[all.length - 1];
  return { n: Math.max(...all.filter((x) => x.prefix === prefix).map((x) => x.n)) + 1, prefix };
}

/** Grow with ports to create (numbered on from the block's numbering) or
 *  drop the trailing slots. `count` >= 1. */
export function setCount(b: DraftBlock, count: number, newKey: () => string): DraftBlock {
  const len = b.slots.length;
  if (count === len) return b;
  if (count < len) return withSlots(b, b.slots.slice(0, Math.max(1, count)));
  const next = carryOn(b);
  const added: Slot[] = Array.from({ length: count - len }, (_, i) => ({
    kind: "new",
    key: newKey(),
    printed: next && next.n + i,
    prefix: next?.prefix ?? "",
  }));
  return withSlots(b, [...b.slots, ...added]);
}

/** Cut a block after slot `afterIndex`; the second part keeps the block's
 *  settings, the first gets a gap after it. */
export function splitBlock(blocks: DraftBlock[], block: number, afterIndex: number): DraftBlock[] {
  const b = blocks[block];
  if (!b || afterIndex < 0 || afterIndex >= b.slots.length - 1) return blocks;
  const head = { ...b, slots: b.slots.slice(0, afterIndex + 1), gap_after: true };
  const tail = { ...b, slots: b.slots.slice(afterIndex + 1) };
  return [...blocks.slice(0, block), head, tail, ...blocks.slice(block + 1)];
}

/** The slots, in order, laid out by a preset's ranges over 1-based slot
 *  indexes; slots past the last range go into a trailing block. */
export function regroup(
  slotsInOrder: Slot[],
  ranges: PanelBlock[],
  defaultsFor: (b: PanelBlock) => Defaults,
): DraftBlock[] {
  const out: DraftBlock[] = [];
  let used = 0;
  for (const r of ranges) {
    const slots = slotsInOrder.slice(r.first - 1, r.last);
    if (!slots.length) continue;
    used = Math.max(used, r.last);
    out.push({ slots, rows: r.rows, order: r.order, align: r.align, gap_after: r.gap_after, defaults: defaultsFor(r) });
  }
  const rest = slotsInOrder.slice(used);
  if (rest.length) {
    const last = ranges[ranges.length - 1];
    const span: PanelBlock = last
      ? { ...last, first: used + 1, last: slotsInOrder.length, holes: [] }
      : { first: 1, last: slotsInOrder.length, rows: 1, order: "columns", align: null, gap_after: false, holes: [] };
    if (out.length) out[out.length - 1] = { ...out[out.length - 1], gap_after: true };
    out.push({ slots: rest, rows: span.rows, order: span.order, align: span.align, gap_after: false, defaults: defaultsFor(span) });
  }
  return out;
}

// ---- moving slots ---------------------------------------------------------

const slotAt = (blocks: DraftBlock[], r: SlotRef): Slot | undefined => blocks[r.block]?.slots[r.index];

export function swapSlots(blocks: DraftBlock[], a: SlotRef, b: SlotRef): DraftBlock[] {
  const sa = slotAt(blocks, a);
  const sb = slotAt(blocks, b);
  if (!sa || !sb || (a.block === b.block && a.index === b.index)) return blocks;
  return blocks.map((blk, i) =>
    i !== a.block && i !== b.block
      ? blk
      : withSlots(
          blk,
          blk.slots.map((s, j) => (i === a.block && j === a.index ? sb : i === b.block && j === b.index ? sa : s)),
        ),
  );
}

/** Take the slot at `from` out and put it beside the slot at `to`. A block
 *  left empty is dropped. */
export function insertSlot(blocks: DraftBlock[], from: SlotRef, to: SlotRef, side: "before" | "after"): DraftBlock[] {
  const s = slotAt(blocks, from);
  if (!s || !slotAt(blocks, to) || (from.block === to.block && from.index === to.index)) return blocks;
  let out = blocks.map((b, i) => (i === from.block ? withSlots(b, b.slots.filter((_, j) => j !== from.index)) : b));
  let target = { ...to };
  if (from.block === to.block && to.index > from.index) target.index -= 1;
  if (out[from.block].slots.length === 0) {
    out = out.filter((_, i) => i !== from.block);
    if (to.block > from.block) target = { ...target, block: target.block - 1 };
  }
  const at = side === "before" ? target.index : target.index + 1;
  const tb = out[target.block];
  return replaceBlock(out, target.block, withSlots(tb, [...tb.slots.slice(0, at), s, ...tb.slots.slice(at)]));
}

/** One step left or right: a swap inside the block, across its edge into
 *  the neighbour block (its end, or its start). */
export function moveStep(blocks: DraftBlock[], from: SlotRef, dir: -1 | 1): DraftBlock[] {
  const b = blocks[from.block];
  if (!b) return blocks;
  const to = from.index + dir;
  if (to >= 0 && to < b.slots.length) return swapSlots(blocks, from, { block: from.block, index: to });
  const nb = from.block + dir;
  if (nb < 0 || nb >= blocks.length) return blocks;
  return dir < 0
    ? insertSlot(blocks, from, { block: nb, index: blocks[nb].slots.length - 1 }, "after")
    : insertSlot(blocks, from, { block: nb, index: 0 }, "before");
}

// ---- empty places ----------------------------------------------------------

/** The port leaves; its place stays, empty, and remembers it. */
export function removePort(blocks: DraftBlock[], at: SlotRef): DraftBlock[] {
  const s = slotAt(blocks, at);
  if (!s || s.kind === "hole") return blocks;
  const b = blocks[at.block];
  const hole: Slot = { kind: "hole", was: s };
  return replaceBlock(blocks, at.block, withSlots(b, b.slots.map((x, j) => (j === at.index ? hole : x))));
}

/** An empty place gets its port back (the one Remove took out, else one to
 *  create). Under From N it takes N + index; otherwise the port keeps its
 *  own number (a block reads None as soon as its only numbered port is
 *  out), and a port to create gets none. */
export function restoreHole(blocks: DraftBlock[], at: SlotRef, newKey: () => string): DraftBlock[] {
  const s = slotAt(blocks, at);
  if (!s || s.kind !== "hole") return blocks;
  const b = blocks[at.block];
  const num = numberingOf(b);
  const own = num.kind === "from" ? { printed: num.n + at.index, prefix: num.prefix } : null;
  const back: Slot = s.was ? { ...s.was, ...own } : { kind: "new", key: newKey(), ...(own ?? { printed: null, prefix: "" }) };
  return replaceBlock(blocks, at.block, withSlots(b, b.slots.map((x, j) => (j === at.index ? back : x))));
}

/** The empty place itself leaves; a block left empty goes with it. */
export function removePlace(blocks: DraftBlock[], at: SlotRef): DraftBlock[] {
  const s = slotAt(blocks, at);
  if (!s || s.kind !== "hole") return blocks;
  const b = blocks[at.block];
  const slots = b.slots.filter((_, j) => j !== at.index);
  return slots.length ? replaceBlock(blocks, at.block, withSlots(b, slots)) : blocks.filter((_, i) => i !== at.block);
}

// ---- checks ----------------------------------------------------------------

/** The first number two slots would share after the same prefix (the API
 *  refuses it), as the device says it ("1/2/1"), else null. */
export function printedProblem(blocks: DraftBlock[]): string | null {
  const seen = new Set<string>();
  for (const { n, prefix } of numbersOf(blocks)) {
    const key = JSON.stringify([prefix, n]);
    if (seen.has(key)) return `${prefix}${n}`;
    seen.add(key);
  }
  return null;
}

/** Port id → its rank among the unnumbered ports of its media, left to
 *  right; only for groups of two or more. Twin of `routers/_port_name.py`
 *  for the editor's draft and the pickers that hold CRUD rows — keep the
 *  two in step. Here rather than in `lib/ports.ts` so the scratch checks
 *  can load it (that module imports i18n). */
export function unnumberedIndexes(
  ports: {
    id: string;
    number: number;
    // Missing (an offline copy from before #519) = numbered.
    printed_number?: number | null;
    media?: string | null;
    role?: string;
  }[],
  kind?: ApplianceKind,
): Map<string, number> {
  const groups = new Map<string, typeof ports>();
  for (const p of ports) {
    if (p.printed_number !== null || isApUplink(p, kind)) continue;
    const key = p.media ?? "";
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const out = new Map<string, number>();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    [...members].sort((a, b) => a.number - b.number).forEach((p, i) => out.set(p.id, i + 1));
  }
  return out;
}

// ---- the save ------------------------------------------------------------

export interface DraftPlan {
  /** Port id or new key → place. */
  places: Map<string, number>;
  /** first / last / holes in places, the settings copied. */
  layout: PanelBlock[];
  port_numbers: { port_id: string; number: number }[];
  range_defaults: { first: number; last: number; speed: PortSpeed | null; media: PortMedia | null; poe: boolean; poe_standard: PoeStandard | null }[];
  printed_numbers: { number: number; printed_number: number | null; number_prefix: string }[];
  /** Draft block → the place its first slot takes. */
  bases: number[];
  /** Layout block → its draft block (null: an AP's uplink on its own). */
  blockOf: (number | null)[];
}

/** Places for every slot, moving as few ports as possible. Each block is
 *  one contiguous run (the API gives every place inside a block a port or
 *  an empty place), never on 0 on an access point (its uplink's) and never
 *  such that a port or a port to create lands on the place of a port the
 *  draft dropped — that port is deleted by staying outside every block or
 *  on an empty place, and would otherwise collide or be kept.
 *
 *  When every block still holds its ports where they are (a save that
 *  changes nothing, numbers or rows only, ports to create at a block's
 *  end), those places are kept whatever order the blocks are in — the
 *  default drawing puts a management port first. Otherwise places are
 *  walked left to right, strictly increasing: each block starts where most
 *  of its ports already are (ties: the leftmost port's), else after the
 *  previous block. An AP's uplink (`uplink`) is drawn first in the block
 *  that starts at place 1 — the walk starts the first block there — else
 *  on its own before every block. */
export function planDraft(blocks: DraftBlock[], ports: DraftPort[], kind: ApplianceKind, uplink: Uplink = null): DraftPlan {
  const byId = new Map(ports.map((p) => [p.id, p]));
  const inDraft = new Set(blocks.flatMap((b) => b.slots.flatMap((s) => (s.kind === "port" ? [s.id] : []))));
  const dropped = new Set(ports.filter((p) => !inDraft.has(p.id)).map((p) => p.number));
  const floor = kind === "ap" ? AP_UPLINK + 1 : 0;
  const fits = (b: DraftBlock, base: number) =>
    base >= floor &&
    base + b.slots.length - 1 <= PLACE_MAX &&
    b.slots.every((s, i) => s.kind === "hole" || !dropped.has(base + i));
  // Each port slot's vote: the base that keeps its port where it is.
  const votesOf = (b: DraftBlock) =>
    b.slots.flatMap((s, i) => {
      const p = s.kind === "port" ? byId.get(s.id) : undefined;
      return p ? [p.number - i] : [];
    });

  const kept = (): number[] | null => {
    const own = blocks.map((b) => [...new Set(votesOf(b))]);
    if (own.some((v) => v.length > 1) || own.every((v) => v.length === 0)) return null;
    // A block with no port of its own (only ports to create) goes after
    // every place in use.
    let top = Math.max(floor - 1, ...own.flatMap((v, k) => (v.length ? [v[0] + blocks[k].slots.length - 1] : [])));
    const bases = own.map((v, k) => {
      if (v.length) return v[0];
      const base = top + 1;
      top += blocks[k].slots.length;
      return base;
    });
    if (!blocks.every((b, k) => fits(b, bases[k]))) return null;
    const runs = bases.map((base, k) => [base, base + blocks[k].slots.length - 1]).sort((x, y) => x[0] - y[0]);
    return runs.every((r, i) => i === 0 || r[0] > runs[i - 1][1]) ? bases : null;
  };

  const walked = (): number[] => {
    let prev = floor - 1;
    return blocks.map((b, k) => {
      const votes = new Map<number, number>(); // insertion order = leftmost first
      for (const base of votesOf(b)) if (base > prev) votes.set(base, (votes.get(base) ?? 0) + 1);
      const ranked = [...votes.entries()].sort((x, y) => y[1] - x[1]).map(([base]) => base); // stable: ties keep order
      if (k === 0 && uplink !== null) ranked.unshift(floor);
      let base = ranked.find((c) => c > prev && fits(b, c)) ?? prev + 1;
      // Past 65535 nothing fits: the block runs past it and layoutProblem
      // says so, instead of the loop never ending.
      while (!fits(b, base) && base <= PLACE_MAX) base++;
      prev = base + b.slots.length - 1;
      return base;
    });
  };

  const bases = kept() ?? walked();
  const places = new Map<string, number>();
  const layout: PanelBlock[] = [];
  const blockOf: (number | null)[] = [];
  const port_numbers: DraftPlan["port_numbers"] = [];
  const range_defaults: DraftPlan["range_defaults"] = [];
  const printed_numbers: DraftPlan["printed_numbers"] = [];
  const alone = (b: DraftBlock): PanelBlock =>
    uplink !== null && uplink !== "lead"
      ? { ...uplink, first: AP_UPLINK, last: AP_UPLINK, holes: [] }
      : { first: AP_UPLINK, last: AP_UPLINK, rows: 1, order: "columns", align: b.rows === 2 ? "middle" : null, gap_after: false, holes: [] };
  let uplinkDrawn = uplink === null;

  blocks.forEach((b, k) => {
    const base = bases[k];
    let first = base;
    if (!uplinkDrawn && base === floor) {
      uplinkDrawn = true;
      if (uplink === "lead") first = AP_UPLINK;
      else {
        layout.push(alone(b));
        blockOf.push(null);
      }
    }
    const holes: number[] = [];
    b.slots.forEach((s, i) => {
      const place = base + i;
      if (s.kind === "hole") {
        holes.push(place);
        return;
      }
      if (s.kind === "port") {
        places.set(s.id, place);
        const p = byId.get(s.id);
        if (p && p.number !== place) port_numbers.push({ port_id: s.id, number: place });
        if (!p || s.printed !== printedOf(p) || s.prefix !== prefixOf(p))
          printed_numbers.push({ number: place, printed_number: s.printed, number_prefix: s.prefix });
      } else {
        places.set(s.key, place);
        printed_numbers.push({ number: place, printed_number: s.printed, number_prefix: s.prefix });
      }
    });
    const last = base + b.slots.length - 1;
    layout.push({ first, last, rows: b.rows, order: b.order, align: b.align, gap_after: b.gap_after, holes });
    blockOf.push(k);
    range_defaults.push({
      first: base,
      last,
      speed: (b.defaults.speed || null) as PortSpeed | null,
      media: (b.defaults.media || null) as PortMedia | null,
      poe: b.defaults.poe,
      poe_standard: b.defaults.poe_standard,
    });
  });
  if (!uplinkDrawn && blocks.length) {
    layout.unshift(alone(blocks[0]));
    blockOf.unshift(null);
  }
  return { places, layout, port_numbers, range_defaults, printed_numbers, bases, blockOf };
}
