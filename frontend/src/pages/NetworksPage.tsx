import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Button, Spinner } from "@heroui/react";
import { Plus, Network as NetworkIcon, RefreshCw } from "lucide-react";

import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listVips } from "@/api/endpoints/vips";
import { Network } from "@/api/schemas";
import { NetworksGrid } from "@/components/networks/NetworksGrid";
import { NetworkFormModal } from "@/components/networks/NetworkFormModal";
import { EmptyState } from "@/components/common/EmptyState";

export function NetworksPage() {
  const navigate = useNavigate();
  // Modal is now used ONLY for "Create network" — clicking an existing
  // network navigates to its dedicated details page where the full
  // IP map is embedded inline, so we no longer need a per-card "IP
  // map" launcher modal.
  const [createModalOpen, setCreateModalOpen] = useState(false);

  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
  });
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
  });
  const wifisQuery = useQuery({
    queryKey: ["wifis"],
    queryFn: listWifis,
  });
  const interfacesQuery = useQuery({
    queryKey: ["interfaces"],
    queryFn: listInterfaces,
  });
  const vipsQuery = useQuery({
    queryKey: ["vips"],
    queryFn: listVips,
  });

  const networks = networksQuery.data ?? [];
  const sites = sitesQuery.data ?? [];
  const wifis = wifisQuery.data ?? [];
  const interfaces = interfacesQuery.data ?? [];
  const vips = vipsQuery.data ?? [];

  const isLoading =
    networksQuery.isLoading ||
    sitesQuery.isLoading ||
    wifisQuery.isLoading ||
    interfacesQuery.isLoading ||
    vipsQuery.isLoading;
  const isError =
    networksQuery.isError ||
    sitesQuery.isError ||
    wifisQuery.isError ||
    interfacesQuery.isError ||
    vipsQuery.isError;
  const error =
    networksQuery.error ??
    sitesQuery.error ??
    wifisQuery.error ??
    interfacesQuery.error ??
    vipsQuery.error;

  const openCreate = () => setCreateModalOpen(true);
  const openDetail = (network: Network) => navigate(`/networks/${network.id}`);

  const count = networks.length;
  const noSites = !sitesQuery.isLoading && sites.length === 0;

  return (
    <div className="animate-fade-in">
      <header className="flex flex-col gap-4 pb-5 sm:pb-7">
        <div className="flex items-start sm:items-end justify-between gap-3 sm:gap-4 flex-col sm:flex-row">
          <div>
            <p className="text-[10px] uppercase tracking-[0.22em] text-default-400 font-medium mb-2.5 inline-flex items-center gap-2">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
                <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-primary" />
              </span>
              IP planning
            </p>
            <h1 className="text-2xl sm:text-3xl md:text-4xl font-semibold tracking-tight flex items-baseline gap-3">
              <span className="bg-gradient-text bg-clip-text text-transparent">
                Networks
              </span>
              <span className="text-base text-default-400 font-mono tabular-nums">
                {String(count).padStart(2, "0")}
              </span>
            </h1>
            <p className="text-sm text-default-500 mt-2 leading-relaxed">
              Subnets, VLANs and DHCP scopes deployed across your sites.
            </p>
          </div>

          <Button
            color="primary"
            startContent={<Plus size={16} />}
            className="!rounded-full shadow-glow-sm font-medium w-full sm:w-auto"
            onPress={openCreate}
            isDisabled={noSites}
          >
            New network
          </Button>
        </div>
      </header>

      {isLoading ? (
        <div className="flex items-center justify-center py-24">
          <Spinner color="primary" size="lg" />
        </div>
      ) : isError ? (
        <EmptyState
          icon={<NetworkIcon size={24} />}
          title="Couldn't load networks"
          description={(error as Error).message}
          action={{
            label: "Retry",
            icon: <RefreshCw size={14} />,
            onClick: () => {
              networksQuery.refetch();
              sitesQuery.refetch();
              wifisQuery.refetch();
              interfacesQuery.refetch();
              vipsQuery.refetch();
            },
          }}
        />
      ) : noSites ? (
        <EmptyState
          icon={<NetworkIcon size={24} />}
          title="Create a site first"
          description="Networks live inside a physical site. Create your first site, then come back here to add a network."
        />
      ) : networks.length === 0 ? (
        <EmptyState
          icon={<NetworkIcon size={24} />}
          title="No networks yet"
          description="Add your first subnet to start mapping your IP space. Set VLAN, gateway and DHCP scope at creation."
          action={{
            label: "Create your first network",
            icon: <Plus size={14} />,
            onClick: openCreate,
          }}
        />
      ) : (
        <NetworksGrid
          networks={networks}
          sites={sites}
          wifis={wifis}
          interfaces={interfaces}
          vips={vips}
          onEdit={openDetail}
        />
      )}

      <NetworkFormModal
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        network={null}
        sites={sites}
        wifis={wifis}
      />
    </div>
  );
}
