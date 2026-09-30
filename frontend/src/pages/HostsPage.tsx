import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { FilterX, Layers, MapPin, Plus, RefreshCw, SearchX, Server } from "lucide-react";

import { listHostsOverview } from "@/api/endpoints/hosts";
import { listLabels } from "@/api/endpoints/labels";
import { listClusters } from "@/api/endpoints/clusters";
import { listSites } from "@/api/endpoints/sites";
import type { Cluster, Host, HostOverview, Label, Ref } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { EmptyState } from "@/components/common/EmptyState";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { HostFormModal } from "@/components/hosts/HostFormModal";
import { HostsToolbar, type HostsDensity, type HostsView } from "@/components/hosts/HostsToolbar";
import { HostFlatTable, type HostSort } from "@/components/hosts/flat/HostFlatTable";
import { HostTree } from "@/components/hosts/tree/HostTree";
import { useHostsFilters } from "@/components/hosts/useHostsFilters";
import { Button } from "@/components/ui/Button";
import { ancestorsOf, buildHostTree, groupHosts, parentKeys, visibleWithContext, type GroupBy } from "@/lib/hostTree";
import { usePersistedChoice } from "@/lib/usePersistedChoice";

const VIEWS = ["tree", "flat"] as const;
const DENSITIES = ["comfortable", "compact"] as const;
const NO_ROWS: HostOverview[] = [];
const NO_LABELS: Label[] = [];
const NO_CLUSTERS: Cluster[] = [];
const NO_KEYS: ReadonlySet<string> = new Set();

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
  const { canWrite } = useTenant();
  const searchRef = useRef<HTMLInputElement>(null);

  const overviewQuery = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const rows = overviewQuery.data ?? NO_ROWS;
  const sites = useMemo(() => sitesQuery.data ?? [], [sitesQuery.data]);

  // Stable maps and resolvers: the flat rows are memoised on them.
  const hostsById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const sitesMap = useMemo(() => new Map(sites.map((s) => [s.id, { name: s.name }])), [sites]);
  const siteNameById = useCallback((id: string) => sitesMap.get(id)?.name, [sitesMap]);

  const f = useHostsFilters(rows, siteNameById);
  const { filters, patch } = f;

  const [view, setView] = usePersistedChoice<HostsView>("ipmaze.hosts.view", VIEWS, "tree");
  const [density, setDensity] = usePersistedChoice<HostsDensity>("ipmaze.hosts.density", DENSITIES, "comfortable");
  const [groupBy, setGroupBy] = useState<GroupBy>("site");
  const [sort, setSort] = useState<HostSort>({ key: "hostname", dir: "asc" });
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
  const highlight = useMemo(
    () => (f.hit?.owner && !f.hit.hidden ? { hostId: f.hit.owner.host.id, ifaceId: f.hit.owner.iface.id } : null),
    [f.hit]
  );
  // Collapse all closes every parent of the FULL tree, so clearing a filter
  // afterwards does not reopen the branches it had hidden.
  const allParents = useMemo(() => parentKeys(fullTree), [fullTree]);
  const shownParents = useMemo(() => parentKeys(shown.tree), [shown.tree]);
  // Everything is open by default; the set records what the user closed.
  const expanded = useMemo(() => new Set(shownParents.filter((k) => !collapsedTree.has(k))), [shownParents, collapsedTree]);

  // A new search / filter / address answer opens the paths to what it found.
  const toOpen = useRef<string[]>([]);
  toOpen.current = [...shown.expand, ...(highlight ? ancestorsOf(shown.tree, `host:${highlight.hostId}`) : [])];
  const matchSignature = [f.matchActive && filters.search, filters.kind, filters.labelIds.join(), filters.mirrored, highlight?.hostId].join("|");
  useEffect(() => {
    const keys = toOpen.current;
    if (keys.length === 0) return;
    setCollapsedTree((prev) => (keys.some((k) => prev.has(k)) ? new Set([...prev].filter((k) => !keys.includes(k))) : prev));
  }, [matchSignature]);

  // Flat: the owner's group opens; nothing else moves.
  useEffect(() => {
    if (!highlight) return;
    const group = groupHosts(f.matched, groupBy, sitesMap, hostsById).find(
      (g) => g.rows.some((r) => r.id === highlight.hostId) || [...(g.nested?.values() ?? [])].some((vms) => vms.some((r) => r.id === highlight.hostId))
    );
    if (!group) return;
    setCollapsedGroups((prev) => {
      if (!prev.has(group.key)) return prev;
      const next = new Set(prev);
      next.delete(group.key);
      return next;
    });
    // Only on a new answer or regrouping, not on every refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight?.hostId, groupBy]);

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

  // ---- keyboard: "/" focuses the search, Esc clears it, Enter opens the answer
  const keys = useRef({ patch, owner: highlight?.hostId ?? null });
  keys.current = { patch, owner: highlight?.hostId ?? null };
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
        keys.current.patch({ search: "" });
      } else if (e.key === "Enter" && inSearch && keys.current.owner) {
        setOpenPanelId(keys.current.owner);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // ---- counts and pills ---------------------------------------------------
  const labels = useMemo(() => {
    const m = new Map<string, Ref>();
    for (const r of rows) for (const l of r.labels) m.set(l.id, l);
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  }, [rows]);
  const scoped = filters.siteId !== null;
  const siteOwn = scoped ? f.scopedRows.filter((r) => r.site_id === filters.siteId).length : 0;
  const scopeName = filters.siteId ? siteNameById(filters.siteId) : undefined;
  const narrowed = f.matchActive || scoped;
  const count = narrowed ? `${f.matched.length} / ${rows.length}` : String(rows.length);
  const showAllSites = { label: "Show all sites", icon: <Layers size={16} />, onClick: () => patch({ siteId: null }) };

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
        title="Couldn't load hosts"
        description={((overviewQuery.error ?? sitesQuery.error) as Error).message}
        action={{
          label: "Retry",
          icon: <RefreshCw size={14} />,
          onClick: () => {
            overviewQuery.refetch();
            sitesQuery.refetch();
          },
        }}
      />
    );
  } else if (rows.length === 0) {
    body = (
      <EmptyState
        icon={<Server size={24} />}
        title="No hosts yet"
        description="Add your first host to start tracking servers, devices and virtual machines."
        action={canWrite ? { label: "Add host", icon: <Plus size={14} />, onClick: () => setCreateOpen(true) } : undefined}
      />
    );
  }

  let list;
  if (body) {
    list = null;
  } else if (scoped && f.scopedRows.length === 0) {
    list = (
      <EmptyState
        icon={<MapPin size={24} />}
        title={scopeName ? `No hosts in ${scopeName}` : "No hosts in this site"}
        description={scopeName ? "The list is scoped to this site. Other sites may have some." : "This site no longer exists."}
        action={showAllSites}
      />
    );
  } else if (f.matched.length === 0) {
    list = (
      <EmptyState
        icon={<SearchX size={24} />}
        title="No hosts match"
        description="Nothing matches this search and these filters."
        action={f.hasFilters ? { label: "Clear filters", icon: <FilterX size={14} />, onClick: f.clear } : showAllSites}
      />
    );
  } else {
    list = (
      <>
        {scoped && siteOwn === 0 && (
          <p className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-default-400">
            <span>
              No hosts in {scopeName ?? "this site"}: only the Unplaced ones, which show in every scope.
            </span>
            <button type="button" onClick={showAllSites.onClick} className="text-primary-300 hover:underline">
              Show all sites
            </button>
          </p>
        )}
        {view === "tree" ? (
          <HostTree
            tree={shown.tree}
            dimmed={shown.dimmed}
            expanded={expanded}
            onToggle={toggleTree}
            openPanelId={openPanelId}
            onTogglePanel={togglePanel}
            highlight={highlight}
            hostsById={hostsById}
            siteNameById={siteNameById}
            density={density}
            canWrite={canWrite}
            onEdit={onEdit}
            editPendingId={editPendingId}
          />
        ) : (
          <HostFlatTable
            rows={f.matched}
            groupBy={groupBy}
            sort={sort}
            onSortChange={setSort}
            collapsed={collapsedGroups}
            onToggleGroup={toggleGroup}
            openPanelId={openPanelId}
            onTogglePanel={togglePanel}
            highlight={highlight}
            hostsById={hostsById}
            siteNameById={siteNameById}
            density={density}
            canWrite={canWrite}
            onEdit={onEdit}
            editPendingId={editPendingId}
          />
        )}
      </>
    );
  }

  return (
    <div className="animate-fade-in">
      <header className="flex items-center justify-between gap-3 pb-4 sm:pb-5">
        <h1 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight">
          Hosts
          {!body && (
            <span className="font-mono text-sm font-normal tabular-nums text-default-400">· {count}</span>
          )}
        </h1>
        <ReadOnlyTooltip show={!canWrite}>
          <Button
            variant="primary"
            startContent={<Plus size={16} />}
            isDisabled={!canWrite}
            isLoading={createPending}
            onPress={() => setCreateOpen(true)}
          >
            Add host
          </Button>
        </ReadOnlyTooltip>
      </header>

      {body ?? (
        <>
          <HostsToolbar
            filters={filters}
            onPatch={patch}
            searchRef={searchRef}
            hit={f.hit}
            onOpenHit={setOpenPanelId}
            labels={labels}
            sites={sites}
            view={view}
            onViewChange={setView}
            density={density}
            onDensityChange={setDensity}
            onExpandAll={() => setCollapsedTree(new Set())}
            onCollapseAll={() => setCollapsedTree(new Set(allParents))}
            groupBy={groupBy}
            onGroupByChange={setGroupBy}
            sort={sort}
            onSortChange={setSort}
          />
          {list}
        </>
      )}

      <HostFormModal
        isOpen={createOpen && lookupsReady}
        onClose={closeCreate}
        host={null}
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
    </div>
  );
}
