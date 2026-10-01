import type { ApplianceOverview, OverviewPort, PortPeer } from "@/api/schemas";
import { portName } from "@/lib/ports";

/** A port with no media recorded is drawn as copper: it is what most are. */
export const isCopper = (p: Pick<OverviewPort, "media">) => p.media == null || p.media === "RJ45";

/** "nas-01 · eth0", "core · port 25", "ap-hq-1 · uplink". */
export function peerLabel(peer: PortPeer): string {
  if (peer.kind === "host") return `${peer.hostname} · ${peer.interface}`;
  const far =
    peer.appliance_kind === "ap" && peer.port_number === 0 && peer.port_role === "uplink" ? "uplink" : `port ${peer.port_number}`;
  return `${peer.appliance_name} · ${far}`;
}

/** The far end's address: the interface's own, or its host bond's. */
export const peerAddress = (peer: PortPeer) => peer.interface_ip ?? peer.bond_ip ?? null;

/** "Port 5 · RJ45 · 1G · PoE" — what the port itself is. */
export function portSpec(a: Pick<ApplianceOverview, "kind">, p: OverviewPort): string {
  return [portName(p, a.kind, { withLabel: true }), p.media, p.speed, p.poe && "PoE", p.role === "wan" && "WAN", p.role === "mgmt" && "MGMT"]
    .filter(Boolean)
    .join(" · ");
}

export const portsInUse = (a: Pick<ApplianceOverview, "ports">) => a.ports.filter((p) => p.peer).length;

/** The port this appliance is uplinked through: an `uplink`-role port that is
 *  cabled, else the first port cabled to a router. */
export function uplinkPort(a: ApplianceOverview): OverviewPort | null {
  return (
    a.ports.find((p) => p.role === "uplink" && p.peer) ??
    a.ports.find((p) => p.peer?.kind === "appliance" && p.peer.appliance_kind === "router") ??
    null
  );
}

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
