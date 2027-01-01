import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Cable, Network as NetworkIcon, Server, Wifi } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ApplianceOverview, AppliancePort, Choice, PathStepInput } from "@/api/schemas";
import { linkPort, updateAppliance } from "@/api/endpoints/appliances";
import { listSites } from "@/api/endpoints/sites";
import { AppliancePortPicker, HostInterfacePicker } from "@/components/common/CableEndPicker";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { invalidateWiring } from "@/components/bonds/wiring";
import { useChoices } from "@/components/common/useChoices";
import { PathFields, usePathReady } from "@/components/inLine/PathFields";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/common/Segmented";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { choicePortName } from "@/lib/choices";
import { typeAndSpeed } from "@/lib/portMedia";
import { isIntrinsicUplink, portName } from "@/lib/ports";
import { fieldLabel } from "@/components/ui/fields";

interface ConnectPortModalProps {
  isOpen: boolean;
  onClose: () => void;
  appliance: ApplianceOverview;
  port: AppliancePort | null;
}

type TargetType = "interface" | "port" | "air";

export function ConnectPortModal({
  isOpen,
  onClose,
  appliance,
  port,
}: ConnectPortModalProps) {
  const { t } = useTranslation(["appliances", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();

  const [targetType, setTargetType] = useState<TargetType>("interface");
  const [interfaceId, setInterfaceId] = useState<string>("");
  const [peerApplianceId, setPeerApplianceId] = useState<string>("");
  const [peerPortId, setPeerPortId] = useState<string>("");
  const [airApId, setAirApId] = useState<string>("");
  const [path, setPath] = useState<PathStepInput[]>([]);
  const pathOk = usePathReady(path);

  useEffect(() => {
    if (isOpen) {
      setTargetType("interface");
      setInterfaceId("");
      setPeerApplianceId("");
      setPeerPortId("");
      setAirApId("");
      setPath([]);
    }
  }, [isOpen]);

  // A cable joins two things at ONE site (#376): the appliance's.
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites, enabled: isOpen });
  const site = appliance.site_id;
  const own = { media: port?.media ?? null, speed: port?.speed ?? null };
  const from = { port_id: port?.id ?? "" };

  // An access point's own uplink can also go over the air (#580): to another
  // access point of its site that doesn't itself go through this one, or to a
  // router with an integrated one (#630).
  const canAir = !!port && isIntrinsicUplink(port, appliance.kind);
  const aps = useChoices(
    "uplink",
    { appliance_id: appliance.id },
    { value: airApId, label: (a) => a.name, enabled: isOpen && canAir && targetType === "air" },
  );
  /** How an access point offered is uplinked itself. */
  const airApDesc = (a: Choice) => {
    if (a.type === "router") return t("form.kind.router");
    const up = a.uplink;
    if (up?.through.length) return t("connect.apWireless", { path: [...up.through, up.owner].filter(Boolean).join(" → ") });
    if (up?.owner) {
      const end = up.port ? choicePortName(up.port, up.owner_type, { lower: true }) : up.interface;
      return t("connect.apCabled", { peer: `${up.owner} · ${end}` });
    }
    return t(up?.hidden ? "common:cantSee" : "card.uplinkNotConnected");
  };

  const mutation = useMutation({
    mutationFn: async (): Promise<unknown> => {
      if (!port) throw new Error("No port selected");
      if (targetType === "air") return updateAppliance(appliance.id, { wireless_uplink_id: airApId });
      if (targetType === "interface") {
        return linkPort(appliance.id, port.id, { peer_interface_id: interfaceId, path });
      }
      return linkPort(appliance.id, port.id, { peer_port_id: peerPortId, path });
    },
    onSuccess: () => {
      invalidateWiring(queryClient);
      onClose();
    },
  });

  const canSubmit =
    targetType === "air" ? !!airApId : pathOk && (targetType === "interface" ? !!interfaceId : !!peerPortId);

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
                <span className="font-mono">
                  {[appliance.name, portName(port, appliance.kind), typeAndSpeed(own.media, own.speed)].filter(Boolean).join(" · ")}
                </span>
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
                  <EntityAutocomplete<Choice>
                    id="connect-ap"
                    ariaLabel={t("connect.ap")}
                    items={aps.items}
                    remote={aps.remote}
                    value={airApId}
                    onChange={(id) => setAirApId(id ?? "")}
                    getKey={(a) => a.id}
                    searchText={(a) => a.name}
                    getLabel={(a) => a.name}
                    getTitle={(a) => <span className="font-mono">{a.name}</span>}
                    getDescription={airApDesc}
                    placeholder={t("connect.selectAp")}
                    emptyPlaceholder={t("connect.noOtherAps")}
                  />
                </div>
              ) : targetType === "interface" ? (
                <HostInterfacePicker
                  own={own}
                  from={from}
                  value={interfaceId}
                  onChange={setInterfaceId}
                  label={t("connect.hostInterface")}
                  placeholder={t("connect.selectInterface")}
                  emptyPlaceholder={t("connect.noFreeInterfaces")}
                />
              ) : (
                <AppliancePortPicker
                  own={own}
                  from={from}
                  applianceId={peerApplianceId}
                  portId={peerPortId}
                  onChange={(appliance, picked) => {
                    setPeerApplianceId(appliance);
                    setPeerPortId(picked);
                  }}
                  emptyPlaceholder={t("connect.noOtherAppliances")}
                />
              )}

              {targetType !== "air" && <PathFields value={path} onChange={setPath} site={site} from={appliance.name} />}

              <p className="text-[11px] text-default-500 pl-1 inline-flex items-center gap-1.5">
                {targetType === "air" ? <Wifi size={12} className="shrink-0" /> : <Cable size={12} className="shrink-0" />}
                {t(targetType === "air" ? "connect.airNote" : "connect.hiddenNote")}
                {site && ` ${t(targetType === "air" ? "connect.onlySiteAir" : "connect.onlySite", { site: sitesQ.data?.find((s) => s.id === site)?.name ?? "" })}`}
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
