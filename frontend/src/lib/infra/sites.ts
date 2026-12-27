import i18n from "@/i18n";
import { COL, Drawing, textW, type El, type Rect } from "@/lib/infra/draw";
import { clearCards, drawBuses, meshCard, meshCardSize, meshParts, toneOf, type DrawnCard } from "@/lib/infra/mesh";
import { COMPACT_SHAPE, type CablingLayout } from "@/lib/infra/cablingFans";
import type { InfraModel, SiteModel } from "@/lib/infra/model";
import { dropLine, labelSpot, piecesOf, siteLines, type Piece } from "@/lib/infra/siteLines";

/**
 * Every site in its own box, side by side; a site VPN joins two boxes (box
 * edge to box edge and round the others, `siteLines.ts`, labelled with its
 * endpoints — that is all we store about it), a mesh is a bus above all of them with a drop straight down to its
 * card at the top of each site on it (#359, `mesh.ts`), beside the column and
 * in from there when the site stands under another. Sites with neither stand
 * alone. How they are packed is the layout's (#698, `cablingFans.ts`).
 *
 * `drawSite` draws one site with its top-left near (0, 0) and returns a
 * subtitle; this places it, frames it and titles it.
 */
export function drawSites(
  d: Drawing,
  m: InfraModel,
  sites: SiteModel[],
  drawSite: (s: SiteModel) => string,
  title: string,
  layout: CablingLayout
) {
  const boxes = new Map<string, { x: number; y: number; w: number; h: number }>();
  const PAD = 120, HEAD = 220, GAP = layout === "compact" ? 460 : 700;
  // two rows of clouds, each with the wire that leads to it, and a way between
  const TWO_ROWS = 430;
  // a frame's title and subtitle, which a cloud's wire goes round (#368)
  const headOf = (b: { x: number; y: number }, name: string, sub: string): Rect[] => [
    { x: b.x + 50, y: b.y + 40, w: textW(name, 64), h: 80 },
    { x: b.x + 50, y: b.y + 124, w: textW(sub, 24), h: 30 },
  ];
  const drawn = sites.map((s) => {
    const from = d.els.length;
    const c0 = d.clouds.length;
    const sub = drawSite(s);
    if (d.els.length === from) d.text({ x: 0, y: 0, text: i18n.t("infrastructure:scene.nothingYet"), size: 22, color: COL.mute });
    // the Internet is not part of the site (#360): framed without it, moved out below
    const clouds = d.clouds.slice(c0);
    // the meshes the site is on (#359): their cards in a row above the
    // drawing, at its right (the title holds the left), so each bus drops
    // straight down onto its own card; one in the way of a cloud that goes
    // out above moves aside
    const meshCards = new Map<string, El>();
    /** The way each cloud goes out of the box, as it stands now. */
    const waysOut = () => {
      const b = d.bbox(from, d.cloudEls(c0)), spots: Rect[] = [];
      const box = { x: b.x - PAD, y: b.y - PAD - HEAD, w: b.w + PAD * 2, h: b.h + PAD * 2 + HEAD };
      return clouds.map((c) => ({ c, ...d.cloudWay(c, box, spots, undefined, undefined, headOf(box, s.site.name, sub)) }));
    };
    const parts = meshParts(m, s.site.id);
    if (parts.length) {
      const content = d.bbox(from, d.cloudEls(c0));
      const sizes = parts.map((x) => meshCardSize(x.mesh, x.part));
      const rowW = sizes.reduce((t, z) => t + z.w, 0) + (sizes.length - 1) * 40;
      const rowH = Math.max(...sizes.map((z) => z.h));
      let mx = content.x + Math.max(0, content.w - rowW);
      const cards = parts.map((x, i): DrawnCard => {
        const at = d.els.length;
        const frame = meshCard(d, toneOf(m, x.mesh), x.mesh, x.part, mx, content.y - rowH - 100);
        meshCards.set(x.mesh.id, frame);
        mx += sizes[i].w + 40;
        return { frame, from: at, to: d.els.length };
      });
      clearCards(d, cards, waysOut().filter((w) => w.side === "top").map((w) => ({ wire: w.path[0][0], spot: d.cloudRoom(w.c, w.spot) })));
    }
    const sides = new Set(waysOut().map((w) => w.side));
    const bb = d.bbox(from, d.cloudEls(c0));
    d.shift(from, -bb.x, -bb.y); // normalise to (0, 0)
    // the box also fits its own title and subtitle (drawn 50 in from its edge)
    const w = Math.max(bb.w, textW(s.site.name, 64) + 100 - PAD * 2, textW(sub, 24) + 100 - PAD * 2);
    return { s, from, to: d.els.length, w, h: bb.h, sub, clouds, sides, meshCards };
  });
  // Packed in columns, the largest site first. Wide: it sets their height.
  // Compact: the height whose drawing is nearest the wanted shape.
  const order = [...drawn].sort((a, b) => b.w * b.h - a.w * a.h).map((t) => ({ t, w: t.w + PAD * 2, h: t.h + PAD * 2 + HEAD }));
  const below = layout === "compact" ? GAP / 1.6 : GAP / 2;
  // clouds under a site and over the next one: a row for each
  const between = (over: (typeof drawn)[number], under: (typeof drawn)[number]) => (over.sides.has("bottom") && under.sides.has("top") ? Math.max(below, TWO_ROWS) : below);
  const pack = (max: number) => {
    let x = 0, y = 0, colW = 0, bottom = 0;
    const at = order.map(({ t, w, h }, i) => {
      if (y > 0) y += between(order[i - 1].t, t);
      if (y > 0 && y + h > max) {
        x += colW + GAP;
        y = colW = 0;
      }
      const spot = { x, y };
      colW = Math.max(colW, w);
      bottom = Math.max(bottom, y + h);
      y += h;
      return spot;
    });
    // with the title and the buses above them
    return { at, shape: (x + colW) / (bottom + 900) };
  };
  const tallest = order[0]?.h ?? 0;
  let packed = pack(tallest);
  if (layout === "compact") {
    const off = (p: typeof packed) => Math.abs(Math.log(p.shape / COMPACT_SHAPE));
    const total = order.reduce((n, o) => n + o.h + GAP, 0);
    for (let max = tallest; max <= total; max += 100) {
      const p = pack(max);
      if (off(p) < off(packed)) packed = p;
    }
  }
  order.forEach(({ t, w, h }, i) => {
    const { x, y } = packed.at[i];
    // its elements into place, inside its box
    for (const e of d.els.slice(t.from, t.to)) {
      e.x += x + PAD;
      e.y += y + PAD + HEAD;
    }
    boxes.set(t.s.site.id, { x, y, w, h });
  });
  // frames + titles (drawn after: they go under the site drawings)
  for (const t of drawn) {
    const b = boxes.get(t.s.site.id)!;
    d.rect({ x: b.x, y: b.y, width: b.w, height: b.h, strokeColor: COL.ink, backgroundColor: "transparent", strokeWidth: 3 });
    d.sendBack(0);
    d.text({ x: b.x + 50, y: b.y + 40, text: t.s.site.name, size: 64, link: `/sites/${t.s.site.id}` });
    d.text({ x: b.x + 50, y: b.y + 124, text: t.sub, size: 24, color: COL.mute });
  }
  // each Internet just outside its site's frame, on the side its wire leaves
  // from, its wire round the frame's title (#368)
  const lines: Piece[] = []; // what runs between the boxes
  for (const t of drawn) {
    const b = boxes.get(t.s.site.id)!;
    // the drops of the meshes come straight down onto the cards of a site on top
    const drops = b.y > 0 ? [] : [...t.meshCards.values()].map((e): Rect => ({ x: e.x + e.width / 2 - 20, y: -4000, w: 40, h: 4000 }));
    const beside = [...[...boxes.values()].filter((o) => o !== b), ...drops];
    for (const c of t.clouds) lines.push(...piecesOf(d.moveCloudOut(c, b, undefined, undefined, undefined, headOf(b, t.s.site.name, t.sub), beside)));
  }
  // the clouds with their labels, which no line between sites runs over
  const clouds = d.clouds.map((c) => d.cloudRoom(c));
  // meshes (#359): one bus each above everything, a drop straight down
  // through the box's top edge onto the site's card
  const buses = m.meshes
    .map((mesh) => ({
      mesh,
      tone: toneOf(m, mesh),
      drops: drawn.flatMap((t) => {
        const card = t.meshCards.get(mesh.id);
        if (!card) return [];
        const x = card.x + card.width / 2, box = boxes.get(t.s.site.id)!;
        if (box.y === 0) return [{ x, to: card.y }];
        // under another site: down beside its column, then in over its own box
        const way = dropLine([x, card.y], -HEAD, box, [...boxes.values()], clouds, lines);
        lines.push(...piecesOf(way));
        return [{ x: way[0][0], to: way[1][1], via: way.slice(2) }];
      }),
    }))
    .filter((b) => b.drops.length);
  // site VPNs, only between sites in this drawing
  const vpns = m.vpns.flatMap((v) => {
    const a = boxes.get(v.a), b = boxes.get(v.b);
    return a && b ? [{ text: i18n.t("infrastructure:scene.siteVpnIps", { ips: v.ips }), ends: [a, b] as [Rect, Rect] }] : [];
  });
  const ways = siteLines(vpns.map((v) => v.ends), [...boxes.values()], clouds, lines);
  for (const way of ways) d.line(way, { strokeWidth: 5, strokeColor: COL.net, strokeStyle: "dashed" });
  // their labels last: on no box, cloud or other label, else on a ground of their own
  const full: Rect[] = [...boxes.values(), ...clouds], runs = [...lines, ...ways.flatMap(piecesOf)];
  ways.forEach((way, i) => {
    const rows = vpns[i].text.split("\n");
    const at = labelSpot(way, Math.max(...rows.map((r) => textW(r, 26))), rows.length * 26 * 1.25, full, runs);
    full.push(at);
    if (at.crossed) d.rect({ x: at.x - 4, y: at.y, width: at.w + 8, height: at.h, strokeColor: "transparent", backgroundColor: COL.white, roundness: null });
    d.text({ x: at.x, y: at.y, text: vpns[i].text, size: 26, color: COL.net });
  });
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
