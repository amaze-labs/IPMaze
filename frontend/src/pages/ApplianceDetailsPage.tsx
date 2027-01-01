import { SubnetPlace } from "@/components/common/SubnetPlace";
import { isCloudKind } from "@/lib/cloud";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spinner } from "@heroui/react";
import { CopyPlus, Layers, LayoutGrid, MousePointerClick, Pencil, Printer, RefreshCw, Router, Trash2, Unplug, Wifi, Zap } from "lucide-react";

import {
  applianceOverviewKey,
  deleteAppliance,
  getApplianceOverview,
  listApplianceLinks,
  listAppliances,
  unlinkPort,
  updateAppliance,
} from "@/api/endpoints/appliances";
import { deleteBond, listBonds } from "@/api/endpoints/bonds";
import { listHostLinks } from "@/api/endpoints/hostLinks";
import { listHosts } from "@/api/endpoints/hosts";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import type { ApplianceOverview, Bond, NetworkAppliance, OverviewPort } from "@/api/schemas";
import { useCanChange } from "@/auth/siteAccess";
import { ApplianceFormModal } from "@/components/appliances/ApplianceFormModal";
import { AppliancePortFormModal } from "@/components/appliances/AppliancePortFormModal";
import { ConnectPortModal } from "@/components/appliances/ConnectPortModal";
import { CloudComponentSections, CloudWayOutSection } from "@/components/appliances/CloudComponentSections";
import { DuplicateApplianceModal } from "@/components/appliances/DuplicateApplianceModal";
import { FrontPanel, FrontPanelLegend } from "@/components/appliances/FrontPanel";
import { ApplianceKindIcon, KIND_LABEL, KindChip, PeerAddressView, SyncedChip } from "@/components/appliances/parts";
import { PanelLayoutModal } from "@/components/appliances/PanelLayoutModal";
import { VirtualSections } from "@/components/appliances/VirtualSections";
import { AirLink, PeerLink, PortInspector, RadioInspector, SelectionInspector } from "@/components/appliances/PortInspector";
import { BondFormModal } from "@/components/bonds/BondFormModal";
import { ConnectBondModal } from "@/components/bonds/ConnectBondModal";
import { invalidateWiring } from "@/components/bonds/wiring";
import { BackLink } from "@/components/common/BackLink";
import { Chip } from "@/components/common/Chip";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { LinesGoNote } from "@/components/common/LinesGoNote";
import { NotFound } from "@/components/common/NotFound";
import { PrintLabelModal } from "@/components/common/PrintLabelModal";
import { Pill } from "@/components/common/Pill";
import { PoeChip } from "@/components/common/Poe";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { detailTitle, section, Section } from "@/components/common/Section";
import { Timestamps } from "@/components/common/Timestamps";
import { PathInline } from "@/components/inLine/parts";
import { MentionsSection } from "@/components/pages/MentionsSection";
import { ApplianceAddressesSection } from "@/components/appliances/ApplianceAddressesSection";
import { PublicAddressesSection } from "@/components/common/PublicAddressesSection";
import { Button } from "@/components/ui/Button";
import { airPortIds, airUplink, applianceIp, broadcasts, isAirPort, numberRanges, peerAddress, peerLabel, portInUse, portsInUse, uplinkPort, peerHidden } from "@/lib/appliances";
import { pathHidden } from "@/lib/pathSteps";
import { poeLine, poeName, poeShort, shortFrom, takesPoe } from "@/lib/poe";
import { portName, printedNumber } from "@/lib/ports";
import { siteVlans } from "@/lib/vlans";
import { byUplinkRole, uplinkKind } from "@/lib/uplinks";
import { locale } from "@/i18n";
import { usePageTitle } from "@/lib/pageTitle";
import { HiddenEnd } from "@/components/common/HiddenEnd";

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
      <button
        type="button"
        onClick={onSelect}
        title={portName(p, a.kind)}
        className="min-w-[60px] max-w-[40%] shrink-0 truncate text-left font-mono text-[11.5px] text-default-400 hover:text-foreground"
      >
        {portName(p, a.kind)}
      </button>
      <PeerLink peer={peer} />
      {/* An injector on the cable powers it, not this port (#749). */}
      {peer.poe_needed && !p.path.some((s) => s.kind === "poe_injector") && <PoeChip need={peer.poe_needed} state={p.poe_out} />}
      {p.bond_id && (
        <Chip mono tone="lag">
          {a.bonds.find((b) => b.id === p.bond_id)?.name ?? "LAG"}
        </Chip>
      )}
      {/* Short of room the path wraps before the far end is cut. */}
      <span className="ml-auto flex min-w-min shrink-[99] items-center gap-2.5">
        <PathInline path={p.path} className="justify-end" />
        {p.poe_injector && <PoeChip need={takesPoe(a, p) ?? "unknown"} state={p.poe_in} />}
        <span className="shrink-0 font-mono text-xs text-default-400">
          <PeerAddressView address={addr} showNone />
        </span>
      </span>
    </div>
  );
}

/** A host interface on one of the AP's Wi-Fis (#204): pinned to this AP, or
 *  roaming on any AP broadcasting it. */
function WifiClientRow({ c }: { c: ApplianceOverview["wifi_clients"][number] }) {
  const { t } = useTranslation("appliances");
  return (
    <div className="flex min-w-0 items-center gap-2.5 border-t border-foreground/[0.06] py-2 text-[13px] first:border-t-0">
      <Link to={`/hosts/${c.host_id}`} className="min-w-0 truncate font-mono hover:text-link">
        {c.hostname}
      </Link>
      <span className="shrink-0 font-mono text-xs text-default-400">{c.interface}</span>
      <Chip mono>{c.ssid}</Chip>
      <span className="text-xs text-default-400">{c.pinned ? t("detail.pinnedHere") : t("detail.anyAp")}</span>
      <span className="ml-auto shrink-0 font-mono text-xs text-default-400">
        {c.ip ?? (c.addressing === "dhcp" ? "DHCP" : "—")}
      </span>
    </div>
  );
}

/** An access point's wireless uplink (#580), then the whole way to the
 *  cable: the access points it goes through and the port the last one is in. */
function AirUplinkRows({ a }: { a: ApplianceOverview }) {
  const { t } = useTranslation(["appliances", "common"]);
  const up = airUplink(a)!;
  const way = [...a.wireless_path.map((h) => h.name), ...(a.wireless_path_peer ? [peerLabel(a.wireless_path_peer)] : [])];
  return (
    <>
      <div className="flex items-center gap-2.5 py-2 text-[13px]">
        <span className="min-w-[60px] shrink-0 font-mono text-[11.5px] text-default-400">Uplink</span>
        <AirLink ap={up} />
        <span className="ml-auto shrink-0 text-xs text-default-400">{t("common:overTheAir")}</span>
      </div>
      {way.length > 1 && (
        <div className="flex items-baseline gap-2.5 border-t border-foreground/[0.06] py-2 text-[13px]">
          <span className="min-w-[60px] shrink-0 font-mono text-[11.5px] text-default-400">{t("detail.path")}</span>
          <span className="min-w-0 font-mono text-default-600">{way.join(" → ")}</span>
        </div>
      )}
    </>
  );
}

/** One appliance, answer-first: how much of it is used and where it hangs,
 *  then its front panel with a port inspector, then everything cabled to it. */
export function ApplianceDetailsPage() {
  const { applianceId = "" } = useParams<{ applianceId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canWrite = useCanChange(applianceId);
  const { t } = useTranslation(["appliances", "common"]);

  // Host and interface renames elsewhere don't invalidate ["appliances"].
  const q = useQuery({
    queryKey: applianceOverviewKey(applianceId),
    queryFn: () => getApplianceOverview(applianceId),
    refetchOnMount: "always",
  });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const a = q.data;

  // One port open in the inspector, or 2+ picked for a bond (shift / cmd
  // click, or every click while "Select ports" is on). The order of the
  // picks is the bond's member order.
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [selectMode, setSelectMode] = useState(false);
  // Its radio open there instead (#630): any port picked takes its place.
  const [radioPicked, setRadioPicked] = useState(false);
  useEffect(() => {
    setPickedIds([]);
    setRadioPicked(false);
    setSelectMode(false);
    setDuplicateOpen(false);
  }, [applianceId]);
  // A port deleted elsewhere (a layout save) drops out of the selection.
  const picked = pickedIds.filter((id) => a?.ports.some((p) => p.id === id));
  const selected = picked.length === 1 ? (a?.ports.find((p) => p.id === picked[0]) ?? null) : null;
  const pickedSet = new Set(picked);

  // The editor and the port modals take the plain lists; load them once a
  // port is open or the editor is (they are cached app-wide anyway).
  const [editing, setEditing] = useState<NetworkAppliance | null>(null);
  const [portEditing, setPortEditing] = useState<OverviewPort | null>(null);
  const [connecting, setConnecting] = useState<OverviewPort | null>(null);
  const [disconnecting, setDisconnecting] = useState<OverviewPort | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [bondCreateOpen, setBondCreateOpen] = useState(false);
  // The overview's bond (id, name, mode, members); the modals take the full
  // row from ["bonds"].
  const [bondAction, setBondAction] = useState<{ kind: "edit" | "connect" | "delete"; id: string } | null>(null);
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
  const appliancesQ = useQuery({ queryKey: ["appliances"], queryFn: listAppliances });
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  const wifisQ = useQuery({ queryKey: ["wifis"], queryFn: listWifis, enabled: !!editing });
  const interfacesQ = useQuery({ queryKey: ["interfaces"], queryFn: listInterfaces, enabled: !!selected });
  const hostsQ = useQuery({ queryKey: ["hosts"], queryFn: listHosts, enabled: !!selected || !!bondAction });
  const bondsQ = useQuery({ queryKey: ["bonds"], queryFn: () => listBonds(), enabled: !!bondAction });
  const linksQ = useQuery({ queryKey: ["appliance-links"], queryFn: listApplianceLinks, enabled: !!selected });
  const hostLinksQ = useQuery({ queryKey: ["host-links"], queryFn: listHostLinks, enabled: !!selected });

  // Same rule as the editor: anything cabled anywhere is out of the picker.
  const cabled = useMemo(() => {
    const ifaces = new Set<string>();
    const ports = new Set<string>(airPortIds(appliancesQ.data ?? []));
    for (const l of linksQ.data ?? []) {
      if (l.peer_interface_id) ifaces.add(l.peer_interface_id);
      if (l.port_id) ports.add(l.port_id);
      if (l.peer_port_id) ports.add(l.peer_port_id);
    }
    for (const hl of hostLinksQ.data ?? []) {
      if (hl.interface_a_id) ifaces.add(hl.interface_a_id);
      if (hl.interface_b_id) ifaces.add(hl.interface_b_id);
    }
    return { ifaces, ports };
  }, [appliancesQ.data, linksQ.data, hostLinksQ.data]);

  const unlink = useMutation({
    // Over the air (#580) there is no cable to pull: the uplink is the access point's.
    mutationFn: async (port: OverviewPort): Promise<unknown> =>
      a && isAirPort(a, port) ? updateAppliance(applianceId, { wireless_uplink_id: null }) : unlinkPort(applianceId, port.id),
    onSuccess: () => {
      invalidateWiring(queryClient);
      setDisconnecting(null);
    },
  });
  const removeBond = useMutation({
    mutationFn: async (bondId: string) => deleteBond(bondId),
    onSuccess: () => {
      invalidateWiring(queryClient);
      setBondAction(null);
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

  const vlanNames = useMemo(() => siteVlans(networksQ.data ?? [], a?.site_id), [networksQ.data, a?.site_id]);

  usePageTitle(a?.name, t("common:entities.appliances"));
  if (q.isLoading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner color="accent" size="lg" />
      </div>
    );
  }
  if (!a) {
    const missing = (q.error as { status?: number } | null)?.status === 404;
    if (missing) {
      return <NotFound
          icon={<Router size={24} />}
          what={t("common:fields.appliance")}
          back={{ to: "/appliances", label: t("common:entities.appliances") }}
        />;
    }
    return (
      <EmptyState
        icon={<Router size={24} />}
        title={t("detail.loadError")}
        description={(q.error as Error | null)?.message}
        action={{ label: t("common:actions.retry"), icon: <RefreshCw size={14} />, onClick: () => void q.refetch() }}
      />
    );
  }

  const site = sitesQ.data?.find((s) => s.id === a.site_id);
  const isAp = a.kind === "ap";
  const hasRadio = broadcasts(a);
  const radioOpen = hasRadio && radioPicked && picked.length === 0;
  // A VM (#584): no box, so no front panel, cable, PoE or label to print.
  const isVirtual = a.virtual;
  // Something a provider runs (#717): always virtual, and with no port at all.
  const cloud = isCloudKind(a.kind);
  const cabledPorts = a.ports.filter((p) => p.peer);
  const toHosts = cabledPorts.filter((p) => p.peer!.kind === "host");
  const toAppliances = cabledPorts.filter((p) => p.peer!.kind === "appliance");
  // By the printed numbers (#519); a port with none is named ("SFP+ 2").
  const listed = (ports: typeof a.ports) => {
    const numbers = new Map<string, number[]>(); // by prefix (#636)
    for (const p of ports) {
      const n = printedNumber(p);
      const prefix = p.number_prefix ?? "";
      if (n !== null) numbers.set(prefix, [...(numbers.get(prefix) ?? []), n]);
    }
    const named = ports.filter((p) => printedNumber(p) === null).map((p) => portName(p, a.kind, { lower: true }));
    return [...[...numbers].map(([prefix, ns]) => numberRanges(ns, prefix)), ...named].join(", ");
  };
  // One turned off on the device (#707) is not free, cabled or not.
  const portLists = [
    ["detail.free", listed(a.ports.filter((p) => !p.disabled && !portInUse(p) && !isAirPort(a, p)))],
    ["detail.disabled", listed(a.ports.filter((p) => p.disabled))],
  ] as const;
  const uplinks = a.ports
    .filter((p) => p.uplink)
    .map((p) => ({
      ...p.uplink!,
      appliance_id: a.id,
      appliance_name: a.name,
      port_id: p.id,
      port_number: p.number,
      port_label: p.label ?? null,
      port_media: p.media ?? null,
      printed_number: printedNumber(p),
      number_prefix: p.number_prefix,
      unnumbered_index: p.unnumbered_index ?? null,
      host_id: null,
      hostname: null,
      interface_label: null,
      shared_with: [],
      reported: null,
    }))
    .sort((x, y) => byUplinkRole(x, y) || x.port_number - y.port_number);
  // "Online through Fibre, with Cellular and Satellite as failover": the
  // failover lines apart, unless every line is one.
  const mainLines = uplinks.some((u) => u.role !== "failover") ? uplinks.filter((u) => u.role !== "failover") : uplinks;
  const failoverLines = mainLines === uplinks ? [] : uplinks.filter((u) => u.role === "failover");
  const listOf = (us: typeof uplinks) => new Intl.ListFormat(locale(), { type: "conjunction" }).format(us.map(uplinkKind));
  const up = uplinkPort(a);
  const air = airUplink(a);
  // PoE (#583): the devices this appliance powers, and what powers it, over
  // each port that takes PoE (an access point's uplink, #634 any other's).
  const powers = a.ports.filter((p) => p.poe_out === "powered" || p.poe_out === "short");
  const tooWeak = powers.filter((p) => p.poe_out === "short");
  const takes = a.ports.flatMap((p) => {
    const need = takesPoe(a, p);
    return need ? [{ p, need }] : [];
  });
  const byPort = takes.filter(({ p }) => p.poe_in === "powered" && !p.poe_injector);
  const byInjector = takes.flatMap(({ p }) => (p.poe_in === "powered" && p.poe_injector ? [p.poe_injector] : []));
  const poweredBy = [...new Set(byPort.map(({ p }) => p.peer!.appliance_name!))];
  // Cabled and with no state: its path goes where this access can't see.
  const unpowered = !takes.some(({ p }) => pathHidden(p.path) && !p.poe_in) && takes.length > 0 && !takes.some(({ p }) => p.poe_in === "powered" || p.poe_in === "short");
  const select = (p: OverviewPort, additive: boolean) => {
    setRadioPicked(false);
    setPickedIds((cur) => {
      const live = cur.filter((id) => pickedSet.has(id));
      if (selectMode || additive) return live.includes(p.id) ? live.filter((id) => id !== p.id) : [...live, p.id];
      return live.length === 1 && live[0] === p.id ? [] : [p.id];
    });
  };
  const open = (portId: string) => {
    setRadioPicked(false);
    setPickedIds([portId]);
  };
  const selectRadio = () => {
    setPickedIds([]);
    setRadioPicked(!radioOpen);
  };
  const memberLabel = (id: string) => {
    const p = a.ports.find((x) => x.id === id);
    return p ? portName(p, a.kind) : id;
  };
  const fullBond = bondAction ? (bondsQ.data?.find((b) => b.id === bondAction.id) ?? null) : null;
  const overviewBond = bondAction ? a.bonds.find((b) => b.id === bondAction.id) : undefined;
  // "<owner> · <bond>", for the connect-bond picker.
  const bondPeerLabel = (b: Bond) => {
    if (b.appliance_id) return `${appliancesQ.data?.find((x) => x.id === b.appliance_id)?.name ?? t("detail.applianceFallback")} · ${b.name}`;
    return `${hostsQ.data?.find((x) => x.id === b.host_id)?.hostname ?? t("connect.hostFallback")} · ${b.name}`;
  };
  const portBond = a.bonds.find((b) => b.id === portEditing?.bond_id);
  // An access point's cable goes to something this access doesn't see (#742).
  const hiddenPorts = a.ports.filter(peerHidden);
  const hiddenUplink = isAp && hiddenPorts.length > 0;
  const plain = appliancesQ.data?.find((x) => x.id === a.id) ?? null;

  const ip = applianceIp(a);
  const ipNetwork = a.management_ip ? a.management_network : a.addresses[0]?.network ?? a.management_network;
  const answerParts = {
    values: {
      peer: air ? air.name : up?.peer ? peerLabel(up.peer) : hiddenUplink ? t("common:cantSee") : "",
      ssids: t("detail.answer.ssidCount", { count: a.wifis.length }),
      clients: t("detail.answer.clientCount", { count: a.wifi_clients.length }),
      used: portsInUse(a),
      ports: t("common:counts.ports", { count: a.ports.length }),
      ip: a.management_ip ?? "",
    },
    components: { b: <b className="font-semibold text-foreground" />, mono: <span className="font-mono" /> },
  };
  const answerKey = isVirtual
    ? a.management_ip
      ? "detail.answer.virtualManaged"
      : "detail.answer.virtual"
    : isAp
    ? air
      ? a.wifi_clients.length > 0
        ? "detail.answer.apClientsUplinkedAir"
        : "detail.answer.apUplinkedAir"
      : a.wifi_clients.length > 0
      ? up?.peer || hiddenUplink
        ? "detail.answer.apClientsUplinked"
        : "detail.answer.apClientsNoUplink"
      : up?.peer || hiddenUplink
        ? "detail.answer.apUplinked"
        : "detail.answer.apNoUplink"
    : up?.peer
      ? a.management_ip
        ? "detail.answer.portsUplinkedManaged"
        : "detail.answer.portsUplinked"
      : a.management_ip
        ? "detail.answer.portsManaged"
        : "detail.answer.ports";

  return (
    <div className="animate-fade-in @container">
      <BackLink to="/appliances" label={t("common:entities.appliances")} context={site?.name} className="mb-4" />

      <header className="mb-[18px] flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className={`flex items-center gap-3 ${detailTitle}`}>
            <ApplianceKindIcon kind={a.kind} size={26} />
            <span className="truncate">{a.name}</span>
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[13.5px] text-default-600">
            <KindChip kind={a.kind} />
            {a.integrated_ap && <KindChip kind="ap" />}
            {isVirtual && !cloud && <Chip>{t("virtual.chip")}</Chip>}
            {a.external_source && <SyncedChip source={a.external_source} />}
            {a.model && <span>{a.model}</span>}
            {a.description && <span className="text-default-400">· {a.description}</span>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2 @max-2xl:w-full">
          <ReadOnlyTooltip show={!canWrite}>
            <Button variant="outline" size="sm" startContent={<Pencil size={13} />} isDisabled={!canWrite || !plain} onPress={() => setEditing(plain)}>
              {t("common:actions.edit")}
            </Button>
          </ReadOnlyTooltip>
          {!cloud && (
            <ReadOnlyTooltip show={!canWrite}>
              <Button variant="outline" size="sm" startContent={<CopyPlus size={13} />} isDisabled={!canWrite} onPress={() => setDuplicateOpen(true)}>
                {t("duplicate.action")}
              </Button>
            </ReadOnlyTooltip>
          )}
          {!isVirtual && (
            <Button variant="outline" size="sm" startContent={<Printer size={13} />} onPress={() => setPrintOpen(true)}>
              {t("detail.printLabel")}
            </Button>
          )}
          <ReadOnlyTooltip show={!canWrite}>
            <Button variant="danger-soft" size="sm" startContent={<Trash2 size={13} />} isDisabled={!canWrite} onPress={() => setDeleteOpen(true)}>
              {t("common:actions.delete")}
            </Button>
          </ReadOnlyTooltip>
        </div>
      </header>

      {cloud && <CloudComponentSections a={a} />}

      {!cloud && <div className={`${section} mb-[18px] flex min-w-0 flex-wrap items-baseline gap-x-7 gap-y-3 px-[22px] py-[18px]`}>
        {isVirtual ? (
          <>
            <Count n={a.ports.length} label={t("virtual.count", { count: a.ports.length })} />
            {uplinks.length > 0 && <Count n={uplinks.length} label={t("detail.count.internetLines", { count: uplinks.length })} />}
          </>
        ) : isAp ? (
          <>
            <Count n={a.wifis.length} label={t("detail.count.ssids", { count: a.wifis.length })} />
            <Count n={a.wifi_clients.length} label={t("detail.count.wifiClients", { count: a.wifi_clients.length })} />
          </>
        ) : (
          <>
            <Count
              n={
                <>
                  {portsInUse(a)}
                  <span className="text-base text-default-400">/{a.ports.length}</span>
                </>
              }
              label={t("detail.count.portsInUse")}
            />
            <Count n={toHosts.length} label={t("detail.count.toHosts")} />
            <Count n={toAppliances.length} label={t("detail.count.toAppliances")} />
            {hasRadio && <Count n={a.wifi_clients.length} label={t("detail.count.wifiClients", { count: a.wifi_clients.length })} />}
            {uplinks.length > 0 && <Count n={uplinks.length} label={t("detail.count.internetLines", { count: uplinks.length })} />}
          </>
        )}
        {powers.length > 0 && <Count n={powers.length} label={t("detail.count.overPoe")} />}
        <div>
          {/* Unmanaged (#529): no address, so no "—" standing for a missing one. */}
          {(ip || a.managed !== false) && (
            <b className="mr-1.5 font-mono text-xl font-semibold text-appliance-fg">{ip ?? "—"}</b>
          )}
          <span className="text-[13px] text-default-400">
            {ipNetwork?.subnet ?? (ip ? "" : t(a.managed === false ? "card.unmanaged" : "card.noManagementIp"))}
            {ipNetwork && <SubnetPlace id={ipNetwork.id} siteShown />}
          </span>
          {/* Only when recorded (#195): no MAC, no placeholder. */}
          {a.management_mac && (
            <span className="text-[13px] text-default-400">
              {(ipNetwork || !ip) && " · "}
              <span className="font-mono">{a.management_mac}</span>
            </span>
          )}
        </div>
        <p className="basis-full text-[13.5px] text-default-600">
          <Trans t={t} i18nKey={answerKey} values={answerParts.values} components={answerParts.components} />
          {a.integrated_ap && a.wifis.length > 0 && (
            <>
              {" "}
              <Trans
                t={t}
                i18nKey={a.wifi_clients.length > 0 ? "detail.answer.radioClients" : "detail.answer.radio"}
                values={{ ...answerParts.values, names: new Intl.ListFormat(locale(), { type: "conjunction" }).format(a.wifis.map((w) => w.name)) }}
                components={answerParts.components}
              />
            </>
          )}
          {uplinks.length > 0 && (
            <>
              {" "}
              <Trans
                t={t}
                i18nKey={failoverLines.length ? "detail.answer.onlineFailover" : "detail.answer.online"}
                values={{ main: listOf(mainLines), failover: listOf(failoverLines) }}
                components={answerParts.components}
              />
            </>
          )}
          {powers.length > 0 && (
            <>
              {" "}
              <Trans t={t} i18nKey="detail.answer.powers" count={powers.length} components={answerParts.components} />
            </>
          )}
          {tooWeak.map((p) => (
            <span key={p.id} className="text-danger">
              {" "}
              {t("detail.answer.shortDevice", {
                name: p.peer!.hostname ?? p.peer!.appliance_name,
                ...poeShort(p.peer!.poe_needed!, p.poe_standard ?? "unknown"),
              })}
            </span>
          ))}
          {poweredBy.length > 0 && (
            <>
              {" "}
              <Trans t={t} i18nKey="common:poe.poweredBy" values={{ name: new Intl.ListFormat(locale(), { type: "conjunction" }).format(poweredBy) }} components={answerParts.components} />
            </>
          )}
          {byInjector.map((i) => (
            <span key={i.id}>
              {" "}
              <Trans t={t} i18nKey="common:poe.injectorBy" values={{ name: i.name, standard: poeName(i.poe_standard ?? "unknown") }} components={answerParts.components} />
            </span>
          ))}
          {takes
            .filter(({ p }) => p.poe_in === "short")
            .map(({ p, need }) => (
              <span key={p.id} className="text-danger">
                {" "}
                {shortFrom(need, p.poe_injector, p.peer!.port_poe_standard)}
              </span>
            ))}
          {unpowered &&
            ` ${
              takes.some(({ p }) => p.poe_in === "none")
                ? t("common:poe.noneThere")
                : t(air ? "common:poe.airUplink" : "common:poe.uncabled", { need: poeName(takes[0].need) })
            }`}
        </p>
      </div>}

      {/* Every kind, an access point too: the layout is where ports are added
          and removed (#177). */}
      {isVirtual && !cloud && <VirtualSections a={a} canWrite={canWrite} />}

      {!isVirtual && <div className="mb-[18px]">
        <Section
          title={t("detail.frontPanel")}
          right={
            <span className="flex items-center gap-3">
              {a.ports.length > 0 && (
                <span className="max-sm:hidden">
                  {t(hasRadio ? "detail.frontPanelHintRadio" : "detail.frontPanelHint", { ports: t("common:counts.ports", { count: a.ports.length }) })}
                </span>
              )}
              {canWrite && a.ports.length > 1 && (
                <Pill
                  size="sm"
                  on={selectMode}
                  onToggle={() => {
                    // Leaving it keeps a lone open port, drops a bond pick.
                    if (selectMode && picked.length > 1) setPickedIds([]);
                    setSelectMode(!selectMode);
                  }}
                >
                  <MousePointerClick size={11} aria-hidden />
                  {t("detail.selectPorts")}
                </Pill>
              )}
              {canWrite && a.ports.length > 0 && (
                <button
                  type="button"
                  onClick={() => setLayoutOpen(true)}
                  className="inline-flex items-center gap-1 font-medium text-link hover:underline"
                >
                  <LayoutGrid size={12} aria-hidden />
                  {t("form.editLayout")}
                </button>
              )}
            </span>
          }
        >
          {a.ports.length === 0 ? (
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-dashed border-foreground/[0.12] px-4 py-5">
              <p className="min-w-0 flex-1 text-[13px] text-default-500">
                {t("detail.noPorts")}
              </p>
              {canWrite && (
                <Button size="sm" variant="primary" startContent={<LayoutGrid size={13} />} onPress={() => setLayoutOpen(true)}>
                  {t("form.editLayout")}
                </Button>
              )}
            </div>
          ) : (
            <div className="grid gap-[18px] @4xl:grid-cols-[minmax(0,1fr)_300px] @4xl:items-start">
              <div className="flex min-w-0 flex-col gap-3.5">
                <FrontPanel appliance={a} vlanNames={vlanNames} selectedIds={pickedSet} onSelect={select} radioSelected={radioOpen} onSelectRadio={selectRadio} />
                <FrontPanelLegend appliance={a} />
                {portLists.some(([, ranges]) => ranges) && (
                  <div className="flex flex-col gap-1 text-xs text-default-400">
                    {portLists.map(
                      ([key, ranges]) =>
                        ranges && (
                          <p key={key}>
                            <Trans t={t} i18nKey={key} values={{ ranges }} components={{ mono: <span className="font-mono text-default-600" /> }} />
                          </p>
                        ),
                    )}
                  </div>
                )}
              </div>
              {picked.length > 1 ? (
                <SelectionInspector
                  a={a}
                  ids={picked}
                  vlanNames={vlanNames}
                  canWrite={canWrite}
                  onClear={() => setPickedIds([])}
                  onRemove={(id) => setPickedIds((cur) => cur.filter((x) => x !== id))}
                  onBond={() => setBondCreateOpen(true)}
                />
              ) : radioOpen ? (
                <RadioInspector a={a} canWrite={canWrite} onClose={() => setRadioPicked(false)} onEdit={plain ? () => setEditing(plain) : undefined} />
              ) : (
                <PortInspector
                  a={a}
                  port={selected}
                  vlanNames={vlanNames}
                  canWrite={canWrite}
                  onClose={() => setPickedIds([])}
                  onEdit={() => selected && setPortEditing(selected)}
                  onConnect={() => selected && setConnecting(selected)}
                  onDisconnect={() => selected && setDisconnecting(selected)}
                  onSelectPort={open}
                  onEditBond={(b) => setBondAction({ kind: "edit", id: b.id })}
                  onConnectBond={(b) => setBondAction({ kind: "connect", id: b.id })}
                  onDeleteBond={(b) => setBondAction({ kind: "delete", id: b.id })}
                />
              )}
            </div>
          )}
        </Section>
      </div>}

      {!cloud && <ApplianceAddressesSection a={a} onSelectPort={open} />}

      {!cloud && <PublicAddressesSection uplinks={uplinks} rows={a.public_addresses} siteId={a.site_id} onSelectPort={open} />}

      {/* A virtual router at a cloud site can be a subnet's way out too. */}
      {!cloud && a.way_out_of.length > 0 && <CloudWayOutSection a={a} />}

      {!isVirtual && <div className="mb-[18px] grid gap-[18px] @3xl:grid-cols-2">
        <Section title={t("common:entities.hosts")} right={toHosts.length}>
          {/* Wrapped, so the first row is :first-child and drops its rule. */}
          <div>
            {toHosts.map((p) => (
              <ConnectionRow key={p.id} a={a} p={p} onSelect={() => open(p.id)} />
            ))}
          </div>
          {toHosts.length === 0 && <p className="text-[13px] text-default-400">{t("detail.noHost")}</p>}
        </Section>
        <Section title={isAp ? "Uplink" : t("common:entities.appliances")} right={toAppliances.length + (air ? 1 : 0)}>
          {/* Wrapped, so the first row is :first-child and drops its rule. */}
          <div>
            {air && <AirUplinkRows a={a} />}
            {toAppliances.map((p) => (
              <ConnectionRow key={p.id} a={a} p={p} onSelect={() => open(p.id)} />
            ))}
            {takes.map(
              ({ p, need }) =>
                p.poe_in &&
                !p.poe_injector &&
                p.peer?.port_poe && (
                  <div key={`poe-${p.id}`} className="flex items-center gap-2.5 border-t border-foreground/[0.06] py-2 text-[13px]">
                    <span className="min-w-[60px] shrink-0 font-mono text-[11.5px] text-default-400">{t("common:poe.power")}</span>
                    <Zap size={13} className="shrink-0 text-warning" fill="currentColor" aria-hidden />
                    <span className="min-w-0 truncate font-mono">{poeLine(p.peer.port_poe_standard ?? "unknown", true)}</span>
                    <span className="ml-auto shrink-0 font-mono text-xs text-default-400">
                      {t("common:poe.needs", { need: poeName(need) })}
                    </span>
                  </div>
                )
            )}
          </div>
          {hiddenPorts.map((p) => (
            <div key={`hidden-${p.id}`} className="flex items-center gap-2.5 border-t border-foreground/[0.06] py-2 text-[13px] first:border-t-0">
              <span className="min-w-[60px] shrink-0 font-mono text-[11.5px] text-default-400">{portName(p, a.kind)}</span>
              <HiddenEnd />
            </div>
          ))}
          {!air && toAppliances.length === 0 && hiddenPorts.length === 0 && <p className="text-[13px] text-default-400">{isAp ? t("detail.notConnected") : t("detail.none")}</p>}
        </Section>
      </div>}

      {hasRadio && (
        <div className="mb-[18px] grid gap-[18px] @3xl:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-[18px]">
            <Section title={t("detail.broadcasts")} right={a.wifis.length}>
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
                {a.wifis.length === 0 && <p className="text-[13px] text-default-400">{t("detail.noWifi")}</p>}
              </div>
            </Section>
            {a.wireless_aps.length > 0 && (
              <Section title={t("detail.airAps")} right={a.wireless_aps.length}>
                <div>
                  {a.wireless_aps.map((c) => (
                    <div key={c.id} className="flex items-center gap-2.5 border-t border-foreground/[0.06] py-2 text-[13px] first:border-t-0">
                      <AirLink ap={c} />
                      {c.model && <span className="truncate text-xs text-default-400">{c.model}</span>}
                      {c.then.length > 0 && (
                        <span className="ml-auto truncate text-xs text-default-400">
                          <Trans
                            t={t}
                            i18nKey="detail.airThen"
                            values={{ names: c.then.map((x) => x.name).join(", ") }}
                            components={{ mono: <span className="font-mono text-default-600" /> }}
                          />
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </Section>
            )}
          </div>
          <Section title={t("detail.wifiClients")} right={a.wifi_clients.length}>
            {/* Wrapped, so the first row is :first-child and drops its rule. */}
            <div>
              {a.wifi_clients.map((c) => (
                <WifiClientRow key={c.interface_id} c={c} />
              ))}
            </div>
            {a.wifi_clients.length === 0 && (
              <p className="text-[13px] text-default-400">
                {t("detail.noClients")}
              </p>
            )}
          </Section>
        </div>
      )}

      <MentionsSection link={{ kind: "appliance", id: a.id }} />

      <Timestamps id={a.id} created={a.created_at} updated={a.updated_at} className="py-2" />

      <ApplianceFormModal
        isOpen={!!editing}
        onClose={() => setEditing(null)}
        appliance={editing}
        sites={sitesQ.data ?? []}
        networks={networksQ.data ?? []}
        wifis={wifisQ.data ?? []}
        cabledPorts={cabledPorts.length > 0}
        onEditLayout={() => {
          setEditing(null);
          setLayoutOpen(true);
        }}
      />
      <DuplicateApplianceModal a={a} sites={sitesQ.data ?? []} isOpen={duplicateOpen} onClose={() => setDuplicateOpen(false)} />
      <PanelLayoutModal a={a} isOpen={layoutOpen} onClose={() => setLayoutOpen(false)} />
      <AppliancePortFormModal
        isOpen={!!portEditing}
        onClose={() => setPortEditing(null)}
        applianceId={a.id}
        applianceName={a.name}
        applianceKind={a.kind}
        managed={a.managed}
        siteId={a.site_id}
        vlanNames={vlanNames}
        bond={portBond && { name: portBond.name, ports: a.ports.filter((p) => p.bond_id === portBond.id).map((p) => portName(p, a.kind)).join(", ") }}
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
      <BondFormModal
        isOpen={bondCreateOpen}
        onClose={() => setBondCreateOpen(false)}
        parent={{ appliance_id: a.id }}
        members={picked.map((id) => ({ id, label: memberLabel(id) }))}
        onDone={() => {
          // Open the first member: the inspector then shows the new LAG.
          setPickedIds(picked.slice(0, 1));
          setSelectMode(false);
        }}
      />
      <BondFormModal
        isOpen={bondAction?.kind === "edit" && !!fullBond}
        onClose={() => setBondAction(null)}
        bond={bondAction?.kind === "edit" ? fullBond : null}
        members={fullBond?.member_ids.map((id) => ({ id, label: memberLabel(id) }))}
      />
      <ConnectBondModal
        isOpen={bondAction?.kind === "connect" && !!fullBond}
        onClose={() => setBondAction(null)}
        bond={bondAction?.kind === "connect" ? fullBond : null}
        peers={(bondsQ.data ?? []).filter((b) => b.id !== fullBond?.id)}
        peerLabel={bondPeerLabel}
      />
      <PrintLabelModal
        target={
          printOpen
            ? {
                name: a.name,
                path: `/appliances/${a.id}`,
                address: ip,
                site: site?.name ?? null,
                extra: [a.model, a.description].filter(Boolean).join(" · ") || null,
                kind: KIND_LABEL[a.kind],
              }
            : null
        }
        context={
          <>
            <span className="font-mono">{a.name}</span>
            {site && ` · ${site.name}`}
          </>
        }
        extraLabel={t("detail.printExtra")}
        onClose={() => setPrintOpen(false)}
      />
      <ConfirmDialog
        isOpen={bondAction?.kind === "delete"}
        onClose={() => setBondAction(null)}
        onConfirm={() => bondAction && removeBond.mutate(bondAction.id)}
        title={
          <Trans
            t={t}
            i18nKey="detail.bondDelete.title"
            values={{ name: overviewBond?.name ?? "" }}
            components={{ mono: <span className="font-mono" /> }}
          />
        }
        description={
          overviewBond
            ? t("detail.bondDelete.body", { ports: t("common:counts.ports", { count: overviewBond.member_ids.length }) })
            : t("detail.bondDelete.bodyUnknown")
        }
        confirmLabel={t("inspector.deleteBond")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Layers size={18} strokeWidth={2} />}
        isLoading={removeBond.isPending}
      />
      <ConfirmDialog
        isOpen={!!disconnecting}
        onClose={() => setDisconnecting(null)}
        onConfirm={() => disconnecting && unlink.mutate(disconnecting)}
        title={t("detail.disconnect.title", { port: disconnecting ? portName(disconnecting, a.kind) : "" })}
        description={
          disconnecting?.peer ? (
            <Trans
              t={t}
              i18nKey="detail.disconnect.body"
              values={{ peer: peerLabel(disconnecting.peer) }}
              components={{ mono: <span className="font-mono text-foreground" /> }}
            />
          ) : air ? (
            <Trans
              t={t}
              i18nKey="detail.disconnect.bodyAir"
              values={{ peer: air.name }}
              components={{ mono: <span className="font-mono text-foreground" /> }}
            />
          ) : null
        }
        confirmLabel={t("common:actions.disconnect")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Unplug size={18} strokeWidth={2} />}
        isLoading={unlink.isPending}
      />
      <ConfirmDialog
        isOpen={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => remove.mutate()}
        title={
          <Trans t={t} i18nKey="detail.delete.title" values={{ name: a.name }} components={{ mono: <span className="font-mono" /> }} />
        }
        description={
          <>
            {t("detail.delete.body")}
            {a.wireless_aps.length > 0 && ` ${t("detail.delete.airBehind", { count: a.wireless_aps.length, names: a.wireless_aps.map((x) => x.name).join(", ") })}`}
            <LinesGoNote lines={uplinks} />
          </>
        }
        confirmLabel={t("detail.delete.ok")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={remove.isPending}
      />
    </div>
  );
}
