import { useEffect, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Cable,
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  Layers,
  Network as NetworkIcon,
  Pencil,
  Router,
  Trash2,
  Unplug,
  Wifi as WifiIcon,
} from "lucide-react";
import { z } from "zod";

import {
  APPLIANCE_KINDS,
  ApplianceKind,
  AppliancePort,
  Bond,
  Host,
  Interface,
  NetworkAppliance,
  Network,
  Site,
  Wifi,
} from "@/api/schemas";
import {
  createAppliance,
  updateAppliance,
  getAppliance,
  listAppliances,
  listApplianceLinks,
  unlinkPort,
} from "@/api/endpoints/appliances";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listHostLinks } from "@/api/endpoints/hostLinks";
import { listHosts } from "@/api/endpoints/hosts";
import { listBonds, deleteBond } from "@/api/endpoints/bonds";
import { formatApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { networkSearchText, networkLabel } from "@/lib/networks";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { eyebrow } from "@/components/common/Section";
import { Segmented } from "@/components/common/Segmented";
import { KindChip } from "@/components/appliances/parts";
import { AppliancePortFormModal } from "@/components/appliances/AppliancePortFormModal";
import { ConnectPortModal } from "@/components/appliances/ConnectPortModal";
import { BondFormModal } from "@/components/bonds/BondFormModal";
import { ConnectBondModal } from "@/components/bonds/ConnectBondModal";
import { invalidateWiring } from "@/components/bonds/wiring";
import { portName } from "@/lib/ports";
import {
  ConnectionPreview,
  PreviewBond,
  PreviewMember,
} from "@/components/appliances/ConnectionPreview";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { TextAreaInput, TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalError,
  ModalFooter,
  ModalHeader,
  ModalSection,
  modalSection,
} from "@/components/ui/Modal";
import {
  ShowAllSitesToggle,
  SiteMigrationConfirm,
  useSiteScopeGuard,
} from "@/lib/siteScope";

interface ApplianceFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  appliance?: NetworkAppliance | null;
  sites: Site[];
  networks: Network[];
  wifis: Wifi[];
  /** Fired with the freshly created appliance after a successful CREATE only. */
  onCreated?: (appliance: NetworkAppliance) => void;
  /** Opens the front-panel layout, where ports are added and removed
   *  (#177). Without it the hint below the port list just names it. */
  onEditLayout?: () => void;
}

const KIND_META: Record<
  ApplianceKind,
  { label: string; icon: typeof Router }
> = {
  router: { label: "Router", icon: Router },
  switch: { label: "Switch", icon: NetworkIcon },
  ap: { label: "Access point", icon: WifiIcon },
};

const macRegex = /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$|^[0-9A-Fa-f]{12}$/;

const FormSchema = z
  .object({
    kind: z.enum(APPLIANCE_KINDS),
    name: z.string().min(1, "Name is required").max(120, "Max 120 characters"),
    model: z.string().max(120, "Max 120 characters"),
    description: z.string().max(500, "Max 500 characters"),
    site_id: z.string().min(1, "Site is required"),
    management_ip: z.string().max(45, "Max 45 characters"),
    management_mac: z.string(),
    management_network_id: z.string(),
    wifi_ids: z.array(z.string()),
  })
  .refine((v) => v.management_mac === "" || macRegex.test(v.management_mac), {
    message: "Must be a valid MAC address",
    path: ["management_mac"],
  });

type FormValues = z.infer<typeof FormSchema>;

const emptyForm = (): FormValues => ({
  kind: "switch",
  name: "",
  model: "",
  description: "",
  site_id: "",
  management_ip: "",
  management_mac: "",
  management_network_id: "",
  wifi_ids: [],
});

const fromAppliance = (a: NetworkAppliance): FormValues => ({
  kind: a.kind,
  name: a.name,
  model: a.model ?? "",
  description: a.description ?? "",
  site_id: a.site_id,
  management_ip: a.management_ip ?? "",
  management_mac: a.management_mac ?? "",
  management_network_id: a.management_network_id ?? "",
  wifi_ids: a.wifi_ids ?? [],
});

export function ApplianceFormModal({
  isOpen,
  onClose,
  appliance,
  sites,
  networks,
  wifis,
  onCreated,
  onEditLayout,
}: ApplianceFormModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!appliance;

  const {
    control,
    handleSubmit,
    reset,
    watch,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: emptyForm(),
  });

  const watchedKind = watch("kind");
  const watchedSiteId = watch("site_id");
  const watchedMgmtNet = watch("management_network_id");

  // Scope the management-network picker to the appliance's site (escape hatch:
  // the "Show all sites" toggle). Wi-Fi is cross-site, so it's never scoped.
  const [showAllSites, setShowAllSites] = useState(false);
  const siteGuard = useSiteScopeGuard();
  const networkById = new Map(networks.map((n) => [n.id, n]));
  const siteNameById = new Map(sites.map((s) => [s.id, s.name]));
  const scopeSiteId = showAllSites ? "" : watchedSiteId;
  const scopedNetworks = (() => {
    if (!scopeSiteId) return networks;
    const subset = networks.filter((n) => n.site_id === scopeSiteId);
    // Keep an already-selected cross-site network visible so it isn't silently
    // hidden from its own picker once the toggle goes back off.
    if (watchedMgmtNet && !subset.some((n) => n.id === watchedMgmtNet)) {
      const sel = networkById.get(watchedMgmtNet);
      if (sel) return [...subset, sel];
    }
    return subset;
  })();

  // Intercept a site change: if the chosen management network belongs to the
  // old site, defer behind a confirmation that clears it.
  const handleSiteChange = (newSiteId: string) => {
    const lost: string[] = [];
    if (newSiteId && watchedMgmtNet) {
      const net = networkById.get(watchedMgmtNet);
      if (net && net.site_id !== newSiteId) {
        lost.push(`Management network · ${net.subnet}`);
      }
    }
    siteGuard.request({
      siteName: sites.find((s) => s.id === newSiteId)?.name,
      lostItems: lost,
      apply: () => {
        setValue("site_id", newSiteId, { shouldValidate: true });
        if (lost.length) setValue("management_network_id", "");
      },
    });
  };

  useEffect(() => {
    if (isOpen) {
      reset(appliance ? fromAppliance(appliance) : emptyForm());
    }
  }, [isOpen, appliance, reset]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const mgmtIp = values.management_ip.trim() || null;
      const mgmtMac = values.management_mac.trim() || null;
      const mgmtNet = values.management_network_id || null;

      if (isEdit) {
        return updateAppliance(appliance!.id, {
          name: values.name.trim(),
          model: values.model.trim() || null,
          description: values.description.trim() || null,
          site_id: values.site_id,
          management_ip: mgmtIp,
          management_mac: mgmtMac,
          management_network_id: mgmtNet,
          // Replace semantics — only meaningful for APs.
          ...(values.kind === "ap" ? { wifi_ids: values.wifi_ids } : {}),
        });
      }

      // No port_count: a new appliance starts empty and gets its ports from
      // the front-panel layout, which opens right after (#177).
      return createAppliance({
        kind: values.kind,
        name: values.name.trim(),
        model: values.model.trim() || null,
        description: values.description.trim() || null,
        site_id: values.site_id,
        management_ip: mgmtIp,
        management_mac: mgmtMac,
        management_network_id: mgmtNet,
        wifi_ids: values.kind === "ap" ? values.wifi_ids : [],
      });
    },
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // The site overview aggregates this (allocation, hosts, appliances).
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      // A cabled host interface shows the appliance's name and kind.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      onClose();
      if (!isEdit) onCreated?.(saved);
    },
  });

  // ---- Edit-mode port & connection management -----------------------
  const applianceId = appliance?.id ?? "";
  const editEnabled = isOpen && isEdit;

  const [editingPort, setEditingPort] = useState<AppliancePort | null>(null);
  const [connectingPort, setConnectingPort] = useState<AppliancePort | null>(
    null,
  );

  // Bond state.
  const [selectedPortIds, setSelectedPortIds] = useState<Set<string>>(
    new Set(),
  );
  const [bondCreateOpen, setBondCreateOpen] = useState(false);
  const [editingBond, setEditingBond] = useState<Bond | null>(null);
  const [connectingBond, setConnectingBond] = useState<Bond | null>(null);
  const [confirmDeleteBond, setConfirmDeleteBond] = useState<Bond | null>(null);
  const [previewOpen, setPreviewOpen] = useState(true);

  useEffect(() => {
    if (isOpen) {
      setEditingPort(null);
      setConnectingPort(null);
      setSelectedPortIds(new Set());
      setBondCreateOpen(false);
      setEditingBond(null);
      setConnectingBond(null);
      setConfirmDeleteBond(null);
      setPreviewOpen(true);
    }
  }, [isOpen]);

  // Fresh copy of THIS appliance (ports + its links), refetched after edits.
  const detailQuery = useQuery({
    queryKey: ["appliance", applianceId],
    queryFn: () => getAppliance(applianceId),
    enabled: editEnabled && !!applianceId,
  });
  // Everything else needed to resolve / pick connection peers.
  const allAppliancesQuery = useQuery({
    queryKey: ["appliances"],
    queryFn: listAppliances,
    enabled: editEnabled,
  });
  const interfacesQuery = useQuery({
    queryKey: ["interfaces"],
    queryFn: listInterfaces,
    enabled: editEnabled,
  });
  const hostsQuery = useQuery({
    queryKey: ["hosts"],
    queryFn: listHosts,
    enabled: editEnabled,
  });
  const allLinksQuery = useQuery({
    queryKey: ["appliance-links"],
    queryFn: listApplianceLinks,
    enabled: editEnabled,
  });
  const hostLinksQuery = useQuery({
    queryKey: ["host-links"],
    queryFn: listHostLinks,
    enabled: editEnabled,
  });
  const bondsQuery = useQuery({
    queryKey: ["bonds"],
    queryFn: () => listBonds(),
    enabled: editEnabled,
  });

  const detail = detailQuery.data ?? appliance ?? null;
  const ports = [...(detail?.ports ?? [])].sort((a, b) => a.number - b.number);
  const myLinks = detail?.links ?? [];
  const allAppliances = allAppliancesQuery.data ?? [];
  const allInterfaces = interfacesQuery.data ?? [];
  const allHosts = hostsQuery.data ?? [];
  const allBonds = bondsQuery.data ?? [];
  const bondById = new Map(allBonds.map((b) => [b.id, b]));
  const myBonds = allBonds.filter((b) => b.appliance_id === applianceId);
  // "Port 3" / "Port 3 · uplink" — how a member is named in the bond form
  // and in the bond rows below.
  const portMemberLabel = (portId: string) => {
    const p = ports.find((x) => x.id === portId);
    if (!p) return portId;
    return portName(p, appliance?.kind, { withLabel: true });
  };
  // Peer label for the connect-bond picker: "<parent> · <bond name>".
  const bondPeerLabel = (b: Bond) => {
    if (b.appliance_id) {
      const a = allAppliances.find((x) => x.id === b.appliance_id);
      return `${a?.name ?? "appliance"} · ${b.name}`;
    }
    const h = allHosts.find((x) => x.id === b.host_id);
    return `${h?.hostname ?? "host"} · ${b.name}`;
  };
  const togglePort = (id: string) =>
    setSelectedPortIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allLinks = allLinksQuery.data ?? [];

  // port_id -> { applianceName, number, label } across every appliance.
  const portInfoById = new Map<
    string,
    { applianceName: string; number: number; portName: string; label: string | null }
  >();
  for (const a of allAppliances) {
    for (const p of a.ports) {
      portInfoById.set(p.id, {
        portName: portName(p, a.kind),
        applianceName: a.name,
        number: p.number,
        label: p.label ?? null,
      });
    }
  }
  const interfaceById = new Map(allInterfaces.map((i) => [i.id, i]));
  const hostById = new Map(allHosts.map((h) => [h.id, h]));

  // Endpoints already cabled anywhere — used to hide them in the picker. The
  // "cabled once" rule spans appliance_link AND host_link (#74), so an
  // interface cabled host-to-host must also be filtered out here.
  const allHostLinks = hostLinksQuery.data ?? [];
  const connectedInterfaceIds = new Set<string>();
  const connectedPortIds = new Set<string>();
  for (const l of allLinks) {
    if (l.peer_interface_id) connectedInterfaceIds.add(l.peer_interface_id);
    connectedPortIds.add(l.port_id);
    if (l.peer_port_id) connectedPortIds.add(l.peer_port_id);
  }
  for (const hl of allHostLinks) {
    connectedInterfaceIds.add(hl.interface_a_id);
    connectedInterfaceIds.add(hl.interface_b_id);
  }

  // The link (if any) for a given port of THIS appliance, plus the peer.
  const connectionFor = (port: AppliancePort) => {
    const link = myLinks.find(
      (l) => l.port_id === port.id || l.peer_port_id === port.id,
    );
    if (!link) return null;
    // Resolve the OTHER endpoint relative to `port`.
    if (link.port_id === port.id) {
      if (link.peer_interface_id) {
        return { kind: "iface" as const, id: link.peer_interface_id };
      }
      return { kind: "port" as const, id: link.peer_port_id! };
    }
    return { kind: "port" as const, id: link.port_id };
  };

  // ---- Live connection-preview model (reflects cached + just-applied edits) -
  const previewMembers: PreviewMember[] = ports.map((p) => {
    const conn = connectionFor(p);
    let peer: PreviewMember["peer"] = null;
    if (conn?.kind === "iface") {
      const iface = interfaceById.get(conn.id);
      const h = iface ? hostById.get(iface.host_id) : undefined;
      peer = iface
        ? { deviceName: h?.hostname ?? "host", portLabel: iface.name }
        : null;
    } else if (conn?.kind === "port") {
      const info = portInfoById.get(conn.id);
      peer = info
        ? { deviceName: info.applianceName, portLabel: info.portName }
        : null;
    }
    return {
      id: p.id,
      label: portName(p, appliance?.kind),
      bondId: p.bond_id,
      peer,
    };
  });
  const previewBonds: PreviewBond[] = myBonds.map((b) => {
    let peerDeviceName: string | null = null;
    for (const mid of b.member_ids) {
      const m = previewMembers.find((x) => x.id === mid);
      if (m?.peer) {
        peerDeviceName = m.peer.deviceName;
        break;
      }
    }
    return {
      id: b.id,
      name: b.name,
      mode: b.mode,
      memberIds: b.member_ids,
      peerDeviceName,
    };
  });

  const renderConnection = (port: AppliancePort) => {
    const conn = connectionFor(port);
    if (!conn) {
      return (
        <span className="text-default-400/60 italic text-[11px]">
          Not connected
        </span>
      );
    }
    if (conn.kind === "iface") {
      const iface = interfaceById.get(conn.id);
      if (!iface) {
        return (
          <span className="text-default-400 text-[11px]">→ interface</span>
        );
      }
      const host = hostById.get(iface.host_id);
      const net = iface.network_id
        ? networkById.get(iface.network_id)
        : undefined;
      return (
        <span className="inline-flex items-center gap-1.5 text-[11px] text-foreground/80">
          <ArrowRight size={11} className="text-primary shrink-0" />
          <span className="font-mono">
            {host?.hostname ?? "host"} · {iface.name} ({iface.ip ?? "no IP"}
            {net ? ` · ${net.subnet}` : ""})
          </span>
        </span>
      );
    }
    const info = portInfoById.get(conn.id);
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] text-foreground/80">
        <ArrowRight size={11} className="text-primary shrink-0" />
        <span className="font-mono">
          {info ? `${info.applianceName} · ${info.portName}` : "appliance port"}
        </span>
      </span>
    );
  };

  const unlinkMutation = useMutation({
    mutationFn: async (portId: string) => unlinkPort(applianceId, portId),
    onSuccess: () => invalidateWiring(queryClient),
  });

  const bondDeleteMutation = useMutation({
    mutationFn: async (bondId: string) => deleteBond(bondId),
    onSuccess: () => {
      invalidateWiring(queryClient);
      setConfirmDeleteBond(null);
    },
  });

  return (
    <>
      <Modal
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        size="2xl"
      >
        {(close) => (
          <>
            <ModalHeader
              title={isEdit ? "Edit appliance" : "New appliance"}
              context={
                isEdit ? (
                  <>
                    <span className="font-mono">{appliance!.name}</span>
                    {siteNameById.get(appliance!.site_id) && <> · {siteNameById.get(appliance!.site_id)}</>}
                  </>
                ) : (
                  "A router, a switch or an access point at one site"
                )
              }
            />

            <ModalBody className="py-5">
              <form
                id="appliance-form"
                onSubmit={handleSubmit((values) => mutation.mutate(values))}
                className="flex flex-col gap-5"
              >
                <ModalSection title="Identity">
                  {/* Kind. Immutable once created: a read-only chip then. */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className={`${fieldLabel} mb-0`}>Type</span>
                    {isEdit ? (
                      <KindChip kind={appliance!.kind} />
                    ) : (
                      <Controller
                        control={control}
                        name="kind"
                        render={({ field }) => (
                          <Segmented<ApplianceKind>
                            label="Appliance type"
                            value={field.value}
                            onChange={field.onChange}
                            size="sm"
                            options={APPLIANCE_KINDS.map((k) => {
                              const Icon = KIND_META[k].icon;
                              return {
                                id: k,
                                label: KIND_META[k].label,
                                icon: <Icon size={12} aria-hidden />,
                              };
                            })}
                          />
                        )}
                      />
                    )}
                  </div>

                  {/* Name */}
                  <div>
                    <label htmlFor="appliance-name" className={fieldLabel}>
                      Name
                    </label>
                    <Controller
                      control={control}
                      name="name"
                      render={({ field }) => (
                        <TextInput
                          {...field}
                          id="appliance-name"
                          aria-label="Name"
                          isRequired
                          isInvalid={!!errors.name}
                          errorMessage={errors.name?.message}
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck="false"
                        />
                      )}
                    />
                  </div>

                  {/* Model */}
                  <div>
                    <label htmlFor="appliance-model" className={fieldLabel}>
                      Model{" "}
                      <span className={fieldLabelSuffix}>
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="model"
                      render={({ field }) => (
                        <TextInput
                          {...field}
                          id="appliance-model"
                          aria-label="Model"
                          isInvalid={!!errors.model}
                          errorMessage={errors.model?.message}
                        />
                      )}
                    />
                  </div>

                  {/* Description */}
                  <div>
                    <label
                      htmlFor="appliance-description"
                      className={fieldLabel}
                    >
                      Description{" "}
                      <span className={fieldLabelSuffix}>
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="description"
                      render={({ field }) => (
                        <TextAreaInput
                          {...field}
                          id="appliance-description"
                          aria-label="Description"
                          minRows={2}
                        />
                      )}
                    />
                  </div>

                  {/* Site */}
                  <div>
                    <label htmlFor="appliance-site" className={fieldLabel}>
                      Site
                    </label>
                    <Controller
                      control={control}
                      name="site_id"
                      render={({ field }) => (
                        <EntityAutocomplete<Site>
                          id="appliance-site"
                          ariaLabel="Site"
                          isRequired
                          items={sites}
                          value={field.value}
                          onChange={(id) => handleSiteChange(id ?? "")}
                          getKey={(s) => s.id}
                          searchText={(s) => s.name}
                          sortBy={(a, b) =>
                            a.name.localeCompare(b.name, undefined, {
                              sensitivity: "base",
                            })
                          }
                          getTitle={(s) => s.name}
                          placeholder="Select a site"
                          emptyPlaceholder="No sites yet — create one first"
                          isInvalid={!!errors.site_id}
                          errorMessage={errors.site_id?.message}
                        />
                      )}
                    />
                  </div>
                </ModalSection>

                <ModalSection title="Management">
                  {/* Management IP + MAC */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="appliance-ip" className={fieldLabel}>
                        IP{" "}
                        <span className={fieldLabelSuffix}>
                          (optional)
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="management_ip"
                        render={({ field }) => (
                          <TextInput
                            {...field}
                            id="appliance-ip"
                            aria-label="Management IP"
                            isInvalid={!!errors.management_ip}
                            errorMessage={errors.management_ip?.message}
                            inputClassName="font-mono"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
                          />
                        )}
                      />
                    </div>
                    <div>
                      <label htmlFor="appliance-mac" className={fieldLabel}>
                        MAC{" "}
                        <span className={fieldLabelSuffix}>
                          (optional)
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="management_mac"
                        render={({ field }) => (
                          <TextInput
                            {...field}
                            id="appliance-mac"
                            aria-label="Management MAC"
                            isInvalid={!!errors.management_mac}
                            errorMessage={errors.management_mac?.message}
                            inputClassName="font-mono"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
                          />
                        )}
                      />
                    </div>
                  </div>

                  {/* Management network */}
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <label
                        htmlFor="appliance-network"
                        className={`${fieldLabel} mb-0`}
                      >
                        Network{" "}
                        <span className={fieldLabelSuffix}>
                          (optional)
                        </span>
                      </label>
                      <ShowAllSitesToggle
                        isSelected={showAllSites}
                        onValueChange={setShowAllSites}
                      />
                    </div>
                    <Controller
                      control={control}
                      name="management_network_id"
                      render={({ field }) => (
                        <EntityAutocomplete<Network>
                          id="appliance-network"
                          ariaLabel="Management network"
                          items={scopedNetworks}
                          value={field.value}
                          onChange={(id) => field.onChange(id ?? "")}
                          getKey={(n) => n.id}
                          searchText={(n) =>
                            networkSearchText(n, siteNameById.get(n.site_id))
                          }
                          getLabel={networkLabel}
                          inputClassName="font-mono"
                          sortBy={(a, b) =>
                            a.subnet.localeCompare(b.subnet, undefined, {
                              sensitivity: "base",
                            })
                          }
                          getTitle={(n) => (
                            <span className="font-mono">{n.subnet}</span>
                          )}
                          getDescription={(n) =>
                            showAllSites
                              ? siteNameById.get(n.site_id) ?? undefined
                              : undefined
                          }
                          placeholder="No management network"
                          emptyPlaceholder="No networks yet"
                        />
                      )}
                    />
                  </div>
                </ModalSection>

                {/* AP only: Wi-Fi multi-select */}
                {watchedKind === "ap" && (
                  <ModalSection title="Wi-Fi">
                    <div>
                      <label htmlFor="appliance-wifis" className={fieldLabel}>
                        Networks broadcast{" "}
                        <span className={fieldLabelSuffix}>
                          (optional, select one or more)
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="wifi_ids"
                        render={({ field }) => (
                          <EntityMultiPicker<Wifi>
                            id="appliance-wifis"
                            ariaLabel="Wi-Fi networks"
                            items={wifis}
                            selectedIds={field.value}
                            onChange={field.onChange}
                            getKey={(w) => w.id}
                            searchText={(w) => w.ssid}
                            sortBy={(a, b) =>
                              a.ssid.localeCompare(b.ssid, undefined, {
                                sensitivity: "base",
                              })
                            }
                            getTitle={(w) => w.ssid}
                            getDescription={(w) => w.band ?? undefined}
                            renderChip={(w) => w.ssid}
                            placeholder="Add a Wi-Fi…"
                            emptyPlaceholder="No Wi-Fi networks yet"
                          />
                        )}
                      />
                    </div>
                  </ModalSection>
                )}

                {/* Create only: ports come from the layout, next (#177) */}
                {!isEdit && (
                  <div className="flex items-start gap-3 rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] px-4 py-3">
                    <LayoutGrid
                      size={16}
                      className="mt-0.5 shrink-0 text-primary-300"
                      aria-hidden
                    />
                    <p className="text-xs text-default-500 leading-relaxed">
                      <span className="font-medium text-foreground">
                        Ports come next.
                      </span>{" "}
                      Once it is created, its front-panel layout opens: the
                      blocks you draw there become its ports.
                      {watchedKind === "ap" &&
                        " An access point's uplink is built in."}
                    </p>
                  </div>
                )}

                {/* Ports + connections (edit mode) */}
                {isEdit && (
                  <ModalSection
                    title={
                      <>
                        Ports{" "}
                        <span className="font-mono normal-case tracking-normal">
                          {ports.length}
                        </span>
                      </>
                    }
                    right={
                      selectedPortIds.size >= 2 && canWrite ? (
                        <Button
                          variant="ghost"
                          type="button"
                          size="sm"
                          startContent={<Layers size={14} />}
                          className="bg-primary/15 text-primary hover:bg-primary/25 !rounded-full font-medium"
                          onPress={() => setBondCreateOpen(true)}
                        >
                          Bond {selectedPortIds.size} ports
                        </Button>
                      ) : undefined
                    }
                    className="gap-3"
                  >

                    {detailQuery.isLoading ? (
                      <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-4 text-center text-xs text-default-500">
                        Loading ports…
                      </div>
                    ) : ports.length === 0 ? (
                      <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-4 text-center text-xs text-default-500">
                        No ports yet.
                      </div>
                    ) : (
                      <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] divide-y divide-foreground/[0.05] overflow-hidden">
                        {ports.map((port) => {
                          const conn = connectionFor(port);
                          const portBond = port.bond_id
                            ? bondById.get(port.bond_id)
                            : null;
                          return (
                            <div
                              key={port.id}
                              className="px-4 py-3 flex items-start gap-3 hover:bg-foreground/[0.025] transition-colors group"
                            >
                              {/* Select (only unbonded ports can be bonded) */}
                              {canWrite && !portBond && (
                                <input
                                  type="checkbox"
                                  className="mt-1 accent-primary shrink-0"
                                  checked={selectedPortIds.has(port.id)}
                                  onChange={() => togglePort(port.id)}
                                  aria-label={`Select ${portName(port, appliance?.kind)}`}
                                />
                              )}
                              <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                                {/* Row 1: number/label + chips */}
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-mono text-xs font-medium">
                                    {portName(port, appliance?.kind, {
                                      withLabel: true,
                                    })}
                                  </span>
                                  {portBond && (
                                    <span className="inline-flex items-center gap-1 text-[9px] uppercase tracking-wider text-secondary font-medium px-1.5 py-0.5 rounded-full bg-secondary/15 border border-secondary/30">
                                      <Layers size={9} />
                                      {portBond.name} · {portBond.mode}
                                    </span>
                                  )}
                                  {port.role === "uplink" && (
                                    <span className="text-[9px] uppercase tracking-wider text-primary font-medium px-1.5 py-0.5 rounded-full bg-primary/15 border border-primary/30">
                                      uplink
                                    </span>
                                  )}
                                  {port.role === "wan" && (
                                    <span className="text-[9px] uppercase tracking-wider text-warning font-medium px-1.5 py-0.5 rounded-full bg-warning/15 border border-warning/30">
                                      wan
                                    </span>
                                  )}
                                  {port.role === "mgmt" && (
                                    <span className="text-[9px] uppercase tracking-wider text-default-500 font-medium px-1.5 py-0.5 rounded-full bg-foreground/[0.06] border border-foreground/[0.12]">
                                      mgmt
                                    </span>
                                  )}
                                  {(port.speed || port.media) && (
                                    <span className="text-[10px] font-mono text-default-400">
                                      {[port.speed, port.media]
                                        .filter(Boolean)
                                        .join(" · ")}
                                    </span>
                                  )}
                                  {port.poe && (
                                    <span className="text-[9px] uppercase tracking-wider text-warning font-medium px-1.5 py-0.5 rounded-full bg-warning/15 border border-warning/30">
                                      PoE
                                    </span>
                                  )}
                                </div>
                                {/* Row 2: connection */}
                                <div className="pl-0.5">
                                  {renderConnection(port)}
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                {conn ? (
                                  <ReadOnlyTooltip show={!canWrite}>
                                    <Button
                                      variant="ghost"
                                      type="button"
                                      size="sm"
                                      className="rounded-full h-7 px-2 min-w-0 text-default-400 hover:text-danger"
                                      isDisabled={!canWrite}
                                      isLoading={
                                        unlinkMutation.isPending &&
                                        unlinkMutation.variables === port.id
                                      }
                                      onPress={() =>
                                        unlinkMutation.mutate(port.id)
                                      }
                                      startContent={<Unplug size={13} />}
                                    >
                                      <span className="text-[11px]">
                                        Disconnect
                                      </span>
                                    </Button>
                                  </ReadOnlyTooltip>
                                ) : (
                                  <ReadOnlyTooltip show={!canWrite}>
                                    <Button
                                      variant="ghost"
                                      type="button"
                                      size="sm"
                                      className="rounded-full h-7 px-2 min-w-0 text-default-400 hover:text-primary"
                                      isDisabled={!canWrite}
                                      onPress={() => setConnectingPort(port)}
                                      startContent={<Cable size={13} />}
                                    >
                                      <span className="text-[11px]">
                                        Connect
                                      </span>
                                    </Button>
                                  </ReadOnlyTooltip>
                                )}
                                <Button
                                  variant="ghost"
                                  type="button"
                                  isIconOnly
                                  size="sm"
                                  className="rounded-full h-7 w-7 min-w-7 text-default-400 hover:text-foreground"
                                  isDisabled={!canWrite}
                                  onPress={() => setEditingPort(port)}
                                  aria-label={`Edit ${portName(port, appliance?.kind)}`}
                                >
                                  <Pencil size={13} />
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 pl-1 text-[11px] text-default-500">
                      <LayoutGrid size={12} className="text-default-400" aria-hidden />
                      Ports are added and removed from the front-panel layout.
                      {onEditLayout && canWrite && (
                        <button
                          type="button"
                          onClick={onEditLayout}
                          className="font-medium text-primary-300 hover:underline"
                        >
                          Edit layout
                        </button>
                      )}
                    </p>
                  </ModalSection>
                )}

                {/* Bonds (edit mode) */}
                {isEdit && myBonds.length > 0 && (
                  <ModalSection
                    title={
                      <>
                        Bonds{" "}
                        <span className="font-mono normal-case tracking-normal">
                          {myBonds.length}
                        </span>
                      </>
                    }
                    className="gap-3"
                  >
                    <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] divide-y divide-foreground/[0.05] overflow-hidden">
                      {myBonds.map((bond) => (
                        <div
                          key={bond.id}
                          className="px-4 py-3 flex items-center gap-3"
                        >
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-mono font-medium truncate">
                              {bond.name}{" "}
                              <span className="text-secondary">
                                · {bond.mode}
                              </span>
                            </p>
                            <p className="text-[11px] text-default-500 truncate">
                              {bond.member_ids.length} ports
                              {bond.mode === "active-backup" &&
                                bond.member_ids[0] && (
                                  <>
                                    {" · primary "}
                                    <span className="font-mono text-foreground/80">
                                      {portMemberLabel(bond.member_ids[0])}
                                    </span>
                                  </>
                                )}
                            </p>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <ReadOnlyTooltip show={!canWrite}>
                              <Button
                                variant="ghost"
                                type="button"
                                size="sm"
                                className="rounded-full h-7 px-2 min-w-0 text-default-400 hover:text-primary"
                                isDisabled={!canWrite}
                                onPress={() => setConnectingBond(bond)}
                                startContent={<Cable size={13} />}
                              >
                                <span className="text-[11px]">Connect</span>
                              </Button>
                            </ReadOnlyTooltip>
                            <Button
                              variant="ghost"
                              type="button"
                              isIconOnly
                              size="sm"
                              className="rounded-full h-7 w-7 min-w-7 text-default-400 hover:text-foreground"
                              isDisabled={!canWrite}
                              onPress={() => setEditingBond(bond)}
                              aria-label={`Edit bond ${bond.name}`}
                            >
                              <Pencil size={13} />
                            </Button>
                            <Button
                              variant="ghost"
                              type="button"
                              isIconOnly
                              size="sm"
                              className="rounded-full text-danger h-7 w-7 min-w-7"
                              isDisabled={!canWrite}
                              onPress={() => setConfirmDeleteBond(bond)}
                              aria-label={`Remove bond ${bond.name}`}
                            >
                              <Trash2 size={13} />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </ModalSection>
                )}

                {/* Live connection preview (read-only) */}
                {isEdit && (
                  <section className={`${modalSection} gap-3`}>
                    <button
                      type="button"
                      onClick={() => setPreviewOpen((v) => !v)}
                      className={`${eyebrow} -mb-1 flex items-center gap-1.5 self-start hover:text-foreground transition-colors`}
                    >
                      {previewOpen ? (
                        <ChevronDown size={12} />
                      ) : (
                        <ChevronRight size={12} />
                      )}
                      Preview
                    </button>
                    {previewOpen && (
                      <ConnectionPreview
                        focalName={detail?.name ?? appliance?.name ?? ""}
                        focalKind="appliance"
                        members={previewMembers}
                        bonds={previewBonds}
                      />
                    )}
                  </section>
                )}

                <ModalError>
                  {mutation.isError &&
                    formatApiError(mutation.error, {
                      conflict: "An appliance with this name already exists.",
                    })}
                </ModalError>
              </form>
            </ModalBody>

            <ModalFooter>
              <Button variant="outline" onPress={close}>
                Cancel
              </Button>
              <ReadOnlyTooltip show={!canWrite}>
                <Button
                  variant="primary"
                  type="submit"
                  form="appliance-form"
                  isLoading={isSubmitting || mutation.isPending}
                  isDisabled={!canWrite}
                >
                  {isEdit ? "Save changes" : "Create appliance"}
                </Button>
              </ReadOnlyTooltip>
            </ModalFooter>
          </>
        )}
      </Modal>

      <SiteMigrationConfirm
        pending={siteGuard.pending}
        onConfirm={siteGuard.confirm}
        onClose={siteGuard.cancel}
      />

      {/* Port edit. No add, no delete: the layout owns which ports exist. */}
      {isEdit && appliance && (
        <AppliancePortFormModal
          isOpen={!!editingPort}
          onClose={() => setEditingPort(null)}
          applianceId={appliance.id}
          applianceName={appliance.name}
          applianceKind={appliance.kind}
          port={editingPort}
        />
      )}

      {/* Connect a port to a host interface or another appliance port */}
      {isEdit && appliance && (
        <ConnectPortModal
          isOpen={!!connectingPort}
          onClose={() => setConnectingPort(null)}
          applianceId={appliance.id}
          port={connectingPort}
          interfaces={allInterfaces}
          hosts={allHosts}
          networks={networks}
          appliances={allAppliances}
          connectedInterfaceIds={connectedInterfaceIds}
          connectedPortIds={connectedPortIds}
        />
      )}

      {/* Create a bond from the selected ports */}
      {isEdit && appliance && (
        <BondFormModal
          isOpen={bondCreateOpen}
          onClose={() => setBondCreateOpen(false)}
          parent={{ appliance_id: appliance.id }}
          members={[...selectedPortIds].map((id) => ({
            id,
            label: portMemberLabel(id),
          }))}
          onDone={() => setSelectedPortIds(new Set())}
        />
      )}

      {/* Edit an existing bond (name / mode / member order) */}
      <BondFormModal
        isOpen={!!editingBond}
        onClose={() => setEditingBond(null)}
        bond={editingBond}
        members={editingBond?.member_ids.map((id) => ({
          id,
          label: portMemberLabel(id),
        }))}
      />

      {/* Connect this bond to a peer bond */}
      <ConnectBondModal
        isOpen={!!connectingBond}
        onClose={() => setConnectingBond(null)}
        bond={connectingBond}
        peers={allBonds.filter((b) => b.id !== connectingBond?.id)}
        peerLabel={bondPeerLabel}
      />

      <ConfirmDialog
        isOpen={!!confirmDeleteBond}
        onClose={() => setConfirmDeleteBond(null)}
        onConfirm={() => {
          if (confirmDeleteBond) bondDeleteMutation.mutate(confirmDeleteBond.id);
        }}
        title={
          confirmDeleteBond
            ? <>Remove bond <span className="font-mono">{confirmDeleteBond.name}</span>?</>
            : "Remove bond?"
        }
        description={
          <>
            The bond is removed and its ports are ungrouped. Any cables on those
            ports are kept.
          </>
        }
        confirmLabel="Remove bond"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={bondDeleteMutation.isPending}
      />
    </>
  );
}
