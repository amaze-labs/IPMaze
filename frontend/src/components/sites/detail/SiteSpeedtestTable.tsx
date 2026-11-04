import { format } from "date-fns";

import { dateFnsLocale } from "@/lib/dateLocale";
import { useTranslation } from "react-i18next";

import type { SiteSpeedtest } from "@/api/schemas";
import { tableHead } from "@/components/common/Section";

const th = `sticky top-0 text-left px-2 sm:px-2.5 py-2 whitespace-nowrap bg-content2 border-b border-foreground/[0.06] ${tableHead}`;
const td = "px-2 sm:px-2.5 py-1.5 whitespace-nowrap font-mono tabular-nums border-b border-foreground/[0.04]";

/** The bandwidth section's table view: every run, newest first (the API's
 *  order), in a scroll box so 30 days of hourly runs don't push the rest
 *  of the page down. Speeds are the raw Mbit/s the agent reported, one
 *  decimal, with the unit in the column headers (never switched to Gbit/s:
 *  a column of exact figures is what the table is for). */
export function SiteSpeedtestTable({ history }: { history: SiteSpeedtest[] }) {
  const { t } = useTranslation("sites");
  return (
    <div className="max-h-[320px] overflow-auto rounded-2xl border border-foreground/[0.06] bg-content1">
      <table className="w-full border-separate border-spacing-0 text-xs">
        <thead>
          <tr>
            <th className={th}>{t("tiles.measured")}</th>
            <th className={`${th} text-right`}>{t("bandwidth.table.download")}</th>
            <th className={`${th} text-right`}>{t("bandwidth.table.upload")}</th>
            <th className={`${th} text-right`}>{t("tiles.ping")}</th>
          </tr>
        </thead>
        <tbody>
          {history.map((s) => (
            <tr key={s.id}>
              <td className={`${td} text-default-500`}>{format(new Date(s.measured_at), "d MMM HH:mm", { locale: dateFnsLocale() })}</td>
              <td className={`${td} text-right text-foreground`}>{s.download_mbps.toFixed(1)}</td>
              <td className={`${td} text-right text-foreground`}>{s.upload_mbps.toFixed(1)}</td>
              <td className={`${td} text-right text-default-500`}>{s.ping_ms == null ? "—" : t("format.ping", { ms: Math.round(s.ping_ms) })}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
