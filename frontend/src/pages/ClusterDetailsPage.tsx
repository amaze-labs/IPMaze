import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Chip, Spinner } from "@heroui/react";
import {
  Boxes,
  Cpu,
  HardDrive,
  RefreshCw,
  Server,
  Trash2,
  Waypoints,
} from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import { getCluster, deleteCluster } from "@/api/endpoints/clusters";
import { listHosts } from "@/api/endpoints/hosts";
import { listVips } from "@/api/endpoints/vips";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { clusterColor } from "@/lib/clusterColor";
import { DetailsLayout } from "@/components/common/DetailsLayout";
import { DetailsSection } from "@/components/common/DetailsSection";
import { EmptyState } from "@/components/common/EmptyState";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ClusterFormModal } from "@/components/clusters/ClusterFormModal";

export function ClusterDetailsPage() {
  const { clusterId } = useParams<{ clusterId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const clusterQuery = useQuery({
    queryKey: ["clusters", clusterId],
    queryFn: () => getCluster(clusterId as string),
    enabled: !!clusterId,
  });
  const hostsQuery = useQuery({ queryKey: ["hosts"], queryFn: listHosts });
  const vipsQuery = useQuery({ queryKey: ["vips"], queryFn: listVips });
  const interfacesQuery = useQuery({
    queryKey: ["interfaces"],
    queryFn: listInterfaces,
  });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
  });
  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });

  const cluster = clusterQuery.data;
  const allHosts = hostsQuery.data ?? [];
  const allVips = vipsQuery.data ?? [];
  const allInterfaces = interfacesQuery.data ?? [];
  const allNetworks = networksQuery.data ?? [];
  const allSites = sitesQuery.data ?? [];

  const memberHosts = useMemo(
    () =>
      cluster ? allHosts.filter((h) => h.cluster_id === cluster.id) : [],
    [cluster, allHosts]
  );
  const memberVips = useMemo(
    () => (cluster ? allVips.filter((v) => v.cluster_id === cluster.id) : []),
    [cluster, allVips]
  );
  /**
   * Guests: the VMs that RUN ON this cluster's nodes (#133). Derived from the
   * placement sets rather than stored — a VM belongs to the cluster whose
   * software it runs (k8s), not to the one whose hardware carries it, so this
   * list has no membership row behind it. `node` is null while the VM is
   * eligible on several nodes and none is pinned: under HA that is the honest
   * answer, not a missing value.
   */
  const guestHosts = useMemo(() => {
    if (!cluster) return [];
    const nodeIds = new Set(
      memberHosts.filter((h) => h.kind === "physical").map((h) => h.id)
    );
    if (nodeIds.size === 0) return [];
    const byId = new Map(allHosts.map((h) => [h.id, h]));
    return allHosts
      .filter(
        (h) =>
          h.kind === "virtual" &&
          h.parent_host_ids.some((id) => nodeIds.has(id))
      )
      .map((h) => ({
        host: h,
        node: h.parent_host_id ? byId.get(h.parent_host_id) ?? null : null,
        eligible: h.parent_host_ids.length,
      }))
      .sort((a, b) =>
        a.host.hostname.localeCompare(b.host.hostname, undefined, {
          sensitivity: "base",
        })
      );
  }, [cluster, memberHosts, allHosts]);
  const networkById = useMemo(
    () => new Map(allNetworks.map((n) => [n.id, n])),
    [allNetworks]
  );
  const siteById = useMemo(
    () => new Map(allSites.map((s) => [s.id, s])),
    [allSites]
  );
  const interfacesByHost = useMemo(() => {
    const m = new Map<string, typeof allInterfaces>();
    for (const i of allInterfaces) {
      const arr = m.get(i.host_id) ?? [];
      arr.push(i);
      m.set(i.host_id, arr);
    }
    return m;
  }, [allInterfaces]);

  const [editOpen, setEditOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const deleteMutation = useMutation({
    mutationFn: async () => deleteCluster(clusterId as string),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["clusters"] });
      // Deleting a cluster sets cluster_id to NULL on members — refetch
      // hosts and vips so the UI reflects that.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["vips"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // The site overview lists its clusters (name, members) and their VIPs count in the allocation.
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      navigate("/clusters");
    },
  });

  if (clusterQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (clusterQuery.isError) {
    return (
      <EmptyState
        icon={<Boxes size={24} />}
        title="Couldn't load this cluster"
        description={(clusterQuery.error as Error).message}
        action={{
          label: "Retry",
          icon: <RefreshCw size={14} />,
          onClick: () => clusterQuery.refetch(),
        }}
      />
    );
  }
  if (!cluster) {
    return (
      <EmptyState
        icon={<Boxes size={24} />}
        title="Cluster not found"
        description="It may have been deleted, or the link is stale."
        action={{
          label: "Back to clusters",
          onClick: () => navigate("/clusters"),
        }}
      />
    );
  }

  const colors = clusterColor(cluster.id);

  return (
    <>
      <DetailsLayout
        resourceType="Cluster"
        title={
          <span style={{ color: colors.color }}>{cluster.name}</span>
        }
        subtitle={cluster.description ?? undefined}
        uuid={cluster.id}
        backTo="/clusters"
        backLabel="All clusters"
        onEdit={() => setEditOpen(true)}
        onDelete={() => setConfirmDeleteOpen(true)}
        isDeleting={deleteMutation.isPending}
      >
        {/* Host members --------------------------------------------- */}
        <DetailsSection
          title="Host members"
          icon={<Server size={12} />}
          rightSlot={
            <span className="text-[10px] font-mono text-default-500">
              {memberHosts.length}
            </span>
          }
        >
          {memberHosts.length === 0 ? (
            <p className="text-sm text-default-400/70 italic">
              No hosts in this cluster yet. Use Edit to assign members.
            </p>
          ) : (
            <ul className="divide-y divide-foreground/[0.05] -mx-2">
              {memberHosts.map((h) => {
                const KindIcon = h.kind === "virtual" ? Cpu : HardDrive;
                const iface = interfacesByHost.get(h.id)?.[0];
                const net = iface?.network_id
                  ? networkById.get(iface.network_id)
                  : null;
                const site = net ? siteById.get(net.site_id) : null;
                return (
                  <li key={h.id}>
                    <Link
                      to={`/hosts/${h.id}`}
                      className="w-full text-left px-3 py-3 flex items-center gap-3 hover:bg-foreground/[0.03] rounded-lg transition-colors"
                    >
                      <KindIcon
                        size={14}
                        className="text-default-400 shrink-0"
                      />
                      <span className="font-mono font-medium text-sm flex-1 truncate">
                        {h.hostname}
                      </span>
                      <div className="hidden sm:flex items-center gap-2 text-xs text-default-500">
                        {iface?.ip && (
                          <span className="font-mono">{iface.ip}</span>
                        )}
                        {net && (
                          <span className="font-mono">{net.subnet}</span>
                        )}
                        {site && <span>{site.name}</span>}
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </DetailsSection>

        {/* Guests (derived) ------------------------------------------- */}
        {guestHosts.length > 0 && (
          <DetailsSection
            title="Guests"
            icon={<Cpu size={12} />}
            rightSlot={
              <span className="text-[10px] font-mono text-default-500">
                {guestHosts.length}
              </span>
            }
          >
            <p className="text-[11px] text-default-500/80 italic mb-2">
              VMs running on this cluster&apos;s nodes. Derived from their
              placement — they are not members.
            </p>
            <ul className="divide-y divide-foreground/[0.05] -mx-2">
              {guestHosts.map(({ host: g, node, eligible }) => (
                <li key={g.id}>
                  <Link
                    to={`/hosts/${g.id}`}
                    className="w-full text-left px-3 py-3 flex items-center gap-3 hover:bg-foreground/[0.03] rounded-lg transition-colors"
                  >
                    <Cpu size={14} className="text-default-400 shrink-0" />
                    <span className="font-mono font-medium text-sm flex-1 truncate">
                      {g.hostname}
                    </span>
                    <span className="text-xs text-default-500 font-mono">
                      {node ? (
                        <>
                          <span className="text-default-400">on </span>
                          {node.hostname}
                        </>
                      ) : (
                        <span className="italic">
                          any of {eligible} node{eligible > 1 ? "s" : ""}
                        </span>
                      )}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </DetailsSection>
        )}

        {/* VIP members ----------------------------------------------- */}
        <DetailsSection
          title="VIP members"
          icon={<Waypoints size={12} />}
          rightSlot={
            <span className="text-[10px] font-mono text-default-500">
              {memberVips.length}
            </span>
          }
        >
          {memberVips.length === 0 ? (
            <p className="text-sm text-default-400/70 italic">
              No virtual IPs assigned to this cluster.
            </p>
          ) : (
            <ul className="divide-y divide-foreground/[0.05] -mx-2">
              {memberVips.map((v) => {
                const net = networkById.get(v.network_id);
                const site = net ? siteById.get(net.site_id) : null;
                return (
                  <li key={v.id}>
                    <Link
                      to={`/vips/${v.id}`}
                      className="w-full text-left px-3 py-3 flex items-center gap-3 hover:bg-foreground/[0.03] rounded-lg transition-colors"
                    >
                      <Waypoints
                        size={14}
                        className="shrink-0 text-default-500"
                      />
                      <span className="font-mono font-medium text-sm flex-1 truncate">
                        {v.hostname}
                      </span>
                      <div className="hidden sm:flex items-center gap-2 text-xs text-default-500">
                        <span className="font-mono">{v.ip}</span>
                        {net && (
                          <span className="font-mono">{net.subnet}</span>
                        )}
                        {site && <span>{site.name}</span>}
                      </div>
                      <Chip
                        size="sm"
                        variant="soft"
                        className="rounded-full h-5 bg-foreground/[0.04] border border-foreground/[0.08] sm:hidden"
                      >
                        <Chip.Label className="text-[10px] font-mono tracking-wider px-1.5 text-default-500">
                          {v.ip}
                        </Chip.Label>
                      </Chip>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </DetailsSection>

        {/* Metadata -------------------------------------------------- */}
        <DetailsSection title="Metadata">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <div className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium mb-1">
                Created
              </div>
              <div
                className="text-sm text-foreground"
                title={format(new Date(cluster.created_at), "PPpp")}
              >
                {formatDistanceToNow(new Date(cluster.created_at), {
                  addSuffix: true,
                })}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium mb-1">
                Updated
              </div>
              <div
                className="text-sm text-foreground"
                title={format(new Date(cluster.updated_at), "PPpp")}
              >
                {formatDistanceToNow(new Date(cluster.updated_at), {
                  addSuffix: true,
                })}
              </div>
            </div>
          </div>
        </DetailsSection>
      </DetailsLayout>

      <ClusterFormModal
        isOpen={editOpen}
        onClose={() => setEditOpen(false)}
        cluster={cluster}
        hosts={allHosts}
        vips={allVips}
      />

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={`Delete "${cluster.name}"?`}
        description={
          <>
            This will permanently remove the cluster. Member hosts and VIPs
            will be{" "}
            <span className="text-foreground font-medium">detached</span>{" "}
            (they survive — only the grouping is gone).
          </>
        }
        confirmLabel="Delete cluster"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </>
  );
}
