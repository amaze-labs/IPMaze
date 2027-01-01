/**
 * The Home on `/` (#239): what the inventory holds and where, one click from
 * every section. Counters, the map of sites, address space by network, the
 * sites table and hosts by role.
 *
 * No endpoint of its own: the same queries (and cache keys) as the pages it
 * opens, so it warms them. No state either — nothing is coloured up / down,
 * the page shows what is recorded, not health we don't track.
 */
import { Suspense, lazy, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { ArrowRight, MapPin, Network as NetworkIcon, Plus, RefreshCw, Router, Server, Waypoints, Wifi } from "lucide-react";
import { useTranslation } from "react-i18next";

import { APPLIANCES_OVERVIEW_KEY, listAppliancesOverview } from "@/api/endpoints/appliances";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { listNetworkUsage, listNetworks } from "@/api/endpoints/networks";
import { SITES_OVERVIEW_KEY, listSites, listSitesOverview } from "@/api/endpoints/sites";
import { listVips } from "@/api/endpoints/vips";
import { WIFIS_OVERVIEW_KEY, listWifis, listWifisOverview } from "@/api/endpoints/wifis";
import { useSiteAccess } from "@/auth/siteAccess";
import { EmptyState } from "@/components/common/EmptyState";
import { NoSiteAccess } from "@/components/common/NoSiteAccess";
import { AddressSpace, Counters, Failed, RolesBars, SitesTable, type Counter } from "@/components/home/parts";
import { Segmented } from "@/components/common/Segmented";
import { SiteFormModal } from "@/components/sites/SiteFormModal";
import { section } from "@/components/common/Section";
import { isCloudKind } from "@/lib/cloud";
import { sitePosition } from "@/lib/siteFormat";
import { isPlaced, type MapLink, type MapSite } from "@/lib/homeSites";
import { cloudSiteIds, computeGaps, gapObjects } from "@/lib/gaps";
import { isMeshNetwork } from "@/lib/networks";
import { utilizationPercent } from "@/lib/utilization";
import { cn } from "@/lib/utils";
import { usePersistedChoice } from "@/lib/usePersistedChoice";
import { usePageTitle } from "@/lib/pageTitle";
import { useScans } from "@/lib/useScans";
import { locale } from "@/i18n";

const HomeMap = lazy(() => import("@/components/home/HomeMap").then((m) => ({ default: m.HomeMap })));

// Apart from the map, so a workspace with no placed site never loads Leaflet (#572).
const SiteDiagram = lazy(() => import("@/components/home/SiteDiagram").then((m) => ({ default: m.SiteDiagram })));

const MAP_HEIGHT = "h-[300px] sm:h-[420px]";
const SITE_VIEWS = ["map", "logical"] as const;

function LookLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center gap-1.5 text-[13px] text-default-400 hover:text-foreground">
      {children}
      <ArrowRight size={13} aria-hidden />
    </Link>
  );
}

export function HomePage() {
  const { t } = useTranslation(["home", "sites", "common"]);
  usePageTitle();
  const { canWriteAll: canWrite, siteless } = useSiteAccess();
  const [createOpen, setCreateOpen] = useState(false);
  const [siteView, setSiteView] = usePersistedChoice("ipmaze.home.siteView", SITE_VIEWS, "map");
  const siteViewRow = useRef<HTMLDivElement>(null);

  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const overviewQ = useQuery({ queryKey: SITES_OVERVIEW_KEY, queryFn: listSitesOverview });
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  const usageQ = useQuery({ queryKey: ["networks", "usage"], queryFn: listNetworkUsage });
  const hostsQ = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  const vipsQ = useQuery({ queryKey: ["vips"], queryFn: listVips });
  const wifisQ = useQuery({ queryKey: WIFIS_OVERVIEW_KEY, queryFn: listWifisOverview, refetchOnMount: "always" });
  // Only for the Gaps line (#241): it never holds the page.
  const appliancesQ = useQuery({ queryKey: APPLIANCES_OVERVIEW_KEY, queryFn: listAppliancesOverview });
  const wifiListQ = useQuery({ queryKey: ["wifis"], queryFn: listWifis });
  // The same for what the scans found (#595): no scanner, no line.
  const { scans } = useScans();
  const found = scans?.reduce((n, s) => n + s.differences, 0) ?? 0;

  const sites = useMemo(
    () => [...(sitesQ.data ?? [])].sort((a, b) => a.name.localeCompare(b.name, locale(), { sensitivity: "base" })),
    [sitesQ.data]
  );
  const overview = useMemo(
    () => (overviewQ.data ? new Map(overviewQ.data.map((o) => [o.site_id, o])) : null),
    [overviewQ.data]
  );
  const gaps = useMemo(
    () =>
      hostsQ.data && appliancesQ.data && wifiListQ.data && wifisQ.data
        ? gapObjects(computeGaps(hostsQ.data, appliancesQ.data, wifiListQ.data, wifisQ.data, cloudSiteIds(sitesQ.data)))
        : 0,
    [hostsQ.data, appliancesQ.data, wifiListQ.data, wifisQ.data, sitesQ.data]
  );
  // A mesh VPN's range (#343) is site-less: loaded, never counted — not in
  // the network counter, the address space, nor its free / full numbers.
  const siteNetworks = useMemo(() => (networksQ.data ?? []).filter((n) => !isMeshNetwork(n)), [networksQ.data]);
  const meshIds = useMemo(
    () => new Set((networksQ.data ?? []).filter(isMeshNetwork).map((n) => n.id)),
    [networksQ.data]
  );
  const siteUsage = useMemo(
    () => (usageQ.data ?? []).filter((u) => !meshIds.has(u.network_id)),
    [usageQ.data, meshIds]
  );
  const usage = useMemo(() => new Map(siteUsage.map((u) => [u.network_id, u])), [siteUsage]);

  const mapSites = useMemo(
    () =>
      sites.map((s): MapSite => {
        const o = overview?.get(s.id);
        const position = sitePosition(s);
        return {
          id: s.id,
          name: s.name,
          emoji: s.icon_emoji ?? null,
          color: s.color,
          lat: position?.lat ?? null,
          lon: position?.lon ?? null,
          estimated: position?.estimated ?? false,
          hosts: o?.hosts ?? null,
          networks: o?.networks ?? null,
        };
      }),
    [sites, overview]
  );

  // Lines between the sites. A VPN is listed from both of its sites: once is enough.
  const { vpns, overlays } = useMemo(() => {
    const vpns = new Map<string, MapLink>();
    const overlays = new Map<string, MapLink>();
    for (const o of overviewQ.data ?? []) {
      for (const v of o.vpns)
        if (v.peer_site_id && !vpns.has(v.id)) vpns.set(v.id, { a: o.site_id, b: v.peer_site_id, label: `${v.local_ip} ↔ ${v.peer_ip}` });
      for (const m of o.meshes)
        for (const p of m.peer_site_ids) {
          if (p === o.site_id) continue;
          const key = [o.site_id, p].sort().join(":");
          overlays.set(key, { a: o.site_id, b: p, label: null });
        }
    }
    return { vpns: [...vpns.values()], overlays: [...overlays.values()] };
  }, [overviewQ.data]);

  const queries = [sitesQ, overviewQ, networksQ, usageQ, hostsQ, vipsQ, wifisQ];
  if (queries.some((q) => q.isLoading)) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (sitesQ.isError) {
    return (
      <EmptyState
        icon={<MapPin size={24} />}
        title={t("sites:page.loadError")}
        description={(sitesQ.error as Error).message}
        action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => sitesQ.refetch() }}
      />
    );
  }
  if (siteless) return <NoSiteAccess />;
  if (sites.length === 0) {
    return (
      <>
        <EmptyState
          icon={<MapPin size={24} />}
          title={t("sites:page.emptyTitle")}
          description={t("sites:page.emptyDescription")}
          action={canWrite ? { label: t("sites:page.add"), icon: <Plus size={14} />, onClick: () => setCreateOpen(true) } : undefined}
        />
        <SiteFormModal isOpen={createOpen} onClose={() => setCreateOpen(false)} site={null} />
      </>
    );
  }

  const ov = overviewQ.data ?? [];
  const sum = (f: (o: (typeof ov)[number]) => number) => ov.reduce((t, o) => t + f(o), 0);
  // Meshes, like the Links section: each one once, however many sites it spans.
  const meshes = new Set(ov.flatMap((o) => o.meshes.map((m) => m.overlay_id))).size;
  const usageRows = siteUsage;
  const full = usageRows.filter((u) => u.full).length;
  const fullest = usageRows.reduce((m, u) => Math.max(m, utilizationPercent(u)), 0);
  const hosts = hostsQ.data;
  const physical = hosts?.filter((h) => h.kind === "physical").length ?? 0;
  const appl = { router: sum((o) => o.appliances.router), sw: sum((o) => o.appliances.switch), ap: sum((o) => o.appliances.ap) };
  // The overviews count devices; the list has the cloud components too (#717).
  const components = appliancesQ.data?.filter((a) => isCloudKind(a.kind)).length ?? 0;
  const vips = vipsQ.data;
  const wifis = wifisQ.data;

  const counters: Counter[] = [
    {
      to: "/sites",
      label: t("common:entities.sites"),
      icon: MapPin,
      value: sites.length,
      line: overviewQ.isError ? "" : (
        <>
          {t("counters.siteVpns", { count: vpns.length })}
          {meshes > 0 && <> · {t("counters.meshes", { count: meshes })}</>}
        </>
      ),
    },
    {
      to: "/networks",
      label: t("common:entities.networks"),
      icon: NetworkIcon,
      value: networksQ.data ? siteNetworks.length : null,
      line: usageQ.isError ? "" : full > 0 ? (
        <span className="font-medium text-danger">{t("counters.full", { count: full })}</span>
      ) : (
        t("counters.noneFull", { pct: fullest })
      ),
    },
    {
      to: "/hosts",
      label: t("common:entities.hosts"),
      icon: Server,
      value: hosts?.length ?? null,
      line: hosts
        ? t("counters.hostsLine", { physical, vms: t("common:counts.vms", { count: hosts.length - physical }) })
        : "",
    },
    {
      to: "/appliances",
      label: t("common:entities.appliances"),
      icon: Router,
      value: overviewQ.isError ? null : appl.router + appl.sw + appl.ap + components,
      line: overviewQ.isError
        ? ""
        : t("counters.appliancesLine", {
            routers: t("counters.routers", { count: appl.router }),
            sw: appl.sw,
            ap: appl.ap,
          }) + (components > 0 ? ` · ${t("counters.cloudComponents", { n: components }).replace(" ", "\u00a0")}` : ""),
    },
    {
      to: "/vips",
      label: t("common:entities.vips"),
      icon: Waypoints,
      value: vips?.length ?? null,
      line: vips
        ? t("counters.vipsLine", {
            networks: t("common:counts.networks", { count: new Set(vips.map((v) => v.network_id)).size }),
          })
        : "",
    },
    {
      to: "/wifis",
      label: t("common:entities.wifi"),
      icon: Wifi,
      value: wifis?.length ?? null,
      line: wifis ? t("counters.clients", { count: wifis.reduce((n, w) => n + w.clients.length, 0) }) : "",
    },
  ];

  const failed = (
    [
      [overviewQ, t("failed.what.totals")],
      [networksQ, t("failed.what.networks")],
      [usageQ, t("failed.what.usage")],
      [hostsQ, t("failed.what.hosts")],
      [vipsQ, t("failed.what.vips")],
      [wifisQ, t("failed.what.wifi")],
    ] as const
  ).filter(([q]) => q.isError);

  // Which drawing of the sites (#572): no position at all, the logical view;
  // every site placed, the map; some of each, the viewer's choice.
  const unplaced = mapSites.filter((s) => !isPlaced(s)).length;
  const choice = unplaced > 0 && unplaced < mapSites.length;
  const view = choice ? siteView : unplaced > 0 ? "logical" : "map";
  const drawing = { sites: mapSites, vpns, overlays, hosts: hosts?.length ?? null };

  return (
    <div className="flex animate-fade-in flex-col gap-4 sm:gap-5">
      <h1 className="sr-only">{t("title")}</h1>
      <Counters items={counters} />
      {/* Neutral lines, not an alert list (#239): they only say where to look. */}
      {(gaps > 0 || found > 0) && (
        <div className="-mt-1 flex flex-wrap gap-x-6 gap-y-1">
          {gaps > 0 && <LookLink to="/gaps">{t("gaps", { count: gaps })}</LookLink>}
          {found > 0 && <LookLink to="/found">{t("found", { count: found })}</LookLink>}
        </div>
      )}
      {failed.length > 0 && (
        <Failed
          what={failed.map(([, what]) => what).join(", ")}
          onRetry={() => failed.forEach(([q]) => q.refetch())}
        />
      )}

      <div className="flex flex-col gap-2">
        {choice && (
          <div ref={siteViewRow} className="flex min-h-7 flex-wrap items-center justify-end gap-x-3 gap-y-1">
            {view === "map" && (
              <button
                type="button"
                onClick={() => {
                  // This button goes away with the map: leave the focus on the switch.
                  siteViewRow.current?.querySelector<HTMLElement>("[aria-pressed=false]")?.focus();
                  setSiteView("logical");
                }}
                className="mr-auto inline-flex items-center gap-1.5 rounded-small text-[13px] text-default-400 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60"
              >
                {t("map.unplaced", { count: unplaced })}
                <ArrowRight size={13} aria-hidden />
              </button>
            )}
            <Segmented
              size="sm"
              label={t("map.view")}
              value={view}
              onChange={setSiteView}
              options={[
                { id: "map", label: t("map.viewMap") },
                { id: "logical", label: t("map.viewLogical") },
              ]}
            />
          </div>
        )}
        <div className={cn(section, "overflow-hidden p-0", view === "map" && MAP_HEIGHT)}>
          <Suspense fallback={<div className={cn("w-full bg-content2", MAP_HEIGHT)} />}>
            {view === "map" ? <HomeMap {...drawing} /> : <SiteDiagram {...drawing} />}
          </Suspense>
        </div>
      </div>

      {networksQ.isError || usageQ.isError ? (
        <Failed what={t("failed.what.addressSpace")} onRetry={() => { networksQ.refetch(); usageQ.refetch(); }} />
      ) : (
        <AddressSpace sites={sites} networks={networksQ.data ?? []} usage={usage} />
      )}

      <SitesTable sites={sites} overview={overview} />

      {hosts?.some((h) => h.role) && <RolesBars sites={sites} hosts={hosts} />}
    </div>
  );
}
