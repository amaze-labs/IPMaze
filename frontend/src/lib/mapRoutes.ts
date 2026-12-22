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
/** Pixels an arc keeps from the sides of a box it must stay in. */
const EDGE = 2;

/** The arc from `p` to `q` whose apex sits `bend` × length off the chord, on
 *  the left of p → q. */
function arc(p: Pt, q: Pt, bend: number, n = SAMPLES): Pt[] {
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

/** Nearer than `d`, with no square root: this runs millions of times on a dense mesh. */
const near = (p: Pt, q: Pt, d: number) => (p.x - q.x) ** 2 + (p.y - q.y) ** 2 < d * d;

/**
 * The points of the lines already placed, in cells as wide as the clearance:
 * whatever is close enough to a point is in its cell or in the 8 around it.
 * Two far cells may share a key; the distance is checked all the same.
 */
function placedPoints() {
  const cells = new Map<number, Pt[]>();
  const cell = (v: number) => Math.floor(v / LINE_CLEARANCE);
  const key = (cx: number, cy: number) => cx * 1048576 + cy;
  return {
    add(pts: Pt[]) {
      for (const p of pts) {
        const k = key(cell(p.x), cell(p.y));
        const at = cells.get(k);
        if (at) at.push(p);
        else cells.set(k, [p]);
      }
    },
    isNear(p: Pt): boolean {
      const cx = cell(p.x);
      const cy = cell(p.y);
      for (let x = cx - 1; x <= cx + 1; x++) {
        for (let y = cy - 1; y <= cy + 1; y++) {
          if (cells.get(key(x, y))?.some((o) => near(p, o, LINE_CLEARANCE))) return true;
        }
      }
      return false;
    },
  };
}

/**
 * One route per link, in the order given: the earlier links get the
 * straighter lines, so pass the ones that matter most first. The direction
 * of a bend is taken from the lower node index to the higher, so a link's
 * route does not depend on which end it was recorded from.
 *
 * `width`: no arc leaves the box sideways (0 to `width`), for a drawing that
 * is clipped there; the map, which can be moved, passes none. `straight`: no
 * bend is tried at all.
 */
export function routeLinks(
  links: RouteLink[],
  nodes: RouteNode[],
  { width, straight = false }: { width?: number; straight?: boolean } = {}
): Route[] {
  const placed = placedPoints();
  return links.map((l) => {
    const [i, j] = l.a < l.b ? [l.a, l.b] : [l.b, l.a];
    const p = nodes[i];
    const q = nodes[j];
    let best = { score: Infinity, bend: 0, pts: arc(p, q, 0) };
    for (const bend of straight ? [] : BENDS) {
      // The bend alone already costs as much as the best line: so do the rest.
      if (Math.abs(bend) * 20 >= best.score) break;
      const pts = arc(p, q, bend);
      if (width != null && bend !== 0 && pts.some((s) => s.x < EDGE || s.x > width - EDGE)) continue;
      // Pins it would cross: anything else is better.
      let pins = 0;
      nodes.forEach((n, k) => {
        if (k !== i && k !== j && pts.some((s) => near(s, n, n.r + PIN_CLEARANCE))) pins++;
      });
      // Its middle drawn on a line already placed (the ends meet at the pins anyway).
      const middle = pts.slice(Math.round(SAMPLES * 0.15), Math.round(SAMPLES * 0.85) + 1);
      const shared = middle.filter(placed.isNear).length;
      const score = pins * 1000 + shared + Math.abs(bend) * 20;
      if (score < best.score) best = { score, bend, pts };
    }
    if (!straight) placed.add(best.pts);
    // Handed back from `a` to `b`, as the link was given.
    const pts = l.a < l.b ? best.pts : [...best.pts].reverse();
    return { bend: best.bend, pts, mid: pts[SAMPLES / 2] };
  });
}
