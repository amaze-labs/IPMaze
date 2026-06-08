import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Chip, Spinner } from "@heroui/react";
import {
  Boxes,
  Cable,
  Cpu,
  HardDrive,
  RefreshCw,
  Server,
  Tag,
  Trash2,
} from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import { getHost, deleteHost } from "@/api/endpoints/hosts";
import { listHosts } from "@/api/endpoints/hosts";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listLabels } from "@/api/endpoints/labels";
import { listClusters } from "@/api/endpoints/clusters";
import { clusterColor } from "@/lib/clusterColor";
import { labelColor } from "@/lib/labelColor";
import { DetailsLayout } from "@/components/common/DetailsLayout";
import { DetailsSection } from "@/components/common/DetailsSection";
import { DetailsField } from "@/components/common/DetailsField";
import { EmptyState } from "@/components/common/EmptyState";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { HostFormModal } from "@/components/hosts/HostFormModal";

export function HostDetailsPage() {
  const { hostId } = useParams<{ hostId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const hostQuery = useQuery({
    queryKey: ["hosts", hostId],
    queryFn: () => getHost(hostId as string),
    enabled: !!hostId,
  });
  const allHostsQuery = useQuery({ queryKey: ["hosts"], queryFn: listHosts });
  const interfacesQuery = useQuery({
    queryKey: ["interfaces"],
    queryFn: listInterfaces,
  });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
  });
  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const labelsQuery = useQuery({ queryKey: ["labels"], queryFn: listLabels });
  const clustersQuery = useQuery({
    queryKey: ["clusters"],
    queryFn: listClusters,
  });

  const host = hostQuery.data;
  const allHosts = allHostsQuery.data ?? [];
  const allInterfaces = interfacesQuery.data ?? [];
  const allNetworks = networksQuery.data ?? [];
  const allSites = sitesQuery.data ?? [];
  const allLabels = labelsQuery.data ?? [];
  const allClusters = clustersQuery.data ?? [];

  const myInterfaces = useMemo(
    () => (host ? allInterfaces.filter((i) => i.host_id === host.id) : []),
    [host, allInterfaces]
  );
  const networkById = useMemo(
    () => new Map(allNetworks.map((n) => [n.id, n])),
    [allNetworks]
  );
  const siteById = useMemo(
    () => new Map(allSites.map((s) => [s.id, s])),
    [allSites]
  );
  const cluster = useMemo(
    () =>
      host && host.cluster_id
        ? allClusters.find((c) => c.id === host.cluster_id)
        : undefined,
    [host, allClusters]
  );
  const parentHost = useMemo(
    () =>
      host && host.parent_host_id
        ? allHosts.find((h) => h.id === host.parent_host_id)
        : undefined,
    [host, allHosts]
  );
  const myLabels = useMemo(
    () =>
      host
        ? allLabels.filter((l) => host.label_ids?.includes(l.id))
        : [],
    [host, allLabels]
  );

  const [editOpen, setEditOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const deleteMutation = useMutation({
    mutationFn: async () => deleteHost(hostId as string),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      navigate("/hosts");
    },
  });

  if (hostQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="primary" size="lg" />
      </div>
    );
  }
  if (hostQuery.isError) {
    return (
      <EmptyState
        icon={<Server size={24} />}
        title="Couldn't load this host"
        description={(hostQuery.error as Error).message}
        action={{
          label: "Retry",
          icon: <RefreshCw size={14} />,
          onClick: () => hostQuery.refetch(),
        }}
      />
    );
  }
  if (!host) {
    return (
      <EmptyState
        icon={<Server size={24} />}
        title="Host not found"
        description="It may have been deleted, or the link is stale."
        action={{
          label: "Back to hosts",
          onClick: () => navigate("/hosts"),
        }}
      />
    );
  }

  const KindIcon = host.kind === "virtual" ? Cpu : HardDrive;
  const clusterColors = cluster ? clusterColor(cluster.id) : null;

  return (
    <>
      <DetailsLayout
        resourceType="Host"
        title={host.hostname}
        subtitle={host.description ?? undefined}
        uuid={host.id}
        backTo="/hosts"
        backLabel="All hosts"
        onEdit={() => setEditOpen(true)}
        onDelete={() => setConfirmDeleteOpen(true)}
        isDeleting={deleteMutation.isPending}
      >
        {/* Classification ------------------------------------------- */}
        <DetailsSection title="Classification">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
            <DetailsField
              label="Type"
              icon={<KindIcon size={11} />}
              value={
                <Chip
                  size="sm"
                  variant="flat"
                  classNames={{
                    base:
                      host.kind === "virtual"
                        ? "h-6 bg-secondary/15 border border-secondary/30"
                        : "h-6 bg-foreground/[0.06] border border-foreground/[0.10]",
                    content:
                      "text-[10px] font-mono uppercase tracking-wider px-1.5 " +
                      (host.kind === "virtual"
                        ? "text-secondary"
                        : "text-default-400"),
                  }}
                  startContent={<KindIcon size={10} className="ml-1" />}
                >
                  {host.kind === "virtual" ? "Virtual" : "Physical"}
                </Chip>
              }
            />
            <DetailsField
              label="Cluster"
              icon={<Boxes size={11} />}
              value={
                cluster && clusterColors ? (
                  <Link
                    to={`/clusters/${cluster.id}`}
                    className="inline-flex items-center h-6 px-2 rounded-full border text-[10px] uppercase tracking-wider font-medium whitespace-nowrap hover:opacity-80 transition-opacity"
                    style={{
                      borderColor: clusterColors.borderColor,
                      color: clusterColors.color,
                    }}
                  >
                    {cluster.name}
                  </Link>
                ) : null
              }
            />
            {host.kind === "virtual" ? (
              <DetailsField
                label="Parent host"
                icon={<HardDrive size={11} />}
                value={
                  parentHost ? (
                    <Link
                      to={`/hosts/${parentHost.id}`}
                      className="font-mono hover:text-primary-300 transition-colors underline-offset-2 hover:underline"
                    >
                      {parentHost.hostname}
                    </Link>
                  ) : null
                }
              />
            ) : null}
          </div>
        </DetailsSection>

        {/* Labels ---------------------------------------------------- */}
        {myLabels.length > 0 && (
          <DetailsSection title="Labels" icon={<Tag size={12} />}>
            <div className="flex flex-wrap gap-1.5">
              {myLabels.map((l) => {
                const c = labelColor(l.id);
                return (
                  <span
                    key={l.id}
                    className="inline-flex items-center gap-1 h-6 px-2 rounded-full border text-[10px] uppercase tracking-wider font-medium whitespace-nowrap"
                    style={{ borderColor: c.borderColor, color: c.color }}
                  >
                    <Tag size={10} />
                    {l.name}
                  </span>
                );
              })}
            </div>
          </DetailsSection>
        )}

        {/* Interfaces ------------------------------------------------ */}
        <DetailsSection
          title="Interfaces"
          icon={<Cable size={12} />}
          rightSlot={
            <span className="text-[10px] font-mono text-default-500">
              {myInterfaces.length}
            </span>
          }
        >
          {myInterfaces.length === 0 ? (
            <p className="text-sm text-default-400/70 italic">
              No interfaces configured. Use Edit to add one.
            </p>
          ) : (
            <ul className="divide-y divide-foreground/[0.05] -mx-2">
              {myInterfaces.map((iface) => {
                const net = networkById.get(iface.network_id);
                const site = net ? siteById.get(net.site_id) : undefined;
                return (
                  <li key={iface.id}>
                    <div className="px-3 py-3 grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-2 sm:items-center">
                      <div className="flex items-center gap-2 min-w-0">
                        <Cable
                          size={13}
                          className="text-default-400 shrink-0"
                        />
                        <span className="font-mono font-medium text-sm truncate">
                          {iface.name}
                        </span>
                        {iface.tagged && (
                          <Chip
                            size="sm"
                            variant="flat"
                            classNames={{
                              base: "h-4 bg-warning/15 border border-warning/30",
                              content:
                                "text-[9px] uppercase tracking-wider px-1.5 text-warning",
                            }}
                          >
                            Tagged
                          </Chip>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {iface.ip ? (
                          <Chip
                            size="sm"
                            variant="flat"
                            classNames={{
                              base: "h-5 bg-foreground/[0.04] border border-foreground/[0.08]",
                              content:
                                "text-[10px] font-mono tracking-wider px-1.5 text-default-500",
                            }}
                          >
                            {iface.ip}
                          </Chip>
                        ) : (
                          <span className="text-[10px] font-mono tracking-wider px-1.5 text-default-400">
                            —
                          </span>
                        )}
                        {iface.mac && (
                          <Chip
                            size="sm"
                            variant="flat"
                            classNames={{
                              base: "h-5 bg-foreground/[0.04] border border-foreground/[0.08]",
                              content:
                                "text-[10px] font-mono tracking-wider px-1.5 text-default-500",
                            }}
                          >
                            {iface.mac}
                          </Chip>
                        )}
                      </div>
                      {net && (
                        <Link
                          to={`/networks/${net.id}`}
                          className="text-xs text-default-400 hover:text-foreground transition-colors text-left sm:text-right truncate"
                          title={`${net.subnet}${site ? " · " + site.name : ""}`}
                        >
                          <span className="font-mono">{net.subnet}</span>
                          {site && (
                            <span className="text-default-500">
                              {" · " + site.name}
                            </span>
                          )}
                        </Link>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </DetailsSection>

        {/* Metadata -------------------------------------------------- */}
        <DetailsSection title="Metadata">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <DetailsField
              label="Created"
              value={
                <span title={format(new Date(host.created_at), "PPpp")}>
                  {formatDistanceToNow(new Date(host.created_at), {
                    addSuffix: true,
                  })}
                </span>
              }
            />
            <DetailsField
              label="Updated"
              value={
                <span title={format(new Date(host.updated_at), "PPpp")}>
                  {formatDistanceToNow(new Date(host.updated_at), {
                    addSuffix: true,
                  })}
                </span>
              }
            />
          </div>
        </DetailsSection>
      </DetailsLayout>

      <HostFormModal
        isOpen={editOpen}
        onClose={() => setEditOpen(false)}
        host={host}
        labels={allLabels}
        clusters={allClusters}
      />

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={`Delete "${host.hostname}"?`}
        description={
          <>
            This will permanently remove the host and{" "}
            <span className="text-foreground font-medium">cascade-delete</span>{" "}
            all its interfaces. This action cannot be undone.
          </>
        }
        confirmLabel="Delete host"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </>
  );
}
