import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { Boxes, Plus, RefreshCw, Trash2 } from "lucide-react";

import { deleteCluster, listClusters } from "@/api/endpoints/clusters";
import { listHosts, listHostsOverview } from "@/api/endpoints/hosts";
import { listSites } from "@/api/endpoints/sites";
import { listVips } from "@/api/endpoints/vips";
import type { Cluster, Host, HostOverview, Vip } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { ClusterBoard } from "@/components/clusters/board/ClusterBoard";
import { ClusterInspector } from "@/components/clusters/board/ClusterInspector";
import { ClusterFormModal } from "@/components/clusters/ClusterFormModal";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { section } from "@/components/common/Section";
import { Button } from "@/components/ui/Button";
import { boardSections, clusterFacts } from "@/lib/clusterBoard";
import { clusterColor } from "@/lib/clusterColor";
import { cn } from "@/lib/utils";

const NO_CLUSTERS: Cluster[] = [];
const NO_ROWS: HostOverview[] = [];
const NO_VIPS: Vip[] = [];
const NO_HOSTS: Host[] = [];

/**
 * Clusters board: every cluster at once — hypervisors as node columns with
 * their guests inside, the others as cards. The selection IS the route
 * (`/clusters/:clusterId`): it lights that cluster's hosts on the board and
 * opens its inspector. A cluster stores only a name and a description; the
 * rest comes from the hosts overview.
 */
export function ClustersPage() {
  const { clusterId = null } = useParams<{ clusterId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();

  const clustersQ = useQuery({ queryKey: ["clusters"], queryFn: listClusters });
  const rowsQ = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  const vipsQ = useQuery({ queryKey: ["vips"], queryFn: listVips });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  // The editor's member pickers take the plain lists.
  const hostsQ = useQuery({ queryKey: ["hosts"], queryFn: listHosts });

  const clusters = clustersQ.data ?? NO_CLUSTERS;
  const rows = rowsQ.data ?? NO_ROWS;
  const vips = vipsQ.data ?? NO_VIPS;
  const facts = useMemo(() => clusterFacts(clusters, rows, vips), [clusters, rows, vips]);
  const { hypervisors, others } = useMemo(() => boardSections(facts), [facts]);

  const siteNames = useMemo(() => new Map((sitesQ.data ?? []).map((s) => [s.id, s.name])), [sitesQ.data]);
  const siteName = useCallback((id: string) => siteNames.get(id), [siteNames]);
  const hostnames = useMemo(() => new Map(rows.map((r) => [r.id, r.hostname])), [rows]);
  const hostname = useCallback((id: string) => hostnames.get(id), [hostnames]);

  const selected = facts.find((f) => f.cluster.id === clusterId);
  const notFound = !!clusterId && clustersQ.isSuccess && !selected;

  // The editor gets a SNAPSHOT taken on Edit: a refetch would reset the form.
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Cluster | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  useEffect(() => setDeleteOpen(false), [clusterId]);

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => deleteCluster(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["clusters"] });
      // Members and VIPs lose their cluster_id.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["vips"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // The site overview lists its clusters (name, members) and their VIPs count in the allocation.
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      setDeleteOpen(false);
      navigate("/clusters");
    },
  });

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  const loading = clustersQ.isLoading || rowsQ.isLoading;
  const error = clustersQ.error ?? rowsQ.error;

  let body;
  if (loading) {
    body = (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  } else if (error) {
    body = (
      <EmptyState
        icon={<Boxes size={24} />}
        title="Couldn't load the clusters"
        description={(error as Error).message}
        action={{
          label: "Retry",
          icon: <RefreshCw size={14} />,
          onClick: () => {
            void clustersQ.refetch();
            void rowsQ.refetch();
          },
        }}
      />
    );
  } else if (clusters.length === 0) {
    body = (
      <EmptyState
        icon={<Boxes size={24} />}
        title="No clusters yet"
        description="Group the hosts that run one thing together: a Proxmox VE, a Kubernetes, a Patroni pair."
        action={canWrite ? { label: "Add cluster", icon: <Plus size={14} />, onClick: openCreate } : undefined}
      />
    );
  }

  return (
    <div className="animate-fade-in">
      <header className="flex items-center justify-between gap-3 pb-4 sm:pb-5">
        <h1 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight">
          Clusters
          {!body && <span className="font-mono text-sm font-normal tabular-nums text-default-400">· {clusters.length}</span>}
        </h1>
        <ReadOnlyTooltip show={!canWrite}>
          <Button variant="primary" startContent={<Plus size={16} />} isDisabled={!canWrite} aria-label="Add cluster" onPress={openCreate}>
            <span className="hidden sm:inline">Add cluster</span>
          </Button>
        </ReadOnlyTooltip>
      </header>

      {body ?? (
        <>
          <nav
            aria-label="Clusters"
            className="-mx-4 mb-5 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0"
          >
            {facts.map((f) => {
              const on = f.cluster.id === clusterId;
              const c = clusterColor(f.cluster.id);
              return (
                <Link
                  key={f.cluster.id}
                  to={on ? "/clusters" : `/clusters/${f.cluster.id}`}
                  aria-current={on ? "page" : undefined}
                  className={cn(
                    "inline-flex h-[30px] shrink-0 items-center gap-2 rounded-full border px-3 font-mono text-xs font-medium",
                    on ? "" : "border-foreground/[0.08] text-default-600 hover:border-foreground/20"
                  )}
                  style={on ? { borderColor: c.borderColor, background: c.fill, color: c.color } : undefined}
                >
                  <span aria-hidden className="h-2 w-2 rounded-[3px]" style={{ background: c.color }} />
                  {f.cluster.name}
                  <span className="text-[11px] text-default-400">{f.members.length}</span>
                </Link>
              );
            })}
          </nav>

          <div className={cn("grid gap-5", (selected || notFound) && "xl:grid-cols-[minmax(0,1fr)_340px] xl:items-start")}>
            <ClusterBoard hypervisors={hypervisors} others={others} selectedId={selected ? clusterId : null} siteName={siteName} />
            {selected ? (
              <ClusterInspector
                f={selected}
                hostname={hostname}
                siteName={siteName}
                canWrite={canWrite}
                onEdit={() => {
                  setEditing(selected.cluster);
                  setFormOpen(true);
                }}
                onDelete={() => setDeleteOpen(true)}
                onClose={() => navigate("/clusters")}
              />
            ) : notFound ? (
              <aside className={cn(section, "order-first p-[18px] xl:order-none")}>
                <p className="font-semibold">Cluster not found</p>
                <p className="mt-1 text-sm text-default-400">It may have been deleted, or it is outside the current scope.</p>
              </aside>
            ) : null}
          </div>
        </>
      )}

      <ClusterFormModal
        isOpen={formOpen}
        onClose={() => setFormOpen(false)}
        cluster={editing}
        hosts={hostsQ.data ?? NO_HOSTS}
        vips={vips}
        onCreated={(c) => navigate(`/clusters/${c.id}`)}
        onDeleted={() => navigate("/clusters")}
      />
      <ConfirmDialog
        isOpen={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => selected && deleteMutation.mutate(selected.cluster.id)}
        title={`Delete "${selected?.cluster.name ?? ""}"?`}
        description={
          <>
            Member hosts and VIPs will be <span className="font-medium text-foreground">detached</span> (they survive —
            only the grouping is gone). This action cannot be undone.
          </>
        }
        confirmLabel="Delete cluster"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </div>
  );
}
