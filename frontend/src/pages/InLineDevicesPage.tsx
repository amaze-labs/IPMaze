import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { GitCommitHorizontal, MapPin, Plus, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { IN_LINE_OVERVIEW_KEY, listInLineOverview } from "@/api/endpoints/inLineDevices";
import { listSites } from "@/api/endpoints/sites";
import { IN_LINE_KINDS, type InLineKind, type InLineOverview } from "@/api/schemas";
import { useSiteAccess } from "@/auth/siteAccess";
import { EmptyState, NoMatches } from "@/components/common/EmptyState";
import { ListSearch } from "@/components/common/ListSearch";
import { NoSiteAccess } from "@/components/common/NoSiteAccess";
import { Pill } from "@/components/common/Pill";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { eyebrow } from "@/components/common/Section";
import { SiteBand } from "@/components/common/SiteBand";
import { InLineCard } from "@/components/inLine/InLineCard";
import { InLineFormModal } from "@/components/inLine/InLineFormModal";
import { InLineKindIcon, inLineKinds } from "@/components/inLine/parts";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem } from "@/components/ui/fields";
import { inLineSearchFields } from "@/lib/inLine";
import { matchesSearch } from "@/lib/inventorySearch";
import { usePageTitle } from "@/lib/pageTitle";
import { useSiteScopedFilters } from "@/lib/useSiteScope";

interface Filters {
  siteId: string | null;
  search: string;
  kind: InLineKind | null;
}
const EMPTY: Filters = { siteId: null, search: "", kind: null };
const ALL_SITES = "__all__";
const NO_ROWS: InLineOverview[] = [];

const byKindThenName = (a: InLineOverview, b: InLineOverview) =>
  IN_LINE_KINDS.indexOf(a.kind) - IN_LINE_KINDS.indexOf(b.kind) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** What cables and Internet lines pass through (#749), as cards, by site. */
export function InLineDevicesPage() {
  const { t } = useTranslation(["inLine", "common"]);
  usePageTitle(t("title"));
  const navigate = useNavigate();
  const { canAdd: canWrite, siteless } = useSiteAccess();
  const [filters, setFilters] = useSiteScopedFilters<Filters>(EMPTY);
  const patch = (p: Partial<Filters>) => setFilters({ ...filters, ...p });
  const [createOpen, setCreateOpen] = useState(false);

  // What is cabled or renamed elsewhere doesn't invalidate it.
  const rowsQ = useQuery({ queryKey: IN_LINE_OVERVIEW_KEY, queryFn: listInLineOverview, refetchOnMount: "always" });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const rows = rowsQ.data ?? NO_ROWS;
  const sites = useMemo(
    () => [...(sitesQ.data ?? [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
    [sitesQ.data]
  );
  const siteName = new Map(sites.map((s) => [s.id, s.name]));
  // The kind pills count what the site and the search leave.
  const scoped = rows.filter(
    (d) => (!filters.siteId || d.site_id === filters.siteId) && matchesSearch(filters.search, inLineSearchFields(d, siteName.get(d.site_id)))
  );
  const shown = scoped.filter((d) => !filters.kind || d.kind === filters.kind);
  const groups = sites
    .map((s) => ({ site: s, items: shown.filter((d) => d.site_id === s.id).sort(byKindThenName) }))
    .filter((g) => g.items.length > 0);

  let body;
  if (rowsQ.isLoading || sitesQ.isLoading) {
    body = (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  } else if (rowsQ.isError) {
    body = (
      <EmptyState
        icon={<GitCommitHorizontal size={24} />}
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
        icon={<GitCommitHorizontal size={24} />}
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
          {t("title")}
          {!body && (
            <span className="font-mono text-sm font-normal tabular-nums text-default-400">
              · {shown.length !== rows.length ? `${shown.length} / ${rows.length}` : rows.length}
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
            <ListSearch value={filters.search} onChange={(search) => patch({ search })} placeholder={t("list.searchPlaceholder")} />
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
            <div className="-mx-4 flex min-w-0 items-center gap-1.5 overflow-x-auto px-4 md:mx-0 md:flex-wrap md:overflow-visible md:px-0">
              <span className={`shrink-0 ${eyebrow}`}>{t("list.kind")}</span>
              {IN_LINE_KINDS.filter((k) => rows.some((d) => d.kind === k)).map((k) => (
                <Pill key={k} on={filters.kind === k} onToggle={() => patch({ kind: filters.kind === k ? null : k })}>
                  <InLineKindIcon kind={k} size={13} />
                  {inLineKinds(k)}
                  <span className="font-mono text-[11px] tabular-nums text-default-400">{scoped.filter((d) => d.kind === k).length}</span>
                </Pill>
              ))}
            </div>
          </div>

          {groups.length === 0 ? (
            <NoMatches plural={t("list.pluralNoun")} hint={t("list.noMatchHint")} onClear={() => setFilters(EMPTY)} clearLabel={t("list.clearFilters")} />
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
                  {items.map((d) => (
                    <InLineCard key={d.id} d={d} />
                  ))}
                </div>
              </section>
            ))
          )}
        </>
      )}

      <InLineFormModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        device={null}
        sites={sites}
        defaultSiteId={filters.siteId}
        onCreated={(d) => navigate(`/in-line-devices/${d.id}`)}
      />
    </div>
  );
}
