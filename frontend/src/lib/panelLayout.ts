import type { ApplianceKind, OverviewPort, PanelBlock, PanelLayout } from "@/api/schemas";
import i18n from "@/i18n";
import { isCopper } from "@/lib/appliances";
import { isCellularMedia } from "@/api/schemas";
import { isIntrinsicUplink } from "@/lib/ports";

/**
 * Front-panel geometry. A saved layout is blocks of port-NUMBER ranges, left
 * to right (`models.PanelLayout`); without one, the default is all copper,
 * then all cages, then the cellular modems (#361, a pill each). Either way the panel is resolved here into grid tracks and
 * cells, so the detail page, the card thumbnail and the layout editor draw
 * exactly the same thing.
 */

type Port = Pick<OverviewPort, "id" | "number" | "media" | "role">;

export interface Group<P extends Port = Port> {
  ports: P[];
  rows: 1 | 2;
  order: PanelBlock["order"];
  align: "top" | "middle" | "bottom" | null;
  gapAfter: boolean;
  /** Index of the saved block it comes from; null for the default drawing
   *  and for the ports no block covers. */
  block: number | null;
  /** Its empty places (#511): hole numbers with no port, drawn in place. */
  holes: number[];
}

export type Track = "copper" | "cage" | "cell" | "gap";

/** What a port is drawn as: copper, a cage, or a cellular modem's pill. */
export const portShape = (p: Pick<Port, "media">): "copper" | "cage" | "cell" =>
  isCellularMedia(p.media) ? "cell" : isCopper(p) ? "copper" : "cage";

export interface Cell<P extends Port = Port> {
  port: P;
  col: number; // 1-based grid column
  row: number; // 1-based grid row
  /** A lone port centred across both rows. */
  span: boolean;
}

/** An empty place a block keeps for a removed port (#511). */
export interface HoleCell {
  number: number;
  block: number;
  col: number;
  row: number;
}

export interface ResolvedPanel<P extends Port = Port> {
  rows: 1 | 2;
  tracks: Track[];
  cells: Cell<P>[];
  holes: HoleCell[];
  /** Per group, the grid columns it fills (for the editor's split handles). */
  groups: { group: Group<P>; cols: number[] }[];
  /** Ports no saved block covers (always drawn, after the last block). */
  unplaced: P[];
}

const byNumber = <P extends Port>(a: P, b: P) => a.number - b.number;

/** The default drawing: management ports alone first (so they never shift
 *  the 1-over-2 pairs), then all copper (two rows past 8), then all cages
 *  (two rows when the copper is). */
function defaultGroups<P extends Port>(ports: P[]): Group<P>[] {
  const mgmt = ports.filter((p) => p.role === "mgmt").sort(byNumber);
  const data = ports.filter((p) => p.role !== "mgmt");
  const copper = data.filter((p) => portShape(p) === "copper").sort(byNumber);
  const cages = data.filter((p) => portShape(p) === "cage").sort(byNumber);
  const cells = data.filter((p) => portShape(p) === "cell").sort(byNumber);
  const rows = copper.length > 8 ? 2 : 1;
  const out: Group<P>[] = mgmt.map((p) => ({
    ports: [p],
    rows: 1,
    order: "columns",
    align: rows === 2 ? "middle" : null,
    gapAfter: true,
    block: null,
    holes: [],
  }));
  if (copper.length) out.push({ ports: copper, rows, order: "columns", align: null, gapAfter: true, block: null, holes: [] });
  if (cages.length)
    out.push({ ports: cages, rows: rows === 2 && cages.length > 1 ? 2 : 1, order: "columns", align: null, gapAfter: true, block: null, holes: [] });
  if (cells.length) out.push({ ports: cells, rows: 1, order: "columns", align: rows === 2 ? "middle" : null, gapAfter: true, block: null, holes: [] });
  return out;
}

function groupsFor<P extends Port>(ports: P[], layout: PanelLayout | null | undefined): { groups: Group<P>[]; unplaced: P[] } {
  if (!layout || layout.blocks.length === 0) return { groups: defaultGroups(ports), unplaced: [] };
  const placed = new Set<string>();
  const groups = layout.blocks.map((b, block) => {
    const inBlock = ports.filter((p) => p.number >= b.first && p.number <= b.last && !placed.has(p.id)).sort(byNumber);
    inBlock.forEach((p) => placed.add(p.id));
    // A port still on a hole (the plain layout update only draws) is drawn.
    const taken = new Set(inBlock.map((p) => p.number));
    const holes = (b.holes ?? []).filter((n) => n >= b.first && n <= b.last && !taken.has(n));
    return { ports: inBlock, rows: b.rows, order: b.order, align: b.align, gapAfter: b.gap_after, block, holes } as Group<P>;
  });
  const unplaced = ports.filter((p) => !placed.has(p.id)).sort(byNumber);
  // Never hide a port: whatever no block covers is drawn after the last one.
  if (unplaced.length) {
    const rows = groups.some((g) => g.rows === 2) && unplaced.length > 1 ? 2 : 1;
    groups.push({ ports: unplaced, rows, order: "columns", align: null, gapAfter: true, block: null, holes: [] });
  }
  return { groups, unplaced };
}

export function resolvePanel<P extends Port>(ports: P[], layout: PanelLayout | null | undefined): ResolvedPanel<P> {
  const { groups, unplaced } = groupsFor(ports, layout);
  const shown = groups.filter((g) => g.ports.length > 0);
  const rows: 1 | 2 = shown.some((g) => g.rows === 2) ? 2 : 1;
  const tracks: Track[] = [];
  const cells: Cell<P>[] = [];
  const holes: HoleCell[] = [];
  const out: ResolvedPanel<P>["groups"] = [];

  shown.forEach((g, gi) => {
    // The block's places in number order: its ports and its holes.
    const items: (P | number)[] = [...g.ports, ...g.holes].sort(
      (x, y) => (typeof x === "number" ? x : x.number) - (typeof y === "number" ? y : y.number)
    );
    const n = items.length;
    const cols = g.rows === 2 ? Math.ceil(n / 2) : n;
    const start = tracks.length; // 0-based index of this group's first column
    // a column is as wide as its widest port: a pill, else a cage, else copper
    const colKind = Array.from({ length: cols }, (): Track => "copper");
    items.forEach((item, i) => {
      let c: number, r: number, span = false;
      if (g.rows === 2) {
        [c, r] = g.order === "rows" ? [i % cols, Math.floor(i / cols)] : [Math.floor(i / 2), i % 2];
        // 2 over 1: the same columns, the first port of each on the lower row.
        if (g.order === "columns_odd_bottom") r = 1 - r;
        r += 1;
      } else {
        c = i;
        if (rows === 2 && g.align === "bottom") r = 2;
        else if (rows === 2 && g.align === "middle") [r, span] = [1, true];
        else r = 1;
      }
      if (typeof item === "number") {
        holes.push({ number: item, block: g.block!, col: start + c + 1, row: r });
        return;
      }
      const shape = portShape(item);
      if (shape === "cell" || (shape === "cage" && colKind[c] === "copper")) colKind[c] = shape;
      cells.push({ port: item, col: start + c + 1, row: r, span });
    });
    colKind.forEach((k) => tracks.push(k));
    out.push({ group: g, cols: Array.from({ length: cols }, (_, k) => start + k + 1) });
    if (g.gapAfter && gi < shown.length - 1) tracks.push("gap");
  });
  return { rows, tracks, cells, holes, groups: out, unplaced };
}

// ---- Editor helpers --------------------------------------------------

const block = (first: number, last: number, rows: 1 | 2, extra: Partial<PanelBlock> = {}): PanelBlock => ({
  first,
  last,
  rows,
  order: "columns",
  align: null,
  gap_after: true,
  holes: [],
  ...extra,
});

export type PresetId = "default" | "blocks12" | "blocks8" | "single";
export const PRESETS: PresetId[] = ["default", "blocks12", "blocks8", "single"];

/** A preset as explicit blocks: management ports first, each alone; then
 *  runs of the same media (copper / cage) in number order, chunked for the
 *  block presets. A hole in the numbering ends a run too: a block's range IS
 *  the ports it holds (#177), so spanning the hole would create them. */
export function presetBlocks(ports: Port[], id: PresetId): PanelBlock[] {
  const sorted = [...ports].sort(byNumber);
  const mgmt = sorted.filter((p) => p.role === "mgmt");
  const data = sorted.filter((p) => p.role !== "mgmt");
  const copperCount = data.filter(isCopper).length;
  const twoRows = id !== "single" && copperCount > 8;
  const runs: Port[][] = [];
  for (const p of data) {
    const last = runs[runs.length - 1];
    if (last && portShape(last[0]) === portShape(p) && last[last.length - 1].number === p.number - 1) last.push(p);
    else runs.push([p]);
  }
  const chunk = id === "blocks12" ? 12 : id === "blocks8" ? 8 : Infinity;
  const out: PanelBlock[] = mgmt.map((p) => block(p.number, p.number, 1, { align: twoRows ? "middle" : null }));
  for (const run of runs) {
    const copper = portShape(run[0]) === "copper";
    const size = copper ? chunk : Infinity;
    for (let i = 0; i < run.length; i += size) {
      const part = run.slice(i, i + size);
      const rows: 1 | 2 = twoRows && part.length > 1 ? 2 : 1;
      out.push(block(part[0].number, part[part.length - 1].number, rows));
    }
  }
  if (out.length) out[out.length - 1] = { ...out[out.length - 1], gap_after: false };
  return out;
}

/** Split block `index` right after port `afterNumber`: the left part keeps
 *  a gap, the right part inherits the block's own settings (and anything a
 *  draft carries on it, like the editor's new-port defaults). */
export function splitBlock<B extends PanelBlock>(blocks: B[], index: number, afterNumber: number): B[] {
  const b = blocks[index];
  if (!b || afterNumber < b.first || afterNumber >= b.last) return blocks;
  const holes = b.holes ?? [];
  return [
    ...blocks.slice(0, index),
    { ...b, last: afterNumber, gap_after: true, holes: holes.filter((n) => n <= afterNumber) },
    { ...b, first: afterNumber + 1, holes: holes.filter((n) => n > afterNumber) },
    ...blocks.slice(index + 1),
  ];
}

/** The most ports a saved panel may hold (`models.PANEL_PORTS_MAX`). */
export const PANEL_PORTS_MAX = 1024;

/** What is wrong with a draft, in the server's terms (null = savable). */
export function layoutProblem(blocks: PanelBlock[]): string | null {
  if (blocks.length === 0) return i18n.t("appliances:layout.problem.empty");
  for (const [i, b] of blocks.entries()) {
    if (!Number.isInteger(b.first) || !Number.isInteger(b.last)) return i18n.t("appliances:layout.problem.whole", { n: i + 1 });
    if (b.first < 0 || b.last > 65535) return i18n.t("appliances:layout.problem.range", { n: i + 1 });
    if (b.first > b.last) return i18n.t("appliances:layout.problem.reversed", { n: i + 1 });
    const holes = new Set((b.holes ?? []).filter((n) => n >= b.first && n <= b.last));
    if (holes.size === b.last - b.first + 1) return i18n.t("appliances:layout.problem.allHoles", { n: i + 1 });
  }
  const spans = blocks.map((b, i) => ({ ...b, i })).sort((a, b) => a.first - b.first);
  for (let k = 1; k < spans.length; k++) {
    if (spans[k].first <= spans[k - 1].last)
      return i18n.t("appliances:layout.problem.overlap", { a: spans[k - 1].i + 1, b: spans[k].i + 1 });
  }
  // Disjoint by now, so the lengths add up to the ports the panel holds.
  if (blocks.reduce((n, b) => n + b.last - b.first + 1 - (b.holes?.length ?? 0), 0) > PANEL_PORTS_MAX)
    return i18n.t("appliances:layout.problem.max", { max: PANEL_PORTS_MAX });
  return null;
}

export interface PanelPlan<P extends Port> {
  /** Ports that stay: inside a block, or an access point's uplink. */
  kept: P[];
  /** Numbers inside a block with no port yet: created on save. */
  added: number[];
  /** Ports outside every block, or on a hole: deleted on save. */
  removed: P[];
}

/** What saving `blocks` does to the ports: the server's rule for
 *  PUT /api/appliances/{id}/panel (#177). An AP's uplink is never touched.
 *  Only for a valid draft (`layoutProblem` null). */
export function panelPlan<P extends Port>(ports: P[], blocks: PanelBlock[], kind: ApplianceKind): PanelPlan<P> {
  const inBlock = (n: number) => blocks.some((b) => n >= b.first && n <= b.last && !(b.holes ?? []).includes(n));
  const intrinsic = (p: P) => isIntrinsicUplink(p, kind);
  const kept = ports.filter((p) => intrinsic(p) || inBlock(p.number)).sort(byNumber);
  const removed = ports.filter((p) => !intrinsic(p) && !inBlock(p.number)).sort(byNumber);
  const have = new Set(ports.map((p) => p.number));
  const added: number[] = [];
  for (const b of [...blocks].sort((x, y) => x.first - y.first))
    for (let n = b.first; n <= b.last; n++)
      if (!have.has(n) && !(b.holes ?? []).includes(n) && !(kind === "ap" && n === 0)) added.push(n);
  return { kept, added, removed };
}

/** Drag `fromId` onto `toId` in `line` (the panel's ports in number order,
 *  #512): it takes that place and the ports in between shift by one, like a
 *  sortable list. The numbers themselves stay (holes stay put): what comes
 *  back is the number each port of the line ends up on. */
export function moveInLine<P extends Port>(line: P[], fromId: string, toId: string): Map<string, number> {
  const slots = line.map((p) => p.number).sort((x, y) => x - y);
  const order = [...line].sort(byNumber);
  const from = order.findIndex((p) => p.id === fromId);
  const to = order.findIndex((p) => p.id === toId);
  const out = new Map<string, number>();
  if (from < 0 || to < 0 || from === to) return out;
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  order.forEach((p, i) => out.set(p.id, slots[i]));
  return out;
}
