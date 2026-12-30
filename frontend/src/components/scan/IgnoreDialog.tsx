import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BellOff } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { ApiError, formatApiError } from "@/api/client";
import { ignoreDevice, listAgain } from "@/api/endpoints/scans";
import type { Scan, ScanFinding, ScanIgnore } from "@/api/schemas";
import { Button } from "@/components/ui/Button";
import { TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { devicesOf, hasRandomMac, makerOf, toIgnore } from "@/lib/scanFinds";

/** `NAME_MAX` in backend/models.py. */
const NOTE_MAX = 120;

/** "Ignore": the device isn't listed on this network any more, by its MAC, or
 *  by its address where the scan sees none. */
export function IgnoreDialog({
  find,
  scan,
  onIgnored,
  onClose,
}: {
  find: ScanFinding;
  scan: Scan;
  onIgnored: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["scan", "common"]);
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const targets = toIgnore(find, scan);

  // A finding with several MACs goes only when all of them are ignored: all in
  // one press, or none.
  const ignore = useMutation({
    mutationFn: async () => {
      const done: ScanIgnore[] = [];
      try {
        for (const target of targets) {
          try {
            done.push(await ignoreDevice(scan.network_id, { ...target, note: note.trim() || null }));
          } catch (err) {
            // Somebody ignored it meanwhile: that is what was asked.
            if (!(err instanceof ApiError && err.code === "scan_already_ignored")) throw err;
          }
        }
      } catch (err) {
        const undone = await Promise.allSettled(done.map((d) => listAgain(scan.network_id, d.id)));
        if (undone.every((u) => u.status === "fulfilled")) throw err;
        throw new Error(t("ignore.partly", { reason: formatApiError(err) }));
      }
    },
    onSuccess: () => {
      onIgnored();
      onClose();
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["networks"] }),
  });

  const mono = { mono: <span className="break-words font-mono text-[13px] text-foreground" /> };
  const macs = find.macs.map((m) => m.mac);
  const who = [devicesOf(find)[0]?.name ?? find.name, makerOf(find)].filter(Boolean).join(" · ");
  return (
    <Modal isOpen onOpenChange={(o) => !o && onClose()} size="sm" fit>
      {(close) => (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!ignore.isPending) ignore.mutate();
          }}
        >
          <ModalHeader icon={BellOff} title={t("ignore.title", { ip: find.ip })} context={who || undefined} />
          <ModalBody className="gap-4 py-5 text-sm">
            <p className="text-default-500">
              {macs.length === 0 ? (
                <Trans t={t} i18nKey="ignore.byIp" values={{ ip: find.ip }} components={mono} />
              ) : macs.length === 1 ? (
                <Trans t={t} i18nKey="ignore.byMac" values={{ mac: macs[0] }} components={mono} />
              ) : (
                <Trans t={t} i18nKey="ignore.byMacs" values={{ macs: macs.join(", ") }} components={mono} />
              )}
              {hasRandomMac(find) && ` ${t("ignore.random")}`}
            </p>
            <div>
              <label htmlFor="scan-ignore-note" className={fieldLabel}>
                {t("ignore.note")} <span className={fieldLabelSuffix}>{t("ignore.optional")}</span>
              </label>
              <TextInput
                id="scan-ignore-note"
                aria-label={t("ignore.note")}
                placeholder={t("ignore.noteHint")}
                value={note}
                onValueChange={setNote}
                maxLength={NOTE_MAX}
                autoFocus
              />
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onPress={close}>{t("common:actions.cancel")}</Button>
            <Button type="submit" isLoading={ignore.isPending}>{t("ignore.button")}</Button>
          </ModalFooter>
        </form>
      )}
    </Modal>
  );
}
