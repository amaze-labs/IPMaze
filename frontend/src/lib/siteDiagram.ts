/**
 * Where each site goes in the Home's logical view (#572). Pure, and the same
 * answer for the same sites, links and width: nothing is dragged or stored.
 *
 * Three or more linked sites stand on an ellipse, so a line between two never
 * runs under a third; the one site most of the lines end on, when there is
 * one, stands in the middle. Where the ellipse has no room for every label (a
 * phone, many sites), and with no line to draw, they stand in centred rows,
 * and the box grows with them. Neighbours in the order are linked where they
 * can be, which keeps the lines short.
 */

export interface DiagramNode {
  /** Width of the widest thing drawn for it (its label), px. */
  w: number;
}

export interface DiagramLayout {
  /** The centre of each node's mark, in the order given. */
  points: { x: number; y: number }[];
  height: number;
}

/** The mark's radius. */
export const MARK_R = 20;
/** Around a node: nothing closer than this. */
const GAP = 12;
/** The ellipse may grow the box up to here before the rows take over: a phone's
 *  few sites keep their shape. */
const ELLIPSE_MAX_HEIGHT = 400;
/** Rows never spread wider than this per node: two sites stay a pair. */
const MAX_COLUMN = 260;

/** The site the drawing turns around: the most linked, when no other ties
 *  with it and it has 3 links or more. */
function hubOf(degree: number[]): number | null {
  const top = Math.max(...degree);
  return top >= 3 && degree.filter((d) => d === top).length === 1 ? degree.indexOf(top) : null;
}

/** Depth first from the most linked site, so linked ones come one after the
 *  other; a site with no link goes last. */
function linkedOrder(n: number, peers: Set<number>[]): number[] {
  const byDegree = (a: number, b: number) => peers[b].size - peers[a].size || a - b;
  const seen = new Set<number>();
  const visit = (i: number) => {
    if (seen.has(i)) return;
    seen.add(i);
    [...peers[i]].sort(byDegree).forEach(visit);
  };
  Array.from({ length: n }, (_, i) => i).sort(byDegree).forEach(visit);
  return [...seen];
}

/** `n` points evenly spaced ALONG the ellipse (by angle they would crowd at
 *  its ends), the first at the top. */
function onEllipse(n: number, cx: number, cy: number, rx: number, ry: number) {
  const STEPS = 720;
  const at = (k: number) => {
    const a = (k / STEPS) * 2 * Math.PI - Math.PI / 2;
    return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) };
  };
  const length = [0];
  for (let k = 1; k <= STEPS; k++) {
    const p = at(k - 1);
    const q = at(k);
    length.push(length[k - 1] + Math.hypot(q.x - p.x, q.y - p.y));
  }
  return Array.from({ length: n }, (_, i) => at(length.findIndex((l) => l >= (length[STEPS] * i) / n)));
}

export function layoutDiagram(
  nodes: DiagramNode[],
  links: { a: number; b: number }[],
  /** The box: its width, its least height, what the card (above) and the
   *  legend (below) take of it, and the height of a label under its mark. */
  box: { width: number; minHeight: number; top: number; bottom: number; labelH: number }
): DiagramLayout {
  const n = nodes.length;
  const peers = nodes.map(() => new Set<number>());
  for (const { a, b } of links) {
    peers[a].add(b);
    peers[b].add(a);
  }
  const order = linkedOrder(n, peers);
  const hub = hubOf(peers.map((p) => p.size));
  const widest = Math.max(...nodes.map((d) => d.w), 2 * MARK_R);
  const points: { x: number; y: number }[] = new Array(n);
  const cellH = 2 * MARK_R + box.labelH;

  for (
    let height = box.minHeight;
    n >= 3 && links.length > 0 && height <= Math.max(box.minHeight, ELLIPSE_MAX_HEIGHT);
    height += 20
  ) {
    const cx = box.width / 2;
    const ry = (height - box.top - box.bottom - cellH) / 2;
    const cy = box.top + ry + MARK_R;
    // Never so flat that the lines all run the same way.
    const rx = Math.min((box.width - widest) / 2 - GAP, ry * 3.5);
    const ring = order.filter((i) => i !== hub);
    if (rx > 0 && ry > 0) {
      onEllipse(ring.length, cx, cy, rx, ry).forEach((p, k) => (points[ring[k]] = p));
      if (hub != null) points[hub] = { x: cx, y: cy };
      const clear = points.every((p, i) =>
        points.every(
          (q, j) => j <= i || Math.abs(p.x - q.x) >= (nodes[i].w + nodes[j].w) / 2 + GAP || Math.abs(p.y - q.y) >= cellH + GAP
        )
      );
      if (clear) return { points, height };
    }
  }

  const columns = Math.max(1, Math.min(n, Math.floor(box.width / (widest + GAP))));
  const rows = Math.ceil(n / columns);
  const rowH = cellH + 2 * GAP;
  const height = Math.max(box.minHeight, box.top + rows * rowH + box.bottom);
  const top = box.top + (height - box.top - box.bottom - rows * rowH) / 2 + GAP + MARK_R;
  // As even as they get: 15 in rows of up to 7 are 5 + 5 + 5, not 7 + 7 + 1.
  const starts = Array.from({ length: rows + 1 }, (_, r) => Math.round((r * n) / rows));
  if (hub != null) {
    // The middle of the middle row.
    const mid = Math.floor((rows - 1) / 2);
    const slot = Math.floor((starts[mid] + starts[mid + 1] - 1) / 2);
    order.splice(order.indexOf(hub), 1);
    order.splice(slot, 0, hub);
  }
  const column = Math.min(MAX_COLUMN, box.width / Math.max(...starts.slice(1).map((s, r) => s - starts[r])));
  for (let r = 0; r < rows; r++) {
    const count = starts[r + 1] - starts[r];
    for (let k = 0; k < count; k++) {
      points[order[starts[r] + k]] = { x: box.width / 2 + (k - (count - 1) / 2) * column, y: top + r * rowH };
    }
  }
  return { points, height };
}
