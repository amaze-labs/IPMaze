import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import { Cable, Network as NetworkIcon, Server, Wifi as WifiIcon } from "lucide-react";

import { Choice, Host, Interface, PathStepInput } from "@/api/schemas";
import { linkPort, listAppliancesWhere } from "@/api/endpoints/appliances";
import { updateInterface } from "@/api/endpoints/interfaces";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import { attachBridge, linkInterface } from "@/api/endpoints/hostLinks";
import { AppliancePortPicker, HostInterfacePicker } from "@/components/common/CableEndPicker";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useChoices } from "@/components/common/useChoices";
import { PathFields, usePathReady } from "@/components/inLine/PathFields";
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
import { broadcasts } from "@/lib/appliances";
import { ownedName } from "@/lib/choices";
import { networkWifis } from "@/lib/networks";
import { typeAndSpeed } from "@/lib/portMedia";

// The ways an interface can be connected. The first two are real
// (point-to-point) cables, the third a logical Proxmox-style bridge, the
// last the air (#204): a Wi-Fi, through any AP broadcasting it or the ones
// it joins (#363).
type ConnMode = "appliance" | "host" | "bridge" | "wifi";

/** What the modal reads of an interface: a `/api/hosts/overview` row has it. */
export type ConnectIface = Pick<
  Interface,
  | "id"
  | "host_id"
  | "bond_id"
  | "network_id"
  | "media"
  | "speed"
> & {
  /** What to call it on screen (#201) — required where `name` may be null. */
  label: string;
};
/** What the modal reads of a host. */
export type ConnectHost = Pick<Host, "id" | "hostname" | "kind"> & {
  /** Where it is (derived): an interface with no network is there. */
  site_id: string | null;
};

interface ConnectInterfaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The host interface being connected. */
  sourceInterface: ConnectIface | null;
  /** Its host — a VM additionally offers parent-node bridges. */
  sourceHost: ConnectHost | null;
}

export function ConnectInterfaceModal({
  isOpen,
  onClose,
  sourceInterface,
  sourceHost,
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
  // What the cable passes through (#749), from this interface outwards.
  const [path, setPath] = useState<PathStepInput[]>([]);
  const pathOk = usePathReady(path);

  const reset = () => {
    setApplianceId("");
    setPortId("");
    setHostPeerId("");
    setBridgePeerId("");
    setApIds(new Set());
    setWifiId(null);
    setPath([]);
  };

  const own = { media: sourceInterface?.media ?? null, speed: sourceInterface?.speed ?? null };
  const isVm = sourceHost?.kind === "virtual";
  // A VM is bridged and a bond member cabled: neither goes on the air.
  const canAir = !isVm && !sourceInterface?.bond_id;
  // Nor does one with a port recorded (#726): it is said, never cleared here.
  const hasPort = !!(own.media || own.speed);

  // A cable joins two things at ONE site (#376): what is offered is where this
  // interface is, and anything whose site isn't known.
  const from = { interface_id: sourceInterface?.id ?? "" };

  // An interface joins a Wi-Fi of its own network (#204); with several
  // (#576) the user says which.
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks, enabled: isOpen });
  const wifisQ = useQuery({ queryKey: ["wifis"], queryFn: listWifis, enabled: isOpen && canAir });
  const ifaceNetwork = networksQ.data?.find((n) => n.id === sourceInterface?.network_id);
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites, enabled: isOpen });
  const srcSite = ifaceNetwork?.site_id ?? sourceHost?.site_id ?? null;
  const siteNote =
    networksQ.data && sitesQ.data
      ? srcSite
        ? t("connectIface.onlySite", { site: sitesQ.data.find((s) => s.id === srcSite)?.name ?? "" })
        : t("connectIface.everySite")
      : null;
  const airWifis = useMemo(() => networkWifis(ifaceNetwork, wifisQ.data ?? []), [ifaceNetwork, wifisQ.data]);
  const wifi = airWifis.length === 1 ? airWifis[0] : airWifis.find((w) => w.id === wifiId);
  // An AP carries the Wi-Fi's subnet only on its own site (#207): the same
  // SSID at another site is delivered on that site's network.
  const apsAt = { site_id: ifaceNetwork?.site_id ?? "", wifi_id: wifi?.id };
  const apsQ = useQuery({
    queryKey: ["appliances", apsAt],
    queryFn: () => listAppliancesWhere(apsAt),
    enabled: isOpen && mode === "wifi" && !!wifi && !!apsAt.site_id,
  });
  const wifiAps = useMemo(
    () =>
      (apsQ.data ?? [])
        .filter(broadcasts)
        .sort((a, b) => a.name.localeCompare(b.name, locale(), { sensitivity: "base" })),
    [apsQ.data],
  );

  // A VM's interface is bridged, not cabled: open on the mode it can use.
  useEffect(() => {
    if (isOpen) {
      setMode(isVm ? "bridge" : "appliance");
      reset();
    }
  }, [isOpen, isVm]);

  // Virtual bridge (#75): on an interface of the same host ("bridged to"), or —
  // for a VM — on one of its nodes' (many-to-many).
  const onThisHost = (c: Choice) => c.owner_id === sourceInterface?.host_id;
  const bridgeTitle = (c: Choice) => (onThisHost(c) ? c.name : ownedName(c));
  const bridgeDesc = (c: Choice) =>
    [t(onThisHost(c) ? "connectIface.bridgedThisHost" : "connectIface.bridgeParentNode"), c.address].filter(Boolean).join("  ·  ");
  const bridges = useChoices("bridge", from, {
    value: bridgePeerId,
    label: bridgeTitle,
    enabled: isOpen && mode === "bridge" && !!sourceInterface,
  });

  const mutation = useMutation({
    mutationFn: async () => {
      if (!sourceInterface) throw new Error(t("connectIface.noInterface"));
      if (mode === "appliance") {
        return linkPort(applianceId, portId, {
          peer_interface_id: sourceInterface.id,
          // Written from the port, so the other way round.
          path: [...path].reverse(),
        });
      }
      if (mode === "host") {
        return linkInterface(sourceInterface.id, hostPeerId, path);
      }
      if (mode === "wifi") {
        return updateInterface(sourceInterface.id, {
          wifi_id: wifi!.id,
          wifi_ap_ids: wifiAps.filter((a) => apIds.has(a.id)).map((a) => a.id),
        });
      }
      // bridge
      const peer = bridges.get(bridgePeerId);
      if (peer && onThisHost(peer)) {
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
      ? !!portId && pathOk
      : mode === "host"
        ? !!hostPeerId && pathOk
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
                <span className="font-mono">
                  {[sourceHost?.hostname, sourceInterface.label, typeAndSpeed(own.media, own.speed)]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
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
                  <AppliancePortPicker
                    own={own}
                    from={from}
                    applianceId={applianceId}
                    portId={portId}
                    onChange={(appliance, port) => {
                      setApplianceId(appliance);
                      setPortId(port);
                    }}
                    emptyPlaceholder={t("connectIface.noAppliances")}
                  />
                  <p className="text-[11px] text-default-500 pl-1">
                    {t("connectIface.applianceHint")}
                    {siteNote && <> {siteNote}</>}
                  </p>
                </>
              )}

              {/* --- Physical · host interface (host-to-host cable) --- */}
              {mode === "host" && (
                <>
                  <HostInterfacePicker
                    own={own}
                    from={from}
                    value={hostPeerId}
                    onChange={setHostPeerId}
                    label={t("connectIface.peerHost")}
                    placeholder={t("connectIface.selectHostIface")}
                    emptyPlaceholder={t("connectIface.noFreeIfaces")}
                  />
                  <p className="text-[11px] text-default-500 pl-1">
                    {t("connectIface.hostHint")}
                    {siteNote && <> {siteNote}</>}
                  </p>
                </>
              )}

              {(mode === "appliance" || mode === "host") && (
                <PathFields value={path} onChange={setPath} site={srcSite} from={sourceHost?.hostname ?? ""} />
              )}

              {/* --- Virtual · on another interface, a VM's node bridge included --- */}
              {mode === "bridge" && (
                <div>
                  <label htmlFor="ci-bridge" className={fieldLabel}>
                    {t("connectIface.bridgeIface")}
                  </label>
                  <EntityAutocomplete<Choice>
                    id="ci-bridge"
                    ariaLabel={t("connectIface.bridgeIface")}
                    items={bridges.items}
                    remote={bridges.remote}
                    value={bridgePeerId}
                    onChange={(id) => setBridgePeerId(id ?? "")}
                    getKey={(i) => i.id}
                    searchText={(i) => `${bridgeTitle(i)} ${bridgeDesc(i)}`}
                    getLabel={bridgeTitle}
                    inputClassName="font-mono"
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
                (hasPort ? (
                  <p className="text-[13px] text-default-500">
                    <Trans
                      t={t}
                      i18nKey="connectIface.wifiHasPort"
                      values={{ port: typeAndSpeed(own.media, own.speed) }}
                      components={{ mono: <span className="font-mono" /> }}
                    />
                  </p>
                ) : airWifis.length ? (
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
