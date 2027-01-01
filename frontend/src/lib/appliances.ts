import type { ApplianceOverview, NetworkAppliance, OverviewPort, PortPeer } from "@/api/schemas";
import { poeName, suppliesPoe, takesPoe } from "@/lib/poe";
import i18n from "@/i18n";
import { cabledPortName, isIntrinsicUplink, portName, printedNumber } from "@/lib/ports";
import { hides } from "@/lib/hidden";

/** A port with no media recorded is drawn as copper: it is what most are. */
export const isCopper = (p: Pick<OverviewPort, "media">) => p.media == null || p.media === "RJ45";

/** The one address to show where there is room for one: the management
 *  address, else the first of its others (#624). */
export const applianceIp = (a: { management_ip?: string | null; addresses: { ip: string }[] }): string | null => a.management_ip ?? a.addresses[0]?.ip ?? null;

/** Does it broadcast Wi-Fi: an access point, or a router with an integrated
 *  one (#630). The ONE rule for every question about the radio; `kind ===
 *  "ap"` is for the box (its uplink port, the PoE it takes). */
export const broadcasts = (a: Pick<ApplianceOverview, "kind" | "integrated_ap">) => a.kind === "ap" || a.integrated_ap;

/** What it broadcasts, each with how many recorded clients are on it. */
export const radioWifis = (a: Pick<ApplianceOverview, "wifis" | "wifi_clients">) =>
  a.wifis.map((w) => ({ ...w, clients: a.wifi_clients.filter((c) => c.wifi_id === w.id).length }));

/** "nas-01 · eth0", "core · port 25", "core · uplink-a" (a named port,
 *  #196), "ap-hq-1 · uplink". */
export function peerLabel(peer: PortPeer): string {
  if (peer.kind === "host") return `${peer.hostname} · ${peer.interface}`;
  return `${peer.appliance_name} · ${cabledPortName(peer, { lower: true })}`;
}

/** What sits at the far end's address (#176): an IP we own, a DHCP lease,
 *  no address by design (bridge member, trunk, VM uplink), or one this access
 *  doesn't see (#742). */
export type PeerAddress = { kind: "static"; ip: string } | { kind: "dhcp" } | { kind: "none" } | { kind: "hidden" };

/** The far end's address: the interface's own, or — for a host-bond member,
 *  which carries none of its own — the bond's device row's. Null for an
 *  appliance peer. The one rule the Hosts box, the front-panel tooltip and
 *  the port inspector all draw from. */
export function peerAddress(peer: PortPeer): PeerAddress | null {
  if (peer.kind !== "host") return null;
  if (hides(peer, "interface_ip", "bond_ip")) return { kind: "hidden" };
  if (peer.interface_ip) return { kind: "static", ip: peer.interface_ip };
  const [ip, addressing] = peer.bond_name !== null ? [peer.bond_ip, peer.bond_addressing] : [null, peer.interface_addressing];
  if (ip) return { kind: "static", ip };
  return addressing === "dhcp" ? { kind: "dhcp" } : { kind: "none" };
}

/** The address in words — "10.0.0.7", "DHCP" — or null when there is none. */
export const peerAddressText = (a: PeerAddress | null) => (a?.kind === "static" ? a.ip : a?.kind === "dhcp" ? "DHCP" : null);

/** "Port 5 · RJ45 · 1G · PoE+" — what the port itself is (its name first,
 *  when it has one). */
export function portSpec(a: Pick<ApplianceOverview, "kind" | "poe_needed">, p: OverviewPort): string {
  const need = takesPoe(a, p);
  // An unnumbered port is already called by its media ("SFP+ 2", #519).
  const namedByMedia = !p.label && !isIntrinsicUplink(p, a.kind) && printedNumber(p) === null;
  return [portName(p, a.kind), !namedByMedia && p.media, p.speed, suppliesPoe(p, a.kind) && poeName(p.poe_standard ?? "unknown"), need && i18n.t("common:poe.needs", { need: poeName(need) }), p.role === "wan" && "WAN", p.role === "mgmt" && "MGMT"]
    .filter(Boolean)
    .join(" · ");
}

/** A WAN port whose Internet line is recorded (#361) and no cable: it is in
 *  use — on its line — even with nothing recorded at the far end (#522). */
export const onLine = (p: Pick<OverviewPort, "peer" | "uplink" | "_withheld">) => !p.peer && !peerHidden(p) && !!p.uplink;

/** Cabled to something at a site this access doesn't see (#742). */
export const peerHidden = (p: Pick<OverviewPort, "_withheld">) => hides(p, "peer");

/** In use = cabled, or on its Internet line; `portsInUse` counts an access
 *  point's uplink over the air (#580) too. The ONE rule the cards, the
 *  detail page and the cabling drawing count with. */
export const portInUse = (p: Pick<OverviewPort, "peer" | "uplink" | "_withheld">) => !!p.peer || peerHidden(p) || !!p.uplink;

export const portsInUse = (a: Pick<ApplianceOverview, "kind" | "ports" | "wireless_path">) =>
  a.ports.filter((p) => portInUse(p) || isAirPort(a, p)).length;

/** The port this appliance is uplinked through: an `uplink`-role port that is
 *  cabled, else the first port cabled to a router. */
export function uplinkPort(a: ApplianceOverview): OverviewPort | null {
  return (
    a.ports.find((p) => p.role === "uplink" && p.peer) ??
    a.ports.find((p) => p.peer?.kind === "appliance" && p.peer.appliance_kind === "router") ??
    null
  );
}

/** The access point this one is uplinked to over the air (#580), or null. */
export const airUplink = (a: Pick<ApplianceOverview, "wireless_path">) => a.wireless_path[0] ?? null;

/** The intrinsic uplink of an access point that goes over the air: no cable
 *  in it, and it takes none. */
export const isAirPort = (a: Pick<ApplianceOverview, "kind" | "wireless_path">, p: Pick<OverviewPort, "number" | "role">) =>
  !!airUplink(a) && isIntrinsicUplink(p, a.kind);

/** Those ports' ids, for the pickers of a cable's end: they take none. */
export const airPortIds = (appliances: NetworkAppliance[]) =>
  appliances
    .filter((a) => a.wireless_uplink_id)
    .flatMap((a) => a.ports.filter((p) => isIntrinsicUplink(p, a.kind)).map((p) => p.id));

/** "4, 7–14, 26" */
export function numberRanges(ns: number[]): string {
  const out: [number, number][] = [];
  for (const n of [...ns].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(", ");
}
