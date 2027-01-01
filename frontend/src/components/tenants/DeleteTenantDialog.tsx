import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { formatApiError } from "@/api/client";
import { deleteTenant } from "@/api/endpoints/tenants";
import type { TenantMember } from "@/api/schemas";
import { ExportButton } from "@/components/common/ExportButton";
import { Button } from "@/components/ui/Button";
import { TextInput, fieldLabel } from "@/components/ui/fields";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { formatList } from "@/lib/formatList";
import { memberName } from "@/lib/memberRole";

interface DeleteTenantDialogProps {
  tenant: { id: string; name: string };
  /** The other members. */
  others: TenantMember[];
  isOpen: boolean;
  onClose: () => void;
  onDeleted: () => void | Promise<void>;
}

/** Deleting a shared workspace, for its owners (#738): who loses it, a copy
 *  to save first, and its name typed. The API asks for no name: this is only
 *  against a click in the wrong workspace. */
export function DeleteTenantDialog({ isOpen, ...props }: DeleteTenantDialogProps) {
  const [isBusy, setIsBusy] = useState(false);
  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !isBusy) props.onClose();
      }}
      size="sm"
      fit
    >
      <Content {...props} onBusyChange={setIsBusy} />
    </Modal>
  );
}

function Content({
  tenant,
  others,
  onClose,
  onDeleted,
  onBusyChange,
}: Omit<DeleteTenantDialogProps, "isOpen"> & { onBusyChange: (isBusy: boolean) => void }) {
  const { t } = useTranslation(["tenants", "common"]);
  const id = useId();
  const [typed, setTyped] = useState("");
  const matches = typed.trim() === tenant.name.trim();
  const owners = others.filter((m) => m.is_owner);

  const mutation = useMutation({
    meta: { errorToast: false }, // shown here (#287)
    mutationFn: async () => {
      await deleteTenant(tenant.id);
      await onDeleted();
    },
    onMutate: () => onBusyChange(true),
    onSettled: () => onBusyChange(false),
  });

  return (
    <>
      <ModalHeader icon={Trash2} title={t("settings.delete.confirmTitle", { name: tenant.name })} />
      <ModalBody className="gap-4 py-5">
        <div className="space-y-2 text-sm leading-relaxed">
          <p>
            <Trans
              t={t}
              i18nKey="settings.delete.confirmDescription"
              components={{ b: <span className="font-medium" /> }}
            />
          </p>
          {others.length > 0 && <p>{t("settings.delete.othersLoseAccess", { count: others.length })}</p>}
          {owners.length > 0 && <p>{t("settings.owner.others", { names: formatList(owners.map(memberName)) })}</p>}
        </div>
        <div className="flex items-center justify-between gap-3 rounded-medium border border-foreground/[0.08] px-3 py-2">
          <p className="min-w-0 text-sm">{t("settings.delete.exportFirst")}</p>
          <ExportButton tenant={tenant.id} name={tenant.name} />
        </div>
        <form
          id={id}
          onSubmit={(e) => {
            e.preventDefault();
            if (matches && !mutation.isPending) mutation.mutate();
          }}
        >
          <label htmlFor={`${id}-name`} className={fieldLabel}>
            {t("settings.delete.typeName")}
          </label>
          <TextInput
            id={`${id}-name`}
            value={typed}
            onValueChange={setTyped}
            placeholder={tenant.name}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck="false"
          />
        </form>
        <ModalError>{mutation.isError && formatApiError(mutation.error)}</ModalError>
      </ModalBody>
      <ModalFooter>
        <Button variant="outline" isDisabled={mutation.isPending} onPress={onClose}>
          {t("common:actions.cancel")}
        </Button>
        <Button type="submit" form={id} variant="danger" isDisabled={!matches} isLoading={mutation.isPending}>
          {t("settings.delete.button")}
        </Button>
      </ModalFooter>
    </>
  );
}
