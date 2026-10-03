import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Trash2, Waypoints } from "lucide-react";

import { deleteVip, listVips } from "@/api/endpoints/vips";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listClusters } from "@/api/endpoints/clusters";
import { listHostsOverview } from "@/api/endpoints/hosts";
import type { Cluster, HostOverview, Network, Site, Vip } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { SplitListShell } from "@/components/common/SplitList";
import { useFullBleedLayout } from "@/components/layout/PageLayoutContext";
import { VipFormModal } from "@/components/vips/VipFormModal";
import VipDetailPane from "@/components/vips/split/VipDetailPane";
import { VipListPane } from "@/components/vips/split/VipListPane";
import { useKeepSite, useSiteScopedFilters } from "@/lib/useSiteScope";
import { useSearchShortcut } from "@/lib/useSearchShortcut";

const NO_VIPS: Vip[] = [];
const NO_NETWORKS: Network[] = [];
const NO_SITES: Site[] = [];
const NO_CLUSTERS: Cluster[] = [];
const NO_ROWS: HostOverview[] = [];

interface Filters {
  siteId: string | null;
}

/**
 * VIPs split view: the VIPs by site and network on the left, the selected
 * one on the right. The selection IS the route (`/vips/:vipId`). Who can
 * hold a VIP comes from the hosts overview: its cluster's members with an
 * address on its network. `?site=` narrows the list only (a VIP's site is
 * its network's): a selected VIP of another site stays in the detail pane.
 */
export function VipsPage() {
  useFullBleedLayout();
  const { vipId = null } = useParams<{ vipId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const searchRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useSiteScopedFilters<Filters>({ siteId: null });
  const onSiteChange = useCallback((siteId: string | null) => setFilters({ siteId }), [setFilters]);
  const keepSite = useKeepSite();

  const vipsQ = useQuery({ queryKey: ["vips"], queryFn: listVips });
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const clustersQ = useQuery({ queryKey: ["clusters"], queryFn: listClusters });
  const rowsQ = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  const vips = vipsQ.data ?? NO_VIPS;
  const networkList = networksQ.data ?? NO_NETWORKS;
  const clusterList = clustersQ.data ?? NO_CLUSTERS;

  const networks = useMemo(() => new Map(networkList.map((n) => [n.id, n])), [networkList]);
  const sites = useMemo(() => new Map((sitesQ.data ?? NO_SITES).map((s) => [s.id, s])), [sitesQ.data]);
  const clusters = useMemo(() => new Map(clusterList.map((c) => [c.id, c])), [clusterList]);

  const scoped = useMemo(
    () => (filters.siteId ? vips.filter((v) => networks.get(v.network_id)?.site_id === filters.siteId) : vips),
    [vips, networks, filters.siteId]
  );
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return scoped;
    return scoped.filter((v) =>
      [v.hostname, v.ip, v.description ?? "", v.cluster_id ? (clusters.get(v.cluster_id)?.name ?? "") : "", networks.get(v.network_id)?.subnet ?? ""]
        .join("\n")
        .toLowerCase()
        .includes(q)
    );
  }, [scoped, search, clusters, networks]);

  // Looked up in ALL VIPs, not the scoped ones: `?site=A` with a selected
  // VIP of site B keeps B in the detail pane.
  const selected = vips.find((v) => v.id === vipId);
  const notFound = !!vipId && vipsQ.isSuccess && !selected;
  const selectedNetwork = selected ? networks.get(selected.network_id) : undefined;

  // The editor gets a SNAPSHOT taken on Edit: a refetch would reset the form.
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Vip | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  useEffect(() => setDeleteOpen(false), [vipId]);

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => deleteVip(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["vips"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // VIP addresses count in the site overview's network allocation.
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      setDeleteOpen(false);
      navigate(keepSite("/vips"));
    },
  });

  // "/" focuses the search, Esc clears it.
  useSearchShortcut(searchRef, { onEscape: () => setSearch("") });

  // Loading and error keep the list pane's heading; the detail side waits.
  const loading = vipsQ.isLoading || networksQ.isLoading;
  if (loading || vipsQ.isError || networksQ.isError) {
    const err = (vipsQ.error ?? networksQ.error) as Error | null;
    return (
      <div className="flex min-h-0 w-full flex-1">
        <div className="flex w-full flex-col md:w-auto md:min-h-0">
          <SplitListShell title="VIPs" label="VIP list">
            {loading ? undefined : (
              <EmptyState
                icon={<Waypoints size={24} />}
                title="Couldn't load the VIPs"
                description={err?.message}
                action={{
                  label: "Retry",
                  icon: <RefreshCw size={14} />,
                  onClick: () => {
                    void vipsQ.refetch();
                    void networksQ.refetch();
                  },
                }}
              />
            )}
          </SplitListShell>
        </div>
      </div>
    );
  }

  const detailOnPhone = !!vipId;
  return (
    // md+: the shell's full-bleed column is the viewport, so each pane
    // scrolls on its own. Phones: one pane at a time, on the page scroll.
    <div className="flex min-h-0 w-full flex-1">
      <div className={detailOnPhone ? "hidden md:flex md:min-h-0 md:flex-col" : "flex w-full flex-col md:w-auto md:min-h-0"}>
        <VipListPane
          vips={shown}
          scopedCount={scoped.length}
          total={vips.length}
          networks={networks}
          sites={sites}
          siteId={filters.siteId}
          onSiteChange={onSiteChange}
          vipHref={(id) => keepSite(`/vips/${id}`)}
          clusters={clusters}
          selectedId={vipId}
          search={search}
          onSearch={setSearch}
          searchRef={searchRef}
          canWrite={canWrite}
          onCreate={() => {
            setEditing(null);
            setFormOpen(true);
          }}
        />
      </div>
      <div
        className={
          detailOnPhone ? "flex min-w-0 flex-1 flex-col md:min-h-0" : "hidden md:flex md:min-h-0 md:min-w-0 md:flex-1 md:flex-col"
        }
      >
        <VipDetailPane
          vip={selected}
          notFound={notFound}
          network={selectedNetwork}
          site={selectedNetwork ? sites.get(selectedNetwork.site_id) : undefined}
          cluster={selected?.cluster_id ? clusters.get(selected.cluster_id) : undefined}
          rows={rowsQ.data ?? NO_ROWS}
          vips={vips}
          vipCount={scoped.length}
          canWrite={canWrite}
          onEdit={() => {
            setEditing(selected ?? null);
            setFormOpen(true);
          }}
          onDelete={() => setDeleteOpen(true)}
          onBack={() => navigate(keepSite("/vips"))}
        />
      </div>

      <VipFormModal
        isOpen={formOpen}
        onClose={() => setFormOpen(false)}
        vip={editing}
        preferredSiteId={filters.siteId}
        networks={networkList}
        clusters={clusterList}
        onCreated={(v) => navigate(keepSite(`/vips/${v.id}`))}
      />
      <ConfirmDialog
        isOpen={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => selected && deleteMutation.mutate(selected.id)}
        title={<>Delete <span className="font-mono">{selected?.hostname}</span>?</>}
        description={
          <>
            This removes <span className="font-mono text-foreground">{selected?.ip}</span> from its network. The cluster and
            its hosts are not touched. This action cannot be undone.
          </>
        }
        confirmLabel="Delete VIP"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </div>
  );
}
