/**
 * Search over hosts overview rows (spec §3.3 / §3.7). Pure: no React, no I/O.
 *
 * Two kinds of query:
 * - free text (`matchHost`): case-insensitive substring over what a row
 *   *says* — hostname, description, labels, interface names, cluster names
 *   and the site name;
 * - an exact address (`findInterface`): an IPv4 or a MAC in any notation,
 *   answered with the one interface that owns it, so the page can print
 *   "10.10.20.43 is eth0 on k8s-w-03" or "no host owns …".
 */
import type { HostOverview, HostOverviewInterface } from "@/api/schemas";
import { looksLikeIp } from "@/lib/ip";
import { intToIp, ipToInt } from "@/lib/subnet";

/** A MAC reduced to 12 lowercase hex digits, whatever the separators
 *  (`AA:BB:…`, `aa-bb-…`, Cisco `aabb.ccdd.eeff`, spaced) — null when the
 *  input is not exactly 12 hex digits once they are stripped. */
export function normalizeMac(s: string): string | null {
  const bare = s.replace(/[:\-.\s]/g, "").toLowerCase();
  return /^[0-9a-f]{12}$/.test(bare) ? bare : null;
}

/** The canonical dotted form of an IPv4 (`010.1.1.001` → `10.1.1.1`), or
 *  null. `ipToInt` returns NaN on garbage (it never throws) and is IPv4-only,
 *  so an IPv6 literal that passes `looksLikeIp` also ends up null here. */
export function canonicalIp(s: string): string | null {
  const t = s.trim();
  if (!looksLikeIp(t)) return null;
  const n = ipToInt(t);
  return Number.isNaN(n) ? null : intToIp(n);
}

/** Free-text match. An empty (or blank) query matches everything. The site
 *  name is passed in because the row only carries `site_id`. */
export function matchHost(
  row: HostOverview,
  text: string,
  siteName?: string | null,
): boolean {
  const q = text.trim().toLowerCase();
  if (!q) return true;
  const hay: (string | null | undefined)[] = [
    row.hostname,
    row.description,
    row.cluster?.name,
    row.derived_cluster?.name,
    siteName,
    ...row.labels.map((l) => l.name),
    ...row.interfaces.map((i) => i.label),
  ];
  return hay.some((h) => !!h && h.toLowerCase().includes(q));
}

/** The interface whose IP (compared in canonical form) or MAC (compared
 *  normalised) is exactly `q`; null when `q` is neither shape or nobody owns
 *  it. The first owner in `rows` order wins — IPs are unique per network,
 *  so two owners only happen across networks that overlap. */
export function findInterface(
  rows: HostOverview[],
  q: string,
): { host: HostOverview; iface: HostOverviewInterface } | null {
  const ip = canonicalIp(q);
  const mac = ip ? null : normalizeMac(q);
  if (!ip && !mac) return null;
  for (const host of rows) {
    for (const iface of host.interfaces) {
      if (ip && iface.ip && canonicalIp(iface.ip) === ip) return { host, iface };
      if (mac && iface.mac && normalizeMac(iface.mac) === mac) return { host, iface };
    }
  }
  return null;
}
