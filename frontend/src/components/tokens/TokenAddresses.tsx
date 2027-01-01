import { useQuery, type UseQueryOptions } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { Trans, useTranslation } from "react-i18next";

import type { TokenAddress } from "@/api/schemas";
import { tableHead } from "@/components/common/Section";
import { dateFnsLocale } from "@/lib/dateLocale";
import { isPrivateAddress } from "@/lib/publicAddresses";
import { cn } from "@/lib/utils";

const PROXY_GUIDE = "https://github.com/amaze-labs/IPMaze/blob/main/docs/installation.md#behind-a-reverse-proxy";

const ago = (at: string) => formatDistanceToNow(new Date(at), { addSuffix: true, locale: dateFnsLocale() });

export type AddressesQuery = UseQueryOptions<TokenAddress[]>;

/** The addresses a token was used from (#688), the last one first. */
export function TokenAddresses({ query }: { query: AddressesQuery }) {
  const { t } = useTranslation("tokenLimits");
  const { data, isError } = useQuery(query);
  if (isError) return <p className="mt-2 text-danger">{t("usage.loadFailed")}</p>;
  if (!data) return <p className="mt-2 italic">{t("usage.loading")}</p>;
  if (data.length === 0) return <p className="mt-2">{t("usage.none")}</p>;
  const cell = "py-1.5 pr-4 align-top";
  return (
    <div className="mt-2 space-y-2 rounded-xl border border-foreground/[0.06] bg-foreground/[0.02] px-3 py-2">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr>
              {(["address", "inIpmaze", "first", "lastSeen"] as const).map((k) => (
                <th key={k} scope="col" className={cn(tableHead, cell, "whitespace-nowrap")}>{t(`usage.${k}`)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((a) => (
              <tr key={a.ip} className="border-t border-foreground/[0.06]">
                <td className={cn(cell, "whitespace-nowrap font-mono text-foreground")}>{a.ip}</td>
                <td className={cell}>
                  {a.matches.length > 0 ? (
                    <span className="text-foreground">{a.matches.map((m) => m.name).join(", ")}</span>
                  ) : (
                    <span className="text-warning">{t("usage.notRecorded")}</span>
                  )}
                </td>
                <td className={cn(cell, "whitespace-nowrap")}>{format(new Date(a.first_seen_at), "PPp", { locale: dateFnsLocale() })}</td>
                <td className={cn(cell, "whitespace-nowrap")}>{ago(a.last_seen_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* A public address is not a proxy next to the app: nothing to set. */}
      {data.length === 1 && isPrivateAddress(data[0].ip) && (
        <p className="leading-relaxed">
          <Trans
            t={t}
            i18nKey="usage.proxy"
            components={{
              code: <code className="font-mono" />,
              anchor: <a href={PROXY_GUIDE} target="_blank" rel="noreferrer" className="text-primary hover:underline" />,
            }}
          />
        </p>
      )}
    </div>
  );
}
