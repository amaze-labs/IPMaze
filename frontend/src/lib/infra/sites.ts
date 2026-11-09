import i18n from "@/i18n";
import { COL, Drawing, textW, type El } from "@/lib/infra/draw";
import { drawBuses, meshCard, meshCardSize, meshParts, toneOf } from "@/lib/infra/mesh";
import type { InfraModel, SiteModel } from "@/lib/infra/model";

/**
 * Every site in its own box, side by side; a site VPN joins two boxes (box
 * edge to box edge, labelled with its endpoints — that is all we store about
 * it), a mesh is a bus above all of them with a drop straight down to its
 * card at the top of each site on it (#359, `mesh.ts`). Sites with neither
 * stand alone.
 *
 * `drawSite` draws one site with its top-left near (0, 0) and returns a
 * subtitle; this places it, frames it and titles it.
 */
export function drawSites(
  d: Drawing,
  m: InfraModel,
  sites: SiteModel[],
  drawSite: (s: SiteModel) => string,
  title: string
) {
  const boxes = new Map<string, { x: number; y: number; w: number; h: number }>();
  const PAD = 120, HEAD = 220, GAP = 700;
  // shelf packing in columns: the first (largest) site sets the column height
  const drawn = sites.map((s) => {
    const from = d.els.length;
    const c0 = d.clouds.length;
    const sub = drawSite(s);
    if (d.els.length === from) d.text({ x: 0, y: 0, text: i18n.t("infrastructure:scene.nothingYet"), size: 22, color: COL.mute });
    // the Internet is not part of the site (#360): framed without it, moved out below
    const clouds = d.clouds.slice(c0);
    // the meshes the site is on (#359): their cards in a row above the
    // drawing, at its right (the title holds the left), so each bus drops
    // straight down onto its own card
    const meshCards = new Map<string, El>();
    const parts = meshParts(m, s.site.id);
    if (parts.length) {
      const content = d.bbox(from, d.cloudEls(c0));
      const sizes = parts.map((x) => meshCardSize(x.mesh, x.part));
      const rowW = sizes.reduce((t, z) => t + z.w, 0) + (sizes.length - 1) * 40;
      const rowH = Math.max(...sizes.map((z) => z.h));
      let mx = content.x + Math.max(0, content.w - rowW);
      parts.forEach((x, i) => {
        meshCards.set(x.mesh.id, meshCard(d, toneOf(m, x.mesh), x.mesh, x.part, mx, content.y - rowH - 100));
        mx += sizes[i].w + 40;
      });
    }
    const bb = d.bbox(from, d.cloudEls(c0));
    d.shift(from, -bb.x, -bb.y); // normalise to (0, 0)
    // the box also fits its own title and subtitle (drawn 50 in from its edge)
    const w = Math.max(bb.w, textW(s.site.name, 64) + 100 - PAD * 2, textW(sub, 24) + 100 - PAD * 2);
    return { s, from, to: d.els.length, w, h: bb.h, sub, clouds, meshCards };
  });
  const order = [...drawn].sort((a, b) => b.w * b.h - a.w * a.h);
  const colHeight = order.length ? order[0].h + PAD * 2 + HEAD : 0;
  let x = 0, y = 0, colW = 0;
  for (const t of order) {
    const bw = t.w + PAD * 2, bh = t.h + PAD * 2 + HEAD;
    if (y > 0 && y + bh > colHeight) {
      x += colW + GAP;
      y = 0;
      colW = 0;
    }
    // move the site's elements into place, inside its box
    for (const e of d.els.slice(t.from, t.to)) {
      e.x += x + PAD;
      e.y += y + PAD + HEAD;
    }
    boxes.set(t.s.site.id, { x, y, w: bw, h: bh });
    colW = Math.max(colW, bw);
    y += bh + GAP / 2;
  }
  // frames + titles (drawn after: they go under the site drawings)
  const heads = new Map<string, ReturnType<Drawing["boxOf"]>[]>();
  for (const t of drawn) {
    const b = boxes.get(t.s.site.id)!;
    d.rect({ x: b.x, y: b.y, width: b.w, height: b.h, strokeColor: COL.ink, backgroundColor: "transparent", strokeWidth: 3 });
    d.sendBack(0);
    const name = d.text({ x: b.x + 50, y: b.y + 40, text: t.s.site.name, size: 64, link: `/sites/${t.s.site.id}` });
    const sub = d.text({ x: b.x + 50, y: b.y + 124, text: t.sub, size: 24, color: COL.mute });
    heads.set(t.s.site.id, [d.boxOf(name), d.boxOf(sub)]);
  }
  // each Internet just outside its site's frame, on the side its wire leaves
  // from, its wire round the frame's title (#368)
  for (const t of drawn) for (const c of t.clouds) d.moveCloudOut(c, boxes.get(t.s.site.id)!, undefined, undefined, undefined, heads.get(t.s.site.id));
  // site VPNs, only between sites in this drawing
  m.vpns.forEach((v, k) => {
    const A0 = boxes.get(v.a), B0 = boxes.get(v.b);
    if (!A0 || !B0) return;
    const [A, B] = A0.x <= B0.x ? [A0, B0] : [B0, A0];
    const ay = A.y + 300 + k * 40, by = B.y + 300 + k * 40;
    if (B.x > A.x + A.w) {
      const ax = A.x + A.w, bx = B.x, mx = (ax + bx) / 2;
      d.line([[ax, ay], [mx, ay], [mx, by], [bx, by]], { strokeWidth: 5, strokeColor: COL.net, strokeStyle: "dashed" });
      d.text({ x: ax + 50, y: ay - 76, text: i18n.t("infrastructure:scene.siteVpnIps", { ips: v.ips }), size: 26, color: COL.net });
    } else {
      // same column: down the right side
      const rx = Math.max(A.x + A.w, B.x + B.w) + 120 + k * 40;
      const [T, U] = A.y < B.y ? [A, B] : [B, A];
      d.line([[T.x + T.w, T.y + T.h - 200], [rx, T.y + T.h - 200], [rx, U.y + 200], [U.x + U.w, U.y + 200]], { strokeWidth: 5, strokeColor: COL.net, strokeStyle: "dashed" });
      d.text({ x: rx + 20, y: (T.y + T.h + U.y) / 2 - 30, text: i18n.t("infrastructure:scene.siteVpnIps", { ips: v.ips }), size: 26, color: COL.net });
    }
  });
  // meshes (#359): one bus each above everything, a drop straight down
  // through the box's top edge onto the site's card
  const buses = m.meshes
    .map((mesh) => ({
      mesh,
      tone: toneOf(m, mesh),
      drops: drawn.flatMap((t) => {
        const card = t.meshCards.get(mesh.id);
        return card ? [{ x: card.x + card.width / 2, to: card.y }] : [];
      }),
    }))
    .filter((b) => b.drops.length);
  const busTop = buses.length ? drawBuses(d, buses, d.bbox(0).y - 140, 100) : 0;

  // the title, the logo and the legend above everything
  const top = Math.min(0, d.bbox(0).y, busTop) - 360;
  d.image(0, top - 12, 110);
  d.text({ x: 130, y: top, text: title, size: 48 });
  const vpnCount = m.vpns.filter((v) => boxes.has(v.a) && boxes.has(v.b)).length;
  const facts = [
    i18n.t("common:counts.sites", { count: sites.length }),
    sites.length > 1 ? i18n.t("infrastructure:scene.siteVpns", { count: vpnCount }) : null,
    buses.length ? i18n.t("infrastructure:scene.meshes", { count: buses.length }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  d.text({ x: 130, y: top + 66, text: i18n.t("infrastructure:scene.fromInventory", { facts }), size: 22, color: COL.mute });
  d.sign(130, top + 104, 20);
}
