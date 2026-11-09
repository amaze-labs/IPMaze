import i18n from "@/i18n";
import { COL, Drawing, textW, type El } from "@/lib/infra/draw";
import type { InfraMesh, InfraModel } from "@/lib/infra/model";

/**
 * Meshes in the drawings (#359). A mesh is ONE bus, a line above the sites
 * labelled with its name, provider and range, with a drop into every site
 * of the drawing that is on it; never a line per pair (a mesh of N sites
 * would be N·(N−1)/2 of them). In a site the drop lands on a card: the
 * mesh's name, the site's routers on it (host · interface · address, each
 * opening its host) and the entries the site exposes. All of it as the site
 * overview records it, nothing derived.
 */

/** Teal, apart from the VPN indigo (`COL.net`) and every device colour. */
export const MESH = { st: "#0d9488", bg: "#ccfbf1" };

type Part = InfraMesh["sites"][number];

/** The meshes `siteId` is on, with its part of each. */
export function meshParts(m: InfraModel, siteId: string): { mesh: InfraMesh; part: Part }[] {
  return m.meshes.flatMap((mesh) => {
    const part = mesh.sites.find((p) => p.siteId === siteId);
    return part ? [{ mesh, part }] : [];
  });
}

/** `mesh-1 · NetBird · 100.64.0.0/16` */
export const busLabel = (mesh: InfraMesh) => [mesh.name, mesh.provider, mesh.subnet].filter(Boolean).join(" · ");

const S = 16, RH = 28, PADX = 26;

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
    ...routers.map((r) => textW(r.text, S)),
    ...entries.map((e) => textW(e, S)),
    textW(i18n.t("infrastructure:mesh.noRouter"), S),
  ];
  const w = Math.max(textW(mesh.name, 20) + textW(mesh.provider, 14) + 30, ...texts) + PADX * 2;
  const h = 48 + Math.max(1, routers.length) * RH + (entries.length ? 30 + entries.length * RH : 0) + 12;
  return { w, h };
}

/** Draws the card with its top-left at (x, y); returns its frame, which a
 *  drop finds again after the site has been moved. */
export function meshCard(d: Drawing, mesh: InfraMesh, part: Part, x: number, y: number): El {
  const { w, h } = meshCardSize(mesh, part);
  const { routers, entries } = cardLines(part);
  const frame = d.rect({ x, y, width: w, height: h, backgroundColor: MESH.bg, strokeColor: MESH.st, strokeWidth: 2 });
  const title = d.text({ x: x + PADX, y: y + 12, text: mesh.name, size: 20, color: MESH.st });
  d.text({ x: x + PADX + title.width + 12, y: y + 17, text: mesh.provider, size: 14, color: COL.mute });
  let ty = y + 48;
  if (!routers.length) {
    d.text({ x: x + PADX, y: ty, text: i18n.t("infrastructure:mesh.noRouter"), size: S, color: COL.mute });
    ty += RH;
  }
  for (const r of routers) {
    d.text({ x: x + PADX, y: ty, text: r.text, size: S, color: COL.ink, link: r.link });
    ty += RH;
  }
  if (entries.length) {
    d.text({ x: x + PADX, y: ty + 4, text: i18n.t("infrastructure:mesh.exposes"), size: 13, color: COL.mute });
    ty += 30;
    for (const e of entries) {
      d.text({ x: x + PADX, y: ty, text: e, size: S, color: COL.ink });
      ty += RH;
    }
  }
  return frame;
}

/**
 * The buses, one per mesh, each at its own height going up from `bottom`:
 * a line over its drops' span, its label above the left end, and each drop
 * from the bus along its route to its card. Returns the topmost y drawn.
 */
export function drawBuses(
  d: Drawing,
  buses: { mesh: InfraMesh; drops: { x: number; route: [number, number][] }[] }[],
  bottom: number,
  step = 90
): number {
  let top = bottom;
  buses.forEach((b, k) => {
    if (!b.drops.length) return;
    const y = bottom - k * step;
    const xs = b.drops.map((p) => p.x);
    const x0 = Math.min(...xs) - 60, x1 = Math.max(...xs) + 60;
    d.line([[x0, y], [x1, y]], { strokeColor: MESH.st, strokeWidth: 4 });
    d.text({ x: x0, y: y - 34, text: busLabel(b.mesh), size: 20, color: MESH.st });
    for (const p of b.drops) d.line([[p.x, y], ...p.route], { strokeColor: MESH.st, strokeWidth: 2 });
    top = Math.min(top, y - 40);
  });
  return top;
}
