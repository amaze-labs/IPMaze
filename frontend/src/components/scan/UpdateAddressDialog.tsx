import { useState } from "react";
import { ArrowRight, Network } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import type { ScanFinding } from "@/api/schemas";
import { Segmented } from "@/components/common/Segmented";
import { Button } from "@/components/ui/Button";
import { fieldLabel } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { devicesOf } from "@/lib/scanFinds";

import { useCorrection } from "./useCorrection";

const LEASES = ["dhcp", "reserved"] as const;

/** A recorded host that now answers in the DHCP pool: a scan can't tell a
 *  lease from an address the server always gives it, so the person says. */
export function UpdateAddressDialog({
  find,
  onSaved,
  onClose,
}: {
  find: ScanFinding;
  onSaved: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["scan", "common", "hosts"]);
  // A reservation stays one unless the person says otherwise.
  const [lease, setLease] = useState<(typeof LEASES)[number]>(find.fix?.addressing === "reserved" ? "reserved" : "dhcp");
  const update = useCorrection(find, () => {
    onSaved();
    onClose();
  });
  const ip = find.ip!;
  const before = find.recorded[0];
  return (
    <Modal isOpen onOpenChange={(o) => !o && onClose()} size="sm" fit>
      {(close) => (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!update.isPending) update.mutate(lease === "dhcp" ? { addressing: lease, ip: null } : { addressing: lease, ip });
          }}
        >
          <ModalHeader
            icon={Network}
            title={t("update.title", { name: devicesOf(find)[0]?.name })}
            context={<Trans t={t} i18nKey="update.recordedAt" values={{ ip: before }} components={{ mono: <span className="font-mono" /> }} />}
          />
          <ModalBody className="gap-5 py-5 text-sm">
            <p className="text-default-500">
              <Trans t={t} i18nKey="update.answersAt" values={{ ip }} components={{ mono: <span className="font-mono text-[13px] text-foreground" /> }} />
            </p>
            <div>
              <span className={fieldLabel}>{t("hosts:ifaceForm.lease.label")}</span>
              <Segmented
                label={t("hosts:ifaceForm.lease.label")}
                value={lease}
                onChange={setLease}
                options={LEASES.map((id) => ({ id, label: t(`hosts:ifaceForm.lease.${id}.label`) }))}
              />
              <p className="mt-1.5 pl-1 text-[11px] text-default-500/80">{t(`hosts:ifaceForm.lease.${lease}.hint`)}</p>
            </div>
            <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border border-foreground/[0.08] bg-content2/60 px-3.5 py-2.5 text-[13px]">
              <span className="font-mono text-default-400">{before}</span>
              <ArrowRight size={14} className="shrink-0 text-default-400" aria-hidden />
              <span>
                {lease === "dhcp" ? (
                  t("update.toDynamic")
                ) : (
                  <Trans t={t} i18nKey="update.toReserved" values={{ ip }} components={{ mono: <span className="font-mono" /> }} />
                )}
              </span>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onPress={close}>{t("common:actions.cancel")}</Button>
            <Button type="submit" isLoading={update.isPending}>{t("update.button")}</Button>
          </ModalFooter>
        </form>
      )}
    </Modal>
  );
}
