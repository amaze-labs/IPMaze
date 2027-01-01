import { useState } from "react";
import { toast } from "@heroui/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { Controller, useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";

import { formatApiError } from "@/api/client";
import { createTenantInvitation } from "@/api/endpoints/tenants";
import { InvitationCreateSchema, TENANT_ROLES, type InvitationCreate } from "@/api/schemas";
import { Segmented } from "@/components/common/Segmented";
import { AccessEndField } from "@/components/tenants/AccessEnd";
import { SitesField, SitesSummary } from "@/components/tenants/SiteLimit";
import { expiresAt, isPast, type Expiry } from "@/components/tokens/ExpiryField";
import { Button } from "@/components/ui/Button";
import { fieldLabel, TextInput } from "@/components/ui/fields";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { EVERYTHING, limitOf, seesNothing, type CanSee } from "@/lib/siteLimit";

interface InviteDialogProps {
  tenant: { id: string; name: string };
  isOpen: boolean;
  onClose: () => void;
  onInvited: () => void;
}

/** Invite somebody to a workspace, from its members: who, as what, and for a
 *  viewer or a manager what they can see and until when (#742). */
export function InviteDialog({ isOpen, ...props }: InviteDialogProps) {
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

/** Mounted at each opening: it always starts empty. */
function Content({
  tenant,
  onClose,
  onInvited,
  onBusyChange,
}: Omit<InviteDialogProps, "isOpen"> & { onBusyChange: (isBusy: boolean) => void }) {
  const { t } = useTranslation(["tenants", "common"]);
  const { control, handleSubmit, watch, formState } = useForm<InvitationCreate>({
    resolver: zodResolver(InvitationCreateSchema),
    defaultValues: { identifier: "", role: "viewer" },
  });
  const [expiry, setExpiry] = useState<Expiry>({ preset: "never", date: "" });
  const [canSee, setCanSee] = useState<CanSee>(EVERYTHING);
  const [tries, setTries] = useState(0);
  const role = watch("role");
  // An admin sees everything, for as long as they are one.
  const isLimitable = role !== "admin";
  const isSiteMissing = isLimitable && seesNothing(canSee);
  const until = isLimitable ? expiresAt(expiry) : null;

  const mutation = useMutation({
    meta: { errorToast: false }, // shown here (#287)
    mutationFn: (input: InvitationCreate) => createTenantInvitation(tenant.id, input),
    onMutate: () => onBusyChange(true),
    onSuccess: () => {
      onInvited();
      onClose();
      toast.success(t("settings.invite.sent"));
    },
    onSettled: () => onBusyChange(false),
  });

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        if (isSiteMissing) setTries((n) => n + 1);
        void handleSubmit((data) => {
          if (isSiteMissing || mutation.isPending) return;
          mutation.mutate({
            ...data,
            access_ends_at: until?.toISOString() ?? null,
            sites: isLimitable ? limitOf(canSee) : null,
          });
        })(e);
      }}
    >
      <ModalHeader icon={UserPlus} title={t("settings.invite.title")} context={tenant.name} />
      <ModalBody className="gap-4 py-5">
        <Controller
          control={control}
          name="identifier"
          render={({ field }) => (
            <TextInput
              {...field}
              autoFocus
              aria-label={t("settings.identifier")}
              placeholder={t("settings.identifier")}
              isInvalid={!!formState.errors.identifier}
              errorMessage={formState.errors.identifier?.message}
            />
          )}
        />
        <Controller
          control={control}
          name="role"
          render={({ field }) => (
            <div>
              <p className={fieldLabel}>{t("common:fields.role")}</p>
              <Segmented
                label={t("common:fields.role")}
                value={field.value}
                onChange={field.onChange}
                options={[...TENANT_ROLES].reverse().map((r) => ({ id: r, label: t(`roles.${r}`) }))}
              />
            </div>
          )}
        />
        {isLimitable && (
          <>
            <SitesField value={canSee} tries={tries} onChange={setCanSee} />
            <AccessEndField workspace={tenant.name} value={expiry} onChange={setExpiry} />
            <SitesSummary value={canSee} canChange={role === "manager"} />
          </>
        )}
      </ModalBody>
      {/* The error beside the buttons: many sites push the body's end away. */}
      <ModalFooter className="flex-wrap items-center">
        <ModalError className="min-w-0 flex-1 basis-60">
          {mutation.isError && formatApiError(mutation.error, { conflict: t("settings.invite.conflict") })}
        </ModalError>
        <Button type="button" variant="outline" isDisabled={mutation.isPending} onPress={onClose}>
          {t("common:actions.cancel")}
        </Button>
        <Button
          type="submit"
          variant="primary"
          isDisabled={until === undefined || (isLimitable && isPast(expiry))}
          isLoading={mutation.isPending}
        >
          {t("settings.invite.send")}
        </Button>
      </ModalFooter>
    </form>
  );
}
