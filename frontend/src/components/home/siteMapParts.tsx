/**
 * The boxes drawn over both of the Home's drawings of the sites — the map and
 * the logical view (#572): the summary card and the legend. No Leaflet here.
 */
import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";

import { eyebrow } from "@/components/common/Section";
import { nameOf, type MapLink, type MapSite } from "@/lib/homeSites";
import { cn } from "@/lib/utils";

export const VPN_LABEL =
  "absolute -translate-x-1/2 -translate-y-1/2 cursor-default whitespace-nowrap rounded-md border border-foreground/10 bg-content1/90 px-1.5 py-0.5 text-[10.5px] text-default-500";

/** `A · B · C · +N` past three. */
function namesLine(names: string[]): string {
  return names.length <= 3 ? names.join(" · ") : `${names.slice(0, 3).join(" · ")} · +${names.length - 3}`;
}

/** Every site, placed or not: the busiest named first, then the totals. */
export function SitesSummary({
  sites,
  vpns,
  hosts,
  children,
  ref,
}: {
  sites: MapSite[];
  vpns: MapLink[];
  hosts: number | null;
  children?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}) {
  const { t } = useTranslation(["home", "common"]);
  const names = [...sites].sort((a, b) => (b.hosts ?? 0) - (a.hosts ?? 0)).map(nameOf);
  return (
    // On a phone (#523) only the names: the counts line repeats the counters
    // right above, and the full card hid a third of the map.
    <div ref={ref} className="absolute left-3 top-3 z-[3] max-w-[min(260px,calc(100%-4rem))] rounded-2xl border border-foreground/[0.08] bg-content1/90 px-3.5 py-2.5 shadow-md backdrop-blur max-sm:left-2 max-sm:top-2 max-sm:rounded-xl max-sm:px-2.5 max-sm:py-1.5">
      <p className={cn(eyebrow, "max-sm:hidden")}>{t("map.yourNetwork")}</p>
      <p className="mt-1 truncate text-sm font-semibold max-sm:mt-0 max-sm:text-xs" title={names.join(" · ")}>
        {namesLine(names)}
      </p>
      <p className="mt-0.5 text-xs text-default-400 max-sm:hidden">
        {t("common:counts.sites", { count: sites.length })} · {t("counters.siteVpns", { count: vpns.length })}
        {hosts != null && <> · {t("common:counts.hosts", { count: hosts })}</>}
      </p>
      {children}
    </div>
  );
}

/** Solid = site VPN, dashed = overlay; only the kinds there are. */
export function LinksLegend({
  vpns,
  overlays,
  className,
  ref,
}: {
  vpns: boolean;
  overlays: boolean;
  className: string;
  ref?: Ref<HTMLDivElement>;
}) {
  const { t } = useTranslation("home");
  if (!vpns && !overlays) return null;
  return (
    <div ref={ref} className={cn("absolute left-3 z-[3] flex gap-3 rounded-lg bg-content1/90 px-2.5 py-1.5 text-[11px] text-default-500 shadow-sm", className)}>
      {vpns && (
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="w-5 border-t-2 border-default-500" /> {t("map.legendVpn")}
        </span>
      )}
      {overlays && (
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="w-5 border-t-2 border-dashed border-default-500" /> {t("map.legendOverlay")}
        </span>
      )}
    </div>
  );
}
