import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Cable, Network as NetworkIcon, Server, Wifi as WifiIcon } from "lucide-react";

import {
  AppliancePort,
  Host,
  Interface,
  NetworkAppliance,
} from "@/api/schemas";
import { linkPort } from "@/api/endpoints/appliances";
import { updateInterface } from "@/api/endpoints/interfaces";
import { listNetworks } from "@/api/endpoints/networks";
import { listWifis } from "@/api/endpoints/wifis";
import { attachBridge, linkInterface } from "@/api/endpoints/hostLinks";
import { formatApiError } from "@/api/client";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, fieldLabel } from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalError,
  ModalFooter,
  ModalHeader,
} from "@/components/ui/Modal";
import { invalidateWiring } from "@/components/bonds/wiring";
import { portName } from "@/lib/ports";

// The ways an interface can be connected. The first two are real
// (point-to-point) cables, the third a logical Proxmox-style bridge, the
// last the air (#204): a Wi-Fi, through any AP broadcasting it or one.
type ConnMode = "appliance" | "host" | "bridge" | "wifi";

const MODE_LABEL: Record<ConnMode, string> = {
  appliance: "Physical — appliance port",
  host: "Physical — host interface",
  bridge: "Virtual — bridge",
  wifi: "Wireless — Wi-Fi",
};

const ANY_AP = "any";

/** What the modal reads of an interface: a full `Interface` fits, and so does
 *  one built from a `/api/hosts/overview` row (the host detail page). */
export type ConnectIface = Pick<
  Interface,
  "id" | "host_id" | "name" | "ip" | "bond_id" | "bridged_to_interface_id" | "network_id" | "wifi_id"
> & {
  /** What to call it on screen (#201) — required where `name` may be null. */
  label: string;
};
/** What the modal reads of a host (a `Host` or an overview row). */
export type ConnectHost = Pick<Host, "id" | "hostname" | "kind" | "parent_host_ids">;

interface ConnectInterfaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The host interface being connected. */
  sourceInterface: ConnectIface | null;
  /** Its host — a VM additionally offers parent-node bridges. */
  sourceHost: ConnectHost | null;
  appliances: NetworkAppliance[];
  /** Every interface in scope (host-interface / bridge candidates). */
  interfaces: ConnectIface[];
  hosts: ConnectHost[];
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
  const [apId, setApId] = useState(ANY_AP);

  const reset = () => {
    setApplianceId("");
    setPortId("");
    setHostPeerId("");
    setBridgePeerId("");
    setApId(ANY_AP);
  };

  const isVm = sourceHost?.kind === "virtual";
  // A VM is bridged and a bond member cabled: neither goes on the air.
  const canAir = !isVm && !sourceInterface?.bond_id;

  // The Wi-Fi is decided by the interface's network (#204: the network must
  // be one of the Wi-Fi's networks, and a network belongs to one Wi-Fi).
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks, enabled: isOpen && canAir });
  const wifisQ = useQuery({ queryKey: ["wifis"], queryFn: listWifis, enabled: isOpen && canAir });
  const ifaceNetwork = networksQ.data?.find((n) => n.id === sourceInterface?.network_id);
  const wifi = ifaceNetwork?.wifi_id ? wifisQ.data?.find((w) => w.id === ifaceNetwork.wifi_id) : undefined;
  // An AP carries the Wi-Fi's subnet only on its own site (#207): the same
  // SSID at another site is delivered on that site's network.
  const wifiAps = useMemo(
    () =>
      wifi && ifaceNetwork
        ? appliances
            .filter((a) => a.kind === "ap" && a.wifi_ids.includes(wifi.id) && a.site_id === ifaceNetwork.site_id)
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
        : [],
    [appliances, wifi, ifaceNetwork],
  );

  // A VM's interface is bridged, not cabled: open on the mode it can use.
  useEffect(() => {
    if (isOpen) {
      setMode(isVm ? "bridge" : "appliance");
      reset();
    }
  }, [isOpen, isVm]);

  const hostsById = useMemo(
    () => new Map(hosts.map((h) => [h.id, h])),
    [hosts],
  );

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
        !connectedInterfaceIds.has(i.id) &&
        !i.wifi_id,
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

  const ifaceLabelWithHost = (i: ConnectIface) => {
    const h = hostsById.get(i.host_id);
    return `${h?.hostname ?? "host"} · ${i.label}`;
  };
  const ifaceDesc = (i: ConnectIface) =>
    [i.ip ?? undefined].filter(Boolean).join("  ·  ");

  const bridgeTitle = (i: ConnectIface) =>
    i.host_id === sourceInterface?.host_id ? i.label : ifaceLabelWithHost(i);
  const bridgeDesc = (i: ConnectIface) =>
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
      if (mode === "wifi") {
        return updateInterface(sourceInterface.id, {
          wifi_id: wifi!.id,
          wifi_ap_id: apId === ANY_AP ? null : apId,
        });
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
      queryClient.invalidateQueries({ queryKey: ["wifis"] });
      onClose();
    },
  });

  const canSubmit =
    mode === "appliance"
      ? !!portId
      : mode === "host"
        ? !!hostPeerId
        : mode === "wifi"
          ? !!wifi
          : !!bridgePeerId;

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="md"
      fit
    >
      {(close) => (
        <>
          <ModalHeader
            title="Connect interface"
            context={
              sourceInterface ? (
                <>
                  <span className="font-mono">{sourceInterface.label}</span>
                  {sourceHost && (
                    <>
                      {" · "}
                      <span className="font-mono">{sourceHost.hostname}</span>
                    </>
                  )}
                </>
              ) : undefined
            }
          />

          <ModalBody className="py-5">
            <div className="flex flex-col gap-4">
              {/* Connection type — physical (cable) vs virtual (bridge). */}
              <div>
                <label htmlFor="ci-mode" className={fieldLabel}>
                  Connection type
                </label>
                <SelectInput
                  id="ci-mode"
                  aria-label="Connection type"
                  value={mode}
                  onChange={(k) => {
                    const next = k as ConnMode | null;
                    if (next) {
                      setMode(next);
                      reset();
                    }
                  }}
                >
                  <SelectItem
                    id="appliance"
                    textValue={MODE_LABEL.appliance}
                    startContent={<Cable size={14} />}
                  />
                  <SelectItem
                    id="host"
                    textValue={MODE_LABEL.host}
                    startContent={<Server size={14} />}
                  />
                  <SelectItem
                    id="bridge"
                    textValue={MODE_LABEL.bridge}
                    startContent={<NetworkIcon size={14} />}
                  />
                  {canAir ? (
                    <SelectItem
                      id="wifi"
                      textValue={MODE_LABEL.wifi}
                      startContent={<WifiIcon size={14} />}
                    />
                  ) : null}
                </SelectInput>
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
                          `${portName(p, applianceKind)} ${p.number} ${p.role}`
                        }
                        getLabel={(p) => portName(p, applianceKind)}
                        sortBy={(a, b) => a.number - b.number}
                        getTitle={(p) => <span>{portName(p, applianceKind)}</span>}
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
                  <EntityAutocomplete<ConnectIface>
                    id="ci-host"
                    ariaLabel="Peer host interface"
                    items={hostCandidates}
                    value={hostPeerId}
                    onChange={(id) => setHostPeerId(id ?? "")}
                    getKey={(i) => i.id}
                    searchText={(i) =>
                      `${ifaceLabelWithHost(i)} ${ifaceDesc(i)}`
                    }
                    getLabel={ifaceLabelWithHost}
                    inputClassName="font-mono"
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
                  <EntityAutocomplete<ConnectIface>
                    id="ci-bridge"
                    ariaLabel="Bridge interface"
                    items={bridgeCandidates}
                    value={bridgePeerId}
                    onChange={(id) => setBridgePeerId(id ?? "")}
                    getKey={(i) => i.id}
                    searchText={(i) => `${bridgeTitle(i)} ${bridgeDesc(i)}`}
                    getLabel={bridgeTitle}
                    inputClassName="font-mono"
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

              {/* --- Wireless · Wi-Fi --- */}
              {mode === "wifi" &&
                (wifi ? (
                  <>
                    <div>
                      <span className={fieldLabel}>Wi-Fi</span>
                      <p className="text-sm">
                        <span className="font-mono">{wifi.ssid}</span>
                        <span className="text-default-500">
                          {" · the Wi-Fi of "}
                          <span className="font-mono">{ifaceNetwork!.subnet}</span>
                        </span>
                      </p>
                    </div>
                    <div>
                      <label htmlFor="ci-ap" className={fieldLabel}>
                        Access point
                      </label>
                      <SelectInput
                        id="ci-ap"
                        aria-label="Access point"
                        value={apId}
                        onChange={(k) => setApId((k as string | null) ?? ANY_AP)}
                      >
                        <SelectItem id={ANY_AP} textValue="Any AP broadcasting it on this site" />
                        {wifiAps.map((a) => (
                          <SelectItem key={a.id} id={a.id} textValue={a.name} />
                        ))}
                      </SelectInput>
                      <p className="text-[11px] text-default-500 pl-1 pt-1.5">
                        {wifiAps.length
                          ? "Clients roam: leave it on any AP unless this one only ever joins one."
                          : "No access point on this network's site is recorded broadcasting it yet."}
                      </p>
                    </div>
                  </>
                ) : (
                  <p className="text-[13px] text-default-500">
                    {networksQ.isPending || wifisQ.isPending
                      ? "Loading…"
                      : ifaceNetwork
                        ? <>
                            <span className="font-mono">{ifaceNetwork.subnet}</span> is not the network of a Wi-Fi. An
                            interface joins the Wi-Fi of its network: tie the network to a Wi-Fi, or put the interface on
                            one that is.
                          </>
                        : "This interface has no network. An interface joins the Wi-Fi of its network: give it one first."}
                  </p>
                ))}

              <ModalError>{mutation.isError && formatApiError(mutation.error)}</ModalError>
            </div>
          </ModalBody>

          <ModalFooter>
            <Button variant="outline" onPress={close}>
              Cancel
            </Button>
            <ReadOnlyTooltip show={!canWrite}>
              <Button
                type="button"
                variant="primary"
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
    </Modal>
  );
}
