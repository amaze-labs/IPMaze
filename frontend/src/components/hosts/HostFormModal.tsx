import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Switch,
  Textarea,
  Tooltip,
} from "@heroui/react";
import { useForm, Controller } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Cable,
  ChevronDown,
  ChevronRight,
  Cpu,
  HardDrive,
  Layers,
  Pencil,
  Plus,
  Trash2,
  Unplug,
} from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import {
  Addressing,
  Bond,
  Cluster,
  Host,
  HostCreate,
  HostKind,
  Interface,
  Label,
  Network,
} from "@/api/schemas";
import {
  createHost,
  updateHost,
  deleteHost,
  listHosts,
} from "@/api/endpoints/hosts";
import {
  createInterface,
  deleteInterface,
  listInterfaces,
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
} from "@/api/endpoints/hostLinks";
import { listBonds, deleteBond } from "@/api/endpoints/bonds";
import { listNetworks, getNextIp } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { UuidChip } from "@/components/common/UuidChip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import {
  InterfaceFormModal,
  StagedInterfaceValues,
} from "@/components/interfaces/InterfaceFormModal";
import { BondFormModal } from "@/components/bonds/BondFormModal";
import { ConnectBondModal } from "@/components/bonds/ConnectBondModal";
import { ConnectInterfaceModal } from "@/components/bonds/ConnectInterfaceModal";
import { invalidateWiring } from "@/components/bonds/wiring";
import { portName } from "@/lib/ports";
import {
  ConnectionPreview,
  PreviewBond,
  PreviewMember,
} from "@/components/appliances/ConnectionPreview";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";
import { ClusterFormModal } from "@/components/clusters/ClusterFormModal";
import { LabelFormModal } from "@/components/labels/LabelFormModal";
import {
  ShowAllSitesToggle,
  SiteMigrationConfirm,
  useSiteScopeGuard,
} from "@/lib/siteScope";

interface HostFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  host?: Host | null;
  labels: Label[];
  clusters: Cluster[];
}

interface FormValues {
  hostname: string;
  description: string;
  label_ids: string[];
  kind: HostKind;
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
};

/** Same three modes as the full interface modal, compact labels. */
const STAGED_ADDRESSING: { value: Addressing; label: string }[] = [
  { value: "static", label: "Static" },
  { value: "dhcp", label: "DHCP" },
  { value: "none", label: "No address" },
];

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};


const emptyForm = (): FormValues => ({
  hostname: "",
  description: "",
  label_ids: [],
  kind: "physical",
  cluster_id: "",
  parent_host_id: "",
  parent_host_ids: [],
});

const fromHost = (h: Host): FormValues => ({
  hostname: h.hostname,
  description: h.description ?? "",
  label_ids: h.label_ids ?? [],
  kind: h.kind ?? "physical",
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
    cluster_id: values.cluster_id || null,
    parent_host_ids: isVm ? values.parent_host_ids : [],
    parent_host_id: isVm ? values.parent_host_id || null : null,
  };
}

function formatApiError(err: unknown): string {
  if (err instanceof ApiError && err.status === 422 && err.detail) {
    const detailArr = (err.detail as { detail?: unknown }).detail;
    if (Array.isArray(detailArr)) {
      return detailArr
        .map((d: { loc?: unknown; msg?: string }) => {
          const loc = Array.isArray(d.loc) ? d.loc[d.loc.length - 1] : "field";
          return `${loc}: ${d.msg}`;
        })
        .join("  ·  ");
    }
  }
  if (
    err instanceof ApiError &&
    err.status === 409
  ) {
    return "A host with this hostname already exists.";
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

function blankStaged(): StagedIface {
  return {
    tmpId: crypto.randomUUID(),
    name: "",
    ip: null,
    mac: null,
    network_id: null,
    tagged: false,
    addressing: "static",
  };
}

// A staged interface counts as "real" (worth persisting) once it has any
// content. Pre-added blank rows the user never touched are dropped on save.
const stagedHasContent = (s: StagedIface) =>
  !!(s.name.trim() || s.network_id || s.ip || s.mac);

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
  siteNameById,
  canWrite,
  onChange,
  onRemove,
}: {
  row: StagedIface;
  index: number;
  networkItems: Network[];
  siteNameById: Map<string, string>;
  canWrite: boolean;
  onChange: (patch: Partial<StagedIface>) => void;
  onRemove: () => void;
}) {
  const [suggestedIp, setSuggestedIp] = useState<string | null>(null);
  const [networkFull, setNetworkFull] = useState(false);

  const nextIp = useMutation({
    mutationFn: (networkId: string) => getNextIp(networkId),
    onSuccess: (res) => {
      setNetworkFull(false);
      setSuggestedIp(res.ip);
      if (!row.ip) onChange({ ip: res.ip });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        setNetworkFull(true);
        setSuggestedIp(null);
      }
    },
  });

  return (
    <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-3 space-y-3">
      <div className="flex items-center gap-2">
        <Input
          value={row.name}
          onChange={(e) => onChange({ name: e.target.value })}
          isDisabled={!canWrite}
          placeholder="Interface name (e.g. eth0)"
          aria-label={`Interface ${index + 1} name`}
          variant="bordered"
          radius="md"
          size="sm"
          classNames={inputClassNames}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck="false"
        />
        <Button
          type="button"
          isIconOnly
          size="sm"
          radius="full"
          variant="light"
          color="danger"
          className="h-8 w-8 min-w-8 shrink-0"
          isDisabled={!canWrite}
          onPress={onRemove}
          aria-label={`Remove interface ${index + 1}`}
        >
          <Trash2 size={14} />
        </Button>
      </div>

      <EntityAutocomplete<Network>
        ariaLabel={`Interface ${index + 1} network`}
        items={networkItems}
        value={row.network_id}
        onChange={(id) => {
          const nid = id ?? "";
          onChange({ network_id: nid || null, ip: nid ? row.ip : null });
          setNetworkFull(false);
          setSuggestedIp(null);
          if (nid && row.addressing === "static") nextIp.mutate(nid);
        }}
        getKey={(n) => n.id}
        searchText={(n) => n.subnet}
        sortBy={(a, b) =>
          a.subnet.localeCompare(b.subnet, undefined, { sensitivity: "base" })
        }
        getTitle={(n) => <span className="font-mono">{n.subnet}</span>}
        getDescription={(n) => {
          const parts = [
            siteNameById.get(n.site_id),
            n.vlan != null ? `VLAN ${n.vlan}` : null,
          ].filter(Boolean) as string[];
          return parts.length > 0 ? parts.join("  ·  ") : undefined;
        }}
        placeholder="No network"
        emptyPlaceholder="No networks yet"
        isDisabled={!canWrite}
      />

      <div
        role="radiogroup"
        aria-label={`Interface ${index + 1} addressing`}
        className="grid grid-cols-3 gap-1.5"
      >
        {STAGED_ADDRESSING.map((m) => {
          const active = row.addressing === m.value;
          return (
            <button
              key={m.value}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={!canWrite}
              onClick={() => {
                onChange({
                  addressing: m.value,
                  ip: m.value === "static" ? row.ip : null,
                });
                if (m.value === "static") {
                  if (row.network_id) nextIp.mutate(row.network_id);
                } else {
                  setNetworkFull(false);
                  setSuggestedIp(null);
                }
              }}
              className={
                "rounded-lg border px-2 py-1.5 text-center text-[11px] transition-colors " +
                (active
                  ? "border-primary/50 bg-primary/10 text-foreground"
                  : "border-foreground/[0.08] bg-foreground/[0.02] text-default-500 hover:text-foreground hover:bg-foreground/[0.04]")
              }
            >
              {m.label}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div>
          <Input
            value={row.ip ?? ""}
            onChange={(e) => onChange({ ip: e.target.value || null })}
            isDisabled={
              !canWrite || !row.network_id || row.addressing !== "static"
            }
            placeholder={
              row.addressing === "dhcp"
                ? "Assigned by DHCP"
                : row.addressing === "none"
                  ? "No address"
                  : row.network_id
                    ? "IP address"
                    : "Select a network first"
            }
            aria-label={`Interface ${index + 1} IP`}
            variant="bordered"
            radius="md"
            size="sm"
            classNames={inputClassNames}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck="false"
          />
          {networkFull && (
            <p className="text-[11px] text-warning mt-1 pl-1">
              Network is full — enter an IP manually.
            </p>
          )}
          {!networkFull &&
            suggestedIp &&
            row.addressing === "static" &&
            row.ip !== suggestedIp && (
            <button
              type="button"
              onClick={() => onChange({ ip: suggestedIp })}
              className="text-[11px] text-primary-400 hover:text-primary-300 mt-1 pl-1 transition-colors"
            >
              next free: {suggestedIp}
            </button>
          )}
        </div>
        <Input
          value={row.mac ?? ""}
          onChange={(e) => onChange({ mac: e.target.value || null })}
          isDisabled={!canWrite}
          placeholder="MAC (optional)"
          aria-label={`Interface ${index + 1} MAC`}
          variant="bordered"
          radius="md"
          size="sm"
          classNames={inputClassNames}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck="false"
        />
      </div>

      <div className="flex items-center justify-between gap-3 px-1">
        <div className="leading-tight">
          <span className="text-xs font-medium">Tagged</span>
          <span className="text-[11px] text-default-500 ml-2">
            VLAN-tagged (802.1Q)
          </span>
        </div>
        <Switch
          size="sm"
          color="primary"
          isSelected={row.tagged}
          onValueChange={(v) => onChange({ tagged: v })}
          isDisabled={!canWrite}
          aria-label={`Interface ${index + 1} tagged`}
        />
      </div>
    </div>
  );
}

export function HostFormModal({
  isOpen,
  onClose,
  host,
  labels,
  clusters,
}: HostFormModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!host;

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

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  // Interface management state. `editingIface` is a persisted interface (edit
  // mode); `editingStaged` is a not-yet-saved one (create mode).
  const [ifaceModalOpen, setIfaceModalOpen] = useState(false);
  const [editingIface, setEditingIface] = useState<Interface | null>(null);
  const [editingStaged, setEditingStaged] = useState<StagedIface | null>(null);
  const [confirmDeleteIface, setConfirmDeleteIface] = useState<Interface | null>(
    null
  );
  // Interfaces staged during host creation (persisted after createHost).
  const [staged, setStaged] = useState<StagedIface[]>([]);
  // Inline create-mode validation error for the staged interfaces.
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
  const [previewOpen, setPreviewOpen] = useState(true);

  const toggleIface = (id: string) =>
    setSelectedIfaceIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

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

  // Placement candidates are PHYSICAL hosts, whatever cluster the VM itself
  // is in — the two planes are independent (#133). The backend's one rule is
  // that the chosen nodes all share a cluster, so as soon as the first node
  // is picked the list narrows to its cluster: the invalid combination is
  // simply not offered instead of coming back as a 422.
  const physicalHosts = useMemo(
    () =>
      (hostsQuery.data ?? []).filter(
        (h) => h.kind === "physical" && (!host || h.id !== host.id)
      ),
    [hostsQuery.data, host]
  );
  const pinnedClusterId = useMemo(() => {
    const first = physicalHosts.find((h) => watchedParentIds.includes(h.id));
    return first ? first.cluster_id ?? null : undefined;
  }, [physicalHosts, watchedParentIds]);
  const parentCandidates = useMemo(
    () =>
      pinnedClusterId === undefined
        ? physicalHosts
        : physicalHosts.filter((h) => (h.cluster_id ?? null) === pinnedClusterId),
    [physicalHosts, pinnedClusterId]
  );

  // Wiring data (edit mode only): appliances + links to resolve/disconnect
  // an interface's cable, and bonds to group interfaces host-side.
  const appliancesQuery = useQuery({
    queryKey: ["appliances"],
    queryFn: listAppliances,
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
  const siteNameById = new Map(
    (sitesQuery.data ?? []).map((s) => [s.id, s.name])
  );
  const appliances = appliancesQuery.data ?? [];
  const allLinks = linksQuery.data ?? [];
  const allBonds = bondsQuery.data ?? [];
  const bondById = new Map(allBonds.map((b) => [b.id, b]));
  const allHosts = hostsQuery.data ?? [];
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

  // The host's site, derived from its existing networked interfaces (edit
  // mode) or its staged ones (create mode): once an interface is on a network,
  // the network picker is filtered to that site. null = no networked interface
  // yet → all networks offered.
  const hostSiteId = (() => {
    const networkIds = (
      host
        ? hostInterfaces.map((i) => i.network_id)
        : staged.map((s) => s.network_id)
    ).filter((id): id is string => !!id);
    const sites = new Set(
      networkIds
        .map((nid) => networksById.get(nid)?.site_id)
        .filter((s): s is string => !!s)
    );
    return sites.size === 1 ? [...sites][0] : null;
  })();

  // Escape hatch: bypass the derived-site filter and offer every network. The
  // toggle is only worth showing when networks actually span multiple sites.
  const [showAllSites, setShowAllSites] = useState(false);
  const siteGuard = useSiteScopeGuard();
  const multiSiteNetworks =
    new Set(networks.map((n) => n.site_id)).size > 1;
  const effectiveHostSiteId = showAllSites ? null : hostSiteId;

  // Picking a staged interface's network on a site different from the one the
  // host's other staged interfaces already sit on "moves" the host: confirm,
  // then detach those other interfaces from their (now cross-site) networks.
  const handleStagedChange = (tmpId: string, patch: Partial<StagedIface>) => {
    if (patch.network_id) {
      const newNet = networksById.get(patch.network_id);
      const otherSites = new Set(
        staged
          .filter((s) => s.tmpId !== tmpId && s.network_id)
          .map((s) => networksById.get(s.network_id as string)?.site_id)
          .filter((x): x is string => !!x)
      );
      const otherSiteId = otherSites.size === 1 ? [...otherSites][0] : null;
      if (newNet && otherSiteId && newNet.site_id !== otherSiteId) {
        const lostCount = staged.filter(
          (s) => s.tmpId !== tmpId && s.network_id
        ).length;
        siteGuard.request({
          siteName: siteNameById.get(newNet.site_id),
          lostItems: [
            `${lostCount} other interface${
              lostCount === 1 ? "" : "s"
            } will be detached from their network`,
          ],
          apply: () =>
            setStaged((prev) =>
              prev.map((s) => {
                if (s.tmpId === tmpId) return { ...s, ...patch };
                return s.network_id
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
    { applianceName: string; number: number; portName: string; applianceId: string }
  >();
  for (const a of appliances) {
    for (const p of a.ports) {
      portInfo.set(p.id, {
        portName: portName(p, a.kind),
        applianceName: a.name,
        number: p.number,
        applianceId: a.id,
      });
    }
  }
  const connectedPortIds = new Set<string>();
  for (const l of allLinks) {
    connectedPortIds.add(l.port_id);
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
  for (const hl of allHostLinks) {
    connectedInterfaceIds.add(hl.interface_a_id);
    connectedInterfaceIds.add(hl.interface_b_id);
  }

  const bondPeerLabel = (b: Bond) => {
    if (b.appliance_id) {
      const a = appliances.find((x) => x.id === b.appliance_id);
      return `${a?.name ?? "appliance"} · ${b.name}`;
    }
    return `${host?.hostname ?? "host"} · ${b.name}`;
  };

  // ---- Live connection-preview model (host side) --------------------
  // Physical cables stay on the interface's own row; virtual connections
  // (same-host "bridged to" + a VM's bridge attachments) are emitted as extra
  // rows with dashed edges, so one interface can show several hops.
  const previewMembers: PreviewMember[] = [];
  for (const iface of hostInterfaces) {
    const link = linkByInterface.get(iface.id);
    const info = link ? portInfo.get(link.port_id) : undefined;
    previewMembers.push({
      id: iface.id,
      label: iface.name,
      bondId: iface.bond_id,
      peer: info
        ? { deviceName: info.applianceName, portLabel: info.portName }
        : null,
    });
    // Intra-host bridge pointer: vmbr0 → vlan69.
    const bridgedTo = iface.bridged_to_interface_id
      ? ifaceById.get(iface.bridged_to_interface_id)
      : undefined;
    if (bridgedTo) {
      previewMembers.push({
        id: `${iface.id}:bridged`,
        label: iface.name,
        bondId: null,
        peer: {
          deviceName: bridgedTo.name,
          portLabel: "bridged to",
          virtual: true,
        },
      });
    }
    // VM bridge attachments (#75): device → vmbr0 (node) [→ vlan69].
    for (const bridgeIfaceId of bridgesByVmIface.get(iface.id) ?? []) {
      const bridgeIface = ifaceById.get(bridgeIfaceId);
      if (!bridgeIface) continue;
      const node = hostsById.get(bridgeIface.host_id);
      const chainEnd = bridgeIface.bridged_to_interface_id
        ? ifaceById.get(bridgeIface.bridged_to_interface_id)
        : undefined;
      previewMembers.push({
        id: `${iface.id}:bridge:${bridgeIfaceId}`,
        label: iface.name,
        bondId: null,
        peer: {
          deviceName: node?.hostname ?? "node",
          portLabel: `${bridgeIface.name}${chainEnd ? ` → ${chainEnd.name}` : ""}`,
          virtual: true,
        },
      });
    }
  }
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

  const ifaceDeleteMutation = useMutation({
    mutationFn: async (id: string) => deleteInterface(id),
    onSuccess: () => {
      invalidateWiring(queryClient);
      setConfirmDeleteIface(null);
    },
  });

  // Disconnect an interface: delete the link via the owning appliance/port.
  const ifaceUnlinkMutation = useMutation({
    mutationFn: async (interfaceId: string) => {
      const link = linkByInterface.get(interfaceId);
      if (!link) return;
      const info = portInfo.get(link.port_id);
      if (!info) return;
      await unlinkPort(info.applianceId, link.port_id);
    },
    onSuccess: () => invalidateWiring(queryClient),
  });

  const bondDeleteMutation = useMutation({
    mutationFn: async (bondId: string) => deleteBond(bondId),
    onSuccess: () => {
      invalidateWiring(queryClient);
      setConfirmDeleteBond(null);
    },
  });

  // Clear an interface's intra-host bridge pointer (vmbr0 ↛ vlan69).
  const unbridgeMutation = useMutation({
    mutationFn: async (interfaceId: string) =>
      updateInterface(interfaceId, { bridged_to_interface_id: null }),
    onSuccess: () => invalidateWiring(queryClient),
  });

  // Detach one VM-interface → bridge attachment (#75).
  const detachBridgeMutation = useMutation({
    mutationFn: async (vars: {
      vmInterfaceId: string;
      bridgeInterfaceId: string;
    }) => detachBridge(vars.vmInterfaceId, vars.bridgeInterfaceId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["interface-bridges"] });
      invalidateWiring(queryClient);
    },
  });

  useEffect(() => {
    if (isOpen) {
      reset(host ? fromHost(host) : emptyForm());
      setIfaceModalOpen(false);
      setEditingIface(null);
      setEditingStaged(null);
      setConfirmDeleteIface(null);
      // Create mode starts with one blank interface row so the common
      // single-NIC path is obvious; edit mode pulls interfaces from the API.
      setStaged(host ? [] : [blankStaged()]);
      setStagedError(null);
      setClusterModalOpen(false);
      setLabelModalOpen(false);
      setLocalClusters([]);
      setLocalLabels([]);
      setConnectingInterfaceId(null);
      setSelectedIfaceIds(new Set());
      setBondCreateOpen(false);
      setEditingBond(null);
      setConnectingBond(null);
      setConfirmDeleteBond(null);
      setPreviewOpen(true);
    }
  }, [isOpen, host, reset]);

  // Append a freshly staged interface, or replace the one being edited.
  const handleStage = (values: StagedInterfaceValues) => {
    setStaged((prev) =>
      editingStaged
        ? prev.map((s) =>
            s.tmpId === editingStaged.tmpId ? { ...s, ...values } : s
          )
        : [...prev, { tmpId: crypto.randomUUID(), ...values }]
    );
  };

  const closeIfaceModal = () => {
    setIfaceModalOpen(false);
    setEditingIface(null);
    setEditingStaged(null);
  };

  // Normalized rows for the interfaces list — persisted (edit) or staged
  // (create) — so the list renders once regardless of mode.
  const displayIfaces = isEdit
    ? hostInterfaces.map((i) => ({
        key: i.id,
        name: i.name,
        ip: i.ip,
        addressing: i.addressing,
        tagged: !!i.tagged,
        network_id: i.network_id,
        onEdit: () => {
          setEditingStaged(null);
          setEditingIface(i);
          setIfaceModalOpen(true);
        },
        onDelete: () => setConfirmDeleteIface(i),
      }))
    : staged.map((s) => ({
        key: s.tmpId,
        name: s.name,
        ip: s.ip,
        addressing: s.addressing,
        tagged: s.tagged,
        network_id: s.network_id,
        onEdit: () => {
          setEditingIface(null);
          setEditingStaged(s);
          setIfaceModalOpen(true);
        },
        onDelete: () =>
          setStaged((prev) => prev.filter((x) => x.tmpId !== s.tmpId)),
      }));

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const payload = buildPayload(values);
      if (isEdit) {
        return updateHost(host!.id, payload);
      }
      // Create the host first, then persist each staged interface against the
      // new host id, sequentially. On the first interface failure we stop and
      // throw (the host already exists); onSettled still refreshes both lists.
      const newHost = await createHost(payload);
      for (const s of staged.filter(stagedHasContent)) {
        await createInterface({
          name: s.name.trim(),
          // No network ⇒ no IP, and only a static interface has one at all
          // (mirrors the staging contract).
          ip:
            s.addressing === "static" && s.network_id
              ? s.ip?.trim() || null
              : null,
          mac: s.mac?.trim() || null,
          network_id: s.network_id,
          tagged: s.tagged,
          addressing: s.addressing,
          host_id: newHost.id,
        });
      }
      return newHost;
    },
    onSuccess: () => {
      onClose();
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => deleteHost(host!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      setConfirmDeleteOpen(false);
      onClose();
    },
  });

  const onDeleteClick = () => {
    if (host) setConfirmDeleteOpen(true);
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        backdrop="blur"
        size="2xl"
        placement="center"
        scrollBehavior="inside"
        classNames={{
          base: "my-0 sm:my-8 rounded-none sm:rounded-large h-[100dvh] sm:h-auto max-h-[100dvh] sm:max-h-[85vh] bg-content1/95 border border-foreground/[0.08]",
          wrapper: "items-end sm:items-center !p-0 sm:p-4",
          backdrop: "bg-background/70 backdrop-blur-md",
          header: "border-b border-foreground/[0.06] pt-safe-modal sm:!pt-3",
          footer: "border-t border-foreground/[0.06] pb-safe-modal sm:!pb-3",
          closeButton: "hover:bg-foreground/[0.06] top-safe-modal sm:!top-2",
        }}
      >
        <ModalContent>
          {(close) => (
            <>
              <ModalHeader className="flex flex-col gap-2 pb-4">
                <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                  {isEdit ? "Edit host" : "New host"}
                </span>
                <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
                  {isEdit ? host!.hostname : "Add a new host"}
                </span>
                {isEdit && host && (
                  <div className="pt-0.5">
                    <UuidChip value={host.id} truncate={false} />
                  </div>
                )}
              </ModalHeader>

              <ModalBody className="py-5">
                <form
                  id="host-form"
                  onSubmit={handleSubmit((values) => {
                    if (!isEdit) {
                      // Every staged interface that carries data needs a name.
                      const unnamed = staged
                        .filter(stagedHasContent)
                        .some((s) => !s.name.trim());
                      if (unnamed) {
                        setStagedError("Each interface needs a name.");
                        return;
                      }
                      setStagedError(null);
                    }
                    mutation.mutate(values);
                  })}
                  className="space-y-5"
                >
                  {/* Hostname */}
                  <div>
                    <label htmlFor="host-hostname" className={fieldLabel}>
                      Hostname
                    </label>
                    <Controller
                      control={control}
                      name="hostname"
                      rules={{
                        required: "Hostname is required",
                        maxLength: { value: 64, message: "Max 64 characters" },
                      }}
                      render={({ field }) => (
                        <Input
                          {...field}
                          id="host-hostname"
                          aria-label="Hostname"
                          variant="bordered"
                          radius="md"
                          isRequired
                          isInvalid={!!errors.hostname}
                          errorMessage={errors.hostname?.message}
                          classNames={inputClassNames}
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
                      Description{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="description"
                      render={({ field }) => (
                        <Textarea
                          {...field}
                          id="host-description"
                          aria-label="Description"
                          minRows={2}
                          variant="bordered"
                          radius="md"
                          classNames={inputClassNames}
                        />
                      )}
                    />
                  </div>

                  {/* Labels (multi-select) */}
                  <div>
                    <label htmlFor="host-labels" className={fieldLabel}>
                      Labels{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional, select one or more)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="label_ids"
                      render={({ field }) => (
                        <EntityMultiPicker<Label>
                          id="host-labels"
                          ariaLabel="Labels"
                          items={allLabels}
                          selectedIds={field.value}
                          onChange={field.onChange}
                          onCreateNew={
                            canWrite ? () => setLabelModalOpen(true) : undefined
                          }
                          createLabel="Create new label"
                          getKey={(l) => l.id}
                          searchText={(l) =>
                            [l.name, l.description ?? ""]
                              .filter(Boolean)
                              .join(" ")
                          }
                          sortBy={(a, b) =>
                            a.name.localeCompare(b.name, undefined, {
                              sensitivity: "base",
                            })
                          }
                          getTitle={(l) => l.name}
                          getDescription={(l) => l.description ?? undefined}
                          renderChip={(l) => l.name}
                          placeholder="Add a label…"
                          emptyPlaceholder="No labels yet"
                        />
                      )}
                    />
                  </div>

                  {/* Cluster (single-select, optional) */}
                  <div>
                    <label htmlFor="host-cluster" className={fieldLabel}>
                      Cluster{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="cluster_id"
                      render={({ field }) => (
                        <EntityAutocomplete<Cluster>
                          id="host-cluster"
                          ariaLabel="Cluster"
                          items={allClusters}
                          value={field.value}
                          onChange={(id) => field.onChange(id ?? "")}
                          onCreateNew={
                            canWrite ? () => setClusterModalOpen(true) : undefined
                          }
                          createLabel="Create new cluster"
                          getKey={(c) => c.id}
                          searchText={(c) => c.name}
                          sortBy={(a, b) =>
                            a.name.localeCompare(b.name, undefined, {
                              sensitivity: "base",
                            })
                          }
                          getTitle={(c) => c.name}
                          getDescription={(c) => c.description ?? undefined}
                          placeholder="No cluster"
                          emptyPlaceholder="No clusters yet — create one first"
                        />
                      )}
                    />
                  </div>

                  {/* Eligible HA placement nodes (#133) — for every VM, no
                      matter which cluster the VM itself belongs to: the
                      cluster says what it runs, this says what it runs on.
                      The VM may have several eligible physical nodes; the
                      current one is optional, because under HA "I don't know
                      where it is right now" is the honest answer. */}
                  {watchedKind === "virtual" && (
                    <div>
                      <label htmlFor="host-parents" className={fieldLabel}>
                        Placement nodes{" "}
                        <span className="text-default-500 normal-case tracking-normal">
                          (optional, eligible HA nodes)
                        </span>
                      </label>
                      {physicalHosts.length === 0 ? (
                        <p className="text-xs text-default-500/80 italic pl-1 py-2">
                          No physical hosts yet — create one to record where
                          this VM runs.
                        </p>
                      ) : (
                        <Controller
                          control={control}
                          name="parent_host_ids"
                          render={({ field }) => (
                            <>
                              <EntityMultiPicker<Host>
                                id="host-parents"
                                ariaLabel="Placement nodes"
                                items={parentCandidates}
                                selectedIds={field.value}
                                onChange={(ids) => {
                                  field.onChange(ids);
                                  // Never pick a current node on the user's
                                  // behalf: an unlisted primary falls back to
                                  // "unknown", not to ids[0].
                                  if (
                                    watchedPrimary &&
                                    !ids.includes(watchedPrimary)
                                  ) {
                                    setValue("parent_host_id", "", {
                                      shouldDirty: true,
                                    });
                                  }
                                }}
                                getKey={(h) => h.id}
                                searchText={(h) => h.hostname}
                                sortBy={(a, b) =>
                                  a.hostname.localeCompare(
                                    b.hostname,
                                    undefined,
                                    { sensitivity: "base" }
                                  )
                                }
                                getTitle={(h) => h.hostname}
                                getDescription={(h) => {
                                  const c = h.cluster_id
                                    ? allClusters.find(
                                        (x) => x.id === h.cluster_id
                                      )
                                    : undefined;
                                  return (
                                    [c?.name, h.description]
                                      .filter(Boolean)
                                      .join(" · ") || undefined
                                  );
                                }}
                                renderChip={(h) => h.hostname}
                                placeholder="Add a placement node…"
                                emptyPlaceholder="No physical hosts available"
                              />
                              {field.value.length > 0 && (
                                <div
                                  className="mt-3 flex flex-col gap-1.5"
                                  role="radiogroup"
                                  aria-label="Primary node"
                                >
                                  <span className="text-[10px] uppercase tracking-[0.18em] text-default-500 pl-1">
                                    Primary node
                                  </span>
                                  <p className="text-[11px] text-default-500/80 pl-1 -mt-0.5">
                                    The node this VM currently runs on; the
                                    others are failover candidates. Leave it
                                    unknown when HA decides.
                                  </p>
                                  {field.value.map((pid) => {
                                    const h = parentCandidates.find(
                                      (x) => x.id === pid
                                    );
                                    const isPrimary = watchedPrimary === pid;
                                    return (
                                      <button
                                        key={pid}
                                        type="button"
                                        role="radio"
                                        aria-checked={isPrimary}
                                        onClick={() =>
                                          setValue("parent_host_id", pid, {
                                            shouldDirty: true,
                                          })
                                        }
                                        className={
                                          "flex items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left text-sm transition-colors " +
                                          (isPrimary
                                            ? "border-primary/50 bg-primary/10 text-foreground"
                                            : "border-foreground/[0.08] bg-foreground/[0.02] text-default-500 hover:text-foreground hover:bg-foreground/[0.04]")
                                        }
                                      >
                                        <span
                                          className={
                                            "flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors " +
                                            (isPrimary
                                              ? "border-primary"
                                              : "border-default-400")
                                          }
                                        >
                                          {isPrimary && (
                                            <span className="h-2 w-2 rounded-full bg-primary" />
                                          )}
                                        </span>
                                        <span className="font-mono">
                                          {h?.hostname ?? pid}
                                        </span>
                                        {isPrimary && (
                                          <span className="ml-auto text-[10px] uppercase tracking-wider text-primary">
                                            Primary
                                          </span>
                                        )}
                                      </button>
                                    );
                                  })}
                                  {/* "Unknown" is a real answer, not an empty
                                      field: under HA the current node changes
                                      without anyone editing this form. */}
                                  <button
                                    type="button"
                                    role="radio"
                                    aria-checked={!watchedPrimary}
                                    onClick={() =>
                                      setValue("parent_host_id", "", {
                                        shouldDirty: true,
                                      })
                                    }
                                    className={
                                      "flex items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left text-sm transition-colors " +
                                      (!watchedPrimary
                                        ? "border-primary/50 bg-primary/10 text-foreground"
                                        : "border-foreground/[0.08] bg-foreground/[0.02] text-default-500 hover:text-foreground hover:bg-foreground/[0.04]")
                                    }
                                  >
                                    <span
                                      className={
                                        "flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors " +
                                        (!watchedPrimary
                                          ? "border-primary"
                                          : "border-default-400")
                                      }
                                    >
                                      {!watchedPrimary && (
                                        <span className="h-2 w-2 rounded-full bg-primary" />
                                      )}
                                    </span>
                                    <span>Unknown / managed by HA</span>
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                        />
                      )}
                    </div>
                  )}

                  {/* Type (physical / virtual) — switch style. The wire
                      model is still the string enum `kind`, but the UI
                      reads as "is it a VM? yes/no". */}
                  <div>
                    <label className={fieldLabel}>Type</label>
                    <Controller
                      control={control}
                      name="kind"
                      render={({ field }) => {
                        const isVirtual = field.value === "virtual";
                        return (
                          <div className="flex items-center justify-between gap-4 p-4 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06]">
                            <div className="flex items-center gap-3">
                              <div className="w-9 h-9 rounded-xl bg-foreground/[0.04] border border-foreground/[0.06] flex items-center justify-center text-default-500">
                                {isVirtual ? (
                                  <Cpu size={16} strokeWidth={1.75} />
                                ) : (
                                  <HardDrive size={16} strokeWidth={1.75} />
                                )}
                              </div>
                              <div className="leading-tight">
                                <p className="text-sm font-medium">
                                  {isVirtual ? "Virtual machine" : "Physical host"}
                                </p>
                                <p className="text-xs text-default-500 mt-0.5">
                                  {isVirtual
                                    ? "Runs on a hypervisor or container"
                                    : "Bare-metal device or appliance"}
                                </p>
                              </div>
                            </div>
                            <Switch
                              size="md"
                              color="primary"
                              isSelected={isVirtual}
                              onValueChange={(v) =>
                                field.onChange(v ? "virtual" : "physical")
                              }
                              aria-label="Virtual machine"
                            />
                          </div>
                        );
                      }}
                    />
                  </div>

                  {/* Interfaces — managed in BOTH modes. In edit mode these
                      are persisted interfaces; in create mode they're staged
                      locally and saved right after the host is created. */}
                  {(!isEdit || host) && (
                    <div className="pt-5 mt-1 border-t border-foreground/[0.05] space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1">
                          Interfaces{" "}
                          <span className="text-default-400 font-mono normal-case tracking-normal">
                            ({displayIfaces.length})
                          </span>
                        </h3>
                        <div className="flex items-center gap-2">
                          {multiSiteNetworks && hostSiteId && (
                            <ShowAllSitesToggle
                              isSelected={showAllSites}
                              onValueChange={setShowAllSites}
                              isDisabled={!canWrite}
                            />
                          )}
                          {isEdit && selectedIfaceIds.size >= 2 && canWrite && (
                            <Button
                              type="button"
                              size="sm"
                              variant="flat"
                              color="primary"
                              startContent={<Layers size={14} />}
                              className="!rounded-full font-medium"
                              onPress={() => setBondCreateOpen(true)}
                            >
                              Bond {selectedIfaceIds.size}
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="flat"
                            startContent={<Plus size={14} />}
                            className="!rounded-full bg-foreground/[0.04] border border-foreground/[0.06] text-default-400 hover:text-foreground hover:bg-foreground/[0.07]"
                            onPress={() => {
                              if (isEdit) {
                                // Edit mode keeps the rich sub-modal (it also
                                // wires cabling/bridges against a real id).
                                setEditingIface(null);
                                setEditingStaged(null);
                                setIfaceModalOpen(true);
                              } else {
                                // Create mode edits interfaces inline.
                                setStaged((prev) => [...prev, blankStaged()]);
                              }
                            }}
                            isDisabled={networks.length === 0 || !canWrite}
                          >
                            Add interface
                          </Button>
                        </div>
                      </div>

                      {networks.length === 0 ? (
                        <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-4 text-center text-xs text-default-500">
                          Create a network first to add interfaces.
                        </div>
                      ) : !isEdit ? (
                        <div className="space-y-3">
                          {staged.map((row, i) => (
                            <InlineInterfaceRow
                              key={row.tmpId}
                              row={row}
                              index={i}
                              networkItems={
                                effectiveHostSiteId
                                  ? networks.filter(
                                      (n) => n.site_id === effectiveHostSiteId
                                    )
                                  : networks
                              }
                              siteNameById={siteNameById}
                              canWrite={canWrite}
                              onChange={(patch) =>
                                handleStagedChange(row.tmpId, patch)
                              }
                              onRemove={() => removeStaged(row.tmpId)}
                            />
                          ))}
                          {staged.length === 0 && (
                            <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-4 text-center text-xs text-default-500">
                              No interfaces yet — add one to attach this host to
                              a network.
                            </div>
                          )}
                          {stagedError && (
                            <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                              {stagedError}
                            </div>
                          )}
                        </div>
                      ) : interfacesQuery.isLoading ? (
                        <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-4 text-center text-xs text-default-500">
                          Loading interfaces…
                        </div>
                      ) : displayIfaces.length === 0 ? (
                        <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-4 text-center text-xs text-default-500">
                          {isEdit
                            ? "No interfaces yet on this host"
                            : "No interfaces added yet"}
                        </div>
                      ) : (
                        <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] divide-y divide-foreground/[0.05] overflow-hidden">
                          {displayIfaces.map((row) => {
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
                            const linkPortInfo = link
                              ? portInfo.get(link.port_id)
                              : undefined;
                            // Virtual wiring: intra-host bridge pointer +
                            // (VMs) bridge attachments on parent nodes.
                            const bridgedToIface = iface?.bridged_to_interface_id
                              ? ifaceById.get(iface.bridged_to_interface_id)
                              : undefined;
                            const ifaceBridges = iface
                              ? (bridgesByVmIface.get(iface.id) ?? [])
                              : [];
                            const hasConnection =
                              !!linkPortInfo ||
                              !!bridgedToIface ||
                              ifaceBridges.length > 0;
                            return (
                              <div
                                key={row.key}
                                className="px-4 py-3 flex items-start gap-3 hover:bg-foreground/[0.025] transition-colors group"
                              >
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
                                    aria-label={`Select ${row.name}`}
                                  />
                                )}
                                <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                                  {/* Row 1: name + IP + tagged */}
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <div className="flex items-center gap-1.5">
                                      <Cable
                                        size={12}
                                        className="text-default-400 shrink-0"
                                      />
                                      <span className="font-mono text-xs font-medium">
                                        {row.name}
                                      </span>
                                    </div>
                                    <span className="font-mono text-xs text-foreground/90">
                                      {row.ip ||
                                        (row.addressing === "dhcp"
                                          ? "DHCP"
                                          : "—")}
                                    </span>
                                    {row.tagged && (
                                      <span className="text-[9px] uppercase tracking-wider text-warning font-medium px-1.5 py-0.5 rounded-full bg-warning/15 border border-warning/30">
                                        tagged
                                      </span>
                                    )}
                                    {ifaceBond && (
                                      <span className="inline-flex items-center gap-1 text-[9px] uppercase tracking-wider text-secondary font-medium px-1.5 py-0.5 rounded-full bg-secondary/15 border border-secondary/30">
                                        <Layers size={9} />
                                        {ifaceBond.name} · {ifaceBond.mode}
                                      </span>
                                    )}
                                    {iface?.represents_bond_id && (
                                      <span
                                        className="inline-flex items-center gap-1 text-[9px] uppercase tracking-wider text-primary font-medium px-1.5 py-0.5 rounded-full bg-primary/15 border border-primary/30"
                                        title="This interface is the bond itself — its IP is set on the bond; remove the bond to remove it."
                                      >
                                        <Layers size={9} />
                                        bond
                                      </span>
                                    )}
                                  </div>
                                  {/* Row 2: network subnet (omitted when the
                                      interface isn't on a network) */}
                                  {network && (
                                    <div className="flex items-center gap-1.5 text-default-400 pl-[18px]">
                                      <ArrowRight size={11} className="shrink-0" />
                                      <span className="font-mono text-xs break-all">
                                        {network.subnet}
                                      </span>
                                    </div>
                                  )}
                                  {/* Row 3 (edit): connections — the physical
                                      cable plus the Proxmox-style virtual
                                      chain (device → vmbr0 → vlan69). */}
                                  {isEdit && (
                                    <div className="pl-[18px] flex flex-col gap-0.5">
                                      {linkPortInfo && iface && (
                                        <span className="inline-flex items-center gap-1.5 text-[11px] text-foreground/80">
                                          <ArrowRight
                                            size={11}
                                            className="text-primary shrink-0"
                                          />
                                          <span className="font-mono">
                                            {linkPortInfo.applianceName} · port{" "}
                                            {linkPortInfo.number}
                                          </span>
                                          {canWrite && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                ifaceUnlinkMutation.mutate(
                                                  iface.id
                                                )
                                              }
                                              className="text-default-400 hover:text-danger transition-colors"
                                              aria-label="Disconnect cable"
                                              title="Disconnect cable"
                                            >
                                              <Unplug size={11} />
                                            </button>
                                          )}
                                        </span>
                                      )}
                                      {bridgedToIface && iface && (
                                        <span className="inline-flex items-center gap-1.5 text-[11px] text-foreground/80">
                                          <ArrowRight
                                            size={11}
                                            className="text-secondary shrink-0"
                                          />
                                          <span className="font-mono">
                                            bridged to {bridgedToIface.name}
                                          </span>
                                          {canWrite && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                unbridgeMutation.mutate(iface.id)
                                              }
                                              className="text-default-400 hover:text-danger transition-colors"
                                              aria-label="Remove bridge"
                                              title="Remove bridge"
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
                                              className="inline-flex items-center gap-1.5 text-[11px] text-foreground/80"
                                            >
                                              <ArrowRight
                                                size={11}
                                                className="text-secondary shrink-0"
                                              />
                                              <span className="font-mono">
                                                virtually connected to{" "}
                                                {bridgeIface.name}
                                                {node
                                                  ? ` (${node.hostname})`
                                                  : ""}
                                                {chainEnd
                                                  ? ` → bridged to ${chainEnd.name}`
                                                  : ""}
                                              </span>
                                              {canWrite && (
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    detachBridgeMutation.mutate({
                                                      vmInterfaceId: iface.id,
                                                      bridgeInterfaceId:
                                                        bridgeIfaceId,
                                                    })
                                                  }
                                                  className="text-default-400 hover:text-danger transition-colors"
                                                  aria-label="Detach bridge"
                                                  title="Detach bridge"
                                                >
                                                  <Unplug size={11} />
                                                </button>
                                              )}
                                            </span>
                                          );
                                        })}
                                      {!hasConnection && (
                                        <span className="text-default-400/60 italic text-[11px]">
                                          Not connected
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  {/* Connect stays available even when cabled
                                      — virtual connections (bridges) coexist
                                      with the physical cable; each line above
                                      has its own inline disconnect. */}
                                  {isEdit &&
                                    iface &&
                                    (
                                      <ReadOnlyTooltip show={!canWrite}>
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="light"
                                          radius="full"
                                          className="h-7 px-2 min-w-0 text-default-400 hover:text-primary"
                                          isDisabled={!canWrite}
                                          onPress={() =>
                                            setConnectingInterfaceId(iface.id)
                                          }
                                          startContent={<Cable size={13} />}
                                        >
                                          <span className="text-[11px]">
                                            Connect
                                          </span>
                                        </Button>
                                      </ReadOnlyTooltip>
                                    )}
                                  <Button
                                    type="button"
                                    isIconOnly
                                    size="sm"
                                    radius="full"
                                    variant="light"
                                    className="h-7 w-7 min-w-7 text-default-400 hover:text-foreground"
                                    isDisabled={!canWrite}
                                    onPress={row.onEdit}
                                    aria-label={`Edit ${row.name}`}
                                  >
                                    <Pencil size={13} />
                                  </Button>
                                  {!iface?.represents_bond_id && (
                                    <Button
                                      type="button"
                                      isIconOnly
                                      size="sm"
                                      radius="full"
                                      variant="light"
                                      color="danger"
                                      className="h-7 w-7 min-w-7"
                                      isDisabled={!canWrite}
                                      onPress={row.onDelete}
                                      aria-label={`Delete ${row.name}`}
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
                    </div>
                  )}

                  {/* Bonds (edit mode) */}
                  {isEdit && myBonds.length > 0 && (
                    <div className="pt-5 mt-1 border-t border-foreground/[0.05] space-y-3">
                      <h3 className="text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 inline-flex items-center gap-1.5">
                        <Layers size={12} /> Bonds{" "}
                        <span className="text-default-400 font-mono normal-case tracking-normal">
                          ({myBonds.length})
                        </span>
                      </h3>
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
                                {bond.ip && (
                                  <>
                                    <span className="font-mono text-foreground/90">
                                      {bond.ip}
                                    </span>
                                    {" · "}
                                  </>
                                )}
                                {bond.member_ids.length} interfaces
                                {bond.mode === "active-backup" &&
                                  bond.member_ids[0] && (
                                    <>
                                      {" · primary "}
                                      <span className="font-mono text-foreground/80">
                                        {ifaceById.get(bond.member_ids[0])?.name ??
                                          "?"}
                                      </span>
                                    </>
                                  )}
                              </p>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <ReadOnlyTooltip show={!canWrite}>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="light"
                                  radius="full"
                                  className="h-7 px-2 min-w-0 text-default-400 hover:text-primary"
                                  isDisabled={!canWrite}
                                  onPress={() => setConnectingBond(bond)}
                                  startContent={<Cable size={13} />}
                                >
                                  <span className="text-[11px]">Connect</span>
                                </Button>
                              </ReadOnlyTooltip>
                              <Button
                                type="button"
                                isIconOnly
                                size="sm"
                                radius="full"
                                variant="light"
                                className="h-7 w-7 min-w-7 text-default-400 hover:text-foreground"
                                isDisabled={!canWrite}
                                onPress={() => setEditingBond(bond)}
                                aria-label={`Edit bond ${bond.name}`}
                              >
                                <Pencil size={13} />
                              </Button>
                              <Button
                                type="button"
                                isIconOnly
                                size="sm"
                                radius="full"
                                variant="light"
                                color="danger"
                                className="h-7 w-7 min-w-7"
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
                    </div>
                  )}

                  {/* Live connection preview (read-only) */}
                  {isEdit && host && (
                    <div className="pt-5 mt-1 border-t border-foreground/[0.05] space-y-3">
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
                        Preview
                      </button>
                      {previewOpen && (
                        <ConnectionPreview
                          focalName={host.hostname}
                          focalKind="host"
                          members={previewMembers}
                          bonds={previewBonds}
                        />
                      )}
                    </div>
                  )}

                  {mutation.isError && (
                    <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                      {formatApiError(mutation.error)}
                    </div>
                  )}

                  {isEdit && host && (
                    <div className="pt-4 mt-1 border-t border-foreground/[0.05] grid grid-cols-2 gap-4">
                      <Tooltip
                        content={format(new Date(host.created_at), "PPpp")}
                        delay={300}
                        radius="md"
                        classNames={{
                          content:
                            "bg-content1/95 border border-foreground/[0.08]",
                        }}
                      >
                        <div className="flex flex-col gap-1 cursor-default">
                          <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
                            Created
                          </span>
                          <span className="text-sm text-default-500 leading-tight">
                            {formatDistanceToNow(new Date(host.created_at), {
                              addSuffix: true,
                            })}
                          </span>
                        </div>
                      </Tooltip>
                      <Tooltip
                        content={format(new Date(host.updated_at), "PPpp")}
                        delay={300}
                        radius="md"
                        classNames={{
                          content:
                            "bg-content1/95 border border-foreground/[0.08]",
                        }}
                      >
                        <div className="flex flex-col gap-1 cursor-default">
                          <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
                            Updated
                          </span>
                          <span className="text-sm text-default-500 leading-tight">
                            {formatDistanceToNow(new Date(host.updated_at), {
                              addSuffix: true,
                            })}
                          </span>
                        </div>
                      </Tooltip>
                    </div>
                  )}
                </form>
              </ModalBody>

              <ModalFooter className="pt-4 flex items-center justify-between">
                <div>
                  {isEdit && (
                    <ReadOnlyTooltip show={!canWrite}>
                      <Button
                        type="button"
                        variant="light"
                        color="danger"
                        className="!rounded-2xl"
                        startContent={<Trash2 size={14} />}
                        isLoading={deleteMutation.isPending}
                        isDisabled={!canWrite}
                        onPress={onDeleteClick}
                      >
                        Delete
                      </Button>
                    </ReadOnlyTooltip>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="light"
                    className="!rounded-2xl"
                    onPress={close}
                  >
                    Cancel
                  </Button>
                  <ReadOnlyTooltip show={!canWrite}>
                    <Button
                      type="submit"
                      form="host-form"
                      color="primary"
                      className="!rounded-2xl shadow-glow-sm font-medium"
                      isLoading={isSubmitting || mutation.isPending}
                      isDisabled={!canWrite}
                    >
                      {isEdit ? "Save changes" : "Create host"}
                    </Button>
                  </ReadOnlyTooltip>
                </div>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      <SiteMigrationConfirm
        pending={siteGuard.pending}
        onConfirm={siteGuard.confirm}
        onClose={siteGuard.cancel}
      />

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={host ? `Delete "${host.hostname}"?` : "Delete host?"}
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
          hostSiteId={effectiveHostSiteId}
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
            ? `Delete interface "${confirmDeleteIface.name}"?`
            : "Delete interface?"
        }
        description={
          <>
            The interface{" "}
            {confirmDeleteIface?.ip && (
              <span className="text-foreground font-mono font-medium">
                {confirmDeleteIface.ip}
              </span>
            )}{" "}
            will be permanently removed. This action cannot be undone.
          </>
        }
        confirmLabel="Delete interface"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={ifaceDeleteMutation.isPending}
      />

      {/* Connect a single interface: appliance port (cable) and/or a
          Proxmox-style virtual connection (edit mode) */}
      {isEdit && host && (
        <ConnectInterfaceModal
          isOpen={!!connectingInterfaceId}
          onClose={() => setConnectingInterfaceId(null)}
          sourceInterface={
            hostInterfaces.find((i) => i.id === connectingInterfaceId) ?? null
          }
          sourceHost={host}
          appliances={appliances}
          interfaces={allInterfaces}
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
          hostSiteId={hostSiteId}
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
        hostSiteId={hostSiteId}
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
        isOpen={!!confirmDeleteBond}
        onClose={() => setConfirmDeleteBond(null)}
        onConfirm={() => {
          if (confirmDeleteBond) bondDeleteMutation.mutate(confirmDeleteBond.id);
        }}
        title={
          confirmDeleteBond
            ? `Remove bond "${confirmDeleteBond.name}"?`
            : "Remove bond?"
        }
        description={
          <>
            The bond is removed and its interfaces are ungrouped. Any cables on
            those interfaces are kept.
          </>
        }
        confirmLabel="Remove bond"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={bondDeleteMutation.isPending}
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
