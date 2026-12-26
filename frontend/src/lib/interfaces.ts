import i18n from "@/i18n";

/**
 * What an interface is called on screen (#201): its name, or — most devices
 * expose none — what IS recorded about it: its network's VLAN (or subnet),
 * else the tail of its MAC, else `NIC`. Never an invented `eth0`.
 *
 * The frontend twin of the backend's `interface_label`
 * (`routers/_iface_label.py`): read models already carry the result as
 * `label` (or in their flat `interface` fields); this is for the editors,
 * which hold CRUD rows. Keep the two in step.
 */
export function interfaceLabel(
  i: { name: string | null; mac?: string | null },
  network?: { vlan?: number | null; subnet: string } | null,
): string {
  if (i.name) return i.name;
  if (network) return network.vlan != null ? `VLAN ${network.vlan}` : network.subnet;
  if (i.mac) return i18n.t("hosts:iface.nicMac", { mac: i.mac.slice(-5) });
  return i18n.t("hosts:iface.nic");
}

/** An interface's wireless connection (#204), as one line: `home-wifi · any
 *  AP`, or `home-wifi · ap-hall, ap-garden` with the APs it joins (#363). */
export function wifiConnection(w: { ssid: string; aps: { name: string }[] }): string {
  return `${w.ssid} · ${w.aps.length ? w.aps.map((a) => a.name).join(", ") : i18n.t("hosts:iface.anyAp")}`;
}

/** The mark of a DHCP reservation (#607): a triangle of host green over the
 *  element's own background, what the address would be without the host. */
export const RESERVED_SPLIT = "bg-[linear-gradient(135deg,var(--color-success)_50%,transparent_50%)]";
