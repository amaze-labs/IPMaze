import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { Network as NetworkIcon, RefreshCw, Trash2 } from "lucide-react";

import { deleteNetwork, listNetworkAddresses, listNetworkUsage, listNetworks } from "@/api/endpoints/networks";
import { listOverlayRoutes, listOverlays } from "@/api/endpoints/overlays";
import { listSites } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import { listLabels } from "@/api/endpoints/labels";
import { listClusters } from "@/api/endpoints/clusters";
import type { Network, NetworkUsage, OverlayRoute } from "@/api/schemas";
import { NetworkListPane, type IpSearchHit, type NetworkSort } from "@/components/networks/split/NetworkListPane";
import NetworkDetailPane from "@/components/networks/split/NetworkDetailPane";
import { NetworkFormModal } from "@/components/networks/NetworkFormModal";
import { HostFormModal } from "@/components/hosts/HostFormModal";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { useFullBleedLayout } from "@/components/layout/PageLayoutContext";
import { useTenant } from "@/auth/TenantContext";
import { SITE_PARAM, useSiteScopedFilters } from "@/lib/useSiteScope";
import { findOwningNetwork, looksLikeIp } from "@/lib/ipSearch";
import { ipInCidr } from "@/lib/ip";
import { intToIp, ipToInt } from "@/lib/subnet";
import { aggregateUsage } from "@/lib/utilization";
import { advertisedNetworkIds, deriveSupernets, overlayNetworkIds } from "@/lib/overlaySupernets";

interface Filters {
  siteId: string | null;
}

/** Module-level so useQueries memoises it: the routes array keeps its
 *  identity until a route query's data changes. */
const flattenRoutes = (results: { data?: OverlayRoute[] }[]): OverlayRoute[] =>
  results.flatMap((r) => r.data ?? []);

/** Same breakpoint as Tailwind's `md:`, where both panes are on screen. */
const SPLIT_MEDIA = "(min-width: 768px)";
const isSplit = () => typeof window !== "undefined" && window.matchMedia?.(SPLIT_MEDIA).matches === true;

/**
 * Networks split view: the list pane on the left, the selected network on
 * the right. The selection IS the route (`/networks/:networkId`), and
 * `?site=` narrows the list only — a deep link to a network of another
 * site still shows it in the detail pane.
 */
export function NetworksPage() {
  useFullBleedLayout();
  const { networkId = null } = useParams<{ networkId: string }>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const [filters, setFilters] = useSiteScopedFilters<Filters>({ siteId: null });
  const onSiteChange = useCallback((siteId: string | null) => setFilters({ siteId }), [setFilters]);

  // ---- data --------------------------------------------------------------
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  const usageQ = useQuery({ queryKey: ["networks", "usage"], queryFn: listNetworkUsage });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const wifisQ = useQuery({ queryKey: ["wifis"], queryFn: listWifis });
  const overlaysQ = useQuery({ queryKey: ["overlays"], queryFn: listOverlays });
  const routes = useQueries({
    queries: (overlaysQ.data ?? []).map((o) => ({
      queryKey: ["overlays", o.id, "routes"],
      queryFn: () => listOverlayRoutes(o.id),
    })),
    combine: flattenRoutes,
  });

  const networks = useMemo(() => networksQ.data ?? [], [networksQ.data]);
  const sites = useMemo(() => sitesQ.data ?? [], [sitesQ.data]);
  const wifis = useMemo(() => wifisQ.data ?? [], [wifisQ.data]);
  const overlays = useMemo(() => overlaysQ.data ?? [], [overlaysQ.data]);
  const usageById = useMemo(
    () => new Map<string, NetworkUsage>((usageQ.data ?? []).map((u) => [u.network_id, u])),
    [usageQ.data]
  );
  const supernets = useMemo(() => deriveSupernets(routes, overlays, networks), [routes, overlays, networks]);
  const advertisedIds = useMemo(() => advertisedNetworkIds(routes), [routes]);
  const overlayIds = useMemo(() => overlayNetworkIds(overlays), [overlays]);

  const scoped = useMemo(
    () => (filters.siteId ? networks.filter((n) => n.site_id === filters.siteId) : networks),
    [networks, filters.siteId]
  );
  // A network just deleted here stops being selected at once, before the
  // navigation back to the list renders (it runs in a transition): its
  // addresses query must not refetch into a 404 meanwhile.
  // It stays "deleted" until the route has moved on AND the refetched list
  // no longer has it, so a search hit on it cannot refetch it either.
  const [deletedId, setDeletedId] = useState<string | null>(null);
  useEffect(() => {
    if (deletedId && networkId !== deletedId && !networks.some((n) => n.id === deletedId)) setDeletedId(null);
  }, [networkId, deletedId, networks]);
  // Looked up in ALL networks, not the scoped ones: `?site=A` with a
  // selected network of site B keeps B in the detail pane.
  const selected = networkId === deletedId ? null : (networks.find((n) => n.id === networkId) ?? null);
  // Malformed ids and ids outside the caller's scope are both just "not in
  // the list": the list stays, the detail pane says so.
  const notFound = !!networkId && networkId !== deletedId && networksQ.isSuccess && !selected;

  const addressesQ = useQuery({
    queryKey: ["networks", selected?.id ?? null, "addresses"],
    queryFn: () => listNetworkAddresses(selected!.id),
    enabled: !!selected,
  });

  // ---- navigation (keeps ?site=) -------------------------------------------
  const siteParam = params.get(SITE_PARAM);
  const keepSite = useCallback(
    (path: string) => (siteParam ? `${path}?${SITE_PARAM}=${encodeURIComponent(siteParam)}` : path),
    [siteParam]
  );
  const select = useCallback(
    (id: string, replace = false) => navigate(keepSite(`/networks/${id}`), { replace }),
    [navigate, keepSite]
  );

  // Phones show one pane at a time on the window's scroll: open a network at
  // its top, and come back to the list where it was left. Layout effect, so
  // it runs before the detail's own scroll-to-highlight.
  const listScrollY = useRef(0);
  const networkIdRef = useRef(networkId);
  networkIdRef.current = networkId;
  useEffect(() => {
    if (networkId) return;
    const onScroll = () => {
      // A late scroll event after opening a network (the scroll-to-top
      // below) must not overwrite the list position with 0.
      if (networkIdRef.current) return;
      listScrollY.current = window.scrollY;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [networkId]);
  const prevNetworkId = useRef(networkId);
  useLayoutEffect(() => {
    const prev = prevNetworkId.current;
    prevNetworkId.current = networkId;
    if (prev === networkId || isSplit()) return;
    window.scrollTo(0, networkId ? 0 : listScrollY.current);
  }, [networkId]);

  // ---- search ------------------------------------------------------------
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<NetworkSort>("site");
  const [highlightIp, setHighlightIp] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const trimmed = search.trim();
  // Canonical once (`10.10.20.044` → `10.10.20.44`): the owner compare, the
  // highlight and the answer all use the form the API returns. Anything that
  // is not a valid IPv4 (IPv6, `999.1.1.1`) stays as typed and simply finds
  // no network.
  const ipQuery = useMemo(() => {
    if (!looksLikeIp(trimmed)) return null;
    const n = ipToInt(trimmed);
    return Number.isNaN(n) ? trimmed : intToIp(n);
  }, [trimmed]);
  // Searched across every network, so an IP of another site still resolves.
  // A network being deleted is no hit: its addresses would refetch into a 404.
  const hitNetwork = useMemo(() => {
    const n = ipQuery ? findOwningNetwork(ipQuery, networks) : null;
    return n && n.id === deletedId ? null : n;
  }, [ipQuery, networks, deletedId]);
  // The owner comes from the HIT network's addresses, which is the selected
  // network's query whenever the two are the same (one cache entry).
  const hitAddressesQ = useQuery({
    queryKey: ["networks", hitNetwork?.id ?? null, "addresses"],
    queryFn: () => listNetworkAddresses(hitNetwork!.id),
    enabled: !!hitNetwork,
  });
  const searchHit: IpSearchHit | null = useMemo(() => {
    if (!ipQuery) return null;
    const address = hitNetwork ? hitAddressesQ.data?.find((a) => a.ip === ipQuery) ?? null : null;
    const pending = !!hitNetwork && hitAddressesQ.isLoading;
    // A failed owner lookup is not "free" either, and not "checking…" forever:
    // it says so (a refetch that succeeds clears it).
    const failed = !!hitNetwork && !address && hitAddressesQ.isError;
    return { ip: ipQuery, network: hitNetwork, address, pending, failed };
  }, [ipQuery, hitNetwork, hitAddressesQ.data, hitAddressesQ.isLoading, hitAddressesQ.isError]);

  // A dotted quad selects its network — once per query, so clicking another
  // row afterwards is not undone. `replace`: typing an address is not a trail
  // of history entries. On phones the list IS the page, so the selection
  // there waits for Enter (below) instead of whisking the search box away.
  // Refs, not deps: `navigate` (hence `select`) changes identity on every
  // navigation, and re-running this on a row click would bounce the
  // selection straight back to the search hit.
  const selectRef = useRef(select);
  selectRef.current = select;
  const hitNetworkId = hitNetwork?.id ?? null;
  const hitNetworkIdRef = useRef(hitNetworkId);
  hitNetworkIdRef.current = hitNetworkId;
  const prevIpQuery = useRef<string | null>(null);
  useEffect(() => {
    const had = prevIpQuery.current;
    prevIpQuery.current = ipQuery;
    if (!ipQuery) {
      if (had) setHighlightIp(null);
      return;
    }
    setHighlightIp(hitNetworkId ? ipQuery : null);
    if (hitNetworkId && hitNetworkId !== networkIdRef.current && isSplit()) selectRef.current(hitNetworkId, true);
  }, [ipQuery, hitNetworkId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      // A modal owns the keyboard: "/" must not pull focus out from under it.
      if (el?.closest('[role="dialog"], [role="alertdialog"]')) return;
      const inSearch = el === searchInputRef.current;
      const typing =
        el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement | null)?.isContentEditable;
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // Capture phase + stop: the app-wide "/" (search palette) must not
        // also open on top of the list's own search box.
        e.preventDefault();
        e.stopPropagation();
        searchInputRef.current?.focus();
      } else if (e.key === "Escape" && inSearch) {
        setSearch("");
        setHighlightIp(null);
      } else if (e.key === "Enter" && inSearch) {
        const id = hitNetworkIdRef.current;
        // Already open: a second push would only duplicate the history entry.
        if (id && id !== networkIdRef.current) selectRef.current(id);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // A highlight only means something inside the network on screen (the map's
  // readout would otherwise offer "Add host here" for a foreign address).
  const shownHighlight = highlightIp && selected && ipInCidr(highlightIp, selected.subnet) ? highlightIp : null;

  // ---- modals ------------------------------------------------------------
  const [createOpen, setCreateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // State, never an inline literal: HostFormModal re-seeds on a new object.
  const [addHost, setAddHost] = useState<{ network_id: string; ip: string | null } | null>(null);
  // Fetched lazily, when "Add host here" first opens the form (the cache
  // keeps them afterwards).
  const labelsQ = useQuery({ queryKey: ["labels"], queryFn: listLabels, enabled: !!addHost });
  const clustersQ = useQuery({ queryKey: ["clusters"], queryFn: listClusters, enabled: !!addHost });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteNetwork(id),
    onSuccess: (_data, id) => {
      setDeletedId(id);
      setDeleteOpen(false);
      navigate(keepSite("/networks"));
      queryClient.removeQueries({ queryKey: ["networks", id, "addresses"], exact: true });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["vips"] });
      queryClient.invalidateQueries({ queryKey: ["topology"] });
      // The site overview aggregates this (allocation, hosts, appliances).
      queryClient.invalidateQueries({ queryKey: ["sites"] });
    },
  });

  const aggregate = useMemo(() => {
    const a = aggregateUsage(scoped.map((n) => usageById.get(n.id)).filter((u): u is NetworkUsage => !!u));
    return { networks: scoped.length, sites: new Set(scoped.map((n) => n.site_id)).size, percent: a.percent };
  }, [scoped, usageById]);

  const onAddHostAtList = useCallback((n: Network, ip: string | null) => setAddHost({ network_id: n.id, ip }), []);
  const onAddHostAtDetail = useCallback(
    (ip: string | null) => {
      if (selected) setAddHost({ network_id: selected.id, ip });
    },
    [selected]
  );
  const backToList = useCallback(() => navigate(keepSite("/networks")), [navigate, keepSite]);

  // ---- render ------------------------------------------------------------
  let listPane: ReactNode;
  if (networksQ.isLoading || sitesQ.isLoading) {
    listPane = (
      <PaneShell>
        <div className="flex flex-1 items-center justify-center py-24">
          <Spinner color="accent" size="lg" />
        </div>
      </PaneShell>
    );
  } else if (networksQ.isError || sitesQ.isError) {
    listPane = (
      <PaneShell>
        <EmptyState
          icon={<NetworkIcon size={24} />}
          title="Couldn't load networks"
          description={((networksQ.error ?? sitesQ.error) as Error | null)?.message}
          action={{
            label: "Retry",
            icon: <RefreshCw size={14} />,
            onClick: () => {
              networksQ.refetch();
              sitesQ.refetch();
              usageQ.refetch();
            },
          }}
        />
      </PaneShell>
    );
  } else {
    listPane = (
      <NetworkListPane
        networks={scoped}
        sites={sites}
        wifis={wifis}
        usageById={usageById}
        supernets={supernets}
        advertisedIds={advertisedIds}
        overlayIds={overlayIds}
        selectedId={networkId}
        onSelect={select}
        search={search}
        onSearchChange={setSearch}
        searchHit={searchHit}
        sort={sort}
        onSortChange={setSort}
        siteId={filters.siteId}
        onSiteChange={onSiteChange}
        totalSites={aggregate.sites}
        canWrite={canWrite}
        onAdd={() => setCreateOpen(true)}
        onAddHostAt={onAddHostAtList}
        searchInputRef={searchInputRef}
      />
    );
  }

  const detailOnPhone = !!networkId;
  return (
    // md+: the shell's full-bleed column is the viewport, so each pane
    // scrolls on its own. Phones: one pane at a time, on the page scroll.
    <div className="flex w-full flex-1 min-h-0">
      <div className={detailOnPhone ? "hidden md:flex md:min-h-0 md:flex-col" : "flex w-full flex-col md:w-auto md:min-h-0"}>
        {listPane}
      </div>
      <div
        className={
          detailOnPhone
            ? "flex min-w-0 flex-1 flex-col md:min-h-0"
            : "hidden md:flex md:min-h-0 md:min-w-0 md:flex-1 md:flex-col"
        }
      >
        {networksQ.isLoading && networkId ? (
          <div className="flex flex-1 items-center justify-center py-24">
            <Spinner color="accent" size="lg" />
          </div>
        ) : (
          <NetworkDetailPane
            network={selected}
            notFound={notFound}
            site={sites.find((s) => s.id === selected?.site_id)}
            wifi={wifis.find((w) => w.id === selected?.wifi_id)}
            usage={selected ? usageById.get(selected.id) : undefined}
            addresses={addressesQ.data ?? []}
            addressesLoading={addressesQ.isLoading}
            advertised={!!selected && advertisedIds.has(selected.id)}
            overlay={!!selected && overlayIds.has(selected.id)}
            highlightIp={shownHighlight}
            onHighlight={setHighlightIp}
            aggregate={aggregate}
            canWrite={canWrite}
            onEdit={() => setEditOpen(true)}
            onDelete={() => setDeleteOpen(true)}
            onAddHostAt={onAddHostAtDetail}
            onBack={backToList}
          />
        )}
      </div>

      <NetworkFormModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        network={null}
        sites={sites}
        wifis={wifis}
        onCreated={(n: Network) => select(n.id)}
        defaultSiteId={filters.siteId}
      />
      <NetworkFormModal
        isOpen={editOpen}
        onClose={() => setEditOpen(false)}
        network={selected}
        sites={sites}
        wifis={wifis}
      />
      <HostFormModal
        isOpen={!!addHost}
        onClose={() => setAddHost(null)}
        host={null}
        labels={labelsQ.data ?? []}
        clusters={clustersQ.data ?? []}
        initialInterface={addHost}
      />
      <ConfirmDialog
        isOpen={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => selected && deleteMutation.mutate(selected.id)}
        title={`Delete "${selected?.subnet ?? ""}"?`}
        description={
          <>
            This will permanently remove the network and{" "}
            <span className="text-foreground font-medium">cascade-delete</span> all interfaces inside it. This action
            cannot be undone.
          </>
        }
        confirmLabel="Delete network"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </div>
  );
}

/** Same frame as NetworkListPane, for its loading and error states. */
function PaneShell({ children }: { children: ReactNode }) {
  return (
    <section
      aria-label="Network list"
      className="flex h-full min-h-0 w-full flex-col bg-content1 md:w-[380px] md:shrink-0 md:border-r md:border-foreground/[0.06]"
    >
      {children}
    </section>
  );
}
