import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { FilterX, MapPin, Plus, RefreshCw, Router, Search } from "lucide-react";

import { APPLIANCES_OVERVIEW_KEY, listAppliancesOverview } from "@/api/endpoints/appliances";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import type { ApplianceKind, ApplianceOverview } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { ApplianceCard } from "@/components/appliances/ApplianceCard";
import { ApplianceFormModal } from "@/components/appliances/ApplianceFormModal";
import { ApplianceKindIcon, KIND_ORDER, KIND_PLURAL } from "@/components/appliances/parts";
import { EmptyState } from "@/components/common/EmptyState";
import { Pill, pillGroupLabel } from "@/components/common/Pill";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput } from "@/components/ui/fields";
import { useSiteScopedFilters } from "@/lib/useSiteScope";

interface Filters {
  search: string;
  siteId: string | null;
  kind: ApplianceKind | null;
}
const EMPTY: Filters = { search: "", siteId: null, kind: null };
const ALL_SITES = "__all__";
const NO_ROWS: ApplianceOverview[] = [];

const byKindThenName = (a: ApplianceOverview, b: ApplianceOverview) =>
  KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** Appliances as cards, by site — routers, then switches, then APs. */
export function AppliancesPage() {
  const navigate = useNavigate();
  const { canWrite } = useTenant();
  const searchRef = useRef<HTMLInputElement>(null);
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

  const query = filters.search.trim().toLowerCase();
  const textMatch = (a: ApplianceOverview) =>
    !query ||
    [a.name, a.model, a.management_ip, a.description, ...a.ports.flatMap((p) => [p.label, p.peer?.hostname, p.peer?.appliance_name])]
      .filter(Boolean)
      .join("\n")
      .toLowerCase()
      .includes(query);
  const scoped = rows.filter((a) => (!filters.siteId || a.site_id === filters.siteId) && textMatch(a));
  const shown = scoped.filter((a) => !filters.kind || a.kind === filters.kind);
  const kindCount = (k: ApplianceKind) => scoped.filter((a) => a.kind === k).length;
  const filtered = shown.length !== rows.length;

  const groups = sites
    .map((s) => ({ site: s, items: shown.filter((a) => a.site_id === s.id).sort(byKindThenName) }))
    .filter((g) => g.items.length > 0);

  // "/" focuses the search, Esc clears it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el?.closest('[role="dialog"], [role="alertdialog"]')) return;
      const typing =
        el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement | null)?.isContentEditable;
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // Capture phase + stop: the app-wide "/" palette must not open too.
        e.preventDefault();
        e.stopPropagation();
        searchRef.current?.focus();
      } else if (e.key === "Escape" && el === searchRef.current) {
        setFilters({ ...filters, search: "" });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [filters, setFilters]);

  let body;
  if (rowsQ.isLoading) {
    body = (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  } else if (rowsQ.isError) {
    body = (
      <EmptyState
        icon={<Router size={24} />}
        title="Couldn't load the appliances"
        description={(rowsQ.error as Error).message}
        action={{ label: "Retry", icon: <RefreshCw size={14} />, onClick: () => void rowsQ.refetch() }}
      />
    );
  } else if (rows.length === 0) {
    body = (
      <EmptyState
        icon={<Router size={24} />}
        title="No appliances yet"
        description="Routers, switches and access points, with their ports and what is cabled to them."
        action={canWrite ? { label: "Add appliance", icon: <Plus size={14} />, onClick: () => setCreateOpen(true) } : undefined}
      />
    );
  }

  return (
    <div className="animate-fade-in">
      <header className="flex items-center justify-between gap-3 pb-4 sm:pb-5">
        <h1 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight">
          Appliances
          {!body && (
            <span className="font-mono text-sm font-normal tabular-nums text-default-400">
              · {filtered ? `${shown.length} / ${rows.length}` : rows.length}
            </span>
          )}
        </h1>
        <ReadOnlyTooltip show={!canWrite}>
          <Button variant="primary" startContent={<Plus size={16} />} isDisabled={!canWrite} aria-label="Add appliance" onPress={() => setCreateOpen(true)}>
            <span className="hidden sm:inline">Add appliance</span>
          </Button>
        </ReadOnlyTooltip>
      </header>

      {body ?? (
        <>
          <div className="mb-5 flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
            <TextInput
              ref={searchRef}
              aria-label="Search appliances"
              placeholder="Name, model, IP or what is plugged in"
              value={filters.search}
              onValueChange={(search) => patch({ search })}
              isClearable
              startContent={<Search size={16} />}
              endContent={
                filters.search ? undefined : (
                  <kbd className="hidden rounded-small border border-foreground/[0.1] px-1.5 font-mono text-[11px] text-default-400 md:inline">/</kbd>
                )
              }
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="w-full min-w-0 md:w-auto md:min-w-[260px] md:flex-1"
            />
            <SelectInput
              aria-label="Filter by site"
              size="sm"
              placeholder="All sites"
              value={filters.siteId}
              onChange={(k) => patch({ siteId: k == null || k === ALL_SITES ? null : String(k) })}
              isClearable
              isDisabled={sites.length === 0}
              startContent={<MapPin size={13} className="text-default-400" />}
              className="w-full md:w-52 md:shrink-0"
            >
              {[
                <SelectItem key={ALL_SITES} id={ALL_SITES} textValue="All sites">
                  All sites
                </SelectItem>,
                ...sites.map((s) => (
                  <SelectItem key={s.id} id={s.id} textValue={s.name}>
                    {s.name}
                  </SelectItem>
                )),
              ]}
            </SelectInput>
            <div className="-mx-4 flex min-w-0 items-center gap-1.5 overflow-x-auto px-4 md:mx-0 md:overflow-visible md:px-0">
              <span className={pillGroupLabel}>Kind</span>
              {KIND_ORDER.map((k) => (
                <Pill key={k} on={filters.kind === k} onToggle={() => patch({ kind: filters.kind === k ? null : k })}>
                  <ApplianceKindIcon kind={k} size={13} />
                  {KIND_PLURAL[k]}
                  <span className="font-mono text-[11px] tabular-nums text-default-400">{kindCount(k)}</span>
                </Pill>
              ))}
            </div>
          </div>

          {groups.length === 0 ? (
            <EmptyState
              icon={<FilterX size={24} />}
              title="No appliance matches"
              description="Try another search, site or kind."
              action={{ label: "Clear filters", icon: <FilterX size={14} />, onClick: () => setFilters(EMPTY) }}
            />
          ) : (
            groups.map(({ site, items }) => (
              <section key={site.id} className="mb-6">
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
        // A new appliance starts empty (#177): open its layout editor next.
        onCreated={(a) => navigate(`/appliances/${a.id}`, { state: { editLayout: true } })}
      />
    </div>
  );
}
