import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Spinner } from "@heroui/react";
import { Network as NetworkIcon, Plus, RefreshCw, Router, Wifi as WifiIcon } from "lucide-react";

import { WIFIS_OVERVIEW_KEY, listWifis, listWifisOverview } from "@/api/endpoints/wifis";
import { listSites } from "@/api/endpoints/sites";
import type { Site, WifiOverview } from "@/api/schemas";
import { useOpenWifis, type OpenWifi } from "@/auth/WifiVaultContext";
import { WifiVaultBar } from "@/components/wifis/WifiVaultBar";
import { useSiteAccess } from "@/auth/siteAccess";
import { EmptyState, NoMatches } from "@/components/common/EmptyState";
import { NoSiteAccess } from "@/components/common/NoSiteAccess";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { WifiCard } from "@/components/wifis/WifiCard";
import { WifiFormModal } from "@/components/wifis/WifiFormModal";
import { WifiJoinSheet } from "@/components/wifis/WifiJoinSheet";
import {
  WIFI_SORTS,
  WifisToolbar,
  emptyWifiFilters,
  type WifiFilters,
  type WifiSort,
} from "@/components/wifis/WifisToolbar";
import { usePersistedChoice } from "@/lib/usePersistedChoice";
import { useSiteScopedFilters } from "@/lib/useSiteScope";
import { SECURITY_RANK, bandNumber, parseBands, securityGroup, type SecurityGroup } from "@/lib/wifi";
import { usePageTitle } from "@/lib/pageTitle";

const NO_WIFIS: OpenWifi[] = [];
const NO_OVERVIEW: WifiOverview[] = [];
const NO_SITES: Site[] = [];
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });

export function WifisPage() {
  const { t } = useTranslation(["wifis", "common"]);
  usePageTitle(t("common:entities.wifi"));
  const { canAdd: canWrite, canChange, siteless } = useSiteAccess();
  const [filters, setFilters] = useSiteScopedFilters<WifiFilters>(emptyWifiFilters);
  const patch = (p: Partial<WifiFilters>) => setFilters({ ...filters, ...p });
  const [sort, setSort] = usePersistedChoice<WifiSort>("ipmaze.wifis.sort", WIFI_SORTS, "name");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<OpenWifi | null>(null);
  const [joining, setJoining] = useState<OpenWifi | null>(null);

  const wifisQuery = useQuery({ queryKey: ["wifis"], queryFn: listWifis });
  // The overview also moves when a network or an AP changes elsewhere;
  // those writes don't invalidate ["wifis"], so arriving on the page always
  // asks again.
  const overviewQuery = useQuery({ queryKey: WIFIS_OVERVIEW_KEY, queryFn: listWifisOverview, refetchOnMount: "always" });
  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });
  // Decrypted when the scope is unlocked (#351), `sealed` otherwise.
  const wifis = useOpenWifis(wifisQuery.data) ?? NO_WIFIS;
  const overview = overviewQuery.data ?? NO_OVERVIEW;
  const sites = sitesQuery.data ?? NO_SITES;

  const overviewById = useMemo(() => new Map(overview.map((o) => [o.wifi_id, o])), [overview]);

  // The site picker lists the sites some Wi-Fi reaches.
  const reachedSites = useMemo(() => {
    const reached = new Set(overview.flatMap((o) => o.sites.map((s) => s.site_id)));
    return sites.filter((s) => reached.has(s.id)).sort((a, b) => byName(a.name, b.name));
  }, [overview, sites]);

  const securityCounts = useMemo(() => {
    const c: Record<SecurityGroup, number> = { enterprise: 0, wpa3: 0, wpa2: 0, legacy: 0, open: 0 };
    for (const w of wifis) c[securityGroup(w.security)] += 1;
    return c;
  }, [wifis]);

  const shown = useMemo(() => {
    const rows = wifis.filter((w) => {
      const o = overviewById.get(w.id);
      if (filters.security && securityGroup(w.security) !== filters.security) return false;
      if (filters.band && !parseBands(w.band).some((b) => bandNumber(b) === filters.band)) return false;
      if (filters.siteId && !o?.sites.some((s) => s.site_id === filters.siteId)) return false;
      return true;
    });
    return rows.sort((a, b) => {
      if (sort === "security") {
        const d = SECURITY_RANK[securityGroup(a.security)] - SECURITY_RANK[securityGroup(b.security)];
        if (d) return d;
      }
      return byName(a.ssid, b.ssid);
    });
  }, [wifis, overviewById, filters, sort]);

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };
  const openEdit = (wifi: OpenWifi) => {
    setEditing(wifi);
    setFormOpen(true);
  };

  const pillsSet = filters.siteId !== null || filters.security !== null || filters.band !== null;
  const filtered = pillsSet;

  let body;
  if (wifisQuery.isLoading || overviewQuery.isLoading) {
    body = (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  } else if (wifisQuery.isError) {
    body = (
      <EmptyState
        icon={<WifiIcon size={24} />}
        title={t("list.loadError")}
        description={(wifisQuery.error as Error).message}
        action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => void wifisQuery.refetch() }}
      />
    );
  } else if (siteless) {
    body = <NoSiteAccess />;
  } else if (wifis.length === 0) {
    body = (
      <EmptyState
        icon={<WifiIcon size={24} />}
        title={t("form.noWifisYet")}
        description={t("list.emptyBody")}
        action={canWrite ? { label: t("list.add"), icon: <Plus size={14} />, onClick: openCreate } : undefined}
      />
    );
  }

  return (
    <div className="animate-fade-in">
      <header className="flex items-center justify-between gap-3 pb-4 sm:pb-5">
        <h1 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight">
          {t("common:entities.wifi")}
          {!body && (
            <span className="font-mono text-sm font-normal tabular-nums text-default-400">
              · {filtered ? `${shown.length} / ${wifis.length}` : wifis.length}
            </span>
          )}
        </h1>
        <div className="flex items-center gap-2">
        <WifiVaultBar />
        <ReadOnlyTooltip show={!canWrite} whole={siteless}>
          <Button
            variant="primary"
            startContent={<Plus size={16} />}
            isDisabled={!canWrite}
            aria-label={t("list.add")}
            onPress={openCreate}
          >
            <span className="max-sm:hidden">{t("list.add")}</span>
          </Button>
        </ReadOnlyTooltip>
        </div>
      </header>

      {body ?? (
        <>
          <WifisToolbar
            filters={filters}
            onPatch={patch}
            sort={sort}
            onSort={setSort}
            sites={reachedSites}
            securityCounts={securityCounts}
          />
          {overviewQuery.isError && (
            <p className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-default-400">
              <span>{t("list.overviewError")}</span>
              <button type="button" onClick={() => overviewQuery.refetch()} className="text-link hover:underline">
                {t("common:actions.retry")}
              </button>
            </p>
          )}
          {shown.length === 0 ? (
            <NoMatches
              plural={t("list.pluralNoun")}
              hint={t("list.noMatchHint")}
              onClear={() => setFilters(emptyWifiFilters)}
              clearLabel={t("list.clearFilters")}
            />
          ) : (
            <>
              <div className="@container">
                <div className="grid grid-cols-1 gap-3.5 @2xl:grid-cols-2 @5xl:grid-cols-3">
                  {shown.map((w) => (
                    <WifiCard
                      key={w.id}
                      wifi={w}
                      overview={overviewById.get(w.id)}
                      canWrite={canChange(w.id)}
                      onJoin={setJoining}
                      onEdit={openEdit}
                    />
                  ))}
                </div>
              </div>
              <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[11px] text-default-400">
                <span className="inline-flex items-center gap-1.5">
                  <Router size={12} aria-hidden /> {t("list.legendAp")}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <NetworkIcon size={12} aria-hidden /> {t("list.legendNetwork")}
                </span>
              </p>
            </>
          )}
        </>
      )}

      <WifiJoinSheet wifi={joining} onClose={() => setJoining(null)} />
      <WifiFormModal isOpen={formOpen} onClose={() => setFormOpen(false)} wifi={editing} />
    </div>
  );
}
