import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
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
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, fieldLabel } from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
} from "@/components/ui/Modal";
import { invalidateWiring } from "@/components/bonds/wiring";
import { locale } from "@/i18n";
import { sameSiteOrUnknown, useCableSites } from "@/lib/cableSites";
import { broadcasts } from "@/lib/appliances";
import { networkWifis } from "@/lib/networks";
import { portName, printedNumber, rankUnnumbered } from "@/lib/ports";

// The ways an interface can be connected. The first two are real
// (point-to-point) cables, the third a logical Proxmox-style bridge, the
// last the air (#204): a Wi-Fi, through any AP broadcasting it or the ones
// it joins (#363).
type ConnMode = "appliance" | "host" | "bridge" | "wifi";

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
  const { t } = useTranslation(["hosts", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();

  const [mode, setMode] = useState<ConnMode>("appliance");
  const [applianceId, setApplianceId] = useState("");
  const [portId, setPortId] = useState("");
  const [hostPeerId, setHostPeerId] = useState("");
  const [bridgePeerId, setBridgePeerId] = useState("");
  // The APs it joins (#363); none ticked = any AP broadcasting it.
  const [apIds, setApIds] = useState<Set<string>>(new Set());
  // Which of the network's Wi-Fis, asked only when it has several (#576).
  const [wifiId, setWifiId] = useState<string | null>(null);

  const reset = () => {
    setApplianceId("");
    setPortId("");
    setHostPeerId("");
    setBridgePeerId("");
    setApIds(new Set());
    setWifiId(null);
  };

  // A cable joins two things at ONE site (#376): where this interface is,
  // and the appliances / peer interfaces there (an end of unknown site is
  // offered everywhere).
  const sites = useCableSites(isOpen);
  const srcSite = sourceInterface ? sites.siteOf(sourceInterface) : null;
  const siteAppliances = useMemo(
    // A virtual appliance (#584) takes no cable.
    () => appliances.filter((a) => !a.virtual && sameSiteOrUnknown(srcSite, a.site_id)),
    [appliances, srcSite],
  );
  const siteNote = srcSite
    ? t("connectIface.onlySite", { site: sites.siteName(srcSite) ?? "" })
    : sites.ready
      ? t("connectIface.everySite")
      : null;

  const isVm = sourceHost?.kind === "virtual";
  // A VM is bridged and a bond member cabled: neither goes on the air.
  const canAir = !isVm && !sourceInterface?.bond_id;

  // An interface joins a Wi-Fi of its own network (#204); with several
  // (#576) the user says which.
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks, enabled: isOpen && canAir });
  const wifisQ = useQuery({ queryKey: ["wifis"], queryFn: listWifis, enabled: isOpen && canAir });
  const ifaceNetwork = networksQ.data?.find((n) => n.id === sourceInterface?.network_id);
  const airWifis = useMemo(() => networkWifis(ifaceNetwork, wifisQ.data ?? []), [ifaceNetwork, wifisQ.data]);
  const wifi = airWifis.length === 1 ? airWifis[0] : airWifis.find((w) => w.id === wifiId);
  // An AP carries the Wi-Fi's subnet only on its own site (#207): the same
  // SSID at another site is delivered on that site's network.
  const wifiAps = useMemo(
    () =>
      wifi && ifaceNetwork
        ? appliances
            .filter((a) => broadcasts(a) && a.wifi_ids.includes(wifi.id) && a.site_id === ifaceNetwork.site_id)
            .sort((a, b) => a.name.localeCompare(b.name, locale(), { sensitivity: "base" }))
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
    return rankUnnumbered(appl.ports, appl.kind)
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
        !i.wifi_id &&
        !sites.isTunnel(i) &&
        sameSiteOrUnknown(srcSite, sites.siteOf(i)),
    );
  }, [interfaces, sourceInterface, connectedInterfaceIds, srcSite, sites.siteOf, sites.isTunnel]);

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
    return `${h?.hostname ?? t("detail.actions.fallbackHost")} · ${i.label}`;
  };
  const ifaceDesc = (i: ConnectIface) =>
    [i.ip ?? undefined].filter(Boolean).join("  ·  ");

  const bridgeTitle = (i: ConnectIface) =>
    i.host_id === sourceInterface?.host_id ? i.label : ifaceLabelWithHost(i);
  const bridgeDesc = (i: ConnectIface) =>
    [
      i.host_id === sourceInterface?.host_id
        ? t("connectIface.bridgedThisHost")
        : t("connectIface.bridgeParentNode"),
      i.ip ?? undefined,
    ]
      .filter(Boolean)
      .join("  ·  ");

  const mutation = useMutation({
    mutationFn: async () => {
      if (!sourceInterface) throw new Error(t("connectIface.noInterface"));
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
          wifi_ap_ids: wifiAps.filter((a) => apIds.has(a.id)).map((a) => a.id),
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
            icon={Cable}
            title={t("connectIface.title")}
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
              {/* Connection type — physical (cable) vs virtual (on another interface). */}
              <div>
                <label htmlFor="ci-mode" className={fieldLabel}>
                  {t("connectIface.type")}
                </label>
                <SelectInput
                  id="ci-mode"
                  aria-label={t("connectIface.type")}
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
                    textValue={t("connectIface.mode.appliance")}
                    startContent={<Cable size={14} />}
                  />
                  <SelectItem
                    id="host"
                    textValue={t("connectIface.mode.host")}
                    startContent={<Server size={14} />}
                  />
                  <SelectItem
                    id="bridge"
                    textValue={t("connectIface.mode.bridge")}
                    startContent={<NetworkIcon size={14} />}
                  />
                  {canAir ? (
                    <SelectItem
                      id="wifi"
                      textValue={t("connectIface.mode.wifi")}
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
                      {t("common:fields.appliance")}
                    </label>
                    <EntityAutocomplete<NetworkAppliance>
                      id="ci-appliance"
                      ariaLabel={t("common:fields.appliance")}
                      items={siteAppliances}
                      value={applianceId}
                      onChange={(id) => {
                        setApplianceId(id ?? "");
                        setPortId("");
                      }}
                      getKey={(a) => a.id}
                      searchText={(a) => a.name}
                      sortBy={(a, b) =>
                        a.name.localeCompare(b.name, locale(), {
                          sensitivity: "base",
                        })
                      }
                      getTitle={(a) => a.name}
                      getDescription={(a) => a.kind}
                      placeholder={t("connectIface.selectAppliance")}
                      emptyPlaceholder={t("connectIface.noAppliances")}
                    />
                  </div>
                  {applianceId && (
                    <div>
                      <label htmlFor="ci-port" className={fieldLabel}>
                        {t("common:fields.port")}
                      </label>
                      <EntityAutocomplete<AppliancePort>
                        id="ci-port"
                        ariaLabel={t("common:fields.port")}
                        items={freePorts}
                        value={portId}
                        onChange={(id) => setPortId(id ?? "")}
                        getKey={(p) => p.id}
                        searchText={(p) =>
                          `${portName(p, applianceKind)} ${printedNumber(p) ?? p.media ?? ""} ${p.role}`
                        }
                        getLabel={(p) => portName(p, applianceKind)}
                        sortBy={(a, b) => a.number - b.number}
                        getTitle={(p) => <span>{portName(p, applianceKind)}</span>}
                        getDescription={(p) =>
                          [p.speed, p.media, p.role]
                            .filter(Boolean)
                            .join("  ·  ")
                        }
                        placeholder={t("connectIface.selectPort")}
                        emptyPlaceholder={t("connectIface.noFreePorts")}
                      />
                    </div>
                  )}
                  <p className="text-[11px] text-default-500 pl-1">
                    {t("connectIface.applianceHint")}
                    {siteNote && <> {siteNote}</>}
                  </p>
                </>
              )}

              {/* --- Physical · host interface (host-to-host cable) --- */}
              {mode === "host" && (
                <div>
                  <label htmlFor="ci-host" className={fieldLabel}>
                    {t("connectIface.peerHost")}
                  </label>
                  <EntityAutocomplete<ConnectIface>
                    id="ci-host"
                    ariaLabel={t("connectIface.peerHost")}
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
                        locale(),
                        { sensitivity: "base" },
                      )
                    }
                    getTitle={(i) => (
                      <span className="font-mono">
                        {ifaceLabelWithHost(i)}
                      </span>
                    )}
                    getDescription={(i) => ifaceDesc(i)}
                    placeholder={t("connectIface.selectHostIface")}
                    emptyPlaceholder={t("connectIface.noFreeIfaces")}
                  />
                  <p className="text-[11px] text-default-500 pl-1 pt-1.5">
                    {t("connectIface.hostHint")}
                    {siteNote && <> {siteNote}</>}
                  </p>
                </div>
              )}

              {/* --- Virtual · on another interface, a VM's node bridge included --- */}
              {mode === "bridge" && (
                <div>
                  <label htmlFor="ci-bridge" className={fieldLabel}>
                    {t("connectIface.bridgeIface")}
                  </label>
                  <EntityAutocomplete<ConnectIface>
                    id="ci-bridge"
                    ariaLabel={t("connectIface.bridgeIface")}
                    items={bridgeCandidates}
                    value={bridgePeerId}
                    onChange={(id) => setBridgePeerId(id ?? "")}
                    getKey={(i) => i.id}
                    searchText={(i) => `${bridgeTitle(i)} ${bridgeDesc(i)}`}
                    getLabel={bridgeTitle}
                    inputClassName="font-mono"
                    sortBy={(a, b) =>
                      bridgeTitle(a).localeCompare(bridgeTitle(b), locale(), {
                        sensitivity: "base",
                      })
                    }
                    getTitle={(i) => (
                      <span className="font-mono">{bridgeTitle(i)}</span>
                    )}
                    getDescription={(i) => bridgeDesc(i)}
                    placeholder={t("connectIface.bridgePlaceholder")}
                    emptyPlaceholder={
                      isVm
                        ? t("connectIface.noBridgeVm")
                        : t("connectIface.noBridge")
                    }
                  />
                  <p className="text-[11px] text-default-500 pl-1 pt-1.5 inline-flex items-center gap-1.5">
                    <NetworkIcon size={12} className="shrink-0" />
                    {isVm
                      ? t("connectIface.bridgeHintVm")
                      : t("connectIface.bridgeHint")}
                  </p>
                </div>
              )}

              {/* --- Wireless · Wi-Fi --- */}
              {mode === "wifi" &&
                (airWifis.length ? (
                  <>
                    {airWifis.length === 1 ? (
                      <div>
                        <span className={fieldLabel}>Wi-Fi</span>
                        <p className="text-sm">
                          <span className="font-mono">{airWifis[0].ssid}</span>
                          <span className="text-default-500">
                            {" · "}
                            <Trans
                              t={t}
                              i18nKey="connectIface.wifiOf"
                              values={{ subnet: ifaceNetwork!.subnet }}
                              components={{ mono: <span className="font-mono" /> }}
                            />
                          </span>
                        </p>
                      </div>
                    ) : (
                      <div>
                        <label htmlFor="ci-wifi" className={fieldLabel}>
                          Wi-Fi
                        </label>
                        <SelectInput
                          id="ci-wifi"
                          aria-label="Wi-Fi"
                          placeholder={t("connectIface.pickWifi")}
                          value={wifiId}
                          onChange={(k) => {
                            setWifiId(k == null ? null : String(k));
                            setApIds(new Set());
                          }}
                          description={
                            <Trans
                              t={t}
                              i18nKey="connectIface.severalWifis"
                              values={{ subnet: ifaceNetwork!.subnet }}
                              components={{ mono: <span className="font-mono" /> }}
                            />
                          }
                        >
                          {airWifis.map((w) => (
                            <SelectItem key={w.id} id={w.id} textValue={w.ssid} />
                          ))}
                        </SelectInput>
                      </div>
                    )}
                    <fieldset hidden={!wifi}>
                      <legend className={fieldLabel}>{t("connectIface.aps")}</legend>
                      {wifiAps.length > 0 && (
                        <div className="flex flex-col gap-1.5 pl-1 pt-0.5">
                          {wifiAps.map((a) => (
                            <label key={a.id} className="flex items-center gap-2 text-sm cursor-pointer">
                              <input
                                type="checkbox"
                                className="accent-primary"
                                checked={apIds.has(a.id)}
                                onChange={() =>
                                  setApIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(a.id)) next.delete(a.id);
                                    else next.add(a.id);
                                    return next;
                                  })
                                }
                              />
                              <span className="font-mono">{a.name}</span>
                            </label>
                          ))}
                        </div>
                      )}
                      <p className="text-[11px] text-default-500 pl-1 pt-1.5">
                        {!wifiAps.length
                          ? t("connectIface.noAp")
                          : apIds.size
                            ? t("connectIface.onlyTheseAps", { count: apIds.size })
                            : t("connectIface.anyApHint")}
                      </p>
                    </fieldset>
                  </>
                ) : (
                  <p className="text-[13px] text-default-500">
                    {networksQ.isPending || wifisQ.isPending
                      ? t("common:states.loading")
                      : ifaceNetwork
                        ? <Trans
                            t={t}
                            i18nKey="connectIface.notWifiNetwork"
                            values={{ subnet: ifaceNetwork.subnet }}
                            components={{ mono: <span className="font-mono" /> }}
                          />
                        : t("connectIface.noNetwork")}
                  </p>
                ))}

            </div>
          </ModalBody>

          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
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
                {t("common:actions.connect")}
              </Button>
            </ReadOnlyTooltip>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
