import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Trans, useTranslation } from "react-i18next";
import { Link, useMatch } from "react-router-dom";
import { useForm, Controller } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Cable,
  EthernetPort,
  ChevronDown,
  ChevronRight,
  Cpu,
  HardDrive,
  Layers,
  Pencil,
  Plus,
  Trash2,
  ExternalLink,
  Unplug,
  Wifi as WifiIcon,
  Server,
} from "lucide-react";

import {
  Addressing,
  ApplianceKind,
  Bond,
  Cluster,
  Host,
  HostCreate,
  HOST_ROLES,
  HostKind,
  HostRole,
  Interface,
  InterfaceCreate,
  Label,
  Network,
  hasOwnIp,
} from "@/api/schemas";
import {
  createHost,
  getHostOverview,
  listHosts,
  updateHost,
} from "@/api/endpoints/hosts";
import {
  createInterface,
  deleteInterface,
  listInterfaces,
  setHostInterfaceOrder,
  updateInterface,
} from "@/api/endpoints/interfaces";
import {
  listAppliances,
  listApplianceLinks,
  unlinkPort,
} from "@/api/endpoints/appliances";
import {
  detachBridge,
  listHostLinks,
  listInterfaceBridges,
  unlinkInterface,
} from "@/api/endpoints/hostLinks";
import { SubnetPlace } from "@/components/common/SubnetPlace";
import { listBonds, deleteBond } from "@/api/endpoints/bonds";
import { listNetworks, getNextIp } from "@/api/endpoints/networks";
import { listWifis } from "@/api/endpoints/wifis";
import { listSites } from "@/api/endpoints/sites";
import { ApiError, apiFieldError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { LinesGoNote } from "@/components/common/LinesGoNote";
import { IpHint } from "@/components/networks/IpHint";
import { FoundLine, foundLink } from "@/components/scan/FoundLine";
import { Chip } from "@/components/common/Chip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { ReorderControls, moveItem, useDragReorder } from "@/components/common/Reorder";
import { airPortIds } from "@/lib/appliances";
import { interfaceLabel, wifiConnection } from "@/lib/interfaces";
import { Segmented } from "@/components/common/Segmented";
import { useSiteAccess } from "@/auth/siteAccess";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import {
  SelectInput,
  SelectItem,
  TextAreaInput,
  TextInput,
  ToggleSwitch,
  fieldLabel,
  fieldLabelSuffix,
} from "@/components/ui/fields";
import { ROLE_META, roleHint } from "@/lib/hostRoles";
import { SshOptionsField } from "@/components/hosts/SshOptionsField";
import {
  Modal,
  ModalBody,
  ModalColumns,
  ModalError,
  ModalFooter,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";
import { PortTypeFields, type PortTypeValue } from "@/components/interfaces/PortTypeFields";
import { InterfaceFormModal } from "@/components/interfaces/InterfaceFormModal";
import { useSubnetCreate } from "@/components/networks/SubnetPicker";
import { BondFormModal } from "@/components/bonds/BondFormModal";
import { ConnectBondModal } from "@/components/bonds/ConnectBondModal";
import { ConnectInterfaceModal } from "@/components/bonds/ConnectInterfaceModal";
import { invalidateWiring } from "@/components/bonds/wiring";
import { portName, rankUnnumbered } from "@/lib/ports";
import { PortTypeSpeed } from "@/components/common/PortType";
import { HostConnections } from "@/components/hosts/HostConnections";
import { ApplianceKindIcon } from "@/components/appliances/parts";
import { endHidden, hasSocket, takesConnection } from "@/lib/hostConnections";
import { hides } from "@/lib/hidden";
import { HiddenEnd } from "@/components/common/HiddenEnd";
import { useVmBridges } from "@/lib/useVmBridges";
import { isMeshNetwork, networkDetail, networkOrder, networkSearchText } from "@/lib/networks";
import { useNetworkPlace } from "@/lib/useNetworkPlace";
import { useSubnetLabel } from "@/lib/useSubnetLabel";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";
import { PlacementFields } from "@/components/common/PlacementFields";
import { clusterNodes } from "@/lib/placement";
import { labelColor } from "@/lib/labelColor";
import type { FoundDevice } from "@/lib/scanFinds";
import { ClusterFormModal } from "@/components/clusters/ClusterFormModal";
import { LabelFormModal } from "@/components/labels/LabelFormModal";
import {
  SiteMigrationConfirm,
  useSiteScopeGuard,
} from "@/lib/siteScope";
import { locale } from "@/i18n";
import { cn } from "@/lib/utils";

interface HostFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The host to edit (null/omitted = create). Pass a SNAPSHOT taken when
   *  the editor opens — a state value that keeps its identity while the
   *  modal is open — never a live query's `data`: `InterfaceFormModal` and
   *  `LabelFormModal` run inside this editor and invalidate `["hosts"]`, and
   *  a refetched object would re-fire the `reset(fromHost(host))` effect and
   *  wipe the user's unsaved edits. */
  host?: Host | null;
  labels: Label[];
  clusters: Cluster[];
  /** Create mode only: seed the first staged interface with this network
   *  and address ("Add host here" from a network's next-free card or its
   *  address map). `addressing` omitted is "static". */
  initialInterface?: { network_id: string; ip: string | null; addressing?: Addressing } | null;
  /** Create mode only: the site the page is filtered to. Its networks lead
   *  the interface pickers (#191). */
  preferredSiteId?: string | null;
  /** Create mode only: the device a scan found (#595), filled in and named
   *  above the fields. State of the page's, like `initialInterface`. */
  found?: FoundDevice | null;
  /** It is an appliance instead: with what was typed as the hostname. */
  onAppliance?: (hostname: string) => void;
  /** It belongs to a device already recorded. */
  onExisting?: () => void;
  /** Saved, right before `onClose`. */
  onSaved?: () => void;
}

interface FormValues {
  hostname: string;
  description: string;
  label_ids: string[];
  kind: HostKind;
  role: HostRole | null; // null = not set (#211)
  ssh_options: string; // "" = none (#618)
  cluster_id: string; // "" means "no cluster"
  parent_host_id: string; // PRIMARY node ("" = none); always within parent_host_ids
  parent_host_ids: string[]; // eligible HA placement set (#69)
}

// An interface staged locally while CREATING a host. It has no real id yet
// (the host doesn't exist), so we track it by a client-side `tmpId` and
// persist the batch right after the host is created.
type StagedIface = {
  tmpId: string;
  name: string;
  // null = no IP. What that ABSENCE means is `addressing` (#134): an address
  // handed out by DHCP, or no address at all.
  ip: string | null;
  mac: string | null;
  // null = not on any network (in which case there is no IP either).
  network_id: string | null;
  tagged: boolean;
  addressing: Addressing;
  /** Filled in from what a scan saw (#595). */
  found?: FoundDevice;
} & PortTypeValue;

/** Same modes as the full interface modal, and the same second choice on
 *  DHCP (#607), compact labels. */
const STAGED_ADDRESSING = ["static", "dhcp", "none"] as const;
const STAGED_LEASES = ["dhcp", "reserved"] as const;


/** A connection the editor is about to remove, once confirmed. `target`
 *  names the far end for the dialog (`sw-core · Port 5`). */
type Unplugging = {
  what: "cable" | "hostlink" | "wifi" | "unbridge" | "detach";
  iface: Interface;
  target: string;
  bridgeInterfaceId?: string;
};

const emptyForm = (): FormValues => ({
  hostname: "",
  description: "",
  label_ids: [],
  kind: "physical",
  role: null,
  ssh_options: "",
  cluster_id: "",
  parent_host_id: "",
  parent_host_ids: [],
});

const fromHost = (h: Host): FormValues => ({
  hostname: h.hostname,
  description: h.description ?? "",
  label_ids: h.label_ids ?? [],
  kind: h.kind ?? "physical",
  role: h.role ?? null,
  ssh_options: h.ssh_options ?? "",
  cluster_id: h.cluster_id ?? "",
  parent_host_id: h.parent_host_id ?? "",
  parent_host_ids: h.parent_host_ids ?? [],
});

function buildPayload(values: FormValues): HostCreate {
  // Parent nodes are only valid for VMs. If the user flipped a VM back to
  // physical, drop the set and primary so we don't send an inconsistent
  // payload.
  const isVm = values.kind === "virtual";
  return {
    hostname: values.hostname.trim(),
    description: values.description.trim() || null,
    label_ids: values.label_ids,
    kind: values.kind,
    role: values.role,
    // As typed: an error names the line.
    ssh_options: values.ssh_options.trim() ? values.ssh_options : null,
    cluster_id: values.cluster_id || null,
    parent_host_ids: isVm ? values.parent_host_ids : [],
    parent_host_id: isVm ? values.parent_host_id || null : null,
  };
}

// A counter, not crypto.randomUUID(): browsers expose that one only over HTTPS
// or on localhost, and the app is also used over plain http on a LAN.
let lastTmpId = 0;

function blankStaged(): StagedIface {
  return {
    tmpId: `staged-${++lastTmpId}`,
    name: "",
    ip: null,
    mac: null,
    network_id: null,
    tagged: false,
    addressing: "static",
    media: "",
    speed: "",
  };
}

const stagedPayload = (s: StagedIface, hostId: string, physical: boolean): InterfaceCreate => ({
  name: s.name.trim() || null,
  // No network ⇒ no IP, and only a static or reserved interface has one at all
  // (mirrors the staging contract).
  ip: hasOwnIp(s.addressing) && s.network_id ? s.ip?.trim() || null : null,
  mac: s.mac?.trim() || null,
  network_id: s.network_id,
  tagged: s.tagged,
  addressing: s.addressing,
  // A physical port's (#726): dropped if the host was switched to a VM.
  media: (physical && s.media) || null,
  speed: (physical && s.speed) || null,
  host_id: hostId,
});

// A staged interface counts as "real" (worth persisting) once it has any
// content. Pre-added blank rows the user never touched are dropped on save.
// The port's type and speed count on a physical host only: a VM's has none.
const stagedHasContent = (s: StagedIface, physical: boolean) =>
  !!(s.name.trim() || s.network_id || s.ip || s.mac || (physical && (s.media || s.speed)));

/** A DHCP reservation is its address (#607): the API refuses one without. */
const stagedLacksIp = (s: StagedIface) =>
  s.addressing === "reserved" && !(s.network_id && s.ip?.trim());

/** One choice out of a few as a row of equal buttons. */
function InlineChoice<T extends string>({
  label,
  options,
  value,
  onChange,
  isDisabled,
}: {
  label: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  isDisabled: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={o.id === value}
          disabled={isDisabled}
          onClick={() => onChange(o.id)}
          className={
            "rounded-lg border px-2 py-1.5 text-center text-[11px] transition-colors " +
            (o.id === value
              ? "border-primary/50 bg-primary/10 text-foreground"
              : "border-foreground/[0.08] bg-foreground/[0.02] text-default-500 hover:text-foreground hover:bg-foreground/[0.04]")
          }
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Inline editor for ONE staged interface during host creation. Replaces the
 * old modal-on-modal flow: the row is edited in place, and selecting a network
 * fetches the next free IP (auto-filled when the IP is still empty, otherwise
 * offered as a one-click "next free" hint).
 */
function InlineInterfaceRow({
  row,
  index,
  networkItems,
  preferredSiteId,
  placeOf,
  create,
  canWrite,
  physical,
  onChange,
  onRemove,
}: {
  row: StagedIface;
  index: number;
  networkItems: Network[];
  preferredSiteId: string | null;
  /** A network's place for the picker: its site, or `mesh · <overlay>`. */
  placeOf: (n: Network) => string | undefined;
  create: ReturnType<typeof useSubnetCreate>;
  canWrite: boolean;
  /** The host is a machine with network ports of its own, not a VM. */
  physical: boolean;
  onChange: (patch: Partial<StagedIface>) => void;
  onRemove: () => void;
}) {
  const subnetLabel = useSubnetLabel();
  const { t } = useTranslation("hosts");
  const [suggestedIp, setSuggestedIp] = useState<string | null>(null);
  const [networkFull, setNetworkFull] = useState(false);
  const n = index + 1;

  // As in the interface form: the last address typed on this network comes
  // back for a reservation, one the form filled in doesn't (#607).
  const typedIp = useRef<string | null>(null);
  const suggested = useRef(new Set<string>());
  // Where the scan saw it, offered while the row is on that network (#595).
  const seenAt = row.found && row.found.network_id === row.network_id ? row.found.seenAt : null;

  const nextIp = useMutation({
    meta: { errorToast: false }, // its 409 IS the "network full" hint (#287)
    mutationFn: (networkId: string) => getNextIp(networkId),
    onSuccess: (res) => {
      // Switched to another mode while it was asked: not its address.
      if (row.addressing !== "static") return;
      setNetworkFull(false);
      setSuggestedIp(res.ip);
      suggested.current.add(res.ip);
      if (!row.ip) onChange({ ip: res.ip });
    },
    onError: (err) => {
      if (row.addressing !== "static") return;
      if (err instanceof ApiError && err.status === 409) {
        setNetworkFull(true);
        setSuggestedIp(null);
      }
    },
  });

  const pickNetwork = (id: string | null) => {
    const nid = id ?? "";
    // A reservation's address belongs to the network it was made on.
    onChange({ network_id: nid || null, ip: nid && row.addressing !== "reserved" ? row.ip : null });
    setNetworkFull(false);
    setSuggestedIp(null);
    typedIp.current = null;
    if (nid && row.addressing === "static") nextIp.mutate(nid);
  };

  const changeAddressing = (next: Addressing) => {
    const ip = row.ip?.trim() || null;
    if (hasOwnIp(row.addressing) && ip && !suggested.current.has(ip)) typedIp.current = ip;
    const kept = typedIp.current ?? seenAt;
    if (next === "static") {
      onChange({ addressing: next, ...(seenAt && !ip ? { ip: kept } : {}) });
      if (row.network_id) nextIp.mutate(row.network_id);
      return;
    }
    onChange({ addressing: next, ip: next === "reserved" ? kept : null });
    setNetworkFull(false);
    setSuggestedIp(null);
  };

  return (
    <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-3 space-y-3">
      <div className="flex items-center gap-2">
        <TextInput
          value={row.name}
          onChange={(e) => onChange({ name: e.target.value })}
          isDisabled={!canWrite}
          placeholder={t("hostForm.inline.namePlaceholder")}
          aria-label={t("hostForm.inline.nameAria", { n })}
          size="sm"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck="false"
        />
        <Button
          type="button"
          variant="ghost"
          isIconOnly
          size="sm"
          className="h-8 w-8 min-w-8 shrink-0 text-danger rounded-full"
          isDisabled={!canWrite}
          onPress={onRemove}
          aria-label={t("hostForm.inline.removeAria", { n })}
        >
          <Trash2 size={14} />
        </Button>
      </div>

      <EntityAutocomplete<Network>
        ariaLabel={t("hostForm.inline.networkAria", { n })}
        items={networkItems}
        value={row.network_id}
        onChange={pickNetwork}
        onCreateNew={create.createNew((net) => pickNetwork(net.id))}
        createLabel={create.createLabel}
        getKey={(n) => n.id}
        searchText={(n) => networkSearchText(n, placeOf(n))}
        getLabel={subnetLabel}
        inputClassName="font-mono"
        sortBy={networkOrder(preferredSiteId)}
        getTitle={(n) => <span className="font-mono">{n.subnet}</span>}
        getDescription={(n) => networkDetail(n, placeOf(n))}
        placeholder={t("form.noNetwork")}
        emptyPlaceholder={t("hostForm.inline.noNetworks")}
        isDisabled={!canWrite}
      />

      <InlineChoice
        label={t("hostForm.inline.addressingAria", { n })}
        options={STAGED_ADDRESSING.map((m) => ({ id: m, label: t(`ifaceForm.addressing.${m}.label`) }))}
        value={row.addressing === "reserved" ? "dhcp" : row.addressing}
        onChange={(m) => {
          if (m === "dhcp" && row.addressing === "reserved") return;
          changeAddressing(m);
        }}
        isDisabled={!canWrite}
      />

      {(row.addressing === "dhcp" || row.addressing === "reserved") && (
        <div>
          <InlineChoice
            label={t("hostForm.inline.leaseAria", { n })}
            options={STAGED_LEASES.map((l) => ({ id: l, label: t(`ifaceForm.lease.${l}.label`) }))}
            value={row.addressing}
            onChange={changeAddressing}
            isDisabled={!canWrite}
          />
          <p className="text-[11px] text-default-500 mt-1.5 pl-1">
            {t(`ifaceForm.lease.${row.addressing}.hint`)}
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div>
          <TextInput
            value={row.ip ?? ""}
            onChange={(e) => onChange({ ip: e.target.value || null })}
            isDisabled={
              !canWrite || !row.network_id || !hasOwnIp(row.addressing)
            }
            placeholder={
              row.addressing === "dhcp"
                ? t("ifaceForm.assignedByDhcp")
                : row.addressing === "none"
                  ? t("ifaceForm.addressing.none.label")
                  : row.network_id
                    ? t("form.ipLabel")
                    : t("form.selectNetworkFirst")
            }
            aria-label={t("hostForm.inline.ipAria", { n })}
            size="sm"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck="false"
          />
          {networkFull && (
            <p className="text-[11px] text-warning mt-1 pl-1">
              {t("form.networkFull")}
            </p>
          )}
          {/* A new host's rows: nothing of theirs is saved yet, no `self`. */}
          {hasOwnIp(row.addressing) && row.ip && (
            <IpHint
              ip={row.ip}
              network={networkItems.find((n) => n.id === row.network_id)}
              role="interface"
              self={{ reserved: row.addressing === "reserved" }}
              seenAt={seenAt}
            />
          )}
          {!networkFull &&
            suggestedIp &&
            row.addressing === "static" &&
            row.ip !== suggestedIp && (
            <button
              type="button"
              onClick={() => onChange({ ip: suggestedIp })}
              className="text-[11px] text-link hover:underline mt-1 pl-1 transition-colors"
            >
              {t("hostForm.inline.nextFree", { ip: suggestedIp })}
            </button>
          )}
        </div>
        <TextInput
          value={row.mac ?? ""}
          onChange={(e) => onChange({ mac: e.target.value || null })}
          isDisabled={!canWrite}
          placeholder={t("hostForm.inline.macPlaceholder")}
          aria-label={t("hostForm.inline.macAria", { n })}
          size="sm"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck="false"
        />
      </div>

      {physical && (
        <PortTypeFields
          inline
          media={row.media}
          speed={row.speed}
          onChange={onChange}
          isDisabled={!canWrite}
          ariaPrefix={t("hostForm.inline.rowAria", { n })}
        />
      )}

      <div className="flex items-center justify-between gap-3 px-1">
        <div className="leading-tight">
          <span className="text-xs font-medium">{t("ifaceCells.tagged")}</span>
          <span className="text-[11px] text-default-500 ml-2">
            {t("hostForm.inline.taggedHint")}
          </span>
        </div>
        <ToggleSwitch
          size="sm"
          isSelected={row.tagged}
          onValueChange={(v) => onChange({ tagged: v })}
          isDisabled={!canWrite}
          aria-label={t("hostForm.inline.taggedAria", { n })}
        />
      </div>
    </div>
  );
}

// The error line is below the interfaces, off screen on a long form: brought
// into view when it appears.
const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

export function HostFormModal({
  isOpen,
  onClose,
  host,
  labels,
  clusters,
  initialInterface = null,
  preferredSiteId = null,
  found = null,
  onAppliance,
  onExisting,
  onSaved,
}: HostFormModalProps) {
  const { t } = useTranslation(["hosts", "common", "scan"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const { canWriteAll } = useSiteAccess();
  const isEdit = !!host;
  // Already on this host's page: no way "out" to offer.
  const onHostPage = useMatch("/hosts/:hostId")?.params.hostId === host?.id;

  const {
    control,
    handleSubmit,
    reset,
    watch,
    setValue,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ defaultValues: emptyForm() });

  // Inline-created clusters/labels, merged into the picker lists so a freshly
  // created entity is selectable immediately (before the refetch propagates a
  // new prop from the parent page).
  const [clusterModalOpen, setClusterModalOpen] = useState(false);
  // The cluster of physical nodes just picked for a VM, recorded as where it
  // runs instead: said under the field.
  const [placedOn, setPlacedOn] = useState<string | null>(null);
  const [labelModalOpen, setLabelModalOpen] = useState(false);
  const [localClusters, setLocalClusters] = useState<Cluster[]>([]);
  const [localLabels, setLocalLabels] = useState<Label[]>([]);
  const allClusters = useMemo(() => {
    const byId = new Map(clusters.map((c) => [c.id, c]));
    for (const c of localClusters) if (!byId.has(c.id)) byId.set(c.id, c);
    return Array.from(byId.values());
  }, [clusters, localClusters]);
  const allLabels = useMemo(() => {
    const byId = new Map(labels.map((l) => [l.id, l]));
    for (const l of localLabels) if (!byId.has(l.id)) byId.set(l.id, l);
    return Array.from(byId.values());
  }, [labels, localLabels]);

  // Track the live value of `kind` so we can show/hide the parent host
  // picker. Parent host is only meaningful for VMs.
  const watchedKind = watch("kind");
  const watchedParentIds = watch("parent_host_ids");
  const watchedPrimary = watch("parent_host_id");

  // Interface sub-modal state (edit mode; create mode edits rows inline).
  const [ifaceModalOpen, setIfaceModalOpen] = useState(false);
  const [editingIface, setEditingIface] = useState<Interface | null>(null);
  const [confirmDeleteIface, setConfirmDeleteIface] = useState<Interface | null>(
    null
  );
  // Interfaces staged during host creation (persisted after createHost).
  const [staged, setStaged] = useState<StagedIface[]>([]);
  // What a create that failed halfway already saved (#551): the host, and its
  // interfaces by `tmpId`, each as it was sent. The next Save completes it.
  const created = useRef<{ host: Host; ifaces: Map<string, { id: string | null; sent: string }> } | null>(null);
  // The host is saved but not all of its interfaces: said in the form.
  const [stagedError, setStagedError] = useState<string | null>(null);

  const updateStaged = (tmpId: string, patch: Partial<StagedIface>) =>
    setStaged((prev) =>
      prev.map((s) => (s.tmpId === tmpId ? { ...s, ...patch } : s))
    );
  const removeStaged = (tmpId: string) =>
    setStaged((prev) => prev.filter((s) => s.tmpId !== tmpId));

  // Wiring / bond state (edit mode).
  const [connectingInterfaceId, setConnectingInterfaceId] = useState<
    string | null
  >(null);
  const [selectedIfaceIds, setSelectedIfaceIds] = useState<Set<string>>(
    new Set(),
  );
  const [bondCreateOpen, setBondCreateOpen] = useState(false);
  const [editingBond, setEditingBond] = useState<Bond | null>(null);
  const [connectingBond, setConnectingBond] = useState<Bond | null>(null);
  const [confirmDeleteBond, setConfirmDeleteBond] = useState<Bond | null>(null);
  const [unplugging, setUnplugging] = useState<Unplugging | null>(null);
  const [previewOpen, setPreviewOpen] = useState(true);

  const toggleIface = (id: string) =>
    setSelectedIfaceIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const vmBridges = useVmBridges();
  // Persisted interfaces are only relevant when editing an existing host.
  const interfacesQuery = useQuery({
    queryKey: ["interfaces"],
    queryFn: listInterfaces,
    enabled: isEdit && isOpen,
  });
  // Networks are needed in BOTH modes now — the create flow stages interfaces
  // too, and each interface picks a network.
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
    enabled: isOpen,
  });
  // The Internet lines on the interfaces (#597), for the dialogs that take one
  // away: only the host overview carries them. Read again each time one opens,
  // never a copy from before: it names what is about to go.
  const linesQuery = useQuery({
    queryKey: ["hosts", "overview", host?.id],
    queryFn: () => getHostOverview(host!.id),
    enabled: isEdit && isOpen && (!!confirmDeleteIface || !!confirmDeleteBond),
    staleTime: 0,
  });
  // What the host is connected to, as its own page draws it, and which of its
  // interfaces are on an Internet line of their own.
  const { data: previewRow } = useQuery({
    queryKey: ["hosts", "overview", host?.id],
    queryFn: () => getHostOverview(host!.id),
    enabled: isEdit && isOpen,
  });
  const lineOf = (ifaceId: string | null | undefined) =>
    linesQuery.data?.interfaces.find((i) => i.id === ifaceId)?.uplink ?? null;
  // Site names enrich the inline interface network picker's option rows.
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
    enabled: isOpen,
  });
  // We need the full host list to populate the placement picker with
  // PHYSICAL hosts only. Loaded whenever the modal is open (regardless of
  // create/edit) because the picker is relevant both when creating a new VM
  // and editing an existing one.
  const hostsQuery = useQuery({
    queryKey: ["hosts"],
    queryFn: listHosts,
    enabled: isOpen,
  });


  // Wiring data (edit mode only): appliances + links to resolve/disconnect
  // an interface's cable, and bonds to group interfaces host-side.
  const appliancesQuery = useQuery({
    queryKey: ["appliances"],
    queryFn: listAppliances,
    enabled: isEdit && isOpen,
  });
  // SSIDs, for an interface on a Wi-Fi (#204).
  const wifisQuery = useQuery({
    queryKey: ["wifis"],
    queryFn: listWifis,
    enabled: isEdit && isOpen,
  });
  const linksQuery = useQuery({
    queryKey: ["appliance-links"],
    queryFn: listApplianceLinks,
    enabled: isEdit && isOpen,
  });
  const bondsQuery = useQuery({
    queryKey: ["bonds"],
    queryFn: () => listBonds(),
    enabled: isEdit && isOpen,
  });
  // Virtual wiring (#75): a VM interface's bridge attachments on parent nodes.
  const interfaceBridgesQuery = useQuery({
    queryKey: ["interface-bridges"],
    queryFn: listInterfaceBridges,
    enabled: isEdit && isOpen,
  });
  // Host-to-host cables (#74) — for the connect modal's cabled-once filtering.
  const hostLinksQuery = useQuery({
    queryKey: ["host-links"],
    queryFn: listHostLinks,
    enabled: isEdit && isOpen,
  });

  const allInterfaces = interfacesQuery.data ?? [];
  const networks = networksQuery.data ?? [];
  const networksById = new Map(networks.map((n) => [n.id, n]));
  // What an interface is called on screen when it has no name (#201).
  const labelOf = (i: Pick<Interface, "name" | "mac" | "network_id">) =>
    interfaceLabel(i, i.network_id ? networksById.get(i.network_id) : null);
  const placeOf = useNetworkPlace();
  // Where a network created from here starts: the site its interfaces are at.
  const siteOf = (rows: { network_id?: string | null }[]) =>
    rows.map((r) => (r.network_id ? networksById.get(r.network_id)?.site_id : null)).find(Boolean) ?? null;
  const homeSiteId = siteOf(isEdit ? allInterfaces : staged) ?? preferredSiteId;
  const create = useSubnetCreate({ siteId: homeSiteId, anySite: true });
  const siteNameById = new Map(
    (sitesQuery.data ?? []).map((s) => [s.id, s.name])
  );
  const appliances = appliancesQuery.data ?? [];
  const allLinks = linksQuery.data ?? [];
  const allBonds = bondsQuery.data ?? [];
  const bondById = new Map(allBonds.map((b) => [b.id, b]));
  const allHosts = hostsQuery.data ?? [];
  // A VM is not a member of a cluster of physical machines: picking one says
  // it runs on any of them, the current one unknown unless it was one (#133).
  function placeOnNodes(kind: HostKind, clusterId: string, keep: string) {
    // Not itself: a physical member just switched to a VM.
    const others = allHosts.filter((h) => h.id !== host?.id);
    const nodes = kind === "virtual" && clusterId ? clusterNodes(clusterId, others) : null;
    if (!nodes) return;
    const primary = getValues("parent_host_id");
    setValue("cluster_id", keep, { shouldDirty: true });
    setValue("parent_host_ids", nodes, { shouldDirty: true });
    setValue("parent_host_id", nodes.includes(primary) ? primary : "", { shouldDirty: true });
    setPlacedOn(allClusters.find((c) => c.id === clusterId)?.name ?? null);
  }
  const hostsById = new Map(allHosts.map((h) => [h.id, h]));
  const ifaceById = new Map(allInterfaces.map((i) => [i.id, i]));
  // vm interface id -> its bridge attachments (one per parent node).
  const bridgesByVmIface = new Map<string, string[]>();
  for (const b of interfaceBridgesQuery.data ?? []) {
    const arr = bridgesByVmIface.get(b.vm_interface_id) ?? [];
    arr.push(b.bridge_interface_id);
    bridgesByVmIface.set(b.vm_interface_id, arr);
  }
  const myBonds = host
    ? allBonds.filter((b) => b.host_id === host.id)
    : [];

  const hostInterfaces = host
    ? allInterfaces.filter((i) => i.host_id === host.id)
    : [];

  // The order the user is arranging (#199), local until Save. Seeded once per
  // opening from the server's order; an interface added meanwhile (the
  // sub-modal saves at once) joins at the end, a deleted one drops out.
  const [ifaceOrder, setIfaceOrder] = useState<string[] | null>(null);
  const serverOrder = hostInterfaces.map((i) => i.id);
  useEffect(() => {
    if (isOpen && isEdit && ifaceOrder === null && interfacesQuery.isSuccess) setIfaceOrder(serverOrder);
  }, [isOpen, isEdit, ifaceOrder, interfacesQuery.isSuccess]); // eslint-disable-line react-hooks/exhaustive-deps
  const orderedIds = ifaceOrder
    ? [...ifaceOrder.filter((id) => serverOrder.includes(id)), ...serverOrder.filter((id) => !ifaceOrder.includes(id))]
    : serverOrder;
  const orderChanged = orderedIds.join() !== serverOrder.join();
  const moveIface = (from: number, to: number) => setIfaceOrder(moveItem(orderedIds, from, to));
  const ifaceDrag = useDragReorder(orderedIds, moveIface);

  // Network pickers in this form are NOT scoped to the host's site (#138).
  // The site was derived from the interfaces already on a network, the picker
  // was filtered to it silently, and the only thing on screen was the escape
  // hatch — a "Show all sites" switch that appeared out of nowhere. Every
  // network is offered now; `siteGuard` catches a genuinely cross-site choice,
  // and only then.
  const siteGuard = useSiteScopeGuard();

  // Picking a staged interface's network on a site different from the one the
  // host's other staged interfaces already sit on "moves" the host: confirm,
  // then detach those other interfaces from their (now cross-site) networks.
  // A mesh VPN's range (#343) is on no site: picking it moves nothing, and an
  // interface already on it is neither a vote for a site nor detached.
  const onSiteNetwork = (s: StagedIface) => {
    const net = s.network_id ? networksById.get(s.network_id) : undefined;
    return !!net && !isMeshNetwork(net);
  };
  const handleStagedChange = (tmpId: string, patch: Partial<StagedIface>) => {
    const newNet = patch.network_id ? networksById.get(patch.network_id) : undefined;
    if (newNet && newNet.site_id && !isMeshNetwork(newNet)) {
      const others = staged.filter((s) => s.tmpId !== tmpId && onSiteNetwork(s));
      const otherSites = new Set(
        others
          .map((s) => networksById.get(s.network_id as string)?.site_id)
          .filter((x): x is string => !!x)
      );
      const otherSiteId = otherSites.size === 1 ? [...otherSites][0] : null;
      if (otherSiteId && newNet.site_id !== otherSiteId) {
        siteGuard.request({
          siteName: siteNameById.get(newNet.site_id),
          lostItems: [
            t("hostForm.siteMoveLost", { count: others.length }),
          ],
          apply: () =>
            setStaged((prev) =>
              prev.map((s) => {
                if (s.tmpId === tmpId) return { ...s, ...patch };
                return onSiteNetwork(s)
                  ? { ...s, network_id: null, ip: null }
                  : s;
              })
            ),
        });
        return;
      }
    }
    updateStaged(tmpId, patch);
  };

  // port id -> { applianceName, number } and appliance id, for connection
  // display + finding which appliance owns a cabled port (to disconnect).
  const portInfo = new Map<
    string,
    {
      applianceName: string;
      applianceKind: ApplianceKind;
      number: number;
      portName: string;
      applianceId: string;
    }
  >();
  for (const a of appliances) {
    for (const p of rankUnnumbered(a.ports, a.kind)) {
      portInfo.set(p.id, {
        portName: portName(p, a.kind),
        applianceName: a.name,
        applianceKind: a.kind,
        number: p.number,
        applianceId: a.id,
      });
    }
  }
  const connectedPortIds = new Set<string>(airPortIds(appliances));
  for (const l of allLinks) {
    if (l.port_id) connectedPortIds.add(l.port_id);
    if (l.peer_port_id) connectedPortIds.add(l.peer_port_id);
  }
  // interface id -> the link that cables it (peer_interface_id), if any.
  const linkByInterface = new Map(
    allLinks
      .filter((l) => l.peer_interface_id)
      .map((l) => [l.peer_interface_id as string, l]),
  );
  // Interfaces already cabled point-to-point (appliance peer OR host link) —
  // the cabled-once set the connect modal uses for host-to-host mode.
  const allHostLinks = hostLinksQuery.data ?? [];
  const connectedInterfaceIds = new Set<string>();
  for (const l of allLinks) {
    if (l.peer_interface_id) connectedInterfaceIds.add(l.peer_interface_id);
  }
  // …and an interface on a Wi-Fi is connected too (#204): never a cable's end.
  for (const i of interfacesQuery.data ?? []) {
    if (i.wifi_id) connectedInterfaceIds.add(i.id);
  }
  const ssidOf = new Map((wifisQuery.data ?? []).map((w) => [w.id, w.ssid]));
  const applianceNameOf = new Map((appliancesQuery.data ?? []).map((a) => [a.id, a.name]));
  /** `home-wifi · any AP` / `home-wifi · ap-hall, ap-garden`, or null when not on the air. */
  const airOf = (i: Interface | null | undefined) =>
    i?.wifi_id
      ? wifiConnection({
          ssid: ssidOf.get(i.wifi_id) ?? "Wi-Fi",
          aps: (i.wifi_ap_ids ?? []).map((id) => ({ name: applianceNameOf.get(id) ?? t("hostForm.anAp") })),
        })
      : null;
  // interface id -> the interface at the other end of its host-to-host cable.
  const hostLinkPeer = new Map<string, string>();
  for (const hl of allHostLinks) {
    const { interface_a_id: a, interface_b_id: b } = hl;
    if (a) connectedInterfaceIds.add(a);
    if (b) connectedInterfaceIds.add(b);
    if (a && b) hostLinkPeer.set(a, b).set(b, a);
  }

  const bondPeerLabel = (b: Bond) => {
    if (b.appliance_id) {
      const a = appliances.find((x) => x.id === b.appliance_id);
      return `${a?.name ?? t("detail.actions.fallbackAppliance")} · ${b.name}`;
    }
    return `${host?.hostname ?? t("detail.actions.fallbackHost")} · ${b.name}`;
  };

  const ifaceDeleteMutation = useMutation({
    mutationFn: async (id: string) => deleteInterface(id),
    onSuccess: () => {
      invalidateWiring(queryClient);
      setConfirmDeleteIface(null);
    },
  });

  // Unplug, once confirmed: an appliance cable (deleted from the port side),
  // a host-to-host cable (from the interface side), an intra-host bridge
  // pointer (vmbr0 ↛ vlan69) or one VM-interface → bridge attachment (#75).
  const unplugMutation = useMutation({
    mutationFn: async (u: Unplugging) => {
      if (u.what === "cable") {
        const link = linkByInterface.get(u.iface.id);
        const info = link?.port_id ? portInfo.get(link.port_id) : undefined;
        if (!link?.port_id || !info) return;
        await unlinkPort(info.applianceId, link.port_id);
      } else if (u.what === "hostlink") {
        await unlinkInterface(u.iface.id);
      } else if (u.what === "wifi") {
        await updateInterface(u.iface.id, { wifi_id: null });
      } else if (u.what === "unbridge") {
        await updateInterface(u.iface.id, { bridged_to_interface_id: null });
      } else if (u.bridgeInterfaceId) {
        await detachBridge(u.iface.id, u.bridgeInterfaceId);
      }
    },
    onSuccess: () => {
      invalidateWiring(queryClient);
      queryClient.invalidateQueries({ queryKey: ["host-links"] });
      queryClient.invalidateQueries({ queryKey: ["interface-bridges"] });
      queryClient.invalidateQueries({ queryKey: ["wifis"] });
      setUnplugging(null);
    },
  });

  const bondDeleteMutation = useMutation({
    mutationFn: async (bondId: string) => deleteBond(bondId),
    onSuccess: () => {
      invalidateWiring(queryClient);
      setConfirmDeleteBond(null);
    },
  });

  useEffect(() => {
    if (isOpen) {
      reset(
        host
          ? fromHost(host)
          : { ...emptyForm(), ...(found && { hostname: found.hostname, kind: found.virtual ? "virtual" : "physical" }) }
      );
      setIfaceOrder(null);
      setIfaceModalOpen(false);
      setEditingIface(null);
      setConfirmDeleteIface(null);
      // Create mode starts with one blank (or preset) interface row so the common
      // single-NIC path is obvious; edit mode pulls interfaces from the API.
      setStaged(
        host
          ? []
          : found
          ? [
              {
                ...blankStaged(),
                mac: found.mac,
                network_id: found.network_id,
                ip: found.ip,
                addressing: found.addressing,
                found,
              },
            ]
          : [
              {
                ...blankStaged(),
                name: initialInterface ? "eth0" : "",
                network_id: initialInterface?.network_id ?? null,
                ip: initialInterface?.ip ?? null,
                // A preset with no IP (full network) is "static" too: it keeps
                // the field open for a manual entry.
                addressing: initialInterface?.addressing ?? "static",
              },
            ]
      );
      created.current = null;
      setStagedError(null);
      setClusterModalOpen(false);
      setPlacedOn(null);
      setLabelModalOpen(false);
      setLocalClusters([]);
      setLocalLabels([]);
      setConnectingInterfaceId(null);
      setSelectedIfaceIds(new Set());
      setBondCreateOpen(false);
      setEditingBond(null);
      setConnectingBond(null);
      setConfirmDeleteBond(null);
      setUnplugging(null);
      setPreviewOpen(true);
    }
  }, [isOpen, host, reset, initialInterface, found]);

  const closeIfaceModal = () => {
    setIfaceModalOpen(false);
    setEditingIface(null);
  };

  // Rows for the interfaces list (edit mode; create mode renders
  // InlineInterfaceRow over `staged`).
  const displayIfaces = isEdit
    ? orderedIds.map((id) => ifaceById.get(id)!).map((i) => ({
        key: i.id,
        name: i.name,
        label: labelOf(i),
        ip: i.ip,
        addressing: i.addressing,
        tagged: !!i.tagged,
        network_id: i.network_id,
        onEdit: () => {
          setEditingIface(i);
          setIfaceModalOpen(true);
        },
        onDelete: () => setConfirmDeleteIface(i),
      }))
    : [];

  const mutation = useMutation({
    // An error about the SSH options only is drawn under them (#618).
    meta: { errorToast: (err) => !apiFieldError(err, "ssh_options")?.only },
    mutationFn: async (values: FormValues) => {
      const payload = buildPayload(values);
      if (isEdit) {
        const updated = await updateHost(host!.id, payload);
        // Only when it changed: an untouched host keeps NULL positions,
        // i.e. the IP order (#199).
        if (orderChanged) await setHostInterfaceOrder(host!.id, orderedIds);
        return updated;
      }
      // Create the host with its first interface, both or neither (#742: an
      // access kept to some sites can't save a host that is at none of them),
      // then persist the others against the new host id, sequentially. On the first interface failure we stop and
      // throw; the host already exists, so the next Save goes on from there
      // (#551): what was saved is updated, removed or left alone, never
      // created twice. onSettled still refreshes both lists.
      // An error of the host's own is not one of an interface.
      let hostSaved = !created.current;
      const physical = values.kind === "physical";
      const rows = staged.filter((s) => stagedHasContent(s, physical));
      if (!created.current) {
        // One on a site's network, if any: it is what puts the host at a site.
        const first = rows.find((r) => networks.some((n) => n.id === r.network_id && n.site_id)) ?? rows[0];
        const { host_id: _, ...iface } = first ? stagedPayload(first, "", physical) : { host_id: "" };
        const host = await createHost(first ? { ...payload, interface: iface as Omit<InterfaceCreate, "host_id"> } : payload);
        created.current = { host, ifaces: new Map() };
        // The answer is the host: the interface's id is looked up if a later
        // save needs it.
        if (first) created.current.ifaces.set(first.tmpId, { id: null, sent: JSON.stringify(stagedPayload(first, host.id, physical)) });
      }
      const { ifaces: saved } = created.current;
      const hostId = created.current.host.id;
      const idOf = async (s: { id: string | null }) => {
        if (s.id) return s.id;
        const others = new Set([...saved.values()].map((x) => x.id));
        const found = (await listInterfaces()).find((i) => i.host_id === hostId && !i.represents_bond_id && !others.has(i.id));
        if (!found) throw new Error(t("hostForm.partlySaved", { host: created.current!.host.hostname }));
        return (s.id = found.id);
      };
      try {
        // First what frees an address another row may be taking.
        for (const [tmpId, s] of [...saved]) {
          if (rows.some((row) => row.tmpId === tmpId)) continue;
          await deleteInterface(await idOf(s));
          saved.delete(tmpId);
        }
        // Then the ports' types and speeds: a host that has one can't become a
        // VM (#726).
        if (!physical && created.current.host.kind === "physical") {
          for (const [tmpId, s] of saved) {
            const id = await idOf(s);
            await updateInterface(id, { media: null, speed: null });
            saved.set(tmpId, { id, sent: "" });
          }
        }
        if (!hostSaved) created.current.host = await updateHost(created.current.host.id, payload);
        hostSaved = true;
        for (const row of rows) {
          const iface = stagedPayload(row, hostId, physical);
          const sent = JSON.stringify(iface);
          const before = saved.get(row.tmpId);
          if (before?.sent === sent) continue;
          const { id } = before ? await updateInterface(await idOf(before), iface) : await createInterface(iface);
          saved.set(row.tmpId, { id, sent });
        }
      } catch (err) {
        if (hostSaved) setStagedError(t("hostForm.partlySaved", { host: created.current.host.hostname }));
        throw err;
      }
      return created.current.host;
    },
    onSuccess: () => {
      onSaved?.();
      onClose();
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // The site overview aggregates this (allocation, hosts, appliances).
      queryClient.invalidateQueries({ queryKey: ["sites"] });
    },
  });

  const sshError = apiFieldError(mutation.error, "ssh_options")?.message;

  return (
    <>
      <Modal
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        size="xl"
      >
        {(close) => (
          <>
            <ModalHeader
              icon={Server}
              title={isEdit ? t("hostForm.editTitle") : t("hostForm.newTitle")}
              context={
                isEdit && host ? (
                  <>
                    <span className="font-mono">{host.hostname}</span>
                    {/* The editor opens from the lists too (#143): the
                        read view needs a way in from there. */}
                    {!onHostPage && (
                      <>
                        {" · "}
                        <Link
                          to={`/hosts/${host.id}`}
                          className="inline-flex items-center gap-1 text-link hover:underline"
                        >
                          {t("hostForm.openPage")}
                          <ExternalLink size={11} aria-hidden />
                        </Link>
                      </>
                    )}
                  </>
                ) : (
                  t("hostForm.context")
                )
              }
            />

            <ModalBody className="py-5">
              <form
                id="host-form"
                onSubmit={handleSubmit((values) => {
                  // An interface needs no name (#201).
                  if (!isEdit) {
                    // Before the host is created, not after (#607).
                    const n = staged.findIndex((s) => stagedHasContent(s, values.kind === "physical") && stagedLacksIp(s)) + 1;
                    setStagedError(n ? t("hostForm.reservedNeedsIp", { n }) : null);
                    if (n) return;
                  }
                  return mutation.mutate(values);
                })}
                className="flex flex-col gap-5"
              >
                {!isEdit && found && (
                  <FoundLine found={found}>
                    {/* Not once the host is saved without its interface: it
                        would be left behind. */}
                    {!mutation.isPending && !created.current && (
                      <>
                        <button type="button" className={foundLink} onClick={() => onAppliance?.(getValues("hostname"))}>
                          {t("scan:found.appliance")}
                        </button>
                        <button type="button" className={foundLink} onClick={onExisting}>
                          {t("scan:found.existing")}
                        </button>
                      </>
                    )}
                  </FoundLine>
                )}
                {/* What the machine is | what it is plugged into. */}
                <ModalColumns at="lg">
                  <div className="flex min-w-0 flex-col gap-5">
                    {/* Hostname */}
                    <div>
                      <label htmlFor="host-hostname" className={fieldLabel}>
                        {t("flat.col.hostname")}
                      </label>
                      <Controller
                        control={control}
                        name="hostname"
                        rules={{
                          required: t("hostForm.hostnameRequired"),
                          maxLength: { value: 64, message: t("hostForm.maxHostname") },
                        }}
                        render={({ field }) => (
                          <TextInput
                            {...field}
                            id="host-hostname"
                            aria-label={t("flat.col.hostname")}
                            isRequired
                            isInvalid={!!errors.hostname}
                            errorMessage={errors.hostname?.message}
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
                          />
                        )}
                      />
                    </div>

                    {/* Description */}
                    <div>
                      <label htmlFor="host-description" className={fieldLabel}>
                        {t("common:fields.description")}{" "}
                        <span className={fieldLabelSuffix}>
                          {t("form.optional")}
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="description"
                        render={({ field }) => (
                          <TextAreaInput
                            {...field}
                            id="host-description"
                            aria-label={t("common:fields.description")}
                            minRows={2}
                          />
                        )}
                      />
                    </div>

                    {/* Labels (multi-select) */}
                    <div>
                      <label htmlFor="host-labels" className={fieldLabel}>
                        {t("common:entities.labels")}{" "}
                        <span className={fieldLabelSuffix}>
                          {t("hostForm.labelsSuffix")}
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="label_ids"
                        render={({ field }) => (
                          <EntityMultiPicker<Label>
                            id="host-labels"
                            ariaLabel={t("common:entities.labels")}
                            items={allLabels}
                            selectedIds={field.value}
                            onChange={field.onChange}
                            onCreateNew={
                              canWriteAll ? () => setLabelModalOpen(true) : undefined
                            }
                            createLabel={t("hostForm.createLabel")}
                            getKey={(l) => l.id}
                            searchText={(l) =>
                              [l.name, l.description ?? ""]
                                .filter(Boolean)
                                .join(" ")
                            }
                            sortBy={(a, b) =>
                              a.name.localeCompare(b.name, locale(), {
                                sensitivity: "base",
                              })
                            }
                            getTitle={(l) => l.name}
                            getDescription={(l) => l.description ?? undefined}
                            renderChip={(l) => l.name}
                            chipTone={(l) => labelColor(l.id)}
                            placeholder={t("hostForm.addLabel")}
                            emptyPlaceholder={t("hostForm.noLabels")}
                          />
                        )}
                      />
                    </div>

                    <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
                    {/* Type: the string enum `kind`, as a Segmented like the
                        interface modal's Addressing. */}
                    <div>
                      <label className={fieldLabel}>{t("hostForm.type")}</label>
                      <Controller
                        control={control}
                        name="kind"
                        render={({ field }) => (
                          <>
                            <Segmented<HostKind>
                              label={t("hostForm.type")}
                              value={field.value}
                              onChange={(kind) => {
                                field.onChange(kind);
                                placeOnNodes(kind, getValues("cluster_id"), "");
                              }}
                              options={[
                                {
                                  id: "physical",
                                  label: t("bits.kind.physical"),
                                  icon: <HardDrive size={13} strokeWidth={1.75} aria-hidden />,
                                },
                                {
                                  id: "virtual",
                                  label: t("bits.kind.virtual"),
                                  icon: <Cpu size={13} strokeWidth={1.75} aria-hidden />,
                                },
                              ]}
                            />
                            <p className="text-[11px] text-default-500/80 mt-1.5 pl-1">
                              {field.value === "virtual"
                                ? t("hostForm.virtualHint")
                                : t("hostForm.physicalHint")}
                            </p>
                          </>
                        )}
                      />
                    </div>

                    {/* Role (#211): what the machine is, a VM too (#584: a
                        firewall that runs as one). Never guessed from the
                        hostname, so "Not set" is a real answer. */}
                    <div>
                      <label htmlFor="host-role" className={fieldLabel}>
                        {t("common:fields.role")}{" "}
                        <span className={fieldLabelSuffix}>
                          {t("form.optional")}
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="role"
                        render={({ field }) => (
                          <>
                            <SelectInput
                              id="host-role"
                              aria-label={t("common:fields.role")}
                              placeholder={t("tree.roleNotSet")}
                              isClearable
                              value={field.value}
                              onChange={(k) => field.onChange((k as HostRole | null) ?? null)}
                            >
                              {HOST_ROLES.map((r) => {
                                const RoleIcon = ROLE_META[r].icon;
                                return (
                                  <SelectItem
                                    key={r}
                                    id={r}
                                    textValue={ROLE_META[r].label}
                                    description={roleHint(r)}
                                    startContent={<RoleIcon size={14} strokeWidth={1.75} className="shrink-0 text-default-400" aria-hidden />}
                                  />
                                );
                              })}
                            </SelectInput>
                            {field.value && (
                              <p className="text-[11px] text-default-500/80 mt-1.5 pl-1">
                                {roleHint(field.value)}
                              </p>
                            )}
                          </>
                        )}
                      />
                    </div>
                    </div>

                    {/* Cluster (single-select, optional) */}
                    <div>
                      <label htmlFor="host-cluster" className={fieldLabel}>
                        {t("common:fields.cluster")}{" "}
                        <span className={fieldLabelSuffix}>
                          {t("form.optional")}
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="cluster_id"
                        render={({ field }) => (
                          <EntityAutocomplete<Cluster>
                            id="host-cluster"
                            ariaLabel={t("common:fields.cluster")}
                            items={allClusters}
                            value={field.value}
                            onChange={(id) => {
                              const before = field.value;
                              // Rendered first: the list closes on the pick, which
                              // `placeOnNodes` may take back.
                              flushSync(() => field.onChange(id ?? ""));
                              setPlacedOn(null);
                              placeOnNodes(watchedKind, id ?? "", before);
                            }}
                            onCreateNew={
                              canWriteAll ? () => setClusterModalOpen(true) : undefined
                            }
                            createLabel={t("hostForm.createCluster")}
                            getKey={(c) => c.id}
                            searchText={(c) => c.name}
                            sortBy={(a, b) =>
                              a.name.localeCompare(b.name, locale(), {
                                sensitivity: "base",
                              })
                            }
                            getTitle={(c) => c.name}
                            getDescription={(c) => c.description ?? undefined}
                            placeholder={t("hostForm.noCluster")}
                            emptyPlaceholder={t("hostForm.noClusters")}
                          />
                        )}
                      />
                      {placedOn && watchedKind === "virtual" && (
                        <p className="text-[11px] text-default-500 mt-1.5 pl-1">{t("hostForm.placedOnCluster", { cluster: placedOn })}</p>
                      )}
                    </div>

                    {/* Eligible HA placement nodes (#133) — for every VM, no
                        matter which cluster the VM itself belongs to: the
                        cluster says what it runs, this says what it runs on. */}
                    {watchedKind === "virtual" && (
                      <PlacementFields
                        hosts={allHosts}
                        clusters={allClusters}
                        selfId={host?.id}
                        nodeIds={watchedParentIds}
                        primaryId={watchedPrimary}
                        onChange={(ids, primary) => {
                          setValue("parent_host_ids", ids, { shouldDirty: true });
                          setValue("parent_host_id", primary, { shouldDirty: true });
                        }}
                      />
                    )}

                    <Controller
                      control={control}
                      name="ssh_options"
                      render={({ field }) => (
                        <SshOptionsField
                          value={field.value}
                          onChange={(v) => {
                            field.onChange(v);
                            if (sshError) mutation.reset();
                          }}
                          error={sshError}
                        />
                      )}
                    />

                  </div>

                  <div className="flex min-w-0 flex-col gap-5">
                    {/* Interfaces — managed in BOTH modes. In edit mode these
                        are persisted interfaces; in create mode they're staged
                        locally and saved right after the host is created. */}
                    {(!isEdit || host) && (
                      <ModalSection
                        icon={EthernetPort}
                        title={
                          <>
                            {t("inline.interfaces")}{" "}
                            <span className="font-mono normal-case tracking-normal">({isEdit ? displayIfaces.length : staged.length})</span>
                          </>
                        }
                        right={
                          <div className="flex items-center gap-2">
                            {isEdit && selectedIfaceIds.size >= 2 && canWrite && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                startContent={<Layers size={13} />}
                                onPress={() => setBondCreateOpen(true)}
                              >
                                {t("hostForm.bondN", { n: selectedIfaceIds.size })}
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              startContent={<Plus size={13} />}
                              onPress={() => {
                                if (isEdit) {
                                  // Edit mode keeps the rich sub-modal (it also
                                  // wires cabling/bridges against a real id).
                                  setEditingIface(null);
                                  setIfaceModalOpen(true);
                                } else {
                                  // Create mode edits interfaces inline.
                                  setStaged((prev) => [...prev, blankStaged()]);
                                }
                              }}
                              isDisabled={networks.length === 0 || !canWrite}
                            >
                              {t("hostForm.addInterface")}
                            </Button>
                          </div>
                        }
                      >
                        {networks.length === 0 ? (
                          <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-4 text-center text-xs text-default-500">
                            {t("hostForm.createNetworkFirst")}
                            {create.createNew(() => {}) && (
                              <Button variant="outline" size="sm" className="mx-auto mt-3" onPress={create.createNew(() => {})}>
                                {create.createLabel}
                              </Button>
                            )}
                          </div>
                        ) : !isEdit ? (
                          <div className="space-y-3">
                            {staged.map((row, i) => (
                              <InlineInterfaceRow
                                key={row.tmpId}
                                row={row}
                                index={i}
                                networkItems={networks}
                                preferredSiteId={preferredSiteId}
                                placeOf={placeOf}
                                create={create}
                                canWrite={canWrite}
                                physical={watchedKind === "physical"}
                                onChange={(patch) =>
                                  handleStagedChange(row.tmpId, patch)
                                }
                                onRemove={() => removeStaged(row.tmpId)}
                              />
                            ))}
                            {staged.length === 0 && (
                              <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-4 text-center text-xs text-default-500">
                                {t("hostForm.noStaged")}
                              </div>
                            )}
                          </div>
                        ) : interfacesQuery.isLoading ? (
                          <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-4 text-center text-xs text-default-500">
                            {t("hostForm.loadingInterfaces")}
                          </div>
                        ) : displayIfaces.length === 0 ? (
                          <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-4 text-center text-xs text-default-500">
                            {isEdit
                              ? t("hostForm.noIfacesOnHost")
                              : t("hostForm.noIfacesAdded")}
                          </div>
                        ) : (
                          <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] divide-y divide-foreground/[0.05] overflow-hidden">
                            {displayIfaces.map((row, rowIndex) => {
                              const network = row.network_id
                                ? networksById.get(row.network_id)
                                : undefined;
                              // Edit-mode extras: bond grouping + cabling.
                              const iface = isEdit
                                ? hostInterfaces.find((i) => i.id === row.key)
                                : null;
                              const ifaceBond = iface?.bond_id
                                ? bondById.get(iface.bond_id)
                                : null;
                              const link = iface
                                ? linkByInterface.get(iface.id)
                                : undefined;
                              const linkPortInfo = link?.port_id
                                ? portInfo.get(link.port_id)
                                : undefined;
                              // A host-to-host cable (#74): the interface on the
                              // other end, on another host.
                              const hostPeerId = iface
                                ? hostLinkPeer.get(iface.id)
                                : undefined;
                              const hostPeer = hostPeerId
                                ? ifaceById.get(hostPeerId)
                                : undefined;
                              const hostPeerLabel = hostPeer
                                ? `${hostsById.get(hostPeer.host_id)?.hostname ?? t("detail.actions.fallbackHost")} · ${labelOf(hostPeer)}`
                                : t("hostForm.anotherHost");
                              const drawn = previewRow?.interfaces.find((i) => i.id === iface?.id);
                              // Goes where this access doesn't see (#742).
                              const cantSee = !!drawn && endHidden(drawn);
                              const cutOff = !!drawn && hides(drawn, "cabled_to");
                              const cabled = !!link || !!hostPeerId || cutOff;
                              const air = airOf(iface);
                              // What a Disconnect here takes it off.
                              const farEnd = air
                                ? t("detail.actions.peerWifi", { conn: air })
                                : linkPortInfo
                                  ? `${linkPortInfo.applianceName} · ${linkPortInfo.portName}`
                                  : cantSee
                                    ? t("common:cantSee")
                                    : hostPeerLabel;
                              // Virtual wiring: intra-host bridge pointer +
                              // (VMs) bridge attachments on parent nodes.
                              const bridgedToIface = iface?.bridged_to_interface_id
                                ? ifaceById.get(iface.bridged_to_interface_id)
                                : undefined;
                              const ifaceBridges = iface
                                ? (bridgesByVmIface.get(iface.id) ?? [])
                                : [];
                              const hasConnection =
                                cabled ||
                                !!air ||
                                cantSee ||
                                !!bridgedToIface ||
                                ifaceBridges.length > 0;
                              return (
                                <div
                                  key={row.key}
                                  ref={ifaceDrag.rowRef(row.key)}
                                  className={cn(
                                    "px-3 py-3 flex flex-wrap items-start gap-3 hover:bg-foreground/[0.025] transition-colors group",
                                    ifaceDrag.dragging === row.key && "bg-primary/[0.06]"
                                  )}
                                >
                                  {/* The order is the one every list uses —
                                      the Hosts list's compact row shows the
                                      first address (#199). */}
                                  {isEdit && canWrite && displayIfaces.length > 1 && (
                                    <ReorderControls
                                      name={row.label}
                                      index={rowIndex}
                                      count={displayIfaces.length}
                                      onMove={moveIface}
                                      handle={ifaceDrag.handleProps(row.key)}
                                    />
                                  )}
                                  {isEdit &&
                                    canWrite &&
                                    !ifaceBond &&
                                    !iface?.represents_bond_id && (
                                    <input
                                      type="checkbox"
                                      className="mt-1 accent-primary shrink-0"
                                      checked={
                                        iface ? selectedIfaceIds.has(iface.id) : false
                                      }
                                      onChange={() =>
                                        iface && toggleIface(iface.id)
                                      }
                                      aria-label={t("hostForm.selectIface", { name: row.label })}
                                    />
                                  )}
                                  <div className="min-w-0 flex-1 basis-44 flex flex-col gap-1.5">
                                    {/* Row 1: name + address + tags. No
                                        address prints nothing, not a dash. */}
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <div className="flex min-w-0 items-center gap-1.5">
                                        <Cable
                                          size={12}
                                          className="text-default-400 shrink-0"
                                        />
                                        {/* No name recorded (#201): what
                                            is known about it, muted, so it
                                            never passes for a name. */}
                                        {row.name ? (
                                          <span className="min-w-0 break-all font-mono text-xs font-medium">
                                            {row.name}
                                          </span>
                                        ) : (
                                          <span
                                            className="min-w-0 break-words font-mono text-xs italic text-default-400"
                                            title={t("ifaceCells.noName")}
                                          >
                                            {row.label}
                                          </span>
                                        )}
                                      </div>
                                      {(row.ip || row.addressing === "dhcp") && (
                                        <span className="font-mono text-xs text-foreground/90">
                                          {row.ip || "DHCP"}
                                        </span>
                                      )}
                                      {watchedKind === "physical" && iface && hasSocket(iface, { cabled, air: !!air, network, vmBridges }) && (
                                        <PortTypeSpeed media={iface.media} speed={iface.speed} />
                                      )}
                                      {row.tagged && (
                                        <Chip uppercase tone="warning">
                                          {t("hostForm.tagged")}
                                        </Chip>
                                      )}
                                      {/* Bonds in the LAG colour, as on the
                                          appliance page: categorical. */}
                                      {ifaceBond && (
                                        <Chip mono tone="lag">
                                          <Layers size={10} aria-hidden />
                                          {ifaceBond.name} · {ifaceBond.mode}
                                        </Chip>
                                      )}
                                      {iface?.represents_bond_id && (
                                        <Chip
                                          mono
                                          tone="lag"
                                          title={t("hostForm.bondDeviceTitle")}
                                        >
                                          <Layers size={10} aria-hidden />
                                          {t("ifaceCells.bond")}
                                        </Chip>
                                      )}
                                    </div>
                                    {/* Row 2: network subnet (omitted when the
                                        interface isn't on a network) */}
                                    {network && (
                                      <div className="flex items-center gap-1.5 text-default-400 pl-[18px]">
                                        <ArrowRight size={11} className="shrink-0" />
                                        <span className="font-mono text-xs break-all">
                                          {network.subnet}
                                          <SubnetPlace id={network.id} />
                                        </span>
                                      </div>
                                    )}
                                    {/* Row 3 (edit): connections — the physical
                                        cable, one line that wraps, plus the
                                        Proxmox-style virtual chain (device →
                                        vmbr0 → vlan69). The cable comes off
                                        with the row's Disconnect. */}
                                    {isEdit && (
                                      <div className="pl-[18px] flex min-w-0 flex-col gap-0.5">
                                        {linkPortInfo && (
                                          <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-appliance-fg">
                                            <ApplianceKindIcon
                                              kind={linkPortInfo.applianceKind}
                                              size={11}
                                            />
                                            <span className="min-w-0 break-words">
                                              {linkPortInfo.applianceName} ·{" "}
                                              {linkPortInfo.portName}
                                            </span>
                                          </span>
                                        )}
                                        {air && (
                                          <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-foreground/80">
                                            <WifiIcon size={11} className="shrink-0 text-default-500" />
                                            <span className="min-w-0 break-words">{air}</span>
                                          </span>
                                        )}
                                        {cantSee && <HiddenEnd className="text-[11px]" />}
                                        {hostPeerId && (
                                          <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-success-fg">
                                            <ArrowRight size={11} className="shrink-0" />
                                            <span className="min-w-0 break-words">
                                              {hostPeerLabel}
                                            </span>
                                          </span>
                                        )}
                                        {bridgedToIface && iface && (
                                          <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-foreground/80">
                                            <ArrowRight
                                              size={11}
                                              className="text-secondary shrink-0"
                                            />
                                            <span className="min-w-0 break-words font-mono">
                                              {t("hostForm.bridgedToName", { name: labelOf(bridgedToIface) })}
                                            </span>
                                            {canWrite && (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setUnplugging({
                                                    what: "unbridge",
                                                    iface,
                                                    target: labelOf(bridgedToIface),
                                                  })
                                                }
                                                className="shrink-0 text-default-400 hover:text-danger transition-colors"
                                                aria-label={t("hostForm.removeBridge", { name: labelOf(bridgedToIface) })}
                                                title={t("hostForm.removeBridge", { name: labelOf(bridgedToIface) })}
                                              >
                                                <Unplug size={11} />
                                              </button>
                                            )}
                                          </span>
                                        )}
                                        {iface &&
                                          ifaceBridges.map((bridgeIfaceId) => {
                                            const bridgeIface =
                                              ifaceById.get(bridgeIfaceId);
                                            if (!bridgeIface) return null;
                                            const node = hostsById.get(
                                              bridgeIface.host_id
                                            );
                                            const chainEnd =
                                              bridgeIface.bridged_to_interface_id
                                                ? ifaceById.get(
                                                    bridgeIface.bridged_to_interface_id
                                                  )
                                                : undefined;
                                            return (
                                              <span
                                                key={bridgeIfaceId}
                                                className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-foreground/80"
                                              >
                                                <ArrowRight
                                                  size={11}
                                                  className="text-secondary shrink-0"
                                                />
                                                <span className="min-w-0 break-words font-mono">
                                                  {t("hostForm.virtuallyConnected", { name: bridgeIface.name })}
                                                  {node
                                                    ? ` (${node.hostname})`
                                                    : ""}
                                                  {chainEnd
                                                    ? ` → ${t("hostForm.bridgedToName", { name: labelOf(chainEnd) })}`
                                                    : ""}
                                                </span>
                                                {canWrite && (
                                                  <button
                                                    type="button"
                                                    onClick={() =>
                                                      setUnplugging({
                                                        what: "detach",
                                                        iface,
                                                        target: `${node?.hostname ?? t("hostForm.node")} · ${bridgeIface.name}`,
                                                        bridgeInterfaceId:
                                                          bridgeIfaceId,
                                                      })
                                                    }
                                                    className="shrink-0 text-default-400 hover:text-danger transition-colors"
                                                    aria-label={t("hostForm.detachBridge")}
                                                    title={t("hostForm.detachBridge")}
                                                  >
                                                    <Unplug size={11} />
                                                  </button>
                                                )}
                                              </span>
                                            );
                                          })}
                                        {!hasConnection &&
                                          !drawn?.uplink &&
                                          (!iface || takesConnection(iface, network, vmBridges)) && (
                                          <span className="text-default-400/60 italic text-[11px]">
                                            {t("hostForm.notConnected")}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                  <div className="ml-auto flex items-center gap-1 shrink-0">
                                    {/* The page's action set: Connect only
                                        while uncabled (a bridge can still be
                                        added then), Disconnect once cabled.
                                        A bond's own row has neither — its one
                                        Connect is on the Bonds row below. */}
                                    {isEdit &&
                                      iface &&
                                      !iface.represents_bond_id &&
                                      (cabled || air ? (
                                        <ReadOnlyTooltip show={!canWrite || cutOff}>
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="h-7 px-2 min-w-0 text-default-400 hover:text-danger rounded-full"
                                            isDisabled={!canWrite || cutOff}
                                            onPress={() =>
                                              setUnplugging(
                                                air
                                                  ? { what: "wifi", iface, target: farEnd }
                                                  : linkPortInfo
                                                  ? {
                                                      what: "cable",
                                                      iface,
                                                      target: farEnd,
                                                    }
                                                  : {
                                                      what: "hostlink",
                                                      iface,
                                                      target: farEnd,
                                                    }
                                              )
                                            }
                                            startContent={<Unplug size={13} />}
                                            aria-label={t("detail.actions.disconnectAria", { name: row.label, peer: farEnd })}
                                          >
                                            <span className="text-[11px]">
                                              {t("common:actions.disconnect")}
                                            </span>
                                          </Button>
                                        </ReadOnlyTooltip>
                                      ) : (
                                        <ReadOnlyTooltip show={!canWrite}>
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="h-7 px-2 min-w-0 text-default-400 hover:text-foreground rounded-full"
                                            isDisabled={!canWrite}
                                            onPress={() =>
                                              setConnectingInterfaceId(iface.id)
                                            }
                                            startContent={<Cable size={13} />}
                                            aria-label={t("detail.actions.connectAria", { name: row.label })}
                                          >
                                            <span className="text-[11px]">
                                              {t("common:actions.connect")}
                                            </span>
                                          </Button>
                                        </ReadOnlyTooltip>
                                      ))}
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      isIconOnly
                                      size="sm"
                                      className="h-7 w-7 min-w-7 text-default-400 hover:text-foreground rounded-full"
                                      isDisabled={!canWrite}
                                      onPress={row.onEdit}
                                      aria-label={t("treeView.edit", { name: row.label })}
                                    >
                                      <Pencil size={13} />
                                    </Button>
                                    {!iface?.represents_bond_id && (
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        isIconOnly
                                        size="sm"
                                        className="h-7 w-7 min-w-7 text-danger rounded-full"
                                        isDisabled={!canWrite}
                                        onPress={row.onDelete}
                                        aria-label={t("hostForm.deleteAria", { name: row.label })}
                                      >
                                        <Trash2 size={13} />
                                      </Button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </ModalSection>
                    )}

                    {/* Bonds (edit mode) */}
                    {isEdit && myBonds.length > 0 && (
                      <ModalSection
                        icon={Layers}
                        title={
                          <>
                            {t("detail.bonds.title")}{" "}
                            <span className="font-mono normal-case tracking-normal">({myBonds.length})</span>
                          </>
                        }
                      >
                        <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] divide-y divide-foreground/[0.05] overflow-hidden">
                          {myBonds.map((bond) => (
                            <div
                              key={bond.id}
                              className="px-3 py-3 flex flex-wrap items-center gap-3"
                            >
                              <div className="min-w-0 flex-1 basis-44">
                                <p className="flex min-w-0 items-center gap-2">
                                  <span className="truncate font-mono text-xs font-medium">
                                    {bond.name}
                                  </span>
                                  <Chip mono tone="lag">
                                    {bond.mode}
                                  </Chip>
                                </p>
                                <p className="text-[11px] text-default-500 truncate">
                                  {bond.ip && (
                                    <>
                                      <span className="font-mono text-foreground/90">
                                        {bond.ip}
                                      </span>
                                      {" · "}
                                    </>
                                  )}
                                  {t("common:counts.interfaces", { count: bond.member_ids.length })}
                                  {bond.mode === "active-backup" &&
                                    bond.member_ids[0] && (
                                      <>
                                        {" · "}
                                        <Trans
                                          t={t}
                                          i18nKey="hostForm.bondPrimary"
                                          values={{ name: ifaceById.get(bond.member_ids[0])?.name ?? "?" }}
                                          components={{ mono: <span className="font-mono text-foreground/80" /> }}
                                        />
                                      </>
                                    )}
                                </p>
                              </div>
                              <div className="ml-auto flex items-center gap-1 shrink-0">
                                <ReadOnlyTooltip show={!canWrite}>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 px-2 min-w-0 text-default-400 hover:text-foreground rounded-full"
                                    isDisabled={!canWrite}
                                    onPress={() => setConnectingBond(bond)}
                                    startContent={<Cable size={13} />}
                                  >
                                    <span className="text-[11px]">{t("common:actions.connect")}</span>
                                  </Button>
                                </ReadOnlyTooltip>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  isIconOnly
                                  size="sm"
                                  className="h-7 w-7 min-w-7 text-default-400 hover:text-foreground rounded-full"
                                  isDisabled={!canWrite}
                                  onPress={() => setEditingBond(bond)}
                                  aria-label={t("hostForm.editBondAria", { name: bond.name })}
                                >
                                  <Pencil size={13} />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  isIconOnly
                                  size="sm"
                                  className="h-7 w-7 min-w-7 text-danger rounded-full"
                                  isDisabled={!canWrite}
                                  onPress={() => setConfirmDeleteBond(bond)}
                                  aria-label={t("hostForm.removeBondAria", { name: bond.name })}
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
                    {isEdit && host && (
                      <div className="space-y-3">
                        <button
                          type="button"
                          onClick={() => setPreviewOpen((v) => !v)}
                          className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 hover:text-foreground transition-colors"
                        >
                          {previewOpen ? (
                            <ChevronDown size={12} />
                          ) : (
                            <ChevronRight size={12} />
                          )}
                          {t("hostForm.preview")}
                        </button>
                        {previewOpen && previewRow && <HostConnections row={previewRow} />}
                      </div>
                    )}
                  </div>
                </ModalColumns>

                {stagedError && (
                  <div ref={intoView}>
                    <ModalError>{stagedError}</ModalError>
                  </div>
                )}
              </form>
            </ModalBody>

            <ModalFooter>
              <Button variant="outline" onPress={close}>
                {t("common:actions.cancel")}
              </Button>
              <ReadOnlyTooltip show={!canWrite}>
                <Button
                  type="submit"
                  variant="primary"
                  form="host-form"
                  isLoading={isSubmitting || mutation.isPending}
                  isDisabled={!canWrite}
                >
                  {isEdit ? t("form.saveChanges") : t("hostForm.create")}
                </Button>
              </ReadOnlyTooltip>
            </ModalFooter>
          </>
        )}
      </Modal>

      {create.modal}

      <SiteMigrationConfirm
        pending={siteGuard.pending}
        onConfirm={siteGuard.confirm}
        onClose={siteGuard.cancel}
      />

      {/* Interface sub-modal — EDIT mode only. It persists via the API and
          also wires cabling/bridges against the real host id. Create mode
          edits interfaces inline (see InlineInterfaceRow above). */}
      {isEdit && host && (
        <InterfaceFormModal
          isOpen={ifaceModalOpen}
          onClose={closeIfaceModal}
          hostId={host.id}
          iface={editingIface}
          networks={networks}
          siteId={homeSiteId}
        />
      )}

      <ConfirmDialog
        isOpen={!!confirmDeleteIface}
        onClose={() => setConfirmDeleteIface(null)}
        onConfirm={() => {
          if (confirmDeleteIface) {
            ifaceDeleteMutation.mutate(confirmDeleteIface.id);
          }
        }}
        title={
          confirmDeleteIface
            ? t("hostForm.deleteIfaceTitle", { name: confirmDeleteIface.name })
            : t("hostForm.deleteIfaceTitleBare")
        }
        description={
          <>
            {confirmDeleteIface?.ip ? (
              <Trans
                t={t}
                i18nKey="hostForm.deleteIfaceBodyIp"
                values={{ ip: confirmDeleteIface.ip }}
                components={{ mono: <span className="text-foreground font-mono font-medium" /> }}
              />
            ) : (
              t("hostForm.deleteIfaceBody")
            )}
            <LinesGoNote lines={[lineOf(confirmDeleteIface?.id)].filter((u) => u !== null)} unknown={linesQuery.isError} />
          </>
        }
        confirmLabel={t("hostForm.deleteIface")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={ifaceDeleteMutation.isPending}
        isChecking={linesQuery.isFetching}
      />

      {/* Connect a single interface: appliance port (cable) and/or a
          Proxmox-style virtual connection (edit mode) */}
      {isEdit && host && (
        <ConnectInterfaceModal
          isOpen={!!connectingInterfaceId}
          onClose={() => setConnectingInterfaceId(null)}
          sourceInterface={(() => {
            const i = hostInterfaces.find((x) => x.id === connectingInterfaceId);
            return i ? { ...i, label: labelOf(i) } : null;
          })()}
          sourceHost={host}
          appliances={appliances}
          interfaces={allInterfaces.map((i) => ({ ...i, label: labelOf(i) }))}
          hosts={allHosts}
          connectedPortIds={connectedPortIds}
          connectedInterfaceIds={connectedInterfaceIds}
          attachedBridgeIds={
            new Set(
              connectingInterfaceId
                ? bridgesByVmIface.get(connectingInterfaceId) ?? []
                : []
            )
          }
        />
      )}

      {/* Bond selected interfaces */}
      {isEdit && host && (
        <BondFormModal
          isOpen={bondCreateOpen}
          onClose={() => setBondCreateOpen(false)}
          parent={{ host_id: host.id }}
          members={[...selectedIfaceIds].map((id) => ({
            id,
            label: ifaceById.get(id)?.name ?? id,
          }))}
          networks={networks}
          siteId={homeSiteId}
            onDone={() => setSelectedIfaceIds(new Set())}
        />
      )}

      <BondFormModal
        isOpen={!!editingBond}
        onClose={() => setEditingBond(null)}
        bond={editingBond}
        members={editingBond?.member_ids.map((id) => ({
          id,
          label: ifaceById.get(id)?.name ?? id,
        }))}
        networks={networks}
        siteId={homeSiteId}
        addressing={editingBond?.interface_id ? ifaceById.get(editingBond.interface_id)?.addressing : undefined}
      />

      {/* Connect a host bond to an appliance bond */}
      <ConnectBondModal
        isOpen={!!connectingBond}
        onClose={() => setConnectingBond(null)}
        bond={connectingBond}
        peers={allBonds.filter((b) => b.appliance_id)}
        peerLabel={bondPeerLabel}
      />

      <ConfirmDialog
        isOpen={!!unplugging}
        onClose={() => setUnplugging(null)}
        onConfirm={() => unplugging && unplugMutation.mutate(unplugging)}
        title={
          <Trans
            t={t}
            i18nKey={
              unplugging?.what === "cable" || unplugging?.what === "hostlink" || unplugging?.what === "wifi"
                ? "detailPage.disconnectTitle"
                : "detailPage.detachTitle"
            }
            values={{ name: unplugging ? labelOf(unplugging.iface) : "" }}
            components={{ mono: <span className="font-mono" /> }}
          />
        }
        description={
          unplugging ? (
            <Trans
              t={t}
              i18nKey={
                unplugging.what === "wifi"
                  ? "detailPage.unplugWifi"
                  : unplugging.what === "cable" || unplugging.what === "hostlink"
                    ? "detailPage.unplugCable"
                    : unplugging.what === "unbridge"
                      ? "detailPage.unplugOn"
                      : "detailPage.unplugBridge"
              }
              values={{ target: unplugging.target }}
              components={{ mono: <span className="font-mono text-foreground" /> }}
            />
          ) : null
        }
        confirmLabel={
          unplugging?.what === "cable" || unplugging?.what === "hostlink" || unplugging?.what === "wifi"
            ? t("common:actions.disconnect")
            : t("detailPage.detach")
        }
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Unplug size={18} strokeWidth={2} />}
        isLoading={unplugMutation.isPending}
      />

      <ConfirmDialog
        isOpen={!!confirmDeleteBond}
        onClose={() => setConfirmDeleteBond(null)}
        onConfirm={() => {
          if (confirmDeleteBond) bondDeleteMutation.mutate(confirmDeleteBond.id);
        }}
        title={
          confirmDeleteBond
            ? t("hostForm.removeBondTitle", { name: confirmDeleteBond.name })
            : t("hostForm.removeBondTitleBare")
        }
        description={
          <>
            {t("hostForm.removeBondBody")}
            {/* The bond's own interface goes with it, and its line too. */}
            <LinesGoNote lines={[lineOf(confirmDeleteBond?.interface_id)].filter((u) => u !== null)} unknown={linesQuery.isError} />
          </>
        }
        confirmLabel={t("hostForm.removeBond")}
        cancelLabel={t("common:actions.cancel")}
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={bondDeleteMutation.isPending}
        isChecking={linesQuery.isFetching}
      />

      {/* Inline create: cluster + label, mirroring the network form's site
          inline-create. The new entity is merged locally and selected. */}
      <ClusterFormModal
        isOpen={clusterModalOpen}
        onClose={() => setClusterModalOpen(false)}
        hosts={allHosts}
        vips={[]}
        onCreated={(createdCluster) => {
          queryClient.invalidateQueries({ queryKey: ["clusters"] });
          setLocalClusters((prev) => [...prev, createdCluster]);
          setValue("cluster_id", createdCluster.id, { shouldDirty: true });
          setClusterModalOpen(false);
        }}
      />

      <LabelFormModal
        isOpen={labelModalOpen}
        onClose={() => setLabelModalOpen(false)}
        onCreated={(createdLabel) => {
          queryClient.invalidateQueries({ queryKey: ["labels"] });
          setLocalLabels((prev) => [...prev, createdLabel]);
          setValue(
            "label_ids",
            [...(getValues("label_ids") ?? []), createdLabel.id],
            { shouldDirty: true }
          );
          setLabelModalOpen(false);
        }}
      />
    </>
  );
}
