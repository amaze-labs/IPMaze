import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import {
  Boxes,
  MapPin,
  Network as NetworkIcon,
  RefreshCw,
  Trash2,
  Waypoints,
} from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import { getVip, deleteVip } from "@/api/endpoints/vips";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listClusters } from "@/api/endpoints/clusters";
import { clusterColor } from "@/lib/clusterColor";
import { DetailsLayout } from "@/components/common/DetailsLayout";
import { DetailsSection } from "@/components/common/DetailsSection";
import { DetailsField } from "@/components/common/DetailsField";
import { EmptyState } from "@/components/common/EmptyState";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { VipFormModal } from "@/components/vips/VipFormModal";

export function VipDetailsPage() {
  const { vipId } = useParams<{ vipId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const vipQuery = useQuery({
    queryKey: ["vips", vipId],
    queryFn: () => getVip(vipId as string),
    enabled: !!vipId,
  });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
  });
  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const clustersQuery = useQuery({
    queryKey: ["clusters"],
    queryFn: listClusters,
  });

  const vip = vipQuery.data;
  const networks = networksQuery.data ?? [];
  const sites = sitesQuery.data ?? [];
  const clusters = clustersQuery.data ?? [];

  const network = useMemo(
    () => (vip ? networks.find((n) => n.id === vip.network_id) : undefined),
    [vip, networks]
  );
  const site = useMemo(
    () =>
      network ? sites.find((s) => s.id === network.site_id) : undefined,
    [network, sites]
  );
  const cluster = useMemo(
    () =>
      vip && vip.cluster_id
        ? clusters.find((c) => c.id === vip.cluster_id)
        : undefined,
    [vip, clusters]
  );

  const [editOpen, setEditOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const deleteMutation = useMutation({
    mutationFn: async () => deleteVip(vipId as string),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["vips"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // The site overview aggregates this (allocation, hosts, appliances).
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      navigate("/vips");
    },
  });

  if (vipQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (vipQuery.isError) {
    return (
      <EmptyState
        icon={<Waypoints size={24} />}
        title="Couldn't load this VIP"
        description={(vipQuery.error as Error).message}
        action={{
          label: "Retry",
          icon: <RefreshCw size={14} />,
          onClick: () => vipQuery.refetch(),
        }}
      />
    );
  }
  if (!vip) {
    return (
      <EmptyState
        icon={<Waypoints size={24} />}
        title="VIP not found"
        description="It may have been deleted, or the link is stale."
        action={{
          label: "Back to VIPs",
          onClick: () => navigate("/vips"),
        }}
      />
    );
  }

  const colors = cluster ? clusterColor(cluster.id) : null;

  return (
    <>
      <DetailsLayout
        resourceType="Virtual IP"
        title={vip.hostname}
        subtitle={vip.description ?? undefined}
        uuid={vip.id}
        backTo="/vips"
        backLabel="All VIPs"
        onEdit={() => setEditOpen(true)}
        onDelete={() => setConfirmDeleteOpen(true)}
        isDeleting={deleteMutation.isPending}
      >
        {/* Addressing ------------------------------------------------ */}
        <DetailsSection title="Addressing">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <DetailsField label="IP" value={vip.ip} mono />
            <DetailsField label="MAC" value={vip.mac} mono />
          </div>
        </DetailsSection>

        {/* Topology -------------------------------------------------- */}
        <DetailsSection title="Topology">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
            <DetailsField
              label="Network"
              icon={<NetworkIcon size={11} />}
              value={
                network ? (
                  <Link
                    to={`/networks/${network.id}`}
                    className="font-mono text-foreground hover:text-primary-300 transition-colors underline-offset-2 hover:underline"
                  >
                    {network.subnet}
                  </Link>
                ) : null
              }
            />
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
              label="Cluster"
              icon={<Boxes size={11} />}
              value={
                cluster && colors ? (
                  <Link
                    to={`/clusters/${cluster.id}`}
                    className="inline-flex items-center h-6 px-2 rounded-full border text-[10px] uppercase tracking-wider font-medium whitespace-nowrap hover:opacity-80 transition-opacity"
                    style={{
                      borderColor: colors.borderColor,
                      color: colors.color,
                    }}
                  >
                    {cluster.name}
                  </Link>
                ) : null
              }
            />
          </div>
        </DetailsSection>

        {/* Metadata -------------------------------------------------- */}
        <DetailsSection title="Metadata">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <DetailsField
              label="Created"
              value={
                <span title={format(new Date(vip.created_at), "PPpp")}>
                  {formatDistanceToNow(new Date(vip.created_at), {
                    addSuffix: true,
                  })}
                </span>
              }
            />
            <DetailsField
              label="Updated"
              value={
                <span title={format(new Date(vip.updated_at), "PPpp")}>
                  {formatDistanceToNow(new Date(vip.updated_at), {
                    addSuffix: true,
                  })}
                </span>
              }
            />
          </div>
        </DetailsSection>
      </DetailsLayout>

      <VipFormModal
        isOpen={editOpen}
        onClose={() => setEditOpen(false)}
        vip={vip}
        networks={networks}
        clusters={clusters}
      />

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={`Delete "${vip.hostname}"?`}
        description={
          <>
            This will permanently remove the VIP. This action cannot be undone.
          </>
        }
        confirmLabel="Delete VIP"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </>
  );
}
