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
import { expiresAt, isPast, type Expiry } from "@/components/tokens/ExpiryField";
import { Button } from "@/components/ui/Button";
import { fieldLabel, TextInput } from "@/components/ui/fields";

const NEVER: Expiry = { preset: "never", date: "" };

/** Invite somebody to a workspace, in its settings: who, as what, and for a
 *  viewer or a manager until when (#742). */
export function InviteForm({ tenant, onInvited }: { tenant: { id: string; name: string }; onInvited: () => void }) {
  const { t } = useTranslation(["tenants", "common"]);
  const { control, handleSubmit, reset, watch, formState } = useForm<InvitationCreate>({
    resolver: zodResolver(InvitationCreateSchema),
    defaultValues: { identifier: "", role: "viewer" },
  });
  const [expiry, setExpiry] = useState<Expiry>(NEVER);
  const hasEnd = watch("role") !== "admin";
  const until = hasEnd ? expiresAt(expiry) : null;

  const [sent, setSent] = useState(false);
  const mutation = useMutation({
    mutationFn: (input: InvitationCreate) => createTenantInvitation(tenant.id, input),
    meta: { conflict: t("settings.invite.conflict") },
    onSuccess: () => {
      reset();
      setExpiry(NEVER);
      onInvited();
      setSent(true);
      setTimeout(() => setSent(false), 1500);
    },
  });

  return (
    <form
      className="space-y-4"
      onSubmit={handleSubmit((data) => mutation.mutate({ ...data, access_ends_at: until?.toISOString() ?? null }))}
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
      {hasEnd && <AccessEndField workspace={tenant.name} value={expiry} onChange={setExpiry} />}
      <Button
        type="submit"
        variant="primary"
        className="font-medium"
        startContent={<UserPlus size={15} />}
        isDisabled={until === undefined || (hasEnd && isPast(expiry))}
        isLoading={mutation.isPending}
      >
        {sent ? t("settings.invite.sent") : t("settings.invite.send")}
      </Button>
    </form>
  );
}
