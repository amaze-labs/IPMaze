/** What a provider runs at a cloud site (#717), read off the records. */
import { CLOUD_APPLIANCE_KINDS, type ApplianceKind, type CloudApplianceKind, type NetworkAppliance, type Site, type SiteOverview } from "@/api/schemas";
import { addressContains } from "@/lib/publicAddresses";

export function isCloudKind(kind: ApplianceKind): kind is CloudApplianceKind {
  return (CLOUD_APPLIANCE_KINDS as readonly string[]).includes(kind);
}

/** The virtual network a subnet is in: the one of its site whose ranges
 *  contain it. Never stored. */
export function cloudNetworkOf<T extends Pick<NetworkAppliance, "kind" | "site_id" | "ranges">>(
  network: { subnet: string; site_id: string | null },
  appliances: T[],
): T | null {
  return (
    appliances.find(
      (a) => a.kind === "vnet" && a.site_id === network.site_id && (a.ranges ?? []).some((r) => addressContains(r, network.subnet)),
    ) ?? null
  );
}

/** Of the ids a form holds, those of records at its site: moved to another
 *  one, what stays behind is neither shown nor saved. */
export function standingAt(ids: string[], records: { id: string; site_id: string | null }[], siteId: string | null): string[] {
  return ids.filter((id) => (records.find((r) => r.id === id) ?? { site_id: siteId }).site_id === siteId);
}

/** The component or router a subnet goes out through, when recorded. A null
 *  answer with `no_way_out` off means "not recorded", never "none". */
export function wayOutOf<T extends { id: string }>(network: { way_out_id: string | null }, appliances: T[]): T | null {
  return appliances.find((a) => a.id === network.way_out_id) ?? null;
}

/** Where a cloud site's latest speedtest went out (#717): the machine or the
 *  gateway with the IP reported TOGETHER with it. A later report, or an IP
 *  nobody recorded has, names nobody. */
export function measuredFrom(
  site: Site,
  overview: Pick<SiteOverview, "public_addresses"> | null | undefined,
): { via: "machine" | "gateway"; name: string } | null {
  const at = site.latest_speedtest?.measured_at;
  const reported = site.public_ip_updated_at;
  const ip = site.current_public_ip;
  if (!at || !reported || !ip || Date.parse(at) !== Date.parse(reported)) return null;
  const holder = overview?.public_addresses.find((r) => r.address === ip)?.holder;
  // a floating address says nothing about which machine measured
  if (!holder || holder.kind === "vip") return null;
  return holder.kind === "appliance" || holder.kind === "port"
    ? { via: "gateway", name: holder.appliance_name ?? holder.name }
    : { via: "machine", name: holder.name };
}
