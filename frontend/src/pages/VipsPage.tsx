import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Button, Spinner } from "@heroui/react";
import { Waypoints, Plus, RefreshCw } from "lucide-react";

import { listVips } from "@/api/endpoints/vips";
import { listNetworks } from "@/api/endpoints/networks";
import { listClusters } from "@/api/endpoints/clusters";
import { Vip } from "@/api/schemas";
import { VipsGrid } from "@/components/vips/VipsGrid";
import { VipFormModal } from "@/components/vips/VipFormModal";
import { EmptyState } from "@/components/common/EmptyState";

export function VipsPage() {
  const navigate = useNavigate();
  // VIPs now have a dedicated `/vips/:vipId` route — clicking a card
  // navigates there instead of opening a modal. This gives uniform
  // browser behaviour (deep links, middle-click in new tab) with the
  // other resource types.
  const [createModalOpen, setCreateModalOpen] = useState(false);

  const vipsQuery = useQuery({
    queryKey: ["vips"],
    queryFn: listVips,
  });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
  });
  const clustersQuery = useQuery({
    queryKey: ["clusters"],
    queryFn: listClusters,
  });

  const vips = vipsQuery.data ?? [];
  const networks = networksQuery.data ?? [];
  const clusters = clustersQuery.data ?? [];

  const isLoading =
    vipsQuery.isLoading || networksQuery.isLoading || clustersQuery.isLoading;
  const isError =
    vipsQuery.isError || networksQuery.isError || clustersQuery.isError;
  const error =
    vipsQuery.error ?? networksQuery.error ?? clustersQuery.error;

  const openCreate = () => setCreateModalOpen(true);
  const openDetail = (vip: Vip) => navigate(`/vips/${vip.id}`);

  const count = vips.length;
  const noNetworks = !networksQuery.isLoading && networks.length === 0;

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
              Floating endpoints
            </p>
            <h1 className="text-2xl sm:text-3xl md:text-4xl font-semibold tracking-tight flex items-baseline gap-3">
              <span className="bg-gradient-text bg-clip-text text-transparent">
                VIPs
              </span>
              <span className="text-base text-default-400 font-mono tabular-nums">
                {String(count).padStart(2, "0")}
              </span>
            </h1>
            <p className="text-sm text-default-500 mt-2 leading-relaxed">
              Virtual / floating IPs not bound to a single machine —
              load balancers, keepalived VRRP, kube-vip, Proxmox HA endpoints.
            </p>
          </div>

          <Button
            color="primary"
            startContent={<Plus size={16} />}
            className="!rounded-full shadow-glow-sm font-medium w-full sm:w-auto"
            onPress={openCreate}
            isDisabled={noNetworks}
          >
            New VIP
          </Button>
        </div>
      </header>

      {isLoading ? (
        <div className="flex items-center justify-center py-24">
          <Spinner color="primary" size="lg" />
        </div>
      ) : isError ? (
        <EmptyState
          icon={<Waypoints size={24} />}
          title="Couldn't load VIPs"
          description={(error as Error).message}
          action={{
            label: "Retry",
            icon: <RefreshCw size={14} />,
            onClick: () => {
              vipsQuery.refetch();
              networksQuery.refetch();
            },
          }}
        />
      ) : noNetworks ? (
        <EmptyState
          icon={<Waypoints size={24} />}
          title="Create a network first"
          description="A VIP always lives inside a network. Create your first network, then come back here to assign a floating IP."
        />
      ) : vips.length === 0 ? (
        <EmptyState
          icon={<Waypoints size={24} />}
          title="No VIPs yet"
          description="Add your first virtual IP — a kube LoadBalancer endpoint, a VRRP floating IP, a Proxmox HA cluster IP, an anycast service."
          action={{
            label: "Create your first VIP",
            icon: <Plus size={14} />,
            onClick: openCreate,
          }}
        />
      ) : (
        <VipsGrid vips={vips} networks={networks} onEdit={openDetail} />
      )}

      {/* Create flow only — read-only details and editing live on the
          dedicated /vips/:vipId page. */}
      <VipFormModal
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        vip={null}
        networks={networks}
        clusters={clusters}
      />
    </div>
  );
}
