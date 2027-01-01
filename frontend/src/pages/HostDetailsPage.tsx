import { useEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { RefreshCw, Server, Trash2, Unplug } from "lucide-react";

import { ApiError } from "@/api/client";
import type { Cluster, Host, HostOverviewInterface, Label } from "@/api/schemas";
import { deleteHost, getHost, getHostOverview, listHostsOverview } from "@/api/endpoints/hosts";
import { listAppliances, unlinkPort } from "@/api/endpoints/appliances";
import { detachBridge, unlinkInterface } from "@/api/endpoints/hostLinks";
import { updateInterface } from "@/api/endpoints/interfaces";
import { listSites } from "@/api/endpoints/sites";
import { listLabels } from "@/api/endpoints/labels";
import { listClusters } from "@/api/endpoints/clusters";
import { useSiteAccess } from "@/auth/siteAccess";
import { EmptyState } from "@/components/common/EmptyState";
import { NotFound } from "@/components/common/NotFound";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { Section } from "@/components/common/Section";
import { Timestamps } from "@/components/common/Timestamps";
import { MentionsSection } from "@/components/pages/MentionsSection";
import { LinesGoNote } from "@/components/common/LinesGoNote";
import { PublicAddressesSection } from "@/components/common/PublicAddressesSection";
import { HostFormModal } from "@/components/hosts/HostFormModal";
import { HostConnections } from "@/components/hosts/HostConnections";
import { HostInterfacesTable } from "@/components/hosts/parts/HostInterfacesTable";
import { HostDetailHeader } from "@/components/hosts/detail/HostDetailHeader";
import { PrintLabelModal } from "@/components/common/PrintLabelModal";
import { hostConnections } from "@/lib/hostConnections";
import { ROLE_META } from "@/lib/hostRoles";
import { HostAnswer } from "@/components/hosts/detail/HostAnswer";
import { HostPlacementSection } from "@/components/hosts/detail/HostPlacementSection";
import { HostBondsSection } from "@/components/hosts/detail/HostBondsSection";
import { HostNeighboursSection } from "@/components/hosts/detail/HostNeighboursSection";
import { InterfaceActions } from "@/components/hosts/detail/InterfaceActions";
import {
  ConnectInterfaceModal,
  type ConnectIface,
} from "@/components/bonds/ConnectInterfaceModal";
import { invalidateWiring } from "@/components/bonds/wiring";
import { airPortIds } from "@/lib/appliances";
import { wifiConnection } from "@/lib/interfaces";
import { cabledPortName } from "@/lib/ports";
import { hostUplinks } from "@/lib/uplinks";
import { SITE_PARAM } from "@/lib/useSiteScope";
import { usePageTitle } from "@/lib/pageTitle";
import i18n from "@/i18n";
import { hides } from "@/lib/hidden";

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
  label: i.label,
  ip: i.ip,
  addressing: i.addressing,
  bond_id: i.bond_id,
  bridged_to_interface_id: i.bridged_to_interface_id,
  network_id: i.network?.id ?? null,
  wifi_id: i.wifi?.wifi_id ?? null,
  represents_bond_id: i.represents_bond_id,
  media: i.media,
  speed: i.speed,
});

/** The far end the unplug confirm names: `sw-core · Port 5`, `nas-01 ·
 *  eth1`, `pve-01 · vmbr0`. */
function unplugTarget(u: Unplugging): string {
  if (u.kind === "bridge") {
    const b = u.iface.bridges.find((x) => x.bridge_interface_id === u.bridgeInterfaceId);
    return b ? `${b.hostname} · ${b.interface}` : i18n.t("hosts:detailPage.itsBridge");
  }
  if (u.iface.wifi) return i18n.t("hosts:detail.actions.peerWifi", { conn: wifiConnection(u.iface.wifi) });
  const c = u.iface.cabled_to;
  if (!c) return i18n.t("hosts:detailPage.itsPeer");
  if (c.kind === "host")
    return `${c.hostname ?? i18n.t("hosts:detail.actions.fallbackHost")} · ${c.interface ?? i18n.t("hosts:detail.actions.fallbackInterface")}`;
  const port = cabledPortName(c);
  return `${c.appliance_name ?? i18n.t("hosts:detail.actions.fallbackAppliance")}${port ? ` · ${port}` : ""}`;
}

/** What the unplug confirm is about: an interface's cable, or one of a VM
 *  interface's bridges. */
type Unplugging =
  | { kind: "cable"; iface: HostOverviewInterface }
  | { kind: "bridge"; iface: HostOverviewInterface; bridgeInterfaceId: string };

/**
 * `/hosts/:hostId` — the answer-first host detail (§3.6), read from the
 * overview endpoint and laid out like the appliance page. Order: header →
 * answer box → interfaces (with the wiring actions) → placement → bonds →
 * neighbours → id and timestamps.
 */
export function HostDetailsPage() {
  const { t } = useTranslation(["hosts", "common"]);
  const { hostId } = useParams<{ hostId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { canChange } = useSiteAccess();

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
  const [printOpen, setPrintOpen] = useState(false);
  const [connectIface, setConnectIface] = useState<HostOverviewInterface | null>(null);
  const [unplugging, setUnplugging] = useState<Unplugging | null>(null);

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
        setEditError(t("detailPage.editError", { message: err instanceof Error ? err.message : t("detailPage.unknownError") }));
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
  // another tab) or a tenant switch the query 404s while `row`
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
    () => new Set(rows.flatMap((r) => r.interfaces.filter((i) => i.cabled_to || i.wifi || hides(i, "cabled_to")).map((i) => i.id))),
    [rows]
  );
  const appliances = useMemo(() => appliancesQuery.data ?? [], [appliancesQuery.data]);
  const connectedPortIds = useMemo(() => {
    const s = new Set<string>(airPortIds(appliances));
    for (const a of appliances) {
      for (const l of a.links) {
        if (l.port_id) s.add(l.port_id);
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

  // A cable to another host goes from the interface side; one to an
  // appliance port from the port side (two delete paths, by design).
  const unlinkMutation = useMutation({
    mutationFn: async (iface: HostOverviewInterface) => {
      if (iface.wifi) return updateInterface(iface.id, { wifi_id: null });
      const c = iface.cabled_to;
      if (c?.kind === "host") return unlinkInterface(iface.id);
      const owner = appliances.find((a) => a.id === c?.appliance_id);
      const link =
        owner?.links.find((l) => l.peer_interface_id === iface.id) ??
        appliances.flatMap((a) => a.links).find((l) => l.peer_interface_id === iface.id);
      const ownerId = owner?.id ?? appliances.find((a) => a.ports.some((p) => p.id === link?.port_id))?.id;
      if (!link?.port_id || !ownerId) throw new Error(t("detailPage.portNotFound"));
      return unlinkPort(ownerId, link.port_id);
    },
    onSuccess: () => {
      invalidateWiring(queryClient);
      queryClient.invalidateQueries({ queryKey: ["host-links"] });
      queryClient.invalidateQueries({ queryKey: ["topology"] });
      queryClient.invalidateQueries({ queryKey: ["wifis"] });
      setUnplugging(null);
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
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      setUnplugging(null);
    },
  });

  usePageTitle(row?.hostname, t("common:entities.hosts"));
  if (rowQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (notFound || (!row && !rowQuery.isError)) {
    return (
      <NotFound icon={<Server size={24} />} what={t("common:fields.host")} back={{ to: hostsHref, label: t("common:entities.hosts") }} />
    );
  }
  if (!row) {
    return (
      <EmptyState
        icon={<Server size={24} />}
        title={t("detailPage.loadError")}
        description={(rowQuery.error as Error).message}
        action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => rowQuery.refetch() }}
      />
    );
  }

  const siteLabel = row.site_id ? siteName(row.site_id) : undefined;

  const lines = hostUplinks(row);
  const publicRows = lines.flatMap((l) => row.public_addresses.filter((p) => p.listed_uplink_id === l.id));

  return (
    <div className="animate-fade-in @container pb-12">
      <HostDetailHeader
        row={row}
        siteName={siteLabel}
        backHref={hostsHref}
        canWrite={canChange(row.id)}
        onEdit={openEdit}
        onDelete={() => {
          // read again: the dialog names the Internet lines that go with it
          void rowQuery.refetch();
          setConfirmDeleteOpen(true);
        }}
        onPrintLabel={row.kind === "physical" ? () => setPrintOpen(true) : undefined}
        isEditLoading={editPending}
        editError={editError}
        onDismissEditError={() => setEditError(null)}
        isDeleting={deleteMutation.isPending}
      />

      <HostAnswer row={row} hostsById={hostsById} peersKnown={peersKnown} />

      <PublicAddressesSection
        uplinks={lines}
        rows={publicRows}
        siteId={row.site_id}
        hostId={row.id}
      />

      <PrintLabelModal
        target={
          printOpen
            ? {
                name: row.hostname,
                path: `/hosts/${row.id}`,
                // The address the page leads with (HostAnswer): its first IP.
                address:
                  row.interfaces.find((i) => i.ip)?.ip ??
                  (row.interfaces.some((i) => i.addressing === "dhcp") ? "DHCP" : null),
                site: siteLabel ?? null,
                extra: row.cluster ? t("detailPage.printCluster", { cluster: row.cluster.name }) : null,
                kind: row.role ? ROLE_META[row.role].label : t("common:fields.host"),
              }
            : null
        }
        context={
          <>
            <span className="font-mono">{row.hostname}</span>
            {siteLabel && ` · ${siteLabel}`}
          </>
        }
        extraLabel={t("common:fields.cluster")}
        onClose={() => setPrintOpen(false)}
      />

      <div className="mb-[18px] flex flex-col gap-[18px]">
        {hostConnections(row).length > 0 && (
          <Section title={t("connections.title")}>
            <HostConnections row={row} links />
          </Section>
        )}

        <Section title={t("inline.interfaces")} right={row.interfaces.length}>
          <HostInterfacesTable
            row={row}
            siteName={siteName}
            actions={(iface) => (
              <InterfaceActions
                iface={iface}
                hostKind={row.kind}
                canWrite={canChange(iface.id)}
                onConnect={setConnectIface}
                onDisconnect={(i) => setUnplugging({ kind: "cable", iface: i })}
                onDetach={(i, bridgeInterfaceId) => setUnplugging({ kind: "bridge", iface: i, bridgeInterfaceId })}
              />
            )}
          />
        </Section>

        <HostPlacementSection row={row} hostsById={hostsById} peersKnown={peersKnown} />
        <HostBondsSection row={row} siteName={siteName} />
        <HostNeighboursSection row={row} rows={rows} siteName={siteName} />
      </div>

      <MentionsSection link={{ kind: "host", id: row.id }} />

      <Timestamps id={row.id} created={row.created_at} updated={row.updated_at} className="py-2" />

      <HostFormModal
        isOpen={editingHost !== null}
        onClose={() => setEditingHost(null)}
        host={editingHost}
        labels={labelsQuery.data ?? NO_LABELS}
        clusters={clustersQuery.data ?? NO_CLUSTERS}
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
        isOpen={!!unplugging}
        onClose={() => setUnplugging(null)}
        onConfirm={() => {
          if (unplugging?.kind === "cable") unlinkMutation.mutate(unplugging.iface);
          else if (unplugging) {
            detachMutation.mutate({ vmInterfaceId: unplugging.iface.id, bridgeInterfaceId: unplugging.bridgeInterfaceId });
          }
        }}
        title={
          <Trans
            t={t}
            i18nKey={unplugging?.kind === "bridge" ? "detailPage.detachTitle" : "detailPage.disconnectTitle"}
            values={{ name: unplugging?.iface.label }}
            components={{ mono: <span className="font-mono" /> }}
          />
        }
        description={
          unplugging ? (
            <Trans
              t={t}
              i18nKey={
                unplugging.kind === "bridge"
                  ? "detailPage.unplugBridge"
                  : unplugging.iface.wifi
                    ? "detailPage.unplugWifi"
                    : "detailPage.unplugCable"
              }
              values={{ target: unplugTarget(unplugging) }}
              components={{ mono: <span className="font-mono text-foreground" /> }}
            />
          ) : null
        }
        confirmLabel={unplugging?.kind === "bridge" ? t("detailPage.detach") : t("common:actions.disconnect")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Unplug size={18} strokeWidth={2} />}
        isLoading={unlinkMutation.isPending || detachMutation.isPending}
      />

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={<Trans t={t} i18nKey="detailPage.deleteTitle" values={{ name: row.hostname }} components={{ mono: <span className="font-mono" /> }} />}
        description={
          <>
            <Trans t={t} i18nKey="detailPage.deleteBody" components={{ b: <span className="text-foreground font-medium" /> }} />
            <LinesGoNote lines={row.interfaces.flatMap((i) => i.uplink ?? [])} unknown={rowQuery.isError} />
          </>
        }
        confirmLabel={t("detailPage.deleteHost")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
        isChecking={rowQuery.isFetching}
      />
    </div>
  );
}

