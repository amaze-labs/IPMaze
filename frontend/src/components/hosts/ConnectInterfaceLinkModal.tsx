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

import { Host, Interface, Network } from "@/api/schemas";
import { linkInterface, attachBridge } from "@/api/endpoints/hostLinks";
import { ApiError } from "@/api/client";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";

interface ConnectInterfaceLinkModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The host interface being connected (the source endpoint). */
  sourceInterface: Interface | null;
  /** The source interface's host — its kind picks the connect mode. */
  sourceHost: Host | null;
  interfaces: Interface[];
  hosts: Host[];
  networks: Network[];
  /** Interface ids already cabled anywhere — filtered out in PHYSICAL mode. */
  connectedInterfaceIds: Set<string>;
  /** Bridges this source VM interface is already attached to — excluded in
   *  BRIDGE mode (many-to-many otherwise). */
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

export function ConnectInterfaceLinkModal({
  isOpen,
  onClose,
  sourceInterface,
  sourceHost,
  interfaces,
  hosts,
  networks,
  connectedInterfaceIds,
  attachedBridgeIds,
}: ConnectInterfaceLinkModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();

  const [peerId, setPeerId] = useState<string>("");

  useEffect(() => {
    if (isOpen) setPeerId("");
  }, [isOpen]);

  // VM interfaces attach to a "virtual bridge" on a parent node (#75);
  // physical-host interfaces make a point-to-point cable (#74).
  const isVm = sourceHost?.kind === "virtual";
  const parentIds = useMemo(
    () => new Set(sourceHost?.parent_host_ids ?? []),
    [sourceHost],
  );

  const hostsById = useMemo(
    () => new Map(hosts.map((h) => [h.id, h])),
    [hosts],
  );
  const networksById = useMemo(
    () => new Map(networks.map((n) => [n.id, n])),
    [networks],
  );

  const candidates = useMemo(() => {
    if (!sourceInterface) return [];
    if (isVm) {
      // Bridge mode: interfaces on the VM's parent nodes, excluding ones this
      // VM interface is already attached to. Many-to-many → no cabled-once
      // filter, and the source can already have other attachments.
      return interfaces.filter(
        (i) =>
          parentIds.has(i.host_id) &&
          i.host_id !== sourceHost?.id &&
          i.id !== sourceInterface.id &&
          !attachedBridgeIds.has(i.id),
      );
    }
    // Physical mode: any free interface on another host.
    return interfaces.filter(
      (i) =>
        i.id !== sourceInterface.id &&
        i.host_id !== sourceInterface.host_id &&
        !connectedInterfaceIds.has(i.id),
    );
  }, [
    interfaces,
    sourceInterface,
    sourceHost,
    isVm,
    parentIds,
    attachedBridgeIds,
    connectedInterfaceIds,
  ]);

  const ifaceLabel = (i: Interface) => {
    const host = hostsById.get(i.host_id);
    return `${host?.hostname ?? "host"} · ${i.name}`;
  };
  const ifaceDesc = (i: Interface) => {
    const net = i.network_id ? networksById.get(i.network_id) : undefined;
    return [i.ip, net?.subnet].filter(Boolean).join("  ·  ");
  };

  const mutation = useMutation({
    mutationFn: async () => {
      if (!sourceInterface) throw new Error("No interface selected");
      if (isVm) return attachBridge(sourceInterface.id, peerId);
      return linkInterface(sourceInterface.id, peerId);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      queryClient.invalidateQueries({ queryKey: ["topology"] });
      if (isVm) {
        queryClient.invalidateQueries({ queryKey: ["interface-bridges"] });
      } else {
        queryClient.invalidateQueries({ queryKey: ["host-links"] });
      }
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
      size="lg"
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
                {isVm ? "Connect to bridge" : "Connect interface"}
              </span>
              <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
                {sourceInterface ? sourceInterface.name : "Connect"}
              </span>
            </ModalHeader>

            <ModalBody className="py-5">
              <div className="space-y-5">
                <div>
                  <label htmlFor="connect-peer-iface" className={fieldLabel}>
                    {isVm ? "Bridge on a parent node" : "Peer host interface"}
                  </label>
                  <EntityAutocomplete<Interface>
                    id="connect-peer-iface"
                    ariaLabel={
                      isVm ? "Bridge interface" : "Peer host interface"
                    }
                    items={candidates}
                    value={peerId}
                    onChange={(id) => setPeerId(id ?? "")}
                    getKey={(i) => i.id}
                    searchText={(i) => `${ifaceLabel(i)} ${ifaceDesc(i)}`}
                    sortBy={(a, b) =>
                      ifaceLabel(a).localeCompare(ifaceLabel(b), undefined, {
                        sensitivity: "base",
                      })
                    }
                    getTitle={(i) => ifaceLabel(i)}
                    getDescription={(i) => (
                      <span className="font-mono">{ifaceDesc(i)}</span>
                    )}
                    placeholder={
                      isVm ? "Select a bridge interface" : "Select a host interface"
                    }
                    emptyPlaceholder={
                      isVm
                        ? "No bridges on this VM's parent nodes"
                        : "No free interfaces on other hosts"
                    }
                  />
                </div>

                <p className="text-[11px] text-default-500 pl-1 inline-flex items-center gap-1.5">
                  {isVm ? (
                    <NetworkIcon size={12} />
                  ) : (
                    <Cable size={12} />
                  )}
                  {isVm
                    ? "Only interfaces on this VM's parent nodes are shown; a VM interface can attach to a bridge on each node."
                    : "Interfaces on this host and already-connected interfaces are hidden."}
                </p>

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
                  isLoading={mutation.isPending}
                  isDisabled={!canWrite || !peerId}
                  onPress={() => mutation.mutate()}
                  startContent={
                    isVm ? <NetworkIcon size={15} /> : <Cable size={15} />
                  }
                >
                  {isVm ? "Attach" : "Connect"}
                </Button>
              </ReadOnlyTooltip>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
