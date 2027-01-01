import { EthernetPort } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { createAppliancePort, setPortUplink, updateAppliancePort } from "@/api/endpoints/appliances";
import { listHosts } from "@/api/endpoints/hosts";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listNetworks } from "@/api/endpoints/networks";
import { PORT_ROLES, type ApplianceOverview, type OverviewPort, type PortRole } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { LinesGoNote } from "@/components/common/LinesGoNote";
import { UplinkFields } from "@/components/common/UplinkFields";
import type { PublicAddressesHandle } from "@/components/common/PublicAddressesField";
import { usePathReady } from "@/components/inLine/PathFields";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { interfaceLabel } from "@/lib/interfaces";
import { portName } from "@/lib/ports";
import { invalidatePublicAddresses } from "@/lib/publicAddresses";
import { uplinkDraft, uplinkWrite, type UplinkDraft } from "@/lib/uplinks";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  a: ApplianceOverview;
  /** The interface to edit; null adds one. */
  port: OverviewPort | null;
}

/** An interface of a virtual appliance (#584): a virtual NIC, so a name, a
 *  role, a MAC, the bridges it is on and, on a WAN one, its Internet line.
 *  No speed, media or PoE: it is no socket. */
export function VirtualPortModal({ isOpen, onClose, a, port }: Props) {
  const { t } = useTranslation(["appliances", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const addresses = useRef<PublicAddressesHandle>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState<PortRole>("access");
  const [mac, setMac] = useState("");
  const [bridges, setBridges] = useState<string[]>([]);
  const [uplink, setUplink] = useState<UplinkDraft>(() => uplinkDraft(null));
  const pathOk = usePathReady(uplink.recorded ? uplink.path : []);

  useEffect(() => {
    if (!isOpen) return;
    setName(port?.label ?? "");
    setRole(port?.role ?? "access");
    setMac(port?.mac ?? "");
    setBridges(port?.bridges.map((b) => b.interface_id) ?? []);
    setUplink(uplinkDraft(port?.uplink));
  }, [isOpen, port]);

  const hostsQ = useQuery({ queryKey: ["hosts"], queryFn: listHosts, enabled: isOpen });
  const interfacesQ = useQuery({ queryKey: ["interfaces"], queryFn: listInterfaces, enabled: isOpen });
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks, enabled: isOpen });
  // The bridges of the nodes it may run on, like a VM's (a bond's member is
  // the bond's: its device interface is what gets bridged).
  const nodes = new Set(a.parents.map((p) => p.id));
  const hostName = new Map((hostsQ.data ?? []).map((h) => [h.id, h.hostname]));
  const candidates = (interfacesQ.data ?? [])
    .filter((i) => nodes.has(i.host_id) && !i.bond_id)
    .map((i) => ({
      id: i.id,
      label: `${hostName.get(i.host_id) ?? ""} · ${interfaceLabel(i, networksQ.data?.find((n) => n.id === i.network_id))}`,
    }))
    .sort((x, y) => x.label.localeCompare(y.label));

  const mutation = useMutation({
    mutationFn: async (draft: UplinkDraft) => {
      const body = {
        label: name.trim() || null,
        role,
        mac: mac.trim() || null,
        bridge_interface_ids: bridges,
      };
      const keep = role === "wan" && draft.recorded;
      const saved = port
        ? await updateAppliancePort(a.id, port.id, { ...body, ...(port.uplink && !keep ? { remove_uplink: true } : {}) })
        : await createAppliancePort(a.id, body);
      if (keep) await setPortUplink(a.id, saved.id, uplinkWrite(draft));
      return saved;
    },
    onSuccess: () => {
      invalidatePublicAddresses(queryClient);
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      queryClient.invalidateQueries({ queryKey: ["appliance", a.id] });
      // A node's page shows the bridge it is on.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      onClose();
    },
  });

  const roles = PORT_ROLES.filter((r) => r !== "wan" || a.kind === "router" || port?.role === "wan");

  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => !open && onClose()} size="md" fit>
      {(close) => (
        <>
          <ModalHeader
            icon={EthernetPort}
            title={t(port ? "virtual.editInterface" : "virtual.addInterface")}
            context={
              <>
                <span className="font-mono">{a.name}</span>
                {port && ` · ${portName(port, a.kind)}`}
              </>
            }
          />
          <ModalBody className="py-5">
            <form
              id="virtual-port-form"
              onSubmit={(e) => {
                e.preventDefault();
                // What is still typed in the address field counts too.
                const list = addresses.current?.commit();
                if (list === null) return;
                mutation.mutate(list ? { ...uplink, addresses: list } : uplink);
              }}
              className="space-y-5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="vport-name" className={fieldLabel}>
                    {t("common:fields.name")} <span className={fieldLabelSuffix}>{t("portForm.optional")}</span>
                  </label>
                  <TextInput id="vport-name" aria-label={t("common:fields.name")} value={name} onValueChange={setName} maxLength={120} />
                </div>
                <div>
                  <label className={fieldLabel}>{t("common:fields.role")}</label>
                  <SelectInput aria-label={t("common:fields.role")} value={role} onChange={(k) => k != null && setRole(k as PortRole)}>
                    {roles.map((r) => (
                      <SelectItem key={r} id={r} textValue={t(`role.${r}` as `role.${PortRole}`)} />
                    ))}
                  </SelectInput>
                </div>
              </div>
              <div>
                <label htmlFor="vport-mac" className={fieldLabel}>
                  MAC <span className={fieldLabelSuffix}>{t("portForm.optional")}</span>
                </label>
                <TextInput id="vport-mac" aria-label="MAC" value={mac} onValueChange={setMac} className="font-mono" />
              </div>
              <div>
                <label className={fieldLabel}>{t("virtual.bridges")}</label>
                <SelectInput
                  selectionMode="multiple"
                  aria-label={t("virtual.bridges")}
                  value={bridges}
                  onChange={(keys) => setBridges(keys.map(String))}
                  isDisabled={candidates.length === 0}
                  placeholder="—"
                >
                  {candidates.map((c) => (
                    <SelectItem key={c.id} id={c.id} textValue={c.label} />
                  ))}
                </SelectInput>
                <p className="mt-1.5 pl-1 text-[11px] text-default-500">
                  {t(nodes.size === 0 ? "virtual.noNode" : "virtual.bridgesHint")}
                </p>
              </div>
              {port?.uplink && !(role === "wan" && uplink.recorded) && (
                <p className="text-xs">
                  <LinesGoNote lines={[port.uplink]} />
                </p>
              )}
              {role === "wan" && (
                <UplinkFields
                  value={uplink}
                  onChange={setUplink}
                  none={t("portForm.uplink.none")}
                  siteId={a.site_id}
                  uplinkId={port?.uplink?.id}
                  from={a.name}
                  addressesRef={addresses}
                />
              )}
            </form>
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            <ReadOnlyTooltip show={!canWrite}>
              <Button type="submit" form="virtual-port-form" variant="primary" isLoading={mutation.isPending} isDisabled={!canWrite || !pathOk}>
                {t(port ? "portForm.saveChanges" : "virtual.addInterface")}
              </Button>
            </ReadOnlyTooltip>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
