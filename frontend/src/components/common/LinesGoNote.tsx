import { useTranslation } from "react-i18next";

import type { UplinkWrite } from "@/api/schemas";
import { uplinkLine } from "@/lib/uplinks";

/** In a delete dialog: the Internet lines (#597) that go with the interface,
 *  the host, the bond or the network. Nothing when there is none; `unknown`
 *  (they couldn't be read) says so, never that there is none. */
export function LinesGoNote({ lines, unknown }: { lines: UplinkWrite[]; unknown?: boolean }) {
  const { t } = useTranslation("common");
  if (unknown) return <span className="mt-2 block text-warning">{t("uplink.goesUnknown")}</span>;
  if (!lines.length) return null;
  return (
    <span className="mt-2 block text-warning">
      {t("uplink.goes", { count: lines.length })}{" "}
      <span className="font-medium">{lines.map(uplinkLine).join("; ")}</span>
    </span>
  );
}
