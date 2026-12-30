import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BellOff } from "lucide-react";
import { useTranslation } from "react-i18next";

import { listAgain } from "@/api/endpoints/scans";
import type { Scan } from "@/api/schemas";
import { Button } from "@/components/ui/Button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { timeAgo } from "@/lib/formatDate";
import { useNow } from "@/lib/useNow";

/** The devices the scans of a network don't tell about, each with where one
 *  last saw it. */
export function IgnoredDialog({
  scan,
  canWrite,
  isOpen,
  onClose,
}: {
  scan: Scan;
  canWrite: boolean;
  isOpen: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation(["scan", "common"]);
  const now = useNow();
  const queryClient = useQueryClient();
  const again = useMutation({
    mutationFn: (id: string) => listAgain(scan.network_id, id),
    // Pending until the list is read again: the row goes with its button.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["networks"] }),
  });
  return (
    <Modal isOpen={isOpen} onOpenChange={(o) => !o && onClose()} size="lg" fit>
      {(close) => (
        <>
          <ModalHeader
            icon={BellOff}
            title={t("ignoredDevices.title")}
            context={<><span className="font-mono">{scan.subnet}</span> · {t("ignoredDevices.always")}</>}
          />
          <ModalBody className="py-5">
            {scan.ignored.length === 0 ? (
              <p className="text-sm text-default-500">{t("ignoredDevices.none")}</p>
            ) : (
              <ul className="divide-y divide-foreground/[0.06] rounded-2xl border border-foreground/[0.06]">
                {scan.ignored.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3 text-[13px]">
                    <span className="min-w-0 flex-1 basis-[150px] break-words">
                      <span className={d.note ? "block" : "block text-default-400"}>{d.note ?? t("ignoredDevices.noNote")}</span>
                      {d.vendor && <span className="block text-xs text-default-400">{d.vendor}</span>}
                    </span>
                    <span className="min-w-0 flex-1 basis-[190px]">
                      <span className="block font-mono text-xs">{d.mac ?? d.ip}</span>
                      <span className="block text-xs text-default-400">
                        {d.last_seen_at
                          ? [d.mac && d.last_ip, timeAgo(d.last_seen_at, now)].filter(Boolean).join(", ")
                          : t("ignoredDevices.neverSeen")}
                      </span>
                    </span>
                    {canWrite && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="ml-auto"
                        aria-label={t("ignoredDevices.listAgainWhich", { device: d.note ?? d.mac ?? d.ip })}
                        isLoading={again.isPending && again.variables === d.id}
                        isDisabled={again.isPending && again.variables !== d.id}
                        onPress={() => again.mutate(d.id)}
                      >
                        {t("ignoredDevices.listAgain")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onPress={close}>{t("common:actions.close")}</Button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
