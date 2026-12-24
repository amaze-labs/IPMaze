import { useTranslation } from "react-i18next";

import type { NetworkAppliance } from "@/api/schemas";
import { locale } from "@/i18n";

/** In a delete dialog: the addresses of appliances that go with a network
 *  (#624), besides a management one, which stays without its network. Nothing
 *  when there is none; `unknown` (they couldn't be read) says so. */
export function ApplianceAddressesGoNote({ appliances, networkIds, unknown }: { appliances: NetworkAppliance[]; networkIds: Set<string>; unknown?: boolean }) {
  const { t } = useTranslation("common");
  if (unknown) return <span className="mt-2 block text-warning">{t("applianceAddresses.goUnknown")}</span>;
  const losing = appliances.filter((a) => a.addresses.some((x) => networkIds.has(x.network_id)));
  if (!losing.length) return null;
  const count = losing.reduce((n, a) => n + a.addresses.filter((x) => networkIds.has(x.network_id)).length, 0);
  const names = new Intl.ListFormat(locale(), { type: "conjunction" }).format(losing.map((a) => a.name));
  return <span className="mt-2 block text-warning">{t("applianceAddresses.go", { count, names })}</span>;
}
