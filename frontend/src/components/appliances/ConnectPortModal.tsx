import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Chip,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Cable, Network as NetworkIcon, Server } from "lucide-react";

import {
  AppliancePort,
  Host,
  Interface,
  Network,
  NetworkAppliance,
} from "@/api/schemas";
import { linkPort } from "@/api/endpoints/appliances";
import { ApiError } from "@/api/client";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { portName } from "@/lib/ports";

interface ConnectPortModalProps {
  isOpen: boolean;
  onClose: () => void;
  applianceId: string;
  port: AppliancePort | null;
  interfaces: Interface[];
  hosts: Host[];
  networks: Network[];
  appliances: NetworkAppliance[];
  /** Interface ids already cabled anywhere — filtered out of the picker. */
  connectedInterfaceIds: Set<string>;
  /** Port ids already cabled anywhere — filtered out of the picker. */
  connectedPortIds: Set<string>;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

type TargetType = "interface" | "port";

function formatApiError(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) {
    return err.message || "That endpoint is already connected.";
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export function ConnectPortModal({
  isOpen,
  onClose,
  applianceId,
  port,
  interfaces,
  hosts,
  networks,
  appliances,
  connectedInterfaceIds,
  connectedPortIds,
}: ConnectPortModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();

  const [targetType, setTargetType] = useState<TargetType>("interface");
  const [interfaceId, setInterfaceId] = useState<string>("");
  const [peerApplianceId, setPeerApplianceId] = useState<string>("");
  const [peerPortId, setPeerPortId] = useState<string>("");

  useEffect(() => {
    if (isOpen) {
      setTargetType("interface");
      setInterfaceId("");
      setPeerApplianceId("");
      setPeerPortId("");
    }
  }, [isOpen]);

  const hostsById = useMemo(
    () => new Map(hosts.map((h) => [h.id, h])),
    [hosts],
  );
  const networksById = useMemo(
    () => new Map(networks.map((n) => [n.id, n])),
    [networks],
  );

  // Only interfaces that aren't cabled yet.
  const freeInterfaces = useMemo(
    () => interfaces.filter((i) => !connectedInterfaceIds.has(i.id)),
    [interfaces, connectedInterfaceIds],
  );

  // Other appliances (can't cable a port to its own appliance).
  const otherAppliances = useMemo(
    () => appliances.filter((a) => a.id !== applianceId),
    [appliances, applianceId],
  );

  // The appliance whose port we are cabling, and the peer's — both needed to
  // name a port, since only an AP's port 0 is its intrinsic uplink (#136).
  const sourceKind = appliances.find((a) => a.id === applianceId)?.kind;
  const peerKind = appliances.find((a) => a.id === peerApplianceId)?.kind;

  // Free ports of the selected peer appliance (excluding the source port).
  const peerPorts = useMemo(() => {
    const appl = appliances.find((a) => a.id === peerApplianceId);
    if (!appl) return [];
    return [...appl.ports]
      .filter((p) => !connectedPortIds.has(p.id) && p.id !== port?.id)
      .sort((a, b) => a.number - b.number);
  }, [appliances, peerApplianceId, connectedPortIds, port?.id]);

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
      if (!port) throw new Error("No port selected");
      if (targetType === "interface") {
        return linkPort(applianceId, port.id, { peer_interface_id: interfaceId });
      }
      return linkPort(applianceId, port.id, { peer_port_id: peerPortId });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      queryClient.invalidateQueries({ queryKey: ["appliance", applianceId] });
      queryClient.invalidateQueries({ queryKey: ["appliance-links"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      onClose();
    },
  });

  const canSubmit =
    targetType === "interface" ? !!interfaceId : !!peerPortId;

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
                Connect port
              </span>
              <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
                {port
                  ? portName(port, sourceKind, { withLabel: true })
                  : "Connect"}
              </span>
            </ModalHeader>

            <ModalBody className="py-5">
              <div className="space-y-5">
                {/* Target type toggle */}
                <div>
                  <label className={fieldLabel}>Connect to</label>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { key: "interface", label: "Host interface", icon: Server },
                        { key: "port", label: "Appliance port", icon: NetworkIcon },
                      ] as const
                    ).map(({ key, label, icon: Icon }) => {
                      const selected = targetType === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setTargetType(key)}
                          className={
                            "flex items-center justify-center gap-2 rounded-2xl border p-3 transition-colors " +
                            (selected
                              ? "border-primary/60 bg-primary/10 text-primary"
                              : "border-foreground/[0.08] bg-foreground/[0.03] text-default-500 hover:text-foreground hover:bg-foreground/[0.05]")
                          }
                          aria-pressed={selected}
                        >
                          <Icon size={16} strokeWidth={1.75} />
                          <span className="text-sm font-medium">{label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {targetType === "interface" ? (
                  <div>
                    <label htmlFor="connect-iface" className={fieldLabel}>
                      Host interface
                    </label>
                    <EntityAutocomplete<Interface>
                      id="connect-iface"
                      ariaLabel="Host interface"
                      items={freeInterfaces}
                      value={interfaceId}
                      onChange={(id) => setInterfaceId(id ?? "")}
                      getKey={(i) => i.id}
                      searchText={(i) =>
                        `${ifaceLabel(i)} ${ifaceDesc(i)}`
                      }
                      sortBy={(a, b) =>
                        ifaceLabel(a).localeCompare(ifaceLabel(b), undefined, {
                          sensitivity: "base",
                        })
                      }
                      getTitle={(i) => ifaceLabel(i)}
                      getDescription={(i) => (
                        <span className="font-mono">{ifaceDesc(i)}</span>
                      )}
                      placeholder="Select a host interface"
                      emptyPlaceholder="No free interfaces"
                    />
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div>
                      <label htmlFor="connect-appl" className={fieldLabel}>
                        Appliance
                      </label>
                      <EntityAutocomplete<NetworkAppliance>
                        id="connect-appl"
                        ariaLabel="Appliance"
                        items={otherAppliances}
                        value={peerApplianceId}
                        onChange={(id) => {
                          setPeerApplianceId(id ?? "");
                          setPeerPortId("");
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
                        emptyPlaceholder="No other appliances"
                      />
                    </div>
                    {peerApplianceId && (
                      <div>
                        <label htmlFor="connect-port" className={fieldLabel}>
                          Port
                        </label>
                        <EntityAutocomplete<AppliancePort>
                          id="connect-port"
                          ariaLabel="Port"
                          items={peerPorts}
                          value={peerPortId}
                          onChange={(id) => setPeerPortId(id ?? "")}
                          getKey={(p) => p.id}
                          searchText={(p) =>
                            `${portName(p, peerKind)} ${p.label ?? ""} ${p.role}`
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
                          placeholder="Select a port"
                          emptyPlaceholder="No free ports on this appliance"
                        />
                      </div>
                    )}
                  </div>
                )}

                <p className="text-[11px] text-default-500 pl-1 inline-flex items-center gap-1.5">
                  <Cable size={12} />
                  Already-connected ports and interfaces are hidden.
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
                  isDisabled={!canWrite || !canSubmit}
                  onPress={() => mutation.mutate()}
                  startContent={<Cable size={15} />}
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
