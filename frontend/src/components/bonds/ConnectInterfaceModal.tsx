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
import { Cable } from "lucide-react";

import { AppliancePort, NetworkAppliance } from "@/api/schemas";
import { linkPort } from "@/api/endpoints/appliances";
import { ApiError } from "@/api/client";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { invalidateWiring } from "@/components/bonds/wiring";

interface ConnectInterfaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The host interface being cabled. */
  interfaceId: string | null;
  appliances: NetworkAppliance[];
  /** Port ids already cabled anywhere — filtered out of the picker. */
  connectedPortIds: Set<string>;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

function formatApiError(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) {
    return err.message || "That endpoint is already connected.";
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export function ConnectInterfaceModal({
  isOpen,
  onClose,
  interfaceId,
  appliances,
  connectedPortIds,
}: ConnectInterfaceModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const [applianceId, setApplianceId] = useState("");
  const [portId, setPortId] = useState("");

  useEffect(() => {
    if (isOpen) {
      setApplianceId("");
      setPortId("");
    }
  }, [isOpen]);

  const freePorts = useMemo(() => {
    const appl = appliances.find((a) => a.id === applianceId);
    if (!appl) return [] as AppliancePort[];
    return [...appl.ports]
      .filter((p) => !connectedPortIds.has(p.id))
      .sort((a, b) => a.number - b.number);
  }, [appliances, applianceId, connectedPortIds]);

  const mutation = useMutation({
    mutationFn: async () => {
      if (!interfaceId) throw new Error("No interface");
      return linkPort(applianceId, portId, {
        peer_interface_id: interfaceId,
      });
    },
    onSuccess: () => {
      invalidateWiring(queryClient);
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
              <span className="text-xl font-semibold tracking-tight leading-tight">
                Cable to an appliance port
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
                  isDisabled={!canWrite || !portId}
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
