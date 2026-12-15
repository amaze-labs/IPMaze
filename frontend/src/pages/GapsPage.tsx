/**
 * `/gaps` (#241): what the inventory records only halfway, one section per
 * check, each entry linking to the page that completes it. No sidebar item:
 * the Home links here while there is something to list.
 *
 * Neutral on purpose: an incomplete record is not a failure, so no danger
 * colour, and a check with nothing to report is not drawn.
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Spinner } from "@heroui/react";
import { CircleCheck, RefreshCw, Router, Server, Wifi, type LucideIcon } from "lucide-react";

import { APPLIANCES_OVERVIEW_KEY, listAppliancesOverview } from "@/api/endpoints/appliances";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { listSites } from "@/api/endpoints/sites";
import { WIFIS_OVERVIEW_KEY, listWifis, listWifisOverview } from "@/api/endpoints/wifis";
import { EmptyState } from "@/components/common/EmptyState";
import { Section } from "@/components/common/Section";
import { cloudSiteIds, computeGaps, gapObjects, type GapCheck } from "@/lib/gaps";
import { usePageTitle } from "@/lib/pageTitle";

/** Past this many entries a check shows the first ones and a "Show all". */
const FOLD = 8;

const MONO_DETAIL = new Set(["shared-mac", "static-no-ip"]);
const KIND_ICON: Record<GapCheck["kind"], LucideIcon> = { host: Server, appliance: Router, wifi: Wifi };

export function GapsPage() {
  const { t } = useTranslation(["gaps", "common"]);
  usePageTitle(t("common:entities.gaps"));
  // The same queries (and keys) as the pages the entries open.
  const hostsQ = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  const appliancesQ = useQuery({ queryKey: APPLIANCES_OVERVIEW_KEY, queryFn: listAppliancesOverview, refetchOnMount: "always" });
  const wifisQ = useQuery({ queryKey: ["wifis"], queryFn: listWifis });
  const wifiOverviewQ = useQuery({ queryKey: WIFIS_OVERVIEW_KEY, queryFn: listWifisOverview, refetchOnMount: "always" });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const queries = [hostsQ, appliancesQ, wifisQ, wifiOverviewQ, sitesQ];
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set());

  const checks = useMemo(
    () =>
      hostsQ.data && appliancesQ.data && wifisQ.data && wifiOverviewQ.data
        ? computeGaps(hostsQ.data, appliancesQ.data, wifisQ.data, wifiOverviewQ.data, cloudSiteIds(sitesQ.data))
        : null,
    [hostsQ.data, appliancesQ.data, wifisQ.data, wifiOverviewQ.data, sitesQ.data]
  );

  if (queries.some((q) => q.isLoading)) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (!checks) {
    const failed = queries.find((q) => q.isError);
    return (
      <EmptyState
        icon={<RefreshCw size={22} />}
        title={t("page.loadError")}
        description={(failed?.error as Error | undefined)?.message}
        action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => queries.forEach((q) => q.isError && q.refetch()) }}
      />
    );
  }

  const open = checks.filter((c) => c.items.length > 0);
  const objects = gapObjects(checks);

  return (
    <div className="flex animate-fade-in flex-col gap-4">
      <div>
        <h1 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight">
          {t("common:entities.gaps")}
          <span className="font-mono text-sm font-normal tabular-nums text-default-400">{objects}</span>
        </h1>
        <p className="mt-1 text-sm text-default-400">
          {t("page.intro")}
        </p>
      </div>

      {open.length === 0 ? (
        <EmptyState
          icon={<CircleCheck size={22} />}
          title={t("page.emptyTitle")}
          description={t("page.emptyDescription")}
        />
      ) : (
        open.map((c) => {
          const Icon = KIND_ICON[c.kind];
          const folded = c.items.length > FOLD && !unfolded.has(c.id);
          return (
            <Section key={c.id} title={c.title} right={<span className="whitespace-nowrap">{c.count(c.items.length)}</span>}>
              <p className="-mt-1 mb-3 text-[13px] text-default-400">{c.why}</p>
              <ul className="overflow-hidden rounded-2xl border border-foreground/[0.06]">
                {(folded ? c.items.slice(0, FOLD) : c.items).map((i) => (
                  <li
                    key={i.key}
                    className="flex min-h-[40px] flex-wrap items-center gap-x-3 gap-y-1 border-t border-foreground/[0.06] px-3.5 py-2 text-[13px] first:border-t-0"
                  >
                    <Icon size={14} className="shrink-0 text-default-400" aria-hidden />
                    <Link to={i.href} className="min-w-0 truncate font-mono hover:text-link">
                      {i.name}
                    </Link>
                    {i.also?.map((a) => (
                      <Link key={a.href} to={a.href} className="min-w-0 truncate font-mono hover:text-link">
                        <span className="text-default-400">· </span>
                        {a.name}
                      </Link>
                    ))}
                    {/* A MAC or interface names are identifiers; the rest is prose. */}
                    <span className={`ml-auto text-xs text-default-400 ${MONO_DETAIL.has(c.id) ? "font-mono" : ""}`}>{i.detail}</span>
                  </li>
                ))}
              </ul>
              {folded && (
                <button
                  type="button"
                  onClick={() => setUnfolded((u) => new Set(u).add(c.id))}
                  className="mt-2 text-xs font-medium text-link hover:underline"
                >
                  {t("page.showAll", { n: c.items.length })}
                </button>
              )}
            </Section>
          );
        })
      )}
    </div>
  );
}
