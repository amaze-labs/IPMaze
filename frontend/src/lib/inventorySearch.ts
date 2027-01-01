/**
 * What a search looks in, for the fields of the Hosts and Appliances pages and
 * for the global search (`search.ts`) alike. The match itself is
 * `textMatch.ts`. Pure: no React, no I/O.
 */
import type { ApplianceOverview, HostOverview, InLineOverview } from "@/api/schemas";
import { askedFor, rankOf, type Texts } from "@/lib/textMatch";

export interface SearchFields {
  /** What identifies the record: its name, its addresses, its MACs. */
  says: Texts;
  /** What is said about it: a description, a label, its site. */
  about?: Texts;
}

/** An empty query matches everything. */
export const matchesSearch = (query: string, f: SearchFields): boolean => rankOf(askedFor(query), f.says, f.about) !== null;

export const hostSearchFields = (h: HostOverview, siteName: string | undefined): SearchFields => ({
  says: [h.hostname, ...h.interfaces.flatMap((i) => [i.ip, i.mac, ...i.public_addresses])],
  about: [h.description, siteName, ...h.labels.map((l) => l.name)],
});

/** Every address of an appliance, the management one first. */
export const applianceAddresses = (a: ApplianceOverview): string[] =>
  [a.management_ip, ...a.addresses.map((x) => x.ip), ...a.public_addresses.map((x) => x.address), ...(a.ranges ?? [])].filter(
    (ip): ip is string => !!ip,
  );

export const applianceSearchFields = (a: ApplianceOverview, siteName: string | undefined): SearchFields => ({
  says: [a.name, ...applianceAddresses(a), a.management_mac, ...a.ports.map((p) => p.mac)],
  about: [a.description, a.model, siteName],
});

export const inLineSearchFields = (d: InLineOverview, siteName: string | undefined): SearchFields => ({
  says: [d.name],
  about: [d.model, d.description, siteName],
});
