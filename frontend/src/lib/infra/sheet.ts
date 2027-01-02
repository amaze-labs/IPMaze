import type { ApplianceOverview, HostOverview, Network, NetworkAddress, Wifi } from "@/api/schemas";
import { extraPublicAddresses, isUnassignedPublic, ownerHidden, publicAddressesText } from "@/lib/publicAddresses";
import i18n, { locale } from "@/i18n";
import { isCloudKind } from "@/lib/cloud";
import { applianceIp } from "@/lib/appliances";
import { ROLE_META } from "@/lib/hostRoles";
import { wifiConnection } from "@/lib/interfaces";
import { networkWifis } from "@/lib/networks";
import { byUplinkRole, uplinkCloud, uplinkSpeed, wanClouds } from "@/lib/uplinks";
import { WIDE } from "@/lib/infra/draw";
import type { InfraModel, SiteModel } from "@/lib/infra/model";
import { lineHosts, nodeOf, routerOf } from "@/lib/infra/routing";
import { nodesHidden } from "@/lib/hostTree";

/**
 * The IP sheet (#263): a printable A4 directory of one site's addresses,
 * network by network, in address order. Everything comes from the read
 * models — the rows are `GET /api/networks/{id}/addresses` as they are, the
 * notes join them to the host overview — nothing is re-derived or guessed.
 *
 * The layout is ARITHMETIC, never measured: every element of a column has a
 * fixed height in millimetres (`MM`, emitted as inline styles by the page, so
 * the two can't drift) and the DHCP line is monospaced, so its wrapping is a
 * character count. The preview and the print portal draw the same pages.
 */

export interface SheetOptions {
  vms: boolean;
  vips: boolean;
  dhcp: boolean;
  mac: boolean;
}

/** Every size on the paper, in millimetres. */
export const MM = {
  pageW: 210,
  pageH: 297,
  padTop: 11,
  padX: 12,
  padBottom: 10,
  head: 21,
  strip: 19,
  stripGap: 4,
  /** Room for the legend on two lines, beside the signature. */
  foot: 8,
  colGap: 5,
  columns: 2,
  /** A network's head: top margin + black bar + the meta line. */
  netTop: 1,
  netBar: 5.4,
  netMeta: 4.4,
  row: 4.3,
  /** The DHCP line: padding above / below, one line of mono text. */
  dhcpTop: 1,
  dhcpBottom: 3.5,
  dhcpLine: 3.4,
  dhcpFont: 2.35,
  /** Space after a network with no DHCP line. */
  gap: 2.5,
} as const;

const COL_W = (MM.pageW - 2 * MM.padX - MM.colGap * (MM.columns - 1)) / MM.columns;
const BODY_H = MM.pageH - MM.padTop - MM.padBottom - MM.head - MM.foot;
const FIRST_H = BODY_H - MM.strip - MM.stripGap;
/** JetBrains Mono advances 0.6 em; a few characters of margin on top. */
const DHCP_CHARS = Math.floor((COL_W - 3.6) / (MM.dhcpFont * 0.6)) - 3;

export type Tag = "GW" | "RTR" | "SW" | "AP" | "VIP" | "VM" | "RES" | "PUB" | "VNET" | "IGW" | "NAT" | "VPN" | "LB";

export interface SheetRow {
  ip: string;
  name: string;
  /** The interface, named only when its host has more than one address. */
  iface: string | null;
  tag: Tag | null;
  gateway: boolean;
  /** A machine's public address next to this one (#610), before the note. */
  publicAddress: string;
  note: string;
  mac: string | null;
}

export interface SheetNetwork {
  network: Network;
  ssids: string[];
  rows: SheetRow[];
  /** DHCP clients by name: the DHCP server owns their address. */
  dhcp: string[];
}

export interface WayOut {
  internet: { address: string; line: string } | null;
  /** Its recorded Internet lines (#361), primary first: each its own box. */
  uplinks: { title: string; address: string | null; line: string }[];
  /** Routers by the address they are reached at, a pair by the gateway its
   *  members hold together; without one, the gateways, said as such. */
  routers: { address: string; name: string }[];
  gateways: string[];
  dns: { address: string; name: string | null }[];
  /** No password: the sheet hangs where anyone reads it (#313). */
  wifis: { ssid: string; security: string | null; band: string | null }[];
  /** The meshes the site is on (#359): its routers' addresses there. */
  meshes: { name: string; provider: string; ips: string[] }[];
}

export type Item =
  | { kind: "head"; net: SheetNetwork; h: number }
  | { kind: "cont"; net: SheetNetwork; h: number }
  | { kind: "row"; row: SheetRow; h: number }
  | { kind: "empty"; h: number }
  | { kind: "components"; cont: boolean; h: number }
  | { kind: "dhcp"; lines: string[]; h: number }
  | { kind: "gap"; h: number };

export interface SheetPage {
  first: boolean;
  columns: Item[][];
}

export interface SiteSheet {
  site: SiteModel["site"];
  wayOut: WayOut;
  networks: SheetNetwork[];
  /** What the provider runs at a cloud site (#717), one row per range or
   *  public address. Their private addresses are in the networks' rows. */
  components: SheetRow[];
  pages: SheetPage[];
  /** Addresses listed, for the options column. */
  rows: number;
}

const APPLIANCE_TAG = {
  router: "RTR",
  switch: "SW",
  ap: "AP",
  vnet: "VNET",
  igw: "IGW",
  natgw: "NAT",
  vpngw: "VPN",
  lb: "LB",
} as const;

/** A machine's public addresses next to the row's own (#610). No word before
 *  them: the note column has room for the address alone. */
function publicNote(a: NetworkAddress, host: HostOverview | undefined, app: ApplianceOverview | undefined, m: InfraModel): string {
  const own =
    a.kind === "vip"
      ? m.vips.find((v) => v.id === a.vip_id)?.public_addresses
      : a.kind === "appliance"
        ? app?.addresses.filter((x) => x.ip === a.ip && x.port_id).flatMap((x) => m.publicByPort.get(x.port_id!) ?? [])
        : host?.interfaces.find((i) => i.ip === a.ip)?.public_addresses;
  const address = publicAddressesText(extraPublicAddresses(a.ip, own ?? []));
  return address ?? "";
}

/** Where a VM or a virtual appliance runs: its node, else out of how many. */
function placed(x: HostOverview | ApplianceOverview, m: InfraModel): string {
  if (!x.parent_host_id && nodesHidden(x)) return i18n.t("infrastructure:sheet.rows.on", { node: i18n.t("common:cantSee") });
  if (x.parent_host_id || x.parent_host_ids.length === 1) return i18n.t("infrastructure:sheet.rows.on", { node: nodeOf(m, x)?.hostname ?? i18n.t("infrastructure:sheet.rows.aNode") });
  return x.parent_host_ids.length > 1 ? i18n.t("infrastructure:sheet.rows.anyOf", { count: x.parent_host_ids.length }) : "";
}

function note(a: NetworkAddress, host: HostOverview | undefined, app: ApplianceOverview | undefined, m: InfraModel): string {
  if (a.kind === "host" && host) {
    if (host.kind === "virtual") return placed(host, m);
    // an address on the air says so (#363): `Wi-Fi home-wifi · ap-hall`
    const wifi = host.interfaces.find((i) => i.ip === a.ip && i.wifi)?.wifi;
    const air = wifi ? i18n.t("infrastructure:sheet.rows.wifi", { conn: wifiConnection(wifi) }) : "";
    return [host.role ? ROLE_META[host.role].label : "", air].filter(Boolean).join(" · ");
  }
  if (a.kind === "vip") return a.cluster?.name ?? "";
  if (a.kind === "appliance") return [a.model, app?.virtual ? placed(app, m) : null].filter(Boolean).join(" · ");
  return "";
}

/** The rows of one network: `addresses` as the API sorts them, joined to the
 *  host overview for a note; network / broadcast are left out. */
function sheetRows(addresses: NetworkAddress[], m: InfraModel, o: SheetOptions): SheetRow[] {
  const rows: SheetRow[] = [];
  for (const a of addresses) {
    if (a.kind === "reserved") continue;
    // The gateway is printed whatever owns it.
    if (!a.gateway && a.kind === "host" && a.host_kind === "virtual" && !o.vms) continue;
    if (!a.gateway && a.kind === "vip" && !o.vips) continue;
    const host = a.host_id ? m.hostById.get(a.host_id) : undefined;
    const app = a.appliance_id ? m.applianceById.get(a.appliance_id) : undefined;
    // Recorded, on nobody: the API lists it as a reservation (#610).
    const unassigned = isUnassignedPublic(a);
    const tag: Tag | null = unassigned
      ? "PUB"
      : a.kind === "vip"
        ? "VIP"
        : a.kind === "appliance"
          ? app
            ? APPLIANCE_TAG[app.kind]
            : null
          : a.kind === "reservation"
            ? "RES"
            : a.kind === "host" && a.host_kind === "virtual"
              ? "VM"
              : null;
    rows.push({
      ip: a.ip,
      name:
        a.kind === "gateway"
          ? i18n.t("infrastructure:sheet.rows.gateway")
          : unassigned
            ? i18n.t("infrastructure:sheet.rows.publicAddress")
            : a.kind === "reservation"
              ? i18n.t("infrastructure:sheet.rows.reserved")
              : (a.hostname ?? (ownerHidden(a) ? i18n.t("common:cantSee") : "")),
      iface: host && host.interfaces.filter((i) => i.ip).length > 1 ? a.interface : null,
      tag,
      gateway: a.gateway,
      publicAddress: publicNote(a, host, app, m),
      note: a.kind === "reservation" ? (a.label ?? "") : note(a, host, app, m),
      mac: a.mac,
    });
  }
  return rows;
}

/** Hosts with a DHCP interface on the network, by name. */
function dhcpClients(network: Network, m: InfraModel, o: SheetOptions): string[] {
  if (!o.dhcp) return [];
  const names: string[] = [];
  for (const h of m.hostById.values()) {
    if (h.kind === "virtual" && !o.vms) continue;
    if (h.interfaces.some((i) => i.addressing === "dhcp" && i.network?.id === network.id)) names.push(h.hostname);
  }
  return names.sort((a, b) => a.localeCompare(b, locale(), { numeric: true, sensitivity: "base" }));
}

const COMPONENT_ORDER: readonly string[] = ["vnet", "igw", "natgw", "lb", "vpngw"];

/** The provider's components of a site, each with its ranges (a virtual
 *  network) or public addresses; one with none recorded is still listed. */
function componentRows(s: SiteModel): SheetRow[] {
  return s.appliances
    .filter((a) => isCloudKind(a.kind))
    .sort((a, b) => COMPONENT_ORDER.indexOf(a.kind) - COMPONENT_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name, locale()))
    .flatMap((a) => {
      const addresses = a.kind === "vnet" ? (a.ranges ?? []) : [...new Set(a.public_addresses.map((r) => r.address))];
      return (addresses.length ? addresses : ["—"]).map((ip) => ({
        ip,
        name: a.name,
        iface: null,
        tag: APPLIANCE_TAG[a.kind],
        gateway: false,
        publicAddress: "",
        note: "", // the tag says what it is, the legend says the tag
        mac: null,
      }));
    });
}

function wayOut(s: SiteModel, m: InfraModel, nets: SheetNetwork[], wifis: Map<string, Wifi>): WayOut {
  const site = s.site;
  const address = s.publicAddress;
  const sub = site.download_mbps || site.upload_mbps ? i18n.t("infrastructure:sheet.strip.speed", { down: site.download_mbps?.toLocaleString(locale()) ?? "–", up: site.upload_mbps?.toLocaleString(locale()) ?? "–" }) : null;
  // A DNS server is named by whoever owns its address on this site's networks.
  const owner = new Map<string, string>();
  for (const n of nets) for (const r of n.rows) if (r.name && r.tag !== "RES" && r.tag !== "PUB" && !owner.has(r.ip)) owner.set(r.ip, r.name);
  const dns = [...new Set(nets.flatMap((n) => n.network.dhcp_dns ?? []))];
  const lines = [
    ...s.appliances.flatMap((a) => wanClouds(a).flatMap((wc) => (wc.uplink ? [wc.uplink] : []))),
    ...lineHosts(m, s).flatMap((h) => h.lines.map((l) => l.uplink)),
  ];
  // a router of a pair is reached at the gateway they hold together
  const shared = (a: ApplianceOverview) => s.networks.find((n) => n.gateway && routerOf(m, n).length > 1 && routerOf(m, n).some((x) => x.id === a.id))?.gateway;
  const wifiIds = [...new Set(nets.flatMap((n) => networkWifis(n.network, [...wifis.values()]).map((w) => w.id)))];
  return {
    internet: address ? { address, line: [site.latest_speedtest?.isp, sub].filter(Boolean).join(" · ") } : null,
    uplinks: [...new Map(lines.map((u) => [u.id, u])).values()]
      .sort(byUplinkRole)
      .map((u) => ({ title: uplinkCloud(u).title, address: publicAddressesText(u.public_addresses), line: [u.carrier, uplinkSpeed(u)].filter(Boolean).join(" · ") })),
    routers: s.appliances.flatMap((a) => {
      const address = a.kind === "router" ? shared(a) ?? applianceIp(a) : null;
      return address ? [{ address, name: a.name }] : [];
    }),
    gateways: [...new Set(nets.map((n) => n.network.gateway).filter((g): g is string => !!g))],
    dns: dns.map((address) => ({ address, name: owner.get(address) ?? null })),
    wifis: wifiIds.flatMap((id) => {
      const w = wifis.get(id);
      return w ? [{ ssid: w.ssid, security: w.security ?? null, band: w.band ?? null }] : [];
    }),
    meshes: m.meshes.flatMap((mesh) => {
      const part = mesh.sites.find((p) => p.siteId === site.id);
      return part ? [{ name: mesh.name, provider: mesh.provider, ips: part.routers.map((r) => r.ip).filter((ip): ip is string => !!ip) }] : [];
    }),
  };
}

/** A text's length in mono characters: a CJK one takes two. */
const columns = (s: string) => [...s].reduce((n, ch) => n + (WIDE.test(ch) ? 2 : 1), 0);

/** The DHCP names after "On DHCP · N", wrapped at a character count (the
 *  line is mono, so the count is exact). */
function wrapNames(names: string[], chars = DHCP_CHARS): string[] {
  const lines: string[] = [];
  let line = `${i18n.t("infrastructure:sheet.onDhcp", { n: names.length })}  `;
  names.forEach((n, i) => {
    const word = n + (i < names.length - 1 ? ", " : "");
    if (columns(line) + columns(word) > chars && line.trim().length) {
      lines.push(line.trimEnd());
      line = "";
    }
    line += word;
  });
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

interface Block {
  head: Item;
  cont: Item;
  rows: Item[];
  tail: Item;
}

function blocks(nets: SheetNetwork[], components: SheetRow[]): Block[] {
  const bar = MM.netTop + MM.netBar;
  const first: Block[] = components.length
    ? [{
        head: { kind: "components", cont: false, h: bar },
        cont: { kind: "components", cont: true, h: bar },
        rows: components.map((row): Item => ({ kind: "row", row, h: MM.row })),
        tail: { kind: "gap", h: MM.gap },
      }]
    : [];
  return [...first, ...nets.map((net): Block => {
    const lines = net.dhcp.length ? wrapNames(net.dhcp) : [];
    return {
      head: { kind: "head", net, h: MM.netTop + MM.netBar + MM.netMeta },
      cont: { kind: "cont", net, h: MM.netTop + MM.netBar },
      rows: net.rows.length ? net.rows.map((row): Item => ({ kind: "row", row, h: MM.row })) : [{ kind: "empty", h: MM.row }],
      tail: lines.length ? { kind: "dhcp", lines, h: MM.dhcpTop + MM.dhcpBottom + lines.length * MM.dhcpLine } : { kind: "gap", h: MM.gap },
    };
  })];
}

const EPS = 0.01;

/** Blocks into columns into pages. A block breaks between rows and repeats
 *  its head ("cont.") at the top of the next column; a head always takes its
 *  first `keep` rows with it. `cap` shortens the columns of page `cap.page`
 *  (the last-page balance). */
function flow(bs: Block[], cap: { page: number; h: number } | null, keep = 2): SheetPage[] {
  const pages: SheetPage[] = [];
  let ci = 0;
  let used = 0;
  const newPage = () => pages.push({ first: pages.length === 0, columns: Array.from({ length: MM.columns }, () => []) });
  newPage();
  const col = () => pages[pages.length - 1].columns[ci];
  const room = () => {
    const page = pages.length - 1;
    const full = pages[page].first ? FIRST_H : BODY_H;
    return (cap && cap.page === page ? Math.min(cap.h, full) : full) - used;
  };
  const next = () => {
    ci++;
    if (ci >= MM.columns) {
      newPage();
      ci = 0;
    }
    used = 0;
  };
  const put = (items: Item[]) => {
    const h = items.reduce((t, i) => t + i.h, 0);
    // An empty column takes anything: an item taller than a column would loop.
    if (h > room() + EPS && col().length) next();
    col().push(...items);
    used += h;
  };
  for (const b of bs) {
    const m = Math.min(keep, b.rows.length);
    put([b.head, ...b.rows.slice(0, m)]);
    for (const r of b.rows.slice(m)) {
      if (r.h > room() + EPS) {
        next();
        put([b.cont]);
      }
      put([r]);
    }
    // A DHCP line never starts a column alone: it takes the network's head.
    if (b.tail.kind === "dhcp" && b.tail.h > room() + EPS) {
      next();
      put([b.cont]);
    }
    put([b.tail]);
  }
  return pages;
}

/** Pages, the last one balanced: the shortest column height that still
 *  keeps the same number of pages. */
function paginate(nets: SheetNetwork[], components: SheetRow[]): SheetPage[] {
  const bs = blocks(nets, components);
  const pages = flow(bs, null);
  const last = pages.length - 1;
  if (pages[last].columns.every((c) => c.length)) return pages;
  let lo = 10;
  let hi = pages[last].first ? FIRST_H : BODY_H;
  while (hi - lo > 1) {
    const mid = (lo + hi) / 2;
    if (flow(bs, { page: last, h: mid }).length > pages.length) lo = mid;
    else hi = mid;
  }
  return flow(bs, { page: last, h: hi });
}

export function buildSiteSheet(s: SiteModel, m: InfraModel, addresses: Map<string, NetworkAddress[]>, wifis: Map<string, Wifi>, o: SheetOptions): SiteSheet {
  const networks = s.networks.map(
    (network): SheetNetwork => ({
      network,
      ssids: networkWifis(network, [...wifis.values()]).map((w) => w.ssid),
      rows: sheetRows(addresses.get(network.id) ?? [], m, o),
      dhcp: dhcpClients(network, m, o),
    })
  );
  const components = componentRows(s);
  return {
    site: s.site,
    wayOut: wayOut(s, m, networks, wifis),
    networks,
    components,
    pages: paginate(networks, components),
    rows: networks.reduce((t, n) => t + n.rows.length, 0) + components.filter((r) => r.ip !== "—").length,
  };
}

/** Several addresses in one box: the first in full, each next one only
 *  from where it differs (`10.20.10.53 · .54`). */
export function compactAddresses(ips: string[]): string {
  return ips
    .map((ip, i) => {
      if (i === 0) return ip;
      const a = ips[0].split(".");
      const b = ip.split(".");
      if (a.length !== 4 || b.length !== 4) return ip;
      let k = 0;
      while (k < 3 && a[k] === b[k]) k++;
      return k ? `.${b.slice(k).join(".")}` : ip;
    })
    .join(" · ");
}

/** The host part of an address inside its subnet, for the DHCP range:
 *  `.100` on a /24, `.1.31` on a /16-/23, the whole address otherwise. */
export function hostPart(ip: string, subnet: string): string {
  const prefix = Number(subnet.split("/")[1]);
  const o = ip.split(".");
  if (o.length !== 4 || Number.isNaN(prefix)) return ip;
  return prefix >= 24 ? `.${o[3]}` : prefix >= 16 ? `.${o[2]}.${o[3]}` : ip;
}
