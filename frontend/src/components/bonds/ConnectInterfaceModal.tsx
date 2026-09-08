import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Select,
  SelectItem,
} from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Cable, Network as NetworkIcon, Server } from "lucide-react";

import {
  AppliancePort,
  Host,
  Interface,
  NetworkAppliance,
} from "@/api/schemas";
import { linkPort } from "@/api/endpoints/appliances";
import { updateInterface } from "@/api/endpoints/interfaces";
import { attachBridge, linkInterface } from "@/api/endpoints/hostLinks";
import { ApiError } from "@/api/client";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { invalidateWiring } from "@/components/bonds/wiring";
import { portName } from "@/lib/ports";

// The three ways an interface can be connected. The first two are real
// (point-to-point) cables; the third is a logical Proxmox-style bridge.
type ConnMode = "appliance" | "host" | "bridge";

const MODE_LABEL: Record<ConnMode, string> = {
  appliance: "Physical — appliance port",
  host: "Physical — host interface",
  bridge: "Virtual — bridge",
};

interface ConnectInterfaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The host interface being connected. */
  sourceInterface: Interface | null;
  /** Its host — a VM additionally offers parent-node bridges. */
  sourceHost: Host | null;
  appliances: NetworkAppliance[];
  /** Every interface in scope (host-interface / bridge candidates). */
  interfaces: Interface[];
  hosts: Host[];
  /** Appliance port ids already cabled anywhere — filtered out. */
  connectedPortIds: Set<string>;
  /**
   * Interface ids already cabled point-to-point (appliance peer OR host link).
   * Used ONLY for the "host interface" mode (cabled-once); bridges are
   * many-to-many and ignore this.
   */
  connectedInterfaceIds: Set<string>;
  /** Bridges this VM interface is already attached to — excluded in bridge mode. */
  attachedBridgeIds: Set<string>;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

function formatApiError(err: unknown): string {
  if (err instanceof ApiError && (err.status === 409 || err.status === 422)) {
    return err.message || "That connection isn't allowed.";
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export function ConnectInterfaceModal({
  isOpen,
  onClose,
  sourceInterface,
  sourceHost,
  appliances,
  interfaces,
  hosts,
  connectedPortIds,
  connectedInterfaceIds,
  attachedBridgeIds,
}: ConnectInterfaceModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();

  const [mode, setMode] = useState<ConnMode>("appliance");
  const [applianceId, setApplianceId] = useState("");
  const [portId, setPortId] = useState("");
  const [hostPeerId, setHostPeerId] = useState("");
  const [bridgePeerId, setBridgePeerId] = useState("");

  const reset = () => {
    setApplianceId("");
    setPortId("");
    setHostPeerId("");
    setBridgePeerId("");
  };

  useEffect(() => {
    if (isOpen) {
      setMode("appliance");
      reset();
    }
  }, [isOpen]);

  const hostsById = useMemo(
    () => new Map(hosts.map((h) => [h.id, h])),
    [hosts],
  );

  const isVm = sourceHost?.kind === "virtual";
  const parentIds = useMemo(
    () => new Set(sourceHost?.parent_host_ids ?? []),
    [sourceHost],
  );

  // ---- per-mode candidate lists ----
  const applianceKind = appliances.find((a) => a.id === applianceId)?.kind;
  const freePorts = useMemo(() => {
    const appl = appliances.find((a) => a.id === applianceId);
    if (!appl) return [] as AppliancePort[];
    return [...appl.ports]
      .filter((p) => !connectedPortIds.has(p.id))
      .sort((a, b) => a.number - b.number);
  }, [appliances, applianceId, connectedPortIds]);

  // Host-to-host cable (#74): a free interface on ANOTHER host. Point-to-point,
  // so already-cabled interfaces are excluded.
  const hostCandidates = useMemo(() => {
    if (!sourceInterface) return [];
    return interfaces.filter(
      (i) =>
        i.id !== sourceInterface.id &&
        i.host_id !== sourceInterface.host_id &&
        !connectedInterfaceIds.has(i.id),
    );
  }, [interfaces, sourceInterface, connectedInterfaceIds]);

  // Virtual bridge (#75): same-host interfaces ("bridged to"), or — for VMs —
  // interfaces on the eligible parent nodes (many-to-many, minus existing).
  const bridgeCandidates = useMemo(() => {
    if (!sourceInterface) return [];
    return interfaces.filter((i) => {
      if (i.id === sourceInterface.id) return false;
      if (i.host_id === sourceInterface.host_id) {
        // A bond MEMBER is enslaved to its bond and can't be a bridge port —
        // the bond's own interface (bond0) is the thing to bridge to.
        if (i.bond_id) return false;
        return i.id !== sourceInterface.bridged_to_interface_id;
      }
      return isVm && parentIds.has(i.host_id) && !attachedBridgeIds.has(i.id);
    });
  }, [interfaces, sourceInterface, isVm, parentIds, attachedBridgeIds]);

  const ifaceLabelWithHost = (i: Interface) => {
    const h = hostsById.get(i.host_id);
    return `${h?.hostname ?? "host"} · ${i.name}`;
  };
  const ifaceDesc = (i: Interface) =>
    [i.ip ?? undefined].filter(Boolean).join("  ·  ");

  const bridgeTitle = (i: Interface) =>
    i.host_id === sourceInterface?.host_id ? i.name : ifaceLabelWithHost(i);
  const bridgeDesc = (i: Interface) =>
    [
      i.host_id === sourceInterface?.host_id
        ? "bridged to · this host"
        : "virtual bridge · parent node",
      i.ip ?? undefined,
    ]
      .filter(Boolean)
      .join("  ·  ");

  const mutation = useMutation({
    mutationFn: async () => {
      if (!sourceInterface) throw new Error("No interface");
      if (mode === "appliance") {
        return linkPort(applianceId, portId, {
          peer_interface_id: sourceInterface.id,
        });
      }
      if (mode === "host") {
        return linkInterface(sourceInterface.id, hostPeerId);
      }
      // bridge
      const peer = interfaces.find((i) => i.id === bridgePeerId);
      if (peer && peer.host_id === sourceInterface.host_id) {
        // Intra-host: vmbr0 → vlan69.
        return updateInterface(sourceInterface.id, {
          bridged_to_interface_id: bridgePeerId,
        });
      }
      // VM device → bridge on a parent node.
      return attachBridge(sourceInterface.id, bridgePeerId);
    },
    onSuccess: () => {
      invalidateWiring(queryClient);
      queryClient.invalidateQueries({ queryKey: ["interface-bridges"] });
      queryClient.invalidateQueries({ queryKey: ["host-links"] });
      onClose();
    },
  });

  const canSubmit =
    mode === "appliance"
      ? !!portId
      : mode === "host"
        ? !!hostPeerId
        : !!bridgePeerId;

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      backdrop="blur"
      size="md"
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
            <ModalHeader className="flex flex-col gap-0.5 pb-4">
              <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                Connect interface
              </span>
              <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
                {sourceInterface?.name ?? "Connect"}
              </span>
            </ModalHeader>

            <ModalBody className="py-5">
              <div className="space-y-4">
                {/* Connection type — physical (cable) vs virtual (bridge). */}
                <div>
                  <label htmlFor="ci-mode" className={fieldLabel}>
                    Connection type
                  </label>
                  <Select
                    id="ci-mode"
                    aria-label="Connection type"
                    selectedKeys={[mode]}
                    disallowEmptySelection
                    onSelectionChange={(keys) => {
                      const next = Array.from(keys)[0] as ConnMode | undefined;
                      if (next) {
                        setMode(next);
                        reset();
                      }
                    }}
                    variant="bordered"
                    radius="md"
                  >
                    <SelectItem
                      key="appliance"
                      startContent={<Cable size={14} />}
                    >
                      {MODE_LABEL.appliance}
                    </SelectItem>
                    <SelectItem key="host" startContent={<Server size={14} />}>
                      {MODE_LABEL.host}
                    </SelectItem>
                    <SelectItem
                      key="bridge"
                      startContent={<NetworkIcon size={14} />}
                    >
                      {MODE_LABEL.bridge}
                    </SelectItem>
                  </Select>
                </div>

                {/* --- Physical · appliance port --- */}
                {mode === "appliance" && (
                  <>
                    <div>
                      <label htmlFor="ci-appliance" className={fieldLabel}>
                        Appliance
                      </label>
                      <EntityAutocomplete<NetworkAppliance>
                        id="ci-appliance"
                        ariaLabel="Appliance"
                        items={appliances}
                        value={applianceId}
                        onChange={(id) => {
                          setApplianceId(id ?? "");
                          setPortId("");
                        }}
                        getKey={(a) => a.id}
                        searchText={(a) => a.name}
                        sortBy={(a, b) =>
                          a.name.localeCompare(b.name, undefined, {
                            sensitivity: "base",
                          })
                        }
                        getTitle={(a) => a.name}
                        getDescription={(a) => a.kind}
                        placeholder="Select an appliance"
                        emptyPlaceholder="No appliances"
                      />
                    </div>
                    {applianceId && (
                      <div>
                        <label htmlFor="ci-port" className={fieldLabel}>
                          Port
                        </label>
                        <EntityAutocomplete<AppliancePort>
                          id="ci-port"
                          ariaLabel="Port"
                          items={freePorts}
                          value={portId}
                          onChange={(id) => setPortId(id ?? "")}
                          getKey={(p) => p.id}
                          searchText={(p) =>
                            `${portName(p, applianceKind)} ${p.label ?? ""} ${p.role}`
                          }
                          sortBy={(a, b) => a.number - b.number}
                          getTitle={(p) => (
                            <span>
                              Port {p.number}
                              {p.label ? ` · ${p.label}` : ""}
                            </span>
                          )}
                          getDescription={(p) =>
                            [p.speed, p.media, p.role]
                              .filter(Boolean)
                              .join("  ·  ")
                          }
                          placeholder="Select a free port"
                          emptyPlaceholder="No free ports on this appliance"
                        />
                      </div>
                    )}
                    <p className="text-[11px] text-default-500 pl-1">
                      A physical cable to an appliance port. Already-connected
                      ports are hidden.
                    </p>
                  </>
                )}

                {/* --- Physical · host interface (host-to-host cable) --- */}
                {mode === "host" && (
                  <div>
                    <label htmlFor="ci-host" className={fieldLabel}>
                      Peer host interface
                    </label>
                    <EntityAutocomplete<Interface>
                      id="ci-host"
                      ariaLabel="Peer host interface"
                      items={hostCandidates}
                      value={hostPeerId}
                      onChange={(id) => setHostPeerId(id ?? "")}
                      getKey={(i) => i.id}
                      searchText={(i) =>
                        `${ifaceLabelWithHost(i)} ${ifaceDesc(i)}`
                      }
                      sortBy={(a, b) =>
                        ifaceLabelWithHost(a).localeCompare(
                          ifaceLabelWithHost(b),
                          undefined,
                          { sensitivity: "base" },
                        )
                      }
                      getTitle={(i) => (
                        <span className="font-mono">
                          {ifaceLabelWithHost(i)}
                        </span>
                      )}
                      getDescription={(i) => ifaceDesc(i)}
                      placeholder="Select a host interface"
                      emptyPlaceholder="No free interfaces on other hosts"
                    />
                    <p className="text-[11px] text-default-500 pl-1 pt-1.5">
                      A direct physical cable to another host's interface.
                      Already-cabled interfaces are hidden.
                    </p>
                  </div>
                )}

                {/* --- Virtual · bridge --- */}
                {mode === "bridge" && (
                  <div>
                    <label htmlFor="ci-bridge" className={fieldLabel}>
                      Bridge interface
                    </label>
                    <EntityAutocomplete<Interface>
                      id="ci-bridge"
                      ariaLabel="Bridge interface"
                      items={bridgeCandidates}
                      value={bridgePeerId}
                      onChange={(id) => setBridgePeerId(id ?? "")}
                      getKey={(i) => i.id}
                      searchText={(i) => `${bridgeTitle(i)} ${bridgeDesc(i)}`}
                      sortBy={(a, b) =>
                        bridgeTitle(a).localeCompare(bridgeTitle(b), undefined, {
                          sensitivity: "base",
                        })
                      }
                      getTitle={(i) => (
                        <span className="font-mono">{bridgeTitle(i)}</span>
                      )}
                      getDescription={(i) => bridgeDesc(i)}
                      placeholder="Bridge to a host interface"
                      emptyPlaceholder={
                        isVm
                          ? "No interfaces on this host or its parent nodes"
                          : "No other interfaces on this host"
                      }
                    />
                    <p className="text-[11px] text-default-500 pl-1 pt-1.5 inline-flex items-center gap-1.5">
                      <NetworkIcon size={12} className="shrink-0" />
                      {isVm
                        ? "A logical attachment — bridge to this host or a parent node (e.g. device → vmbr0 → vlan69)."
                        : "A logical attachment to another interface on this host (e.g. vmbr0 → vlan69)."}
                    </p>
                  </div>
                )}

                {mutation.isError && (
                  <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                    {formatApiError(mutation.error)}
                  </div>
                )}
              </div>
            </ModalBody>

            <ModalFooter className="pt-4">
              <Button variant="light" className="!rounded-2xl" onPress={close}>
                Cancel
              </Button>
              <ReadOnlyTooltip show={!canWrite}>
                <Button
                  type="button"
                  color="primary"
                  className="!rounded-2xl shadow-glow-sm font-medium"
                  startContent={<Cable size={15} />}
                  isLoading={mutation.isPending}
                  isDisabled={!canWrite || !canSubmit}
                  onPress={() => mutation.mutate()}
                >
                  Connect
                </Button>
              </ReadOnlyTooltip>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
