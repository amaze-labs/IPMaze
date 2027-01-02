import type { ApplianceOverview, HostOverview, InLineDevice, MeshEntry, MeshRouter, Network, OverviewPort, PathStep, PortSpeed, Site, SiteMesh, SiteOverview, SiteVpn, Vip, Wifi } from "@/api/schemas";
import { currentNodeId } from "@/lib/hostTree";

/**
 * The Infrastructure views' model, read off the read models the other pages
 * already use (appliance overview: every port with the far end of its cable;
 * host overview: interfaces with their network, placement). Nothing here is
 * guessed: a VM sits where `currentNodeId` says, a host with no cable is
 * "no cable recorded", two sites are joined only by a site VPN.
 */

/** One cable from an appliance port to a host interface. */
export interface HostCable {
  appliance: ApplianceOverview;
  port: OverviewPort;
  host: HostOverview;
  /** The cabled interface, and the host bond it is a member of (if any). */
  ifaceId: string;
  bondId: string | null;
  ifName: string;
  /** VLAN of the interface (or of its bond's device row for a member). */
  vlan: number | null;
  networkId: string | null;
}

/** One cable between two appliance ports (stored once, listed once). */
export interface ApplianceLink {
  a: ApplianceOverview;
  aPort: OverviewPort;
  b: ApplianceOverview;
  bPort: OverviewPort;
}

/** What the slower end of a cable holds it to (#726), read off one end and
 *  its peer: null when the two agree, or one is not recorded. */
export const speedLimit = (
  end: { speed?: PortSpeed | null; link_speed?: PortSpeed | null },
  far: { speed?: PortSpeed | null } | null,
): PortSpeed | null => (far && end.speed !== far.speed ? end.link_speed ?? null : null);

/** One cable between two hosts (#667), listed once. */
export interface HostLink {
  a: HostOverview;
  aIf: string;
  b: HostOverview;
  bIf: string;
  /** VLAN of the end that has one. */
  vlan: number | null;
  /** The speed it is held to by the slower end. */
  limit: PortSpeed | null;
  /** What it goes through, from `a` to `b` (#749). */
  path: PathStep[];
}

/** A host interface on a Wi-Fi instead of a cable (#204). */
export interface WifiClient {
  host: HostOverview;
  ifName: string;
  vlan: number | null;
  wifiId: string;
  ssid: string;
  /** Its network's site: an AP carries the Wi-Fi's subnet only there (#207). */
  siteId: string | null;
  /** The APs it joins (#363); none = any AP broadcasting the Wi-Fi. */
  aps: { id: string; name: string }[];
}

export interface SiteModel {
  site: Site;
  /** The site's main public address (#610), as the API picked it. */
  publicAddress: string | null;
  appliances: ApplianceOverview[];
  networks: Network[];
  hosts: HostOverview[];
  hostCables: HostCable[];
  /** The cables between hosts at this site. */
  hostLinks: HostLink[];
  links: ApplianceLink[];
  /** VMs by the node they are known to run on. */
  vmsByNode: Map<string, HostOverview[]>;
  /** VMs of this site whose node is unknown (HA, no current node). */
  vmsUnplaced: HostOverview[];
  /** Its virtual appliances (#584), placed the way VMs are. */
  virtualByNode: Map<string, ApplianceOverview[]>;
  virtualUnplaced: ApplianceOverview[];
  /** Its hosts' interfaces on a Wi-Fi. */
  wifiClients: WifiClient[];
}

export interface InfraModel {
  sites: SiteModel[];
  /** Site id pairs joined by a site VPN (deduplicated), with the endpoint
   *  address of each side (`ipA` on site `a`). */
  vpns: { a: string; b: string; ips: string; ipA: string; ipB: string }[];
  /** Meshes (#359), each with its part on every site it is on, read off the
   *  site overview: routers and exposed entries as recorded, nothing derived. */
  meshes: InfraMesh[];
  hostById: Map<string, HostOverview>;
  applianceById: Map<string, ApplianceOverview>;
  networkById: Map<string, Network>;
  /** Every Wi-Fi's SSID, broadcast by a recorded AP or not (#576). */
  ssidById: Map<string, string>;
  /** The VIPs a pair of routers holds a gateway with: who routes what is
   *  `routing.ts`. */
  vips: Pick<Vip, "id" | "ip" | "network_id" | "cluster_id" | "appliance_ids" | "public_addresses">[];
  /** The public addresses an appliance's port has (#584), by port id. */
  publicByPort: Map<string, string[]>;
  /** What sits in the middle of the connections (#749), every site's. */
  inLineById: Map<string, InLineDevice>;
}

export interface InfraMesh {
  id: string;
  name: string;
  provider: string;
  subnet: string | null;
  /** By site id, in site order. */
  sites: { siteId: string; routers: MeshRouter[]; entries: MeshEntry[] }[];
}

/** The meshes in the site overview's rows, one per overlay, its sites in `order`. */
function meshesOf(rows: SiteMesh[], order: string[]): InfraMesh[] {
  const byId = new Map<string, InfraMesh>();
  for (const r of rows) {
    const m = byId.get(r.overlay_id) ?? { id: r.overlay_id, name: r.name, provider: r.provider, subnet: r.subnet, sites: [] };
    if (!m.sites.some((x) => x.siteId === r.site_id)) m.sites.push({ siteId: r.site_id, routers: r.routers, entries: r.entries });
    byId.set(r.overlay_id, m);
  }
  const at = new Map(order.map((id, i) => [id, i]));
  return [...byId.values()]
    .map((m) => ({ ...m, sites: m.sites.sort((a, b) => (at.get(a.siteId) ?? 0) - (at.get(b.siteId) ?? 0)) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

export const byName = <T extends { name?: string; hostname?: string }>(a: T, b: T) =>
  (a.name ?? a.hostname ?? "").localeCompare(b.name ?? b.hostname ?? "", undefined, { numeric: true, sensitivity: "base" });

/** What runs on a node, by the node it is known to run on; the rest apart. */
function placed<T extends Pick<HostOverview, "parent_host_id" | "parent_host_ids">>(rows: T[], hostById: Map<string, HostOverview>): [Map<string, T[]>, T[]] {
  const byNode = new Map<string, T[]>();
  const unplaced: T[] = [];
  for (const row of rows) {
    const node = currentNodeId(row);
    if (node && hostById.has(node)) byNode.set(node, [...(byNode.get(node) ?? []), row]);
    else unplaced.push(row);
  }
  return [byNode, unplaced];
}

export function buildInfraModel(input: {
  sites: Site[];
  networks: Network[];
  hosts: HostOverview[];
  appliances: ApplianceOverview[];
  vpns: SiteVpn[];
  /** The site overview's `meshes`, every site's rows. */
  meshes?: SiteMesh[];
  /** The site overview's rows: each site's public addresses (#610). */
  overviews?: Pick<SiteOverview, "site_id" | "main_public_address" | "public_addresses">[];
  wifis: Pick<Wifi, "id" | "ssid">[];
  vips: InfraModel["vips"];
  inLine: InLineDevice[];
}): InfraModel {
  const hostById = new Map(input.hosts.map((h) => [h.id, h]));
  const applianceById = new Map(input.appliances.map((a) => [a.id, a]));
  const networkById = new Map(input.networks.map((n) => [n.id, n]));

  // interface id → { host, iface, network } — a bond member takes the network
  // of its bond's device row, where the address lives.
  const ifaceInfo = new Map<string, { host: HostOverview; name: string; bondId: string | null; vlan: number | null; networkId: string | null; siteId: string | null }>();
  for (const h of input.hosts) {
    const bondNet = new Map(h.interfaces.filter((i) => i.represents_bond_id).map((i) => [i.represents_bond_id!, i.network]));
    for (const i of h.interfaces) {
      const net = i.network ?? (i.bond_id ? bondNet.get(i.bond_id) ?? null : null);
      ifaceInfo.set(i.id, { host: h, name: i.label, bondId: i.bond_id, vlan: net?.vlan ?? null, networkId: net?.id ?? null, siteId: net?.site_id ?? null });
    }
  }

  const hostCables: HostCable[] = [];
  const links: ApplianceLink[] = [];
  const seenLink = new Set<string>();
  for (const a of input.appliances) {
    for (const p of a.ports) {
      if (!p.peer) continue;
      if (p.peer.kind === "host" && p.peer.interface_id) {
        const info = ifaceInfo.get(p.peer.interface_id);
        if (info) hostCables.push({ appliance: a, port: p, host: info.host, ifaceId: p.peer.interface_id, bondId: info.bondId, ifName: info.name, vlan: info.vlan, networkId: info.networkId });
      } else if (p.peer.kind === "appliance" && p.peer.appliance_id && p.peer.port_id) {
        const key = [p.id, p.peer.port_id].sort().join(":");
        const b = applianceById.get(p.peer.appliance_id);
        const bPort = b?.ports.find((q) => q.id === p.peer!.port_id);
        if (b && bPort && !seenLink.has(key)) {
          seenLink.add(key);
          links.push({ a, aPort: p, b, bPort });
        }
      }
    }
  }

  // A cable between hosts is where the network of one of its ends is, else
  // where its hosts are; with neither, where a cable leads to it from.
  const hostLinks: { l: HostLink; at: Set<string> }[] = [];
  const seenHostLink = new Set<string>();
  for (const h of input.hosts) {
    for (const i of h.interfaces) {
      const far = i.cabled_to?.kind === "host" ? i.cabled_to.interface_id : null;
      const mine = ifaceInfo.get(i.id), theirs = far ? ifaceInfo.get(far) : undefined;
      const key = [i.id, far].sort().join(":");
      if (!mine || !theirs || seenHostLink.has(key)) continue;
      seenHostLink.add(key);
      const known = (...ids: (string | null)[]) => ids.filter((id) => id != null);
      const byNetwork = known(mine.siteId, theirs.siteId);
      hostLinks.push({
        l: { a: h, aIf: mine.name, b: theirs.host, bIf: theirs.name, vlan: mine.vlan ?? theirs.vlan, limit: speedLimit(i, i.cabled_to), path: i.path },
        at: new Set(byNetwork.length ? byNetwork : known(h.site_id, theirs.host.site_id)),
      });
    }
  }
  const hostLinksAt = (siteId: string, cabled: HostOverview[]): HostLink[] => {
    const found = hostLinks.filter((x) => x.at.has(siteId)).map((x) => x.l);
    const reached = new Set([...cabled, ...found.flatMap((l) => [l.a, l.b])].map((h) => h.id));
    let rest = hostLinks.filter((x) => !x.at.size).map((x) => x.l);
    for (let more = true; more; ) {
      const next = rest.filter((l) => reached.has(l.a.id) || reached.has(l.b.id));
      rest = rest.filter((l) => !next.includes(l));
      found.push(...next);
      for (const l of next) reached.add(l.a.id).add(l.b.id);
      more = next.length > 0;
    }
    return found;
  };

  const mainAddress = new Map(input.overviews?.map((o) => [o.site_id, o.main_public_address]));
  const sites = [...input.sites].sort(byName).map((site): SiteModel => {
    const appliances = input.appliances.filter((a) => a.site_id === site.id).sort(byName);
    const ids = new Set(appliances.map((a) => a.id));
    const hosts = input.hosts.filter((h) => h.site_id === site.id).sort(byName);
    const [vmsByNode, vmsUnplaced] = placed(hosts.filter((h) => h.kind === "virtual"), hostById);
    const [virtualByNode, virtualUnplaced] = placed(appliances.filter((a) => a.virtual), hostById);
    const wifiClients = hosts.flatMap((h) =>
      h.interfaces
        .filter((i) => i.wifi)
        .map((i): WifiClient => ({
          host: h,
          ifName: i.label,
          vlan: i.network?.vlan ?? null,
          wifiId: i.wifi!.wifi_id,
          ssid: i.wifi!.ssid,
          siteId: i.network?.site_id ?? null,
          aps: i.wifi!.aps,
        }))
    );
    const cables = hostCables.filter((c) => ids.has(c.appliance.id));
    return {
      site,
      publicAddress: mainAddress.get(site.id) ?? null,
      appliances,
      networks: input.networks.filter((n) => n.site_id === site.id).sort((x, y) => (x.vlan ?? 0) - (y.vlan ?? 0) || x.subnet.localeCompare(y.subnet, undefined, { numeric: true })),
      hosts,
      hostCables: cables,
      hostLinks: hostLinksAt(site.id, cables.map((c) => c.host)),
      links: links.filter((l) => ids.has(l.a.id) || ids.has(l.b.id)),
      vmsByNode,
      vmsUnplaced,
      virtualByNode,
      virtualUnplaced,
      wifiClients,
    };
  });

  const vpnSeen = new Set<string>();
  const vpns: InfraModel["vpns"] = [];
  for (const v of input.vpns) {
    // An end at a site this access doesn't see (#742): nothing to draw it to.
    if (!v.site_a_id || !v.site_b_id || !v.ip_a || !v.ip_b) continue;
    const key = [v.site_a_id, v.site_b_id].sort().join(":");
    if (vpnSeen.has(key)) continue;
    vpnSeen.add(key);
    vpns.push({ a: v.site_a_id, b: v.site_b_id, ips: `${v.ip_a} ⇄ ${v.ip_b}`, ipA: v.ip_a, ipB: v.ip_b });
  }

  const meshes = meshesOf(input.meshes ?? [], sites.map((x) => x.site.id));

  const ssidById = new Map(input.wifis.map((w) => [w.id, w.ssid]));
  const publicByPort = new Map<string, string[]>();
  for (const r of input.overviews?.flatMap((o) => o.public_addresses) ?? []) {
    const port = r.holder?.kind === "port" ? r.holder.id : null;
    if (port) publicByPort.set(port, [...(publicByPort.get(port) ?? []), r.address]);
  }

  return { sites, vpns, meshes, hostById, applianceById, networkById, ssidById, vips: input.vips, publicByPort, inLineById: new Map(input.inLine?.map((x) => [x.id, x])) };
}
