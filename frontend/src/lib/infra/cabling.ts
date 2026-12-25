import { isCellularMedia, type ApplianceOverview, type HostOverview, type OverviewPort, type PortPeer } from "@/api/schemas";
import { airUplink, broadcasts, isAirPort, isCopper, peerLabel, portsInUse } from "@/lib/appliances";
import i18n from "@/i18n";
import { applianceKindLabel, COL, Drawing, textW, vlanColor } from "@/lib/infra/draw";
import { ICON } from "@/lib/infra/icons";
import type { HostCable, HostLink, InfraModel, SiteModel, WifiClient } from "@/lib/infra/model";
import { lineHosts, nodeOf, portCarriers, routerClouds, runsOn, standsOn } from "@/lib/infra/routing";
import { resolvePanel, type Cell } from "@/lib/panelLayout";
import { cellMark, portName, portTag } from "@/lib/ports";
import { uplinkCloud, type WanCloud } from "@/lib/uplinks";

/**
 * The physical cabling of one site, laid out sideways (#203). Every switch
 * or router with a cable — to a host or to another appliance (#198) — is a
 * column: the appliance at its real panel proportions (the SAME
 * `resolvePanel` the appliance page draws with), the hosts of its top-row
 * ports fanned out above, the bottom-row ones below, in port order so a
 * row's cables never cross. Every panel sits on ONE row, routers with a WAN
 * first, then their neighbours along the recorded cables.
 *
 * A host appears once, with ALL its cables. Whatever is not a straight fan —
 * a host's other cables, a cable between two columns, a router or AP drawn
 * at one column and cabled to another — runs in a channel: the strip right
 * above or below the panel row, between the panels and their boxes, one
 * track per cable (reused where two don't overlap), crossing from the top
 * strip to the bottom one in the gap between two columns. So a cable never
 * crosses a box, and its label has its own track: past the end of a run
 * shorter than it, and on a ground of its own where wires cross it all along.
 * VMs have no port cable: they are drawn inside the node they are known to
 * run on. A host on a Wi-Fi (#204) has no cable either (#210): when it reaches the site through ONE
 * AP — the one it joins, or roaming on a Wi-Fi only that AP broadcasts on
 * its network's site — it sits in a Wi-Fi box inside that AP; one that joins
 * a SET of APs (#363) sits once, in the first one's box, its chip saying
 * "also via" the others; when it roams across any AP of several, in a block
 * that joins them (their names, then the clients), since a frame around APs
 * cabled to different ports would cut through the drawing. A router with an
 * integrated access point (#630) is one of the site's APs in all of this. An
 * appliance that is a column has its Wi-Fi box in its panel, past the ports.
 *
 * A cable between two hosts (#667): a host that only another one is cabled
 * to hangs beyond that one's box, and so on down the chain, each cable a line
 * from box to box in its VLAN's colour; between two hosts that both hang from
 * a port it runs in the channel; one the drawing has no straight way for (a
 * ring) is written in both boxes. A VM cabled so has a box of its own, which
 * says the node it is on, and isn't drawn in that node too. Hosts cabled to
 * each other and to no appliance are a group of their own under the columns,
 * in the last row, which goes past the Internet wires that run down through it.
 *
 * A router's Internet wires leave on the side of its WAN ports when no box
 * hangs there, else beside the panel. From there the first column's go out of
 * the site on the left, another's go up, never down onto the groups under the
 * columns.
 *
 * A virtual appliance (#584) has no panel and no cable of its own: it sits
 * in its node's box like a VM, in the appliance's colour, with the way out of
 * each of its ports, `LAN → vmbr0 → eth0`, or that no bridge is recorded.
 *
 * The Internet lines of a host (#597) and of a virtual router hang from the
 * box of the machine it stands on — its node, else itself — one cloud per
 * line, on the side away from the panel, its wire named after the interface
 * or the port. A line a pair of routers shares is one cloud on a node that
 * runs both, else one at each. With a line and no drawn box to hang it from,
 * it has a box of its own under the columns that says why.
 *
 * An access point uplinked over the air (#580) to another one, or to a
 * router's integrated one, hangs off it by a dashed line: beyond its box, or
 * from its panel's edge when that one is a column (never from a port: there
 * is none). With something cabled to its own ports it is a column itself, and
 * so is everything it goes through; the dashed line then runs in the channel
 * like a cable.
 */
const HEAD = 300, PCOL = 54, GAPW = 30, PW = 44, PH = 32, SWH = 150, STUB = 22;
// channels: an empty one is just the ports' stubs; a track leaves room for its label
const CH0 = 34, TRACK0 = 30, TRACK = 24;
// boxes in a fan, columns, verticals in a gap between two columns
const BOXGAP = 24, COLGAP = 110, VSTEP = 16, FANGAP = 60;
const CLOUD = { w: 280, h: 104, gap: 60 };
// A WAN port's line to a cloud beside the panel leaves the port to this
// level, inside the panel's stub (short of the first track, TRACK0), then
// runs to the gap left of the panel.
const WAN_STUB = 14;

type Occupant = { kind: "host"; host: HostOverview; cable: HostCable } | { kind: "appliance"; appliance: ApplianceOverview; port: OverviewPort | null };
/** A port: x from the column's left edge, y from the panel's top. */
interface PortGeo { x: number; y: number; up: boolean; rx: number; ry: number; cell: Cell<OverviewPort> }
/** An access point's box and the ones uplinked to it over the air (#580),
 *  beyond it: `w` and `h` are the whole tree's. */
interface AirTree { a: ApplianceOverview; size: BoxSize; w: number; h: number; kids: AirTree[] }
const AIRGAP = 76;
/** A cloud beyond a box, and what its wire is called. */
interface HungCloud { uplink: WanCloud["uplink"]; tag: string }
/** A host's box and the hosts cabled through it (#667), beyond it. `lines`
 *  is what is written under its name, `l` and `r` what the whole tree takes
 *  left and right of the box's middle, `h` its height; its clouds hang `wire`
 *  right of that middle, clear of the hosts beyond. */
interface HostTree { host: HostOverview; lines: string[]; vlan: number | null; size: BoxSize; l: number; r: number; h: number; clouds: HungCloud[]; wire: number; gap: number; kids: HostKid[] }
/** One of them, with its cables to the box before it. */
interface HostKid { tree: HostTree; label: string; cables: { color: string }[] }
/** A box in a fan: x from the column's left edge. `w` is the width it takes
 *  (its tree's), the box itself is `size`; `claim` the width it keeps for
 *  itself, its clouds' when they are wider. No port = over the air, from the
 *  panel's edge at `edgeX`. */
interface Slot { o: Occupant; port: OverviewPort | null; edgeX: number; up: boolean; x: number; w: number; h: number; extra: number; size: BoxSize; tree: AirTree | null; hostTree: HostTree | null; clouds: HungCloud[]; claim: number }
type Span = [number, number];
interface Column {
  a: ApplianceOverview;
  /** What it takes on the panel row, above it and below it (from its left edge). */
  layers: { panel: Span; up: Span | null; down: Span | null };
  x: number;
  panelX: number;
  swW: number;
  /** Its Wi-Fi box: x from the panel's left edge. */
  wifi: { x: number; size: WifiSize; clients: AirChip[] } | null;
  ports: Map<string, PortGeo>;
  slots: { up: Slot[]; down: Slot[] };
  depth: { up: number; down: number };
  wan: "up" | "down" | "left" | null;
  /** Where the wires of a "left" WAN reach their clouds, from its left edge. */
  exitX: number;
}
/** One end of a channel cable: a port, the panel-facing edge of a box, or
 *  (over the air) the panel's own edge. */
interface End { col: number; x: number; up: boolean; port?: PortGeo; slot?: Slot; edge?: boolean }
interface Route { s: End; e: End; color: string; width: number; dashed?: boolean; label?: string; gap?: number; gx?: number; t1?: number; t2?: number; labelOn2?: boolean }

interface BoxSize { w: number; h: number; chipW: number; perRow: number }

/** A router's WAN ports, every one of them: the Internet is drawn once and
 *  joined to each. */
const wanPorts = (a: ApplianceOverview) => (a.kind === "router" ? a.ports.filter((p) => p.role === "wan") : []);
const wanTags = (wans: OverviewPort[]) => wans.map((w) => portTag(w, "WAN ")).join(" · ");
const CLOUD_GAP = 40;
const cloudsW = (n: number) => n * CLOUD.w + Math.max(0, n - 1) * CLOUD_GAP;
/** Draws one of them: its line's name and carrier, or plain Internet. */
function wanCloud(d: Drawing, wc: Pick<WanCloud, "uplink">, cx: number, y: number, attach: [number, number], toward: "left" | "top" | "bottom", exit?: "left" | "top") {
  const look = wc.uplink ? uplinkCloud(wc.uplink) : null;
  d.cloud(cx, y, look?.sub, { attach, toward, exit, title: look?.title, faint: look?.faint });
}
const vlanSub = (vlan: number | null) => (vlan != null ? ` · VLAN ${vlan}` : "");
const cableSub = (c: HostCable) => `${c.port.role === "mgmt" && !c.port.label ? "MGMT" : portTag(c.port, i18n.t("infrastructure:cabling.portPrefix"))} · ${c.ifName}${vlanSub(c.vlan)}`;

/** A cable between two hosts, read from one of them. */
const seenFrom = (l: HostLink, id: string) => (l.a.id === id ? { mine: l.aIf, far: l.b, farIf: l.bIf } : { mine: l.bIf, far: l.a, farIf: l.aIf });

/** The way out of each port of a virtual appliance, from the records. */
const portWays = (node: HostOverview, a: ApplianceOverview) =>
  a.ports.map((p) => {
    const bridge = p.bridges.find((b) => b.host_id === node.id);
    const names = portCarriers(node, p)?.names ?? [bridge?.label ?? i18n.t("infrastructure:path.bridgeNotRecorded")];
    return [portName(p, a.kind), ...names].join(" → ");
  });
const wayH = 15;
const virtualH = (a: ApplianceOverview) => 24 + a.ports.length * wayH + (a.ports.length ? 4 : 0);

/** The height of a host box's head: its name and the lines under it. */
const hostHead = (lines: string[]) => 64 + Math.max(0, lines.length - 1) * 16;

/** A host box as wide as ITS texts, its VMs two (three past six) per row,
 *  then its virtual appliances, one per row. */
function hostSize(s: SiteModel, h: HostOverview, lines: string[], vms: HostOverview[]): BoxSize {
  const appls = s.virtualByNode.get(h.id) ?? [];
  const perRow = vms.length > 6 ? 3 : vms.length > 1 ? 2 : 1;
  const chip = Math.max(60, ...vms.map((v) => textW(v.hostname, 11) + 16));
  const applW = Math.max(0, ...appls.flatMap((a) => [textW(a.name, 12) + 34, ...portWays(h, a).map((t) => textW(t, 10) + 16)]));
  // capped so one absurd name can't blow the column up; names are never cut
  const w = Math.min(720, Math.max(150, textW(h.hostname, 20) + 36, ...lines.map((t) => textW(t, 13) + 30), vms.length ? perRow * (chip + 6) + 22 : 0, applW ? applW + 28 : 0));
  const inside = Math.ceil(vms.length / perRow) * 24 + appls.reduce((t, a) => t + virtualH(a) + 4, 0);
  return { w, h: hostHead(lines) + (inside ? inside + 6 : 0), chipW: Math.min(chip, (w - 22) / perRow - 6), perRow };
}

const applWhere = (port: OverviewPort | null, a: ApplianceOverview, far: PortPeer | null) => {
  const air = airUplink(a);
  return port
    ? portName(port, a.kind, { lower: true })
    : air
      ? i18n.t("infrastructure:cabling.airUplink", { name: air.name })
      : far
        ? `→ ${peerLabel(far)}`
        : i18n.t("infrastructure:cabling.notCabled");
};

/** The access point of THIS site one is uplinked to over the air (#580). */
const localAir = (s: SiteModel, a: ApplianceOverview) => {
  const up = airUplink(a);
  return up ? s.appliances.find((x) => x.id === up.id) : undefined;
};

/** A client's chip: its hostname, then the other APs it joins (#363). */
type AirChip = WifiClient & { also: string[] };
const alsoVia = (c: AirChip) => (c.also.length ? i18n.t("infrastructure:cabling.alsoVia", { aps: c.also.join(", ") }) : "");
const chipTextW = (c: AirChip) => textW(c.host.hostname, 11) + (c.also.length ? textW(alsoVia(c), 10) + 8 : 0);

/** The head of an AP's Wi-Fi box: `Wi-Fi home-wifi · 3`. */
const wifiHead = (clients: WifiClient[]) =>
  i18n.t("infrastructure:cabling.wifiHead", { ssids: [...new Set(clients.map((c) => c.ssid))].join(" · "), n: clients.length });

/** A Wi-Fi box and its chips, `perRow` in a row. */
interface WifiSize { w: number; h: number; chipW: number; perRow: number }
const wifiChipW = (clients: AirChip[]) => Math.max(60, ...clients.map((c) => chipTextW(c) + 16));
const wifiH = (n: number, perRow: number) => 30 + Math.ceil(n / perRow) * 24 + 4;
/** The one in a column's panel: as wide as it takes to stay in its height. */
function panelWifiSize(clients: AirChip[]): WifiSize {
  const rows = Math.floor((SWH - 20 - 34) / 24);
  const perRow = Math.max(Math.min(clients.length, 2), Math.ceil(clients.length / rows)), chipW = wifiChipW(clients);
  return { w: Math.max(textW(wifiHead(clients), 12) + 16, perRow * (chipW + 6) + 10), h: wifiH(clients.length, perRow), chipW, perRow };
}

/** An appliance box; an AP also holds a Wi-Fi box with the clients that
 *  reach the site through it alone. */
function applSize(a: ApplianceOverview, where: string, clients: AirChip[] = []): BoxSize {
  const perRow = clients.length > 1 ? 2 : 1;
  const chip = wifiChipW(clients);
  const head = clients.length ? textW(wifiHead(clients), 12) + 36 : 0;
  const w = Math.min(720, Math.max(150, textW(a.name, 26) + 32, textW(a.model ?? applianceKindLabel(a.kind), 15) + 32, textW(where, 14) + 32, head, clients.length ? perRow * (chip + 6) + 38 : 0));
  return { w, h: clients.length ? 102 + wifiH(clients.length, perRow) + 12 : 110, chipW: Math.min(chip, (w - 38) / perRow - 6), perRow };
}

export function drawCablingSite(d: Drawing, m: InfraModel, s: SiteModel): string {
  const c0 = d.clouds.length;
  // ---- Wi-Fi clients (#210): the APs each one reaches the site through --
  const siteAps = s.appliances.filter(broadcasts);
  const joined = (c: WifiClient) => new Set(c.aps.map((a) => a.id));
  const apsOf = (c: WifiClient) =>
    c.aps.length
      ? siteAps.filter((a) => joined(c).has(a.id)).sort((x, y) => x.name.localeCompare(y.name))
      : siteAps.filter((a) => a.site_id === c.siteId && a.wifis.some((w) => w.id === c.wifiId));
  const throughOne = new Map<string, AirChip[]>(); // AP id → the clients drawn in it
  const roaming = new Map<string, { title: string; aps: ApplianceOverview[]; hosts: HostOverview[] }>();
  for (const c of s.wifiClients) {
    const aps = apsOf(c);
    // one AP, or a recorded set of them: once, in the first one's box
    if (aps.length === 1 || (c.aps.length && aps.length)) {
      const list = throughOne.get(aps[0].id) ?? [];
      if (!list.some((x) => x.host.id === c.host.id)) list.push({ ...c, also: aps.slice(1).map((a) => a.name) });
      throughOne.set(aps[0].id, list);
      continue;
    }
    const key = `${c.wifiId}:${aps.map((a) => a.id).sort().join(",") || "none"}`;
    const title = aps.length
      ? i18n.t("infrastructure:cabling.roamsAcross", { ssid: c.ssid, aps: aps.map((a) => a.name).join(" + ") })
      : i18n.t("infrastructure:cabling.onWifi", { ssid: c.ssid, ap: c.aps.map((a) => a.name).join(", ") || i18n.t("infrastructure:cabling.noApRecorded") });
    const g = roaming.get(key) ?? { title, aps, hosts: [] };
    if (!g.hosts.includes(c.host)) g.hosts.push(c.host);
    roaming.set(key, g);
  }
  const pinnedTo = (a: ApplianceOverview) => throughOne.get(a.id) ?? [];
  const cablesOf = new Map<string, HostCable[]>(); // appliance id → cables
  for (const c of s.hostCables) cablesOf.set(c.appliance.id, [...(cablesOf.get(c.appliance.id) ?? []), c]);
  // A switch or router with any cable is a column; drawing one only for its
  // hosts left a chain of switches as boxes whose own cables were never
  // followed (#198).
  const linked = new Set(s.links.flatMap((l) => [l.a.id, l.b.id]));
  const hostCount = (a: ApplianceOverview) => cablesOf.get(a.id)?.length ?? 0;
  const bandIds = new Set(
    s.appliances
      .filter((a) => cablesOf.has(a.id) || (linked.has(a.id) && (a.kind !== "ap" || !!airUplink(a))))
      // a column over the air brings along the access points it goes through
      .flatMap((a) => [a.id, ...a.wireless_path.map((h) => h.id)]),
  );
  const bands = s.appliances.filter((a) => bandIds.has(a.id));

  // ---- over the air (#580) -------------------------------------------------
  const airKids = (a: ApplianceOverview) =>
    siteAps.filter((x) => localAir(s, x)?.id === a.id).sort((x, y) => x.name.localeCompare(y.name));
  const treeOf = (a: ApplianceOverview, where: string): AirTree => {
    const size = applSize(a, where, pinnedTo(a));
    const kids = airKids(a).map((k) => treeOf(k, applWhere(null, k, null)));
    return {
      a, size, kids,
      w: Math.max(size.w, kidsW(kids)),
      h: size.h + (kids.length ? AIRGAP + Math.max(...kids.map((k) => k.h)) : 0),
    };
  };
  const kidsW = (kids: AirTree[]) => kids.reduce((t, k) => t + k.w, 0) + Math.max(0, kids.length - 1) * BOXGAP;
  const airLine = { strokeColor: COL.appl, strokeWidth: 3, strokeStyle: "dashed" } as const;
  /** The access points beyond a box, which is at `y` and centred in its tree. */
  const drawAirKids = (t: AirTree, x: number, y: number, up: boolean) => {
    const cx = x + t.w / 2, from = up ? y : y + t.size.h, to = up ? from - AIRGAP : from + AIRGAP, mid = (from + to) / 2;
    let kx = cx - kidsW(t.kids) / 2;
    for (const k of t.kids) {
      const kc = kx + k.w / 2, ky = up ? to - k.size.h : to;
      d.line(Math.abs(kc - cx) < 1 ? [[cx, from], [cx, to]] : [[cx, from], [cx, mid], [kc, mid], [kc, to]], airLine);
      d.text({ x: kc + 10, y: up ? to + 6 : to - 24, text: i18n.t("common:overTheAir"), size: 14, color: COL.appl });
      applBox(d, kc - k.size.w / 2, ky, k.a, null, null, k.size, pinnedTo(k.a));
      drawAirKids(k, kx, ky, up);
      kx += k.w + BOXGAP;
    }
  };

  // ---- column order: routers with a WAN first, then along the cables -------
  const rank = (x: ApplianceOverview, y: ApplianceOverview) =>
    Number(wanPorts(y).length > 0) - Number(wanPorts(x).length > 0) || hostCount(y) - hostCount(x) || x.name.localeCompare(y.name);
  const byId = new Map(bands.map((a) => [a.id, a]));
  const nbrs = new Map<string, ApplianceOverview[]>();
  for (const l of s.links) {
    if (l.a.id === l.b.id || !bandIds.has(l.a.id) || !bandIds.has(l.b.id)) continue;
    nbrs.set(l.a.id, [...(nbrs.get(l.a.id) ?? []), byId.get(l.b.id)!]);
    nbrs.set(l.b.id, [...(nbrs.get(l.b.id) ?? []), byId.get(l.a.id)!]);
  }
  for (const a of bands) {
    const up = localAir(s, a);
    if (!up) continue;
    nbrs.set(a.id, [...(nbrs.get(a.id) ?? []), up]);
    nbrs.set(up.id, [...(nbrs.get(up.id) ?? []), a]);
  }
  const order: ApplianceOverview[] = [];
  const seen = new Set<string>();
  for (const start of [...bands].sort(rank)) {
    if (seen.has(start.id)) continue;
    seen.add(start.id);
    const queue = [start];
    while (queue.length) {
      const a = queue.shift()!;
      order.push(a);
      for (const n of [...(nbrs.get(a.id) ?? [])].sort(rank)) {
        if (seen.has(n.id)) continue;
        seen.add(n.id);
        queue.push(n);
      }
    }
  }

  // ---- who sits at which port (first come: a host / an appliance once) -----
  const placedHost = new Set<string>();
  const placedAppl = new Map<string, { band: string; port: string }>();
  const extras: HostCable[] = [];
  const occ = new Map<string, Map<string, Occupant>>(); // band → port id → occupant
  for (const a of order) {
    const here = new Map<string, Occupant>();
    for (const c of cablesOf.get(a.id) ?? []) {
      if (placedHost.has(c.host.id)) extras.push(c);
      else {
        placedHost.add(c.host.id);
        here.set(c.port.id, { kind: "host", host: c.host, cable: c });
      }
    }
    for (const l of s.links) {
      const [mine, other, otherPort] = l.a.id === a.id ? [l.aPort, l.b, l.bPort] : l.b.id === a.id ? [l.bPort, l.a, l.aPort] : [null, null, null];
      if (!mine || !other || !otherPort || bandIds.has(other.id) || placedAppl.has(other.id) || other.site_id !== s.site.id) continue;
      placedAppl.set(other.id, { band: a.id, port: mine.id });
      here.set(mine.id, { kind: "appliance", appliance: other, port: otherPort });
    }
    occ.set(a.id, here);
  }

  // ---- the hosts cabled to a host (#667): beyond the first one that reaches
  // them, else (no appliance on the way) a group of their own
  const linksOf = new Map<string, HostLink[]>();
  for (const l of s.hostLinks) for (const h of new Set([l.a, l.b])) linksOf.set(h.id, [...(linksOf.get(h.id) ?? []), l]);
  const atPort = new Set(placedHost);
  const beyond = new Map<string, { host: HostOverview; links: HostLink[] }[]>(); // host id → the hosts that hang from it
  const drawnLinks = new Set<HostLink>();
  const hangFrom = (ids: string[]) => {
    const queue = [...ids];
    for (const id of queue) {
      for (const { far } of (linksOf.get(id) ?? []).map((l) => seenFrom(l, id)).sort((p, q) => p.far.hostname.localeCompare(q.far.hostname, undefined, { numeric: true }))) {
        if (placedHost.has(far.id)) continue;
        placedHost.add(far.id);
        const links = linksOf.get(id)!.filter((l) => seenFrom(l, id).far.id === far.id);
        links.forEach((l) => drawnLinks.add(l));
        beyond.set(id, [...(beyond.get(id) ?? []), { host: far, links }]);
        queue.push(far.id);
      }
    }
  };
  hangFrom([...atPort]);
  // the one with the most cables first, the others around it
  const apart: HostOverview[] = [];
  const ends = new Map(s.hostLinks.flatMap((l) => [l.a, l.b]).map((h) => [h.id, h]));
  for (const h of [...ends.values()].sort((a, b) => linksOf.get(b.id)!.length - linksOf.get(a.id)!.length || a.hostname.localeCompare(b.hostname, undefined, { numeric: true }))) {
    if (placedHost.has(h.id)) continue;
    placedHost.add(h.id);
    apart.push(h);
    hangFrom([h.id]);
  }
  const inChannel = s.hostLinks.filter((l) => !drawnLinks.has(l) && l.a !== l.b && atPort.has(l.a.id) && atPort.has(l.b.id));
  // no straight way between the two boxes: said in both
  const alsoCabled = (h: HostOverview) =>
    (linksOf.get(h.id) ?? [])
      .filter((l) => !drawnLinks.has(l) && !inChannel.includes(l))
      .map((l) => seenFrom(l, h.id))
      .map(({ mine, far, farIf }) => `${mine} ⇄ ${far.hostname} ${farIf}`);

  // ---- the Internet lines of the hosts (#597) and of the virtual routers
  // (#584), by the box they hang from
  const hung = new Map<string, HungCloud[]>(); // host or appliance id → its clouds
  const alone: { id: string; frame: Frame; where: string }[] = []; // with a box of their own
  const hang = (box: string, uplink: WanCloud["uplink"], tag: string) => {
    const list = hung.get(box) ?? [];
    const same = list.find((c) => c.uplink?.id === uplink?.id);
    if (same) same.tag = `${same.tag} + ${tag}`;
    else list.push({ uplink, tag });
    hung.set(box, list);
  };
  const here = new Map(lineHosts(m, s).map((x) => [x.host.id, x.lines]));
  for (const h of m.hostById.values()) {
    const own = h.interfaces.flatMap((iface) => (iface.uplink ? [{ uplink: iface.uplink, iface }] : []));
    if (!own.length) continue;
    const node = standsOn(m, h);
    const on = [h, node].find((x) => x && placedHost.has(x.id)); // its own box first
    const drawn = !!on;
    // it is drawn where it stands, all its lines with it, else where they are
    const at = (node ?? h).site_id;
    if (!drawn && (at ? at !== s.site.id : !here.has(h.id))) continue;
    const box = (on ?? h).id;
    if (!drawn) {
      const where = h.kind !== "virtual" ? i18n.t("infrastructure:cabling.notCabled") : node ? i18n.t("infrastructure:sheet.rows.on", { node: node.hostname }) : i18n.t("infrastructure:scene.nodeUnknown");
      alone.push({ id: h.id, frame: hostLook(h, vlanColor(firstVlan(h))), where });
    }
    for (const { uplink, iface } of (!drawn && !at && here.get(h.id)) || own) hang(box, uplink, [box === h.id ? null : h.hostname, iface.label].filter(Boolean).join(" · "));
  }
  for (const a of s.appliances) {
    const lines = a.virtual ? routerClouds(m, a).filter((c) => c.uplink) : [];
    if (!lines.length) continue;
    const node = nodeOf(m, a);
    const drawn = !!node && placedHost.has(node.id);
    if (!drawn) alone.push({ id: a.id, frame: applLook(a), where: runsOn(m, a)! });
    for (const c of lines) hang(drawn ? node.id : a.id, c.uplink, [drawn ? a.name : null, wanTags(c.ports)].filter(Boolean).join(" · "));
  }

  // ---- a host's box and what hangs from it ---------------------------------
  /** The VMs drawn in a node: one with a cable of its own has its own box. */
  const vmsIn = (h: HostOverview) => (s.vmsByNode.get(h.id) ?? []).filter((v) => !placedHost.has(v.id));
  const rowW = (kids: HostKid[]) => kids.reduce((t, k) => t + k.tree.l + k.tree.r, 0) + Math.max(0, kids.length - 1) * BOXGAP;
  const hostTreeOf = (host: HostOverview, line: string | null, vlan: number | null): HostTree => {
    const node = host.kind === "virtual" ? nodeOf(m, host) : null;
    const lines = [...(line ? [line] : []), ...(host.kind !== "virtual" ? [] : [node ? i18n.t("infrastructure:sheet.rows.on", { node: node.hostname }) : i18n.t("infrastructure:scene.nodeUnknown")]), ...alsoCabled(host)];
    const size = hostSize(s, host, lines, vmsIn(host));
    const clouds = hung.get(host.id) ?? [];
    const kids = (beyond.get(host.id) ?? []).map(({ host: far, links }): HostKid => {
      const { farIf } = seenFrom(links[0], host.id);
      const label = links.map((l) => seenFrom(l, host.id)).map((x) => `${x.mine} ⇄ ${x.farIf}`).join(" + ");
      const tree = hostTreeOf(far, `${host.hostname} · ${farIf}${vlanSub(links[0].vlan)}`, links[0].vlan);
      // the label starts at the box's middle
      return { tree: { ...tree, r: Math.max(tree.r, textW(label, 13) + 14) }, label, cables: links.map((l) => ({ color: vlanColor(l.vlan) })) };
    });
    const kw = rowW(kids);
    const wire = kids.length && clouds.length ? size.w / 4 : 0;
    const gap = Math.min(280, Math.max(90, kw * 0.15));
    return {
      host, lines, vlan, size, clouds, wire, gap, kids,
      l: Math.max(size.w / 2, wire ? kw + BOXGAP - wire : kw / 2, wire ? 0 : cloudsW(clouds.length) / 2),
      r: Math.max(size.w / 2, wire ? 0 : kw / 2, wire + cloudsW(clouds.length) / 2),
      h: size.h + Math.max(clouds.length ? CLOUD.gap + CLOUD.h : 0, kids.length ? gap + Math.max(...kids.map((k) => k.tree.h)) : 0),
    };
  };
  /** Its box at `y`, its middle at `cx`; the rest beyond it. */
  const drawHostTree = (t: HostTree, cx: number, y: number, up: boolean) => {
    const from = up ? y : y + t.size.h, dir = up ? -1 : 1, to = from + dir * t.gap;
    const n = t.kids.reduce((k, c) => k + c.cables.length, 0), step = Math.min(16, t.size.w / (2 * (n + 1)));
    let kx = t.wire ? cx + t.wire - BOXGAP - rowW(t.kids) : cx - rowW(t.kids) / 2;
    let i = 0;
    for (const { tree: k, label, cables } of t.kids) {
      const kc = kx + k.l;
      cables.forEach(({ color }, j) => {
        // out of the box in the order of the boxes they go to, so none cross
        const x1 = cx + (i++ - (n - 1) / 2) * step, x2 = kc - (cables.length - 1 - j) * 10;
        d.line([[x1, from], [x1, from + dir * STUB], [x2, to - dir * STUB], [x2, to]], { strokeColor: color, strokeWidth: 2 });
      });
      d.text({ x: kc + 8, y: up ? to + 2 : to - 19, text: label, size: 13, color: COL.mute });
      drawHostTree(k, kc, up ? to - k.size.h : to, up);
      kx += k.l + k.r + BOXGAP;
    }
    hostBox(d, s, cx - t.size.w / 2, y, t.host, t.lines, t.vlan, t.size, vmsIn(t.host));
    internet(d, cx + t.wire, from, up, t.clouds);
  };

  // ---- each column: its panel, its fans ------------------------------------
  const panelNote = i18n.t("infrastructure:cabling.panelAsDrawn");
  const inUse = (a: ApplianceOverview) => i18n.t("infrastructure:cabling.portsInUse", { used: portsInUse(a), total: a.ports.length });
  // where a line over the air leaves a panel: along its text, never a port
  const airX = (i: number) => 40 + (i * 24) % (HEAD - 60);
  const airN = new Map<string, number>(); // column → how many leave it
  const cols: Column[] = order.map((a, i) => {
    const panel = resolvePanel(a.ports, a.panel_layout);
    const here = occ.get(a.id)!;
    // the panel starts past the column's own texts (drawn 18 in), never on them
    let x = Math.max(HEAD, 18 + Math.max(textW(a.name, 30), textW(a.model ?? applianceKindLabel(a.kind), 17), textW(inUse(a), 15), textW(panelNote, 13)) + 30);
    const xs = panel.tracks.map((t) => {
      const at = x;
      x += t === "gap" ? GAPW : PCOL;
      return at;
    });
    const clients = pinnedTo(a);
    const wifi = clients.length ? { x: x + 8, size: panelWifiSize(clients), clients } : null;
    const swW = wifi ? wifi.x + wifi.size.w + 12 : x + 20;
    const ports = new Map<string, PortGeo>();
    for (const c of panel.cells) {
      const rx = xs[c.col - 1] + (PCOL - PW) / 2, ry = c.span ? 59 : c.row === 1 ? 34 : 84;
      const up = c.row === 1 || !!c.span;
      ports.set(c.port.id, { x: rx + PW / 2, y: up ? ry : ry + PH, up, rx, ry, cell: c });
    }
    const fan = (up: boolean): Slot[] =>
      panel.cells
        .filter((c) => (c.row === 1 || !!c.span) === up && here.has(c.port.id))
        .sort((p, q) => ports.get(p.port.id)!.x - ports.get(q.port.id)!.x)
        .map((c) => {
          const o = here.get(c.port.id)!;
          const tree = o.kind === "appliance" ? treeOf(o.appliance, applWhere(o.port, o.appliance, null)) : null;
          const hostTree = o.kind === "host" ? hostTreeOf(o.host, cableSub(o.cable), o.cable.vlan) : null;
          const size = (hostTree ?? tree!).size;
          // a router drawn here carries its Internet beyond its box, an
          // access point the ones uplinked to it; a host's are in its tree
          const clouds = o.kind === "host" ? [] : routerClouds(m, o.appliance).map((wc) => ({ uplink: wc.uplink, tag: wanTags(wc.ports) }));
          const h = (hostTree ?? tree!).h;
          // as wide on both sides: its box is in the slot's middle
          const w = hostTree ? 2 * Math.max(hostTree.l, hostTree.r) : tree!.w;
          const extra = clouds.length ? CLOUD.h + CLOUD.gap : h - size.h;
          return { o, port: c.port, edgeX: 0, up, x: 0, w, h: size.h, extra, size, tree, hostTree, clouds, claim: Math.max(w, cloudsW(clouds.length)) };
        });
    // over the air, from the panel's edge: left of every port, so first in the fan
    const airSlots = airKids(a)
      .filter((k) => !bandIds.has(k.id))
      .map((k, i): Slot => {
        const tree = treeOf(k, applWhere(null, k, null));
        return { o: { kind: "appliance", appliance: k, port: null }, port: null, edgeX: airX(i), up: true, x: 0, w: tree.w, h: tree.size.h, extra: tree.h - tree.size.h, size: tree.size, tree, hostTree: null, clouds: [], claim: tree.w };
      });
    const slots = { up: [...airSlots, ...fan(true)], down: fan(false) };
    const fanW = (l: Slot[]) => l.reduce((t, sl) => t + sl.claim, 0) + Math.max(0, l.length - 1) * BOXGAP;
    // The Internet leaves the WAN port's own row (#215): a cloud on the other
    // side would run its line across the other row's port and its cable.
    // Beside the panel when that side has a fan, or when the WANs sit on
    // both rows (only the side reaches them all); WANs with no row of their
    // own (centred, or not drawn) take whichever side is free.
    const wps = wanPorts(a), wgs = wps.map((w) => ports.get(w.id)).filter((g) => !!g);
    const rows = new Set(wgs.filter((g) => !g.cell.span).map((g) => (g.up ? "up" : "down")));
    const own = rows.size === 1 ? [...rows][0] : null;
    const freeSide = (side: "up" | "down") => !slots[side].length;
    const wan = !wps.length ? null : rows.size > 1 ? "left" : own ? (freeSide(own) ? own : "left") : freeSide("up") ? "up" : freeSide("down") ? "down" : "left";
    const left = wan === "left" ? CLOUD.w + 80 : 0;
    const nClouds = routerClouds(m, a).length;
    const inner = Math.max(swW, fanW(slots.up), fanW(slots.down), wan && wan !== "left" ? cloudsW(nClouds) : 0);
    const mid = left + inner / 2, panelX = mid - swW / 2;
    for (const g of ports.values()) {
      g.x += panelX;
      g.rx += panelX;
    }
    for (const sl of airSlots) sl.edgeX += panelX;
    for (const l of [slots.up, slots.down]) {
      let sx = mid - fanW(l) / 2;
      for (const sl of l) {
        sl.x = sx + (sl.claim - sl.w) / 2;
        sx += sl.claim + BOXGAP;
      }
    }
    // a fan only as deep as its spread needs: steep enough that two
    // neighbouring cables stay apart, not a fixed screenful
    const depth = (l: Slot[]) => (l.length ? Math.min(280, Math.max(90, ...l.map((sl) => Math.abs(sl.x + sl.w / 2 - (sl.port ? ports.get(sl.port.id)!.x : sl.edgeX)) * 0.3))) : 0);
    const wx = wgs.length ? wgs.reduce((t, g) => t + g.x, 0) / wgs.length : mid;
    const fanSpan = (l: Slot[], cloud: boolean): Span | null =>
      l.length ? [mid - fanW(l) / 2, mid + fanW(l) / 2] : cloud ? [wx - cloudsW(nClouds) / 2, wx + cloudsW(nClouds) / 2] : null;
    const layers = { panel: [panelX - left, panelX + swW] as Span, up: fanSpan(slots.up, wan === "up"), down: fanSpan(slots.down, wan === "down") };
    // Beside the panel, the first column's Internet wires go out left, where
    // nothing stands; another's go up, past its own fan and in a place no
    // neighbour's takes. Never down, onto the groups under the columns.
    let exitX = panelX - 80;
    if (wan === "left" && i > 0) {
      exitX = Math.min(panelX, layers.up?.[0] ?? panelX) - 80;
      layers.panel[0] = Math.min(layers.panel[0], exitX);
      layers.up = [exitX, layers.up?.[1] ?? exitX];
    }
    airN.set(a.id, airSlots.length);
    return { a, layers, x: 0, panelX, swW, wifi, ports, slots, depth: { up: depth(slots.up), down: depth(slots.down) }, wan, exitX };
  });
  const colOf = new Map(cols.map((c, i) => [c.a.id, i]));
  const slotOf = new Map<string, { col: number; slot: Slot }>(); // host / appliance id → its box
  cols.forEach((c, i) => [...c.slots.up, ...c.slots.down].forEach((sl) => slotOf.set(sl.o.kind === "host" ? sl.o.host.id : sl.o.appliance.id, { col: i, slot: sl })));

  // ---- what runs in the channels -------------------------------------------
  const routes: Route[] = [];
  const direct: { col: number; port: PortGeo; slot: Slot; dx: number; color: string }[] = [];
  const extraCount = new Map<string, number>();
  const boxEnd = (id: string): End | null => {
    const b = slotOf.get(id);
    if (!b) return null;
    const k = (extraCount.get(id) ?? 0) + 1;
    extraCount.set(id, k);
    return { col: b.col, x: b.slot.x + b.slot.w / 2 + Math.min(16 + 14 * k, b.slot.size.w / 2 - 8), up: b.slot.up, slot: b.slot };
  };
  const portEnd = (applianceId: string, portId: string): End | null => {
    const col = colOf.get(applianceId);
    const port = col == null ? undefined : cols[col].ports.get(portId);
    return col == null || !port ? null : { col, x: port.x, up: port.up, port };
  };
  for (const cable of extras) {
    const s0 = boxEnd(cable.host.id), e = portEnd(cable.appliance.id, cable.port.id);
    if (!s0 || !e) continue;
    if (s0.col === e.col && s0.up === e.up) direct.push({ col: e.col, port: e.port!, slot: s0.slot!, dx: s0.x - s0.slot!.x, color: vlanColor(cable.vlan) });
    else routes.push({ s: s0, e, color: vlanColor(cable.vlan), width: 2, label: `${cable.host.hostname} ${cable.ifName} → ${cable.appliance.name} ${portTag(cable.port)}` });
  }
  for (const l of inChannel) {
    const from = boxEnd(l.a.id), to = boxEnd(l.b.id);
    if (from && to) routes.push({ s: from, e: to, color: vlanColor(l.vlan), width: 2, label: `${l.a.hostname} ${l.aIf} ⇄ ${l.bIf} ${l.b.hostname}` });
  }
  for (const l of s.links) {
    const lag = !!(l.aPort.bond_id && l.bPort.bond_id);
    const color = lag ? COL.lag : COL.ink, width = lag ? 4 : 3;
    const pa = portEnd(l.a.id, l.aPort.id), pb = portEnd(l.b.id, l.bPort.id);
    if (pa && pb) {
      routes.push({ s: pa, e: pb, color, width, label: `${l.a.name} ${portTag(l.aPort)} ⇄ ${portTag(l.bPort)} ${l.b.name}` });
      continue;
    }
    // a router or AP drawn at one column, cabled to another
    for (const [appl, to, ap] of [[l.a, pb, l.aPort], [l.b, pa, l.bPort]] as const) {
      const placed = placedAppl.get(appl.id);
      if (!to || !placed || placed.band === cols[to.col].a.id) continue;
      const from = boxEnd(appl.id);
      if (from) routes.push({ s: from, e: to, color, width, label: `${appl.name} ${portTag(ap)} ⇄ ${portTag(to.port!.cell.port)}` });
    }
  }
  // from an access point's uplink to the panel it goes through (#580)
  const panelEnd = (applianceId: string, up: boolean): End => {
    const col = colOf.get(applianceId)!, k = airN.get(applianceId) ?? 0;
    airN.set(applianceId, k + 1);
    return { col, x: cols[col].panelX + airX(k), up, edge: true };
  };
  for (const a of bands) {
    const to = localAir(s, a);
    if (!to) continue;
    const own = a.ports.find((p) => isAirPort(a, p));
    const from = (own && portEnd(a.id, own.id)) ?? panelEnd(a.id, true);
    routes.push({ s: from, e: panelEnd(to.id, from.up), color: COL.appl, width: 3, dashed: true, label: i18n.t("infrastructure:cabling.airLabel", { a: a.name, b: to.name }) });
  }

  // a cable from the top strip to the bottom one crosses in the gap next to
  // its far end (gap g is left of column g)
  const gapN = new Array<number>(cols.length + 1).fill(0);
  for (const r of routes) {
    if (r.s.up === r.e.up) continue;
    r.gap = r.e.col > r.s.col ? r.e.col : r.e.col + 1;
    r.gx = gapN[r.gap]++;
  }
  const gapW = (g: number) => (gapN[g] ? COLGAP + (gapN[g] - 1) * VSTEP : g === 0 || g === cols.length ? 0 : COLGAP);
  // Columns packed per layer: panels keep their gap (and its verticals), a
  // fan may reach over a neighbour's panel when nothing of it is up there.
  const LAYERS = ["panel", "up", "down"] as const;
  cols.forEach((c, i) => {
    c.x = i === 0 ? gapW(0) - c.layers.panel[0] : -Infinity;
    for (let j = 0; j < i; j++) {
      for (const k of LAYERS) {
        const a = cols[j].layers[k], b = c.layers[k];
        if (a && b) c.x = Math.max(c.x, cols[j].x + a[1] + (k !== "panel" ? FANGAP : j === i - 1 ? gapW(i) : COLGAP) - b[0]);
      }
    }
  });
  const extent = (side: 0 | 1) =>
    cols.flatMap((c) => LAYERS.map((k) => c.layers[k]).filter((v): v is Span => !!v).map((v) => c.x + v[side]));
  const minX = Math.min(0, ...extent(0)), maxX = Math.max(0, ...extent(1));
  const gapX = (g: number, j: number) => {
    const lo = g === 0 ? cols[0].x + cols[0].layers.panel[0] - gapW(0) : cols[g - 1].x + cols[g - 1].layers.panel[1];
    const hi = g === cols.length ? lo + gapW(g) : cols[g].x + cols[g].layers.panel[0];
    return (lo + hi) / 2 - ((gapN[g] - 1) * VSTEP) / 2 + j * VSTEP;
  };
  const absX = (e: End) => cols[e.col].x + e.x;

  // tracks: greedy, nearest the panel first; a label widens its track's claim
  const claims: Record<"up" | "down", { lo: number; hi: number; set: (t: number) => void }[]> = { up: [], down: [] };
  for (const r of routes) {
    const x1 = absX(r.s), x2 = absX(r.e);
    const labelW = r.label ? textW(r.label, 13) + 24 : 0;
    const claim = (up: boolean, a: number, b: number, label: boolean, set: (t: number) => void) => {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      claims[up ? "up" : "down"].push({ lo, hi: label && hi - lo < labelW ? hi + labelW : hi, set });
    };
    if (r.gap == null) claim(r.s.up, x1, x2, true, (t) => (r.t1 = t));
    else {
      const g = gapX(r.gap, r.gx!);
      // the label goes on the longer of its two runs
      r.labelOn2 = Math.abs(x2 - g) > Math.abs(x1 - g);
      claim(r.s.up, x1, g, !r.labelOn2, (t) => (r.t1 = t));
      claim(r.e.up, g, x2, r.labelOn2, (t) => (r.t2 = t));
    }
  }
  const tracks = { up: 0, down: 0 };
  for (const side of ["up", "down"] as const) {
    const ends: number[] = [];
    for (const c of claims[side].sort((p, q) => p.lo - q.lo)) {
      let t = ends.findIndex((hi) => hi + 16 < c.lo);
      if (t < 0) t = ends.push(0) - 1;
      ends[t] = c.hi;
      c.set(t);
    }
    tracks[side] = ends.length;
  }
  const chUp = tracks.up ? TRACK0 + tracks.up * TRACK + 2 : CH0;
  const chDown = tracks.down ? TRACK0 + tracks.down * TRACK + 2 : CH0;
  const trackY = (up: boolean, t: number) => (up ? -(TRACK0 + t * TRACK) : SWH + TRACK0 + t * TRACK);
  // the panel-facing edge of a column's boxes
  const fanEdge = (c: Column, up: boolean) => (up ? -chUp - c.depth.up : SWH + chDown + c.depth.down);
  const endY = (e: End) => (e.port ? e.port.y : e.edge ? (e.up ? 0 : SWH) : fanEdge(cols[e.col], e.up));

  // ---- draw: cables first, then panels and boxes over them, labels last -----
  const labels: (() => void)[] = [];
  // every vertical run through the channels, so a label can sit clear of them
  const verticals: { x: number; y1: number; y2: number }[] = [];
  const line = (pts: [number, number][], o: Parameters<Drawing["line"]>[1]) => {
    pts.slice(1).forEach(([x, y], i) => {
      if (x === pts[i][0]) verticals.push({ x, y1: Math.min(y, pts[i][1]), y2: Math.max(y, pts[i][1]) });
    });
    d.line(pts, o);
  };
  // A cable leaves its port, not the panel's border (#209): the stretch
  // inside the panel is drawn again over the panel's fill.
  const stubs: { x: number; y1: number; y2: number; color: string; width: number; dashed?: boolean }[] = [];
  const fanLine = (px: number, py: number, up: boolean, edge: number, hx: number, color: string, width: number) => {
    const ch = up ? -chUp : SWH + chDown, dir = up ? 1 : -1;
    stubs.push({ x: px, y1: py, y2: up ? 0 : SWH, color, width });
    line([[px, py], [px, ch], [hx, edge + dir * STUB], [hx, edge]], { strokeColor: color, strokeWidth: width });
  };
  for (const c of cols) {
    for (const up of [true, false]) {
      for (const sl of c.slots[up ? "up" : "down"]) {
        const hx = c.x + sl.x + sl.w / 2, edge = fanEdge(c, up);
        if (!sl.port) {
          line([[c.x + sl.edgeX, 0], [c.x + sl.edgeX, -chUp], [hx, edge + STUB], [hx, edge]], airLine);
          labels.push(() => d.text({ x: hx + 8, y: edge + 2, text: i18n.t("common:overTheAir"), size: 13, color: COL.appl }));
          continue;
        }
        const pg = c.ports.get(sl.port.id)!;
        const host = sl.o.kind === "host";
        const far = sl.o.kind === "appliance" ? sl.o.port : null;
        const lag = !!(sl.port.bond_id && far?.bond_id);
        fanLine(c.x + pg.x, pg.y, up, edge, hx, host ? vlanColor((sl.o as { cable: HostCable }).cable.vlan) : lag ? COL.lag : COL.ink, host ? 2 : lag ? 4 : 3);
        if (far) {
          const text = `${portTag(sl.port)} ⇄ ${portTag(far)}`;
          labels.push(() => d.text({ x: hx + 8, y: up ? edge + 2 : edge - 19, text, size: 13, color: COL.mute }));
        }
      }
    }
  }
  for (const x of direct) {
    const c = cols[x.col];
    fanLine(c.x + x.port.x, x.port.y, x.slot.up, fanEdge(c, x.slot.up), c.x + x.slot.x + x.dx, x.color, 2);
  }
  for (const r of routes) {
    const x1 = absX(r.s), y1 = endY(r.s), x2 = absX(r.e), y2 = endY(r.e);
    const T1 = trackY(r.s.up, r.t1!);
    const pts: [number, number][] = [[x1, y1], [x1, T1]];
    // the run that carries the label: its ends, its track, its side
    let run = { a: x1, b: x2, y: T1, up: r.s.up };
    if (r.gap != null) {
      const g = gapX(r.gap, r.gx!), T2 = trackY(r.e.up, r.t2!);
      pts.push([g, T1], [g, T2], [x2, T2]);
      run = r.labelOn2 ? { a: g, b: x2, y: T2, up: r.e.up } : { a: x1, b: g, y: T1, up: r.s.up };
    } else pts.push([x2, T1]);
    pts.push([x2, y2]);
    line(pts, { strokeColor: r.color, strokeWidth: r.width, strokeStyle: r.dashed ? "dashed" : "solid" });
    for (const [e, x, y] of [[r.s, x1, y1], [r.e, x2, y2]] as const) {
      if (e.port) stubs.push({ x, y1: y, y2: e.port.up ? 0 : SWH, color: r.color, width: r.width, dashed: r.dashed });
    }
    if (r.label) {
      // along its own track, at the first stretch no vertical crosses; past
      // the end of a run too short for it (the track packing claimed both)
      const text = r.label, w = textW(text, 13), hi = Math.max(run.a, run.b), short = hi - Math.min(run.a, run.b) < w + 24;
      const lo = short ? hi : Math.min(run.a, run.b);
      const ly = run.up ? run.y - 19 : run.y + 3, last = short ? hi + 14 : hi - 10 - w;
      labels.push(() => {
        const clear = (lx: number) => !verticals.some((v) => v.x > lx - 6 && v.x < lx + w + 6 && v.y1 < ly + 17 && v.y2 > ly - 1);
        const lx = [lo + 10, ...verticals.map((v) => v.x + 8).filter((x) => x > lo + 10 && x <= last).sort((a, b) => a - b)].find(clear);
        // crossed wherever it goes: on a ground of its own, still readable
        if (lx == null) d.rect({ x: lo + 7, y: ly, width: w + 6, height: 17, strokeColor: "transparent", backgroundColor: COL.white, roundness: null });
        d.text({ x: lx ?? lo + 10, y: ly, text, size: 13, color: r.color });
      });
    }
  }

  let top = 0, bottom = SWH;
  for (const c of cols) {
    const x0 = c.x + c.panelX;
    // the appliance, its ports as its panel draws them
    d.rect({ x: x0, y: 0, width: c.swW, height: SWH, strokeColor: COL.appl, backgroundColor: COL.applBg, strokeWidth: 2 });
    d.text({ x: x0 + 18, y: 14, text: c.a.name, size: 30, link: `/appliances/${c.a.id}` });
    d.text({ x: x0 + 18, y: 54, text: c.a.model ?? applianceKindLabel(c.a.kind), size: 17, color: COL.mute });
    d.text({ x: x0 + 18, y: 96, text: inUse(c.a), size: 15, color: COL.appl });
    d.text({ x: x0 + 18, y: 118, text: panelNote, size: 13, color: COL.mute });
    if (c.wifi) wifiBox(d, x0 + c.wifi.x, 10, c.wifi.size, c.wifi.clients);
    for (const st of stubs) {
      if (st.x > x0 && st.x < x0 + c.swW) d.line([[st.x, st.y1], [st.x, st.y2]], { strokeColor: st.color, strokeWidth: st.width, strokeStyle: st.dashed ? "dashed" : "solid" });
    }
    for (const g of c.ports.values()) {
      const p = g.cell.port, px = c.x + g.rx;
      portCell(d, px, g.ry, p, isAirPort(c.a, p));
      // a cellular pill carries its media, not a number (#361)
      if (isCellularMedia(p.media)) continue;
      const lbl = p.role === "mgmt" ? "MGMT" : cellMark(p);
      d.text({ x: px + (lbl.length === 1 ? 17 : lbl.length === 2 ? 11 : lbl.length === 3 ? 7 : 4), y: g.ry + 8, text: lbl, size: lbl.length > 3 ? 11 : 13 });
    }
    // the occupants, at the edge of their fan
    for (const up of [true, false]) {
      const edge = fanEdge(c, up);
      for (const sl of c.slots[up ? "up" : "down"]) {
        const bx = c.x + sl.x, by = up ? edge - sl.h : edge;
        if (sl.hostTree) drawHostTree(sl.hostTree, bx + sl.w / 2, by, up);
        else if (sl.o.kind === "appliance") applBox(d, bx + (sl.w - sl.size.w) / 2, by, sl.o.appliance, sl.o.port, null, sl.size, pinnedTo(sl.o.appliance));
        if (sl.tree?.kids.length) drawAirKids(sl.tree, bx, by, up);
        internet(d, bx + sl.w / 2, up ? by : by + sl.h, up, sl.clouds);
        top = Math.min(top, by - (up ? sl.extra : 0));
        bottom = Math.max(bottom, by + sl.h + (up ? 0 : sl.extra));
      }
    }
    // the Internet at a router drawn as a column, a dashed line from each
    // WAN port (#215): one cloud per recorded line, one for the rest (#361)
    const wcs = routerClouds(m, c.a);
    if (c.wan && wcs.length) {
      const dash = (pts: [number, number][]) => line(pts, { strokeStyle: "dashed", strokeColor: COL.mute, strokeWidth: 1 });
      const geo = (wc: WanCloud) => wc.ports.map((w) => c.ports.get(w.id)).filter((g) => !!g);
      if (c.wan === "left") {
        // each port out of its own row to the stub level, along it to the
        // gap left of the panel, down (or up) to its cloud's middle; the
        // clouds stacked, the primary on top, past three closer together:
        // the wires stay short of the fans' boxes
        const ex = c.x + c.exitX;
        const step = Math.min(1, 2 / (wcs.length - 1)) * (CLOUD.h + 30);
        wcs.forEach((wc, k) => {
          const cy = SWH / 2 + (k - (wcs.length - 1) / 2) * step;
          const bus = x0 - 40 + k * 10;
          const gs = geo(wc);
          if (!gs.length) dash([[ex, cy], [x0, cy]]);
          for (const g of gs) {
            const sy = g.up ? -WAN_STUB : SWH + WAN_STUB;
            dash([[c.x + g.x, g.y], [c.x + g.x, sy], [bus, sy], [bus, cy], [ex, cy]]);
          }
          const exit = c === cols[0] ? "left" : "top";
          // on up out of the site, drawn once its frame is known
          if (exit === "top") verticals.push({ x: ex, y1: -Infinity, y2: cy });
          wanCloud(d, wc, ex - CLOUD.w / 2, cy - CLOUD.h / 2, [ex, cy], "left", exit);
          d.withCloud(d.text({ x: ex - 70, y: cy - CLOUD.h / 2 - 24, text: wanTags(wc.ports), size: 15, color: COL.mute }));
        });
      } else {
        // each port straight out to a join level short of its cloud, then
        // one line into it; the clouds side by side over the WANs
        const up = c.wan === "up";
        const all = wcs.flatMap(geo);
        const px = all.length ? c.x + all.reduce((t, g) => t + g.x, 0) / all.length : x0 + c.swW / 2;
        const edge = up ? -chUp - CLOUD.gap : SWH + chDown + CLOUD.gap;
        wcs.forEach((wc, k) => {
          const cx = px + (k - (wcs.length - 1) / 2) * (CLOUD.w + CLOUD_GAP);
          // one join level per cloud, so two clouds' lines never share one
          const join = up ? edge + (CLOUD.gap * (k + 1)) / (wcs.length + 1) : edge - (CLOUD.gap * (k + 1)) / (wcs.length + 1);
          const gs = geo(wc);
          if (!gs.length) dash([[cx, up ? 0 : SWH], [cx, edge]]);
          else if (gs.length === 1 && Math.abs(c.x + gs[0].x - cx) < 1) dash([[cx, up ? gs[0].ry : gs[0].ry + PH], [cx, edge]]);
          else {
            for (const g of gs) dash([[c.x + g.x, up ? g.ry : g.ry + PH], [c.x + g.x, join], [cx, join]]);
            dash([[cx, join], [cx, edge]]);
          }
          wanCloud(d, wc, cx, up ? edge - CLOUD.h : edge, [cx, edge], up ? "top" : "bottom");
          d.withCloud(d.text({ x: cx + 10, y: up ? edge + 4 : edge - 22, text: wanTags(wc.ports), size: 15, color: COL.mute }));
        });
        top = Math.min(top, edge - CLOUD.h);
        bottom = Math.max(bottom, edge + CLOUD.h);
      }
    }
  }
  labels.forEach((f) => f());

  // ---- what has no place on a column ---------------------------------------
  const width = Math.max(1100, maxX - minX);
  let y = bottom + (cols.length ? 180 : 0);
  /** A dashed group of chips; `aps` (a roaming block) heads it with
   *  the APs its clients move between, and its chips are dashed too. */
  const loose = (title: string, chips: Frame[], aps: ApplianceOverview[] = []) => {
    if (!chips.length) return;
    const air = aps.length > 0;
    const cw = Math.max(98, ...chips.map((c) => textW(c.name, 12) + 14));
    const per = Math.max(3, Math.floor((width - 40) / (cw + 6)));
    const rows = Math.ceil(chips.length / per);
    const head = `${title} · ${chips.length}`;
    const apW = aps.map((a) => textW(a.name, 13) + 18);
    const apRow = air ? 40 : 0;
    const w = Math.max(Math.min(per, chips.length) * (cw + 6) + 34, textW(head, 20) + 40, apW.reduce((t, x) => t + x + 6, 34));
    d.rect({ x: minX, y, width: w, height: apRow + rows * 40 + 80, strokeColor: air ? COL.appl : COL.mute, backgroundColor: "transparent", strokeStyle: "dashed" });
    d.text({ x: minX + 20, y: y + 16, text: head, size: 20, color: COL.mute });
    let ax = minX + 20;
    aps.forEach((a, i) => {
      d.rect({ x: ax, y: y + 54, width: apW[i], height: 30, strokeColor: COL.appl, backgroundColor: COL.applBg });
      d.text({ x: ax + 9, y: y + 61, text: a.name, size: 13, link: `/appliances/${a.id}` });
      ax += apW[i] + 6;
    });
    chips.forEach((c, i) => {
      const hx = minX + 20 + (i % per) * (cw + 6), hy = y + 56 + apRow + Math.floor(i / per) * 40;
      d.rect({ x: hx, y: hy, width: cw, height: 32, strokeColor: c.color, backgroundColor: c.bg, strokeStyle: air ? "dashed" : "solid" });
      d.text({ x: hx + 6, y: hy + 8, text: c.name, size: 12, link: c.link });
    });
    y += apRow + rows * 40 + 140;
  };
  const chip = (h: HostOverview) => hostLook(h, vlanColor(firstVlan(h)));
  const vmsOnShownNodes = new Set([...s.vmsByNode.entries()].filter(([node]) => placedHost.has(node)).flatMap(([, vms]) => vms.map((v) => v.id)));
  // On the air: clients roaming across several APs, in a block that names
  // them (or with no AP recorded); the rest sit in their AP's box.
  const boxed = new Set(alone.map((r) => r.id));
  const onAir = new Set(s.wifiClients.map((c) => c.host.id));
  [...roaming.values()].sort((a, b) => a.title.localeCompare(b.title)).forEach((g) => loose(g.title, g.hosts.map(chip), g.aps));
  loose(i18n.t("infrastructure:cabling.noCable"), s.hosts.filter((h) => h.kind === "physical" && !placedHost.has(h.id) && !onAir.has(h.id) && !boxed.has(h.id)).map(chip));
  const drawnIn = new Set([...s.virtualByNode].flatMap(([node, list]) => (placedHost.has(node) ? list.map((a) => a.id) : [])));
  loose(i18n.t("infrastructure:cabling.vmsNodeNotDrawn"), [
    ...s.hosts.filter((h) => h.kind === "virtual" && !vmsOnShownNodes.has(h.id) && !placedHost.has(h.id) && !boxed.has(h.id)).map(chip),
    ...s.appliances.filter((a) => a.virtual && !drawnIn.has(a.id) && !boxed.has(a.id)).map(applLook),
  ]);
  // Left over: really uncabled, or (an AP on an AP) cabled to no column.
  // This row goes past the Internet wires of the boxes above, which run
  // straight down out of the frame.
  const wires = d.clouds.slice(c0).filter((c) => c.toward === "bottom").map((c) => d.boxOf(c.els[0]).x + c.attach[0]).sort((a, b) => a - b);
  const clearOf = (x: number, w: number) => wires.reduce((at, wx) => (wx > at - 20 && wx < at + w + 20 ? wx + 40 : at), x);
  let lx = minX;
  for (const a of s.appliances.filter((x) => !x.virtual && !bandIds.has(x.id) && !placedAppl.has(x.id) && !localAir(s, x))) {
    const far = a.ports.find((p) => p.peer)?.peer ?? null;
    const tree = treeOf(a, applWhere(null, a, far));
    lx = clearOf(lx, tree.w);
    applBox(d, lx + (tree.w - tree.size.w) / 2, y, a, null, far, tree.size, pinnedTo(a));
    drawAirKids(tree, lx, y, false);
    lx += tree.w + BOXGAP;
  }
  // Cabled to each other and to no appliance (#667).
  if (apart.length) {
    const trees = apart.map((h) => hostTreeOf(h, vlanSub(firstVlan(h)).replace(" · ", "") || null, firstVlan(h)));
    const head = i18n.t("infrastructure:cabling.hostsOnly");
    const w = Math.max(textW(head, 20) + 40, trees.reduce((t, x) => t + x.l + x.r + BOXGAP, -BOXGAP) + 40);
    lx = clearOf(lx, w);
    d.rect({ x: lx, y, width: w, height: Math.max(...trees.map((t) => t.h)) + 76, strokeColor: COL.mute, backgroundColor: "transparent", strokeStyle: "dashed" });
    d.text({ x: lx + 20, y: y + 16, text: head, size: 20, color: COL.mute });
    let tx = lx + 20;
    for (const t of trees) {
      drawHostTree(t, tx + t.l, y + 56, false);
      tx += t.l + t.r + BOXGAP;
    }
    lx += w + BOXGAP;
  }
  // What has an Internet line and no drawn box to hang it from.
  for (const { id, frame, where } of alone) {
    const clouds = hung.get(id) ?? [];
    const w = Math.max(150, textW(frame.name, 20) + 36, textW(where, 13) + 30), claim = Math.max(w, cloudsW(clouds.length));
    lx = clearOf(lx, claim);
    const x = lx + (claim - w) / 2;
    drawFrame(d, x, y, w, 64, frame, [where]);
    internet(d, x + w / 2, y + 64, false, clouds);
    lx += claim + BOXGAP;
  }

  const cables = s.hostCables.length + s.hostLinks.length;
  const perHost = new Map<string, number>();
  for (const h of [...s.hostCables.map((c) => c.host), ...s.hostLinks.flatMap((l) => [...new Set([l.a, l.b])])]) perHost.set(h.id, (perHost.get(h.id) ?? 0) + 1);
  const multi = [...perHost.values()].filter((n) => n > 1).length;
  const facts = {
    appliances: i18n.t("common:counts.appliances", { count: s.appliances.length }),
    // one with no site of its own counts where its cable is
    hosts: i18n.t("common:counts.hosts", { count: new Set([...s.hosts.map((h) => h.id), ...placedHost]).size }),
    cables: i18n.t("infrastructure:cabling.cables", { count: cables }),
    count: placedHost.size,
  };
  return multi ? i18n.t("infrastructure:cabling.summaryMulti", { ...facts, multi }) : i18n.t("infrastructure:cabling.summary", facts);
}

/** A port as the appliance page draws it (FrontPanel, #215): its fill says
 *  what it is cabled to, a red border the WAN, an amber dot PoE, a cyan bar
 *  under it a LAG member, a dashed border an uplink over the air (#580). */
function portCell(d: Drawing, x: number, y: number, p: Pick<OverviewPort, "peer" | "role" | "poe" | "bond_id" | "media">, air = false) {
  const fill = !p.peer ? COL.white : p.peer.kind === "appliance" ? COL.appl : COL.hostPort;
  const wan = p.role === "wan";
  const look = air
    ? { strokeColor: COL.appl, strokeWidth: 2, strokeStyle: "dashed" as const, backgroundColor: COL.applBg }
    : { strokeColor: wan ? COL.wan : p.peer ? COL.ink : COL.mute, strokeWidth: wan ? 3 : 1, backgroundColor: fill };
  // a cellular modem (#361): a pill with its media, as on the appliance page
  if (isCellularMedia(p.media)) {
    d.ellipse({ x, y, width: PW, height: PH, ...look });
    d.label(x + PW / 2, y + PH / 2 - 7, p.media!, { size: 11, color: COL.ink });
  } else d.rect({ x, y, width: PW, height: PH, ...look, roundness: isCopper(p) ? { type: 3 } : null });
  if (p.poe) d.ellipse({ x: x + PW - 11, y: y + 4, width: 7, height: 7, strokeColor: COL.poe, backgroundColor: COL.poe });
  if (p.bond_id) d.line([[x + 3, y + PH + 6], [x + PW - 3, y + PH + 6]], { strokeColor: COL.lag, strokeWidth: 3 });
}

/** The VLANs the cabling drawing colours something by (#216): the host
 *  cables (to a port or to another host), each host's first network (boxes, VM and loose chips) and the
 *  Wi-Fi clients. VLAN order, `null` (no VLAN) last. */
export function cablingVlans(sites: SiteModel[]): (number | null)[] {
  const set = new Set<number | null>();
  for (const s of sites) {
    for (const c of s.hostCables) set.add(c.vlan);
    for (const l of s.hostLinks) for (const v of [l.vlan, firstVlan(l.a), firstVlan(l.b)]) set.add(v);
    for (const h of s.hosts) set.add(firstVlan(h));
    for (const c of s.wifiClients) set.add(c.vlan);
  }
  return [...set].sort((a, b) => (a === null ? 1 : b === null ? -1 : a - b));
}

/** The appliance-to-appliance cables the drawing has: plain ones (black)
 *  and LAG ones, both ends a LAG member (cyan, thicker); and the access
 *  points uplinked over the air (dashed, #580). */
export function cablingLinkKinds(sites: SiteModel[]): { plain: boolean; lag: boolean; air: boolean } {
  const kinds = { plain: false, lag: false, air: false };
  for (const s of sites) {
    for (const l of s.links) kinds[l.aPort.bond_id && l.bPort.bond_id ? "lag" : "plain"] = true;
    if (s.appliances.some((a) => localAir(s, a))) kinds.air = true;
  }
  return kinds;
}

/** The appliance page's port legend (FrontPanelLegend), above the drawing,
 *  then the cables: appliance to appliance (plain, LAG) and the VLAN colours
 *  of the host cables and boxes (#216), wrapped to its width. */
export function cablingLegend(d: Drawing, x: number, y: number, vlans: (number | null)[] = [], links = { plain: false, lag: false, air: false }) {
  const port = (o: Partial<Pick<OverviewPort, "peer" | "role" | "poe" | "bond_id">>) =>
    ({ peer: null, role: "access", poe: false, bond_id: null, media: "RJ45", ...o }) as const;
  const items: [string, ReturnType<typeof port>][] = [
    [i18n.t("infrastructure:cabling.legend.toHost"), port({ peer: { kind: "host" } as PortPeer })],
    [i18n.t("infrastructure:cabling.legend.toAppliance"), port({ peer: { kind: "appliance" } as PortPeer })],
    [i18n.t("infrastructure:cabling.legend.free"), port({})],
    [i18n.t("infrastructure:cabling.legend.poe"), port({ poe: true })],
    [i18n.t("infrastructure:cabling.legend.lag"), port({ bond_id: "lag" })],
    [i18n.t("infrastructure:cabling.legend.wan"), port({ role: "wan" })],
  ];
  let lx = x;
  for (const [label, p] of items) {
    portCell(d, lx, y, p);
    d.text({ x: lx + PW + 12, y: y + 4, text: label, size: 20 });
    lx += PW + 12 + textW(label, 20) + 48;
  }
  // a stretch of cable in each colour, as wide a row as the ports' one
  const right = Math.max(lx, x + 900);
  let vx = x, vy = y + PH + 26;
  type Stretch = { label: string; color: string; width: number; dashed?: boolean };
  const cables: Stretch[] = [
    ...(links.plain ? [{ label: i18n.t("infrastructure:cabling.legend.link"), color: COL.ink, width: 3 }] : []),
    ...(links.lag ? [{ label: i18n.t("infrastructure:cabling.legend.linkLag"), color: COL.lag, width: 4 }] : []),
    ...(links.air ? [{ label: i18n.t("infrastructure:cabling.legend.air"), color: COL.appl, width: 3, dashed: true }] : []),
    ...vlans.map((v): Stretch => ({ label: v === null ? i18n.t("infrastructure:scene.noVlan") : `VLAN ${v}`, color: vlanColor(v), width: 4 })),
  ];
  for (const { label, color, width, dashed } of cables) {
    const w = 40 + 10 + textW(label, 20) + 40;
    if (vx > x && vx + w > right) {
      vx = x;
      vy += 36;
    }
    d.line([[vx, vy + 14], [vx + 40, vy + 14]], { strokeColor: color, strokeWidth: width, strokeStyle: dashed ? "dashed" : "solid" });
    d.text({ x: vx + 50, y: vy + 2, text: label, size: 20 });
    vx += w;
  }
}

const firstVlan = (h: HostOverview) => h.interfaces.find((i) => i.network)?.network?.vlan ?? null;

/** How a host or a virtual appliance is named and coloured. */
interface Frame { name: string; link: string; color: string; bg: string }
const hostLook = (h: HostOverview, color: string): Frame => ({ name: h.hostname, link: `/hosts/${h.id}`, color, bg: h.kind === "virtual" ? COL.vmBg : COL.white });
const applLook = (a: ApplianceOverview): Frame => ({ name: a.name, link: `/appliances/${a.id}`, color: COL.appl, bg: COL.applBg });

/** Its box: its name, the lines under it, its colour down the left edge. */
function drawFrame(d: Drawing, x: number, y: number, w: number, h: number, { name, link, color, bg }: Frame, lines: string[]) {
  d.rect({ x, y, width: w, height: h, strokeColor: color, backgroundColor: bg, strokeWidth: 2 });
  d.rect({ x, y, width: 10, height: h, strokeColor: color, backgroundColor: color, roundness: null });
  d.text({ x: x + 18, y: y + 8, text: name, size: 20, link });
  lines.forEach((text, i) => d.text({ x: x + 18, y: y + 38 + i * 16, text, size: 13, color: COL.mute }));
}

function hostBox(d: Drawing, s: SiteModel, x: number, y: number, h: HostOverview, lines: string[], vlan: number | null, size: BoxSize, vms: HostOverview[]) {
  drawFrame(d, x, y, size.w, size.h, hostLook(h, vlanColor(vlan ?? firstVlan(h))), lines);
  const head = y + hostHead(lines);
  vms.forEach((v, k) => {
    const vx = x + 16 + (k % size.perRow) * (size.chipW + 6), vy = head + Math.floor(k / size.perRow) * 24;
    d.rect({ x: vx, y: vy, width: size.chipW, height: 20, strokeColor: vlanColor(firstVlan(v)), backgroundColor: COL.vmBg });
    d.text({ x: vx + 6, y: vy + 3, text: v.hostname, size: 11, link: `/hosts/${v.id}` });
  });
  let ay = head + Math.ceil(vms.length / size.perRow) * 24;
  for (const a of s.virtualByNode.get(h.id) ?? []) {
    d.rect({ x: x + 16, y: ay, width: size.w - 28, height: virtualH(a), strokeColor: COL.appl, backgroundColor: COL.applBg });
    d.image(x + 20, ay + 4, 16, ICON[a.kind]);
    d.text({ x: x + 40, y: ay + 4, text: a.name, size: 12, link: `/appliances/${a.id}` });
    portWays(h, a).forEach((t, i) => d.text({ x: x + 22, y: ay + 24 + i * wayH, text: t, size: 10, color: COL.mute }));
    ay += virtualH(a) + 4;
  }
}

function applBox(d: Drawing, x: number, y: number, a: ApplianceOverview, port: OverviewPort | null, far: PortPeer | null, size: BoxSize, clients: AirChip[] = []) {
  d.rect({ x, y, width: size.w, height: size.h, strokeColor: COL.appl, backgroundColor: COL.applBg, strokeWidth: 2 });
  d.text({ x: x + 16, y: y + 12, text: a.name, size: 26, link: `/appliances/${a.id}` });
  d.text({ x: x + 16, y: y + 48, text: a.model ?? applianceKindLabel(a.kind), size: 15, color: COL.mute });
  d.text({ x: x + 16, y: y + 76, text: applWhere(port, a, far), size: 14, color: COL.appl });
  if (clients.length) wifiBox(d, x + 10, y + 100, { ...size, w: size.w - 20, h: size.h - 112 }, clients);
}

/** The clients that reach the site through this AP alone, in its Wi-Fi box:
 *  dashed, they hang on no cable. */
function wifiBox(d: Drawing, x: number, y: number, size: WifiSize, clients: AirChip[]) {
  d.rect({ x, y, width: size.w, height: size.h, strokeColor: COL.appl, backgroundColor: COL.white, strokeStyle: "dashed" });
  d.text({ x: x + 8, y: y + 6, text: wifiHead(clients), size: 12, color: COL.mute });
  clients.forEach((c, k) => {
    const cx = x + 8 + (k % size.perRow) * (size.chipW + 6), cy = y + 30 + Math.floor(k / size.perRow) * 24;
    d.rect({ x: cx, y: cy, width: size.chipW, height: 20, strokeColor: vlanColor(c.vlan), backgroundColor: COL.white, strokeStyle: "dashed" });
    d.text({ x: cx + 6, y: cy + 3, text: c.host.hostname, size: 11, link: `/hosts/${c.host.id}` });
    if (c.also.length) d.text({ x: cx + 10 + textW(c.host.hostname, 11), y: cy + 4, text: alsoVia(c), size: 10, color: COL.mute });
  });
}

/** The Internet beyond a box: above it, or below a box drawn below. */
function internet(d: Drawing, cx: number, edge: number, up: boolean, clouds: HungCloud[]) {
  if (!clouds.length) return;
  const far = up ? edge - CLOUD.gap : edge + CLOUD.gap;
  d.line([[cx, edge], [cx, far]], { strokeStyle: "dashed", strokeColor: COL.mute, strokeWidth: 1 });
  clouds.forEach((wc, k) => {
    // one cloud per recorded line (#361), side by side on one wire, which
    // branches outside the site's frame (`moveCloudOut`)
    const x = cx + (k - (clouds.length - 1) / 2) * (CLOUD.w + CLOUD_GAP);
    wanCloud(d, wc, x, up ? far - CLOUD.h : far, [cx, far], up ? "top" : "bottom");
    d.withCloud(d.text({ x: x + 10, y: up ? far + 4 : far - 22, text: wc.tag, size: 15, color: COL.mute }));
  });
}
