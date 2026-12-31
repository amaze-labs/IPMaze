import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { MapPin, Plus, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { SITES_OVERVIEW_KEY, listSites, listSitesOverview } from "@/api/endpoints/sites";
import type { Site, SiteOverview } from "@/api/schemas";
import { useSiteAccess } from "@/auth/siteAccess";
import { EmptyState } from "@/components/common/EmptyState";
import { NoSiteAccess } from "@/components/common/NoSiteAccess";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { SiteCard, type SitePeer } from "@/components/sites/SiteCard";
import { SiteFormModal } from "@/components/sites/SiteFormModal";
import { SITE_SORTS, SitesToolbar, type SiteSort } from "@/components/sites/SitesToolbar";
import { Button } from "@/components/ui/Button";
import { useNow } from "@/lib/useNow";
import { usePersistedChoice } from "@/lib/usePersistedChoice";
import { usePageTitle } from "@/lib/pageTitle";
import { locale } from "@/i18n";

const NO_SITES: Site[] = [];
const NO_OVERVIEW: SiteOverview[] = [];
const byName = (a: Site, b: Site) => a.name.localeCompare(b.name, locale(), { sensitivity: "base" });

/** Peer sites of each site, from its VPNs and its overlay routes. */
function peersBySite(overview: SiteOverview[], sites: Map<string, Site>): Map<string, SitePeer[]> {
  const out = new Map<string, SitePeer[]>();
  for (const o of overview) {
    const kinds = new Map<string, string[]>();
    const add = (peerId: string | null, kind: string) => {
      if (!peerId || peerId === o.site_id || !sites.has(peerId)) return;
      const k = kinds.get(peerId) ?? [];
      if (!k.includes(kind)) k.push(kind);
      kinds.set(peerId, k);
    };
    for (const v of o.vpns) add(v.peer_site_id, "VPN");
    for (const r of o.overlay_routes) for (const p of r.peer_site_ids) add(p, r.overlay_name);
    out.set(
      o.site_id,
      [...kinds.entries()]
        .map(([id, k]) => ({ site: sites.get(id)!, kinds: k }))
        .sort((a, b) => byName(a.site, b.site))
    );
  }
  return out;
}

const NO_PEERS: SitePeer[] = [];

export function SitesPage() {
  const { t } = useTranslation(["sites", "common"]);
  usePageTitle(t("common:entities.sites"));
  const { canWriteAll: canWrite, siteless } = useSiteAccess();
  const now = useNow();

  const [createOpen, setCreateOpen] = useState(false);
  const [storedSort, setSort] = usePersistedChoice<SiteSort>("ipmaze.sites.sort", SITE_SORTS, "name");

  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const overviewQuery = useQuery({ queryKey: SITES_OVERVIEW_KEY, queryFn: listSitesOverview });
  const sites = sitesQuery.data ?? NO_SITES;
  const overview = overviewQuery.data ?? NO_OVERVIEW;

  const sitesById = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const overviewById = useMemo(() => new Map(overview.map((o) => [o.site_id, o])), [overview]);
  const peers = useMemo(() => peersBySite(overview, sitesById), [overview, sitesById]);

  // Speedtest data comes only from the agent (#190): "Last speedtest" is
  // offered only when some site has one, and a stored choice of it reads as
  // Name meanwhile (kept, not overwritten: it comes back with the data).
  const withSpeedtest = useMemo(() => sites.some((s) => s.latest_speedtest), [sites]);
  const sort: SiteSort = storedSort === "seen" && !withSpeedtest ? "name" : storedSort;

  const shown = useMemo(() => {
    const list = [...sites];
    const pct = (s: Site) => {
      const o = overviewById.get(s.id);
      return o && o.usable > 0 ? o.allocated / o.usable : -1;
    };
    const seen = (s: Site) => {
      const t = s.latest_speedtest ? Date.parse(s.latest_speedtest.measured_at) : NaN;
      return Number.isNaN(t) ? -Infinity : t;
    };
    const cmp: Record<SiteSort, (a: Site, b: Site) => number> = {
      name: byName,
      // Fullest first; a full network outranks a percentage.
      utilization: (a, b) =>
        (overviewById.get(b.id)?.networks_full ?? 0) - (overviewById.get(a.id)?.networks_full ?? 0) ||
        pct(b) - pct(a) ||
        byName(a, b),
      // Most recently reported first; never-reported last.
      seen: (a, b) => seen(b) - seen(a) || byName(a, b),
    };
    return list.sort(cmp[sort]);
  }, [sites, sort, overviewById]);

  let body;
  if (sitesQuery.isLoading || overviewQuery.isLoading) {
    body = (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  } else if (sitesQuery.isError) {
    body = (
      <EmptyState
        icon={<MapPin size={24} />}
        title={t("page.loadError")}
        description={(sitesQuery.error as Error).message}
        action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => sitesQuery.refetch() }}
      />
    );
  } else if (siteless) {
    body = <NoSiteAccess />;
  } else if (sites.length === 0) {
    body = (
      <EmptyState
        icon={<MapPin size={24} />}
        title={t("page.emptyTitle")}
        description={t("page.emptyDescription")}
        action={canWrite ? { label: t("page.add"), icon: <Plus size={14} />, onClick: () => setCreateOpen(true) } : undefined}
      />
    );
  }

  const count = String(sites.length);

  return (
    <div className="animate-fade-in">
      <header className="flex items-center justify-between gap-3 pb-4 sm:pb-5">
        <h1 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight">
          {t("common:entities.sites")}
          {!body && <span className="font-mono text-sm font-normal tabular-nums text-default-400">· {count}</span>}
        </h1>
        <ReadOnlyTooltip show={!canWrite} whole>
          <Button
            variant="primary"
            startContent={<Plus size={16} />}
            isDisabled={!canWrite}
            aria-label={t("page.add")}
            onPress={() => setCreateOpen(true)}
          >
            <span className="max-sm:hidden">{t("page.add")}</span>
          </Button>
        </ReadOnlyTooltip>
      </header>

      {body ?? (
        <>
          <SitesToolbar sort={sort} onSort={setSort} withSpeedtest={withSpeedtest} />
          {overviewQuery.isError && (
            <p className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-default-400">
              <span>{t("page.overviewError")}</span>
              <button type="button" onClick={() => overviewQuery.refetch()} className="text-link hover:underline">
                {t("common:actions.retry")}
              </button>
            </p>
          )}
          <div className="@container">
            <div className="grid grid-cols-1 gap-3.5 @2xl:grid-cols-2 @5xl:grid-cols-3">
              {shown.map((site) => (
                <SiteCard
                  key={site.id}
                  site={site}
                  overview={overviewById.get(site.id)}
                  peers={peers.get(site.id) ?? NO_PEERS}
                  now={now}
                />
              ))}
            </div>
          </div>
        </>
      )}

      <SiteFormModal isOpen={createOpen} onClose={() => setCreateOpen(false)} site={null} />
    </div>
  );
}
