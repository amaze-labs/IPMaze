/**
 * The Home map's lines between sites, routed so none gets lost (#355).
 *
 * Sites in a row draw their lines on top of each other: A–C runs under B's
 * pin and over A–B and B–C, a mesh of sites on one valley is one thick line,
 * and an overlay between two sites that also have a VPN hides under it. Each
 * line is drawn straight when that is clear, else as an arc: the bend that
 * keeps it off every other pin and off the lines already placed, the straightest
 * one first. Screen pixels in, screen pixels out; the map turns them back into
 * coordinates, and recomputes after every move (the layout already does).
 */

export interface Pt {
  x: number;
  y: number;
}

export interface RouteNode extends Pt {
  /** The marker's radius on screen. */
  r: number;
}

export interface RouteLink {
  /** Indexes into the nodes. */
  a: number;
  b: number;
}

export interface Route {
  /** Height of the arc as a share of the line's length, signed; 0 = straight. */
  bend: number;
  pts: Pt[];
  /** The point halfway along the line, where a label goes. */
  mid: Pt;
}

/** Bends tried, straightest first. */
const BENDS = [0, 0.16, -0.16, 0.28, -0.28, 0.4, -0.4];
const SAMPLES = 32;
/** Pixels a line keeps from a pin it doesn't end on. */
const PIN_CLEARANCE = 6;
/** Two lines closer than this, along their middle, are drawn on each other. */
const LINE_CLEARANCE = 7;

/** The arc from `p` to `q` whose apex sits `bend` × length off the chord, on
 *  the left of p → q. */
export function arc(p: Pt, q: Pt, bend: number, n = SAMPLES): Pt[] {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  // A quadratic's apex is half its control point's offset.
  const c = { x: (p.x + q.x) / 2 - dy * bend * 2, y: (p.y + q.y) / 2 + dx * bend * 2 };
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push({ x: u * u * p.x + 2 * u * t * c.x + t * t * q.x, y: u * u * p.y + 2 * u * t * c.y + t * t * q.y });
  }
  return out;
}

const dist = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y);

/**
 * One route per link, in the order given: the earlier links get the
 * straighter lines, so pass the ones that matter most first. The direction
 * of a bend is taken from the lower node index to the higher, so a link's
 * route does not depend on which end it was recorded from.
 */
export function routeLinks(links: RouteLink[], nodes: RouteNode[]): Route[] {
  const placed: Pt[][] = [];
  return links.map((l) => {
    const [i, j] = l.a < l.b ? [l.a, l.b] : [l.b, l.a];
    const p = nodes[i];
    const q = nodes[j];
    let best: { score: number; bend: number; pts: Pt[] } | null = null;
    for (const bend of BENDS) {
      const pts = arc(p, q, bend);
      // Pins it would cross: anything else is better.
      let pins = 0;
      nodes.forEach((n, k) => {
        if (k !== i && k !== j && pts.some((s) => dist(s, n) < n.r + PIN_CLEARANCE)) pins++;
      });
      // Its middle drawn on a line already placed (the ends meet at the pins anyway).
      const middle = pts.slice(Math.round(SAMPLES * 0.15), Math.round(SAMPLES * 0.85) + 1);
      let shared = 0;
      for (const s of middle) if (placed.some((o) => o.some((t) => dist(s, t) < LINE_CLEARANCE))) shared++;
      const score = pins * 1000 + shared + Math.abs(bend) * 20;
      if (!best || score < best.score) best = { score, bend, pts };
    }
    placed.push(best!.pts);
    // Handed back from `a` to `b`, as the link was given.
    const pts = l.a < l.b ? best!.pts : [...best!.pts].reverse();
    return { bend: best!.bend, pts, mid: pts[SAMPLES / 2] };
  });
}
