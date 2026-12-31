import { isCloudKind } from "@/lib/cloud";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { MapPin, Plus, RefreshCw, Router } from "lucide-react";
import { SiteBand } from "@/components/common/SiteBand";

import { APPLIANCES_OVERVIEW_KEY, listAppliancesOverview } from "@/api/endpoints/appliances";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import type { ApplianceKind, ApplianceOverview } from "@/api/schemas";
import { useSiteAccess } from "@/auth/siteAccess";
import { ApplianceCard } from "@/components/appliances/ApplianceCard";
import { ApplianceFormModal } from "@/components/appliances/ApplianceFormModal";
import { ApplianceKindIcon, KIND_ORDER, KIND_PLURAL } from "@/components/appliances/parts";
import { EmptyState, NoMatches } from "@/components/common/EmptyState";
import { NoSiteAccess } from "@/components/common/NoSiteAccess";
import { ListSearch } from "@/components/common/ListSearch";
import { Pill } from "@/components/common/Pill";
import { eyebrow } from "@/components/common/Section";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem } from "@/components/ui/fields";
import { broadcasts } from "@/lib/appliances";
import { applianceSearchFields, matchesSearch } from "@/lib/inventorySearch";
import { useSiteScopedFilters } from "@/lib/useSiteScope";
import { usePageTitle } from "@/lib/pageTitle";

interface Filters {
  siteId: string | null;
  search: string;
  kind: ApplianceKind | null;
}
const EMPTY: Filters = { siteId: null, search: "", kind: null };
const ALL_SITES = "__all__";
const NO_ROWS: ApplianceOverview[] = [];

const byKindThenName = (a: ApplianceOverview, b: ApplianceOverview) =>
  KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** Appliances as cards, by site — routers, then switches, then APs. */
export function AppliancesPage() {
  const { t } = useTranslation(["appliances", "common"]);
  usePageTitle(t("common:entities.appliances"));
  const navigate = useNavigate();
  const { canAdd: canWrite, siteless } = useSiteAccess();
  const [filters, setFilters] = useSiteScopedFilters<Filters>(EMPTY);
  const patch = (p: Partial<Filters>) => setFilters({ ...filters, ...p });
  const [createOpen, setCreateOpen] = useState(false);

  // Host and interface renames elsewhere don't invalidate ["appliances"].
  const rowsQ = useQuery({ queryKey: APPLIANCES_OVERVIEW_KEY, queryFn: listAppliancesOverview, refetchOnMount: "always" });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  const wifisQ = useQuery({ queryKey: ["wifis"], queryFn: listWifis });
  const rows = rowsQ.data ?? NO_ROWS;
  const sites = useMemo(
    () => [...(sitesQ.data ?? [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
    [sitesQ.data]
  );

  const siteName = new Map(sites.map((s) => [s.id, s.name]));
  // The kind pills count what the scope and the search leave.
  const scoped = rows.filter(
    (a) => (!filters.siteId || a.site_id === filters.siteId) && matchesSearch(filters.search, applianceSearchFields(a, siteName.get(a.site_id)))
  );
  // A router with an integrated access point (#630) is found as both.
  const isKind = (a: ApplianceOverview, k: ApplianceKind) => a.kind === k || (k === "ap" && broadcasts(a));
  const shown = scoped.filter((a) => !filters.kind || isKind(a, filters.kind));
  const kindCount = (k: ApplianceKind) => scoped.filter((a) => isKind(a, k)).length;
  const filtered = shown.length !== rows.length;

  const groups = sites
    .map((s) => ({ site: s, items: shown.filter((a) => a.site_id === s.id).sort(byKindThenName) }))
    .filter((g) => g.items.length > 0);

  let body;
  // The cards are grouped by site: until the sites load, every group is
  // empty and the page would say "No appliances match".
  if (rowsQ.isLoading || sitesQ.isLoading) {
    body = (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  } else if (rowsQ.isError) {
    body = (
      <EmptyState
        icon={<Router size={24} />}
        title={t("list.loadError")}
        description={(rowsQ.error as Error).message}
        action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => void rowsQ.refetch() }}
      />
    );
  } else if (siteless) {
    body = <NoSiteAccess />;
  } else if (rows.length === 0) {
    body = (
      <EmptyState
        icon={<Router size={24} />}
        title={t("list.emptyTitle")}
        description={t("list.emptyBody")}
        action={canWrite ? { label: t("list.add"), icon: <Plus size={14} />, onClick: () => setCreateOpen(true) } : undefined}
      />
    );
  }

  return (
    <div className="animate-fade-in">
      <header className="flex items-center justify-between gap-3 pb-4 sm:pb-5">
        <h1 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight">
          {t("common:entities.appliances")}
          {!body && (
            <span className="font-mono text-sm font-normal tabular-nums text-default-400">
              · {filtered ? `${shown.length} / ${rows.length}` : rows.length}
            </span>
          )}
        </h1>
        <ReadOnlyTooltip show={!canWrite} whole={siteless}>
          <Button variant="primary" startContent={<Plus size={16} />} isDisabled={!canWrite} aria-label={t("list.add")} onPress={() => setCreateOpen(true)}>
            <span className="hidden sm:inline">{t("list.add")}</span>
          </Button>
        </ReadOnlyTooltip>
      </header>

      {body ?? (
        <>
          <div className="mb-5 flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
            <ListSearch value={filters.search} onChange={(search) => patch({ search })} />
            <SelectInput
              aria-label={t("list.filterSite")}
              size="sm"
              placeholder={t("list.allSites")}
              value={filters.siteId}
              onChange={(k) => patch({ siteId: k == null || k === ALL_SITES ? null : String(k) })}
              isClearable
              isDisabled={sites.length === 0}
              startContent={<MapPin size={13} className="text-default-400" />}
              className="w-full md:w-52 md:shrink-0"
            >
              {[
                <SelectItem key={ALL_SITES} id={ALL_SITES} textValue={t("list.allSites")}>
                  {t("list.allSites")}
                </SelectItem>,
                ...sites.map((s) => (
                  <SelectItem key={s.id} id={s.id} textValue={s.name}>
                    {s.name}
                  </SelectItem>
                )),
              ]}
            </SelectInput>
            <div className="-mx-4 flex min-w-0 items-center gap-1.5 overflow-x-auto px-4 md:mx-0 md:overflow-visible md:px-0">
              <span className={`shrink-0 ${eyebrow}`}>{t("list.kind")}</span>
              {/* A cloud kind only once there is one (#717). */}
              {KIND_ORDER.filter((k) => !isCloudKind(k) || rows.some((a) => a.kind === k)).map((k) => (
                <Pill key={k} on={filters.kind === k} onToggle={() => patch({ kind: filters.kind === k ? null : k })}>
                  <ApplianceKindIcon kind={k} size={13} />
                  {KIND_PLURAL[k]}
                  <span className="font-mono text-[11px] tabular-nums text-default-400">{kindCount(k)}</span>
                </Pill>
              ))}
            </div>
          </div>

          {groups.length === 0 ? (
            <NoMatches
              plural={t("list.pluralNoun")}
              hint={t("list.noMatchHint")}
              onClear={() => setFilters(EMPTY)}
              clearLabel={t("list.clearFilters")}
            />
          ) : (
            groups.map(({ site, items }) => (
              <section key={site.id} className="relative mb-6 pl-4">
                <SiteBand color={site.color} />
                <h2 className="mb-2.5 flex items-center gap-2 text-[13px] font-semibold text-default-600">
                  <MapPin size={13} aria-hidden className="text-default-400" />
                  {site.name}
                  <span className="ml-auto font-mono text-xs font-normal text-default-400">{items.length}</span>
                </h2>
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-[repeat(auto-fill,minmax(310px,1fr))]">
                  {items.map((a) => (
                    <ApplianceCard key={a.id} a={a} />
                  ))}
                </div>
              </section>
            ))
          )}
        </>
      )}

      <ApplianceFormModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        appliance={null}
        sites={sitesQ.data ?? []}
        networks={networksQ.data ?? []}
        wifis={wifisQ.data ?? []}
        defaultSiteId={filters.siteId}
        // A new appliance starts empty (#177): open its layout editor next.
        // A box gets its front panel drawn right away; a virtual one has none,
        // and an access point starts with its uplink, which is enough (#642).
        onCreated={(a) => navigate(`/appliances/${a.id}`, a.virtual || a.kind === "ap" ? undefined : { state: { editLayout: true } })}
      />
    </div>
  );
}
