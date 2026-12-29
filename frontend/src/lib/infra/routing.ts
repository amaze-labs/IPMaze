import type { ApplianceOverview, HostOverview, HostOverviewInterface, Network, OverviewPort, Uplink } from "@/api/schemas";
import i18n from "@/i18n";
import { cloudNetworkOf, isCloudKind } from "@/lib/cloud";
import { currentNodeId } from "@/lib/hostTree";
import type { HostCable, InfraModel, SiteModel } from "@/lib/infra/model";
import { byUplinkRole, wanClouds, type WanCloud } from "@/lib/uplinks";

/**
 * Who routes what (#598), the one rule every Infrastructure view reads. A
 * router is an appliance, a box or a virtual one on a node (#584). Which one
 * routes a network is NOT stored, so it is read off who holds the gateway
 * address, never guessed; first match wins:
 *
 * 1. the appliance with an address of its own on the gateway (#624) — a
 *    switch that routes too —, else the router whose management IP it is;
 * 2. a VIP on the gateway: the routers recorded on it (#664), never the others
 *    with an address there. Several are a pair, nothing says which is active;
 * 3. at a cloud site (#717), the virtual network the subnet is in, when no
 *    router or VIP is recorded on the gateway: the provider routes it;
 * 4. the site's only router — one with only its management address recorded
 *    reaches the site's other networks through here. Never a transit network,
 *    one an Internet line stands on: its gateway is the carrier's. Nor, with
 *    a VIP on the gateway, a router that has an address there: it could be
 *    recorded on the VIP and isn't;
 * 5. nobody recorded: an empty list.
 */
export function routerOf(m: InfraModel, n: Network): ApplianceOverview[] {
  const s = m.sites.find((x) => x.site.id === n.site_id);
  if (!s) return [];
  const routers = s.appliances.filter((a) => a.kind === "router");
  if (n.gateway) {
    const own =
      s.appliances.find((a) => a.addresses.some((x) => x.network.id === n.id && x.ip === n.gateway)) ??
      routers.find((a) => a.management_ip === n.gateway);
    if (own) return [own];
    const vip = m.vips.find((v) => v.network_id === n.id && v.ip === n.gateway);
    if (vip?.appliance_ids.length) return routers.filter((a) => vip.appliance_ids.includes(a.id));
  }
  const onVip = !!n.gateway && m.vips.some((v) => v.network_id === n.id && v.ip === n.gateway);
  const vnet = cloudNetworkOf(n, s.appliances);
  if (vnet && !onVip && !heldElsewhere(m, n)) return [vnet];
  if (onVip && routers.some((a) => legOn(a, n)?.ip)) return [];
  return routers.length === 1 && !isTransit(m, n) && !heldElsewhere(m, n) ? routers : [];
}

/** An appliance's address on a network, the one on its gateway first, and the
 *  port it is on when recorded: the management address never has one. */
export interface Leg { ip: string | null; port: OverviewPort | undefined }

export function legOn(a: ApplianceOverview, n: Pick<Network, "id" | "gateway">): Leg | null {
  const on = a.addresses.filter((x) => x.network.id === n.id);
  // with no gateway recorded, no address is on it: null is not an address
  const managedOnIt = !!n.gateway && a.management_network?.id === n.id && a.management_ip === n.gateway;
  const x = on.find((y) => y.ip === n.gateway) ?? (managedOnIt ? undefined : on[0]);
  if (x) return { ip: x.ip, port: a.ports.find((p) => p.id === x.port_id) };
  return a.management_network?.id === n.id ? { ip: a.management_ip, port: undefined } : null;
}

/** A network an Internet line stands on. */
const isTransit = (m: InfraModel, n: Network) =>
  [...m.hostById.values()].some((h) => h.interfaces.some((i) => !!i.uplink && i.network?.id === n.id)) ||
  [...m.applianceById.values()].some((a) => a.addresses.some((x) => x.network.id === n.id && a.ports.some((p) => p.id === x.port_id && !!p.uplink)));

/** The network's gateway is recorded, on an appliance at another site: this
 *  site's only router is not the one. */
const heldElsewhere = (m: InfraModel, n: Network) =>
  !!n.gateway &&
  [...m.applianceById.values()].some(
    (a) =>
      a.site_id !== n.site_id &&
      (a.addresses.some((x) => x.network.id === n.id && x.ip === n.gateway) || (a.management_network?.id === n.id && a.management_ip === n.gateway))
  );

/** A router with the ones recorded on the same VIP (`pair`), by name: the
 *  line of one is the line of them all. */
export function pairOf(m: InfraModel, a: ApplianceOverview): ApplianceOverview[] {
  const peers = a.pair.flatMap((p) => m.applianceById.get(p.id) ?? []);
  return [a, ...peers].sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true, sensitivity: "base" }));
}

/** A router's Internet clouds: its own, and the lines recorded on the others
 *  of its pair, on its WAN ports that have none. */
export function routerClouds(m: InfraModel, a: ApplianceOverview): WanCloud[] {
  const own = wanClouds(a);
  const peers = pairOf(m, a).flatMap((x) => (x.id === a.id ? [] : wanClouds(x).filter((c) => c.uplink)));
  if (!peers.length) return own;
  const bare = own.find((c) => !c.uplink)?.ports ?? [];
  return [...own.filter((c) => c.uplink), ...peers.map((c) => ({ ports: bare, uplink: c.uplink }))];
}

/** With no line recorded, a router goes out through the router of ONE of its
 *  networks (double NAT). Several, or none: not recorded, null. */
export function onwardRouter(m: InfraModel, a: ApplianceOverview): { network: Network; routers: ApplianceOverview[] } | null {
  const nets = new Set([...a.addresses.map((x) => x.network.id), ...(a.management_network ? [a.management_network.id] : [])]);
  const routed = [...nets].flatMap((id) => {
    const network = m.networkById.get(id);
    const routers = network ? routerOf(m, network) : [];
    // a virtual network is the provider's, not a router to go on through
    return network && routers.length && !routers.some((x) => x.id === a.id || x.kind === "vnet") ? [{ network, routers }] : [];
  });
  return routed.length === 1 ? routed[0] : null;
}

/** A host's own Internet line (#597), with the interface it is on. */
export interface HostLine { uplink: Uplink; iface: HostOverviewInterface }

/** The hosts with a line of their own to draw at a site: the ones that stand
 *  there, and one with networks at two sites (so no site of its own) whose
 *  line is on a network of this one, or it would be drawn nowhere. */
export function lineHosts(m: InfraModel, s: SiteModel): { host: HostOverview; lines: HostLine[] }[] {
  return [...m.hostById.values()].flatMap((host) => {
    const lines = host.interfaces
      .flatMap((iface) => (iface.uplink ? [{ uplink: iface.uplink, iface }] : []))
      .filter((l) => (host.site_id ? host.site_id === s.site.id : l.iface.network?.site_id === s.site.id))
      .sort((a, b) => byUplinkRole(a.uplink, b.uplink));
    return lines.length ? [{ host, lines }] : [];
  });
}

/** The node a VM or a virtual appliance is KNOWN to run on, else null. */
export function nodeOf(m: InfraModel, x: Pick<HostOverview, "parent_host_id" | "parent_host_ids">): HostOverview | null {
  const id = currentNodeId(x);
  return id ? m.hostById.get(id) ?? null : null;
}

/** The node a host stands on: itself, a VM's known node, else null. */
export const standsOn = (m: InfraModel, h: HostOverview): HostOverview | null => (h.kind === "virtual" ? nodeOf(m, h) : h);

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
  if (!node) return down(h, iface.id);
  return down(node, iface.bridges.find((b) => b.host_id === node.id)?.bridge_interface_id);
}

/** The same for a virtual appliance's port (#584): the bridge of the node it
 *  is on, then down. */
export const portCarriers = (node: HostOverview, port: OverviewPort | undefined): Carriers | null =>
  down(node, port?.bridges.find((b) => b.host_id === node.id)?.interface_id);

function down(host: HostOverview, id: string | undefined): Carriers | null {
  let cur = host.interfaces.find((i) => i.id === id);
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
   *  says which one does, but not the ones of its Internet lines, unless its
   *  chain is not recorded and no other is cabled: a trunk has both. */
  all: HostCable[];
  via: Carriers | null;
  carried: HostCable[];
  cables: HostCable[];
}

export function attach(m: InfraModel, s: SiteModel, h: HostOverview, iface: HostOverviewInterface | undefined): Attachment {
  const node = h.kind === "virtual" ? nodeOf(m, h) : null;
  const start = node ?? h;
  const all = s.hostCables.filter((c) => c.host.id === start.id);
  const via = carriers(h, node, iface);
  const carried = via ? all.filter((c) => via.ids.has(c.ifaceId)) : [];
  if (carried.length) return { node, start, all, via, carried, cables: carried };
  // The NICs its own lines are on: the far side of the box, never a way to a
  // network behind it. Only the lines: a NIC that carries another network may
  // be the trunk of a VLAN interface (`eth0.20`), whose parent isn't recorded.
  const wan = new Set(h.interfaces.filter((i) => i.uplink && i.id !== iface?.id).flatMap((i) => [...(carriers(h, node, i)?.ids ?? [])]));
  const rest = all.filter((c) => !wan.has(c.ifaceId));
  return { node, start, all, via, carried, cables: via || rest.length ? rest : all };
}

/** The node's cables that carry a virtual appliance's port, from the records
 *  only: none when its node, its bridge or the chain below is not recorded. */
export function portCables(m: InfraModel, s: SiteModel, a: ApplianceOverview, port: OverviewPort | undefined): HostCable[] {
  const node = nodeOf(m, a);
  const via = node && portCarriers(node, port);
  return via ? s.hostCables.filter((c) => c.host.id === node.id && via.ids.has(c.ifaceId)) : [];
}

/** The appliances a virtual one is cabled to, through its ports' bridges. */
export const cabledTo = (m: InfraModel, s: SiteModel, a: ApplianceOverview): ApplianceOverview[] => [
  ...new Map(a.ports.flatMap((p) => portCables(m, s, a, p)).map((c) => [c.appliance.id, c.appliance])).values(),
];

/** Where a virtual appliance runs, said beside its name; null for a box. */
export function runsOn(m: InfraModel, a: ApplianceOverview): string | null {
  // a cloud component is virtual and runs on no node of ours
  if (!a.virtual || isCloudKind(a.kind)) return null;
  const node = nodeOf(m, a);
  return node ? i18n.t("infrastructure:sheet.rows.on", { node: node.hostname }) : i18n.t("infrastructure:scene.nodeUnknown");
}
