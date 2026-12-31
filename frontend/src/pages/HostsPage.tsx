import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { Layers, MapPin, Plus, RefreshCw, Server } from "lucide-react";

import { SubnetPlace } from "@/components/common/SubnetPlace";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { listLabels } from "@/api/endpoints/labels";
import { listClusters } from "@/api/endpoints/clusters";
import { listSites } from "@/api/endpoints/sites";
import type { Cluster, Host, HostOverview, Label, Ref } from "@/api/schemas";
import { useSiteAccess } from "@/auth/siteAccess";
import { EmptyState, NoMatches } from "@/components/common/EmptyState";
import { NoSiteAccess } from "@/components/common/NoSiteAccess";
import { listCount } from "@/components/common/SplitList";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { HostFormModal } from "@/components/hosts/HostFormModal";
import { HostsToolbar, type HostsDensity, type HostsView } from "@/components/hosts/HostsToolbar";
import { HostFlatTable, type HostSort } from "@/components/hosts/flat/HostFlatTable";
import type { FlatColumns } from "@/components/hosts/flat/HostFlatRow";
import { HostSplitDetail } from "@/components/hosts/split/HostSplitDetail";
import { HostSplitNav } from "@/components/hosts/split/HostSplitNav";
import { HostTree } from "@/components/hosts/tree/HostTree";
import { useHostsFilters } from "@/components/hosts/useHostsFilters";
import { PAGE_COLUMN, PAGE_TOP, useFullBleedLayout } from "@/components/layout/PageLayoutContext";
import { Button } from "@/components/ui/Button";
import { ALL_PICK, hostsUnder, networksBySite, onNetwork, onNoNetwork, parsePick, pickSite, type SitePickNode } from "@/lib/hostSplit";
import { buildHostTree, parentKeys, visibleWithContext } from "@/lib/hostTree";
import { usePersistedChoice } from "@/lib/usePersistedChoice";
import { locale } from "@/i18n";
import { cn } from "@/lib/utils";
import { usePageTitle } from "@/lib/pageTitle";

// Flat is gone (#524): a browser that stored it opens the Tree.
const VIEWS = ["tree", "split"] as const;
const DENSITIES = ["comfortable", "compact"] as const;
const NO_ROWS: HostOverview[] = [];
const NO_LABELS: Label[] = [];
const NO_CLUSTERS: Cluster[] = [];
const NO_KEYS: ReadonlySet<string> = new Set();
/** The Split pane is narrow: its navigator says the site, the inline panel
 *  the MAC and the labels (#260). */
const SPLIT_HIDE: readonly (keyof FlatColumns)[] = ["site", "mac", "labels"];
const SPLIT_HIDE_ALL: readonly (keyof FlatColumns)[] = ["mac", "labels"];
/** `?group=`: the Split pick under (or instead of) the `?site=` scope. */
const GROUP_PARAM = "group";
const BY_NAME: HostSort = { key: "hostname", dir: "asc" };
const BY_ADDRESS: HostSort = { key: "ip", dir: "asc" };

/** The editor takes the write model; the overview row carries every field
 *  it reads. Built once per pencil press and kept in state, so a background
 *  refetch never resets a form that is being edited. */
function hostFromOverview(row: HostOverview): Host {
  return {
    id: row.id,
    hostname: row.hostname,
    description: row.description,
    label_ids: row.labels.map((l) => l.id),
    kind: row.kind,
    role: row.role,
    ssh_options: row.ssh_options,
    cluster_id: row.cluster?.id ?? null,
    parent_host_id: row.parent_host_id,
    parent_host_ids: row.parent_host_ids,
    user_id: null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    external_source: row.external_source,
    external_id: row.external_id,
  };
}

export function HostsPage() {
  const { t } = useTranslation(["hosts", "common", "networks"]);
  usePageTitle(t("common:entities.hosts"));
  const { canAdd: canWrite, canChange, siteless } = useSiteAccess();

  const overviewQuery = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const rows = overviewQuery.data ?? NO_ROWS;
  const sites = useMemo(() => sitesQuery.data ?? [], [sitesQuery.data]);

  // Stable maps and resolvers: the flat rows are memoised on them.
  const hostsById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const sitesMap = useMemo(() => new Map(sites.map((s) => [s.id, { name: s.name, color: s.color }])), [sites]);
  const siteNameById = useCallback((id: string) => sitesMap.get(id)?.name, [sitesMap]);

  const f = useHostsFilters(rows, siteNameById);
  const { filters, patch } = f;

  const [view, setView] = usePersistedChoice<HostsView>("ipmaze.hosts.view", VIEWS, "tree");
  const [density, setDensity] = usePersistedChoice<HostsDensity>("ipmaze.hosts.density", DENSITIES, "compact");
  // The Split table's sort; until the user picks one, a network is read by
  // address and everything else by hostname (#524).
  const [sortChoice, setSort] = useState<HostSort | null>(null);
  const [collapsedTree, setCollapsedTree] = useState<Set<string>>(() => new Set());
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [openPanelId, setOpenPanelId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editingHost, setEditingHost] = useState<Host | null>(null);

  // The editor's pickers, fetched when it first opens (then cached).
  const modalOpen = createOpen || editingHost !== null;
  const labelsQuery = useQuery({ queryKey: ["labels"], queryFn: listLabels, enabled: modalOpen });
  const clustersQuery = useQuery({ queryKey: ["clusters"], queryFn: listClusters, enabled: modalOpen });
  const lookupsReady = (!!labelsQuery.data || labelsQuery.isError) && (!!clustersQuery.data || clustersQuery.isError);
  // Pressed, waiting on the pickers: the button that asked says so.
  const createPending = createOpen && !lookupsReady;
  const editPendingId = editingHost !== null && !lookupsReady ? editingHost.id : null;

  // ---- tree -------------------------------------------------------------
  const fullTree = useMemo(() => buildHostTree(f.scopedRows, sitesMap, hostsById), [f.scopedRows, sitesMap, hostsById]);
  const shown = useMemo(
    () => (f.matchActive ? visibleWithContext(fullTree, f.match) : { tree: fullTree, dimmed: NO_KEYS, expand: NO_KEYS }),
    [f.matchActive, f.match, fullTree]
  );
  // Collapse all closes every parent of the FULL tree, so clearing a filter
  // afterwards does not reopen the branches it had hidden.
  const allParents = useMemo(() => parentKeys(fullTree), [fullTree]);
  const shownParents = useMemo(() => parentKeys(shown.tree), [shown.tree]);
  // Everything is open by default; the set records what the user closed.
  const expanded = useMemo(() => new Set(shownParents.filter((k) => !collapsedTree.has(k))), [shownParents, collapsedTree]);

  // A new filter opens the paths to what it found.
  const toOpen = useRef<string[]>([]);
  toOpen.current = [...shown.expand];
  const matchSignature = [filters.search.trim(), filters.kind, filters.labelIds.join(), filters.mirrored].join("|");
  useEffect(() => {
    const keys = toOpen.current;
    if (keys.length === 0) return;
    setCollapsedTree((prev) => (keys.some((k) => prev.has(k)) ? new Set([...prev].filter((k) => !keys.includes(k))) : prev));
  }, [matchSignature]);

  // ---- callbacks (stable: rows are memoised) ------------------------------
  const toggleTree = useCallback(
    (key: string) =>
      setCollapsedTree((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
    []
  );
  const toggleGroup = useCallback(
    (key: string) =>
      setCollapsedGroups((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
    []
  );
  const togglePanel = useCallback((id: string) => setOpenPanelId((prev) => (prev === id ? null : id)), []);
  const onEdit = useCallback((row: HostOverview) => setEditingHost(hostFromOverview(row)), []);
  const closeCreate = useCallback(() => setCreateOpen(false), []);
  const closeEdit = useCallback(() => setEditingHost(null), []);

  // ---- counts and pills ---------------------------------------------------
  const labels = useMemo(() => {
    const m = new Map<string, Ref>();
    for (const r of rows) for (const l of r.labels) m.set(l.id, l);
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, locale(), { sensitivity: "base" }));
  }, [rows]);
  const scoped = filters.siteId !== null;
  const siteOwn = scoped ? f.scopedRows.filter((r) => r.site_id === filters.siteId).length : 0;
  const scopeName = filters.siteId ? siteNameById(filters.siteId) : undefined;
  const narrowed = f.matchActive || scoped;
  const count = narrowed ? `${f.matched.length} / ${rows.length}` : String(rows.length);
  const showAllSites = { label: t("page.showAllSites"), icon: <Layers size={16} />, onClick: () => patch({ siteId: null }) };

  // ---- split (#260) -------------------------------------------------------
  // The navigator lists every site the pills leave, whatever `?site=` says:
  // the scope IS its pick. Same tree as the Tree view, so nothing is placed
  // differently.
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const splitRows = useMemo(() => rows.filter(f.match), [rows, f.match]);
  // Placed over every row, so a node the filters leave out still holds its VM
  // where it runs, as in the Tree; counts and lists are of the matches only.
  const placedTree = useMemo(() => buildHostTree(rows, sitesMap, hostsById), [rows, sitesMap, hostsById]);
  const splitTree = useMemo(
    () =>
      placedTree.flatMap((n) => {
        if (n.type !== "site") return [];
        const hosts = hostsUnder(n).filter(f.match).length;
        return hosts > 0 ? [{ ...n, hosts }] : [];
      }),
    [placedTree, f.match]
  );
  // Each site's networks (#524) and its hosts on none, for the navigator.
  const splitNetworks = useMemo(() => networksBySite(splitRows), [splitRows]);
  const splitNoNetwork = useMemo(() => {
    const m = new Map<string, number>();
    for (const n of splitTree) {
      if (n.type !== "site" || !n.siteId) continue;
      const c = hostsUnder(n).filter((r) => f.match(r) && onNoNetwork(r)).length;
      if (c > 0) m.set(n.siteId, c);
    }
    return m;
  }, [splitTree, f.match]);
  // A `?group=` left behind by the Tree (it changes `?site=` only) counts
  // only while it sits in the current site.
  const groupParam = params.get(GROUP_PARAM);
  const group = groupParam !== null && pickSite(groupParam) === filters.siteId ? groupParam : null;
  const selectedKey = group ?? (filters.siteId ? `site:${filters.siteId}` : null);
  /** A pick keeps every other param (`?label=`); a site's own pick is its
   *  `?site=` alone, so the sidebar hand-off and the Tree scope agree. */
  const pickTo = useCallback(
    (key: string, siteId: string | null) => {
      const next = new URLSearchParams(params);
      if (siteId) next.set("site", siteId);
      else next.delete("site");
      if (key === `site:${siteId}`) next.delete(GROUP_PARAM);
      else next.set(GROUP_PARAM, key);
      return { search: `?${next}` };
    },
    [params]
  );
  const closePick = useCallback(() => {
    const next = new URLSearchParams(params);
    next.delete("site");
    next.delete(GROUP_PARAM);
    navigate({ search: `?${next}` });
  }, [params, navigate]);

  let body;
  if (overviewQuery.isLoading || sitesQuery.isLoading) {
    body = (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  } else if (overviewQuery.isError || sitesQuery.isError) {
    body = (
      <EmptyState
        icon={<Server size={24} />}
        title={t("page.loadError")}
        description={((overviewQuery.error ?? sitesQuery.error) as Error).message}
        action={{
          label: t("common:actions.retry"),
          icon: <RefreshCw size={14} />,
          onClick: () => {
            overviewQuery.refetch();
            sitesQuery.refetch();
          },
        }}
      />
    );
  } else if (siteless) {
    body = <NoSiteAccess />;
  } else if (rows.length === 0) {
    body = (
      <EmptyState
        icon={<Server size={24} />}
        title={t("page.emptyTitle")}
        description={t("page.emptyHint")}
        action={canWrite ? { label: t("page.addHost"), icon: <Plus size={14} />, onClick: () => setCreateOpen(true) } : undefined}
      />
    );
  }

  const split = view === "split" && !body;
  useFullBleedLayout(split);

  let list;
  if (body) {
    list = null;
  } else if (scoped && f.scopedRows.length === 0) {
    list = (
      <EmptyState
        icon={<MapPin size={24} />}
        title={scopeName ? t("page.noHostsIn", { site: scopeName }) : t("page.noHostsInThisSite")}
        description={scopeName ? t("page.scopedHint") : t("page.siteGone")}
        action={showAllSites}
      />
    );
  } else if (f.matched.length === 0) {
    list = (
      <NoMatches
        plural={t("page.matchesNoun")}
        hint={t("page.noMatchHint")}
        onClear={f.hasFilters ? f.clear : undefined}
        clearLabel={t("page.clearFilters")}
      />
    );
  } else {
    list = (
      <>
        {scoped && siteOwn === 0 && (
          <p className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-default-400">
            <span>
              {scopeName ? t("page.onlyUnplacedIn", { site: scopeName }) : t("page.onlyUnplaced")}
            </span>
            <button type="button" onClick={showAllSites.onClick} className="text-link hover:underline">
              {t("page.showAllSites")}
            </button>
          </p>
        )}
        <HostTree
          tree={shown.tree}
          dimmed={shown.dimmed}
          expanded={expanded}
          onToggle={toggleTree}
          openPanelId={openPanelId}
          onTogglePanel={togglePanel}
          hostsById={hostsById}
          siteNameById={siteNameById}
          density={density}
          canChange={canChange}
          onEdit={onEdit}
          editPendingId={editPendingId}
        />
      </>
    );
  }

  // The Split's detail (#524): All hosts, a site, a site's network (its
  // hosts by their address there) or a site's hosts on no network. A pick a
  // filter emptied (or a network no host is on any more) says so instead of
  // an empty pane.
  let splitDetail = null;
  if (split) {
    const pick = selectedKey && selectedKey !== ALL_PICK ? parsePick(selectedKey) : ({ kind: "all" } as const);
    const siteNode = (siteId: string | null) =>
      splitTree.find((n): n is SitePickNode => n.type === "site" && n.siteId === siteId) ?? null;
    const table = (shown: HostOverview[], hide: readonly (keyof FlatColumns)[], lead: string | null = null) => (
      <HostFlatTable
        rows={shown}
        groupBy="none"
        sort={sortChoice ?? (lead ? BY_ADDRESS : BY_NAME)}
        onSortChange={setSort}
        collapsed={collapsedGroups}
        onToggleGroup={toggleGroup}
        openPanelId={openPanelId}
        onTogglePanel={togglePanel}
        hostsById={hostsById}
        siteNameById={siteNameById}
        density={density}
        canChange={canChange}
        onEdit={onEdit}
        editPendingId={editPendingId}
        hide={hide}
        leadNetworkId={lead}
      />
    );
    const nothing = (
      <div className="px-4 py-5 md:px-5">
        <NoMatches
          plural={t("page.matchesNoun")}
          hint={f.hasFilters ? t("page.noMatchHere") : t("page.nothingHere")}
          onClear={f.hasFilters ? f.clear : closePick}
          clearLabel={f.hasFilters ? t("page.clearFilters") : t("page.showAllHosts")}
        />
      </div>
    );
    if (pick.kind === "all") {
      splitDetail = (
        <HostSplitDetail title={t("tree.allHosts")} rows={splitRows} onBack={closePick}>
          {table(splitRows, SPLIT_HIDE_ALL)}
        </HostSplitDetail>
      );
    } else if (pick.kind === "site") {
      const node = splitTree.find((n): n is SitePickNode => n.type === "site" && n.key === pick.key);
      splitDetail = node ? (
        <HostSplitDetail
          title={node.name}
          context={node.siteId ? undefined : t("tree.noDerivedSite")}
          open={node.siteId ? { to: `/sites/${node.siteId}`, label: t("page.openSite") } : undefined}
          rows={hostsUnder(node).filter(f.match)}
          onBack={closePick}
        >
          {table(hostsUnder(node).filter(f.match), SPLIT_HIDE)}
        </HostSplitDetail>
      ) : (
        nothing
      );
    } else if (pick.kind === "net") {
      const net = splitNetworks.get(pick.siteId)?.find((n) => n.id === pick.networkId);
      const shown = splitRows.filter((r) => onNetwork(r, pick.networkId));
      const context = [net?.vlan != null ? t("networks:vlan", { vlan: net.vlan }) : null, net?.description, siteNameById(pick.siteId)]
        .filter(Boolean)
        .join(" · ");
      splitDetail =
        net && shown.length > 0 ? (
          <HostSplitDetail
            title={
              <>
                <span className="font-mono">{net.subnet}</span>
                <SubnetPlace id={net.id} siteShown />
              </>
            }
            context={context}
            open={{ to: `/networks/${net.id}`, label: t("split.detail.openNetwork") }}
            rows={shown}
            networkId={net.id}
            onBack={closePick}
          >
            {table(shown, SPLIT_HIDE, net.id)}
          </HostSplitDetail>
        ) : (
          nothing
        );
    } else {
      const node = siteNode(pick.siteId);
      const shown = node ? hostsUnder(node).filter((r) => f.match(r) && onNoNetwork(r)) : [];
      splitDetail =
        node && shown.length > 0 ? (
          <HostSplitDetail title={t("split.nav.noNetwork")} context={node.name} rows={shown} onBack={closePick}>
            {table(shown, SPLIT_HIDE)}
          </HostSplitDetail>
        ) : (
          nothing
        );
    }
  }

  const header = (
    <header className="flex items-center justify-between gap-3 pb-4 sm:pb-5">
      <h1 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight">
        {t("common:entities.hosts")}
        {!body && (
          <span className="font-mono text-sm font-normal tabular-nums text-default-400">· {split ? listCount(splitRows.length, rows.length, f.matchActive) : count}</span>
        )}
      </h1>
      <ReadOnlyTooltip show={!canWrite} whole={siteless}>
        <Button
          variant="primary"
          startContent={<Plus size={16} />}
          isDisabled={!canWrite}
          isLoading={createPending}
          aria-label={t("page.addHost")}
          onPress={() => setCreateOpen(true)}
        >
          <span className="max-sm:hidden">{t("page.addHost")}</span>
        </Button>
      </ReadOnlyTooltip>
    </header>
  );
  const toolbar = (
    <HostsToolbar
      filters={filters}
      onPatch={patch}
      labels={labels}
      withMirrored={f.anyMirrored}
      sites={sites}
      view={view}
      onViewChange={setView}
      density={density}
      onDensityChange={setDensity}
      onExpandAll={() => setCollapsedTree(new Set())}
      onCollapseAll={() => setCollapsedTree(new Set(allParents))}
    />
  );
  const modals = (
    <>
      <HostFormModal
        isOpen={createOpen && lookupsReady}
        onClose={closeCreate}
        host={null}
        preferredSiteId={filters.siteId}
        labels={labelsQuery.data ?? NO_LABELS}
        clusters={clustersQuery.data ?? NO_CLUSTERS}
      />
      <HostFormModal
        isOpen={editingHost !== null && lookupsReady}
        onClose={closeEdit}
        host={editingHost}
        labels={labelsQuery.data ?? NO_LABELS}
        clusters={clustersQuery.data ?? NO_CLUSTERS}
      />
    </>
  );

  if (split) {
    // Full-bleed (#260): the head spans both panes; from md up each pane
    // scrolls on its own, phones show one pane at a time on the page scroll.
    const detailOnPhone = selectedKey !== null;
    return (
      <div className="flex min-h-0 flex-1 flex-col animate-fade-in">
        {/* The head in the shell's own column (#261): switching to or from
            Tree / Flat moves nothing above the list. */}
        <div className="shrink-0 border-b border-foreground/[0.06]">
          <div className={cn(PAGE_COLUMN, PAGE_TOP)}>
            {header}
            {toolbar}
          </div>
        </div>
        {/* The panes run edge to edge, as on Networks (#383): in the 1400px
            column the list floated away from the sidebar on a wide screen. */}
        <div className="flex min-h-0 w-full flex-1">
          <div className={detailOnPhone ? "hidden md:flex md:min-h-0 md:flex-col" : "flex w-full flex-col md:w-auto md:min-h-0"}>
            <HostSplitNav
              tree={splitTree}
              networks={splitNetworks}
              noNetwork={splitNoNetwork}
              total={splitRows.length}
              selectedKey={selectedKey}
              pickTo={pickTo}
            />
          </div>
          {/* `relative`: the pane scrolls on its own, so it must be the
              containing block of what it holds — an `sr-only` (absolute)
              left to the shell sat at its row's height and stretched the
              whole page (#533). */}
          <div
            className={
              detailOnPhone
                ? "relative flex min-w-0 flex-1 flex-col md:min-h-0 md:overflow-y-auto"
                : "relative hidden md:flex md:min-h-0 md:min-w-0 md:flex-1 md:flex-col md:overflow-y-auto"
            }
          >
            {splitDetail}
          </div>
        </div>
        {modals}
      </div>
    );
  }

  return (
    <div className="animate-fade-in">
      {header}
      {body ?? (
        <>
          {toolbar}
          {list}
        </>
      )}
      {modals}
    </div>
  );
}
