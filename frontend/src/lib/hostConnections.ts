import type { CabledTo, HostOverview, HostOverviewInterface, Interface } from "@/api/schemas";
import i18n from "@/i18n";
import { cabledPortName } from "@/lib/ports";
import { memberTypes, typeAndSpeed, wireSpeed } from "@/lib/portMedia";
import { hides } from "@/lib/hidden";

/** What a host's connection goes through: a cable, a bond's cables, a bridge
 *  of the node a VM runs on, the air. */
export type WireKind = "cable" | "bond" | "bridge" | "wifi";

/** An interface on another of the same host: a bridge on a NIC or a bond, a
 *  VLAN on that bridge (`depth` 1). */
export interface Inside {
  id: string;
  name: string;
  named: boolean;
  address: string;
  depth: number;
}

export interface HostConnection {
  key: string;
  wire: WireKind;
  /** On the wire: the speed to expect, the bond's mode; null = nothing known. */
  label: string | null;
  name: string;
  /** False: nothing recorded the name (#201), it is what is known of it. */
  named: boolean;
  detail: string;
  /** What sits on it inside the host. Said once: on the first of its rows. */
  inside: Inside[];
  far: { kind: "appliance" | "host" | "wifi"; id: string | null; name: string; detail: string };
}

const parts = (...p: (string | null | undefined)[]) => p.filter(Boolean).join(" · ");

const deviceOf = (c: CabledTo) => ({
  kind: c.kind,
  id: c.kind === "appliance" ? c.appliance_id : c.host_id,
  name:
    (c.kind === "appliance" ? c.appliance_name : c.hostname) ??
    i18n.t(c.kind === "appliance" ? "hosts:detail.actions.fallbackAppliance" : "hosts:detail.actions.fallbackHost"),
});

const farPort = (c: CabledTo) => (c.kind === "appliance" ? cabledPortName(c) : c.interface) ?? "";

type Placed = Pick<Interface, "id" | "represents_bond_id" | "bridged_to_interface_id">;
type OnNetwork = { site_id?: string | null } | null | undefined;

/** Something can be connected to it: not a bond's device, nor one that sits on
 *  another (a bridge, a VLAN) or carries VMs (`vmBridges`), nor a mesh VPN's. */
export function takesConnection(i: Placed, network: OnNetwork, vmBridges: ReadonlySet<string>): boolean {
  return !(i.represents_bond_id || i.bridged_to_interface_id || vmBridges.has(i.id) || (network && !network.site_id));
}

/** Has a socket a cable goes in, so a type and a speed worth asking for (#726).
 *  What is recorded always counts. A VM's never has one: ask for physical hosts. */
export function hasSocket(
  i: Placed & Pick<Interface, "media" | "speed">,
  at: { cabled: boolean; air: boolean; network?: OnNetwork; vmBridges: ReadonlySet<string> }
): boolean {
  return !!(i.media || i.speed || at.cabled) || (!at.air && takesConnection(i, at.network, at.vmBridges));
}

/** Connected to something at a site this access doesn't see (#742). */
export const endHidden = (i: Pick<HostOverviewInterface, "_withheld">) => hides(i, "cabled_to", "bridges");

/** An interface that could be connected and isn't, by cable, over the air, on a
 *  node's bridge or on an Internet line of its own. */
export function isUnconnected(i: HostOverviewInterface, vmBridges: ReadonlySet<string>): boolean {
  if (i.cabled_to || i.wifi || i.bridges.length || i.uplink || endHidden(i)) return false;
  return takesConnection(i, i.network, vmBridges);
}

const addressOf = (i: HostOverviewInterface) => i.ip ?? (i.addressing === "dhcp" ? "DHCP" : "");

/** What sits on an interface, each followed by what sits on it. */
function insideOf(on: string, all: HostOverviewInterface[], above: string[] = [on]): Inside[] {
  return all
    .filter((i) => i.bridged_to_interface_id === on && !above.includes(i.id))
    .flatMap((i) => [
      { id: i.id, name: i.label, named: !!i.name, address: addressOf(i), depth: above.length - 1 },
      ...insideOf(i.id, all, [...above, i.id]),
    ]);
}

/** A host's connections, one per thing at the other end, in the order of its
 *  interfaces: a bond is one per device its members are cabled to, and one per
 *  bridge they are on. */
export function hostConnections(row: HostOverview): HostConnection[] {
  const byId = new Map(row.interfaces.map((i) => [i.id, i]));
  const bonds = new Map(row.bonds.map((b) => [b.id, b]));
  const drawn = new Set<string>();
  const shown = new Set<string>();
  const out: HostConnection[] = [];
  const add = (on: string | null, c: Omit<HostConnection, "inside">) => {
    const said = !on || shown.has(on);
    if (on) shown.add(on);
    out.push({ ...c, inside: said ? [] : insideOf(on, row.interfaces) });
  };

  for (const i of row.interfaces) {
    const own = { name: i.label, named: !!i.name };
    const detail = row.kind === "virtual" ? addressOf(i) : typeAndSpeed(i.media, i.speed);
    const bond = i.bond_id ? bonds.get(i.bond_id) : undefined;
    if (bond) {
      if (drawn.has(bond.id)) continue;
      drawn.add(bond.id);
      const byDevice = new Map<string, { iface: HostOverviewInterface; to: CabledTo }[]>();
      // A VM's: its members are on bridges of the node, not cabled.
      const byBridge = new Map<string, { ifaces: HostOverviewInterface[]; to: HostOverviewInterface["bridges"][number] }>();
      for (const id of bond.member_ids) {
        const iface = byId.get(id);
        for (const to of iface?.bridges ?? []) {
          byBridge.set(to.bridge_interface_id, { ifaces: [...(byBridge.get(to.bridge_interface_id)?.ifaces ?? []), iface!], to });
        }
        if (!iface?.cabled_to) continue;
        const device = deviceOf(iface.cabled_to);
        const key = `${device.kind}:${device.id}`;
        byDevice.set(key, [...(byDevice.get(key) ?? []), { iface, to: iface.cabled_to }]);
      }
      for (const [key, cables] of byDevice) {
        add(bond.interface_id, {
          key: `${bond.id}:${key}`,
          wire: "bond",
          label: bond.mode,
          name: bond.name,
          named: true,
          detail: parts(cables.map((c) => c.iface.label).join(" + "), memberTypes(cables.map((c) => c.iface))),
          far: {
            ...deviceOf(cables[0].to),
            detail: parts(cables.map((c) => farPort(c.to)).join(" + "), memberTypes(cables.map((c) => c.to))),
          },
        });
      }
      for (const [key, { ifaces, to }] of byBridge) {
        add(bond.interface_id, {
          key: `${bond.id}:${key}`,
          wire: "bridge",
          label: i18n.t("hosts:connections.bridge"),
          name: bond.name,
          named: true,
          detail: ifaces.map((m) => m.label).join(" + "),
          far: { kind: "host", id: to.host_id, name: to.hostname, detail: to.interface },
        });
      }
      continue;
    }
    if (i.cabled_to) {
      const c = i.cabled_to;
      add(i.id, {
        key: i.id,
        wire: "cable",
        label: wireSpeed(i.link_speed, i.speed, c.speed),
        ...own,
        detail,
        far: { ...deviceOf(c), detail: parts(farPort(c), typeAndSpeed(c.media, c.speed)) },
      });
    }
    if (i.wifi) {
      add(i.id, {
        key: i.id,
        wire: "wifi",
        label: "Wi-Fi",
        ...own,
        detail,
        far: {
          kind: "wifi",
          id: i.wifi.wifi_id,
          name: i.wifi.ssid,
          detail: i.wifi.aps.map((a) => a.name).join(", ") || i18n.t("hosts:iface.anyAp"),
        },
      });
    }
    for (const b of i.bridges) {
      add(i.id, {
        key: `${i.id}:${b.bridge_interface_id}`,
        wire: "bridge",
        label: i18n.t("hosts:connections.bridge"),
        ...own,
        detail,
        far: { kind: "host", id: b.host_id, name: b.hostname, detail: b.interface },
      });
    }
  }
  return out;
}
