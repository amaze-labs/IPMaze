import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Dropdown, Spinner } from "@heroui/react";
import { Cloud, Download, MapPin, Moon, Printer, RefreshCw, Share2, Sun, SunMoon } from "lucide-react";

import { getAppVersion } from "@/api/endpoints/auth";
import { APPLIANCES_OVERVIEW_KEY, listAppliancesOverview, listAppliancesOverviewAroundSite } from "@/api/endpoints/appliances";
import { listHostsOverview, listHostsOverviewAroundSite } from "@/api/endpoints/hosts";
import { IN_LINE_OVERVIEW_KEY, listInLineOverview } from "@/api/endpoints/inLineDevices";
import { listNetworks } from "@/api/endpoints/networks";
import { listSiteVpns } from "@/api/endpoints/siteVpns";
import { listSites, listSitesOverview, SITES_OVERVIEW_KEY } from "@/api/endpoints/sites";
import { listVips } from "@/api/endpoints/vips";
import { listWifis } from "@/api/endpoints/wifis";
import { ApiError } from "@/api/client";
import { useOfflineStatus } from "@/api/offlineCache";
import type { ApplianceOverview, HostOverview } from "@/api/schemas";
import { EmptyState } from "@/components/common/EmptyState";
import { NoSiteAccess } from "@/components/common/NoSiteAccess";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { Segmented } from "@/components/common/Segmented";
import { FontSample } from "@/components/infrastructure/FontSample";
import type { ExportKind } from "@/components/infrastructure/InfraCanvas";
import { IpSheet } from "@/components/infrastructure/IpSheet";
import { useSiteless } from "@/auth/siteAccess";
import { useFullBleedLayout } from "@/components/layout/PageLayoutContext";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem } from "@/components/ui/fields";
import { cablingLegend, cablingLinkKinds, cablingVlans, drawCablingSite, hasCabling } from "@/lib/infra/cabling";
import { CABLING_LAYOUTS, type CablingLayout } from "@/lib/infra/cablingFans";
import { locale } from "@/i18n";
import { Drawing, DRAWING_FONTS, hostKindLabel, vlanColor, type DrawingFont } from "@/lib/infra/draw";
import { drawLogical } from "@/lib/infra/logical";
import { buildInfraModel, byName } from "@/lib/infra/model";
import { lineHosts } from "@/lib/infra/routing";
import { drawPath, type PathAnswer } from "@/lib/infra/path";
import { drawSites } from "@/lib/infra/sites";
import { usePersistedChoice } from "@/lib/usePersistedChoice";
import { useTheme } from "@/theme/ThemeContext";
import { usePageTitle } from "@/lib/pageTitle";

// Excalidraw is ~1 MB: only this page loads it. A rejected `lazy` stays
// rejected, so a retry makes a new one (#382), once `before` has settled.
const loadCanvas = (before?: Promise<unknown>) =>
  lazy(() => Promise.resolve(before).then(() => import("@/components/infrastructure/InfraCanvas")));

const HOSTS_OVERVIEW_KEY = ["hosts", "overview"] as const;
const VIEWS = ["cabling", "logical", "path", "sheet"] as const;
type View = (typeof VIEWS)[number];
const ALL = "__all__";

const EXPORTS: ExportKind[] = ["png-light", "png-dark", "svg-light", "svg-dark", "excalidraw"];

// The canvas's own theme, a view preference of this one drawing: never the
// app theme (ThemeContext), and exports keep their explicit light / dark.
const CANVAS_THEMES = [
  { id: "app", label: "", icon: <SunMoon size={15} aria-hidden /> },
  { id: "light", label: "", icon: <Sun size={15} aria-hidden /> },
  { id: "dark", label: "", icon: <Moon size={15} aria-hidden /> },
] as const;
type CanvasTheme = (typeof CANVAS_THEMES)[number]["id"];
/** Export (a drawing) and Print (the sheet) share one slot: one width, so
 *  switching the view moves nothing. A longer word widens it, never wraps. */
const ACTION_W = "min-w-28 whitespace-nowrap";
const CANVAS_THEME_IDS = CANVAS_THEMES.map((t) => t.id);

const narrowQuery = typeof window !== "undefined" ? window.matchMedia("(max-width: 767px)") : null;
const useNarrow = () =>
  useSyncExternalStore(
    (cb) => {
      narrowQuery?.addEventListener("change", cb);
      return () => narrowQuery?.removeEventListener("change", cb);
    },
    () => narrowQuery?.matches ?? false
  );

/**
 * Infrastructure: three read-only drawings of the inventory, in Excalidraw's
 * sketch style — the cabling (every switch at its panel, every host with all
 * its cables), the logical L3 view (routers, the networks they route, site
 * VPNs), and the path of one host to the Internet. Sites are boxes; a site VPN is the only line between two boxes.
 * State lives in the URL: `?view=`, `?site=` (none = every site), `?host=`.
 */
export function InfrastructurePage() {
  const { t, i18n } = useTranslation(["infrastructure", "common"]);
  usePageTitle(t("common:entities.infrastructure"));
  useFullBleedLayout();
  const { isDark } = useTheme();
  const [canvasTheme, setCanvasTheme] = usePersistedChoice<CanvasTheme>("ipmaze.infra.canvasTheme", CANVAS_THEME_IDS, "app");
  const canvasDark = canvasTheme === "app" ? isDark : canvasTheme === "dark";
  // A view preference like the canvas theme (#669); exports take it too.
  const [font, setFont] = usePersistedChoice<DrawingFont>("ipmaze.infra.font", DRAWING_FONTS, "hand");
  // How the cabling drawing is laid out (#698), a view preference too.
  const [layout, setLayout] = usePersistedChoice<CablingLayout>("ipmaze.infra.layout", CABLING_LAYOUTS, "compact");
  const narrow = useNarrow();
  const [InfraCanvas, setInfraCanvas] = useState(loadCanvas);
  const retryCanvas = () => {
    // Vite's preloader never asks twice for a stylesheet it has tried, a
    // failed one included, and Chrome gives a failed link a `sheet` too: so
    // load the canvas's own CSS (the only one in `assets/x/`, vite.config.ts)
    // again here, or the canvas would come back unstyled.
    const relinked = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href*="/assets/x/"]')]
      .map(
        (l) =>
          new Promise<void>((ok, fail) => {
            const c = l.cloneNode() as HTMLLinkElement;
            c.onload = () => ok();
            c.onerror = () => fail(new Error(`Unable to load ${c.href}`));
            l.replaceWith(c);
          })
      );
    setInfraCanvas(() => loadCanvas(Promise.all(relinked)));
  };
  const [params, setParams] = useSearchParams();
  // `matrix` was the Switch × VLAN view, replaced by the logical one (#301).
  const rawView = params.get("view") === "matrix" ? "logical" : params.get("view");
  const view = (VIEWS.some((v) => v === rawView) ? rawView : "cabling") as View;
  const siteId = params.get("site");
  const hostId = params.get("host");
  const patch = (p: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(p)) {
      if (v == null) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  const siteless = useSiteless();
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  // One site's drawings read only what they show (#754), with the whole list
  // standing in meanwhile when another page left it here. Every site, the path
  // (its picker offers every host) and an id that is no site read the whole
  // lists; so does a page offline, which has nothing else saved.
  const { offline } = useOfflineStatus();
  const oneSite = !!siteId && view !== "path" && (sitesQ.data?.some((s) => s.id === siteId) ?? true);
  // Host renames elsewhere don't invalidate ["appliances"] (see the appliance
  // pages): whichever list is shown, it was read since the page opened.
  const [opened] = useState(Date.now);
  const sinceOpened = { staleTime: (q: { state: { dataUpdatedAt: number } }) => (q.state.dataUpdatedAt < opened ? 0 : 30_000) };
  const client = useQueryClient();
  const around = { enabled: oneSite && !offline };
  const siteHostsQ = useQuery({
    queryKey: [...HOSTS_OVERVIEW_KEY, { aroundSite: siteId }],
    queryFn: () => listHostsOverviewAroundSite(siteId as string),
    placeholderData: () => client.getQueryData<HostOverview[]>(HOSTS_OVERVIEW_KEY),
    ...around,
  });
  const siteAppliancesQ = useQuery({
    queryKey: [...APPLIANCES_OVERVIEW_KEY, { aroundSite: siteId }],
    queryFn: () => listAppliancesOverviewAroundSite(siteId as string),
    placeholderData: () => client.getQueryData<ApplianceOverview[]>(APPLIANCES_OVERVIEW_KEY),
    ...sinceOpened,
    ...around,
  });
  // One that failed has no copy to fall back on, so it never says the page is
  // offline: the whole lists are read instead, and they do. Not for a 404,
  // the site is gone.
  const failed = oneSite && [siteHostsQ, siteAppliancesQ].some((q) => q.error && !(q.error instanceof ApiError && q.error.status === 404));
  // Back online they are enabled until another read says so: for one site
  // neither a reconnection nor a focus may refetch them.
  const whole = { enabled: !oneSite || offline || failed, ...(oneSite && { refetchOnReconnect: false, refetchOnWindowFocus: false }) };
  const allHostsQ = useQuery({ queryKey: HOSTS_OVERVIEW_KEY, queryFn: listHostsOverview, ...whole });
  const allAppliancesQ = useQuery({ queryKey: APPLIANCES_OVERVIEW_KEY, queryFn: listAppliancesOverview, ...sinceOpened, ...whole });
  // So what was read before or from the copy is stale once back online: the
  // site shown is read again now, the whole lists by the next view that shows
  // every site.
  useEffect(() => {
    if (!offline) return;
    return () => {
      for (const queryKey of [HOSTS_OVERVIEW_KEY, APPLIANCES_OVERVIEW_KEY]) void client.invalidateQueries({ queryKey, refetchType: "none" });
    };
  }, [offline, client]);
  // Both lists from the same side. What was read for the site stays until the
  // whole ones are here.
  const wholeQs = [allHostsQ, allAppliancesQ] as const, siteQs = [siteHostsQ, siteAppliancesQ] as const;
  const standIn = (offline || failed) && (wholeQs.every((q) => q.data) || !siteQs.every((q) => q.data));
  const shownQs = oneSite && !standIn ? siteQs : wholeQs;
  const [hostsQ, appliancesQ] = shownQs;
  const vpnsQ = useQuery({ queryKey: ["site-vpns"], queryFn: () => listSiteVpns() });
  // Meshes (#359) come with the site overview: the Sites pages' cache.
  const overviewQ = useQuery({ queryKey: SITES_OVERVIEW_KEY, queryFn: listSitesOverview });
  const wifisQ = useQuery({ queryKey: ["wifis"], queryFn: listWifis });
  // A pair of routers holds a gateway with a VIP (#598).
  const vipsQ = useQuery({ queryKey: ["vips"], queryFn: listVips });
  const inLineQ = useQuery({ queryKey: IN_LINE_OVERVIEW_KEY, queryFn: listInLineOverview, refetchOnMount: "always" });
  // Same cache entry as the sidebar's tag: immutable for the session.
  const version = useQuery({ queryKey: ["app-version"], queryFn: getAppVersion, staleTime: Infinity, gcTime: Infinity, retry: false }).data?.version ?? null;
  const others = [sitesQ, networksQ, vpnsQ, overviewQ, wifisQ, vipsQ, inLineQ];
  const loading = [...others, ...shownQs].some((q) => q.isLoading);
  // a failed read of one site is an error only once the whole lists fail too
  const queries = [...others, ...(failed ? wholeQs : shownQs)];
  const error = queries.find((q) => q.error)?.error as Error | undefined;

  const model = useMemo(
    () =>
      sitesQ.data && networksQ.data && hostsQ.data && appliancesQ.data && vpnsQ.data && overviewQ.data && wifisQ.data && vipsQ.data && inLineQ.data
        ? buildInfraModel({
            sites: sitesQ.data,
            networks: networksQ.data,
            hosts: hostsQ.data,
            appliances: appliancesQ.data,
            vpns: vpnsQ.data,
            meshes: overviewQ.data.flatMap((o) => o.meshes),
            overviews: overviewQ.data,
            wifis: wifisQ.data,
            vips: vipsQ.data,
            inLine: inLineQ.data,
          })
        : null,
    [sitesQ.data, networksQ.data, hostsQ.data, appliancesQ.data, vpnsQ.data, overviewQ.data, wifisQ.data, vipsQ.data, inLineQ.data]
  );
  const shownSites = useMemo(() => (model ? (siteId ? model.sites.filter((s) => s.site.id === siteId) : model.sites) : []), [model, siteId]);
  const pathHost: HostOverview | undefined = hostId ? model?.hostById.get(hostId) : undefined;

  const scene = useMemo(() => {
    // The sheet is paper, not a drawing (#263).
    if (!model || view === "sheet") return null;
    const d = new Drawing(view, version, font);
    let answer: PathAnswer | null = null;
    if (view === "path") {
      // a host with networks at two sites has no site of its own: where its line is
      const s = pathHost && (model.sites.find((x) => x.site.id === pathHost.site_id) ?? model.sites.find((x) => lineHosts(model, x).some((l) => l.host.id === pathHost.id)));
      if (!pathHost || !s) return { elements: [], answer: null };
      answer = drawPath(d, model, s, pathHost, narrow);
    } else if (view === "logical") {
      drawLogical(d, model, shownSites);
    } else {
      const cabled = shownSites.filter(hasCabling);
      if (!cabled.length) return { elements: [], answer: null };
      drawSites(d, model, cabled, (s) => drawCablingSite(d, model, s, layout), t("scene.cablingTitle"), layout);
      cablingLegend(d, 1500, d.bbox().y + 20, cablingVlans(cabled), cablingLinkKinds(cabled), cabled.some((x) => x.appliances.some((a) => a.ports.some((p) => p.disabled))));
    }
    return { elements: d.els, answer };
    // The scene's words are drawn into it: a new language draws it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, view, layout, shownSites, pathHost, narrow, version, font, i18n.language]);

  const exporter = useRef<((k: ExportKind) => Promise<void>) | null>(null);
  const onReady = useCallback((fn: (k: ExportKind) => Promise<void>) => {
    exporter.current = fn;
  }, []);
  const [exporting, setExporting] = useState(false);
  // from the sites themselves: the picker stays while another site is read
  const sites = useMemo(() => [...(sitesQ.data ?? [])].sort(byName), [sitesQ.data]);
  const siteName = siteId ? sites.find((s) => s.id === siteId)?.name : null;
  const fileName = ["ipmaze", view, view === "path" ? pathHost?.hostname : (siteName ?? "all-sites")]
    .filter(Boolean)
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-");

  const hostItems = useMemo(() => (model ? [...model.hostById.values()] : []), [model]);
  const answer = scene?.answer;

  if (siteless) return <NoSiteAccess />;

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col px-4 pt-5 sm:px-7 md:h-full">
      <header className="flex flex-wrap items-center gap-3 pb-3">
        <h1 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight">
          {t("common:entities.infrastructure")}
          <span className="font-mono text-sm font-normal text-default-400">
            · {view === "path" ? t("page.pathOfAHost") : (siteName ?? t("common:counts.sites", { count: sites.length }))}
          </span>
        </h1>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Segmented label={t("page.view")} value={view} onChange={(v) => patch({ view: v })} options={VIEWS.map((v) => ({ id: v, label: t(`page.views.${v}`) }))} />
          {/* The sheet is paper (#263): the canvas theme and the drawing font mean
              nothing there, but they stay in place, disabled, so the toolbar
              keeps its shape. */}
          <Segmented
            label={t("page.canvasTheme")}
            value={canvasTheme}
            onChange={setCanvasTheme}
            options={CANVAS_THEMES.map((o) => ({ ...o, title: t(`page.canvasThemes.${o.id}`) }))}
            isDisabled={view === "sheet"}
            title={view === "sheet" ? t("page.sheetAlwaysLight") : undefined}
          />
          <Segmented
            label={t("page.drawingFont")}
            value={font}
            onChange={setFont}
            options={DRAWING_FONTS.map((f) => ({ id: f, label: "", icon: <FontSample font={f} />, title: t(`page.drawingFonts.${f}`) }))}
            isDisabled={view === "sheet"}
            title={view === "sheet" ? t("page.sheetOwnFont") : undefined}
          />
          {view === "sheet" ? (
            <Button variant="primary" className={ACTION_W} startContent={<Printer size={15} />} onPress={() => window.print()} isDisabled={!model}>
              {t("common:actions.print")}
            </Button>
          ) : (
            <Dropdown>
              <Dropdown.Trigger
                aria-label={t("page.exportDrawing")}
                isDisabled={!scene?.elements.length}
                className={`${ACTION_W} inline-flex h-10 items-center justify-center gap-1.5 rounded-full border border-foreground/[0.1] px-3.5 text-sm text-default-600 hover:border-foreground/25 disabled:opacity-50`}
              >
                {exporting ? <Spinner size="sm" /> : <Download size={15} />}
                {t("page.export")}
              </Dropdown.Trigger>
              <Dropdown.Popover placement="bottom end" className="min-w-[12rem] border border-foreground/[0.08] bg-content1/95 backdrop-blur-xl">
                <Dropdown.Menu
                  aria-label={t("page.exportAs")}
                  onAction={async (k) => {
                    setExporting(true);
                    try {
                      await exporter.current?.(k as ExportKind);
                    } finally {
                      setExporting(false);
                    }
                  }}
                >
                  {EXPORTS.map((e) => (
                    <Dropdown.Item key={e} id={e} textValue={t(`page.exports.${e}`)}>
                      {t(`page.exports.${e}`)}
                    </Dropdown.Item>
                  ))}
                </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>
          )}
        </div>
      </header>

      <div className="flex flex-col gap-2 pb-3 md:flex-row md:items-center">
        {view === "path" ? (
          <div className="w-full md:w-96">
            <EntityAutocomplete<HostOverview>
              id="infra-host"
              ariaLabel={t("common:fields.host")}
              placeholder={t("page.findHost")}
              items={hostItems}
              value={hostId ?? ""}
              onChange={(id) => patch({ host: id || null })}
              getKey={(h) => h.id}
              searchText={(h) => [h.hostname, ...h.interfaces.map((i) => i.ip ?? "")].join(" ")}
              getTitle={(h) => h.hostname}
              getDescription={(h) => [hostKindLabel(h.kind), h.interfaces.find((i) => i.ip)?.ip].filter(Boolean).join(" · ")}
              sortBy={(a, b) => a.hostname.localeCompare(b.hostname, locale(), { numeric: true })}
            />
          </div>
        ) : (
          <SelectInput
            aria-label={t("common:fields.site")}
            size="sm"
            value={siteId ?? ALL}
            onChange={(k) => patch({ site: k == null || k === ALL ? null : String(k) })}
            startContent={<MapPin size={13} className="text-default-400" />}
            className="w-full md:w-60"
          >
            {[
              <SelectItem key={ALL} id={ALL} textValue={t("page.allSites")}>
                {t("page.allSites")}
              </SelectItem>,
              ...sites.map((s) => (
                <SelectItem key={s.id} id={s.id} textValue={s.name}>
                  {s.name}
                </SelectItem>
              )),
            ]}
          </SelectInput>
        )}
        {view === "cabling" && (
          <Segmented
            size="sm"
            className="!h-8 max-md:self-start"
            label={t("page.layout")}
            value={layout}
            onChange={setLayout}
            options={CABLING_LAYOUTS.map((l) => ({ id: l, label: t(`page.layouts.${l}`) }))}
          />
        )}
        <p className="text-xs text-default-400 md:ml-auto">
          {view === "sheet" ? t("page.sheetHint") : t("page.drawingHint")}
        </p>
      </div>

      {view === "path" && answer && (
        <div className="mb-3 flex flex-wrap items-baseline gap-x-7 gap-y-1.5 rounded-[20px] border border-foreground/[0.06] bg-content1/70 px-5 py-3.5">
          <span>
            <b className="mr-1.5 font-mono text-lg font-semibold">{answer.ip}</b>
            <span className="text-xs text-default-400">{t("page.answer.address")}</span>
          </span>
          {answer.vlan != null && (
            <span>
              <b className="mr-1.5 text-lg font-semibold" style={{ color: vlanColor(answer.vlan) }}>
                VLAN {answer.vlan}
              </b>
              <span className="text-xs text-default-400">{t("page.answer.network")}</span>
            </span>
          )}
          {answer.gateway && (
            <span>
              <b className="mr-1.5 font-mono text-lg font-semibold">{answer.gateway}</b>
              <span className="text-xs text-default-400">{t("page.answer.gateway")}</span>
            </span>
          )}
          {answer.hops != null && (
            <span>
              <b className="mr-1.5 font-mono text-lg font-semibold">{answer.hops}</b>
              <span className="text-xs text-default-400">{t("page.answer.hops", { count: answer.hops })}</span>
            </span>
          )}
          <p className="basis-full text-[13px] text-default-600">
            {answer.node ? `${t("page.answer.vmOn", { node: answer.node.hostname })} ` : ""}
            {answer.note}
          </p>
        </div>
      )}

      {view === "sheet" && model && !error ? (
        <IpSheet model={model} sites={shownSites} version={version} />
      ) : (
        <div className="relative mb-4 min-h-[420px] flex-1 overflow-hidden rounded-[20px] border border-foreground/[0.08] max-md:-mx-4 max-md:rounded-none max-md:border-x-0">
          {loading ? (
            <div className="flex h-full items-center justify-center">
              <Spinner color="accent" size="lg" />
            </div>
          ) : error ? (
            <EmptyState
              icon={<Share2 size={24} />}
              title={t("page.loadFailed")}
              description={error.message}
              action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => [...queries, ...(failed ? siteQs : [])].forEach((q) => void q.refetch()) }}
            />
          ) : view === "cabling" && shownSites.length > 0 && !shownSites.some(hasCabling) ? (
            <EmptyState
              className="h-full"
              icon={<Cloud size={22} aria-hidden />}
              title={t("page.cloudNoCables")}
              description={t("page.cloudNoCablesHint")}
              action={{ label: t("page.openLogical"), onClick: () => patch({ view: "logical" }) }}
            />
          ) : view === "path" && !pathHost ? (
            <EmptyState
              className="h-full"
              icon={<Share2 size={22} aria-hidden />}
              title={t("page.pickHost")}
              description={t("page.pickHostHint")}
            />
          ) : (
            // Offline before the canvas was ever cached (a first visit, a
            // failed install): say so here, the page around keeps working.
            <ErrorBoundary
              resetKey={InfraCanvas}
              fallback={() => (
                <EmptyState
                  className="h-full"
                  icon={<Share2 size={22} aria-hidden />}
                  title={t("canvas.loadFailed")}
                  description={t("canvas.loadFailedHint")}
                  action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: retryCanvas }}
                />
              )}
            >
              <Suspense
                fallback={
                  <div className="flex h-full items-center justify-center">
                    <Spinner color="accent" size="lg" />
                  </div>
                }
              >
                <div className="absolute inset-0">
                  <InfraCanvas elements={scene?.elements ?? []} dark={canvasDark} fileName={fileName} onReady={onReady} />
                </div>
              </Suspense>
            </ErrorBoundary>
          )}
        </div>
      )}
    </div>
  );
}
