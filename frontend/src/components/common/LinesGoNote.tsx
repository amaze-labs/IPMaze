import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { listSitesOverview, SITES_OVERVIEW_KEY } from "@/api/endpoints/sites";
import type { UplinkWrite } from "@/api/schemas";
import { locale } from "@/i18n";
import { holderName } from "@/lib/publicAddressHint";
import { uplinkLine } from "@/lib/uplinks";

/** In a delete dialog: the Internet lines (#597) that go with the interface,
 *  the host, the bond or the network, their public addresses and the machines
 *  left without one (#610). Nothing when there is none; `unknown` (they
 *  couldn't be read) says so, never that there is none. */
export function LinesGoNote({ lines, unknown }: { lines: (UplinkWrite & { id?: string })[]; unknown?: boolean }) {
  const { t } = useTranslation("common");
  const addresses = lines.reduce((n, l) => n + l.public_addresses.length, 0);
  // Who has one is in the sites overview, not on the line.
  const sites = useQuery({ queryKey: SITES_OVERVIEW_KEY, queryFn: listSitesOverview, enabled: !unknown && addresses > 0 });
  if (unknown) return <span className="mt-2 block text-warning">{t("uplink.goesUnknown")}</span>;
  if (!lines.length) return null;
  const ids = new Set(lines.map((l) => l.id));
  const holders = new Map(
    (sites.data ?? []).flatMap((s) =>
      // A machine whose own IP it is keeps it.
      s.public_addresses.flatMap((r) =>
        r.uplink_id && ids.has(r.uplink_id) && r.holder && r.holder.ip !== r.address ? [[r.holder.id, holderName(r.holder)] as const] : []
      )
    )
  );
  return (
    <span className="mt-2 block text-warning">
      {t("uplink.goes", { count: lines.length })}{" "}
      <span className="font-medium">{lines.map(uplinkLine).join("; ")}</span>
      {addresses > 0 && <span className="mt-1 block">{t("uplink.goesAddresses", { count: addresses })}</span>}
      {holders.size > 0 && (
        <span className="block">
          {t("uplink.goesHolders", { names: new Intl.ListFormat(locale(), { type: "conjunction" }).format(holders.values()) })}
        </span>
      )}
    </span>
  );
}
