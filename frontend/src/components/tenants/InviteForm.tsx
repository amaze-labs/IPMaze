import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { Controller, useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";

import { createTenantInvitation } from "@/api/endpoints/tenants";
import { InvitationCreateSchema, TENANT_ROLES, type InvitationCreate } from "@/api/schemas";
import { Segmented } from "@/components/common/Segmented";
import { AccessEndField } from "@/components/tenants/AccessEnd";
import { SitesField, SitesSummary } from "@/components/tenants/SiteLimit";
import { expiresAt, isPast, type Expiry } from "@/components/tokens/ExpiryField";
import { Button } from "@/components/ui/Button";
import { fieldLabel, TextInput } from "@/components/ui/fields";
import { EVERYTHING, limitOf, seesNothing, type CanSee } from "@/lib/siteLimit";

const NEVER: Expiry = { preset: "never", date: "" };

/** Invite somebody to a workspace, in its settings: who, as what, and for a
 *  viewer or a manager what they can see and until when (#742). */
export function InviteForm({ tenant, onInvited }: { tenant: { id: string; name: string }; onInvited: () => void }) {
  const { t } = useTranslation(["tenants", "common"]);
  const { control, handleSubmit, reset, watch, formState } = useForm<InvitationCreate>({
    resolver: zodResolver(InvitationCreateSchema),
    defaultValues: { identifier: "", role: "viewer" },
  });
  const [expiry, setExpiry] = useState<Expiry>(NEVER);
  const [canSee, setCanSee] = useState<CanSee>(EVERYTHING);
  const [tries, setTries] = useState(0);
  const role = watch("role");
  // An admin sees everything, for as long as they are one.
  const isLimitable = role !== "admin";
  const isSiteMissing = isLimitable && seesNothing(canSee);
  const until = isLimitable ? expiresAt(expiry) : null;

  const [sent, setSent] = useState(false);
  const mutation = useMutation({
    mutationFn: (input: InvitationCreate) => createTenantInvitation(tenant.id, input),
    meta: { conflict: t("settings.invite.conflict") },
    onSuccess: () => {
      reset();
      setExpiry(NEVER);
      setCanSee(EVERYTHING);
      setTries(0);
      onInvited();
      setSent(true);
      setTimeout(() => setSent(false), 1500);
    },
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        if (isSiteMissing) setTries((n) => n + 1);
        void handleSubmit((data) => {
          if (isSiteMissing) return;
          mutation.mutate({
            ...data,
            access_ends_at: until?.toISOString() ?? null,
            sites: isLimitable ? limitOf(canSee) : null,
          });
        })(e);
      }}
    >
      <Controller
        control={control}
        name="identifier"
        render={({ field }) => (
          <TextInput
            {...field}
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
      <Button
        type="submit"
        variant="primary"
        className="font-medium"
        startContent={<UserPlus size={15} />}
        isDisabled={until === undefined || (isLimitable && isPast(expiry))}
        isLoading={mutation.isPending}
      >
        {sent ? t("settings.invite.sent") : t("settings.invite.send")}
      </Button>
    </form>
  );
}
