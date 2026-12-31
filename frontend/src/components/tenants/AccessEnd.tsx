import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { differenceInCalendarDays } from "date-fns";
import { Calendar, Clock, Eye } from "lucide-react";
import { useTranslation } from "react-i18next";

import { formatApiError } from "@/api/client";
import { updateTenantMemberAccess } from "@/api/endpoints/tenants";
import type { TenantMember } from "@/api/schemas";
import { Fact, SOON_DAYS } from "@/components/common/Fact";
import { SitesField, SitesSummary } from "@/components/tenants/SiteLimit";
import { ExpiryField, expiresAt, expiryOf, isPast, isSameExpiry, type Expiry } from "@/components/tokens/ExpiryField";
import { Button } from "@/components/ui/Button";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { lastDay } from "@/lib/accessEnd";
import { memberName } from "@/lib/memberRole";
import { canSeeOf, limitOf, sameLimit, seesNothing, type CanSee } from "@/lib/siteLimit";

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

/** What a member's or an invitation's access is, under their name. */
export const accessFacts = "mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-default-500";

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

/** What a member can see and until when, opened from their row. */
export function AccessDialog({ isOpen, ...props }: AccessDialogProps) {
  const [isBusy, setIsBusy] = useState(false);
  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !isBusy) props.onClose();
      }}
      size="md"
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
  const [stored] = useState({ endsAt: member.access_ends_at ?? null, sites: member.sites ?? null });
  const [expiry, setExpiry] = useState<Expiry>(() => expiryOf(stored.endsAt));
  const [canSee, setCanSee] = useState<CanSee>(() => canSeeOf(stored.sites));
  const [tries, setTries] = useState(0);
  const until = expiresAt(expiry);
  const sites = limitOf(canSee);
  // The sites were deleted: the date can change without picking others.
  const siteless = stored.sites?.site_ids.length === 0;
  const isSiteMissing = !siteless && seesNothing(canSee);
  const changes = {
    ...(!isSameExpiry(expiry, expiryOf(stored.endsAt)) && { access_ends_at: until?.toISOString() ?? null }),
    ...(!sameLimit(sites, stored.sites) && { sites }),
  };

  const mutation = useMutation({
    meta: { errorToast: false }, // shown here (#287)
    mutationFn: () => updateTenantMemberAccess(tenant.id, member.user_id, changes),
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
        <SitesField value={canSee} emptied={siteless} tries={tries} onChange={setCanSee} />
        <AccessEndField workspace={tenant.name} name={name} value={expiry} stored={stored.endsAt} onChange={setExpiry} />
        <SitesSummary value={canSee} canChange={member.role === "manager"} />
        {changes.sites && <p className="text-xs leading-relaxed text-default-500">{t("sees.copies")}</p>}
        <ModalError>{mutation.isError && formatApiError(mutation.error)}</ModalError>
      </ModalBody>
      <ModalFooter>
        <Button variant="outline" isDisabled={mutation.isPending} onPress={onClose}>
          {t("common:actions.cancel")}
        </Button>
        <Button
          variant="primary"
          isDisabled={
            until === undefined ||
            (!!changes.access_ends_at && isPast(expiry)) ||
            Object.keys(changes).length === 0
          }
          isLoading={mutation.isPending}
          onPress={() => (isSiteMissing ? setTries((n) => n + 1) : mutation.mutate())}
        >
          {t("common:actions.save")}
        </Button>
      </ModalFooter>
    </>
  );
}
