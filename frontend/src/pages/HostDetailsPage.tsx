import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Chip, Spinner } from "@heroui/react";
import {
  Boxes,
  Cable,
  Cpu,
  HardDrive,
  Network as NetworkIcon,
  Plug,
  RefreshCw,
  Server,
  Tag,
  Trash2,
  Unplug,
} from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import { Interface } from "@/api/schemas";
import { getHost, deleteHost } from "@/api/endpoints/hosts";
import { listHosts } from "@/api/endpoints/hosts";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listAppliances, listApplianceLinks } from "@/api/endpoints/appliances";
import {
  listHostLinks,
  unlinkInterface,
  listInterfaceBridges,
  detachBridge,
} from "@/api/endpoints/hostLinks";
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
import { CopyableChip } from "@/components/common/CopyableValue";
import { HostFormModal } from "@/components/hosts/HostFormModal";
import { ConnectInterfaceModal } from "@/components/bonds/ConnectInterfaceModal";
import { portName } from "@/lib/ports";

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
  const appliancesQuery = useQuery({
    queryKey: ["appliances"],
    queryFn: listAppliances,
  });
  const applianceLinksQuery = useQuery({
    queryKey: ["appliance-links"],
    queryFn: listApplianceLinks,
  });
  const hostLinksQuery = useQuery({
    queryKey: ["host-links"],
    queryFn: listHostLinks,
  });
  const interfaceBridgesQuery = useQuery({
    queryKey: ["interface-bridges"],
    queryFn: listInterfaceBridges,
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

  // ---- per-interface connection state (#74) ----
  const allInterfacesById = useMemo(
    () => new Map(allInterfaces.map((i) => [i.id, i])),
    [allInterfaces]
  );
  const hostById = useMemo(
    () => new Map(allHosts.map((h) => [h.id, h])),
    [allHosts]
  );
  // port id -> "<appliance> · Port N" for showing an appliance-link peer.
  const portInfoById = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of appliancesQuery.data ?? []) {
      for (const p of a.ports) {
        m.set(p.id, `${a.name} · ${portName(p, a.kind)}`);
      }
    }
    return m;
  }, [appliancesQuery.data]);

  // interface id -> the appliance-link that cables it (as the host peer).
  const applianceLinkByIface = useMemo(() => {
    const m = new Map<string, { portId: string }>();
    for (const l of applianceLinksQuery.data ?? []) {
      if (l.peer_interface_id) m.set(l.peer_interface_id, { portId: l.port_id });
    }
    return m;
  }, [applianceLinksQuery.data]);

  // interface id -> the host-link peer interface id (either endpoint).
  const hostLinkPeerByIface = useMemo(() => {
    const m = new Map<string, string>();
    for (const hl of hostLinksQuery.data ?? []) {
      m.set(hl.interface_a_id, hl.interface_b_id);
      m.set(hl.interface_b_id, hl.interface_a_id);
    }
    return m;
  }, [hostLinksQuery.data]);

  // Every cabled interface (appliance OR host link) — the connect picker's
  // exclusion set, spanning both tables.
  const connectedInterfaceIds = useMemo(() => {
    const s = new Set<string>();
    for (const l of applianceLinksQuery.data ?? []) {
      if (l.peer_interface_id) s.add(l.peer_interface_id);
    }
    for (const hl of hostLinksQuery.data ?? []) {
      s.add(hl.interface_a_id);
      s.add(hl.interface_b_id);
    }
    return s;
  }, [applianceLinksQuery.data, hostLinksQuery.data]);

  const appliances = appliancesQuery.data ?? [];
  // Appliance ports already cabled — hidden in the connect modal's port picker.
  const connectedPortIds = useMemo(() => {
    const s = new Set<string>();
    for (const l of applianceLinksQuery.data ?? []) {
      s.add(l.port_id);
      if (l.peer_port_id) s.add(l.peer_port_id);
    }
    return s;
  }, [applianceLinksQuery.data]);

  // vm interface id -> its bridge attachments (#75). Many per VM interface
  // (one per parent node it's been wired on).
  const bridgesByVmIface = useMemo(() => {
    const m = new Map<string, { id: string; bridgeInterfaceId: string }[]>();
    for (const b of interfaceBridgesQuery.data ?? []) {
      const arr = m.get(b.vm_interface_id) ?? [];
      arr.push({ id: b.id, bridgeInterfaceId: b.bridge_interface_id });
      m.set(b.vm_interface_id, arr);
    }
    return m;
  }, [interfaceBridgesQuery.data]);

  const ifacePeerLabel = (peerIfaceId: string) => {
    const peer = allInterfacesById.get(peerIfaceId);
    if (!peer) return "another host";
    const peerHost = hostById.get(peer.host_id);
    return `${peerHost?.hostname ?? "host"} · ${peer.name}`;
  };
  // Label a bridge as "{node} · {iface}" (the bridge interface lives on the
  // parent node), extended with the intra-host chain when the bridge itself
  // is bridged onward (vmbr0 → vlan69).
  const bridgeLabel = (bridgeInterfaceId: string) => {
    const base = ifacePeerLabel(bridgeInterfaceId);
    const bridge = allInterfacesById.get(bridgeInterfaceId);
    const chainEnd = bridge?.bridged_to_interface_id
      ? allInterfacesById.get(bridge.bridged_to_interface_id)
      : undefined;
    return chainEnd ? `${base} → ${chainEnd.name}` : base;
  };

  const [editOpen, setEditOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [connectIface, setConnectIface] = useState<Interface | null>(null);

  const deleteMutation = useMutation({
    mutationFn: async () => deleteHost(hostId as string),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      navigate("/hosts");
    },
  });

  const unlinkMutation = useMutation({
    mutationFn: async (interfaceId: string) => unlinkInterface(interfaceId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["host-links"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      queryClient.invalidateQueries({ queryKey: ["topology"] });
    },
  });

  const detachMutation = useMutation({
    mutationFn: async (vars: { vmInterfaceId: string; bridgeInterfaceId: string }) =>
      detachBridge(vars.vmInterfaceId, vars.bridgeInterfaceId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["interface-bridges"] });
      queryClient.invalidateQueries({ queryKey: ["topology"] });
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
                const net = iface.network_id
                  ? networkById.get(iface.network_id)
                  : undefined;
                const site = net ? siteById.get(net.site_id) : undefined;
                const hostPeer = hostLinkPeerByIface.get(iface.id);
                const appliancePort = applianceLinkByIface.get(iface.id);
                // VM interfaces attach to bridges on parent nodes (#75);
                // physical-host interfaces make point-to-point cables (#74).
                const isVm = host.kind === "virtual";
                const bridges = bridgesByVmIface.get(iface.id) ?? [];
                return (
                  <li key={iface.id}>
                    <div className="px-3 py-3 grid grid-cols-1 sm:grid-cols-[1fr_auto_auto_auto] gap-2 sm:items-center">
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
                        {iface.represents_bond_id && (
                          <Chip
                            size="sm"
                            variant="flat"
                            title="This interface is the bond itself (its IP is set on the bond)"
                            classNames={{
                              base: "h-4 bg-primary/15 border border-primary/30",
                              content:
                                "text-[9px] uppercase tracking-wider px-1.5 text-primary",
                            }}
                          >
                            Bond
                          </Chip>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {iface.ip ? (
                          <CopyableChip
                            value={iface.ip}
                            kind="IP"
                            classNames={{
                              base: "h-5 bg-foreground/[0.04] border border-foreground/[0.08]",
                              content:
                                "text-[10px] font-mono tracking-wider px-1.5 text-default-500",
                            }}
                          />
                        ) : (
                          <span className="text-[10px] font-mono tracking-wider px-1.5 text-default-400">
                            {/* An address handed out by DHCP is not nothing
                                — say so instead of a dash (#134). */}
                            {iface.addressing === "dhcp" ? "DHCP" : "—"}
                          </span>
                        )}
                        {iface.mac && (
                          <CopyableChip
                            value={iface.mac}
                            kind="MAC"
                            classNames={{
                              base: "h-5 bg-foreground/[0.04] border border-foreground/[0.08]",
                              content:
                                "text-[10px] font-mono tracking-wider px-1.5 text-default-500",
                            }}
                          />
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
                      {/* Connection. VM interfaces (#75): bridge attachments
                          to parent nodes, each detachable, plus a "Connect to
                          bridge" action (many-to-many). Physical hosts (#74):
                          point-to-point host-host links are editable here;
                          appliance links show read-only. */}
                      <div className="flex flex-wrap items-center gap-1.5 justify-start sm:justify-end">
                        {isVm ? (
                          <>
                            {bridges.map((b) => (
                              <span
                                key={b.id}
                                className="inline-flex items-center"
                              >
                                <Chip
                                  size="sm"
                                  variant="flat"
                                  startContent={
                                    <NetworkIcon size={10} className="ml-1" />
                                  }
                                  classNames={{
                                    base: "h-6 bg-success/10 border border-success/25 max-w-[200px]",
                                    content:
                                      "text-[10px] tracking-wider px-1.5 text-success truncate",
                                  }}
                                  title={`bridge ${bridgeLabel(b.bridgeInterfaceId)}`}
                                >
                                  {bridgeLabel(b.bridgeInterfaceId)}
                                </Chip>
                                <Button
                                  size="sm"
                                  variant="light"
                                  isIconOnly
                                  aria-label="Detach bridge"
                                  title="Detach bridge"
                                  className="!h-6 !w-6 !min-w-6 text-default-400 hover:text-danger"
                                  isLoading={
                                    detachMutation.isPending &&
                                    detachMutation.variables?.bridgeInterfaceId ===
                                      b.bridgeInterfaceId &&
                                    detachMutation.variables?.vmInterfaceId ===
                                      iface.id
                                  }
                                  onPress={() =>
                                    detachMutation.mutate({
                                      vmInterfaceId: iface.id,
                                      bridgeInterfaceId: b.bridgeInterfaceId,
                                    })
                                  }
                                >
                                  <Unplug size={13} />
                                </Button>
                              </span>
                            ))}
                            <Button
                              size="sm"
                              variant="flat"
                              startContent={<Plug size={12} />}
                              className="!h-6 !rounded-lg text-[11px] bg-foreground/[0.04] border border-foreground/[0.08] text-default-500 hover:text-foreground"
                              onPress={() => setConnectIface(iface)}
                            >
                              Connect
                            </Button>
                          </>
                        ) : hostPeer ? (
                          <>
                            <Chip
                              size="sm"
                              variant="flat"
                              startContent={<Cable size={10} className="ml-1" />}
                              classNames={{
                                base: "h-6 bg-primary/10 border border-primary/25 max-w-[200px]",
                                content:
                                  "text-[10px] tracking-wider px-1.5 text-primary truncate",
                              }}
                              title={ifacePeerLabel(hostPeer)}
                            >
                              {ifacePeerLabel(hostPeer)}
                            </Chip>
                            <Button
                              size="sm"
                              variant="light"
                              isIconOnly
                              aria-label="Disconnect"
                              title="Disconnect"
                              className="!h-6 !w-6 !min-w-6 text-default-400 hover:text-danger"
                              isLoading={
                                unlinkMutation.isPending &&
                                unlinkMutation.variables === iface.id
                              }
                              onPress={() => unlinkMutation.mutate(iface.id)}
                            >
                              <Unplug size={13} />
                            </Button>
                          </>
                        ) : appliancePort ? (
                          <Chip
                            size="sm"
                            variant="flat"
                            startContent={<Cable size={10} className="ml-1" />}
                            classNames={{
                              base: "h-6 bg-secondary/10 border border-secondary/25 max-w-[220px]",
                              content:
                                "text-[10px] tracking-wider px-1.5 text-secondary truncate",
                            }}
                            title={
                              portInfoById.get(appliancePort.portId) ??
                              "Appliance"
                            }
                          >
                            {portInfoById.get(appliancePort.portId) ??
                              "Appliance"}
                          </Chip>
                        ) : (
                          <Button
                            size="sm"
                            variant="flat"
                            startContent={<Plug size={12} />}
                            className="!h-6 !rounded-lg text-[11px] bg-foreground/[0.04] border border-foreground/[0.08] text-default-500 hover:text-foreground"
                            onPress={() => setConnectIface(iface)}
                          >
                            Connect
                          </Button>
                        )}
                      </div>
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

      <ConnectInterfaceModal
        isOpen={connectIface !== null}
        onClose={() => setConnectIface(null)}
        sourceInterface={connectIface}
        sourceHost={host}
        appliances={appliances}
        interfaces={allInterfaces}
        hosts={allHosts}
        connectedPortIds={connectedPortIds}
        connectedInterfaceIds={connectedInterfaceIds}
        attachedBridgeIds={
          new Set(
            (connectIface
              ? bridgesByVmIface.get(connectIface.id) ?? []
              : []
            ).map((b) => b.bridgeInterfaceId)
          )
        }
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
