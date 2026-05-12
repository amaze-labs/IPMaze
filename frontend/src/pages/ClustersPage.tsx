import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Button, Spinner } from "@heroui/react";
import { Boxes, Plus, RefreshCw } from "lucide-react";

import { listClusters } from "@/api/endpoints/clusters";
import { listHosts } from "@/api/endpoints/hosts";
import { listVips } from "@/api/endpoints/vips";
import { Cluster } from "@/api/schemas";
import { ClustersGrid } from "@/components/clusters/ClustersGrid";
import { ClusterFormModal } from "@/components/clusters/ClusterFormModal";
import { EmptyState } from "@/components/common/EmptyState";

export function ClustersPage() {
  const navigate = useNavigate();
  // Modal is now only for "Create cluster"; clicking an existing
  // cluster navigates to its detail page.
  const [createModalOpen, setCreateModalOpen] = useState(false);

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

  const count = clusters.length;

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
                {String(count).padStart(2, "0")}
              </span>
            </h1>
            <p className="text-sm text-default-500 mt-2 leading-relaxed">
              Logical groupings of hosts and VIPs — Proxmox / Kubernetes /
              HA clusters, VRRP pairs. Independent of site and network.
            </p>
          </div>

          <Button
            color="primary"
            startContent={<Plus size={16} />}
            className="!rounded-full shadow-glow-sm font-medium w-full sm:w-auto"
            onPress={openCreate}
          >
            New cluster
          </Button>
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
          action={{
            label: "Create your first cluster",
            icon: <Plus size={14} />,
            onClick: openCreate,
          }}
        />
      ) : (
        <ClustersGrid
          clusters={clusters}
          hosts={hosts}
          vips={vips}
          onEdit={openDetail}
        />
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
