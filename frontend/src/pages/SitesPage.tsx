import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Spinner } from "@heroui/react";
import { MapPin, Plus, RefreshCw, SearchX } from "lucide-react";

import { listNetworks } from "@/api/endpoints/networks";
import { SITES_OVERVIEW_KEY, listSites, listSitesOverview } from "@/api/endpoints/sites";
import type { Site, SiteOverview } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { EmptyState } from "@/components/common/EmptyState";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { SiteCard, type SitePeer } from "@/components/sites/SiteCard";
import { SiteFormModal } from "@/components/sites/SiteFormModal";
import { SITE_SORTS, SitesToolbar, type SiteAnswer, type SiteSort } from "@/components/sites/SitesToolbar";
import { Button } from "@/components/ui/Button";
import { looksLikeIp } from "@/lib/ip";
import { findSiteForIp, matchSite } from "@/lib/siteSearch";
import { usePersistedChoice } from "@/lib/usePersistedChoice";

const NO_SITES: Site[] = [];
const NO_OVERVIEW: SiteOverview[] = [];
const byName = (a: Site, b: Site) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/** Ages on the cards ("2 min", "updated 3 h ago") move on their own. */
function useNow(stepMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), stepMs);
    return () => window.clearInterval(t);
  }, [stepMs]);
  return now;
}

/** Peer sites of each site, from its VPNs and its overlay routes. */
function peersBySite(overview: SiteOverview[], sites: Map<string, Site>): Map<string, SitePeer[]> {
  const out = new Map<string, SitePeer[]>();
  for (const o of overview) {
    const kinds = new Map<string, string[]>();
    const add = (peerId: string, kind: string) => {
      if (peerId === o.site_id || !sites.has(peerId)) return;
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
  const navigate = useNavigate();
  const { canWrite } = useTenant();
  const searchRef = useRef<HTMLInputElement>(null);
  const now = useNow();

  const [createOpen, setCreateOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [sort, setSort] = usePersistedChoice<SiteSort>("ipmaze.sites.sort", SITE_SORTS, "name");

  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const overviewQuery = useQuery({ queryKey: SITES_OVERVIEW_KEY, queryFn: listSitesOverview });
  const sites = sitesQuery.data ?? NO_SITES;
  const overview = overviewQuery.data ?? NO_OVERVIEW;

  // An address query needs the networks to say which site owns it. Fetched
  // only then (and cached under the key the Networks page already uses).
  const q = search.trim();
  const ipQuery = looksLikeIp(q);
  const networksQuery = useQuery({ queryKey: ["networks"], queryFn: listNetworks, enabled: ipQuery });

  const sitesById = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const overviewById = useMemo(() => new Map(overview.map((o) => [o.site_id, o])), [overview]);
  const peers = useMemo(() => peersBySite(overview, sitesById), [overview, sitesById]);

  const answer = useMemo<SiteAnswer | null>(() => {
    if (!ipQuery) return null;
    if (!networksQuery.data) {
      if (!networksQuery.isError) return { state: "pending", query: q };
      // The networks failed to load: the public addresses can still answer.
      const hit = findSiteForIp(q, sites, []);
      return hit
        ? { state: "hit", query: q, hit, networksUnchecked: true }
        : { state: "miss", query: q, networksUnchecked: true };
    }
    const hit = findSiteForIp(q, sites, networksQuery.data);
    return hit ? { state: "hit", query: q, hit } : { state: "miss", query: q };
  }, [ipQuery, q, sites, networksQuery.data, networksQuery.isError]);

  const shown = useMemo(() => {
    let list: Site[];
    if (answer?.state === "hit") list = [answer.hit.site];
    else if (answer?.state === "miss") list = [];
    else if (answer?.state === "pending") list = [...sites];
    else list = sites.filter((s) => matchSite(s, q));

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
  }, [answer, sites, q, sort, overviewById]);

  // ---- keyboard: "/" focuses the search, Esc clears it, Enter opens a lone result
  const keys = useRef({ only: null as string | null });
  keys.current.only = q && shown.length === 1 ? shown[0].id : null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      // A modal owns the keyboard: "/" must not pull focus out from under it.
      if (el?.closest('[role="dialog"], [role="alertdialog"]')) return;
      const inSearch = el === searchRef.current;
      const typing =
        el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement | null)?.isContentEditable;
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // Capture phase + stop: the app-wide "/" palette must not open too.
        e.preventDefault();
        e.stopPropagation();
        searchRef.current?.focus();
      } else if (e.key === "Escape" && inSearch) {
        setSearch("");
      } else if (e.key === "Enter" && inSearch && keys.current.only) {
        navigate(`/sites/${keys.current.only}`);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [navigate]);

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
        title="Couldn't load sites"
        description={(sitesQuery.error as Error).message}
        action={{ label: "Retry", icon: <RefreshCw size={14} />, onClick: () => sitesQuery.refetch() }}
      />
    );
  } else if (sites.length === 0) {
    body = (
      <EmptyState
        icon={<MapPin size={24} />}
        title="No sites yet"
        description="Add your first physical location to start mapping your network infrastructure."
        action={canWrite ? { label: "Add site", icon: <Plus size={14} />, onClick: () => setCreateOpen(true) } : undefined}
      />
    );
  }

  const count = q ? `${shown.length} / ${sites.length}` : String(sites.length);

  return (
    <div className="animate-fade-in">
      <header className="flex items-center justify-between gap-3 pb-4 sm:pb-5">
        <h1 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight">
          Sites
          {!body && <span className="font-mono text-sm font-normal tabular-nums text-default-400">· {count}</span>}
        </h1>
        <ReadOnlyTooltip show={!canWrite}>
          <Button
            variant="primary"
            startContent={<Plus size={16} />}
            isDisabled={!canWrite}
            aria-label="Add site"
            onPress={() => setCreateOpen(true)}
          >
            <span className="max-sm:hidden">Add site</span>
          </Button>
        </ReadOnlyTooltip>
      </header>

      {body ?? (
        <>
          <SitesToolbar
            search={search}
            onSearch={setSearch}
            searchRef={searchRef}
            sort={sort}
            onSort={setSort}
            answer={answer}
          />
          {overviewQuery.isError && (
            <p className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-default-400">
              <span>Couldn&apos;t load the sites&apos; totals: networks, hosts and tunnels are not shown.</span>
              <button type="button" onClick={() => overviewQuery.refetch()} className="text-primary-300 hover:underline">
                Retry
              </button>
            </p>
          )}
          {shown.length === 0 ? (
            <EmptyState
              icon={<SearchX size={24} />}
              title="No sites match"
              description={answer ? "No site owns this address." : "Nothing matches this search."}
              action={{ label: "Clear search", icon: <SearchX size={14} />, onClick: () => setSearch("") }}
            />
          ) : (
            <div className="@container">
              <div className="grid grid-cols-1 gap-3.5 @2xl:grid-cols-2 @5xl:grid-cols-3">
                {shown.map((site) => (
                  <SiteCard
                    key={site.id}
                    site={site}
                    overview={overviewById.get(site.id)}
                    peers={peers.get(site.id) ?? NO_PEERS}
                    now={now}
                    highlight={ipQuery ? undefined : q}
                  />
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <SiteFormModal isOpen={createOpen} onClose={() => setCreateOpen(false)} site={null} />
    </div>
  );
}
