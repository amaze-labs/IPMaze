import type { Network } from "@/api/schemas";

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
    n.vlan != null ? `VLAN ${n.vlan}` : null,
    siteName,
  ]
    .filter(Boolean)
    .join(" ");
}

/** What a network picker shows once a network is picked: `10.10.0.0/24 ·
 *  VLAN 10`, the subnet alone without a VLAN. Never the run-on search
 *  words (description, site name). */
export function networkLabel(n: Pick<Network, "subnet" | "vlan">): string {
  return n.vlan != null ? `${n.subnet} · VLAN ${n.vlan}` : n.subnet;
}
