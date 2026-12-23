/**
 * What an address the global search is given belongs to (#206, #610): a
 * network of a site, else a public address some site records (the machine
 * that has it, else the site), else the address a site's agent reports.
 * Pure: no React, no I/O.
 */
import type { Network, PublicAddressRow, Site, SiteOverview } from "@/api/schemas";
import { looksLikeIp } from "@/lib/ip";
import { findOwningNetwork } from "@/lib/ipSearch";
import { addressContains, narrowestAround } from "@/lib/publicAddresses";

export interface PublicAddressHit {
  siteId: string;
  /** The record that is, or contains, the address; null = only the agent reports it. */
  row: PublicAddressRow | null;
}

export function findPublicAddress(ip: string, overviews: SiteOverview[]): PublicAddressHit | null {
  const q = ip.trim();
  if (!looksLikeIp(q)) return null;
  const recorded = overviews.flatMap((o) =>
    o.public_addresses.filter((r) => r.id).map((row) => ({ siteId: o.site_id, row, address: row.address })),
  );
  // The same value at two sites: the one a machine has, so those go last.
  const hit = narrowestAround(recorded.sort((a, b) => Number(!!a.row.holder) - Number(!!b.row.holder)), q);
  if (hit) return { siteId: hit.siteId, row: hit.row };
  const seen = overviews.find((o) => o.detected && addressContains(o.detected.address, q) && addressContains(q, o.detected.address));
  return seen ? { siteId: seen.site_id, row: null } : null;
}

export type SiteIpHit =
  | { site: Site; network: Network; public?: undefined }
  | { site: Site; network?: undefined; public: PublicAddressHit };

/** The site an address belongs to, or null (also when `ip` is not an IP): a
 *  network of one of `sites` containing it (longest prefix), else the site
 *  that records it or whose agent reports it. */
export function findSiteForIp(ip: string, sites: Site[], networks: Network[], overviews: SiteOverview[]): SiteIpHit | null {
  const q = ip.trim();
  if (!looksLikeIp(q)) return null;
  const byId = new Map(sites.map((s) => [s.id, s]));

  // A mesh VPN's range (#343) names no site: an address in it is not one.
  const network = findOwningNetwork(
    q,
    networks.filter((n) => n.site_id != null && byId.has(n.site_id)),
  );
  if (network?.site_id) return { site: byId.get(network.site_id)!, network };

  const found = findPublicAddress(q, overviews);
  const site = found && byId.get(found.siteId);
  return site ? { site, public: found } : null;
}
