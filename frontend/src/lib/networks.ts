import type { Network, Wifi } from "@/api/schemas";
import i18n, { locale } from "@/i18n";
import { ipToInt } from "@/lib/subnet";

const vlanText = (vlan: number) => i18n.t("networks:vlan", { vlan });

/**
 * What typing in a network picker matches (#139).
 *
 * A network is remembered by its name far more often than by its address, so
 * the `description` has to be searchable — it is already what the dropdown row
 * shows underneath the subnet. The VLAN and the site name are in here for the
 * same reason: they are on screen, so they should be typeable. Since the
 * pickers stopped being scoped to one site (#138), typing a site name is also
 * the natural way to narrow a long list.
 *
 * Shared by every network picker so the five of them stop drifting apart.
 */
export function networkSearchText(n: Network, siteName?: string): string {
  return [
    n.subnet,
    n.description,
    n.vlan != null ? vlanText(n.vlan) : null,
    siteName,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Whether an address is inside the network's DHCP pool. */
export function inDhcpPool(net: Pick<Network, "dhcp_start" | "dhcp_end">, ip: string): boolean {
  if (!net.dhcp_start || !net.dhcp_end || !ip.includes(".")) return false;
  const n = ipToInt(ip);
  return n >= ipToInt(net.dhcp_start) && n <= ipToInt(net.dhcp_end);
}

/** What a network picker shows once a network is picked: `10.10.0.0/24 ·
 *  VLAN 10`, the subnet alone without a VLAN. Never the run-on search
 *  words (description, site name). */
export function networkLabel(n: Pick<Network, "subnet" | "vlan">): string {
  return n.vlan != null ? `${n.subnet} · ${vlanText(n.vlan)}` : n.subnet;
}

/** The line under a network in a picker (#200): `site-a · VLAN 20 ·
 *  Servers`, each part only when there is one. The description is how most
 *  networks are remembered, so a list of look-alike /24s needs it on screen,
 *  not just in the search words. Undefined when there is nothing to say. */
export function networkDetail(
  n: Pick<Network, "vlan" | "description">,
  siteName?: string | null,
): string | undefined {
  const parts = [siteName, n.vlan != null ? vlanText(n.vlan) : null, n.description?.trim() || null].filter(Boolean);
  return parts.length ? parts.join("  ·  ") : undefined;
}

/** A network picker's order: by subnet, with the networks of `siteId` — the
 *  site the page is filtered to — first (#191). The others stay in the list:
 *  a host's interfaces may span sites, so the filter only leads, it never
 *  hides. */
export function networkOrder(siteId?: string | null) {
  return (a: Network, b: Network): number => {
    if (siteId) {
      const lead = Number(b.site_id === siteId) - Number(a.site_id === siteId);
      if (lead) return lead;
    }
    return a.subnet.localeCompare(b.subnet, undefined, { numeric: true, sensitivity: "base" });
  };
}

/** A mesh VPN's range (#343): site-less, owned by its overlay. It is loaded
 *  everywhere and counted nowhere — no site's numbers, no Home address
 *  space, no Gaps check, no VIP / appliance management picker. */
export function isMeshNetwork(n: { kind: string }): boolean {
  return n.kind === "mesh";
}

/** Where a network is, as a picker says it (its line and its search words):
 *  the site's name, or `mesh · <overlay name>` for a mesh VPN's range
 *  (#343), plain `mesh` while the overlays aren't loaded. A cloud site's
 *  subnet also names its virtual network. Undefined when there is nothing
 *  to say. */
export function networkPlace(
  n: Pick<Network, "id" | "kind" | "site_id" | "cloud_network_id">,
  siteNameById: Map<string, string>,
  overlayNameByNetworkId?: Map<string, string>,
  cloudNetworkNameById?: Map<string, string>,
): string | undefined {
  if (isMeshNetwork(n)) {
    const name = overlayNameByNetworkId?.get(n.id);
    return name ? i18n.t("networks:meshOf", { name }) : i18n.t("networks:mesh");
  }
  const parts = [n.site_id && siteNameById.get(n.site_id), n.cloud_network_id && cloudNetworkNameById?.get(n.cloud_network_id)];
  return parts.filter(Boolean).join("  ·  ") || undefined;
}

type Repeat = "here" | "elsewhere";
const repeats = new WeakMap<Network[], Map<string, Repeat>>();

/** The networks whose subnet the workspace has more than once (#724), by id:
 *  `here` = twice at its own site (two virtual networks), `elsewhere` = only
 *  at other ones. A bare subnet doesn't say which of them is meant. Kept per
 *  list, so every row of a page may ask. */
export function repeatedSubnets(networks: Network[]): Map<string, Repeat> {
  let out = repeats.get(networks);
  if (!out) {
    const bySubnet = new Map<string, Network[]>();
    for (const n of networks) bySubnet.set(n.subnet, [...(bySubnet.get(n.subnet) ?? []), n]);
    out = new Map();
    for (const same of bySubnet.values()) {
      if (same.length < 2) continue;
      for (const n of same) out.set(n.id, same.some((o) => o !== n && o.site_id === n.site_id) ? "here" : "elsewhere");
    }
    repeats.set(networks, out);
  }
  return out;
}

/** A network's Wi-Fis (#576: it may have several), by SSID. */
export function networkWifis<T extends Pick<Wifi, "id" | "ssid">>(n: Pick<Network, "wifi_ids"> | null | undefined, wifis: T[]): T[] {
  return wifis
    .filter((w) => n?.wifi_ids.includes(w.id))
    .sort((a, b) => a.ssid.localeCompare(b.ssid, locale(), { sensitivity: "base" }));
}
