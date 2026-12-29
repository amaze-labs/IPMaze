import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Cable, Network as NetworkIcon, Server, Wifi } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  ApplianceOverview,
  AppliancePort,
  Host,
  Interface,
  Network,
  NetworkAppliance,
} from "@/api/schemas";
import { useSubnetPlace } from "@/lib/useSubnetLabel";
import { APPLIANCES_OVERVIEW_KEY, linkPort, listAppliancesOverview, updateAppliance } from "@/api/endpoints/appliances";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/common/Segmented";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { airUplink, broadcasts, peerLabel, uplinkPort } from "@/lib/appliances";
import { isIntrinsicUplink, portName, printedNumber, rankUnnumbered } from "@/lib/ports";
import { interfaceLabel } from "@/lib/interfaces";
import { sameSiteOrUnknown, useCableSites } from "@/lib/cableSites";
import { fieldLabel } from "@/components/ui/fields";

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

type TargetType = "interface" | "port" | "air";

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
  const { t } = useTranslation(["appliances", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();

  const [targetType, setTargetType] = useState<TargetType>("interface");
  const [interfaceId, setInterfaceId] = useState<string>("");
  const [peerApplianceId, setPeerApplianceId] = useState<string>("");
  const [peerPortId, setPeerPortId] = useState<string>("");
  const [airApId, setAirApId] = useState<string>("");

  useEffect(() => {
    if (isOpen) {
      setTargetType("interface");
      setInterfaceId("");
      setPeerApplianceId("");
      setPeerPortId("");
      setAirApId("");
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

  // The appliance whose port we are cabling, and the peer's — both needed to
  // name a port, since only an AP's port 0 is its intrinsic uplink (#136).
  const source = appliances.find((a) => a.id === applianceId);
  // A cable joins two things at ONE site (#376): the appliance's.
  const sites = useCableSites(isOpen);
  const site = source?.site_id ?? null;

  // Interfaces that can take this cable: not cabled yet, not on a Wi-Fi
  // (#204), not a VM's (bridged, never cabled), a bond's device row (its
  // members are cabled) nor a mesh tunnel (`wt0`), and not at another site.
  const freeInterfaces = useMemo(
    () =>
      interfaces.filter(
        (i) =>
          !connectedInterfaceIds.has(i.id) &&
          !i.wifi_id &&
          !i.represents_bond_id &&
          hostsById.get(i.host_id)?.kind !== "virtual" &&
          !sites.isTunnel(i) &&
          sameSiteOrUnknown(site, sites.siteOf(i)),
      ),
    [interfaces, connectedInterfaceIds, hostsById, site, sites.siteOf, sites.isTunnel],
  );

  // Other appliances of its site (can't cable a port to its own appliance).
  // A virtual one (#584) takes no cable.
  const otherAppliances = useMemo(
    () => appliances.filter((a) => a.id !== applianceId && !a.virtual && sameSiteOrUnknown(site, a.site_id)),
    [appliances, applianceId, site],
  );
  const sourceKind = source?.kind;
  const peerKind = appliances.find((a) => a.id === peerApplianceId)?.kind;

  // Free ports of the selected peer appliance (excluding the source port).
  const peerPorts = useMemo(() => {
    const appl = appliances.find((a) => a.id === peerApplianceId);
    if (!appl) return [];
    return rankUnnumbered(appl.ports, appl.kind)
      .filter((p) => !connectedPortIds.has(p.id) && p.id !== port?.id)
      .sort((a, b) => a.number - b.number);
  }, [appliances, peerApplianceId, connectedPortIds, port?.id]);

  // An access point's own uplink can also go over the air (#580): to another
  // access point of its site that doesn't itself go through this one, or to a
  // router with an integrated one (#630).
  const canAir = !!port && !!source && isIntrinsicUplink(port, source.kind);
  const overviewQ = useQuery({
    queryKey: APPLIANCES_OVERVIEW_KEY,
    queryFn: listAppliancesOverview,
    enabled: isOpen && canAir,
    refetchOnMount: "always",
  });
  const airAps = useMemo(
    () =>
      (overviewQ.data ?? []).filter(
        (a) =>
          broadcasts(a) &&
          a.id !== applianceId &&
          sameSiteOrUnknown(site, a.site_id) &&
          !a.wireless_path.some((h) => h.id === applianceId),
      ),
    [overviewQ.data, applianceId, site],
  );
  /** How an access point offered is uplinked itself. */
  const airApDesc = (a: ApplianceOverview) => {
    if (a.kind === "router") return t("form.kind.router");
    if (airUplink(a)) {
      const way = [...a.wireless_path.map((h) => h.name), a.wireless_path_peer?.appliance_name].filter(Boolean);
      return t("connect.apWireless", { path: way.join(" → ") });
    }
    const up = uplinkPort(a);
    return up?.peer ? t("connect.apCabled", { peer: peerLabel(up.peer) }) : t("card.uplinkNotConnected");
  };

  const subnetPlace = useSubnetPlace();
  const ifaceLabel = (i: Interface) => {
    const host = hostsById.get(i.host_id);
    const net = i.network_id ? networksById.get(i.network_id) : undefined;
    return `${host?.hostname ?? t("connect.hostFallback")} · ${interfaceLabel(i, net)}`;
  };
  const ifaceDesc = (i: Interface) => {
    const net = i.network_id ? networksById.get(i.network_id) : undefined;
    return [i.ip, net?.subnet, net && subnetPlace(net)].filter(Boolean).join("  ·  ");
  };

  const mutation = useMutation({
    mutationFn: async (): Promise<unknown> => {
      if (!port) throw new Error("No port selected");
      if (targetType === "air") return updateAppliance(applianceId, { wireless_uplink_id: airApId });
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
      // The host interface's `cabled_to` on the hosts overview rows.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      onClose();
    },
  });

  const canSubmit =
    targetType === "interface" ? !!interfaceId : targetType === "air" ? !!airApId : !!peerPortId;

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
            title={t("connect.title")}
            context={
              port && (
                <>
                  {source && (
                    <>
                      <span className="font-mono">{source.name}</span> ·{" "}
                    </>
                  )}
                  {portName(port, sourceKind)}
                </>
              )
            }
          />

          <ModalBody className="py-5">
            <div className="space-y-5">
              {/* Target type toggle */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className={`${fieldLabel} mb-0`}>{t("connect.to")}</span>
                <Segmented<TargetType>
                  label={t("connect.to")}
                  value={targetType}
                  onChange={setTargetType}
                  size="sm"
                  options={[
                    { id: "interface", label: t("connect.hostInterface"), icon: <Server size={12} aria-hidden /> },
                    { id: "port", label: t("connect.appliancePort"), icon: <NetworkIcon size={12} aria-hidden /> },
                    ...(canAir ? [{ id: "air" as const, label: t("connect.apAir"), icon: <Wifi size={12} aria-hidden /> }] : []),
                  ]}
                />
              </div>

              {targetType === "air" ? (
                <div>
                  <label htmlFor="connect-ap" className={fieldLabel}>
                    {t("connect.ap")}
                  </label>
                  <EntityAutocomplete<ApplianceOverview>
                    id="connect-ap"
                    ariaLabel={t("connect.ap")}
                    items={airAps}
                    value={airApId}
                    onChange={(id) => setAirApId(id ?? "")}
                    getKey={(a) => a.id}
                    searchText={(a) => a.name}
                    getLabel={(a) => a.name}
                    sortBy={(a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })}
                    getTitle={(a) => <span className="font-mono">{a.name}</span>}
                    getDescription={airApDesc}
                    placeholder={t("connect.selectAp")}
                    emptyPlaceholder={overviewQ.isPending ? t("common:states.loading") : t("connect.noOtherAps")}
                  />
                </div>
              ) : targetType === "interface" ? (
                <div>
                  <label htmlFor="connect-iface" className={fieldLabel}>
                    {t("connect.hostInterface")}
                  </label>
                  <EntityAutocomplete<Interface>
                    id="connect-iface"
                    ariaLabel={t("connect.hostInterface")}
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
                    placeholder={t("connect.selectInterface")}
                    emptyPlaceholder={t("connect.noFreeInterfaces")}
                  />
                </div>
              ) : (
                <div className="space-y-4">
                  <div>
                    <label htmlFor="connect-appl" className={fieldLabel}>
                      {t("common:fields.appliance")}
                    </label>
                    <EntityAutocomplete<NetworkAppliance>
                      id="connect-appl"
                      ariaLabel={t("common:fields.appliance")}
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
                      getDescription={(a) => t(`connect.kind.${a.kind}`)}
                      placeholder={t("connect.selectAppliance")}
                      emptyPlaceholder={t("connect.noOtherAppliances")}
                    />
                  </div>
                  {peerApplianceId && (
                    <div>
                      <label htmlFor="connect-port" className={fieldLabel}>
                        {t("common:fields.port")}
                      </label>
                      <EntityAutocomplete<AppliancePort>
                        id="connect-port"
                        ariaLabel={t("common:fields.port")}
                        items={peerPorts}
                        value={peerPortId}
                        onChange={(id) => setPeerPortId(id ?? "")}
                        getKey={(p) => p.id}
                        searchText={(p) =>
                          `${portName(p, peerKind)} ${printedNumber(p) ?? p.media ?? ""} ${p.role}`
                        }
                        getLabel={(p) => portName(p, peerKind)}
                        sortBy={(a, b) => a.number - b.number}
                        getTitle={(p) => <span>{portName(p, peerKind)}</span>}
                        getDescription={(p) =>
                          [p.speed, p.media, p.role]
                            .filter(Boolean)
                            .join("  ·  ")
                        }
                        placeholder={t("connect.selectPort")}
                        emptyPlaceholder={t("connect.noFreePorts")}
                      />
                    </div>
                  )}
                </div>
              )}

              <p className="text-[11px] text-default-500 pl-1 inline-flex items-center gap-1.5">
                {targetType === "air" ? <Wifi size={12} className="shrink-0" /> : <Cable size={12} className="shrink-0" />}
                {t(targetType === "air" ? "connect.airNote" : "connect.hiddenNote")}
                {site && ` ${t(targetType === "air" ? "connect.onlySiteAir" : "connect.onlySite", { site: sites.siteName(site) ?? "" })}`}
              </p>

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
                isLoading={mutation.isPending}
                isDisabled={!canWrite || !canSubmit}
                onPress={() => mutation.mutate()}
                startContent={targetType === "air" ? <Wifi size={15} /> : <Cable size={15} />}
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
