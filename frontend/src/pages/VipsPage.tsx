import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Trash2, Waypoints } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { APPLIANCES_OVERVIEW_KEY, listAppliancesOverview } from "@/api/endpoints/appliances";
import { deleteVip, listVips } from "@/api/endpoints/vips";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listClusters } from "@/api/endpoints/clusters";
import { listHostsOverview } from "@/api/endpoints/hosts";
import type { ApplianceOverview, Cluster, HostOverview, Network, Site, Vip } from "@/api/schemas";
import { useSiteAccess } from "@/auth/siteAccess";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { NoSiteAccess } from "@/components/common/NoSiteAccess";
import { SplitListShell } from "@/components/common/SplitList";
import { useFullBleedLayout } from "@/components/layout/PageLayoutContext";
import { VipFormModal } from "@/components/vips/VipFormModal";
import VipDetailPane from "@/components/vips/split/VipDetailPane";
import { VipListPane } from "@/components/vips/split/VipListPane";
import { useKeepSite, useSiteScopedFilters } from "@/lib/useSiteScope";
import { usePageTitle } from "@/lib/pageTitle";

const NO_VIPS: Vip[] = [];
const NO_NETWORKS: Network[] = [];
const NO_SITES: Site[] = [];
const NO_CLUSTERS: Cluster[] = [];
const NO_ROWS: HostOverview[] = [];
const NO_APPLIANCES: ApplianceOverview[] = [];

interface Filters {
  siteId: string | null;
}

/**
 * VIPs split view: the VIPs by site and network on the left, the selected
 * one on the right. The selection IS the route (`/vips/:vipId`). Who can
 * hold a VIP is its cluster's members with an address on its network, from the
 * hosts overview, or the routers recorded on it (#664). `?site=` narrows the list only (a VIP's site is
 * its network's): a selected VIP of another site stays in the detail pane.
 */
export function VipsPage() {
  useFullBleedLayout();
  const { t } = useTranslation(["vips", "common"]);
  const { vipId = null } = useParams<{ vipId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { canAdd: canWrite, canChange, siteless } = useSiteAccess();
  const [filters, setFilters] = useSiteScopedFilters<Filters>({ siteId: null });
  const onSiteChange = useCallback((siteId: string | null) => setFilters({ siteId }), [setFilters]);
  const keepSite = useKeepSite();

  const vipsQ = useQuery({ queryKey: ["vips"], queryFn: listVips });
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const clustersQ = useQuery({ queryKey: ["clusters"], queryFn: listClusters });
  const rowsQ = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  const appliancesQ = useQuery({ queryKey: APPLIANCES_OVERVIEW_KEY, queryFn: listAppliancesOverview });
  const appliances = appliancesQ.data ?? NO_APPLIANCES;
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

  // Looked up in ALL VIPs, not the scoped ones: `?site=A` with a selected
  // VIP of site B keeps B in the detail pane.
  const selected = vips.find((v) => v.id === vipId);
  usePageTitle(selected?.hostname, t("common:entities.vips"));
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
      // The routers it was recorded on are no longer a pair through it.
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      setDeleteOpen(false);
      navigate(keepSite("/vips"));
    },
  });

  // Loading and error keep the list pane's heading; the detail side waits.
  const loading = vipsQ.isLoading || networksQ.isLoading;
  if (loading || vipsQ.isError || networksQ.isError) {
    const err = (vipsQ.error ?? networksQ.error) as Error | null;
    return (
      <div className="flex min-h-0 w-full flex-1">
        <div className="flex w-full flex-col md:w-auto md:min-h-0">
          <SplitListShell title={t("common:entities.vips")} label={t("listLabel")}>
            {loading ? undefined : (
              <EmptyState
                icon={<Waypoints size={24} />}
                title={t("page.loadError")}
                description={err?.message}
                action={{
                  label: t("common:actions.retry"),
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

  if (siteless) return <NoSiteAccess />;

  const detailOnPhone = !!vipId;
  return (
    // md+: the shell's full-bleed column is the viewport, so each pane
    // scrolls on its own. Phones: one pane at a time, on the page scroll.
    <div className="flex min-h-0 w-full flex-1">
      <div className={detailOnPhone ? "hidden md:flex md:min-h-0 md:flex-col" : "flex w-full flex-col md:w-auto md:min-h-0"}>
        <VipListPane
          vips={scoped}
          scopedCount={scoped.length}
          total={vips.length}
          networks={networks}
          sites={sites}
          siteId={filters.siteId}
          onSiteChange={onSiteChange}
          vipHref={(id) => keepSite(`/vips/${id}`)}
          clusters={clusters}
          appliances={appliances}
          selectedId={vipId}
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
          site={selectedNetwork?.site_id ? sites.get(selectedNetwork.site_id) : undefined}
          cluster={selected?.cluster_id ? clusters.get(selected.cluster_id) : undefined}
          rows={rowsQ.data ?? NO_ROWS}
          appliances={appliances}
          vips={vips}
          vipCount={scoped.length}
          canWrite={canChange(selected?.id)}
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
        title={
          <Trans
            t={t}
            i18nKey="page.delete.title"
            values={{ name: selected?.hostname }}
            components={{ mono: <span className="font-mono" /> }}
          />
        }
        description={
          <Trans
            t={t}
            i18nKey="page.delete.description"
            values={{ ip: selected?.ip }}
            components={{ mono: <span className="font-mono text-foreground" /> }}
          />
        }
        confirmLabel={t("page.delete.confirm")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </div>
  );
}
