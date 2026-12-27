/**
 * The geometry of the Cabling drawing (#698), with nothing drawn: how the
 * boxes of a panel's ports stand in their fan, at which height each cable
 * turns, and how the panels share out in rows. `cabling.ts` draws with it.
 *
 * Every cable is made of right angles. Between the channel and the boxes each
 * one turns on a level of its own, so that no two run on each other.
 *
 * Two layouts. `wide`: every box beside the next, every panel on one row.
 * `compact`: the boxes of a fan stand in stacks, each beside the lanes its
 * cables run down, and the panels take as many rows as bring the drawing near
 * the shape of a screen.
 */
export const CABLING_LAYOUTS = ["compact", "wide"] as const;
export type CablingLayout = (typeof CABLING_LAYOUTS)[number];
/** The width over the height that a compact drawing aims at. */
export const COMPACT_SHAPE = 1.5;

export type Span = [number, number];

/** Between two boxes of a fan, and between two of a stack. */
export const BOXGAP = 24;
const TIERGAP = 22;
/** Between the levels cables turn on; the first one, past the channel; the
 *  last stretch, into a box. */
const LEVEL = 12, LEVEL0 = 10;
export const STUB = 22;
/** Between two lanes of a stack, and what is left of its first one and right
 *  of its last. */
const LANE = 12, LANE_L = 6, LANE_R = 4;
/** How tall a stack gets: it starts at `from`, and grows while its fan is
 *  wider than the panel. */
const TALL = { from: 340, step: 90, to: 700 };
/** Two cables closer than this read as one. */
const NEAR = 5;

/** How far from the channel a level is. */
export const levelY = (level: number) => LEVEL0 + level * LEVEL;
/** What the levels take between the channel and the boxes. */
export const levelsH = (levels: number[]) => levelY(Math.max(-1, ...levels) + 1) + STUB;

/** A cable of a fan: the x it leaves the panel at, the x it reaches its box at. */
export interface Wire { px: number; hx: number }
export interface TurnedWire extends Wire { level: number }

/** The level each cable of a fan turns on (0 is the nearest to the panel, -1
 *  a cable that goes straight), the ports and the boxes both in order: none
 *  of them cross. */
export function fanLevels(ws: Wire[]): number[] {
  const levels: number[] = ws.map((w) => (Math.abs(w.px - w.hx) < 1 ? -1 : 0));
  const lo = (w: Wire) => Math.min(w.px, w.hx), hi = (w: Wire) => Math.max(w.px, w.hx);
  const over = (i: number, before: number[]) => {
    for (const j of before) {
      if (lo(ws[i]) < hi(ws[j]) + 10 && hi(ws[i]) > lo(ws[j]) - 10) levels[i] = Math.max(levels[i], levels[j] + 1);
    }
  };
  const turning = ws.map((_, i) => i).filter((i) => levels[i] >= 0);
  const left = turning.filter((i) => ws[i].hx < ws[i].px), right = turning.filter((i) => ws[i].hx > ws[i].px).reverse();
  for (const side of [left, right]) side.forEach((i, k) => over(i, side.slice(0, k)));
  return levels;
}

/** The level for one more cable among the `placed` ones: where it runs along
 *  none of them and crosses the fewest, `full` being the x of the cables that
 *  go through every level. */
export function levelAmong(placed: TurnedWire[], { px, hx }: Wire, full: number[]): number {
  const lo = Math.min(px, hx), hi = Math.max(px, hx), n = Math.max(-1, ...placed.map((w) => w.level)) + 1;
  const within = (v: number) => v > lo && v < hi, near = (p: number, q: number) => Math.abs(p - q) < NEAR;
  let best = n, least = Infinity;
  for (let t = 0; t <= n; t++) {
    let bad = full.filter(within).length;
    for (const w of placed) {
      const wlo = Math.min(w.px, w.hx), whi = Math.max(w.px, w.hx), over = (v: number) => v > wlo && v < whi;
      if (w.level === t && wlo < hi + 10 && whi > lo - 10) bad += 1000;
      if ((near(w.hx, px) && w.level < t) || (near(w.px, hx) && w.level > t) || near(w.hx, hx) || near(w.px, px)) bad += 500;
      if ((w.level > t && within(w.px)) || (w.level < t && within(w.hx))) bad++;
      if ((w.level < t && over(px)) || (w.level > t && over(hx))) bad++;
    }
    if (bad < least) {
      least = bad;
      best = t;
    }
  }
  return best;
}

/** A box of a fan. `w` and `h + extra` are what it takes with all that hangs
 *  from it, `size` the box itself, `claim` the width it keeps. The rest is
 *  where the layout puts it. */
export interface FanBox {
  size: { w: number; h: number };
  w: number;
  h: number;
  extra: number;
  claim: number;
  /** Never in a stack: something goes on beyond it. */
  alone: boolean;
  /** Its cables besides the one to its port. */
  spare: number;
  x: number;
  /** In a stack: how far beyond the nearest box of it. */
  dy: number;
  /** In a stack: the x its cable runs down at, and its further ones'. */
  lane: { x: number; more: number[] } | null;
}
/** Boxes one beyond the other; `lanes` is the width at their left that their
 *  cables run down in, none for a box by itself. */
export interface Stack<T extends FanBox> { boxes: T[]; lanes: number; w: number }

const tall = (b: FanBox) => b.h + b.extra + TIERGAP;
const stack = <T extends FanBox>(boxes: T[]): Stack<T> => {
  if (boxes.length === 1) return { boxes, lanes: 0, w: boxes[0].claim };
  const lanes = LANE_L + boxes.reduce((n, b) => n + 1 + b.spare, 0) * LANE + LANE_R;
  return { boxes, lanes, w: lanes + Math.max(...boxes.map((b) => b.claim)) };
};
export const fanW = (stacks: Stack<FanBox>[]) => stacks.reduce((t, s) => t + s.w, 0) + Math.max(0, stacks.length - 1) * BOXGAP;

/** A run of boxes in as many stacks as `cap` asks for, as even as they come. */
function pour<T extends FanBox>(run: T[], cap: number): Stack<T>[] {
  const fill = (max: number) => {
    const out: T[][] = [];
    let h = Infinity;
    for (const b of run) {
      if (h + tall(b) > max) {
        out.push([]);
        h = 0;
      }
      out[out.length - 1].push(b);
      h += tall(b);
    }
    return out;
  };
  const n = fill(cap).length;
  let even = Math.max(...run.map(tall));
  while (fill(even).length > n) even += 10;
  return fill(even).map(stack);
}

/** The stacks of a fan, over (or under) a panel `panelW` wide. */
export function stackFan<T extends FanBox>(fan: T[], layout: CablingLayout, panelW: number): Stack<T>[] {
  if (layout === "wide") return fan.map((b) => stack([b]));
  const runs: T[][] = [];
  fan.forEach((b, i) => {
    if (!i || b.alone || fan[i - 1].alone) runs.push([]);
    runs[runs.length - 1].push(b);
  });
  const upTo = (cap: number) => runs.flatMap((run) => pour(run, cap));
  let cap = TALL.from, out = upTo(cap);
  while (cap < TALL.to && fanW(out) > panelW) out = upTo((cap += TALL.step));
  return out;
}

/** The x of a stack's lanes when it starts at `x`, box by box, each box's own
 *  first, and where its boxes start: a lane steps aside where it would run
 *  along another cable's port. */
function lanesAt<T extends FanBox>(boxes: T[], x: number, portX: (b: T) => number, ports: number[]) {
  let at = x + LANE_L;
  const ins = boxes.map((b) =>
    Array.from({ length: 1 + b.spare }, (_, k) => {
      const own = k ? null : portX(b);
      if (own != null && own >= at && own - at < NEAR) at = own;
      for (let p; (p = ports.find((p) => p !== own && Math.abs(p - at) < NEAR)) != null; ) at = p + NEAR;
      const lane = at;
      at += LANE;
      return lane;
    }),
  );
  return { ins, end: at + LANE_R };
}

/** Puts the stacks between `lo` and `hi`, each as near its ports (`portX`)
 *  as its neighbours let it. `ports` are the x of every cable that leaves the
 *  panel on this side: a stack moves a little so that none of its cables runs
 *  along one of them, and one that is nearly straight is straight. Returns
 *  what the fan takes. */
export function placeFan<T extends FanBox>(stacks: Stack<T>[], portX: (b: T) => number, ports: number[], lo: number, hi: number): Span {
  const at = stacks.map((s) => s.boxes.reduce((t, b) => t + portX(b), 0) / s.boxes.length - (s.lanes || s.w) / 2);
  at.forEach((x, i) => (at[i] = Math.max(x, i ? at[i - 1] + stacks[i - 1].w + BOXGAP : lo)));
  for (let i = at.length - 1; i >= 0; i--) at[i] = Math.min(at[i], (i === at.length - 1 ? hi : at[i + 1] - BOXGAP) - stacks[i].w);
  let edge = -Infinity, from = 0;
  stacks.forEach((s, i) => {
    const wanted = Math.max(at[i], edge);
    /** Where its cables come in, box by box, and where its boxes start. */
    const inAt = (x: number) =>
      s.lanes
        ? lanesAt(s.boxes, x, portX, ports)
        : { ins: s.boxes.map((b) => Array.from({ length: 1 + b.spare }, (_, k) => x + b.claim / 2 + (k ? spareX(b, k) : 0))), end: x };
    const cost = (x: number) => {
      const { ins, end } = inAt(x);
      let bad = Math.abs(x - wanted) + (end - x - s.lanes);
      s.boxes.forEach((b, k) => {
        const own = portX(b), off = Math.abs(own - ins[k][0]);
        bad += off < 0.5 ? -40 : off < 20 ? 30 : 0;
        ins[k].forEach((v, n) => {
          for (const p of ports) {
            const d = Math.abs(p - v);
            if (n === 0 && p === own && d < 0.5) continue;
            bad += d < NEAR ? 100 : d < 7 ? 20 : 0;
          }
        });
      });
      return bad;
    };
    const tries = [...Array.from({ length: 41 }, (_, k) => wanted + k - 13), ...s.boxes.map((b, k) => wanted + portX(b) - inAt(wanted).ins[k][0])];
    const x = tries.filter((v) => v >= wanted - 13 && v <= wanted + 28 && v >= edge - 10).reduce((q, v) => (cost(v) < cost(q) ? v : q), wanted);
    const { ins, end } = inAt(x);
    let dy = 0;
    for (let k = s.boxes.length - 1; k >= 0; k--) {
      const b = s.boxes[k];
      b.dy = dy;
      dy += tall(b);
      b.lane = s.lanes ? { x: ins[k][0], more: ins[k].slice(1) } : null;
      // past the lanes with all that hangs from it, never over them
      b.x = s.lanes ? end : x + (b.claim - b.w) / 2;
    }
    if (!i) from = x;
    edge = (s.lanes ? end + s.w - s.lanes : x + s.w) + BOXGAP;
  });
  return [from, edge - BOXGAP];
}

/** Where the `k`th further cable of a box by itself comes in, right of its
 *  middle: closer to each other when they are many, never on each other. */
export const spareX = (b: { size: { w: number }; spare: number }, k: number) => 16 + k * Math.min(14, (b.size.w / 2 - 24) / Math.max(1, b.spare));

/** The row of each panel, in their order: of every number of rows, each as even
 *  as it comes, the one whose drawing is nearest the wanted shape. `gap` is
 *  what stands between two panels, `rest` the height there is anyway. */
export function splitRows(cols: { w: number; h: number }[], layout: CablingLayout, gap: number, rest: number): number[] {
  if (layout === "wide" || cols.length < 2) return cols.map(() => 0);
  const fill = (max: number) => {
    const rows: number[] = [];
    let row = 0, x = 0, w = 0, h = 0, H = rest;
    cols.forEach((c, i) => {
      if (i && x + gap + c.w > max) {
        row++;
        H += h;
        h = x = 0;
      }
      x += (x ? gap : 0) + c.w;
      h = Math.max(h, c.h);
      w = Math.max(w, x);
      rows.push(row);
    });
    return { rows, n: row + 1, off: Math.abs(Math.log(w / (H + h) / COMPACT_SHAPE)) };
  };
  // Every width a row can have, the narrowest first: the first one to give a
  // number of rows is the one that shares them out best.
  const widths = new Set<number>(), widest = Math.max(...cols.map((c) => c.w));
  cols.forEach((_, i) => {
    let w = -gap;
    for (const c of cols.slice(i)) if ((w += gap + c.w) >= widest) widths.add(w);
  });
  let best = fill(Infinity), n = Infinity;
  for (const w of [...widths].sort((a, b) => a - b)) {
    const f = fill(w);
    if (f.n >= n) continue;
    n = f.n;
    if (f.off < best.off) best = f;
  }
  return best.rows;
}
