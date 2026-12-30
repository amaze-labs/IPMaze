import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { Network as NetworkIcon, RefreshCw, Trash2 } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { ApiError } from "@/api/client";
import { listAppliances } from "@/api/endpoints/appliances";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { deleteNetwork, listNetworkAddresses, listNetworkUsage, listNetworks } from "@/api/endpoints/networks";
import { listScans, SCANS_KEY } from "@/api/endpoints/scans";
import { deleteOverlay, listOverlayRoutes, listOverlays } from "@/api/endpoints/overlays";
import { getSiteOverview, listSites, siteOverviewKey } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import { listLabels } from "@/api/endpoints/labels";
import { listClusters } from "@/api/endpoints/clusters";
import type { Addressing, Network, NetworkUsage, Overlay, OverlayRoute } from "@/api/schemas";
import { NetworkListPane, type NetworkSort } from "@/components/networks/split/NetworkListPane";
import NetworkDetailPane from "@/components/networks/split/NetworkDetailPane";
import MeshDetailPane from "@/components/networks/split/MeshDetailPane";
import { MeshFormModal } from "@/components/networks/MeshFormModal";
import { invalidateMeshes } from "@/components/sites/MeshJoinModal";
import { NetworkFormModal } from "@/components/networks/NetworkFormModal";
import { HostFormModal } from "@/components/hosts/HostFormModal";
import { RegisterDevice, type Registering } from "@/components/scan/RegisterDevice";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ApplianceAddressesGoNote } from "@/components/common/ApplianceAddressesGoNote";
import { LinesGoNote } from "@/components/common/LinesGoNote";
import { EmptyState } from "@/components/common/EmptyState";
import { SplitListShell } from "@/components/common/SplitList";
import { useFullBleedLayout } from "@/components/layout/PageLayoutContext";
import { useTenant } from "@/auth/TenantContext";
import { useKeepSite, useSiteScopedFilters } from "@/lib/useSiteScope";
import { looksLikeIp } from "@/lib/ipSearch";
import { ipInCidr } from "@/lib/ip";
import { intToIp, ipToInt } from "@/lib/subnet";
import { aggregateUsage } from "@/lib/utilization";
import { scanOf } from "@/lib/scanFinds";
import { inDhcpPool, isMeshNetwork, networkWifis } from "@/lib/networks";
import { advertisedNetworkIds, deriveSupernets, overlayNetworkIds } from "@/lib/overlaySupernets";
import { usePageTitle } from "@/lib/pageTitle";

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
  const { t } = useTranslation(["networks", "common"]);
  const { networkId = null } = useParams<{ networkId: string }>();
  const navigate = useNavigate();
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
  /** A mesh range's owner (#343), by network id. */
  const meshOwners = useMemo(() => {
    const m = new Map<string, Overlay>();
    for (const o of overlays) if (o.network_id) m.set(o.network_id, o);
    return m;
  }, [overlays]);

  // `?site=` keeps the meshes with a router or an entry at that site: the
  // site overview's `meshes` (the site page's cache) says which.
  const siteOverviewQ = useQuery({
    queryKey: siteOverviewKey(filters.siteId ?? ""),
    queryFn: () => getSiteOverview(filters.siteId!),
    enabled: !!filters.siteId,
  });
  const meshesAtSite = useMemo(
    () => new Set((siteOverviewQ.data?.meshes ?? []).flatMap((m) => (m.network_id ? [m.network_id] : []))),
    [siteOverviewQ.data]
  );
  const scoped = useMemo(
    () =>
      filters.siteId
        ? networks.filter((n) => (isMeshNetwork(n) ? meshesAtSite.has(n.id) : n.site_id === filters.siteId))
        : networks,
    [networks, filters.siteId, meshesAtSite]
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
  const selectedMesh = !!selected && isMeshNetwork(selected);
  const selectedOwner = selected ? meshOwners.get(selected.id) : undefined;
  usePageTitle(selectedMesh ? (selectedOwner?.name ?? selected?.subnet) : selected?.subnet, t("common:entities.networks"));
  // Malformed ids and ids outside the caller's scope are both just "not in
  // the list": the list stays, the detail pane says so.
  const notFound = !!networkId && networkId !== deletedId && networksQ.isSuccess && !selected;

  const addressesQ = useQuery({
    queryKey: ["networks", selected?.id ?? null, "addresses"],
    queryFn: () => listNetworkAddresses(selected!.id),
    enabled: !!selected,
  });

  // What the scans found (#595), one query for every page that shows some of
  // it. Nothing here waits for a scanner: no scan, no answer yet and a refusal
  // look the same. A refresh that merely fails keeps what is shown.
  const scansQ = useQuery({ queryKey: SCANS_KEY, queryFn: listScans });
  const scansRefused = scansQ.error instanceof ApiError && scansQ.error.status >= 400 && scansQ.error.status < 500;
  const scan = scansRefused ? undefined : scanOf(scansQ.data, selected?.id);

  // ---- navigation (keeps ?site=) -------------------------------------------
  const keepSite = useKeepSite();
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

  // ---- an address to point at ----------------------------------------------
  // The global search opens a network found by an address as
  // `/networks/:id?ip=…` (#206): that address is highlighted on its map.
  const [sort, setSort] = useState<NetworkSort>("site");
  const [params] = useSearchParams();
  const ipParam = useMemo(() => {
    const raw = params.get("ip")?.trim() ?? "";
    if (!looksLikeIp(raw)) return null;
    // Canonical (`10.10.20.044` → `10.10.20.44`), the form the API returns.
    const n = ipToInt(raw);
    return Number.isNaN(n) ? null : intToIp(n);
  }, [params]);
  // The map also points at an address on a click; the link seeds it.
  const [highlightIp, setHighlightIp] = useState<string | null>(ipParam);
  useEffect(() => setHighlightIp(ipParam), [ipParam]);

  // A highlight only means something inside the network on screen (the map's
  // readout would otherwise offer "Add host here" for a foreign address).
  const shownHighlight = highlightIp && selected && ipInCidr(highlightIp, selected.subnet) ? highlightIp : null;

  // ---- modals ------------------------------------------------------------
  const [createOpen, setCreateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  // The row as it was on opening: the live one, changed by a refetch, would
  // reset the form under the user (#565).
  const [editing, setEditing] = useState<Network | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // State, never an inline literal: HostFormModal re-seeds on a new object.
  const [addHost, setAddHost] = useState<{ network_id: string; ip: string | null; addressing?: Addressing } | null>(null);
  const [registering, setRegistering] = useState<Registering | null>(null);
  // Fetched lazily, when "Add host here" first opens the form (the cache
  // keeps them afterwards).
  const labelsQ = useQuery({ queryKey: ["labels"], queryFn: listLabels, enabled: !!addHost });
  const clustersQ = useQuery({ queryKey: ["clusters"], queryFn: listClusters, enabled: !!addHost });

  // The Internet lines (#597) of the interfaces that go with the network; a
  // bond's own interface stays (#557), and so does its line. Read again each
  // time the dialog opens: it names what is about to go.
  const hostRowsQ = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview, enabled: deleteOpen, staleTime: 0 });
  const linesGoing = (hostRowsQ.data ?? [])
    .flatMap((h) => h.interfaces)
    .flatMap((i) => (i.network?.id === selected?.id && !i.represents_bond_id && i.uplink ? [i.uplink] : []));

  // The addresses of appliances on it (#624) go too.
  const applianceRowsQ = useQuery({ queryKey: ["appliances"], queryFn: listAppliances, enabled: deleteOpen, staleTime: 0 });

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
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      // Each Wi-Fi lists its networks (#576).
      queryClient.invalidateQueries({ queryKey: ["wifis"] });
      queryClient.invalidateQueries({ queryKey: ["topology"] });
      // The site overview aggregates this (allocation, hosts, appliances).
      queryClient.invalidateQueries({ queryKey: ["sites"] });
    },
  });

  // A mesh goes with its overlay (#343): deleting the overlay deletes its
  // range and the interfaces on it. The network DELETE would be a 409.
  const deleteMeshMutation = useMutation({
    mutationFn: (owner: Overlay) => deleteOverlay(owner.id),
    onSuccess: (_data, owner) => {
      if (owner.network_id) {
        setDeletedId(owner.network_id);
        queryClient.removeQueries({ queryKey: ["networks", owner.network_id, "addresses"], exact: true });
      }
      setDeleteOpen(false);
      navigate(keepSite("/networks"));
      // Out of the cached list at once, so its routes / sites queries are
      // unmounted and the invalidation can't refetch them into a 404.
      queryClient.setQueryData<Overlay[]>(["overlays"], (old) => old?.filter((o) => o.id !== owner.id));
      queryClient.removeQueries({ queryKey: ["overlays", owner.id] });
      invalidateMeshes(queryClient);
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      queryClient.invalidateQueries({ queryKey: ["topology"] });
    },
  });
  const meshIfaceCount = useMemo(
    () => (addressesQ.data ?? []).filter((a) => a.interface_id != null).length,
    [addressesQ.data]
  );

  // Undefined until both the networks and their usage are in: before that
  // "0 networks in 0 sites, 0% used" would be a false statement.
  const aggregate = useMemo(() => {
    if (!networksQ.isSuccess || !usageQ.isSuccess) return undefined;
    // A mesh VPN's range (#343) is in no site and counts in no total: a
    // 100.64.0.0/10 would also drown the percentage.
    const siteNets = scoped.filter((n) => !isMeshNetwork(n));
    const a = aggregateUsage(siteNets.map((n) => usageById.get(n.id)).filter((u): u is NetworkUsage => !!u));
    const sites = new Set(siteNets.flatMap((n) => (n.site_id ? [n.site_id] : [])));
    return { networks: siteNets.length, sites: sites.size, percent: a.percent };
  }, [scoped, usageById, networksQ.isSuccess, usageQ.isSuccess]);

  const onAddHostAtList = useCallback((n: Network, ip: string | null) => setAddHost({ network_id: n.id, ip }), []);
  const onAddHostAtDetail = useCallback(
    (ip: string | null) => {
      if (!selected) return;
      // In the pool the server hands the address out: a host that always has
      // it is on a DHCP reservation (#715).
      setAddHost({ network_id: selected.id, ip, addressing: ip && inDhcpPool(selected, ip) ? "reserved" : "static" });
    },
    [selected]
  );
  const backToList = useCallback(() => navigate(keepSite("/networks")), [navigate, keepSite]);

  // ---- render ------------------------------------------------------------
  let listPane: ReactNode;
  if (networksQ.isLoading || sitesQ.isLoading) {
    listPane = <SplitListShell title={t("common:entities.networks")} label={t("listLabel")} />;
  } else if (networksQ.isError || sitesQ.isError) {
    listPane = (
      <SplitListShell title={t("common:entities.networks")} label={t("listLabel")}>
        <EmptyState
          icon={<NetworkIcon size={24} />}
          title={t("page.loadError")}
          description={((networksQ.error ?? sitesQ.error) as Error | null)?.message}
          action={{
            label: t("common:actions.retry"),
            icon: <RefreshCw size={14} />,
            onClick: () => {
              networksQ.refetch();
              sitesQ.refetch();
              usageQ.refetch();
            },
          }}
        />
      </SplitListShell>
    );
  } else {
    listPane = (
      <NetworkListPane
        networks={scoped}
        sites={sites}
        usageById={usageById}
        supernets={supernets}
        advertisedIds={advertisedIds}
        overlayIds={overlayIds}
        meshOwners={meshOwners}
        selectedId={networkId}
        onSelect={select}
        sort={sort}
        onSortChange={setSort}
        siteId={filters.siteId}
        onSiteChange={onSiteChange}
        totalNetworks={networks.length}
        canWrite={canWrite}
        onAdd={() => setCreateOpen(true)}
        onAddHostAt={onAddHostAtList}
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
        ) : selected && selectedMesh ? (
          <MeshDetailPane
            network={selected}
            owner={selectedOwner}
            sites={sites}
            addresses={addressesQ.data ?? []}
            addressesLoading={addressesQ.isLoading}
            highlightIp={shownHighlight}
            onHighlight={setHighlightIp}
            canWrite={canWrite}
            onEdit={() => setEditOpen(true)}
            onDelete={() => setDeleteOpen(true)}
            onBack={backToList}
          />
        ) : (
          <NetworkDetailPane
            network={selected}
            notFound={notFound}
            site={sites.find((s) => s.id === selected?.site_id)}
            wifis={networkWifis(selected, wifis)}
            usage={selected ? usageById.get(selected.id) : undefined}
            addresses={addressesQ.data ?? []}
            addressesLoading={addressesQ.isLoading}
            scan={scan}
            advertised={!!selected && advertisedIds.has(selected.id)}
            overlay={!!selected && overlayIds.has(selected.id)}
            highlightIp={shownHighlight}
            onHighlight={setHighlightIp}
            aggregate={aggregate}
            canWrite={canWrite}
            onEdit={() => {
              setEditing(selected);
              setEditOpen(true);
            }}
            onDelete={() => setDeleteOpen(true)}
            onAddHostAt={onAddHostAtDetail}
            onRegister={setRegistering}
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
      {/* A mesh range is never edited as a network: its Edit is the mesh's. */}
      <NetworkFormModal
        isOpen={editOpen && !selectedMesh}
        onClose={() => setEditOpen(false)}
        network={selectedMesh ? null : editing}
        sites={sites}
        wifis={wifis}
      />
      <MeshFormModal
        isOpen={editOpen && selectedMesh && !!selectedOwner && !selectedOwner.external_source}
        onClose={() => setEditOpen(false)}
        overlay={selectedOwner ?? null}
      />
      <HostFormModal
        isOpen={!!addHost}
        onClose={() => setAddHost(null)}
        host={null}
        labels={labelsQ.data ?? []}
        clusters={clustersQ.data ?? []}
        initialInterface={addHost}
      />
      {registering && <RegisterDevice {...registering} onClose={() => setRegistering(null)} />}
      <ConfirmDialog
        isOpen={deleteOpen && selectedMesh}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => selectedOwner && !selectedOwner.external_source && deleteMeshMutation.mutate(selectedOwner)}
        title={
          <Trans
            t={t}
            i18nKey="meshPane.delete.title"
            values={{ mesh: selectedOwner?.name }}
            components={{ mono: <span className="font-mono" /> }}
          />
        }
        description={
          <>
            {t("meshPane.delete.description", { count: meshIfaceCount })}
            <LinesGoNote lines={linesGoing} unknown={hostRowsQ.isError} />
          </>
        }
        confirmLabel={t("meshPane.delete.confirm")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMeshMutation.isPending}
        isChecking={hostRowsQ.isFetching}
      />
      <ConfirmDialog
        isOpen={deleteOpen && !selectedMesh}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => selected && deleteMutation.mutate(selected.id)}
        title={
          <Trans
            t={t}
            i18nKey="page.delete.title"
            values={{ subnet: selected?.subnet }}
            components={{ mono: <span className="font-mono" /> }}
          />
        }
        description={
          <>
            <Trans
              t={t}
              i18nKey="page.delete.description"
              components={{ strong: <span className="text-foreground font-medium" /> }}
            />
            <LinesGoNote lines={linesGoing} unknown={hostRowsQ.isError} />
            <ApplianceAddressesGoNote
              appliances={applianceRowsQ.data ?? []}
              networkIds={new Set(selected ? [selected.id] : [])}
              unknown={applianceRowsQ.isError}
            />
          </>
        }
        confirmLabel={t("page.delete.confirm")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
        isChecking={hostRowsQ.isFetching}
      />
    </div>
  );
}
