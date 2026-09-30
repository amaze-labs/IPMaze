import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { ArrowLeft, Cable, RefreshCw, Server, Trash2 } from "lucide-react";

import { ApiError } from "@/api/client";
import type { Cluster, Host, HostOverviewInterface, Label } from "@/api/schemas";
import { deleteHost, getHost, getHostOverview, listHostsOverview } from "@/api/endpoints/hosts";
import { listAppliances } from "@/api/endpoints/appliances";
import { detachBridge, unlinkInterface } from "@/api/endpoints/hostLinks";
import { listSites } from "@/api/endpoints/sites";
import { listLabels } from "@/api/endpoints/labels";
import { listClusters } from "@/api/endpoints/clusters";
import { useTenant } from "@/auth/TenantContext";
import { DetailsSection } from "@/components/common/DetailsSection";
import { EmptyState } from "@/components/common/EmptyState";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { HostFormModal } from "@/components/hosts/HostFormModal";
import { HostInterfacesTable } from "@/components/hosts/parts/HostInterfacesTable";
import { HostDetailHeader } from "@/components/hosts/detail/HostDetailHeader";
import { HostFactTiles } from "@/components/hosts/detail/HostFactTiles";
import { HostPlacementSection } from "@/components/hosts/detail/HostPlacementSection";
import { HostBondsSection } from "@/components/hosts/detail/HostBondsSection";
import { HostNeighboursSection } from "@/components/hosts/detail/HostNeighboursSection";
import { HostDetailFooter } from "@/components/hosts/detail/HostDetailFooter";
import { InterfaceActions } from "@/components/hosts/detail/InterfaceActions";
import {
  ConnectInterfaceModal,
  type ConnectIface,
} from "@/components/bonds/ConnectInterfaceModal";
import { SITE_PARAM } from "@/lib/useSiteScope";

const NO_LABELS: Label[] = [];
const NO_CLUSTERS: Cluster[] = [];

/** A missing, foreign (404) or malformed (422) id: nothing to show. */
const isNotFound = (err: unknown) =>
  err instanceof ApiError && (err.status === 404 || err.status === 422);

/** The modal's view of an overview interface: it only needs the host id
 *  on top of what the row carries. */
const asConnectIface = (hostId: string, i: HostOverviewInterface): ConnectIface => ({
  id: i.id,
  host_id: hostId,
  name: i.name,
  ip: i.ip,
  bond_id: i.bond_id,
  bridged_to_interface_id: i.bridged_to_interface_id,
});

/**
 * `/hosts/:hostId` — the answer-first host detail (§3.6), read from the
 * overview endpoint. Order: header → fact tiles → interfaces (with the wiring
 * actions) → placement → bonds → neighbours → footer.
 */
export function HostDetailsPage() {
  const { hostId } = useParams<{ hostId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();

  // `/hosts`, keeping the site scope the user came from.
  const [params] = useSearchParams();
  const site = params.get(SITE_PARAM);
  const hostsHref = `/hosts${site ? `?${SITE_PARAM}=${encodeURIComponent(site)}` : ""}`;

  const rowQuery = useQuery({
    queryKey: ["hosts", "overview", hostId],
    queryFn: () => getHostOverview(hostId as string),
    enabled: !!hostId,
    // A 404 will not become a 200 by asking again.
    retry: (count, err) => !isNotFound(err) && count < 1,
  });
  // Every row: guests, eligible nodes and neighbours are other hosts.
  const rowsQuery = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });
  // Port names and cabled ports for the Connect modal (its `links` cover
  // both ends of every appliance link).
  const appliancesQuery = useQuery({ queryKey: ["appliances"], queryFn: listAppliances });

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [connectIface, setConnectIface] = useState<HostOverviewInterface | null>(null);

  // The editor's host is a SNAPSHOT taken when Edit is pressed, as on the
  // hosts page: a wiring change made from inside the editor refetches
  // `["hosts", id]`, and handing the modal that fresh object would reset the
  // form and lose what the user typed. The snapshot only moves on the next open.
  const [editingHost, setEditingHost] = useState<Host | null>(null);
  const [editPending, setEditPending] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  // The host the page shows now: an answer for a host we navigated away from
  // must not open its editor here.
  const currentHostId = useRef(hostId);
  currentHostId.current = hostId;

  // Kept live while the editor is open: it can create a label or a cluster.
  const labelsQuery = useQuery({ queryKey: ["labels"], queryFn: listLabels, enabled: editingHost !== null });
  const clustersQuery = useQuery({ queryKey: ["clusters"], queryFn: listClusters, enabled: editingHost !== null });

  const openEdit = async () => {
    if (!hostId || editPending) return;
    const forHost = hostId;
    setEditPending(true);
    setEditError(null);
    try {
      // The write model (label ids, cluster id, …) fetched fresh on every
      // open (`staleTime: 0`), so a second open never starts from an old
      // copy; the pickers' lists come from the cache when it is fresh.
      const [host] = await Promise.all([
        queryClient.fetchQuery({ queryKey: ["hosts", forHost], queryFn: () => getHost(forHost), staleTime: 0 }),
        queryClient.fetchQuery({ queryKey: ["labels"], queryFn: listLabels }),
        queryClient.fetchQuery({ queryKey: ["clusters"], queryFn: listClusters }),
      ]);
      if (currentHostId.current === forHost) setEditingHost(host);
    } catch (err) {
      if (currentHostId.current === forHost) {
        setEditError(`Couldn't open the editor: ${err instanceof Error ? err.message : "unknown error"}`);
      }
    } finally {
      setEditPending(false);
    }
  };

  // Another host's page (a neighbour or node link): nothing carries over.
  useEffect(() => {
    setEditingHost(null);
    setEditError(null);
    setEditPending(false);
  }, [hostId]);

  const row = rowQuery.data;
  // A refetch that fails keeps the last good `data`: after a delete (from
  // the editor, another tab) or a tenant switch the query 404s while `row`
  // still holds the old host. The error decides, not the stale row.
  const notFound = rowQuery.isError && isNotFound(rowQuery.error);
  // Guests, eligible nodes and their names come from the full list: until it
  // is here, what depends on it shows a neutral placeholder, never "no VMs".
  const peersKnown = rowsQuery.data !== undefined;
  const rows = useMemo(() => rowsQuery.data ?? (row ? [row] : []), [rowsQuery.data, row]);
  const hostsById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const siteNames = useMemo(
    () => new Map((sitesQuery.data ?? []).map((s) => [s.id, s.name])),
    [sitesQuery.data]
  );
  const siteName = (id: string) => siteNames.get(id);

  // ---- Connect modal inputs, from the overview rows ----
  const allIfaces = useMemo(
    () => rows.flatMap((r) => r.interfaces.map((i) => asConnectIface(r.id, i))),
    [rows]
  );
  const connectedInterfaceIds = useMemo(
    () => new Set(rows.flatMap((r) => r.interfaces.filter((i) => i.cabled_to).map((i) => i.id))),
    [rows]
  );
  const appliances = useMemo(() => appliancesQuery.data ?? [], [appliancesQuery.data]);
  const connectedPortIds = useMemo(() => {
    const s = new Set<string>();
    for (const a of appliances) {
      for (const l of a.links) {
        s.add(l.port_id);
        if (l.peer_port_id) s.add(l.peer_port_id);
      }
    }
    return s;
  }, [appliances]);

  const deleteMutation = useMutation({
    mutationFn: async () => deleteHost(hostId as string),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // The site overview aggregates this (allocation, hosts, appliances).
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      navigate(hostsHref);
    },
  });

  const unlinkMutation = useMutation({
    mutationFn: async (interfaceId: string) => unlinkInterface(interfaceId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["host-links"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      queryClient.invalidateQueries({ queryKey: ["topology"] });
      // The overview rows carry `cabled_to` on both ends.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
    },
  });

  const detachMutation = useMutation({
    mutationFn: async (vars: { vmInterfaceId: string; bridgeInterfaceId: string }) =>
      detachBridge(vars.vmInterfaceId, vars.bridgeInterfaceId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["interface-bridges"] });
      queryClient.invalidateQueries({ queryKey: ["topology"] });
      // The overview rows carry each VM interface's `bridges`.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
    },
  });

  if (rowQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (notFound || (!row && !rowQuery.isError)) {
    return (
      <EmptyState
        icon={<Server size={24} />}
        title="Host not found"
        description="It may have been deleted, it is outside the current scope, or the link is stale."
        action={{ label: "Back to hosts", icon: <ArrowLeft size={14} />, onClick: () => navigate(hostsHref) }}
      />
    );
  }
  if (!row) {
    return (
      <EmptyState
        icon={<Server size={24} />}
        title="Couldn't load this host"
        description={(rowQuery.error as Error).message}
        action={{ label: "Retry", icon: <RefreshCw size={14} />, onClick: () => rowQuery.refetch() }}
      />
    );
  }

  const addresses = row.interfaces.filter((i) => i.ip).length;
  // A VM's interfaces are bridged, not cabled: count what applies.
  const wired =
    row.kind === "virtual"
      ? `${row.interfaces.filter((i) => i.bridges.length > 0).length} bridged`
      : `${row.interfaces.filter((i) => i.cabled_to).length} cabled`;

  return (
    <div className="animate-fade-in pb-12">
      <HostDetailHeader
        row={row}
        siteName={row.site_id ? siteName(row.site_id) : undefined}
        backHref={hostsHref}
        canWrite={canWrite}
        onEdit={openEdit}
        onDelete={() => setConfirmDeleteOpen(true)}
        isEditLoading={editPending}
        editError={editError}
        onDismissEditError={() => setEditError(null)}
        isDeleting={deleteMutation.isPending}
      />

      <HostFactTiles
        row={row}
        hostsById={hostsById}
        peersKnown={peersKnown}
        siteName={row.site_id ? siteName(row.site_id) : undefined}
      />

      <div className="space-y-5">
        <DetailsSection
          title="Interfaces"
          icon={<Cable size={12} />}
          rightSlot={
            <span className="text-[11px] text-default-400">
              {addresses} address{addresses === 1 ? "" : "es"} · {wired} ·{" "}
              <span className="font-mono text-default-500">{row.interfaces.length}</span>
            </span>
          }
        >
          <HostInterfacesTable
            row={row}
            siteName={siteName}
            actions={(iface) => (
              <InterfaceActions
                iface={iface}
                hostKind={row.kind}
                canWrite={canWrite}
                onConnect={setConnectIface}
                onDisconnect={(i) => unlinkMutation.mutate(i.id)}
                onDetach={(i, bridgeInterfaceId) =>
                  detachMutation.mutate({ vmInterfaceId: i.id, bridgeInterfaceId })
                }
                disconnectingId={unlinkMutation.isPending ? unlinkMutation.variables : undefined}
                detaching={detachMutation.isPending ? detachMutation.variables : undefined}
              />
            )}
          />
        </DetailsSection>

        <HostPlacementSection row={row} hostsById={hostsById} peersKnown={peersKnown} />
        <HostBondsSection row={row} siteName={siteName} />
        <HostNeighboursSection row={row} rows={rows} siteName={siteName} />
        <HostDetailFooter row={row} />
      </div>

      <HostFormModal
        isOpen={editingHost !== null}
        onClose={() => setEditingHost(null)}
        host={editingHost}
        labels={labelsQuery.data ?? NO_LABELS}
        clusters={clustersQuery.data ?? NO_CLUSTERS}
        // Deleted from the editor: this page has nothing left to show.
        onDeleted={() => navigate(hostsHref)}
      />

      <ConnectInterfaceModal
        isOpen={connectIface !== null}
        onClose={() => setConnectIface(null)}
        sourceInterface={connectIface ? asConnectIface(row.id, connectIface) : null}
        sourceHost={row}
        appliances={appliances}
        interfaces={allIfaces}
        hosts={rows}
        connectedPortIds={connectedPortIds}
        connectedInterfaceIds={connectedInterfaceIds}
        attachedBridgeIds={new Set((connectIface?.bridges ?? []).map((b) => b.bridge_interface_id))}
      />

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={`Delete "${row.hostname}"?`}
        description={
          <>
            This will permanently remove the host and{" "}
            <span className="text-foreground font-medium">cascade-delete</span> all its interfaces. This action
            cannot be undone.
          </>
        }
        confirmLabel="Delete host"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </div>
  );
}

