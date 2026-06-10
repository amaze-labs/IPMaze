import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Cable, Network as NetworkIcon } from "lucide-react";

import {
  AppliancePort,
  Host,
  Interface,
  NetworkAppliance,
} from "@/api/schemas";
import { linkPort } from "@/api/endpoints/appliances";
import { updateInterface } from "@/api/endpoints/interfaces";
import { attachBridge } from "@/api/endpoints/hostLinks";
import { ApiError } from "@/api/client";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { invalidateWiring } from "@/components/bonds/wiring";

interface ConnectInterfaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The host interface being connected. */
  sourceInterface: Interface | null;
  /** Its host — a VM additionally offers parent-node bridges. */
  sourceHost: Host | null;
  appliances: NetworkAppliance[];
  /** Every interface in scope (virtual-connection candidates). */
  interfaces: Interface[];
  hosts: Host[];
  /** Port ids already cabled anywhere — filtered out of the picker. */
  connectedPortIds: Set<string>;
  /** Bridges this VM interface is already attached to — excluded. */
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
  attachedBridgeIds,
}: ConnectInterfaceModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const [applianceId, setApplianceId] = useState("");
  const [portId, setPortId] = useState("");
  // Separate dropdown: a Proxmox-style virtual connection. Same-host target →
  // "bridged to" (vmbr0 → vlan69); parent-node target (VM only) → bridge
  // attachment (device → vmbr0).
  const [virtualPeerId, setVirtualPeerId] = useState("");

  useEffect(() => {
    if (isOpen) {
      setApplianceId("");
      setPortId("");
      setVirtualPeerId("");
    }
  }, [isOpen]);

  const hostsById = useMemo(
    () => new Map(hosts.map((h) => [h.id, h])),
    [hosts],
  );

  const freePorts = useMemo(() => {
    const appl = appliances.find((a) => a.id === applianceId);
    if (!appl) return [] as AppliancePort[];
    return [...appl.ports]
      .filter((p) => !connectedPortIds.has(p.id))
      .sort((a, b) => a.number - b.number);
  }, [appliances, applianceId, connectedPortIds]);

  // Virtual-connection candidates: interfaces on the SAME host ("bridged to",
  // replacing any current pointer) and — for VMs — interfaces on the eligible
  // parent nodes (bridge attachment, many-to-many, minus existing ones).
  const isVm = sourceHost?.kind === "virtual";
  const parentIds = useMemo(
    () => new Set(sourceHost?.parent_host_ids ?? []),
    [sourceHost],
  );
  const virtualCandidates = useMemo(() => {
    if (!sourceInterface) return [];
    return interfaces.filter((i) => {
      if (i.id === sourceInterface.id) return false;
      if (i.host_id === sourceInterface.host_id) {
        // Same host: offer everything except the current bridged-to target
        // (already connected — detach it from the row).
        return i.id !== sourceInterface.bridged_to_interface_id;
      }
      // Other hosts: only a VM's parent nodes qualify (virtual bridges).
      return isVm && parentIds.has(i.host_id) && !attachedBridgeIds.has(i.id);
    });
  }, [interfaces, sourceInterface, isVm, parentIds, attachedBridgeIds]);

  const isSameHost = (i: Interface) => i.host_id === sourceInterface?.host_id;
  const virtualTitle = (i: Interface) => {
    if (isSameHost(i)) return i.name;
    const h = hostsById.get(i.host_id);
    return `${h?.hostname ?? "host"} · ${i.name}`;
  };
  const virtualDesc = (i: Interface) =>
    [
      isSameHost(i) ? "bridged to · this host" : "virtual bridge · parent node",
      i.ip ?? undefined,
    ]
      .filter(Boolean)
      .join("  ·  ");

  const mutation = useMutation({
    mutationFn: async () => {
      if (!sourceInterface) throw new Error("No interface");
      // Both sections are independent — apply whichever the user filled.
      if (portId) {
        await linkPort(applianceId, portId, {
          peer_interface_id: sourceInterface.id,
        });
      }
      if (virtualPeerId) {
        const peer = interfaces.find((i) => i.id === virtualPeerId);
        if (peer && peer.host_id === sourceInterface.host_id) {
          // Intra-host: vmbr0 → vlan69.
          await updateInterface(sourceInterface.id, {
            bridged_to_interface_id: virtualPeerId,
          });
        } else {
          // VM device → bridge on a parent node (#75).
          await attachBridge(sourceInterface.id, virtualPeerId);
        }
      }
    },
    onSuccess: () => {
      invalidateWiring(queryClient);
      queryClient.invalidateQueries({ queryKey: ["interface-bridges"] });
      onClose();
    },
  });

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      backdrop="blur"
      size="md"
      placement="center"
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
                        `Port ${p.number} ${p.label ?? ""} ${p.role}`
                      }
                      sortBy={(a, b) => a.number - b.number}
                      getTitle={(p) => (
                        <span>
                          Port {p.number}
                          {p.label ? ` · ${p.label}` : ""}
                        </span>
                      )}
                      getDescription={(p) =>
                        [p.speed, p.media, p.role].filter(Boolean).join("  ·  ")
                      }
                      placeholder="Select a free port"
                      emptyPlaceholder="No free ports on this appliance"
                    />
                  </div>
                )}
                <p className="text-[11px] text-default-500 pl-1">
                  Already-connected ports are hidden.
                </p>

                {/* Proxmox-style virtual connection: device → vmbr0 → vlan69.
                    A separate dropdown, independent from physical cabling. */}
                <div className="pt-3 border-t border-foreground/[0.06]">
                  <label htmlFor="ci-virtual" className={fieldLabel}>
                    Virtual connection{" "}
                    <span className="text-default-500 normal-case tracking-normal">
                      (optional)
                    </span>
                  </label>
                  <EntityAutocomplete<Interface>
                    id="ci-virtual"
                    ariaLabel="Virtual connection"
                    items={virtualCandidates}
                    value={virtualPeerId}
                    onChange={(id) => setVirtualPeerId(id ?? "")}
                    getKey={(i) => i.id}
                    searchText={(i) => `${virtualTitle(i)} ${virtualDesc(i)}`}
                    sortBy={(a, b) =>
                      virtualTitle(a).localeCompare(virtualTitle(b), undefined, {
                        sensitivity: "base",
                      })
                    }
                    getTitle={(i) => (
                      <span className="font-mono">{virtualTitle(i)}</span>
                    )}
                    getDescription={(i) => virtualDesc(i)}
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
                      ? "Pick a bridge on this host or on a parent node — e.g. device → vmbr0 → vlan69."
                      : "Pick another interface on this host to bridge to — e.g. vmbr0 → vlan69."}
                  </p>
                </div>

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
                  isDisabled={!canWrite || (!portId && !virtualPeerId)}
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
