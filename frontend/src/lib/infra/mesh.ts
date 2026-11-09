import i18n from "@/i18n";
import { COL, Drawing, textW, type El } from "@/lib/infra/draw";
import type { InfraMesh, InfraModel } from "@/lib/infra/model";

/**
 * Meshes in the drawings (#359). A mesh is ONE bus, a band above the sites
 * with its name, provider and range inside, and a drop straight down into
 * every site of the drawing that is on it; never a line per pair (a mesh of
 * N sites would be N·(N−1)/2 of them). In a site the drop lands on a card:
 * the mesh's name on a coloured head, the site's routers on it (host ·
 * interface · address, each opening its host) and the entries the site
 * exposes. All of it as the site overview records it, nothing derived.
 *
 * Each mesh has its own tone, by its place in the model (sorted by name), so
 * two buses are told apart and a card says whose it is. Kept apart from the
 * VPN indigo (`COL.net`), LAG cyan, host green, appliance orange.
 */
const TONES = [
  { st: "#0d9488", bg: "#f0fdfa", band: "#ccfbf1", head: "#ffffff" }, // teal
  { st: "#0369a1", bg: "#f0f9ff", band: "#e0f2fe", head: "#ffffff" }, // sky
  { st: "#a21caf", bg: "#fdf4ff", band: "#fae8ff", head: "#ffffff" }, // fuchsia
  { st: "#a16207", bg: "#fefce8", band: "#fef9c3", head: "#ffffff" }, // amber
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

const S = 16, RH = 28, PADX = 22, HEAD = 44;

function cardLines(part: Part) {
  const routers = part.routers.map((r) => ({
    text: [r.hostname, r.interface_label, r.ip].filter(Boolean).join(" · "),
    link: `/hosts/${r.host_id}`,
  }));
  const entries = part.entries.map((e) => [e.name, e.subnets.join(", ")].filter(Boolean).join(" · "));
  return { routers, entries };
}

/** The card's size, so a layout can make room before drawing it. */
export function meshCardSize(mesh: InfraMesh, part: Part) {
  const { routers, entries } = cardLines(part);
  const texts = [
    ...routers.map((r) => textW(r.text, S) + 22),
    ...entries.map((e) => textW(e, S) + 22),
    textW(i18n.t("infrastructure:mesh.noRouter"), S),
  ];
  const w = Math.max(240, textW(mesh.name, 20) + textW(mesh.provider, 14) + 30, ...texts) + PADX * 2;
  const h = HEAD + 14 + Math.max(1, routers.length) * RH + (entries.length ? 34 + entries.length * RH : 0) + 12;
  return { w, h };
}

const dot = (d: Drawing, x: number, y: number, r: number, color: string) =>
  d.ellipse({ x: x - r, y: y - r, width: r * 2, height: r * 2, backgroundColor: color, strokeColor: color, fillStyle: "solid" });

/** Draws the card with its top-left at (x, y); returns its frame, which a
 *  drop finds again after the site has been moved. */
export function meshCard(d: Drawing, tone: MeshTone, mesh: InfraMesh, part: Part, x: number, y: number): El {
  const { w, h } = meshCardSize(mesh, part);
  const { routers, entries } = cardLines(part);
  const frame = d.rect({ x, y, width: w, height: h, backgroundColor: tone.bg, strokeColor: tone.st, strokeWidth: 2 });
  // the head: the mesh's name on its colour
  d.rect({ x, y, width: w, height: HEAD, backgroundColor: tone.st, strokeColor: tone.st, strokeWidth: 2, fillStyle: "solid" });
  const title = d.text({ x: x + PADX, y: y + 10, text: mesh.name, size: 20, color: tone.head });
  d.text({ x: x + PADX + title.width + 12, y: y + 15, text: mesh.provider, size: 14, color: tone.band });
  let ty = y + HEAD + 14;
  if (!routers.length) {
    d.text({ x: x + PADX, y: ty, text: i18n.t("infrastructure:mesh.noRouter"), size: S, color: COL.mute });
    ty += RH;
  }
  for (const r of routers) {
    dot(d, x + PADX + 5, ty + 11, 5, tone.st);
    d.text({ x: x + PADX + 20, y: ty, text: r.text, size: S, color: COL.ink, link: r.link });
    ty += RH;
  }
  if (entries.length) {
    d.line([[x + PADX, ty + 8], [x + w - PADX, ty + 8]], { strokeColor: tone.band, strokeWidth: 2 });
    d.text({ x: x + PADX, y: ty + 14, text: i18n.t("infrastructure:mesh.exposes"), size: 13, color: COL.mute });
    ty += 34;
    for (const e of entries) {
      d.text({ x: x + PADX + 20, y: ty, text: e, size: S, color: COL.ink });
      d.text({ x: x + PADX, y: ty, text: "↳", size: S, color: tone.st });
      ty += RH;
    }
  }
  return frame;
}

const BAND = 46;

/**
 * The buses, one per mesh, each a band at its own height going up from
 * `bottom`: the label inside its left end, then a drop from the band's lower
 * edge straight down to each card, a dot where it leaves and where it lands.
 * Returns the topmost y drawn.
 */
export function drawBuses(
  d: Drawing,
  buses: { mesh: InfraMesh; tone: MeshTone; drops: { x: number; to: number }[] }[],
  bottom: number,
  step = 90
): number {
  let top = bottom;
  buses.forEach((b, k) => {
    if (!b.drops.length) return;
    const cy = bottom - k * step;
    const xs = b.drops.map((p) => p.x);
    const head = b.mesh.name, rest = [b.mesh.provider, b.mesh.subnet].filter(Boolean).join(" · ");
    const labelW = textW(head, 22) + 14 + textW(rest, 16) + 60;
    const x0 = Math.min(...xs) - labelW, x1 = Math.max(...xs) + 60;
    d.rect({ x: x0, y: cy - BAND / 2, width: x1 - x0, height: BAND, backgroundColor: b.tone.band, strokeColor: b.tone.st, strokeWidth: 2, fillStyle: "solid" });
    const name = d.text({ x: x0 + 24, y: cy - 14, text: head, size: 22, color: b.tone.st });
    d.text({ x: x0 + 24 + name.width + 14, y: cy - 10, text: rest, size: 16, color: COL.mute });
    for (const p of b.drops) {
      d.line([[p.x, cy + BAND / 2], [p.x, p.to]], { strokeColor: b.tone.st, strokeWidth: 3 });
      dot(d, p.x, cy + BAND / 2, 7, b.tone.st);
      dot(d, p.x, p.to, 6, b.tone.st);
    }
    top = Math.min(top, cy - BAND / 2);
  });
  return top;
}
