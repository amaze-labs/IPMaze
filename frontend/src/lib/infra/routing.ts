import type { ApplianceOverview, HostOverview, HostOverviewInterface, Network, Uplink } from "@/api/schemas";
import { currentNodeId } from "@/lib/hostTree";
import type { HostCable, InfraModel, SiteModel } from "@/lib/infra/model";
import { hostUplinks } from "@/lib/uplinks";

/**
 * Who routes what (#598), the one rule every Infrastructure view reads. A
 * router is an appliance of kind `router` or a host with the role `router`
 * (a firewall that runs as a VM). Which one routes a network is NOT stored,
 * so it is read off the gateway address, never guessed; first match wins:
 *
 * 1. the appliance with an address of its own on the gateway (#624) — a
 *    switch that routes too —, else the router whose management IP it is;
 * 2. the router host with an interface on the gateway address;
 * 3. the VIP on the gateway: the router hosts of its cluster. Several are a
 *    pair, and nothing says which one is active;
 * 4. the site's only router appliance, or its only router host when it has no
 *    router appliance — a router appliance with only its management address
 *    recorded reaches the site's other networks through here, and a router
 *    host added next to it must not take them away. Never a transit network,
 *    one a router host's Internet line stands on: its gateway is the carrier's;
 * 5. nobody recorded.
 */
export interface NetRouter {
  appliance: ApplianceOverview | null;
  /** More than one: a pair behind a VIP. Empty when an appliance routes it. */
  hosts: HostOverview[];
}

const hostName = (a: HostOverview, b: HostOverview) => a.hostname.localeCompare(b.hostname, undefined, { numeric: true, sensitivity: "base" });

/** The router hosts that hold a network's gateway: by address, else by VIP. */
export function gatewayHosts(m: InfraModel, n: Network): HostOverview[] {
  if (!n.gateway) return [];
  const own = m.routerHosts.filter((h) => h.interfaces.some((i) => i.ip === n.gateway && i.network?.id === n.id));
  if (own.length) return own;
  const vip = m.vips.find((v) => v.network_id === n.id && v.ip === n.gateway && v.cluster_id);
  return vip ? m.routerHosts.filter((h) => h.cluster?.id === vip.cluster_id) : [];
}

/** A network a router host takes an Internet line on. */
const isTransit = (m: InfraModel, n: Network) => m.routerHosts.some((h) => h.interfaces.some((i) => !!i.uplink && i.network?.id === n.id));

/** The router hosts that route at a site: the ones that stand there, and the
 *  ones that hold the gateway of one of its networks — a firewall with
 *  networks at two sites has no site of its own. */
function routingHosts(m: InfraModel, s: SiteModel): HostOverview[] {
  const holding = new Set(s.networks.flatMap((n) => gatewayHosts(m, n).map((h) => h.id)));
  return m.routerHosts.filter((h) => h.site_id === s.site.id || holding.has(h.id));
}

/** The router hosts in a site's drawings: the ones that route there, and one
 *  with no site of its own whose Internet line stands on a network of this
 *  one, or that line would be drawn nowhere. */
export function siteRouterHosts(m: InfraModel, s: SiteModel): HostOverview[] {
  const routing = new Set(routingHosts(m, s).map((h) => h.id));
  return m.routerHosts.filter((h) => routing.has(h.id) || (!h.site_id && routerLines(m, h).some((l) => l.iface?.network?.site_id === s.site.id)));
}

/** The network's gateway is recorded, on an appliance at another site: this
 *  site's only router is not the one. */
const heldElsewhere = (m: InfraModel, n: Network) =>
  !!n.gateway &&
  [...m.applianceById.values()].some(
    (a) =>
      a.site_id !== n.site_id &&
      (a.addresses.some((x) => x.network.id === n.id && x.ip === n.gateway) || (a.management_network?.id === n.id && a.management_ip === n.gateway))
  );

export function routerOf(m: InfraModel, n: Network): NetRouter | null {
  const s = m.sites.find((x) => x.site.id === n.site_id);
  if (!s) return null;
  const routers = s.appliances.filter((a) => a.kind === "router");
  const byAddress = n.gateway
    ? s.appliances.find((a) => a.addresses.some((x) => x.network.id === n.id && x.ip === n.gateway)) ?? routers.find((a) => a.management_ip === n.gateway)
    : undefined;
  if (byAddress) return { appliance: byAddress, hosts: [] };
  const holders = gatewayHosts(m, n);
  if (holders.length) return { appliance: null, hosts: holders };
  if (isTransit(m, n) || heldElsewhere(m, n)) return null;
  if (routers.length) return routers.length === 1 ? { appliance: routers[0], hosts: [] } : null;
  const hosts = routingHosts(m, s);
  return hosts.length === 1 ? { appliance: null, hosts } : null;
}

/** A router host's interface on a network: the one on its gateway first. */
export const ifaceOn = (h: HostOverview, n: Network): HostOverviewInterface | undefined =>
  h.interfaces.find((i) => i.network?.id === n.id && !!i.ip && i.ip === n.gateway) ?? h.interfaces.find((i) => i.network?.id === n.id);

/** An Internet line a router host goes out through, on ITS interface: a line
 *  its peer holds for both (`shared_with`) is on its own leg of that network.
 *  `at`: the ones to draw at a site, for a host drawn at two of them — not
 *  the line it takes at the other one. */
export interface RouterLine { uplink: Uplink; iface: HostOverviewInterface | undefined }

export function routerLines(m: InfraModel, h: HostOverview, at?: SiteModel): RouterLine[] {
  return hostUplinks(h, m.routerHosts).flatMap((row) => {
    const holder = row.host_id ? m.hostById.get(row.host_id) : undefined;
    const on = holder?.interfaces.find((i) => i.id === row.interface_id);
    if (!on?.uplink) return [];
    const iface = holder!.id === h.id ? on : h.interfaces.find((i) => !!on.network && i.network?.id === on.network.id);
    const where = on.network?.site_id;
    if (at && h.site_id !== at.site.id && where && where !== at.site.id) return [];
    return [{ uplink: on.uplink, iface }];
  });
}

/** With no line of its own, a router host goes out through the router of ONE
 *  of its networks (double NAT). Several, or none: not recorded, null. */
export function onwardRouter(m: InfraModel, h: HostOverview): { network: Network; router: NetRouter } | null {
  const nets = [...new Set(h.interfaces.flatMap((i) => (i.network ? [i.network.id] : [])))];
  const routed = nets.flatMap((id) => {
    const network = m.networkById.get(id);
    const router = network ? routerOf(m, network) : null;
    return network && router && !router.hosts.some((x) => x.id === h.id) ? [{ network, router }] : [];
  });
  return routed.length === 1 ? routed[0] : null;
}

/** The node a host stands on: itself, a VM's known node, else null. */
export function standsOn(m: InfraModel, h: HostOverview): HostOverview | null {
  if (h.kind !== "virtual") return h;
  const id = currentNodeId(h);
  return id ? m.hostById.get(id) ?? null : null;
}

/** The chain an address goes down to the cables (#238): names as walked
 *  (`vmbr0 → eth0`), the interfaces on it, the ones a cable is plugged in. */
export interface Carriers { names: string[]; walked: Set<string>; ids: Set<string> }

/**
 * The interfaces whose cables carry `iface`'s address (#238), from the
 * records only: a VM's interface → the bridge it is attached to on its node,
 * then `bridged_to_interface_id` down to a bond device (→ its members) or a
 * plain interface. Null when a link of it is not recorded — never guessed.
 */
export function carriers(h: HostOverview, node: HostOverview | null, iface: HostOverviewInterface | undefined): Carriers | null {
  if (!iface) return null;
  const host = node ?? h;
  const bridge = node ? iface.bridges.find((b) => b.host_id === node.id) : undefined;
  let cur = node ? host.interfaces.find((i) => i.id === bridge?.bridge_interface_id) : iface;
  const names: string[] = [];
  const walked = new Set<string>();
  while (cur && !walked.has(cur.id)) {
    walked.add(cur.id);
    names.push(cur.label);
    const next: string | null = cur.bridged_to_interface_id;
    if (!next) break;
    cur = host.interfaces.find((i) => i.id === next);
  }
  if (!cur) return null;
  if (cur.represents_bond_id) {
    const members = host.bonds.find((b) => b.id === cur!.represents_bond_id)?.member_ids ?? [];
    return members.length ? { names, walked, ids: new Set(members) } : null;
  }
  return { names, walked, ids: new Set([cur.id]) };
}

/** How a host reaches the wire on `iface`, among a site's cables. */
export interface Attachment {
  /** The node of a VM, when known; null for a physical host. */
  node: HostOverview | null;
  /** Where the cables are: the node, else the host itself. */
  start: HostOverview;
  /** Every cable of it, and the ones that carry the address. `cables`: the
   *  ones to follow — with none recorded to carry it all of them, as nothing
   *  says which one does, but for a router not its lines' (`lineNics`), unless
   *  its chain is not recorded and no other is cabled: a trunk has both. */
  all: HostCable[];
  via: Carriers | null;
  carried: HostCable[];
  cables: HostCable[];
}

/** The NICs a router's Internet lines are recorded to leave by, other than
 *  `iface`'s own: the far side of the box, never a way to a network behind it.
 *  A line its peer holds for both leaves by its own leg of that network.
 *  Only the lines: a NIC that carries another network may be the trunk of a
 *  VLAN interface (`eth0.20`), whose parent is not recorded. */
function lineNics(m: InfraModel, h: HostOverview, node: HostOverview | null, iface: HostOverviewInterface | undefined): Set<string> {
  const lines = routerLines(m, h).flatMap((l) => (l.iface && l.iface.id !== iface?.id ? [l.iface] : []));
  return new Set(lines.flatMap((i) => [...(carriers(h, node, i)?.ids ?? [])]));
}

export function attach(m: InfraModel, s: SiteModel, h: HostOverview, iface: HostOverviewInterface | undefined): Attachment {
  const node = h.kind === "virtual" ? standsOn(m, h) : null;
  const start = node ?? h;
  const all = s.hostCables.filter((c) => c.host.id === start.id);
  const via = carriers(h, node, iface);
  const carried = via ? all.filter((c) => via.ids.has(c.ifaceId)) : [];
  if (carried.length || h.role !== "router") return { node, start, all, via, carried, cables: carried.length ? carried : all };
  const wan = lineNics(m, h, node, iface);
  const rest = all.filter((c) => !wan.has(c.ifaceId));
  return { node, start, all, via, carried, cables: via || rest.length ? rest : all };
}

/** The appliances a router host is cabled to, through the cables that carry
 *  any of its interfaces; every cable of its node when no chain is recorded. */
export function cabledTo(m: InfraModel, s: SiteModel, h: HostOverview): ApplianceOverview[] {
  if (!standsOn(m, h)) return [];
  const legs = h.interfaces.map((i) => attach(m, s, h, i));
  const carried = legs.flatMap((l) => l.carried);
  const cables = carried.length ? carried : legs[0]?.all ?? [];
  return [...new Map(cables.map((c) => [c.appliance.id, c.appliance])).values()];
}

/** The site's router hosts as they are drawn: a pair that routes a network
 *  together is one group, anything else a group of one. */
export function routerHostGroups(m: InfraModel, s: SiteModel): HostOverview[][] {
  const groups: HostOverview[][] = [];
  const hosts = siteRouterHosts(m, s).sort(hostName);
  const pairs = s.networks.map((n) => routerOf(m, n)?.hosts ?? []).filter((p) => p.length > 1);
  const seen = new Set<string>();
  for (const h of hosts) {
    if (seen.has(h.id)) continue;
    const group = [h];
    seen.add(h.id);
    for (const p of pairs) if (p.some((x) => x.id === h.id)) for (const x of p) if (!seen.has(x.id)) { seen.add(x.id); group.push(x); }
    groups.push(group.sort(hostName));
  }
  return groups;
}
