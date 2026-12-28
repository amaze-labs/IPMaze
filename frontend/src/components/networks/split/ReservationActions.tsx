/**
 * Reservations in the address readout (#246): "Reserve" on a free address,
 * "Edit note" and "Release" on a reserved one. A reservation is used space,
 * so every write invalidates `["networks"]` (usage, addresses, next-ip) and
 * `["sites"]` (the site overview's allocation).
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "@heroui/react";
import { Bookmark, Pencil, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { formatApiError } from "@/api/client";
import { createReservation, deleteReservation, updateReservation } from "@/api/endpoints/reservations";
import type { Network, NetworkAddress } from "@/api/schemas";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { ERROR_TOAST_MS } from "@/lib/mutationErrors";

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ["networks"] });
    qc.invalidateQueries({ queryKey: ["sites"] });
  };
}

function NoteModal({
  isOpen,
  title,
  ip,
  network,
  initial,
  onSave,
  onClose,
}: {
  isOpen: boolean;
  title: string;
  ip: string;
  network: Network;
  initial: string;
  onSave: (note: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation(["networks", "common"]);
  const [note, setNote] = useState(initial);
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setSaving(true);
    try {
      await onSave(note.trim());
      onClose();
    } catch (e) {
      // Not a mutation, so the cache's handler never sees it: the same
      // toast by hand (#287).
      toast.danger(formatApiError(e), { timeout: ERROR_TOAST_MS });
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal isOpen={isOpen} onOpenChange={(o) => !o && onClose()} size="sm" fit aria-label={title}>
      {(close) => (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) submit();
          }}
        >
          <ModalHeader
            icon={Bookmark}
            title={title}
            context={
              <>
                <span className="font-mono">{ip}</span> · <span className="font-mono">{network.subnet}</span>
              </>
            }
          />
          <ModalBody className="py-4">
            <TextInput
              label={t("reservation.note")}
              description={t("reservation.noteHint")}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={255}
              isRequired
              autoFocus
            />
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            <Button variant="primary" type="submit" isDisabled={!note.trim()} isLoading={saving}>
              {t("common:actions.save")}
            </Button>
          </ModalFooter>
        </form>
      )}
    </Modal>
  );
}

/** "Reserve" on a free address. */
export function ReserveButton({ network, ip, canWrite }: { network: Network; ip: string; canWrite: boolean }) {
  const { t } = useTranslation("networks");
  const [open, setOpen] = useState(false);
  const invalidate = useInvalidate();
  return (
    <>
      <ReadOnlyTooltip show={!canWrite}>
        <Button variant="outline" size="sm" isDisabled={!canWrite} onPress={() => setOpen(true)} startContent={<Bookmark size={13} />}>
          {t("reservation.reserve")}
        </Button>
      </ReadOnlyTooltip>
      {open && (
        <NoteModal
          isOpen
          title={t("reservation.reserveTitle")}
          ip={ip}
          network={network}
          initial=""
          onSave={(note) => createReservation({ network_id: network.id, ip, note }).then(invalidate)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** "Edit note" and "Release" on a reserved address. */
export function ReservationControls({ network, row, canWrite }: { network: Network; row: NetworkAddress; canWrite: boolean }) {
  const { t } = useTranslation("networks");
  const [editing, setEditing] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const invalidate = useInvalidate();
  const release = useMutation({
    mutationFn: () => deleteReservation(row.reservation_id!),
    onSuccess: () => {
      invalidate();
      setReleasing(false);
    },
  });
  return (
    <>
      <ReadOnlyTooltip show={!canWrite}>
        <Button variant="outline" size="sm" isDisabled={!canWrite} onPress={() => setEditing(true)} startContent={<Pencil size={13} />}>
          {t("reservation.editNote")}
        </Button>
      </ReadOnlyTooltip>
      <ReadOnlyTooltip show={!canWrite}>
        <Button variant="danger-soft" size="sm" isDisabled={!canWrite} onPress={() => setReleasing(true)} startContent={<X size={13} />}>
          {t("reservation.release")}
        </Button>
      </ReadOnlyTooltip>
      {editing && (
        <NoteModal
          isOpen
          title={t("reservation.editTitle")}
          ip={row.ip}
          network={network}
          initial={row.label ?? ""}
          onSave={(note) => updateReservation(row.reservation_id!, note).then(invalidate)}
          onClose={() => setEditing(false)}
        />
      )}
      <ConfirmDialog
        isOpen={releasing}
        onClose={() => setReleasing(false)}
        onConfirm={() => release.mutate()}
        title={t("reservation.releaseTitle")}
        description={t("reservation.releaseDescription", { ip: row.ip, note: row.label })}
        confirmLabel={t("reservation.release")}
        isLoading={release.isPending}
      />
    </>
  );
}
