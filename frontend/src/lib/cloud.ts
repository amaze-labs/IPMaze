/** What a provider runs at a cloud site (#717), read off the records. */
import { CLOUD_APPLIANCE_KINDS, type ApplianceKind, type CloudApplianceKind, type NetworkAppliance } from "@/api/schemas";
import { addressContains } from "@/lib/publicAddresses";

export function isCloudKind(kind: ApplianceKind): kind is CloudApplianceKind {
  return (CLOUD_APPLIANCE_KINDS as readonly string[]).includes(kind);
}

/** The virtual network a subnet is in: the one of its site whose ranges
 *  contain it. Never stored. */
export function cloudNetworkOf(
  network: { subnet: string; site_id: string | null },
  appliances: NetworkAppliance[],
): NetworkAppliance | null {
  return (
    appliances.find(
      (a) => a.kind === "vnet" && a.site_id === network.site_id && (a.ranges ?? []).some((r) => addressContains(r, network.subnet)),
    ) ?? null
  );
}

/** The component or router a subnet goes out through, when recorded. A null
 *  answer with `no_way_out` off means "not recorded", never "none". */
export function wayOutOf(network: { way_out_id: string | null }, appliances: NetworkAppliance[]): NetworkAppliance | null {
  return appliances.find((a) => a.id === network.way_out_id) ?? null;
}
