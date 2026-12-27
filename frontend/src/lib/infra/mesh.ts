import i18n from "@/i18n";
import { COL, Drawing, textW, type El, type Rect } from "@/lib/infra/draw";
import type { InfraMesh, InfraModel } from "@/lib/infra/model";

/**
 * Meshes in the drawings (#359). A mesh is ONE bus, a line above the sites
 * with its name, provider and range in a pill at its left end, and a drop
 * straight down into every site of the drawing that is on it; never a line
 * per pair (a mesh of N sites would be N·(N−1)/2 of them). In a site the
 * drop lands on a card drawn like the logical view's networks card: the
 * mesh's name, the site's routers on it (host · interface · address, each
 * opening its host) and the entries the site exposes. All of it as the site
 * overview records it, nothing derived.
 *
 * Each mesh has its own tone, by its place in the model (sorted by name), so
 * two buses are told apart and a card says whose it is. Kept apart from the
 * VPN indigo (`COL.net`), LAG cyan, host green, appliance orange.
 */
const TONES = [
  { st: "#0d9488", bg: "#f0fdfa" }, // teal
  { st: "#0369a1", bg: "#f0f9ff" }, // sky
  { st: "#a21caf", bg: "#fdf4ff" }, // fuchsia
  { st: "#a16207", bg: "#fefce8" }, // amber
];
export type MeshTone = (typeof TONES)[number];

export const toneOf = (m: InfraModel, mesh: InfraMesh): MeshTone => TONES[Math.max(0, m.meshes.indexOf(mesh)) % TONES.length];

type Part = InfraMesh["sites"][number];

/** The meshes `siteId` is on, with its part of each. */
export function meshParts(m: InfraModel, siteId: string): { mesh: InfraMesh; part: Part }[] {
  return m.meshes.flatMap((mesh) => {
    const part = mesh.sites.find((p) => p.siteId === siteId);
    return part ? [{ mesh, part }] : [];
  });
}

// The same card as the logical view's "Networks routed here" (#301): a
// light wash, a thin stroke, the title small in the stroke's colour, rows
// in columns behind a swatch.
const S = 18, RH = 38, PADX = 26, SW = 16;

/** One row: [first, second (muted), third], the swatch drawn before it. */
type Row = { cells: [string, string, string]; entry: boolean; link?: string };

function cardRows(part: Part): Row[] {
  const routers: Row[] = part.routers.map((r) => ({ cells: [r.hostname, r.interface_label ?? "", r.ip ?? ""], entry: false, link: `/hosts/${r.host_id}` }));
  const entries: Row[] = part.entries.map((e) => ({ cells: [e.name ?? "", "", e.subnets.join(", ")], entry: true }));
  return [...routers, ...entries];
}

const cardTitle = (mesh: InfraMesh) => `${mesh.name} · ${mesh.provider}`;

function columns(rows: Row[]) {
  return [0, 1, 2].map((c) => Math.max(0, ...rows.map((r) => textW(r.cells[c], S))));
}

/** The card's size, so a layout can make room before drawing it. */
export function meshCardSize(mesh: InfraMesh, part: Part) {
  const rows = cardRows(part);
  const cw = columns(rows);
  const empty = part.routers.length ? 0 : textW(i18n.t("infrastructure:mesh.noRouter"), S);
  const w = Math.max(textW(cardTitle(mesh), 16) + PADX * 2, PADX + SW + 12 + Math.max(empty, cw.reduce((a, b) => a + b + 26, 0)) + PADX - 26);
  const h = 48 + (rows.length + (part.routers.length ? 0 : 1)) * RH + 10;
  return { w, h };
}

/** Draws the card with its top-left at (x, y); returns its frame, which a
 *  drop finds again after the site has been moved. */
export function meshCard(d: Drawing, tone: MeshTone, mesh: InfraMesh, part: Part, x: number, y: number): El {
  const { w, h } = meshCardSize(mesh, part);
  const rows = cardRows(part);
  const cw = columns(rows);
  const frame = d.rect({ x, y, width: w, height: h, backgroundColor: tone.bg, strokeColor: tone.st });
  d.text({ x: x + PADX, y: y + 14, text: cardTitle(mesh), size: 16, color: tone.st });
  let ry = y + 48;
  if (!part.routers.length) {
    d.text({ x: x + PADX + SW + 12, y: ry, text: i18n.t("infrastructure:mesh.noRouter"), size: S, color: COL.mute });
    ry += RH;
  }
  for (const r of rows) {
    // a router behind the mesh's swatch; an exposed entry behind ↳
    if (r.entry) d.text({ x: x + PADX, y: ry, text: "↳", size: S, color: tone.st });
    else d.rect({ x: x + PADX, y: ry + 4, width: SW, height: SW, backgroundColor: tone.st, strokeColor: tone.st, roundness: null });
    let cx = x + PADX + SW + 12;
    r.cells.forEach((cell, k) => {
      if (cell) d.text({ x: cx, y: ry, text: cell, size: S, color: k === 1 || (r.entry && k === 0) ? COL.mute : COL.ink, link: k === 0 ? r.link : undefined });
      cx += cw[k] + 26;
    });
    ry += RH;
  }
  return frame;
}

/** A card just drawn: its frame, and its elements' place in `d.els`. */
export interface DrawnCard { frame: El; from: number; to: number }

/**
 * Moves the cards (left to right) out of the way of the Internet: no cloud's
 * wire (`wire`, its x where it goes up past the cards) runs through a card,
 * no cloud (`spot`, its labels included) sits on a card's drop. Only a card in the way moves, to the first
 * free place at its right, the ones after it along with it.
 */
export function clearCards(d: Drawing, cards: DrawnCard[], ways: { wire?: number; spot: Rect }[]) {
  const M = 30;
  cards.forEach(({ frame, from }) => {
    for (;;) {
      const { x, w } = d.boxOf(frame), drop = x + w / 2;
      const moves = ways.flatMap(({ wire, spot }) => [
        ...(wire != null && wire > x && wire < x + w ? [wire + M - x] : []),
        ...(drop > spot.x && drop < spot.x + spot.w ? [spot.x + spot.w + M - drop] : []),
      ]);
      if (!moves.length) return;
      for (const e of d.els.slice(from, cards[cards.length - 1].to)) e.x += Math.max(...moves);
    }
  });
}

/** A label in a pill, like the VPN endpoints'. */
function pill(d: Drawing, x: number, cy: number, text: string, tone: MeshTone) {
  const size = 16, w = textW(text, size) + 26, h = Math.ceil(size * 1.25) + 14;
  d.rect({ x, y: cy - h / 2, width: w, height: h, backgroundColor: tone.bg, strokeColor: tone.st });
  d.text({ x: x + 13, y: cy - (size * 1.25) / 2, text, size, color: tone.st });
  return w;
}

/**
 * The buses, one per mesh, each at its own height going up from `bottom`:
 * its name, provider and range in a pill at the left end, a line over its
 * drops, and a drop straight down to each card, a dot where it leaves the
 * line (a drop that only crosses another bus has none). Returns the topmost
 * y drawn. A drop with a `via` doesn't come straight: from `to`, it goes on
 * through those points.
 */
export function drawBuses(
  d: Drawing,
  buses: { mesh: InfraMesh; tone: MeshTone; drops: { x: number; to: number; via?: [number, number][] }[] }[],
  bottom: number,
  step = 70
): number {
  let top = bottom;
  buses.forEach((b, k) => {
    if (!b.drops.length) return;
    const cy = bottom - k * step;
    const xs = b.drops.map((p) => p.x);
    const text = [b.mesh.name, b.mesh.provider, b.mesh.subnet].filter(Boolean).join(" · ");
    const x0 = Math.min(...xs) - textW(text, 16) - 26 - 80, x1 = Math.max(...xs) + 40;
    const pw = pill(d, x0, cy, text, b.tone);
    d.line([[x0 + pw, cy], [x1, cy]], { strokeColor: b.tone.st, strokeWidth: 3 });
    for (const p of b.drops) {
      d.line([[p.x, cy], [p.x, p.to], ...(p.via ?? [])], { strokeColor: b.tone.st, strokeWidth: 2 });
      d.ellipse({ x: p.x - 5, y: cy - 5, width: 10, height: 10, backgroundColor: b.tone.st, strokeColor: b.tone.st, fillStyle: "solid" });
    }
    top = Math.min(top, cy - 24);
  });
  return top;
}
