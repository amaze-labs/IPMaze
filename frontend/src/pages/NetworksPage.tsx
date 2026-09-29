import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Spinner } from "@heroui/react";
import { FilterX, Plus, Network as NetworkIcon, RefreshCw } from "lucide-react";

import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listVips } from "@/api/endpoints/vips";
import { Network } from "@/api/schemas";
import { NetworksGrid } from "@/components/networks/NetworksGrid";
import { NetworkFormModal } from "@/components/networks/NetworkFormModal";
import {
  NetworksFilterBar,
  NetworksFilters,
  emptyNetworksFilters,
} from "@/components/networks/NetworksFilterBar";
import { EmptyState } from "@/components/common/EmptyState";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { useSiteScopedFilters } from "@/lib/useSiteScope";
import { Button } from "@/components/ui/Button";

export function NetworksPage() {
  const navigate = useNavigate();
  const { canWrite } = useTenant();
  // Modal is now used ONLY for "Create network" — clicking an existing
  // network navigates to its dedicated details page where the full
  // IP map is embedded inline, so we no longer need a per-card "IP
  // map" launcher modal.
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [filters, setFilters] = useSiteScopedFilters<NetworksFilters>(emptyNetworksFilters);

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

  const filteredNetworks = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    return networks.filter((n) => {
      if (filters.siteId && n.site_id !== filters.siteId) return false;
      if (filters.wifiId && n.wifi_id !== filters.wifiId) return false;
      if (filters.vlan && String(n.vlan ?? "") !== filters.vlan) return false;
      if (filters.withDhcp === "yes" && n.dhcp_start == null) return false;
      if (filters.withDhcp === "no" && n.dhcp_start != null) return false;

      if (q) {
        const matches =
          n.subnet.toLowerCase().includes(q) ||
          (n.description?.toLowerCase().includes(q) ?? false) ||
          (n.gateway?.toLowerCase().includes(q) ?? false) ||
          String(n.vlan ?? "").includes(q);
        if (!matches) return false;
      }
      return true;
    });
  }, [networks, filters]);

  const totalCount = networks.length;
  const visibleCount = filteredNetworks.length;
  const isFiltered =
    filters.search.trim() !== "" ||
    filters.siteId !== null ||
    filters.wifiId !== null ||
    filters.vlan !== null ||
    filters.withDhcp !== "all";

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
                {isFiltered
                  ? `${String(visibleCount).padStart(2, "0")} / ${String(totalCount).padStart(2, "0")}`
                  : String(totalCount).padStart(2, "0")}
              </span>
            </h1>
            <p className="text-sm text-default-500 mt-2 leading-relaxed">
              Subnets, VLANs and DHCP scopes deployed across your sites.
            </p>
          </div>

          <ReadOnlyTooltip show={!canWrite}>
            <Button
              variant="primary"
              startContent={<Plus size={16} />}
              className="!rounded-full shadow-glow-sm font-medium w-full sm:w-auto"
              onPress={openCreate}
              isDisabled={!canWrite || noSites}
            >
              New network
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      {isLoading ? (
        <div className="flex items-center justify-center py-24">
          <Spinner color="accent" size="lg" />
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
          action={
            canWrite
              ? {
                  label: "Create your first network",
                  icon: <Plus size={14} />,
                  onClick: openCreate,
                }
              : undefined
          }
        />
      ) : (
        <>
          <NetworksFilterBar
            value={filters}
            onChange={setFilters}
            sites={sites}
            wifis={wifis}
            networks={networks}
          />

          {filteredNetworks.length === 0 ? (
            <EmptyState
              icon={<NetworkIcon size={24} />}
              title="No networks match these filters"
              description="Try adjusting your search, or clear the filters to see all networks."
              action={{
                label: "Clear filters",
                icon: <FilterX size={14} />,
                onClick: () => setFilters(emptyNetworksFilters),
              }}
            />
          ) : (
            <NetworksGrid
              networks={filteredNetworks}
              sites={sites}
              wifis={wifis}
              interfaces={interfaces}
              vips={vips}
              onEdit={openDetail}
            />
          )}
        </>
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
