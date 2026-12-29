import type { ApplianceOverview, Network, SiteColor, Uplink } from "@/api/schemas";
import i18n, { locale } from "@/i18n";
import { airUplink, applianceIp, broadcasts } from "@/lib/appliances";
import { drawCloudSite, type CloudSite } from "@/lib/infra/cloudLogical";
import { COL, Drawing, hostKindLabel, textW, vlanColor, type El, type Rect } from "@/lib/infra/draw";
import { clearCards, drawBuses, meshCard, meshCardSize, meshParts, toneOf, type DrawnCard, type MeshTone } from "@/lib/infra/mesh";
import { ICON, type IconKind } from "@/lib/infra/icons";
import type { InfraMesh, InfraModel, SiteModel } from "@/lib/infra/model";
import { cabledTo, lineHosts, onwardRouter, pairOf, routerOf, runsOn } from "@/lib/infra/routing";
import { uplinkCloud, uplinkDashed, wanClouds } from "@/lib/uplinks";

/**
 * The logical (L3) drawing (#301): every site in one row, each in a box
 * washed in the site's colour, its name on the top edge. In a site:
 *
 * - each router is a node on one common line (y = 0), the networks it
 *   routes in a card on its left (VLAN, name, Wi-Fi, subnet, gateway); one
 *   with an integrated access point (#630) carries the radio's mark on its
 *   disc and its SSIDs under its address, and pushes its tree down by them;
 * - a virtual router (#584) names the node it runs on; a pair behind a VIP
 *   stands side by side over one card, as which one is active is not
 *   recorded; the networks only one of the two routes are in that card under
 *   its name;
 * - which router routes a network is NOT stored, so it is never guessed
 *   (`routerOf`, `routing.ts`); a network it can't tell is in a card of its
 *   own, "router not recorded", and so are the ones a switch routes (#624),
 *   under its name: the switch itself hangs below the router it is cabled to;
 * - the Internet sits above the routers when the site records a public
 *   address (its main one, #610), joined to the routers with a WAN port
 *   (else the first one);
 * - the switches and APs cabled to a router (recorded appliance links,
 *   same site) hang below it as a tree, each drawn once; a virtual one's
 *   are the ones its node's cables reach through its bridges, and one already
 *   drawn is joined to it by a line; an access point uplinked over the air
 *   (#580) to another one, or to a router's integrated one, hangs off it by
 *   a dashed line; the ones that reach no router stand in a row underneath;
 * - a host with an Internet line of its own (#597) is a box beside the
 *   routers, under its cloud: it routes nothing;
 * - a site VPN is the ONLY line between two boxes: router to router over
 *   the top, on its own lane when spans overlap, the endpoint address of
 *   each side in a pill at that side.
 * - a mesh is a bus above the boxes and their clouds, one per mesh, with a
 *   drop onto a card in each site on it: its routers and exposed entries
 *   (#359, `mesh.ts`); never a line per pair.
 *
 * A cloud site is drawn its own way inside its box (`cloudLogical.ts`, #717);
 * a tunnel or a mesh whose other end isn't in the drawing is a pill above it.
 *
 * Signed in the header like every view; no title block.
 */

const R = 56; // router icon half-size
// the radio's mark on a router's disc: top right, or bottom right under a
// site VPN that comes down on that side
const RADIO = { size: 52, x: 47, top: -47, bottom: 38 };
const LANE0 = -180; // the lowest VPN lane, above the routers
const LANE = 60;
const PAD = 80;
const GAP = 340;

/** Light tones (Excalidraw's dark theme inverts the canvas): a wash for the
 *  box and a stroke a shade darker than `--site-*` so the name reads. */
const SITE_TINT: Record<SiteColor, { bg: string; st: string }> = {
  blue: { bg: "#e3edfb", st: "#3b82f6" },
  yellow: { bg: "#fbf4d6", st: "#ca8a04" },
  red: { bg: "#fde8e8", st: "#dc2626" },
  lime: { bg: "#ecf6dd", st: "#65a30d" },
  stone: { bg: "#f1efed", st: "#78716c" },
  slate: { bg: "#eef1f5", st: "#64748b" },
};
const NO_TINT = { bg: "#f4f4f5", st: COL.mute };

/** Which router routes each network of a site, by its id (a pair's under each
 *  of the two), or nobody recorded. `others`: the ones an appliance that is no
 *  router holds the gateway of. */
function routedBy(m: InfraModel, s: SiteModel) {
  const byRouter = new Map<string, Network[]>();
  const unrouted: Network[] = [];
  const others = new Map<string, CardPart>();
  for (const n of s.networks) {
    const by = routerOf(m, n);
    if (!by.length) unrouted.push(n);
    for (const a of by) {
      if (a.kind === "router") byRouter.set(a.id, [...(byRouter.get(a.id) ?? []), n]);
      else {
        const title = i18n.t("infrastructure:logical.routedByName", { name: a.name });
        others.set(a.id, { title, nets: [...(others.get(a.id)?.nets ?? []), n] });
      }
    }
  }
  return { byRouter, unrouted, others: [...others.values()] };
}

/** The site's routers as they are drawn: a pair is one group, any other a
 *  group of one. The boxes first, so a switch hangs from the one it is
 *  cabled to and a virtual router is joined to it. */
function routerGroups(m: InfraModel, s: SiteModel): ApplianceOverview[][] {
  const seen = new Set<string>();
  const groups = s.appliances.flatMap((a) => {
    if (a.kind !== "router" || seen.has(a.id)) return [];
    const group = pairOf(m, a).filter((x) => x.site_id === s.site.id && !seen.has(x.id));
    group.forEach((x) => seen.add(x.id));
    return [group];
  });
  const virtual = (g: ApplianceOverview[]) => g.some((a) => a.virtual);
  return [...groups.filter((g) => !virtual(g)), ...groups.filter(virtual)];
}

const centred = (d: Drawing, x: number, y: number, text: string, size: number, color: string, link?: string) => {
  const e = d.text({ x, y, text, size, color, link });
  e.x -= e.width / 2;
  return e;
};

function pill(d: Drawing, cx: number, cy: number, text: string, o: { size: number; fill: string; stroke: string; color: string; link?: string }) {
  const w = textW(text, o.size) + 26, h = Math.ceil(o.size * 1.25) + 14;
  d.rect({ x: cx - w / 2, y: cy - h / 2, width: w, height: h, backgroundColor: o.fill, strokeColor: o.stroke, strokeWidth: 1 });
  centred(d, cx, cy - (o.size * 1.25) / 2, text, o.size, o.color, o.link);
}

const icon = (d: Drawing, kind: IconKind, cx: number, cy: number, size: number) => d.image(cx - size / 2, cy - size / 2, size, ICON[kind]);

const gwText = (n: Network) =>
  !n.gateway ? "—" : i18n.t("infrastructure:logical.gw", { gw: n.gateway.includes(":") ? n.gateway : `.${n.gateway.split(".").pop()}` });

/** A network's SSIDs for its row: two by name, the rest as "+N" (#576), so a
 *  network with many doesn't stretch the card. */
function ssidText(n: Network, ssid: Map<string, string>): string {
  const names = n.wifi_ids.flatMap((id) => ssid.get(id) ?? []).sort((a, b) => a.localeCompare(b, locale(), { sensitivity: "base" }));
  return names.slice(0, 2).join(" · ") + (names.length > 2 ? ` +${names.length - 2}` : "");
}

interface CardPart { title: string; nets: Network[] }

/** The networks card, its right edge at x = `right`, centred on y = 0: its
 *  networks under a title, or under several. */
function networksCard(d: Drawing, parts: CardPart[], ssid: Map<string, string>, right: number) {
  const S = 18, RH = 38, HEAD = 48;
  const rowsOf = (nets: Network[]) => nets.map((n) => {
    return [n.vlan != null ? `VLAN ${n.vlan}` : i18n.t("infrastructure:scene.noVlan"), [n.description, ssidText(n, ssid)].filter(Boolean).join(" · "), n.subnet, gwText(n)];
  });
  const all = parts.flatMap((p) => rowsOf(p.nets));
  const cw = [0, 1, 2, 3].map((c) => Math.max(0, ...all.map((r) => textW(r[c], S))));
  const W = Math.max(...parts.map((p) => textW(p.title, 16) + 52), 26 + 18 + 12 + cw.reduce((a, b) => a + b + 26, 0));
  const H = parts.length * HEAD + all.length * RH + 10;
  const x0 = right - W, y0 = -H / 2;
  d.rect({ x: x0, y: y0, width: W, height: H, backgroundColor: "#eef2ff", strokeColor: COL.net });
  let top = y0;
  for (const { title, nets } of parts) {
    d.text({ x: x0 + 26, y: top + 14, text: title, size: 16, color: COL.net });
    rowsOf(nets).forEach((r, i) => {
      const y = top + HEAD + i * RH;
      const c = vlanColor(nets[i].vlan);
      d.rect({ x: x0 + 26, y: y + 4, width: 16, height: 16, backgroundColor: c, strokeColor: c, roundness: null });
      let x = x0 + 26 + 18 + 12;
      r.forEach((cell, k) => {
        if (cell) d.text({ x, y, text: cell, size: S, color: k === 1 || k === 3 ? COL.mute : COL.ink, link: k === 2 ? `/networks/${nets[i].id}` : undefined });
        x += cw[k] + 26;
      });
    });
    top += HEAD + nets.length * RH;
  }
  return { x0, W, H };
}

/** Under an appliance's name: its address, and the node of a virtual one. */
const applianceSub = (m: InfraModel, a: ApplianceOverview) => [applianceIp(a), runsOn(m, a)].filter(Boolean).join(" · ");

/** `air`: hung over the air (#580), not by a cable. */
interface TNode { a: ApplianceOverview; air: boolean; kids: TNode[] }

const NODE = 250; // a tree node's least width
const SUB_W = NODE - 30; // an AP's SSIDs wrap past this

/** A node's line under its name: an AP's SSIDs, else the address it is
 *  reached at. */
const subLines = (m: InfraModel, a: ApplianceOverview): string[] => (a.kind === "ap" ? ssidLines(a) : [applianceSub(m, a) || []].flat());

/** What an appliance broadcasts, wrapped, so a long list doesn't run into
 *  the next node. */
function ssidLines(a: ApplianceOverview): string[] {
  const lines: string[] = [];
  for (const w of a.wifis) {
    const last = lines.length - 1;
    const joined = last >= 0 ? `${lines[last]} · ${w.name}` : "";
    if (last >= 0 && textW(joined, 14) <= SUB_W) lines[last] = joined;
    else lines.push(w.name);
  }
  return lines;
}

/** The width a node's label takes, so neighbours are spaced to clear it. */
const labelW = (m: InfraModel, a: ApplianceOverview) => Math.max(textW(a.name, 20), ...subLines(m, a).map((l) => textW(l, 14)));

/** Draws the label; returns the height its extra SSID lines add. */
function nodeLabel(d: Drawing, m: InfraModel, a: ApplianceOverview, cx: number, y: number) {
  centred(d, cx, y, a.name, 20, COL.ink, `/appliances/${a.id}`);
  const lines = subLines(m, a);
  lines.forEach((l, i) => centred(d, cx, y + 30 + i * 20, l, 14, COL.mute));
  return Math.max(0, lines.length - 1) * 20;
}

/** One site, its routers on y = 0. Returns each router's x (and the x a
 *  VPN lands on when the site has no router). */
function drawSite(d: Drawing, m: InfraModel, s: SiteModel, cloudY: number, meshes: { mesh: InfraMesh; part: InfraMesh["sites"][number]; tone: MeshTone }[]) {
  const start = d.els.length, c0 = d.clouds.length;
  const ssid = m.ssidById;
  const { byRouter, unrouted, others } = routedBy(m, s);
  const groups = routerGroups(m, s);
  const routers = groups.flat();
  const ids = new Set(s.appliances.map((a) => a.id));
  // the recorded cables between this site's appliances, both ways
  const adj = new Map<string, ApplianceOverview[]>();
  const join = (a: ApplianceOverview, b: ApplianceOverview) => {
    for (const [x, y] of [[a, b], [b, a]]) {
      const list = adj.get(x.id) ?? [];
      if (!list.some((p) => p.id === y.id)) list.push(y);
      adj.set(x.id, list);
    }
  };
  for (const l of s.links) {
    if (!ids.has(l.a.id) || !ids.has(l.b.id) || l.a.id === l.b.id) continue;
    join(l.a, l.b);
  }
  // a virtual one's are its node's cables (#584)
  for (const a of s.appliances) if (a.virtual) for (const b of cabledTo(m, s, a)) if (b.id !== a.id) join(a, b);
  // and the uplinks over the air (#580)
  const overAir = (a: ApplianceOverview, b: ApplianceOverview) => airUplink(a)?.id === b.id || airUplink(b)?.id === a.id;
  for (const a of s.appliances) {
    const up = s.appliances.find((x) => x.id === airUplink(a)?.id);
    if (!up) continue;
    adj.set(a.id, [...(adj.get(a.id) ?? []), up]);
    adj.set(up.id, [...(adj.get(up.id) ?? []), a]);
  }
  const seen = new Set(routers.map((r) => r.id));
  const grow = (a: ApplianceOverview): TNode[] => {
    const kids = (adj.get(a.id) ?? []).filter((p) => !seen.has(p.id));
    kids.forEach((p) => seen.add(p.id));
    return kids.map((p) => ({ a: p, air: overAir(p, a), kids: [] as TNode[] })).map((n) => ((n.kids = grow(n.a)), n));
  };

  const LVL = 250;
  const width = (n: TNode): number => Math.max(NODE, labelW(m, n.a) + 40, n.kids.reduce((w, k) => w + width(k), 0));
  const treeW = (nodes: TNode[]) => nodes.reduce((w, n) => w + width(n), 0);
  // where each switch and AP stands, for a router joined to one already
  // drawn; `fresh` are the ones of the column being drawn, not yet shifted
  const at = new Map<string, { x: number; y: number; r: number }>();
  let fresh: string[] = [];
  const place = (nodes: TNode[], px: number, lineFrom: number, y: number) => {
    let x = px - treeW(nodes) / 2;
    const both = nodes.some((n) => n.air) && nodes.some((n) => !n.air);
    for (const n of nodes) {
      const w = width(n), cx = x + w / 2;
      const kind: IconKind = n.a.kind === "ap" ? "ap" : "switch";
      const r = kind === "ap" ? 38 : 46;
      // beside a cable a line over the air leaves on its own, never on top of it
      const apart = both && n.air;
      const from = apart ? px + (cx < px ? -14 : 14) : px;
      const mid = (lineFrom + y - r) / 2 - (apart ? 16 : 0);
      d.line([[from, lineFrom], [from, mid], [cx, mid], [cx, y - r]], n.air ? { strokeColor: COL.appl, strokeWidth: 2, strokeStyle: "dashed" } : { strokeColor: COL.ink, strokeWidth: 2 });
      icon(d, kind, cx, y, r * 2);
      at.set(n.a.id, { x: cx, y, r });
      fresh.push(n.a.id);
      const extra = nodeLabel(d, m, n.a, cx, y + r + 8);
      place(n.kids, cx, y + r + 62 + extra, y + LVL + extra);
      x += w;
    }
  };

  // routers side by side, each with its card on the left and its tree below;
  // a pair side by side over one card
  const routerX = new Map<string, number>();
  const foot = new Map<string, number>(); // router → under its labels
  const radios = new Map<string, El>();
  let cursor = 0;
  let cardsBottom = 0;
  const column = (draw: () => void) => {
    const from = d.els.length;
    draw();
    const b = d.bbox(from);
    const dx = cursor - b.x;
    d.shift(from, dx, 0);
    for (const id of fresh) at.get(id)!.x += dx;
    fresh = [];
    cursor += b.w + 160;
    return dx;
  };
  const routedCard = (parts: CardPart[]) => {
    cardsBottom = Math.max(cardsBottom, networksCard(d, parts, ssid, -R - 150).H / 2);
    d.line([[-R - 150, 0], [-R, 0]], { strokeColor: COL.net, strokeWidth: 2 });
  };
  const joins: { from: string; to: ApplianceOverview }[] = [];
  for (const g of groups) {
    const xs: number[] = [];
    const dx = column(() => {
      let x = 0;
      for (const r of g) {
        // a cable to a switch another one already drew is only drawn for a
        // pair and for a virtual router
        if (g.length > 1 || r.virtual) for (const a of adj.get(r.id) ?? []) if (seen.has(a.id) && !g.includes(a)) joins.push({ from: r.id, to: a });
        const kids = grow(r);
        const sub = applianceSub(m, r);
        const ssids = broadcasts(r) ? ssidLines(r) : [];
        const w = Math.max(NODE + 50, textW(r.name, 24) + 60, textW(sub, 16) + 60, ...ssids.map((l) => textW(l, 14) + 60), treeW(kids));
        const cx = xs.length ? x + w / 2 : 0;
        x = cx + w / 2;
        if (xs.length) d.line([[xs[xs.length - 1] + R, 0], [cx - R, 0]], { strokeColor: COL.net, strokeWidth: 2 });
        xs.push(cx);
        icon(d, "router", cx, 0, R * 2);
        if (broadcasts(r)) radios.set(r.id, icon(d, "radio", cx + RADIO.x, RADIO.top, RADIO.size));
        centred(d, cx, R + 10, r.name, 24, COL.ink, `/appliances/${r.id}`);
        if (sub) centred(d, cx, R + 44, sub, 16, COL.mute);
        // the SSIDs under the address, or in its place
        const lines = sub ? ssids.length : Math.max(0, ssids.length - 1);
        ssids.forEach((l, i) => centred(d, cx, R + (sub ? 68 : 46) + i * 20, l, 14, COL.mute));
        const under = R + 70 + lines * 20;
        foot.set(r.id, under);
        place(kids, cx, under, under + 210);
      }
      // the networks the whole group routes, then the ones only some of it do
      const by = (n: Network) => g.filter((r) => byRouter.get(r.id)?.includes(n));
      const all = s.networks.filter((n) => by(n).length === g.length);
      const parts: CardPart[] = all.length ? [{ title: i18n.t(g.length > 1 ? "infrastructure:logical.routedByPair" : "infrastructure:logical.routedHere"), nets: all }] : [];
      for (const n of s.networks) {
        const some = by(n);
        if (!some.length || some.length === g.length) continue;
        const title = i18n.t("infrastructure:logical.routedByName", { name: some.map((r) => r.name).join(", ") });
        const part = parts.find((p) => p.title === title);
        if (part) part.nets.push(n);
        else parts.push({ title, nets: [n] });
      }
      if (parts.length) routedCard(parts);
    });
    g.forEach((r, i) => routerX.set(r.id, xs[i] + dx));
  }
  // behind a switch another router already drew: a line to it, over its top
  // edge; to a router, into the foot of its labels
  joins.forEach(({ from, to }, k) => {
    const hx = routerX.get(from)! + 24 + (k % 3) * 12;
    const sw = at.get(to.id), rx = routerX.get(to.id);
    const look = { strokeColor: COL.ink, strokeWidth: 2 } as const;
    if (sw) {
      const y = sw.y - sw.r - 20 - (k % 3) * 8, x = sw.x + 18 + (k % 3) * 8;
      d.line([[hx, foot.get(from)!], [hx, y], [x, y], [x, sw.y - sw.r + 6]], look);
    } else if (rx != null) {
      const y = Math.max(foot.get(from)! + 30, foot.get(to.id)! + 30, cardsBottom + 20) + (k % 3) * 8, x = rx + 18 + (k % 3) * 8;
      d.line([[hx, foot.get(from)!], [hx, y], [x, y], [x, foot.get(to.id)!]], look);
    }
  });
  // the hosts with an Internet line of their own
  const served = lineHosts(m, s);
  for (const { host } of served) {
    const sub = hostKindLabel(host.kind);
    const w = Math.max(textW(host.hostname, 20), textW(sub, 14)) + 48;
    const phys = host.kind === "physical";
    const dx = column(() => {
      d.rect({ x: -w / 2, y: -R, width: w, height: R * 2, backgroundColor: phys ? COL.physBg : COL.vmBg, strokeColor: phys ? COL.phys : COL.vm, customData: { href: `/hosts/${host.id}` } });
      centred(d, 0, -22, host.hostname, 20, COL.ink, `/hosts/${host.id}`);
      centred(d, 0, 8, sub, 14, COL.mute);
    });
    routerX.set(host.id, dx);
  }
  const anyRouter = routers.length > 0;
  if (others.length) column(() => networksCard(d, others, ssid, 0));
  if (unrouted.length) column(() => networksCard(d, [{ title: anyRouter ? i18n.t("infrastructure:logical.routerNotRecorded") : i18n.t("infrastructure:logical.noRouterRecorded"), nets: unrouted }], ssid, 0));
  // the meshes the site is on (#359): a card each, side by side so every
  // drop from above lands on its own card without crossing another
  // the site without its mesh cards: where a router-less site's VPN and
  // Internet land, so neither falls on a card
  const core = d.els.length > start ? d.bbox(start) : null;
  const meshCards = new Map<string, El>();
  // tops aligned, the tallest centred on the routers' line
  const cardTop = -Math.max(0, ...meshes.map((x) => meshCardSize(x.mesh, x.part).h)) / 2;
  const cards = meshes.map((x): DrawnCard => {
    const from = d.els.length;
    column(() => void meshCards.set(x.mesh.id, meshCard(d, x.tone, x.mesh, x.part, 0, cardTop)));
    return { frame: meshCards.get(x.mesh.id)!, from, to: d.els.length };
  });

  // appliances cabled to no router: a row underneath
  const loose = s.appliances.filter((a) => !seen.has(a.id));
  if (loose.length) {
    const above = d.els.length > start;
    const b = d.bbox(start);
    const y = (above ? b.y + b.h : 0) + 140;
    if (above) d.text({ x: 0, y: y - 100, text: i18n.t("infrastructure:logical.notCabledToRouter"), size: 16, color: COL.mute });
    let x = 0;
    for (const a of loose) {
      const kind: IconKind = a.kind === "ap" ? "ap" : a.kind === "router" ? "router" : "switch";
      const w = Math.max(NODE, labelW(m, a) + 40);
      icon(d, kind, x + w / 2, y, 84);
      nodeLabel(d, m, a, x + w / 2, y + 50);
      x += w;
    }
  }

  if (!anyRouter && !others.length && !unrouted.length && !loose.length && !served.length) d.text({ x: 0, y: -14, text: i18n.t("infrastructure:scene.nothingYet"), size: 22, color: COL.mute });

  // the Internet: one cloud per recorded line (#361), above its router — a
  // pair's once, joined to both — or its host; else one, when the site
  // records a public address
  const lines: { uplink: Uplink; to: string[] }[] = [
    ...groups.flatMap((g) => g.flatMap((r) => wanClouds(r).flatMap((wc) => (wc.uplink ? [{ uplink: wc.uplink, to: g.map((x) => x.id) }] : [])))),
    ...served.flatMap(({ host, lines }) => lines.map((l) => ({ uplink: l.uplink, to: [host.id] }))),
  ];
  const pub = s.publicAddress;
  if (lines.length) {
    // the clouds side by side over the routers they serve: a pair's lines
    // are over the middle of the pair, whoever records them
    const groupOf = (id: string) => groups.find((g) => g.some((r) => r.id === id))?.map((r) => r.id) ?? [id];
    const over = new Map<string, typeof lines>();
    for (const l of lines) {
      const key = groupOf(l.to[0])[0];
      over.set(key, [...(over.get(key) ?? []), l]);
    }
    for (const [key, own] of over) {
      const xs = groupOf(key).map((id) => routerX.get(id)!);
      const mx = (Math.min(...xs) + Math.max(...xs)) / 2;
      own.forEach(({ uplink, to }, k) => {
        const cx = mx + (k - (own.length - 1) / 2) * 320;
        const look = uplinkCloud(uplink);
        const wire = { strokeColor: COL.mute, strokeWidth: 2, opacity: look.faint ? 55 : 100, strokeStyle: uplinkDashed(uplink) ? "dashed" : "solid" } as const;
        d.cloud(cx, cloudY, look.sub, { title: look.title, faint: look.faint, wire });
        const mid = cloudY + 104 + 30 + k * 14;
        for (const id of to) {
          const rx = routerX.get(id)!;
          d.line(cx === rx ? [[cx, cloudY + 104], [rx, -R]] : [[cx, cloudY + 104], [cx, mid], [rx, mid], [rx, -R]], wire);
        }
      });
    }
  } else if (pub) {
    // not a virtual router that goes out through another one
    const out = groups.filter((g) => g.every((r) => !r.virtual || !onwardRouter(m, r)));
    const wan = out.flat().filter((r) => r.ports.some((p) => p.role === "wan"));
    const to = (wan.length ? wan : out[0] ?? []).map((r) => routerX.get(r.id)!);
    if (!to.length) {
      const b = core ?? d.bbox(start);
      d.cloud(b.x + b.w / 2, cloudY, pub, { wired: false });
    } else {
      const cx = (Math.min(...to) + Math.max(...to)) / 2;
      d.cloud(cx, cloudY, pub);
      const mid = cloudY + 104 + 30;
      for (const x of to) d.line(x === cx ? [[cx, cloudY + 104], [x, -R]] : [[cx, cloudY + 104], [cx, mid], [x, mid], [x, -R]], { strokeColor: COL.mute, strokeWidth: 2 });
    }
  }

  // several lines side by side can reach over the cards' drops
  const spots: Rect[] = [];
  clearCards(d, cards, d.clouds.slice(c0).map((c) => d.cloudWay(c, { x: 0, y: cloudY, w: 0, h: 0 }, spots, 70, "top")));

  const lead = routers[0];
  const first = lead ? routerX.get(lead.id)! : core ? core.x + core.w / 2 : null;
  return { routerX, anchor: first, radio: lead && radios.get(lead.id), meshCards };
}

/** A cloud site's points, moved with its drawing. */
function moved(c: CloudSite, dx: number): CloudSite {
  return {
    landing: new Map([...c.landing].map(([id, p]) => [id, { x: p.x + dx, y: p.y }])),
    edge: { x: c.edge.x + dx, y: c.edge.y },
    tunnels: c.tunnels.map((t) => ({ ...t, x: t.x + dx })),
    ways: new Map([...c.ways].map(([id, ways]) => [id, ways.map((w) => w.map(([x, y]) => [x + dx, y] as [number, number]))])),
  };
}

/** A way that comes down through the site's name on the top edge goes past
 *  it first. */
function clearTitle(way: [number, number][], f: { x: number; y: number }, name: string): [number, number][] {
  const [x, y] = way[0];
  const past = f.x + textW(name, 26) + 90;
  return x > past ? way : [[past, f.y + 40], [x, f.y + 40], [x, y], ...way.slice(1)];
}

/** The whole logical drawing of `sites`. */
export function drawLogical(d: Drawing, m: InfraModel, sites: SiteModel[]) {
  const index = new Map(sites.map((s, i) => [s.site.id, i]));

  // VPN lanes: a span of sites shares a lane only with spans it doesn't overlap
  const vpns = m.vpns
    .filter((v) => index.has(v.a) && index.has(v.b))
    .map((v) => {
      const [ia, ib] = [index.get(v.a)!, index.get(v.b)!];
      return ia < ib ? { l: v.a, r: v.b, ipL: v.ipA, ipR: v.ipB, from: ia, to: ib, lane: 0 } : { l: v.b, r: v.a, ipL: v.ipB, ipR: v.ipA, from: ib, to: ia, lane: 0 };
    })
    .sort((x, y) => x.to - x.from - (y.to - y.from));
  const lanes: { from: number; to: number }[][] = [];
  for (const v of vpns) {
    let k = lanes.findIndex((lane) => lane.every((o) => v.to <= o.from || o.to <= v.from));
    if (k < 0) k = lanes.push([]) - 1;
    lanes[k].push(v);
    v.lane = k;
  }
  const laneY = (k: number) => LANE0 - k * LANE;
  const topLane = laneY(Math.max(0, lanes.length - 1));
  const cloudY = topLane - 100 - 104;

  // sites in one row, routers on one line
  const frames = new Map<string, { x: number; y: number; w: number; h: number; routerX: Map<string, number>; anchor: number; radio?: El; cloud?: CloudSite }>();
  let cursor = 0;
  const c0 = d.clouds.length;
  const meshCards = new Map<string, Map<string, El>>();
  for (const s of sites) {
    const from = d.els.length;
    const parts = meshParts(m, s.site.id).map((x) => ({ ...x, tone: toneOf(m, x.mesh) }));
    const cloud = s.site.cloud ? drawCloudSite(d, m, s, cloudY, parts) : undefined;
    const got = cloud ? null : drawSite(d, m, s, cloudY, parts);
    if (got) meshCards.set(s.site.id, got.meshCards);
    // framed without its Internet (#360), which goes above the box below
    const b = d.bbox(from, d.cloudEls(c0));
    const w = Math.max(b.w + PAD * 2, textW(s.site.name, 26) + 120);
    const dx = cursor + (w - b.w) / 2 - b.x;
    d.shift(from, dx, 0);
    const routerX = new Map([...(got?.routerX ?? [])].map(([id, x]) => [id, x + dx]));
    frames.set(s.site.id, { x: cursor, y: b.y - PAD - 30, w, h: b.h + PAD * 2 + 30, routerX, anchor: (got?.anchor ?? b.x + b.w / 2) + dx, radio: got?.radio, cloud: cloud && moved(cloud, dx) });
    cursor += w + GAP;
  }
  const all = [...frames.values()];
  if (!all.length) return;
  const fTop = Math.min(topLane - 90, ...all.map((f) => f.y));
  const fBot = Math.max(...all.map((f) => f.y + f.h));
  for (const f of all) {
    f.y = fTop;
    f.h = fBot - fTop;
  }

  // boxes under everything, the name on the top edge
  for (const s of sites) {
    const f = frames.get(s.site.id)!, t = (s.site.color && SITE_TINT[s.site.color]) || NO_TINT;
    d.rect({ x: f.x, y: f.y, width: f.w, height: f.h, backgroundColor: t.bg, strokeColor: t.st, strokeWidth: 2 });
    d.sendBack(0);
    const p = textW(s.site.name, 26) + 26;
    pill(d, f.x + 40 + p / 2, f.y, s.site.name, { size: 26, fill: COL.white, stroke: t.st, color: t.st, link: `/sites/${s.site.id}` });
  }

  // each Internet above its site's box (#360), its wire up through the top edge
  const clouds = d.clouds.slice(c0);
  for (const c of clouds) {
    const cx = d.boxOf(c.els[0]).x + c.attach[0];
    const f = all.find((f) => cx >= f.x && cx <= f.x + f.w) ?? all[0];
    d.moveCloudOut(c, f, 70, "top", { strokeColor: COL.mute, strokeWidth: 2 });
  }

  // meshes (#359): one bus each above the boxes and the clouds, a drop
  // straight down onto the site's card, or to a cloud site's routing machine
  const buses = m.meshes
    .map((mesh) => ({
      mesh,
      tone: toneOf(m, mesh),
      drops: sites.flatMap((s) => {
        const card = meshCards.get(s.site.id)?.get(mesh.id);
        if (card) return [{ x: card.x + card.width / 2, to: card.y }];
        const f = frames.get(s.site.id)!;
        // alone in the drawing: a pill instead (below)
        if (!sites.some((o) => o !== s && mesh.sites.some((x) => x.siteId === o.site.id))) return [];
        return (f.cloud?.ways.get(mesh.id) ?? []).map((way) => clearTitle(way, f, s.site.name)).map(([first, ...via]) => ({ x: first[0], to: first[1], via }));
      }),
    }))
    .filter((b) => b.drops.length);
  const above = Math.min(fTop, ...clouds.map((c) => d.boxOf(c.els[0]).y));

  // what a cloud site reaches that isn't in the drawing: a pill above its box
  const pills: Rect[] = clouds.map((c) => d.boxOf(c.els[0]));
  const outward = new Set<string>();
  /** Each way runs from the point under the pill to its end in the site: a
   *  mesh has one for each machine that routes it. */
  const outside = (ways: [number, number][][], texts: string[], tone: { bg: string; st: string }, dashed: boolean) => {
    const w = Math.max(...texts.map((t, i) => textW(t, i ? 14 : 18))) + 32;
    const h = texts.length > 1 ? 58 : 42;
    const x = ways[0][0][0];
    let px = x - w / 2;
    const py = fTop - 70 - h;
    for (;;) {
      const hit = pills.find((r) => px < r.x + r.w + 16 && r.x < px + w + 16 && py < r.y + r.h && r.y < py + h);
      if (!hit) break;
      px = hit.x + hit.w + 20;
    }
    pills.push({ x: px, y: py, w, h });
    const to = Math.min(Math.max(x, px + 16), px + w - 16);
    const lane = fTop - 20 - (pills.length % 4) * 10;
    for (const way of ways) {
      d.line([[to, py + h], ...(to === x ? [] : [[to, lane], [x, lane]] as [number, number][]), ...way], { strokeColor: tone.st, strokeWidth: 2, strokeStyle: dashed ? "dashed" : "solid" });
    }
    d.rect({ x: px, y: py, width: w, height: h, backgroundColor: tone.bg, strokeColor: tone.st });
    texts.forEach((t, i) => d.label(px + w / 2, py + 9 + i * 26, t, { size: i ? 14 : 18, color: tone.st }));
  };
  for (const s of sites) {
    const f = frames.get(s.site.id)!;
    if (!f.cloud) continue;
    for (const t of f.cloud.tunnels) {
      if (index.has(t.siteId)) continue;
      outside([[[t.x, t.y]]], [t.name, t.peerIp], { bg: "#eef2ff", st: COL.net }, true);
    }
    for (const { mesh } of meshParts(m, s.site.id)) {
      const others = mesh.sites.filter((x) => x.siteId !== s.site.id).map((x) => x.siteId);
      if (others.some((id) => index.has(id))) continue;
      const names = others.flatMap((id) => m.sites.find((x) => x.site.id === id)?.site.name ?? []);
      const text = names.length ? i18n.t("infrastructure:logical.meshTo", { mesh: mesh.name, sites: names.join(", ") }) : mesh.name;
      const ways = (f.cloud.ways.get(mesh.id) ?? []).map((way) => clearTitle(way, f, s.site.name));
      if (ways.length) {
        outward.add(mesh.id);
        outside(ways, [text, mesh.provider].filter((t): t is string => !!t), toneOf(m, mesh), false);
      }
    }
  }
  const busTop = drawBuses(d, buses, Math.min(above, ...pills.map((r) => r.y)) - 110);

  // site VPNs: up from the router (a cloud site's VPN gateway), along its
  // lane, down to the other one
  const drops = new Map<string, number>(); // `${site}:${side}` → drops used
  const dropAt = (site: string, other: string, side: 1 | -1): [number, number] => {
    const key = `${site}:${side}`;
    const k = drops.get(key) ?? 0;
    drops.set(key, k + 1);
    const { radio, cloud, anchor } = frames.get(site)!;
    if (cloud) {
      const at = cloud.landing.get(other) ?? cloud.edge;
      return [at.x + side * 18 * k, at.y];
    }
    if (radio && side === 1) radio.y = RADIO.bottom - RADIO.size / 2;
    return [anchor + side * (30 + 18 * k), -R + 6];
  };
  // highest lane first, so it takes the drop nearest the router
  for (const v of [...vpns].sort((x, y) => y.lane - x.lane)) {
    const y = laneY(v.lane);
    const [lx, ly] = dropAt(v.l, v.r, 1), [rx, ry] = dropAt(v.r, v.l, -1);
    d.line([[lx, ly], [lx, y], [rx, y], [rx, ry]], { strokeColor: COL.net, strokeWidth: 3, strokeStyle: "dashed" });
    pill(d, lx + 150, y, v.ipL, { size: 16, fill: "#eef2ff", stroke: COL.net, color: COL.net });
    pill(d, rx - 150, y, v.ipR, { size: 16, fill: "#eef2ff", stroke: COL.net, color: COL.net });
    const L = frames.get(v.l)!, Rt = frames.get(v.r)!;
    centred(d, v.to - v.from === 1 ? (L.x + L.w + Rt.x) / 2 : (lx + rx) / 2, y - 46, i18n.t("infrastructure:scene.siteVpn"), 20, COL.net);
  }

  // the title, the logo and the signature above everything
  const top = Math.min(above, busTop, ...pills.map((r) => r.y)) - 280;
  const nets = sites.reduce((n, s) => n + s.networks.length, 0);
  const meshCount = new Set([...buses.map((b) => b.mesh.id), ...outward]).size;
  d.image(0, top - 8, 110);
  d.text({ x: 130, y: top, text: i18n.t("infrastructure:scene.logicalTitle"), size: 48 });
  d.text({
    x: 130,
    y: top + 66,
    text: i18n.t("infrastructure:scene.fromInventory", {
      facts: [
        i18n.t("common:counts.sites", { count: sites.length }),
        i18n.t("common:counts.networks", { count: nets }),
        sites.length > 1 ? i18n.t("infrastructure:scene.siteVpns", { count: vpns.length }) : null,
        meshCount ? i18n.t("infrastructure:scene.meshes", { count: meshCount }) : null,
      ]
        .filter(Boolean)
        .join(" · "),
    }),
    size: 22,
    color: COL.mute,
  });
  d.sign(130, top + 104, 20);
}
