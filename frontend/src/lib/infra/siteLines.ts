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

/** Prices the ways of one line: length and turns, and far more what it runs
 *  through or along. Infinity as soon as it is not under `limit`. What stands
 *  by a lane is looked up once: a line tries hundreds of ways on a few lanes,
 *  and a drawing may have a hundred sites. */
function pricer(boxes: Rect[], clouds: Rect[], lines: Piece[]) {
  const lanes = [new Map<number, Beside>(), new Map<number, Beside>()];
  const beside = (p: Piece): Beside => {
    const known = lanes[+p.v].get(p.at);
    if (known) return known;
    const lane: Piece = { v: p.v, at: p.at, lo: -Infinity, hi: Infinity };
    const found = {
      boxes: boxes.filter((r) => through(lane, r, 60)),
      clouds: clouds.filter((r) => through(lane, r, 6)),
      lines: lines.filter((q) => along(lane, q) || cross(lane, q)),
    };
    lanes[+p.v].set(p.at, found);
    return found;
  };
  return (path: Point[], limit: number): number => {
    const ps = piecesOf(path);
    let c = ps.reduce((n, p) => n + p.hi - p.lo, (ps.length - 1) * TURN);
    for (const p of ps) {
      if (c >= limit) return Infinity;
      const by = beside(p);
      let near = false;
      for (const r of by.boxes) {
        if (!through(p, r, 60)) continue;
        near = true;
        if (through(p, { x: r.x + 2, y: r.y + 2, w: r.w - 4, h: r.h - 4 })) c += 20000;
      }
      // beside a box rather than hard against it
      if (p.v && near) c += 200;
      for (const r of by.clouds) if (through(p, r, 6)) c += 8000;
      for (const q of by.lines) c += along(p, q) ? 8000 : cross(p, q) ? 60 : 0;
    }
    return c < limit ? c : Infinity;
  };
}
interface Beside { boxes: Rect[]; clouds: Rect[]; lines: Piece[] }

/** The way of a mesh's drop, from above everything at `top` down to the card
 *  at `to` in a `box` that stands under others: beside the column, then in
 *  over the box, by the lane and at the height that meet the least. */
export function dropLine(to: Point, top: number, box: Rect, boxes: Rect[], clouds: Rect[], lines: Piece[]): Point[] {
  const column = boxes.filter((b) => b.x === box.x && b.y < box.y), over = Math.max(...column.map((b) => b.y + b.h));
  const right = Math.max(box.x + box.w, ...column.map((b) => b.x + b.w));
  // the card is the site's own: everything but its box
  const others = boxes.filter((b) => b !== box);
  const steps = Array.from({ length: 36 }, (_, i) => 12 + i * 12);
  const price = pricer(others, clouds, lines);
  let best: Point[] = [], least = Infinity;
  const keep = (path: Point[]) => {
    const c = price(path, least);
    if (c < least) [best, least] = [path, c];
  };
  const lanes = [...steps.map((o) => right + o), ...steps.map((o) => box.x - o)];
  const ys = [20, 33, 46, 59, 8, 14, 26, 40, 52, 64].flatMap((o) => [box.y - o, over + o]);
  for (const x of lanes) for (const y of ys) keep([[x, top], [x, y], [to[0], y], to]);
  if (least >= 8000 + piecesOf(best).reduce((n, p) => n + p.hi - p.lo, 0)) {
    // clouds all along its top: in between two of them, then to the card
    // inside the box, above what it holds
    const stem = new Map(lanes.map((x) => [x, price([[x, top], [x, box.y - 20]], Infinity)]));
    const clear = [...lanes].sort((p, q) => stem.get(p)! - stem.get(q)!).slice(0, 6);
    for (const x of clear) for (const y of ys) for (const o of steps) for (const inX of [to[0] + o, to[0] - o]) {
      if (inX < box.x + 40 || inX > box.x + box.w - 40) continue;
      for (const inY of [box.y + 30, box.y + 60, box.y + 90]) keep([[x, top], [x, y], [inX, y], [inX, inY], [to[0], inY], to]);
    }
  }
  return best;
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
    const ya = heightOn(a), yb = heightOn(b, ya), price = pricer(boxes, clouds, taken);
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
      const c = price(path, least);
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
        const ends = (from: number, at: number, x: number) => price([[from, at], [x, at], [x, y]], least);
        const endA = outA.map((p) => ends(p.from, ya, p.x)), endB = outB.map((q) => ends(q.from, yb, q.x));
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
