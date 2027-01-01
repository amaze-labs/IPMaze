import { Globe } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { applianceOverviewKey, getApplianceOverview, listAppliancesWhere, setPortUplink } from "@/api/endpoints/appliances";
import { isCellularMedia } from "@/api/schemas";
import type { PublicAddressesHandle } from "@/components/common/PublicAddressesField";
import { UplinkFields } from "@/components/common/UplinkFields";
import { usePathReady } from "@/components/inLine/PathFields";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, fieldLabel } from "@/components/ui/fields";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { portName } from "@/lib/ports";
import { invalidatePublicAddresses } from "@/lib/publicAddresses";
import { uplinkDraft, uplinkWrite, type UplinkDraft } from "@/lib/uplinks";

/** What the site subscribes to: what a primary line starts with. */
export interface Subscription {
  download_mbps?: number | null;
  upload_mbps?: number | null;
}

/**
 * The first line of a site, in one request (#610): which router, which port
 * (one that isn't WAN becomes it), then the fields of the port form.
 */
export function SetUpLineDialog({
  siteId,
  seen,
  subscription,
  onClose,
}: {
  siteId: string;
  /** What the agent reports and nothing records. */
  seen: string | null;
  subscription?: Subscription;
  onClose: () => void;
}) {
  const { t } = useTranslation(["publicAddresses", "common"]);
  const queryClient = useQueryClient();
  const routersQuery = useQuery({
    queryKey: ["appliances", { routersAt: siteId }],
    queryFn: () => listAppliancesWhere({ kind: ["router"], site_id: siteId }),
  });
  const addresses = useRef<PublicAddressesHandle>(null);

  const speed = {
    down: subscription?.download_mbps == null ? "" : String(subscription.download_mbps),
    up: subscription?.upload_mbps == null ? "" : String(subscription.upload_mbps),
  };
  const [draft, setDraft] = useState<UplinkDraft>(() => ({
    ...uplinkDraft(null),
    ...speed,
    recorded: true,
    addresses: seen ? [seen] : [],
  }));
  const [routerId, setRouterId] = useState<string | null>(null);
  const [portId, setPortId] = useState<string | null>(null);

  const routers = routersQuery.data ?? [];
  const router = routers.find((a) => a.id === routerId) ?? (routers.length === 1 ? routers[0] : null);
  const panel = useQuery({
    queryKey: applianceOverviewKey(router?.id ?? ""),
    queryFn: () => getApplianceOverview(router!.id),
    enabled: !!router,
  }).data;
  const ports = [...(panel?.ports ?? [])]
    .filter((p) => !p.uplink)
    .sort((a, b) => Number(b.role === "wan") - Number(a.role === "wan") || a.number - b.number);
  const port = ports.find((p) => p.id === portId) ?? null;
  const cellular = isCellularMedia(port?.media);
  const pathOk = usePathReady(cellular ? [] : draft.path);

  // The subscription is the main line's: another use doesn't take it along.
  const change = (next: UplinkDraft) => {
    if (next.role === draft.role) return setDraft(next);
    if (next.role !== "primary" && next.down === speed.down && next.up === speed.up) return setDraft({ ...next, down: "", up: "" });
    setDraft(next.role === "primary" && !next.down && !next.up ? { ...next, ...speed } : next);
  };

  const save = useMutation({
    mutationFn: (list: string[]) =>
      setPortUplink(router!.id, port!.id, { ...uplinkWrite({ ...draft, addresses: list }, cellular), make_wan: port!.role !== "wan" }),
    onSuccess: () => {
      invalidatePublicAddresses(queryClient);
      onClose();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const list = addresses.current?.commit();
    if (list === null || !router || !port) return;
    save.mutate(list ?? draft.addresses);
  };

  const none = routersQuery.isSuccess && !routers.length;

  return (
    <Modal isOpen onOpenChange={(open) => !open && onClose()} size="md">
      {(close) => (
        <>
          <ModalHeader icon={Globe} title={t("setUp.title")} />
          <ModalBody className="py-4">
            {none ? (
              <p className="text-[13px] text-default-500">
                {t("setUp.noRouter")}{" "}
                <Link to="/appliances" className="text-link hover:underline">
                  {t("setUp.appliances")}
                </Link>
              </p>
            ) : (
              <form id="set-up-line-form" className="flex flex-col gap-4" onSubmit={submit} noValidate>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className={fieldLabel}>{t("setUp.router")}</label>
                    <SelectInput
                      aria-label={t("setUp.router")}
                      value={router?.id ?? null}
                      placeholder={t("setUp.pickRouter")}
                      onChange={(k) => {
                        setRouterId(k == null ? null : String(k));
                        setPortId(null);
                      }}
                    >
                      {routers.map((a) => (
                        <SelectItem key={a.id} id={a.id} textValue={a.name} />
                      ))}
                    </SelectInput>
                  </div>
                  <div>
                    <label className={fieldLabel}>{t("setUp.port")}</label>
                    <SelectInput
                      aria-label={t("setUp.port")}
                      value={port?.id ?? null}
                      placeholder={t("setUp.pickPort")}
                      isDisabled={!router}
                      onChange={(k) => setPortId(k == null ? null : String(k))}
                    >
                      {ports.map((p) => (
                        <SelectItem
                          key={p.id}
                          id={p.id}
                          textValue={portName(p, router?.kind)}
                          description={p.role === "wan" ? "WAN" : t("setUp.becomesWan")}
                        />
                      ))}
                    </SelectInput>
                    {panel && !ports.length && <ModalError>{t("setUp.noPort")}</ModalError>}
                  </div>
                </div>
                <UplinkFields fixed value={draft} onChange={change} siteId={siteId} from={cellular ? undefined : (router?.name ?? "")} addressesRef={addresses} />
              </form>
            )}
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            {!none && (
              <Button type="submit" form="set-up-line-form" variant="primary" isLoading={save.isPending} isDisabled={!router || !port || !pathOk}>
                {t("common:actions.save")}
              </Button>
            )}
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
