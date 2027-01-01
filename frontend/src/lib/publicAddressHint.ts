/**
 * What the line under a public address says while it is typed (#610): already
 * recorded, on what, inside which line's subnet, private. As `ipHint` does for
 * an address of a network, it reads what the app already loads (the site's row
 * of the sites overview) and only informs: the API stays the authority.
 */
import { useQuery } from "@tanstack/react-query";

import { listSitesOverview, SITES_OVERVIEW_KEY } from "@/api/endpoints/sites";
import type { PublicAddressRow, SiteOverview } from "@/api/schemas";
import i18n from "@/i18n";
import { portName } from "@/lib/ports";
import { isPrivateAddress, narrowestAround, parsePublicAddress } from "@/lib/publicAddresses";
import { uplinkName } from "@/lib/uplinks";

/** The site whose addresses it is checked against; null = not known (yet). */
export type PublicAddressSite = Pick<SiteOverview, "public_addresses" | "uplinks"> | null;

export function usePublicAddressSite(siteId: string | null | undefined): PublicAddressSite {
  const { data } = useQuery({ queryKey: SITES_OVERVIEW_KEY, queryFn: listSitesOverview, enabled: !!siteId });
  return data?.find((s) => s.site_id === siteId) ?? null;
}

export interface PublicAddressContext {
  site: PublicAddressSite;
  /** What is being filled: a line's list, a machine's (an interface, a VIP),
   *  or one record (the dialog). Each may take different recorded values. */
  on: "line" | "machine" | "record";
  /** What has it already is never a conflict with itself. */
  self?: { uplinkId?: string | null; interfaceId?: string | null; vipId?: string | null; applianceId?: string | null; addressId?: string | null };
  /** The other values of the field. */
  listed?: string[];
}

/** `error` = it can't be added as it is. */
export interface PublicAddressHintText {
  tone: "error" | "warning" | "muted";
  text: string;
}

const error = (text: string): PublicAddressHintText => ({ tone: "error", text });
const muted = (text: string): PublicAddressHintText => ({ tone: "muted", text });

/** `vps-01 · eth0`: who has it. */
export function holderName(h: NonNullable<PublicAddressRow["holder"]>): string {
  if (h.kind !== "port") return [h.name, h.label].filter(Boolean).join(" · ");
  const port = { number: -1, role: "access" as const, label: h.label, printed_number: h.printed_number ?? null, number_prefix: h.number_prefix, media: h.media, unnumbered_index: h.unnumbered_index };
  return `${h.appliance_name ?? h.name} · ${portName(port, undefined)}`;
}

/** The page of whoever has it. */
export function holderHref(h: NonNullable<PublicAddressRow["holder"]>): string {
  if (h.kind === "port" || h.kind === "appliance") return `/appliances/${h.appliance_id ?? h.id}`;
  return h.kind === "vip" ? `/vips/${h.id}` : `/hosts/${h.host_id}`;
}

/** Null = nothing to say. `entered`: Enter or Save, no longer typing — only
 *  then is half an address an error. */
export function publicAddressHint(
  value: string,
  { site, on, self = {}, listed = [] }: PublicAddressContext,
  entered = false,
): PublicAddressHintText | null {
  if (!value.trim()) return null;
  const parsed = parsePublicAddress(value);
  if (!parsed) return entered ? error(i18n.t("publicAddresses:hint.invalid")) : null;
  const [address, ip] = parsed;
  if (ip) {
    if (on !== "line") return error(i18n.t("publicAddresses:hint.hostBits", { subnet: address, ip }));
    // On a line it is both, each judged as if typed alone.
    const added = parsed.filter((v) => !listed.includes(v));
    if (!added.length) return error(i18n.t("publicAddresses:hint.listed"));
    const hints = added.map((v) => publicAddressHint(v, { site, on, self, listed }, entered));
    return (
      hints.find((h) => h?.tone === "error") ??
      hints.find((h) => h?.tone === "warning") ??
      muted(i18n.t("publicAddresses:hint.both", { subnet: address, ip }))
    );
  }
  if (listed.includes(address)) return error(i18n.t("publicAddresses:hint.listed"));

  const row = site?.public_addresses.find((r) => r.id && r.address === address);
  const lineOf = (id: string | null) => (id && site?.uplinks.find((u) => u.id === id)) || null;
  if (row) {
    const { holder } = row;
    if (on === "record") {
      if (row.id === self.addressId) return null;
      return error(holder ? i18n.t("publicAddresses:hint.onHolder", { name: holderName(holder) }) : i18n.t("publicAddresses:hint.exists"));
    }
    if (on === "line") {
      if (!row.uplink_id) return muted(i18n.t("publicAddresses:hint.movesHere"));
      if (row.uplink_id === self.uplinkId) return null;
      const line = lineOf(row.uplink_id);
      return error(line ? i18n.t("publicAddresses:hint.onLine", { line: uplinkName(line) }) : i18n.t("publicAddresses:hint.exists"));
    }
    if (!holder) return muted(i18n.t("publicAddresses:hint.recorded"));
    const own = holder.kind === "vip" ? self.vipId : holder.kind === "appliance" ? self.applianceId : self.interfaceId;
    if (holder.id === own) return null;
    return error(i18n.t("publicAddresses:hint.onHolder", { name: holderName(holder) }));
  }

  if (isPrivateAddress(address)) return { tone: "warning", text: i18n.t("publicAddresses:hint.private") };
  if (!site) return null;
  const around = narrowestAround(site.public_addresses, address);
  if (!around) return muted(i18n.t("publicAddresses:hint.free"));
  const line = lineOf(around.listed_uplink_id);
  return muted(
    line
      ? i18n.t("publicAddresses:hint.insideLine", { subnet: around.address, line: uplinkName(line) })
      : i18n.t("publicAddresses:hint.inside", { subnet: around.address }),
  );
}
