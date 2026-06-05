import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Chip, Spinner } from "@heroui/react";
import {
  MapPin,
  Network as NetworkIcon,
  RefreshCw,
  Router,
  Trash2,
  Wifi,
} from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import { getNetwork, deleteNetwork } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listHosts } from "@/api/endpoints/hosts";
import { listVips } from "@/api/endpoints/vips";
import { listClusters } from "@/api/endpoints/clusters";
import { listAppliances } from "@/api/endpoints/appliances";
import { DetailsLayout } from "@/components/common/DetailsLayout";
import { DetailsSection } from "@/components/common/DetailsSection";
import { DetailsField } from "@/components/common/DetailsField";
import { EmptyState } from "@/components/common/EmptyState";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { NetworkFormModal } from "@/components/networks/NetworkFormModal";
import { NetworkIpMap } from "@/components/networks/NetworkIpMap";

export function NetworkDetailsPage() {
  const { networkId } = useParams<{ networkId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const networkQuery = useQuery({
    queryKey: ["networks", networkId],
    queryFn: () => getNetwork(networkId as string),
    enabled: !!networkId,
  });

  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const wifisQuery = useQuery({ queryKey: ["wifis"], queryFn: listWifis });
  const interfacesQuery = useQuery({
    queryKey: ["interfaces"],
    queryFn: listInterfaces,
  });
  const hostsQuery = useQuery({ queryKey: ["hosts"], queryFn: listHosts });
  const vipsQuery = useQuery({ queryKey: ["vips"], queryFn: listVips });
  const clustersQuery = useQuery({
    queryKey: ["clusters"],
    queryFn: listClusters,
  });
  const appliancesQuery = useQuery({
    queryKey: ["appliances"],
    queryFn: listAppliances,
  });

  const network = networkQuery.data;
  const sites = sitesQuery.data ?? [];
  const wifis = wifisQuery.data ?? [];
  const interfaces = interfacesQuery.data ?? [];
  const hosts = hostsQuery.data ?? [];
  const vips = vipsQuery.data ?? [];
  const clusters = clustersQuery.data ?? [];
  const appliances = appliancesQuery.data ?? [];

  // ---- derived per-network views -----------------------------------
  const site = useMemo(
    () => (network ? sites.find((s) => s.id === network.site_id) : undefined),
    [network, sites]
  );
  const wifi = useMemo(
    () =>
      network && network.wifi_id
        ? wifis.find((w) => w.id === network.wifi_id)
        : undefined,
    [network, wifis]
  );

  // ---- modals / dialogs --------------------------------------------
  const [editOpen, setEditOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const deleteMutation = useMutation({
    mutationFn: async () => deleteNetwork(networkId as string),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      navigate("/networks");
    },
  });

  // ---- loading / error / not found states --------------------------
  if (networkQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="primary" size="lg" />
      </div>
    );
  }
  if (networkQuery.isError) {
    return (
      <EmptyState
        icon={<NetworkIcon size={24} />}
        title="Couldn't load this network"
        description={(networkQuery.error as Error).message}
        action={{
          label: "Retry",
          icon: <RefreshCw size={14} />,
          onClick: () => networkQuery.refetch(),
        }}
      />
    );
  }
  if (!network) {
    return (
      <EmptyState
        icon={<NetworkIcon size={24} />}
        title="Network not found"
        description="It may have been deleted, or the link is stale."
        action={{
          label: "Back to networks",
          onClick: () => navigate("/networks"),
        }}
      />
    );
  }

  return (
    <>
      <DetailsLayout
        resourceType="Network"
        title={network.subnet}
        subtitle={network.description ?? undefined}
        uuid={network.id}
        backTo="/networks"
        backLabel="All networks"
        onEdit={() => setEditOpen(true)}
        onDelete={() => setConfirmDeleteOpen(true)}
        isDeleting={deleteMutation.isPending}
      >
        {/* Routing & DHCP -------------------------------------------- */}
        <DetailsSection title="Routing & DHCP" icon={<Router size={12} />}>
          {/* 4 columns on xl screens so Gateway / VLAN / DHCP range /
              DNS servers all sit on one row when there's room; falls
              back to 3 / 2 / 1 column grids on narrower viewports. */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
            <DetailsField
              label="Gateway"
              value={network.gateway}
              mono
              icon={<Router size={11} />}
            />
            <DetailsField
              label="VLAN"
              value={network.vlan != null ? network.vlan : null}
              mono
            />
            <DetailsField
              label="DHCP range"
              value={
                network.dhcp_start && network.dhcp_end
                  ? `${network.dhcp_start} – ${network.dhcp_end}`
                  : null
              }
              mono
            />
            <DetailsField
              label="DNS servers"
              value={
                network.dhcp_dns && network.dhcp_dns.length > 0
                  ? network.dhcp_dns.join(", ")
                  : null
              }
              mono
            />
          </div>
        </DetailsSection>

        {/* Topology --------------------------------------------------- */}
        <DetailsSection title="Topology" icon={<MapPin size={12} />}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <DetailsField
              label="Site"
              icon={<MapPin size={11} />}
              value={
                site ? (
                  <Link
                    to={`/sites/${site.id}`}
                    className="text-foreground hover:text-primary-300 transition-colors underline-offset-2 hover:underline"
                  >
                    {site.name}
                  </Link>
                ) : null
              }
            />
            <DetailsField
              label="Wi-Fi"
              icon={<Wifi size={11} />}
              value={
                wifi ? (
                  <span className="inline-flex items-center gap-2">
                    <span>{wifi.ssid}</span>
                    {wifi.band ? (
                      <Chip
                        size="sm"
                        variant="flat"
                        classNames={{
                          base: "h-5 bg-foreground/[0.05] border border-foreground/[0.1]",
                          content:
                            "text-[10px] font-mono uppercase tracking-wider px-1.5 text-default-500",
                        }}
                      >
                        {wifi.band}
                      </Chip>
                    ) : null}
                  </span>
                ) : null
              }
              emptyText="Wired only"
            />
          </div>
        </DetailsSection>

        {/* IP Map (embedded) ---------------------------------------- */}
        <DetailsSection
          title="IP map"
          icon={<NetworkIcon size={12} />}
          padded={false}
          rightSlot={
            <span className="text-[10px] font-mono text-default-500">
              {network.subnet}
            </span>
          }
        >
          <NetworkIpMap
            network={network}
            interfaces={interfaces}
            hosts={hosts}
            vips={vips}
            clusters={clusters}
            appliances={appliances}
          />
        </DetailsSection>


        {/* Metadata -------------------------------------------------- */}
        <DetailsSection title="Metadata">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <DetailsField
              label="Created"
              value={
                <span title={format(new Date(network.created_at), "PPpp")}>
                  {formatDistanceToNow(new Date(network.created_at), {
                    addSuffix: true,
                  })}
                </span>
              }
            />
            <DetailsField
              label="Updated"
              value={
                <span title={format(new Date(network.updated_at), "PPpp")}>
                  {formatDistanceToNow(new Date(network.updated_at), {
                    addSuffix: true,
                  })}
                </span>
              }
            />
          </div>
        </DetailsSection>
      </DetailsLayout>

      {/* Stacked edit modal */}
      <NetworkFormModal
        isOpen={editOpen}
        onClose={() => setEditOpen(false)}
        network={network}
        sites={sites}
        wifis={wifis}
      />

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={`Delete "${network.subnet}"?`}
        description={
          <>
            This will permanently remove the network and{" "}
            <span className="text-foreground font-medium">cascade-delete</span>{" "}
            all interfaces inside it. This action cannot be undone.
          </>
        }
        confirmLabel="Delete network"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </>
  );
}
