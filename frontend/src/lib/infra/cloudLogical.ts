import type { ApplianceOverview, HostOverview, Network } from "@/api/schemas";
import i18n from "@/i18n";
import { cloudNetworkOf, isCloudKind, wayOutOf } from "@/lib/cloud";
import { COL, Drawing, applianceKindLabel, textW } from "@/lib/infra/draw";
import { ICON } from "@/lib/infra/icons";
import type { InfraMesh, InfraModel, SiteModel } from "@/lib/infra/model";
import { lineHosts, nodeOf } from "@/lib/infra/routing";
import { wanClouds } from "@/lib/uplinks";

/**
 * A cloud site in the logical view (#717), in place of the routers-and-cards
 * drawing of a site of our own:
 *
 * - each virtual network is a dashed box, named with its ranges, the
 *   gateways on its top edge (a virtual router of ours among them) and its
 *   subnets inside, coloured by way out: public (Internet gateway), private
 *   (NAT gateway or router), none, not recorded;
 * - a gateway has a wire down to each subnet that goes out through it, a load
 *   balancer with a public address to each subnet it has an address in; one
 *   without a public address is a card inside its subnet;
 * - the machines are cards in their subnet, with their public addresses; a
 *   machine with one in a subnet with no way out is drawn like any other;
 * - the Internet sits above the gateways that face it;
 * - a mesh ends on the machine that routes it (`ways`, drawn by the caller as
 *   a bus or as a pill above), a provider's VPN on the VPN gateway
 *   (`landing`).
 *
 * Subnets in no recorded virtual network, and machines in no subnet, stand
 * beside the boxes; a site with no component draws like that too.
 */

const PAD = 24;
const GAP = 40;
const CARD_GAP = 20;
const PER_ROW = 3;

const TONE = {
  public: { st: "#059669", bg: "#ecfdf5" },
  private: { st: "#d97706", bg: "#fffbeb" },
  lb: { st: "#db2777", bg: "#fdf2f8" },
  vpn: { st: COL.net, bg: "#eef2ff" },
  none: { st: COL.mute, bg: COL.white },
  router: { st: COL.appl, bg: COL.applBg },
};
const VNET = "#7c3aed";

type Line = { text: string; size: number; color: string; link?: string };
const line = (text: string, size = 16, color: string = COL.mute, link?: string): Line => ({ text, size, color, link });

interface Card { name: string; link: string; lines: Line[]; tone: { st: string; bg: string }; routes: string[]; hostId?: string; applianceId?: string }

interface Box { net: Network | null; title: string; way: ApplianceOverview | null; cards: Card[] }

export interface CloudSite {
  /** Where a tunnel to a site lands: the top of the gateway that has it. */
  landing: Map<string, { x: number; y: number }>;
  /** Where any other VPN of the site lands. */
  edge: { x: number; y: number };
  /** The tunnels, one per gateway and site. */
  tunnels: { siteId: string; name: string; peerIp: string; x: number; y: number }[];
  /** By mesh id: the way from left of the drawing to each routing machine,
   *  from the point where it starts going down to the card. */
  ways: Map<string, [number, number][][]>;
}

const publicOf = (a: ApplianceOverview) => [...new Set(a.public_addresses.map((r) => r.address))];

const hostAddresses = (i: HostOverview["interfaces"][number]) => [...new Set([...(i.public_addresses ?? []), ...(i.uplink?.public_addresses ?? [])])];

export function drawCloudSite(d: Drawing, m: InfraModel, s: SiteModel, cloudY: number, meshes: { mesh: InfraMesh; part: InfraMesh["sites"][number] }[]): CloudSite {
  const vnets = s.appliances.filter((a) => a.kind === "vnet");
  const lineIds = new Set(lineHosts(m, s).map((x) => x.host.id));

  // what each mesh routes from here, by the machine or appliance that does
  const routes = new Map<string, string[]>();
  for (const { part } of meshes) {
    for (const r of part.routers) {
      const id = r.host_id ?? r.appliance_id;
      const subnets = part.entries.filter((e) => e.router_member_ids?.includes(r.member_id) ?? true).flatMap((e) => e.subnets);
      if (id) routes.set(id, [...new Set([...(routes.get(id) ?? []), ...subnets])]);
    }
  }
  const routing = (id: string) => (routes.get(id) ?? []).map((range) => line(i18n.t("infrastructure:logical.routes", { range }), 15, COL.net));
  const publicLines = (addresses: string[]) =>
    addresses.length ? [line(i18n.t("infrastructure:logical.publicAddress"), 14), ...addresses.map((a) => line(a, 16, TONE.public.st))] : [];

  const hostCard = (h: HostOverview, net: Network | null): Card => {
    const ifaces = h.interfaces.filter((i) => (net ? i.network?.id === net.id : true));
    const ips = ifaces.flatMap((i) => (i.ip ? [i.ip] : []));
    // with those on an interface in no network, which no other card would say
    const pub = [...new Set(h.interfaces.filter((i) => !net || !i.network || i.network.id === net.id).flatMap(hostAddresses))];
    const node = h.kind === "virtual" ? nodeOf(m, h) : null;
    return {
      name: h.hostname,
      link: `/hosts/${h.id}`,
      hostId: h.id,
      tone: h.kind === "physical" ? { st: COL.phys, bg: COL.physBg } : { st: COL.vm, bg: COL.vmBg },
      routes: routes.get(h.id) ?? [],
      lines: [
        ...ips.map((ip) => line(ip, 16, COL.ink)),
        ...(node ? [line(i18n.t("infrastructure:sheet.rows.on", { node: node.hostname }), 14)] : []),
        ...routing(h.id),
        ...publicLines(pub),
      ],
    };
  };

  const addressesIn = (a: ApplianceOverview, n: Network) => a.addresses.filter((x) => x.network.id === n.id && x.ip).map((x) => x.ip!);
  const lbs = s.appliances.filter((a) => a.kind === "lb");
  const internalLbs = lbs.filter((a) => !publicOf(a).length);
  const gateways = s.appliances.filter(
    (a) => a.kind === "igw" || a.kind === "natgw" || a.kind === "vpngw" || a.kind === "router" || (a.kind === "lb" && (publicOf(a).length || !s.networks.some((n) => addressesIn(a, n).length)))
  );
  const serves = (g: ApplianceOverview, n: Network) => (g.kind === "lb" ? !!publicOf(g).length && !!addressesIn(g, n).length : n.way_out_id === g.id);

  const meshHosts = new Set(meshes.flatMap(({ part }) => part.routers.flatMap((r) => r.host_id ?? [])));
  const placedHosts = new Set<string>();
  const boxOfNet = (n: Network): Box => {
    const way = wayOutOf(n, s.appliances);
    const hosts = s.hosts.filter((h) => h.interfaces.some((i) => i.network?.id === n.id));
    hosts.forEach((h) => placedHosts.add(h.id));
    const lbCards = [
      ...internalLbs.filter((a) => addressesIn(a, n).length).map((a): Card => ({
        name: a.name, link: `/appliances/${a.id}`, applianceId: a.id, tone: TONE.lb, routes: [],
        lines: [line(applianceKindLabel(a.kind), 14), ...addressesIn(a, n).map((ip) => line(ip, 16, COL.ink))],
      })),
    ];
    // the ones that route a mesh first, so its line reaches them
    const machines = [...hosts].sort((a, b) => Number(meshHosts.has(b.id)) - Number(meshHosts.has(a.id))).map((h) => hostCard(h, n));
    const routers = machines.filter((c) => meshHosts.has(c.hostId!));
    const cards = [...routers, ...lbCards, ...machines.filter((c) => !meshHosts.has(c.hostId!))];
    const title = n.description || (n.vlan != null ? `VLAN ${n.vlan}` : i18n.t("infrastructure:logical.subnet"));
    return { net: n, title, way, cards };
  };

  // public first, then private, none, not recorded
  const rank = (b: Box) => (b.way ? (b.way.kind === "igw" ? 0 : 1) : b.net?.no_way_out ? 2 : 3);
  const meshy = (b: Box) => b.cards.some((c) => c.hostId && meshHosts.has(c.hostId));
  const sorted = (boxes: Box[]) => boxes.sort((a, b) => Number(meshy(b)) - Number(meshy(a)) || rank(a) - rank(b));

  const inVnet = new Map<string, Box[]>(vnets.map((v) => [v.id, []]));
  const outside: Box[] = [];
  for (const n of s.networks) {
    const v = cloudNetworkOf(n, s.appliances);
    (v ? inVnet.get(v.id)! : outside).push(boxOfNet(n));
  }
  const loose = s.hosts.filter((h) => !placedHosts.has(h.id));

  const groupOfGateway = (g: ApplianceOverview): string | null => {
    if (g.cloud_network && inVnet.has(g.cloud_network.id)) return g.cloud_network.id;
    const near = s.networks.find((n) => serves(g, n)) ?? s.networks.find((n) => addressesIn(g, n).length);
    return (near && cloudNetworkOf(near, s.appliances)?.id) ?? null;
  };

  const groups = [
    ...vnets.map((v) => ({ vnet: v as ApplianceOverview | null, boxes: sorted(inVnet.get(v.id)!), gws: gateways.filter((g) => groupOfGateway(g) === v.id) })),
    { vnet: null, boxes: sorted(outside), gws: gateways.filter((g) => groupOfGateway(g) === null) },
  ];
  if (loose.length) groups[groups.length - 1].boxes.push({ net: null, title: i18n.t("infrastructure:logical.noSubnet"), way: null, cards: loose.map((h) => hostCard(h, null)) });

  // ── sizes ──
  const gwLines = (g: ApplianceOverview): Line[] => {
    const node = g.kind === "router" ? nodeOf(m, g) : null;
    const pub = [...new Set([...publicOf(g), ...wanClouds(g).flatMap((c) => c.uplink?.public_addresses ?? [])])];
    return [
      ...(pub.length ? pub.map((a) => line(a, 16)) : [line(applianceKindLabel(g.kind), 15)]),
      ...(node ? [line(i18n.t("infrastructure:sheet.rows.on", { node: node.hostname }), 14)] : []),
      ...routing(g.id),
    ];
  };
  const linesH = (lines: Line[]) => lines.reduce((h, l) => h + Math.ceil(l.size * 1.25) + 3, 0);
  const gwW = (g: ApplianceOverview) => Math.max(180, textW(g.name, 20) + 40, ...gwLines(g).map((l) => textW(l.text, l.size) + 40));
  const GW_H = Math.max(76, ...gateways.map((g) => 46 + linesH(gwLines(g))));
  const top = -GW_H / 2;

  const cardW = (c: Card) => Math.max(170, textW(c.name, 20) + 36, ...c.lines.map((l) => textW(l.text, l.size) + 36));
  const cardH = Math.max(80, ...groups.flatMap((g) => g.boxes.flatMap((b) => b.cards.map((c) => 48 + linesH(c.lines)))));
  const footer = (b: Box) =>
    !b.net
      ? ""
      : b.way
        ? i18n.t(b.way.kind === "igw" ? "infrastructure:logical.wayPublic" : "infrastructure:logical.wayPrivate", { name: b.way.name })
        : i18n.t(b.net.no_way_out ? "infrastructure:logical.wayNone" : "infrastructure:logical.wayUnknown");
  const rowsOf = (b: Box) => Array.from({ length: Math.ceil(b.cards.length / PER_ROW) }, (_, i) => b.cards.slice(i * PER_ROW, (i + 1) * PER_ROW));
  const rowW = (row: Card[]) => row.reduce((w, c) => w + cardW(c) + CARD_GAP, -CARD_GAP);
  const boxW = (b: Box) =>
    Math.max(300, textW(b.title, 20) + 40, textW(b.net?.subnet ?? "", 16) + 40, textW(footer(b), 16) + 40, ...rowsOf(b).map((r) => rowW(r) + 40));
  const rows = Math.max(1, ...groups.flatMap((g) => g.boxes.map((b) => rowsOf(b).length)));
  const BOX_H = 84 + rows * (cardH + CARD_GAP) + 44;

  const lanes = Math.max(0, ...groups.map((g) => g.gws.length));
  const SUB_TOP = GW_H / 2 + 64 + lanes * 14;
  const meshLines = meshes.reduce((n, x) => n + Math.max(1, x.part.routers.length), 0);
  const BOTTOM = SUB_TOP + BOX_H + 20 + meshLines * 14;

  // ── drawing ──
  const gwAt = new Map<string, { x: number; w: number }>();
  const cardAt = new Map<string, { x: number; y: number; group: number; first: boolean; subX: number }>();
  const subnetAt: { net: Network; x: number; w: number }[] = [];
  const wired: ApplianceOverview[] = [];
  const groupX: { x: number; w: number; vnet: boolean }[] = [];
  let cursor = 0;
  groups.forEach((group, gi) => {
    if (!group.vnet && !group.boxes.length && !group.gws.length) return;
    const x0 = cursor;
    // subnets
    const subAt = new Map<Box, { x: number; w: number }>();
    let x = x0 + PAD;
    for (const b of group.boxes) {
      subAt.set(b, { x, w: boxW(b) });
      x += boxW(b) + GAP;
    }
    const subsRight = group.boxes.length ? x - GAP : x0 + PAD;
    // gateways, each cluster centred over the first subnet it serves
    const order = { lb: 0, router: 1, igw: 2, natgw: 3, vpngw: 4 } as Record<string, number>;
    const gws = [...group.gws].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
    const primary = (g: ApplianceOverview) => group.boxes.find((b) => b.net && serves(g, b.net));
    const clusters = group.boxes.map((b) => ({ at: subAt.get(b)!.x + subAt.get(b)!.w / 2, gws: gws.filter((g) => primary(g) === b) }));
    const free = gws.filter((g) => !primary(g));
    const idle = clusters.filter((c) => !c.gws.length).pop();
    if (free.length) {
      if (idle) idle.gws = free;
      else clusters.push({ at: Infinity, gws: free });
    }
    let right = x0 + PAD - GAP;
    for (const c of clusters) {
      if (!c.gws.length) continue;
      const w = c.gws.reduce((t, g) => t + gwW(g) + GAP, -GAP);
      let gx = Math.max(right + GAP, c.at === Infinity ? subsRight - w : c.at - w / 2);
      for (const g of c.gws) {
        gwAt.set(g.id, { x: gx + gwW(g) / 2, w: gwW(g) });
        gx += gwW(g) + GAP;
      }
      right = gx - GAP;
    }
    const nameW = group.vnet ? textW([group.vnet.name, ...(group.vnet.ranges ?? [])].join(" · "), 18) + PAD * 2 : 0;
    const w = Math.max(subsRight + PAD, right + PAD, x0 + nameW) - x0;

    if (group.vnet) {
      d.rect({ x: x0, y: 0, width: w, height: BOTTOM + 40, backgroundColor: "transparent", strokeColor: VNET, strokeStyle: "dashed", strokeWidth: 2 });
      d.text({ x: x0 + PAD, y: BOTTOM + 8, text: group.vnet.name, size: 18, color: VNET, link: `/appliances/${group.vnet.id}` });
      if (group.vnet.ranges?.length)
        d.text({ x: x0 + PAD + textW(group.vnet.name, 18) + 12, y: BOTTOM + 8, text: group.vnet.ranges.join(" · "), size: 18, color: COL.mute });
    }
    groupX.push({ x: x0, w, vnet: !!group.vnet });
    cursor += w + GAP * 2;

    for (const b of group.boxes) {
      const { x: bx, w: bw } = subAt.get(b)!;
      if (b.net) subnetAt.push({ net: b.net, x: bx, w: bw });
      const tone = b.way ? (b.way.kind === "igw" ? TONE.public : TONE.private) : TONE.none;
      d.rect({ x: bx, y: SUB_TOP, width: bw, height: BOX_H, backgroundColor: "transparent", strokeColor: tone.st, strokeWidth: 2, strokeStyle: !b.net?.no_way_out && !b.way ? "dashed" : "solid" });
      d.text({ x: bx + 20, y: SUB_TOP + 14, text: b.title, size: 20 });
      if (b.net) {
        d.text({ x: bx + 20, y: SUB_TOP + 44, text: b.net.subnet, size: 16, color: COL.mute, link: `/networks/${b.net.id}` });
        d.text({ x: bx + 20, y: SUB_TOP + BOX_H - 34, text: footer(b), size: 16, color: tone.st });
      }
      rowsOf(b).forEach((row, ri) => {
        let cx = bx + 20;
        const cy = SUB_TOP + 84 + ri * (cardH + CARD_GAP);
        row.forEach((c, ci) => {
          const cw = cardW(c);
          d.rect({ x: cx, y: cy, width: cw, height: cardH, backgroundColor: c.tone.bg, strokeColor: c.tone.st, customData: { href: c.link } });
          d.text({ x: cx + 18, y: cy + 14, text: c.name, size: 20, link: c.link });
          let ly = cy + 46;
          for (const l of c.lines) {
            d.text({ x: cx + 18, y: ly, text: l.text, size: l.size, color: l.color });
            ly += Math.ceil(l.size * 1.25) + 3;
          }
          const id = c.hostId ?? c.applianceId!;
          if (!cardAt.has(id)) cardAt.set(id, { x: cx, y: cy + 30, group: gi, first: ci === 0, subX: bx });
          cx += cw + CARD_GAP;
        });
      });
    }
    wired.push(...gws);
  });

  // wires from the gateways down to their subnets, one outside the gateway's
  // virtual network included, then the gateways over them
  let lane = 0;
  const toneOfGw = (g: ApplianceOverview) =>
    g.kind === "igw" ? TONE.public : g.kind === "natgw" ? TONE.private : g.kind === "vpngw" ? TONE.vpn : g.kind === "lb" ? TONE.lb : TONE.router;
  for (const g of wired) {
    const { x } = gwAt.get(g.id)!;
    const color = g.kind === "router" ? TONE.private.st : toneOfGw(g).st;
    for (const sub of subnetAt.filter((b) => serves(g, b.net))) {
      const tx = Math.min(Math.max(x, sub.x + 30), sub.x + sub.w - 30);
      const y = GW_H / 2 + 20 + (lane % Math.max(1, lanes)) * 14;
      d.line(tx === x ? [[x, GW_H / 2], [x, SUB_TOP]] : [[x, GW_H / 2], [x, y], [tx, y], [tx, SUB_TOP]], { strokeColor: color, strokeWidth: 2 });
    }
    lane += 1;
  }
  for (const [id, at] of gwAt) {
    const g = m.applianceById.get(id)!;
    const tone = toneOfGw(g);
    d.rect({ x: at.x - at.w / 2, y: top, width: at.w, height: GW_H, backgroundColor: tone.bg, strokeColor: tone.st, strokeWidth: 2, customData: { href: `/appliances/${g.id}` } });
    const name = d.text({ x: at.x, y: top + 12, text: g.name, size: 20, link: `/appliances/${g.id}` });
    name.x -= name.width / 2;
    let ly = top + 42;
    for (const l of gwLines(g)) {
      d.label(at.x, ly, l.text, { size: l.size, color: l.color });
      ly += Math.ceil(l.size * 1.25) + 3;
    }
  }

  // ── the Internet ──
  const facing = gateways.filter(
    (g) =>
      gwAt.has(g.id) &&
      (g.kind === "igw" || g.kind === "natgw" || (g.kind === "lb" && publicOf(g).length) || (g.kind === "router" && (publicOf(g).length || wanClouds(g).some((c) => c.uplink) || s.networks.some((n) => serves(g, n)))))
  );
  // machines no gateway serves but with an address or a line of their own
  const direct = facing.length
    ? []
    : [...cardAt].filter(([id]) => lineIds.has(id) || m.hostById.get(id)?.interfaces.some((i) => hostAddresses(i).length)).map(([, at]) => at);
  const looseDirect = facing.length ? loose.filter((h) => lineIds.has(h.id)).map((h) => cardAt.get(h.id)!) : [];
  const targets: { x: number; y: number; color: string }[] = [
    ...facing.map((g) => ({ x: gwAt.get(g.id)!.x, y: top, color: g.kind === "router" ? TONE.router.st : toneOfGw(g).st })),
    ...[...new Map([...direct, ...looseDirect].map((at) => [at.subX, { x: at.subX + 150, y: SUB_TOP, color: COL.mute }])).values()],
  ];
  if (targets.length) {
    const cx = targets.reduce((t, p) => t + p.x, 0) / targets.length;
    d.cloud(cx, cloudY, "", { wired: true });
    const mid = cloudY + 134;
    for (const p of targets) {
      d.line([[cx, cloudY + 104], [cx, mid], [p.x, mid]], { strokeColor: COL.mute, strokeWidth: 2 });
      d.line([[p.x, mid], [p.x, p.y]], { strokeColor: p.color, strokeWidth: 2 });
    }
  }

  // ── appliances of our own that are no gateway: switches, APs ──
  const rest = s.appliances.filter((a) => !isCloudKind(a.kind) && a.kind !== "router");
  let rx = 0;
  for (const a of rest) {
    const w = Math.max(250, textW(a.name, 20) + 40);
    const y = BOTTOM + 130;
    d.image(rx + w / 2 - 42, y - 42, 84, ICON[a.kind === "ap" ? "ap" : "switch"]);
    const e = d.text({ x: rx + w / 2, y: y + 50, text: a.name, size: 20, link: `/appliances/${a.id}` });
    e.x -= e.width / 2;
    rx += w;
  }

  if (!groupX.length && !rest.length) d.text({ x: 0, y: -14, text: i18n.t("infrastructure:scene.nothingYet"), size: 22, color: COL.mute });

  // ── links ──
  const landing = new Map<string, { x: number; y: number }>();
  const tunnels: CloudSite["tunnels"] = [];
  for (const [id, at] of gwAt) {
    for (const t of m.applianceById.get(id)!.tunnels) {
      if (tunnels.some((x) => x.siteId === t.site_id && x.x === at.x)) continue;
      tunnels.push({ siteId: t.site_id, name: t.site_name, peerIp: t.peer_ip, x: at.x, y: top });
      landing.set(t.site_id, { x: at.x, y: top });
    }
  }
  const firstVnet = groupX.find((g) => g.vnet);
  const edge = firstVnet ? { x: firstVnet.x + firstVnet.w - 60, y: 0 } : { x: groupX[0]?.x ?? 0, y: top };

  // meshes: down the left of everything, then into the routing machine from
  // its left, going round under the subnets when it isn't the leftmost
  const ways = new Map<string, [number, number][][]>();
  let k = 0;
  const left = (groupX[0]?.x ?? 0) - 24;
  for (const { mesh, part } of meshes) {
    const paths: [number, number][][] = [];
    const channel = left - meshes.findIndex((x) => x.mesh === mesh) * 18;
    for (const r of part.routers) {
      const id = r.host_id ?? r.appliance_id;
      const card = id ? cardAt.get(id) : undefined;
      const gw = id ? gwAt.get(id) : undefined;
      if (card) {
        const y = card.y + k * 8;
        if (card.first && card.subX === (groupX[0]?.x ?? 0) + PAD) paths.push([[channel, y], [card.x, y]]);
        else {
          const under = SUB_TOP + BOX_H + 14 + k * 14, gap = card.subX - 20 - k * 4;
          // in from the card's left: through the subnet's own margin
          paths.push([[channel, under], [gap, under], [gap, y], [card.x, y]]);
        }
        k += 1;
      } else if (gw) {
        const y = top - 20 - k * 8;
        paths.push([[channel, y], [gw.x - gw.w / 4, y], [gw.x - gw.w / 4, top]]);
        k += 1;
      }
    }
    // no routing machine of this site is drawn: it ends on the edge
    if (!paths.length) paths.push([[channel, SUB_TOP / 2 + GW_H / 4], [groupX[0]?.x ?? 0, SUB_TOP / 2 + GW_H / 4]]);
    ways.set(mesh.id, paths);
  }

  return { landing, edge, tunnels, ways };
}
