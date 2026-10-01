import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { FilterX, Network as NetworkIcon, Plus, RefreshCw, Router, Users, Wifi as WifiIcon } from "lucide-react";

import { WIFIS_OVERVIEW_KEY, listWifis, listWifisOverview } from "@/api/endpoints/wifis";
import { listSites } from "@/api/endpoints/sites";
import type { Site, Wifi, WifiOverview } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { EmptyState } from "@/components/common/EmptyState";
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

const NO_WIFIS: Wifi[] = [];
const NO_OVERVIEW: WifiOverview[] = [];
const NO_SITES: Site[] = [];
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });

export function WifisPage() {
  const { canWrite } = useTenant();
  const [filters, setFilters] = useSiteScopedFilters<WifiFilters>(emptyWifiFilters);
  const patch = (p: Partial<WifiFilters>) => setFilters({ ...filters, ...p });
  const [sort, setSort] = usePersistedChoice<WifiSort>("ipmaze.wifis.sort", WIFI_SORTS, "name");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Wifi | null>(null);
  const [joining, setJoining] = useState<Wifi | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const wifisQuery = useQuery({ queryKey: ["wifis"], queryFn: listWifis });
  // The overview also moves when a network, AP, interface or host changes
  // elsewhere; those writes don't all invalidate ["wifis"], so arriving on
  // the page always asks again.
  const overviewQuery = useQuery({ queryKey: WIFIS_OVERVIEW_KEY, queryFn: listWifisOverview, refetchOnMount: "always" });
  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const wifis = wifisQuery.data ?? NO_WIFIS;
  const overview = overviewQuery.data ?? NO_OVERVIEW;
  const sites = sitesQuery.data ?? NO_SITES;

  const overviewById = useMemo(() => new Map(overview.map((o) => [o.wifi_id, o])), [overview]);

  // The site picker lists the sites some Wi-Fi reaches.
  const reachedSites = useMemo(() => {
    const reached = new Set(overview.flatMap((o) => o.sites.map((s) => s.site_id)));
    return sites.filter((s) => reached.has(s.id)).sort((a, b) => byName(a.name, b.name));
  }, [overview, sites]);

  const securityCounts = useMemo(() => {
    const c: Record<SecurityGroup, number> = { wpa3: 0, wpa2: 0, legacy: 0, open: 0 };
    for (const w of wifis) c[securityGroup(w.security)] += 1;
    return c;
  }, [wifis]);

  const shown = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    const rows = wifis.filter((w) => {
      const o = overviewById.get(w.id);
      if (filters.security && securityGroup(w.security) !== filters.security) return false;
      if (filters.band && !parseBands(w.band).some((b) => bandNumber(b) === filters.band)) return false;
      if (filters.siteId && !o?.sites.some((s) => s.site_id === filters.siteId)) return false;
      if (q) {
        const hay = [w.ssid, w.description ?? "", ...(o?.sites.map((s) => s.name) ?? [])].join("\n").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const clients = (w: Wifi) => overviewById.get(w.id)?.clients ?? 0;
    return rows.sort((a, b) => {
      if (sort === "security") {
        const d = SECURITY_RANK[securityGroup(a.security)] - SECURITY_RANK[securityGroup(b.security)];
        if (d) return d;
      } else if (sort === "clients") {
        const d = clients(b) - clients(a);
        if (d) return d;
      }
      return byName(a.ssid, b.ssid);
    });
  }, [wifis, overviewById, filters, sort]);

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

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };
  const openEdit = (wifi: Wifi) => {
    setEditing(wifi);
    setFormOpen(true);
  };

  const filtered =
    filters.search.trim() !== "" || filters.siteId !== null || filters.security !== null || filters.band !== null;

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
        title="Couldn't load Wi-Fi networks"
        description={(wifisQuery.error as Error).message}
        action={{ label: "Retry", icon: <RefreshCw size={14} />, onClick: () => void wifisQuery.refetch() }}
      />
    );
  } else if (wifis.length === 0) {
    body = (
      <EmptyState
        icon={<WifiIcon size={24} />}
        title="No Wi-Fi networks yet"
        description="Add an SSID, then map the networks its clients land on and tick it on the APs that broadcast it."
        action={canWrite ? { label: "Add Wi-Fi", icon: <Plus size={14} />, onClick: openCreate } : undefined}
      />
    );
  }

  return (
    <div className="animate-fade-in">
      <header className="flex items-center justify-between gap-3 pb-4 sm:pb-5">
        <h1 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight">
          Wi-Fi
          {!body && (
            <span className="font-mono text-sm font-normal tabular-nums text-default-400">
              · {filtered ? `${shown.length} / ${wifis.length}` : wifis.length}
            </span>
          )}
        </h1>
        <ReadOnlyTooltip show={!canWrite}>
          <Button
            variant="primary"
            startContent={<Plus size={16} />}
            isDisabled={!canWrite}
            aria-label="Add Wi-Fi"
            onPress={openCreate}
          >
            <span className="max-sm:hidden">Add Wi-Fi</span>
          </Button>
        </ReadOnlyTooltip>
      </header>

      {body ?? (
        <>
          <WifisToolbar
            filters={filters}
            onPatch={patch}
            searchRef={searchRef}
            sort={sort}
            onSort={setSort}
            sites={reachedSites}
            securityCounts={securityCounts}
          />
          {overviewQuery.isError && (
            <p className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-default-400">
              <span>Couldn&apos;t load where each Wi-Fi reaches: sites, clients and APs are not shown.</span>
              <button type="button" onClick={() => overviewQuery.refetch()} className="text-primary-300 hover:underline">
                Retry
              </button>
            </p>
          )}
          {shown.length === 0 ? (
            <EmptyState
              icon={<FilterX size={24} />}
              title="No Wi-Fi matches"
              description="Nothing matches these filters."
              action={{ label: "Clear filters", icon: <FilterX size={14} />, onClick: () => setFilters(emptyWifiFilters) }}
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
                      canWrite={canWrite}
                      onJoin={setJoining}
                      onEdit={openEdit}
                    />
                  ))}
                </div>
              </div>
              <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[11px] text-default-400">
                <span className="inline-flex items-center gap-1.5">
                  <Router size={12} aria-hidden /> reaches the site via an AP that broadcasts it
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <NetworkIcon size={12} aria-hidden /> via a network its clients land on
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Users size={12} aria-hidden /> clients = hosts on those networks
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
