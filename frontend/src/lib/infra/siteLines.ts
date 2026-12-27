import type { Rect } from "@/lib/infra/draw";

/**
 * Where the lines between the sites of a Cabling drawing run (#698): the site
 * VPNs, box to box, and the drops of the meshes beside a column. Pure
 * geometry, nothing is drawn. A line goes round the sites that aren't its
 * own, off the Internet clouds, and never along another line.
 */
export type Point = [number, number];
/** A straight piece: along x or y at `at`, from `lo` to `hi`. */
export interface Piece { v: boolean; at: number; lo: number; hi: number }

/** How far from a box a line may run along it. */
const LANES = [12, 24, 46, 58, 82, 106];
/** Two lines closer than this read as one. */
const APART = 11;
/** What a turn costs, in length. */
const TURN = 150;

export const piecesOf = (path: Point[]): Piece[] =>
  path.slice(1).flatMap(([x, y], i): Piece[] => {
    const [px, py] = path[i];
    if (Math.abs(x - px) < 1 && Math.abs(y - py) < 1) return [];
    return Math.abs(x - px) < 1 ? [{ v: true, at: x, lo: Math.min(y, py), hi: Math.max(y, py) }] : [{ v: false, at: y, lo: Math.min(x, px), hi: Math.max(x, px) }];
  });

const through = (p: Piece, r: Rect, room = 0) =>
  p.v
    ? p.at > r.x - room && p.at < r.x + r.w + room && p.lo < r.y + r.h && p.hi > r.y
    : p.at > r.y - room && p.at < r.y + r.h + room && p.lo < r.x + r.w && p.hi > r.x;
const along = (p: Piece, q: Piece) => p.v === q.v && Math.abs(p.at - q.at) < APART && p.lo < q.hi && p.hi > q.lo;
const cross = (p: Piece, q: Piece) => p.v !== q.v && p.at > q.lo && p.at < q.hi && q.at > p.lo && q.at < p.hi;

/** The first of `wanted` where a line down from `lo` to `hi` runs along no
 *  other line and, if there is one, meets no cloud. */
export function freeLane(wanted: number[], lo: number, hi: number, clouds: Rect[], lines: Piece[]): number {
  const free = wanted.filter((at) => !lines.some((q) => along({ v: true, at, lo, hi }, q)));
  return free.find((at) => !clouds.some((r) => through({ v: true, at, lo, hi }, r, 6))) ?? free[0] ?? wanted[0];
}

/**
 * The way of each line, from a side of its first box to a side of its second:
 * of the ways with one vertical beside either box, or with one beside each
 * and a run between them over or under the others, the cheapest. What it
 * would run through costs more than any detour.
 */
export function siteLines(ends: [Rect, Rect][], boxes: Rect[], clouds: Rect[], lines: Piece[]): Point[][] {
  const taken = [...lines];
  // each box's lines side by side, whatever the side they leave from; the
  // height of the other end when it is free, for a straight line
  const count = new Map<Rect, number>(), used = new Map<Rect, number[]>();
  for (const b of ends.flat()) count.set(b, (count.get(b) ?? 0) + 1);
  const heightOn = (b: Rect, wish?: number) => {
    const step = Math.min(40, (b.h - 360) / Math.max(1, count.get(b)! - 1)), mine = used.get(b) ?? [];
    const free = (y: number) => mine.every((q) => Math.abs(q - y) > step - 1);
    let y = b.y + 300;
    while (!free(y)) y += step;
    if (wish != null && wish >= b.y + 200 && wish <= b.y + b.h - 60 && free(wish)) y = wish;
    used.set(b, [...mine, y]);
    return y;
  };
  return ends.map(([a, b]) => {
    const ya = heightOn(a), yb = heightOn(b, ya);
    const pieceCost = (p: Piece) => {
      let c = p.hi - p.lo;
      for (const r of boxes) if (through(p, { x: r.x + 2, y: r.y + 2, w: r.w - 4, h: r.h - 4 })) c += 20000;
      // beside a box rather than hard against it
      if (p.v && boxes.some((r) => through(p, r, 60))) c += 200;
      for (const r of clouds) if (through(p, r, 6)) c += 8000;
      for (const q of taken) c += along(p, q) ? 8000 : cross(p, q) ? 60 : 0;
      return c;
    };
    const cost = (path: Point[]) => {
      const ps = piecesOf(path);
      return ps.reduce((c, p) => c + pieceCost(p), (ps.length - 1) * TURN);
    };
    const sides = (r: Rect) => [
      ...LANES.map((l) => ({ from: r.x + r.w, x: r.x + r.w + l })),
      ...LANES.map((l) => ({ from: r.x, x: r.x - l })),
    ];
    const [l, r] = a.x <= b.x ? [a, b] : [b, a], gap = r.x - l.x - l.w;
    // between two columns that face each other: past the middle, which leaves
    // room for a label before it, else wherever it is free
    const mids = gap > 0 ? [150, 110, 70, 30, 0, -40, -80, -120].map((o) => l.x + l.w + gap / 2 + o).filter((x) => x > l.x + l.w + 40 && x < r.x - 40) : [];
    const facing = (q: Rect) => mids.map((x) => ({ from: q === l ? q.x + q.w : q.x, x }));
    const as = [...facing(a), ...sides(a)], bs = [...facing(b), ...sides(b)];
    let best: Point[] = [], least = Infinity;
    const keep = (path: Point[]) => {
      const c = cost(path);
      if (c < least) [best, least] = [path, c];
    };
    for (const p of as) for (const q of bs) if (Math.abs(p.x - q.x) < 1) keep([[p.from, ya], [p.x, ya], [p.x, yb], [q.from, yb]]);
    // one vertical only: a straight run into the other box from its near side
    for (const p of as) keep([[p.from, ya], [p.x, ya], [p.x, yb], [p.x < b.x + b.w / 2 ? b.x : b.x + b.w, yb]]);
    for (const q of bs) keep([[q.x < a.x + a.w / 2 ? a.x : a.x + a.w, ya], [q.x, ya], [q.x, yb], [q.from, yb]]);
    if (least >= 8000) {
      const climb = (y: number) => Math.abs(y - ya) + Math.abs(y - yb);
      const ys = [...new Set(boxes.flatMap((r) => LANES.flatMap((l) => [r.y - l, r.y + r.h + l])))].sort((p, q) => climb(p) - climb(q));
      const outA = sides(a), outB = sides(b);
      // many boxes make many ways: the two ends of each priced once, the run
      // between them only where they leave it a chance
      for (const y of ys) {
        if (climb(y) >= least) break;
        const endA = outA.map((p) => cost([[p.from, ya], [p.x, ya], [p.x, y]])), endB = outB.map((q) => cost([[q.x, y], [q.x, yb], [q.from, yb]]));
        outA.forEach((p, i) => outB.forEach((q, j) => {
          if (endA[i] + endB[j] + 2 * TURN + Math.abs(p.x - q.x) < least) keep([[p.from, ya], [p.x, ya], [p.x, y], [q.x, y], [q.x, yb], [q.from, yb]]);
        }));
      }
    }
    taken.push(...piecesOf(best));
    return best;
  });
}

/** Where a line's label goes: over a level run of it or beside an upright
 *  one, where it covers the least. `full` is what it must not cover. */
export function labelSpot(path: Point[], w: number, h: number, full: Rect[], lines: Piece[]): Rect & { crossed: boolean } {
  const spots: Rect[] = piecesOf(path).flatMap((p) => {
    const steps = [0.5, 0.25, 0.75, 0.1, 0.9];
    if (p.v) return steps.flatMap((s) => [10, -10 - w].map((o) => ({ x: p.at + o, y: p.lo + (p.hi - p.lo) * s - h / 2, w, h })));
    return [p.lo + 10, p.hi - 10 - w, ...steps.map((s) => p.lo + (p.hi - p.lo) * s - w / 2)].flatMap((x) => [-h - 6, 8].map((o) => ({ x, y: p.at + o, w, h })));
  });
  const over = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const crossed = (r: Rect) => lines.filter((p) => through(p, r)).length;
  const cost = (r: Rect) => full.filter((q) => over(r, q)).length * 100 + crossed(r);
  const at = spots.reduce((best, r) => (cost(r) < cost(best) ? r : best));
  return { ...at, crossed: crossed(at) > 0 };
}
