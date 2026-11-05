/**
 * The Home map's rules for sites that sit close together (#339). Pure: the
 * map hands in each site's container point (pixels, at the current zoom)
 * and a distance function, so nothing here knows Leaflet.
 *
 * - `groupSites`: sites whose pins touch on screen AND that are real
 *   neighbours (< MERGE_KM) are drawn as one marker. The distance rule keeps
 *   two regions apart that only look close at a low zoom.
 * - `focusSites`: the sites the map starts on — the chain of neighbours
 *   (< FOCUS_LINK_KM, site to site) holding the most hosts, when there is one.
 * - `placeLabels`: which side of its marker each label goes, so labels don't
 *   cover each other or another marker.
 * - `edgePills`: where the sites outside the view are pointed at from the
 *   map's edge, merged when they lie the same way.
 *
 * Nothing is stored: every answer follows from the coordinates and the zoom.
 */

export interface SitePoint {
  id: string;
  lat: number;
  lon: number;
  /** Container pixels at the current zoom. */
  x: number;
  y: number;
  hosts: number;
}

export type Km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => number;

/** A pin is 36 px wide: two centres closer than this touch. */
export const MERGE_PX = 40;
/** ...and merge only if they are neighbours on the ground too. */
export const MERGE_KM = 50;
/** Sites chained by hops shorter than this form a focus candidate: a homelab
 *  and its lake house, not two cities. */
export const FOCUS_LINK_KM = 75;
/** Pills less than this apart (by direction) are one pill. */
export const PILL_MERGE_DEG = 30;
/** ...or less than this apart along the edge, where two would overlap. */
export const PILL_MERGE_PX = 200;

function unionFind(n: number) {
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  return { find, union: (a: number, b: number) => void (parent[find(a)] = find(b)) };
}

/** Most hosts first; the input order breaks ties, so a group's name is stable. */
function byHosts<T extends { hosts: number }>(items: T[]): T[] {
  return items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => b.it.hosts - a.it.hosts || a.i - b.i)
    .map(({ it }) => it);
}

/** Groups of site points, each ordered by hosts; a lone site is a group of one. */
export function groupSites(points: SitePoint[], km: Km): SitePoint[][] {
  const uf = unionFind(points.length);
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const a = points[i];
      const b = points[j];
      if (Math.hypot(a.x - b.x, a.y - b.y) < MERGE_PX && km(a, b) < MERGE_KM) uf.union(i, j);
    }
  }
  const groups = new Map<number, SitePoint[]>();
  points.forEach((p, i) => {
    const root = uf.find(i);
    groups.set(root, [...(groups.get(root) ?? []), p]);
  });
  return byHosts([...groups.values()].map((g) => ({ g: byHosts(g), hosts: g.reduce((n, p) => n + p.hosts, 0) }))).map(
    ({ g }) => g
  );
}

/**
 * The ids the map starts on, or null when the plain fit of every site is the
 * right view: no two sites are neighbours, or the neighbours ARE every site.
 * Among the chains of 2+ neighbours, the one with the most hosts wins (then
 * the one with the most sites).
 */
export function focusSites(sites: Omit<SitePoint, "x" | "y">[], km: Km): Set<string> | null {
  const uf = unionFind(sites.length);
  for (let i = 0; i < sites.length; i++) {
    for (let j = i + 1; j < sites.length; j++) {
      if (km(sites[i], sites[j]) < FOCUS_LINK_KM) uf.union(i, j);
    }
  }
  const chains = new Map<number, number[]>();
  sites.forEach((_, i) => chains.set(uf.find(i), [...(chains.get(uf.find(i)) ?? []), i]));
  let best: number[] | null = null;
  let bestHosts = -1;
  for (const chain of chains.values()) {
    if (chain.length < 2) continue;
    const hosts = chain.reduce((n, i) => n + sites[i].hosts, 0);
    if (hosts > bestHosts || (hosts === bestHosts && best && chain.length > best.length)) {
      best = chain;
      bestHosts = hosts;
    }
  }
  if (!best || best.length === sites.length) return null;
  return new Set(best.map((i) => sites[i].id));
}

export type LabelSide = "below" | "above" | "right" | "left";

export interface LabelItem {
  id: string;
  x: number;
  y: number;
  /** Marker radius, px. */
  r: number;
  /** Estimated label size, px. */
  w: number;
  h: number;
  hosts: number;
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const GAP = 4;

function labelBox(it: LabelItem, side: LabelSide): Box {
  switch (side) {
    case "below":
      return { x0: it.x - it.w / 2, y0: it.y + it.r + GAP, x1: it.x + it.w / 2, y1: it.y + it.r + GAP + it.h };
    case "above":
      return { x0: it.x - it.w / 2, y0: it.y - it.r - GAP - it.h, x1: it.x + it.w / 2, y1: it.y - it.r - GAP };
    case "right":
      return { x0: it.x + it.r + GAP, y0: it.y - it.h / 2, x1: it.x + it.r + GAP + it.w, y1: it.y + it.h / 2 };
    case "left":
      return { x0: it.x - it.r - GAP - it.w, y0: it.y - it.h / 2, x1: it.x - it.r - GAP, y1: it.y + it.h / 2 };
  }
}

export const overlap = (a: Box, b: Box) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0;
const area = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/**
 * A side for every label: below (the default, as before), else above, right,
 * left — the first that covers no marker and no label placed before it, the
 * busiest sites placing first. When every side collides, the one covering
 * least wins.
 */
export function placeLabels(items: LabelItem[]): Map<string, LabelSide> {
  const sides: LabelSide[] = ["below", "above", "right", "left"];
  const markers: Box[] = items.map((it) => ({ x0: it.x - it.r, y0: it.y - it.r, x1: it.x + it.r, y1: it.y + it.r }));
  const placed: Box[] = [];
  const out = new Map<string, LabelSide>();
  for (const it of byHosts(items)) {
    const self = items.indexOf(it);
    const others = [...markers.filter((_, i) => i !== self), ...placed];
    let best: LabelSide = "below";
    let bestCost = Infinity;
    for (const side of sides) {
      const box = labelBox(it, side);
      if (!others.some((o) => overlap(box, o))) {
        best = side;
        bestCost = 0;
        break;
      }
      const cost = others.reduce((n, o) => n + area(box, o), 0);
      if (cost < bestCost) {
        best = side;
        bestCost = cost;
      }
    }
    out.set(it.id, best);
    placed.push(labelBox(it, best));
  }
  return out;
}

/** What a VPN label must not cover: every marker and every placed label. */
export function obstacles(items: LabelItem[], sides: Map<string, LabelSide>): Box[] {
  return items.flatMap((it) => [
    { x0: it.x - it.r, y0: it.y - it.r, x1: it.x + it.r, y1: it.y + it.r },
    labelBox(it, sides.get(it.id) ?? "below"),
  ]);
}

export type Edge = "top" | "bottom" | "left" | "right";

export interface EdgePill {
  /** Ids, most hosts first (the pill is named after the first), then nearest. */
  ids: string[];
  /** Where the pill sits on the edge, container px. */
  x: number;
  y: number;
  edge: Edge;
  /** Direction from the centre, degrees (0 = east, 90 = south). */
  angle: number;
  /** Distance from the view's centre to the nearest site, km. */
  km: number;
}

/** Where the ray from the centre at `angle` meets the edge, `inset` px inside. */
function onEdge(cx: number, cy: number, w: number, h: number, inset: number, angle: number) {
  const dx = Math.cos((angle * Math.PI) / 180);
  const dy = Math.sin((angle * Math.PI) / 180);
  const tx = dx > 0 ? (w - inset - cx) / dx : dx < 0 ? (inset - cx) / dx : Infinity;
  const ty = dy > 0 ? (h - inset - cy) / dy : dy < 0 ? (inset - cy) / dy : Infinity;
  const t = Math.min(tx, ty);
  const edge: Edge = tx < ty ? (dx > 0 ? "right" : "left") : dy > 0 ? "bottom" : "top";
  return { x: cx + dx * t, y: cy + dy * t, edge };
}

/**
 * Pills for the sites outside the view: one per direction, merging the sites
 * whose directions are within PILL_MERGE_DEG, or whose pills would land on
 * the same edge within PILL_MERGE_PX.
 */
export function edgePills(
  outside: SitePoint[],
  centre: { x: number; y: number; lat: number; lon: number },
  size: { w: number; h: number },
  inset: number,
  km: Km
): EdgePill[] {
  const items = outside
    .map((p) => ({ p, angle: (Math.atan2(p.y - centre.y, p.x - centre.x) * 180) / Math.PI, km: km(centre, p) }))
    .sort((a, b) => a.angle - b.angle);
  const runs: (typeof items)[] = [];
  for (const it of items) {
    const last = runs[runs.length - 1];
    if (last && it.angle - last[last.length - 1].angle < PILL_MERGE_DEG) last.push(it);
    else runs.push([it]);
  }
  // The run before -180° and the one after +180° point the same way (west).
  if (runs.length > 1 && runs[0][0].angle + 360 - runs[runs.length - 1][runs[runs.length - 1].length - 1].angle < PILL_MERGE_DEG) {
    runs[0] = [...runs.pop()!, ...runs[0]];
  }
  const pill = (run: typeof items): EdgePill => {
    const near = [...run].sort((a, b) => a.km - b.km);
    // The mean direction, on the unit circle so a west-pointing run averages right.
    const sx = run.reduce((n, it) => n + Math.cos((it.angle * Math.PI) / 180), 0);
    const sy = run.reduce((n, it) => n + Math.sin((it.angle * Math.PI) / 180), 0);
    const angle = (Math.atan2(sy, sx) * 180) / Math.PI;
    const ids = [...near].sort((a, b) => b.p.hosts - a.p.hosts).map((it) => it.p.id);
    return { ids, ...onEdge(centre.x, centre.y, size.w, size.h, inset, angle), angle, km: near[0].km };
  };
  let pills = runs.map(pill);
  // Two pills on the same edge, too close to both fit: one pill.
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < pills.length && !merged; i++) {
      for (let j = i + 1; j < pills.length && !merged; j++) {
        const a = pills[i];
        const b = pills[j];
        if (a.edge === b.edge && Math.hypot(a.x - b.x, a.y - b.y) < PILL_MERGE_PX) {
          const run = items.filter((it) => a.ids.includes(it.p.id) || b.ids.includes(it.p.id));
          pills = [...pills.filter((_, k) => k !== i && k !== j), pill(run)];
          merged = true;
        }
      }
    }
  }
  return pills;
}
