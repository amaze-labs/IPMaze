import type { SiteLimit } from "@/api/schemas";

/** What an access reaches while it is being chosen (#742): `every`, or the
 *  sites picked, kept while Everything is on, to go back to them. */
export type CanSee = SiteLimit & { every: boolean };

export const EVERYTHING: CanSee = { every: true, site_ids: [], wifi_passwords: false };

export const canSeeOf = (sites?: SiteLimit | null): CanSee => (sites ? { every: false, ...sites } : EVERYTHING);

/** As the API takes it, null = everything. */
export const limitOf = ({ every, ...sites }: CanSee): SiteLimit | null => (every ? null : sites);

export const seesNothing = ({ every, site_ids }: CanSee) => !every && site_ids.length === 0;

/** One text per access: another one means another set of rows (#742). */
export const limitKey = (sites: SiteLimit | null | undefined) =>
  sites ? `${[...sites.site_ids].sort().join()}|${sites.wifi_passwords}` : "";

export const sameLimit = (a: SiteLimit | null, b: SiteLimit | null) =>
  limitKey(a) === limitKey(b);
