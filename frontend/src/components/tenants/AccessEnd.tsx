import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { differenceInCalendarDays } from "date-fns";
import { Calendar, Clock, Eye } from "lucide-react";
import { useTranslation } from "react-i18next";

import { formatApiError } from "@/api/client";
import { setTenantMemberAccessEnd } from "@/api/endpoints/tenants";
import type { TenantMember } from "@/api/schemas";
import { Fact, SOON_DAYS } from "@/components/common/Fact";
import { ExpiryField, expiresAt, expiryOf, isPast, isSameExpiry, type Expiry } from "@/components/tokens/ExpiryField";
import { Button } from "@/components/ui/Button";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { lastDay } from "@/lib/accessEnd";
import { memberName } from "@/lib/memberRole";

const PRESETS = ["never", "days30", "days90", "date"] as const;

/** When a viewer's or a manager's access ends (#742): in the invitation, where
 *  nobody has a name yet, and in the window of a member. */
export function AccessEndField({
  workspace,
  name,
  ...field
}: {
  workspace: string;
  name?: string;
  value: Expiry;
  stored?: string | null;
  onChange: (value: Expiry) => void;
}) {
  const { t } = useTranslation(["tenants", "errors"]);
  return (
    <ExpiryField
      {...field}
      presets={PRESETS}
      label={t("access.ends")}
      dateLabel={t("access.lastDay")}
      past={t("errors:access_end_past")}
      onDay={(date) => (name ? t("access.leavesOn", { date, name, workspace }) : t("access.theyLeaveOn", { date, workspace }))}
    />
  );
}

/** In a member's row: until when, amber from 14 days before. */
export function AccessEndFact({ at }: { at: string }) {
  const { t } = useTranslation("tenants");
  const days = differenceInCalendarDays(new Date(at), new Date());
  if (days > SOON_DAYS) return <Fact icon={Calendar}>{t("access.until", { date: lastDay(at) })}</Fact>;
  return (
    <Fact icon={Clock} tone="warning">
      <span title={lastDay(at)}>{days <= 0 ? t("access.endsToday") : t("access.endsIn", { count: days })}</span>
    </Fact>
  );
}

interface AccessDialogProps {
  tenant: { id: string; name: string };
  /** A viewer or a manager; an admin's access has no end. */
  member: TenantMember;
  isOpen: boolean;
  onClose: () => void;
  /** Also after a refusal: the list may be old. */
  onSettled: () => void;
}

/** A member's access to a workspace, opened from their row. */
export function AccessDialog({ isOpen, ...props }: AccessDialogProps) {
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
  member,
  onClose,
  onSettled,
  onBusyChange,
}: Omit<AccessDialogProps, "isOpen"> & { onBusyChange: (isBusy: boolean) => void }) {
  const { t } = useTranslation(["tenants", "common"]);
  const name = memberName(member);
  // As it was when the window opened: a refetch must not move what is picked.
  const [stored] = useState(member.access_ends_at ?? null);
  const [expiry, setExpiry] = useState<Expiry>(() => expiryOf(stored));
  const until = expiresAt(expiry);

  const mutation = useMutation({
    meta: { errorToast: false }, // shown here (#287)
    mutationFn: () => setTenantMemberAccessEnd(tenant.id, member.user_id, until?.toISOString() ?? null),
    onMutate: () => onBusyChange(true),
    onSuccess: onClose,
    onSettled: () => {
      onBusyChange(false);
      onSettled();
    },
  });

  return (
    <>
      <ModalHeader
        icon={Eye}
        title={t("access.title", { name })}
        context={t("access.context", { role: t(`roles.${member.role}`), workspace: tenant.name })}
      />
      <ModalBody className="gap-4 py-5">
        <AccessEndField workspace={tenant.name} name={name} value={expiry} stored={stored} onChange={setExpiry} />
        <ModalError>{mutation.isError && formatApiError(mutation.error)}</ModalError>
      </ModalBody>
      <ModalFooter>
        <Button variant="outline" isDisabled={mutation.isPending} onPress={onClose}>
          {t("common:actions.cancel")}
        </Button>
        <Button
          variant="primary"
          isDisabled={until === undefined || isPast(expiry) || isSameExpiry(expiry, expiryOf(stored))}
          isLoading={mutation.isPending}
          onPress={() => mutation.mutate()}
        >
          {t("common:actions.save")}
        </Button>
      </ModalFooter>
    </>
  );
}
