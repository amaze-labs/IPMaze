/**
 * Search over sites (spec §3.2 toolbar). Pure: no React, no I/O.
 *
 * - free text (`matchSite`): case-insensitive substring over name,
 *   description, ISP (from the latest speedtest) and the public addresses;
 * - an exact address (`findSiteForIp`): the site whose network, subscribed
 *   public subnet or agent-reported public IP contains it, so the page can
 *   print "10.10.20.43 is in 10.10.20.0/24 at Azzate" in its answer strip.
 */
import type { Network, Site } from "@/api/schemas";
import { canonicalIp } from "@/lib/hostSearch";
import { ipInCidr, looksLikeIp } from "@/lib/ip";
import { findOwningNetwork } from "@/lib/ipSearch";

/** Free-text match. An empty (or blank) query matches everything. */
export function matchSite(site: Site, text: string): boolean {
  const q = text.trim().toLowerCase();
  if (!q) return true;
  const hay: (string | null | undefined)[] = [
    site.name,
    site.description,
    site.latest_speedtest?.isp,
    site.current_public_ip,
    site.public_subnet,
  ];
  return hay.some((h) => !!h && h.toLowerCase().includes(q));
}

export type SiteIpHit =
  | { site: Site; network: Network; public?: undefined }
  | {
      site: Site;
      network?: undefined;
      /** `subscribed`: inside `site.public_subnet` (value = the subnet);
       *  `agent`: equal to `site.current_public_ip` (value = that IP). */
      public: { value: string; source: "subscribed" | "agent" };
    };

/** Comparable form of an address: canonical dotted IPv4, lowercased IPv6. */
function comparable(s: string): string {
  const t = s.trim();
  return canonicalIp(t) ?? t.toLowerCase();
}

/** The site an address belongs to, or null (also when `ip` is not an IP).
 *  Precedence, most specific first:
 *  1. a network of one of `sites` containing it (longest prefix, via
 *     `findOwningNetwork`);
 *  2. a site whose subscribed `public_subnet` contains it;
 *  3. a site whose agent-reported `current_public_ip` equals it.
 *  Ties within 2 / 3 go to the first site in `sites` order. */
export function findSiteForIp(
  ip: string,
  sites: Site[],
  networks: Network[],
): SiteIpHit | null {
  const q = ip.trim();
  if (!looksLikeIp(q)) return null;
  const byId = new Map(sites.map((s) => [s.id, s]));

  const network = findOwningNetwork(
    q,
    networks.filter((n) => byId.has(n.site_id)),
  );
  if (network) return { site: byId.get(network.site_id)!, network };

  for (const site of sites) {
    const subnet = site.public_subnet?.trim();
    if (subnet && ipInCidr(q, subnet)) {
      return { site, public: { value: subnet, source: "subscribed" } };
    }
  }
  const want = comparable(q);
  for (const site of sites) {
    const pub = site.current_public_ip?.trim();
    if (pub && comparable(pub) === want) {
      return { site, public: { value: pub, source: "agent" } };
    }
  }
  return null;
}
