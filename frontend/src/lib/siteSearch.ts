/**
 * The site an address belongs to (`findSiteForIp`): the one whose network,
 * subscribed public subnet or reported public IP contains it — what the
 * global search lists under Sites for an address (#206). Pure: no React,
 * no I/O.
 */
import type { Network, Site } from "@/api/schemas";
import { canonicalIp } from "@/lib/hostSearch";
import { ipInCidr, looksLikeIp } from "@/lib/ip";
import { findOwningNetwork } from "@/lib/ipSearch";

export type SiteIpHit =
  | { site: Site; network: Network; public?: undefined }
  | {
      site: Site;
      network?: undefined;
      /** `subscribed`: inside `site.public_subnet` (value = the subnet);
       *  `reported`: equal to `site.current_public_ip` (value = that IP). */
      public: { value: string; source: "subscribed" | "reported" };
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
 *  3. a site whose reported `current_public_ip` equals it.
 *  Ties within 2 / 3 go to the first site in `sites` order. */
export function findSiteForIp(
  ip: string,
  sites: Site[],
  networks: Network[],
): SiteIpHit | null {
  const q = ip.trim();
  if (!looksLikeIp(q)) return null;
  const byId = new Map(sites.map((s) => [s.id, s]));

  // A mesh VPN's range (#343) names no site: an address in it is not one.
  const network = findOwningNetwork(
    q,
    networks.filter((n) => n.site_id != null && byId.has(n.site_id)),
  );
  if (network?.site_id) return { site: byId.get(network.site_id)!, network };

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
      return { site, public: { value: pub, source: "reported" } };
    }
  }
  return null;
}
