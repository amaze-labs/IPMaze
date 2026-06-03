import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Button, Spinner } from "@heroui/react";
import { Boxes, FilterX, Plus, RefreshCw } from "lucide-react";

import { listClusters } from "@/api/endpoints/clusters";
import { listHosts } from "@/api/endpoints/hosts";
import { listVips } from "@/api/endpoints/vips";
import { Cluster, Host, Vip } from "@/api/schemas";
import { ClustersGrid } from "@/components/clusters/ClustersGrid";
import { ClusterFormModal } from "@/components/clusters/ClusterFormModal";
import {
  ClustersFilterBar,
  ClustersFilters,
  emptyClustersFilters,
} from "@/components/clusters/ClustersFilterBar";
import { EmptyState } from "@/components/common/EmptyState";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";

export function ClustersPage() {
  const navigate = useNavigate();
  const { canWrite } = useTenant();
  // Modal is now only for "Create cluster"; clicking an existing
  // cluster navigates to its detail page.
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [filters, setFilters] = useState<ClustersFilters>(emptyClustersFilters);

  const clustersQuery = useQuery({
    queryKey: ["clusters"],
    queryFn: listClusters,
  });
  const hostsQuery = useQuery({
    queryKey: ["hosts"],
    queryFn: listHosts,
  });
  const vipsQuery = useQuery({
    queryKey: ["vips"],
    queryFn: listVips,
  });

  const clusters = clustersQuery.data ?? [];
  const hosts = hostsQuery.data ?? [];
  const vips = vipsQuery.data ?? [];

  const isLoading =
    clustersQuery.isLoading ||
    hostsQuery.isLoading ||
    vipsQuery.isLoading;
  const isError =
    clustersQuery.isError || hostsQuery.isError || vipsQuery.isError;
  const error =
    clustersQuery.error ?? hostsQuery.error ?? vipsQuery.error;

  const openCreate = () => setCreateModalOpen(true);
  const openDetail = (c: Cluster) => navigate(`/clusters/${c.id}`);

  const hostsByCluster = useMemo(() => {
    const m = new Map<string, Host[]>();
    for (const h of hosts) {
      if (!h.cluster_id) continue;
      const list = m.get(h.cluster_id);
      if (list) list.push(h);
      else m.set(h.cluster_id, [h]);
    }
    return m;
  }, [hosts]);
  const vipsByCluster = useMemo(() => {
    const m = new Map<string, Vip[]>();
    for (const v of vips) {
      if (!v.cluster_id) continue;
      const list = m.get(v.cluster_id);
      if (list) list.push(v);
      else m.set(v.cluster_id, [v]);
    }
    return m;
  }, [vips]);

  const filteredClusters = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    return clusters.filter((c) => {
      const clusterHosts = hostsByCluster.get(c.id) ?? [];
      const clusterVips = vipsByCluster.get(c.id) ?? [];
      const hasMembers = clusterHosts.length > 0 || clusterVips.length > 0;

      if (filters.membership === "with-members" && !hasMembers) return false;
      if (filters.membership === "empty" && hasMembers) return false;
      if (
        filters.hostsContains &&
        !clusterHosts.some((h) => h.id === filters.hostsContains)
      )
        return false;

      if (q) {
        const matches =
          c.name.toLowerCase().includes(q) ||
          (c.description?.toLowerCase().includes(q) ?? false);
        if (!matches) return false;
      }
      return true;
    });
  }, [clusters, filters, hostsByCluster, vipsByCluster]);

  const totalCount = clusters.length;
  const visibleCount = filteredClusters.length;
  const isFiltered =
    filters.search.trim() !== "" ||
    filters.membership !== "all" ||
    filters.hostsContains !== null;

  return (
    <div className="animate-fade-in">
      <header className="flex flex-col gap-4 pb-5 sm:pb-7">
        <div className="flex items-start sm:items-end justify-between gap-3 sm:gap-4 flex-col sm:flex-row">
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-[0.22em] text-default-400 font-medium mb-2.5 inline-flex items-center gap-2">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
                <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-primary" />
              </span>
              Logical groups
            </p>
            <h1 className="text-2xl sm:text-3xl md:text-4xl font-semibold tracking-tight flex items-baseline gap-3">
              <span className="bg-gradient-text bg-clip-text text-transparent">
                Clusters
              </span>
              <span className="text-base text-default-400 font-mono tabular-nums">
                {isFiltered
                  ? `${String(visibleCount).padStart(2, "0")} / ${String(totalCount).padStart(2, "0")}`
                  : String(totalCount).padStart(2, "0")}
              </span>
            </h1>
            <p className="text-sm text-default-500 mt-2 leading-relaxed">
              Logical groupings of hosts and VIPs — Proxmox / Kubernetes /
              HA clusters, VRRP pairs. Independent of site and network.
            </p>
          </div>

          <ReadOnlyTooltip show={!canWrite}>
            <Button
              color="primary"
              startContent={<Plus size={16} />}
              className="!rounded-full shadow-glow-sm font-medium w-full sm:w-auto"
              isDisabled={!canWrite}
              onPress={openCreate}
            >
              New cluster
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      {isLoading ? (
        <div className="flex items-center justify-center py-24">
          <Spinner color="primary" size="lg" />
        </div>
      ) : isError ? (
        <EmptyState
          icon={<Boxes size={24} />}
          title="Couldn't load clusters"
          description={(error as Error).message}
          action={{
            label: "Retry",
            icon: <RefreshCw size={14} />,
            onClick: () => {
              clustersQuery.refetch();
              hostsQuery.refetch();
              vipsQuery.refetch();
            },
          }}
        />
      ) : clusters.length === 0 ? (
        <EmptyState
          icon={<Boxes size={24} />}
          title="No clusters yet"
          description="Group your hosts and VIPs into clusters: Proxmox nodes, k8s nodes, VRRP pairs, DB replica sets."
          action={
            canWrite
              ? {
                  label: "Create your first cluster",
                  icon: <Plus size={14} />,
                  onClick: openCreate,
                }
              : undefined
          }
        />
      ) : (
        <>
          <ClustersFilterBar
            value={filters}
            onChange={setFilters}
            hosts={hosts}
          />

          {filteredClusters.length === 0 ? (
            <EmptyState
              icon={<Boxes size={24} />}
              title="No clusters match these filters"
              description="Try adjusting your search, or clear the filters to see all clusters."
              action={{
                label: "Clear filters",
                icon: <FilterX size={14} />,
                onClick: () => setFilters(emptyClustersFilters),
              }}
            />
          ) : (
            <ClustersGrid
              clusters={filteredClusters}
              hosts={hosts}
              vips={vips}
              onEdit={openDetail}
            />
          )}
        </>
      )}

      <ClusterFormModal
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        cluster={null}
        hosts={hosts}
        vips={vips}
      />
    </div>
  );
}
