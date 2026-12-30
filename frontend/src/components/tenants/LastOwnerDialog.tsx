import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { LogOut, Users } from "lucide-react";
import { useTranslation } from "react-i18next";

import { formatApiError } from "@/api/client";
import {
  addTenantOwner,
  removeTenantMember,
  removeTenantOwner,
  updateTenantMemberRole,
} from "@/api/endpoints/tenants";
import type { TenantMember, TenantRole } from "@/api/schemas";
import { NewOwnerSelect } from "@/components/tenants/NewOwnerSelect";
import { Button } from "@/components/ui/Button";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { memberName } from "@/lib/memberRole";

interface LastOwnerDialogProps {
  tenant: { id: string; name: string };
  myId: string;
  /** The other members. */
  others: TenantMember[];
  /** What the only owner wants: to leave, or a role that isn't owner. */
  wants: "leave" | TenantRole;
  isOpen: boolean;
  onClose: () => void;
  /** Somebody was named: the members changed, whatever happens next. */
  onNamed: () => void;
  onDone: () => void | Promise<void>;
  onDelete: () => void;
}

/** A workspace always has an owner (#738): its only one names another before
 *  leaving or taking a lower role, or deletes the workspace. */
export function LastOwnerDialog({ isOpen, ...props }: LastOwnerDialogProps) {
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
  myId,
  others,
  wants,
  onClose,
  onNamed,
  onDone,
  onDelete,
  onBusyChange,
}: Omit<LastOwnerDialogProps, "isOpen"> & { onBusyChange: (isBusy: boolean) => void }) {
  const { t } = useTranslation(["tenants", "common"]);
  const [chosen, setChosen] = useState<string | null>(null);
  // Two requests: the first one stands when the second is refused.
  const [named, setNamed] = useState<TenantMember | null>(null);
  const isLeaving = wants === "leave";
  const candidates = others.filter((m) => !m.is_owner);
  // The API also refuses when the owners in the list don't count: their
  // accounts are about to go, which it doesn't say and neither do we.
  const hasOtherOwners = candidates.length < others.length;
  const why = hasOtherOwners
    ? candidates.length > 0
      ? "settings.lastOwner.unavailable"
      : "settings.lastOwner.unavailableAlone"
    : candidates.length > 0
      ? "settings.lastOwner.description"
      : "settings.lastOwner.alone";

  const mutation = useMutation({
    meta: { errorToast: false }, // shown here (#287)
    mutationFn: async () => {
      if (!named) {
        setNamed(await addTenantOwner(tenant.id, chosen!));
        onNamed();
      }
      if (isLeaving) await removeTenantMember(tenant.id, myId);
      else if (wants === "admin") await removeTenantOwner(tenant.id, myId);
      else await updateTenantMemberRole(tenant.id, myId, wants);
      await onDone();
    },
    onMutate: () => onBusyChange(true),
    onSettled: () => onBusyChange(false),
  });

  const title = isLeaving
    ? t("settings.leave.confirmTitle", { name: tenant.name })
    : t("settings.lastOwner.roleTitle", { role: t(`roles.${wants}`) });
  const last = isLeaving ? t("settings.leave.button") : t("settings.lastOwner.changeRole");
  const both = isLeaving ? t("settings.lastOwner.nameAndLeave") : t("settings.lastOwner.nameAndChange");

  return (
    <>
      <ModalHeader icon={isLeaving ? LogOut : Users} title={title} />
      <ModalBody className="gap-4 py-5">
        <p className="text-sm leading-relaxed" role={named ? "status" : undefined}>
          {named
            ? t("settings.lastOwner.named", { name: memberName(named) })
            : t(why)}
        </p>
        {!named && candidates.length > 0 && (
          <div className="space-y-2">
            <NewOwnerSelect
              members={candidates}
              value={chosen}
              onChange={setChosen}
              isDisabled={mutation.isPending}
            />
            <p className="text-xs leading-relaxed text-default-500">
              {t(isLeaving ? "settings.lastOwner.canDelete" : "settings.owner.confirmDescription")}
            </p>
          </div>
        )}
        {!named && (
          <div className="flex items-center justify-between gap-3 rounded-medium border border-foreground/[0.08] px-3 py-2">
            <p className="min-w-0 text-sm">{t("settings.lastOwner.orDelete")}</p>
            <Button
              size="sm"
              variant="danger-soft"
              className="shrink-0"
              isDisabled={mutation.isPending}
              onPress={onDelete}
            >
              {t("settings.delete.button")}
            </Button>
          </div>
        )}
        <ModalError>{mutation.isError && formatApiError(mutation.error)}</ModalError>
      </ModalBody>
      <ModalFooter>
        <Button variant="outline" isDisabled={mutation.isPending} onPress={onClose}>
          {t(named ? "common:actions.close" : "common:actions.cancel")}
        </Button>
        {(named || candidates.length > 0) && (
          <Button
            variant="primary"
            isDisabled={!named && !chosen}
            isLoading={mutation.isPending}
            onPress={() => mutation.mutate()}
          >
            {named ? last : both}
          </Button>
        )}
      </ModalFooter>
    </>
  );
}
