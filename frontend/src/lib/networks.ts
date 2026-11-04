import type { Network } from "@/api/schemas";
import i18n from "@/i18n";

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
