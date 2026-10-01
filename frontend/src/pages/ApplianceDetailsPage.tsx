import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { format, formatDistanceToNow } from "date-fns";
import { ArrowLeft, LayoutGrid, Pencil, RefreshCw, Router, Trash2, Unplug, Wifi } from "lucide-react";

import {
  applianceOverviewKey,
  deleteAppliance,
  getApplianceOverview,
  listApplianceLinks,
  listAppliances,
  unlinkPort,
} from "@/api/endpoints/appliances";
import { listHostLinks } from "@/api/endpoints/hostLinks";
import { listHosts } from "@/api/endpoints/hosts";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import type { ApplianceOverview, NetworkAppliance, OverviewPort } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { ApplianceFormModal } from "@/components/appliances/ApplianceFormModal";
import { AppliancePortFormModal } from "@/components/appliances/AppliancePortFormModal";
import { ConnectPortModal } from "@/components/appliances/ConnectPortModal";
import { FrontPanel, FrontPanelLegend } from "@/components/appliances/FrontPanel";
import { ApplianceKindIcon, KindChip, PeerAddressView, SyncedChip } from "@/components/appliances/parts";
import { PanelLayoutModal } from "@/components/appliances/PanelLayoutModal";
import { PortInspector } from "@/components/appliances/PortInspector";
import { invalidateWiring } from "@/components/bonds/wiring";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { UuidChip } from "@/components/common/UuidChip";
import { KindIcon } from "@/components/hosts/parts/HostBits";
import { Button } from "@/components/ui/Button";
import { numberRanges, peerAddress, peerLabel, portsInUse, uplinkPort } from "@/lib/appliances";
import { portName } from "@/lib/ports";
import { plural } from "@/lib/utils";

const eyebrow = "text-[10px] font-medium uppercase tracking-[0.18em] text-default-400";
const box = "min-w-0 rounded-[22px] border border-foreground/[0.06] bg-content1/70 px-[18px] py-4";

function Box({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className={box}>
      <div className="mb-3 flex items-center gap-2">
        <h2 className={eyebrow}>{title}</h2>
        {right != null && <span className="ml-auto text-xs text-default-400">{right}</span>}
      </div>
      {children}
    </section>
  );
}

function Count({ n, label, className }: { n: ReactNode; label: string; className?: string }) {
  return (
    <div>
      <b className={`mr-1.5 font-mono text-[28px] font-semibold tabular-nums ${className ?? ""}`}>{n}</b>
      <span className="text-[13px] text-default-400">{label}</span>
    </div>
  );
}

/** One connection row: the port, then what is on the other end. */
function ConnectionRow({ a, p, onSelect }: { a: ApplianceOverview; p: OverviewPort; onSelect: () => void }) {
  const peer = p.peer!;
  const addr = peerAddress(peer);
  return (
    <div className="flex items-center gap-2.5 border-t border-foreground/[0.06] py-2 text-[13px] first:border-t-0">
      <button type="button" onClick={onSelect} className="w-[60px] shrink-0 text-left font-mono text-[11.5px] text-default-400 hover:text-foreground">
        {portName(p, a.kind)}
      </button>
      {peer.kind === "host"
        ? peer.host_kind && <KindIcon kind={peer.host_kind} size={13} className="text-default-400" />
        : peer.appliance_kind && <ApplianceKindIcon kind={peer.appliance_kind} size={13} />}
      <Link
        to={peer.kind === "host" ? `/hosts/${peer.host_id}` : `/appliances/${peer.appliance_id}`}
        className="min-w-0 truncate font-mono hover:text-primary-300"
      >
        {peerLabel(peer)}
      </Link>
      {p.bond_id && (
        <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-cyan-400/40 px-2 font-mono text-[10.5px] text-cyan-400">
          {a.bonds.find((b) => b.id === p.bond_id)?.name ?? "LAG"}
        </span>
      )}
      <span className="ml-auto shrink-0 font-mono text-xs text-default-400">
        <PeerAddressView address={addr} showNone />
      </span>
    </div>
  );
}

/** One appliance, answer-first: how much of it is used and where it hangs,
 *  then its front panel with a port inspector, then everything cabled to it. */
export function ApplianceDetailsPage() {
  const { applianceId = "" } = useParams<{ applianceId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();

  // Host and interface renames elsewhere don't invalidate ["appliances"].
  const q = useQuery({
    queryKey: applianceOverviewKey(applianceId),
    queryFn: () => getApplianceOverview(applianceId),
    refetchOnMount: "always",
  });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const a = q.data;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => setSelectedId(null), [applianceId]);
  const selected = a?.ports.find((p) => p.id === selectedId) ?? null;

  // The editor and the port modals take the plain lists; load them once a
  // port is open or the editor is (they are cached app-wide anyway).
  const [editing, setEditing] = useState<NetworkAppliance | null>(null);
  const [portEditing, setPortEditing] = useState<OverviewPort | null>(null);
  const [connecting, setConnecting] = useState<OverviewPort | null>(null);
  const [disconnecting, setDisconnecting] = useState<OverviewPort | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [layoutOpen, setLayoutOpen] = useState(false);
  // A new appliance starts empty (#177): the create flow lands here with
  // `editLayout` so its ports get drawn right away. Consumed once, so a
  // reload or a back navigation doesn't reopen it.
  const location = useLocation();
  const openLayout = (location.state as { editLayout?: boolean } | null)?.editLayout === true;
  useEffect(() => {
    if (!openLayout || !q.data) return;
    setLayoutOpen(true);
    navigate(location.pathname, { replace: true, state: null });
  }, [openLayout, q.data, navigate, location.pathname]);
  const wiring = !!selected || !!editing;
  const appliancesQ = useQuery({ queryKey: ["appliances"], queryFn: listAppliances });
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks, enabled: wiring });
  const wifisQ = useQuery({ queryKey: ["wifis"], queryFn: listWifis, enabled: !!editing });
  const interfacesQ = useQuery({ queryKey: ["interfaces"], queryFn: listInterfaces, enabled: !!selected });
  const hostsQ = useQuery({ queryKey: ["hosts"], queryFn: listHosts, enabled: !!selected });
  const linksQ = useQuery({ queryKey: ["appliance-links"], queryFn: listApplianceLinks, enabled: !!selected });
  const hostLinksQ = useQuery({ queryKey: ["host-links"], queryFn: listHostLinks, enabled: !!selected });

  // Same rule as the editor: anything cabled anywhere is out of the picker.
  const cabled = useMemo(() => {
    const ifaces = new Set<string>();
    const ports = new Set<string>();
    for (const l of linksQ.data ?? []) {
      if (l.peer_interface_id) ifaces.add(l.peer_interface_id);
      ports.add(l.port_id);
      if (l.peer_port_id) ports.add(l.peer_port_id);
    }
    for (const hl of hostLinksQ.data ?? []) {
      ifaces.add(hl.interface_a_id);
      ifaces.add(hl.interface_b_id);
    }
    return { ifaces, ports };
  }, [linksQ.data, hostLinksQ.data]);

  const unlink = useMutation({
    mutationFn: async (portId: string) => unlinkPort(applianceId, portId),
    onSuccess: () => {
      invalidateWiring(queryClient);
      setDisconnecting(null);
    },
  });
  const remove = useMutation({
    mutationFn: async () => deleteAppliance(applianceId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // The site overview aggregates this (allocation, hosts, appliances).
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      // Its cables go with it: host interfaces lose their `cabled_to`.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      navigate("/appliances");
    },
  });

  if (q.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (!a) {
    const missing = (q.error as { status?: number } | null)?.status === 404;
    return (
      <EmptyState
        icon={<Router size={24} />}
        title={missing ? "Appliance not found" : "Couldn't load this appliance"}
        description={missing ? "It may have been deleted, or it is outside the current scope." : (q.error as Error | null)?.message}
        action={
          missing
            ? { label: "Back to appliances", icon: <ArrowLeft size={14} />, onClick: () => navigate("/appliances") }
            : { label: "Retry", icon: <RefreshCw size={14} />, onClick: () => void q.refetch() }
        }
      />
    );
  }

  const site = sitesQ.data?.find((s) => s.id === a.site_id);
  const isAp = a.kind === "ap";
  const cabledPorts = a.ports.filter((p) => p.peer);
  const toHosts = cabledPorts.filter((p) => p.peer!.kind === "host");
  const toAppliances = cabledPorts.filter((p) => p.peer!.kind === "appliance");
  const free = a.ports.filter((p) => !p.peer).map((p) => p.number);
  const up = uplinkPort(a);
  const select = (p: OverviewPort) => setSelectedId((cur) => (cur === p.id ? null : p.id));
  const plain = appliancesQ.data?.find((x) => x.id === a.id) ?? null;

  const uplinkText = up?.peer ? (
    <>
      uplinked to <b className="font-semibold text-foreground">{peerLabel(up.peer)}</b>
    </>
  ) : null;

  return (
    <div className="animate-fade-in @container">
      <Link to="/appliances" className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-default-400 hover:text-foreground">
        <ArrowLeft size={14} />
        Appliances{site ? ` · ${site.name}` : ""}
      </Link>

      <header className="mb-[18px] flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="flex items-center gap-3 font-mono text-[26px] font-semibold tracking-tight sm:text-[32px]">
            <ApplianceKindIcon kind={a.kind} size={26} />
            <span className="truncate">{a.name}</span>
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[13.5px] text-default-600">
            <KindChip kind={a.kind} />
            {a.external_source && <SyncedChip source={a.external_source} />}
            {a.model && <span>{a.model}</span>}
            {a.description && <span className="text-default-400">· {a.description}</span>}
          </div>
        </div>
        <div className="flex gap-2 max-sm:w-full">
          <ReadOnlyTooltip show={!canWrite}>
            <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!canWrite || !plain} onPress={() => setEditing(plain)}>
              Edit
            </Button>
          </ReadOnlyTooltip>
          <ReadOnlyTooltip show={!canWrite}>
            <Button variant="danger-soft" size="sm" startContent={<Trash2 size={13} />} isDisabled={!canWrite} onPress={() => setDeleteOpen(true)}>
              Delete
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      <div className={`${box} mb-[18px] flex flex-wrap items-baseline gap-x-7 gap-y-3 px-[22px] py-[18px]`}>
        {isAp ? (
          <Count n={a.wifis.length} label={a.wifis.length === 1 ? "SSID" : "SSIDs"} />
        ) : (
          <>
            <Count
              n={
                <>
                  {cabledPorts.length}
                  <span className="text-base text-default-400">/{a.ports.length}</span>
                </>
              }
              label="ports in use"
            />
            <Count n={toHosts.length} label="to hosts" />
            <Count n={toAppliances.length} label="to appliances" />
          </>
        )}
        <div>
          <b className="mr-1.5 font-mono text-xl font-semibold text-appliance">{a.management_ip ?? "—"}</b>
          <span className="text-[13px] text-default-400">{a.management_network?.subnet ?? (a.management_ip ? "" : "no management IP")}</span>
        </div>
        <p className="basis-full text-[13.5px] text-default-600">
          {isAp ? (
            <>
              Broadcasts {plural(a.wifis.length, "SSID")}, {uplinkText ?? "uplink not connected"}.
            </>
          ) : (
            <>
              {cabledPorts.length} of {plural(a.ports.length, "port")} in use
              {uplinkText && <>, {uplinkText}</>}
              {a.management_ip && (
                <>
                  , managed at <span className="font-mono">{a.management_ip}</span>
                </>
              )}
              .
            </>
          )}
        </p>
      </div>

      {/* Every kind, an access point too: the layout is where ports are added
          and removed (#177). */}
      <div className="mb-[18px]">
        <Box
          title="Front panel"
          right={
            <span className="flex items-center gap-3">
              {a.ports.length > 0 && (
                <span className="max-sm:hidden">{plural(a.ports.length, "port")} · point at one for what is plugged in</span>
              )}
              {canWrite && a.ports.length > 0 && (
                <button
                  type="button"
                  onClick={() => setLayoutOpen(true)}
                  className="inline-flex items-center gap-1 font-medium text-primary-300 hover:underline"
                >
                  <LayoutGrid size={12} aria-hidden />
                  Edit layout
                </button>
              )}
            </span>
          }
        >
          {a.ports.length === 0 ? (
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-dashed border-foreground/[0.12] px-4 py-5">
              <p className="min-w-0 flex-1 text-[13px] text-default-500">
                No ports yet. Draw the front panel: its blocks are the ports, created when you save it.
              </p>
              {canWrite && (
                <Button size="sm" variant="primary" startContent={<LayoutGrid size={13} />} onPress={() => setLayoutOpen(true)}>
                  Edit layout
                </Button>
              )}
            </div>
          ) : (
            <div className="grid gap-[18px] @4xl:grid-cols-[minmax(0,1fr)_300px] @4xl:items-start">
              <div className="flex min-w-0 flex-col gap-3.5">
                <FrontPanel appliance={a} selectedId={selectedId} onSelect={select} />
                <FrontPanelLegend />
                {free.length > 0 && (
                  <p className="text-xs text-default-400">
                    Free: <span className="font-mono text-default-600">{numberRanges(free)}</span>
                  </p>
                )}
              </div>
              <PortInspector
                a={a}
                port={selected}
                canWrite={canWrite}
                onClose={() => setSelectedId(null)}
                onEdit={() => selected && setPortEditing(selected)}
                onConnect={() => selected && setConnecting(selected)}
                onDisconnect={() => selected && setDisconnecting(selected)}
              />
            </div>
          )}
        </Box>
      </div>

      <div className="mb-[18px] grid gap-[18px] @3xl:grid-cols-2">
        <Box title="Hosts" right={toHosts.length}>
          {toHosts.map((p) => (
            <ConnectionRow key={p.id} a={a} p={p} onSelect={() => select(p)} />
          ))}
          {toHosts.length === 0 && <p className="text-[13px] text-default-400">No host plugged in.</p>}
        </Box>
        <Box title={isAp ? "Uplink" : "Appliances"} right={toAppliances.length}>
          {toAppliances.map((p) => (
            <ConnectionRow key={p.id} a={a} p={p} onSelect={() => select(p)} />
          ))}
          {toAppliances.length === 0 && <p className="text-[13px] text-default-400">{isAp ? "Not connected." : "None."}</p>}
        </Box>
      </div>

      {isAp && (
        <div className="mb-[18px]">
          <Box title="Broadcasts" right={a.wifis.length}>
            <div className="flex flex-wrap gap-2">
              {a.wifis.map((w) => (
                <Link
                  key={w.id}
                  to={`/wifis/${w.id}`}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-foreground/[0.08] px-3 font-mono text-xs hover:border-foreground/20"
                >
                  <Wifi size={13} aria-hidden className="text-default-400" />
                  {w.name}
                </Link>
              ))}
              {a.wifis.length === 0 && <p className="text-[13px] text-default-400">No Wi-Fi recorded. Pick them from Edit.</p>}
            </div>
          </Box>
        </div>
      )}

      <footer className="flex flex-wrap items-center gap-x-5 gap-y-2 py-2 text-[11.5px] text-default-400">
        <UuidChip value={a.id} truncate={false} />
        <span title={format(new Date(a.created_at), "PPpp")}>Created {formatDistanceToNow(new Date(a.created_at), { addSuffix: true })}</span>
        <span title={format(new Date(a.updated_at), "PPpp")}>Updated {formatDistanceToNow(new Date(a.updated_at), { addSuffix: true })}</span>
      </footer>

      <ApplianceFormModal
        isOpen={!!editing}
        onClose={() => setEditing(null)}
        appliance={editing}
        sites={sitesQ.data ?? []}
        networks={networksQ.data ?? []}
        wifis={wifisQ.data ?? []}
        onDeleted={() => navigate("/appliances")}
        onEditLayout={() => {
          setEditing(null);
          setLayoutOpen(true);
        }}
      />
      <PanelLayoutModal a={a} isOpen={layoutOpen} onClose={() => setLayoutOpen(false)} />
      <AppliancePortFormModal
        isOpen={!!portEditing}
        onClose={() => setPortEditing(null)}
        applianceId={a.id}
        applianceKind={a.kind}
        port={portEditing}
      />
      <ConnectPortModal
        isOpen={!!connecting}
        onClose={() => setConnecting(null)}
        applianceId={a.id}
        port={connecting}
        interfaces={interfacesQ.data ?? []}
        hosts={hostsQ.data ?? []}
        networks={networksQ.data ?? []}
        appliances={appliancesQ.data ?? []}
        connectedInterfaceIds={cabled.ifaces}
        connectedPortIds={cabled.ports}
      />
      <ConfirmDialog
        isOpen={!!disconnecting}
        onClose={() => setDisconnecting(null)}
        onConfirm={() => disconnecting && unlink.mutate(disconnecting.id)}
        title={`Disconnect ${disconnecting ? portName(disconnecting, a.kind) : ""}?`}
        description={
          disconnecting?.peer ? (
            <>
              The cable to <span className="font-mono text-foreground">{peerLabel(disconnecting.peer)}</span> is removed. Both
              ends stay; only the link is gone.
            </>
          ) : null
        }
        confirmLabel="Disconnect"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Unplug size={18} strokeWidth={2} />}
        isLoading={unlink.isPending}
      />
      <ConfirmDialog
        isOpen={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => remove.mutate()}
        title={`Delete "${a.name}"?`}
        description={
          <>
            Its ports and every cable plugged into them are removed; the hosts on the other end stay. This action cannot be
            undone.
          </>
        }
        confirmLabel="Delete appliance"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={remove.isPending}
      />
    </div>
  );
}
