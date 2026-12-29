/**
 * The ONE text match of the app: the Hosts and Appliances search fields and
 * the global search find the same things — name, description, IP, MAC in any
 * notation, label, model, site. Pure: no React, no I/O.
 */
import type { ApplianceOverview, HostOverview } from "@/api/schemas";
import { canonicalIp, normalizeMac } from "@/lib/hostSearch";

export interface SearchFields {
  /** Matched as substrings, any case. */
  texts: (string | null | undefined)[];
  ips: (string | null | undefined)[];
  macs: (string | null | undefined)[];
}

/** An empty query matches everything. */
export function matchesSearch(query: string, f: SearchFields): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if ([...f.texts, ...f.ips, ...f.macs].some((s) => s?.toLowerCase().includes(q))) return true;
  const mac = normalizeMac(q);
  if (mac !== null && f.macs.some((m) => m && normalizeMac(m) === mac)) return true;
  const ip = canonicalIp(q);
  return ip !== null && f.ips.includes(ip);
}

export const hostSearchFields = (h: HostOverview, siteName: string | undefined): SearchFields => ({
  texts: [h.hostname, h.description, siteName, ...h.labels.map((l) => l.name)],
  ips: h.interfaces.flatMap((i) => [i.ip, ...i.public_addresses]),
  macs: h.interfaces.map((i) => i.mac),
});

export const applianceSearchFields = (a: ApplianceOverview, siteName: string | undefined): SearchFields => ({
  texts: [a.name, a.description, a.model, siteName],
  ips: [a.management_ip, ...a.addresses.map((x) => x.ip), ...a.public_addresses.map((x) => x.address), ...(a.ranges ?? [])],
  macs: [a.management_mac, ...a.ports.map((p) => p.mac)],
});
