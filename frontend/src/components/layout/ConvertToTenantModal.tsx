import { Building2 } from "lucide-react";
import { useEffect } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";

import { TenantCreate, TenantCreateSchema } from "@/api/schemas";
import { convertPersonalToTenant } from "@/api/endpoints/workspace";
import { useAuth } from "@/auth/AuthContext";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { TextAreaInput, TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";

interface ConvertToTenantModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Called after a successful conversion (e.g. to also close Settings). */
  onConverted?: () => void;
}

/**
 * Promote the caller's personal workspace into a new shared tenant. All
 * personal data moves into the tenant and the caller becomes its admin; the
 * personal workspace ends up empty. On success we switch the active scope into
 * the new tenant so the user immediately sees their data there.
 */
export function ConvertToTenantModal({
  isOpen,
  onClose,
  onConverted,
}: ConvertToTenantModalProps) {
  const { t } = useTranslation(["layout", "common"]);
  const { refresh } = useAuth();
  const { refreshTenants, setActiveTenant } = useTenant();

  const {
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<TenantCreate>({
    resolver: zodResolver(TenantCreateSchema),
    defaultValues: { name: "", description: "" },
  });

  useEffect(() => {
    if (isOpen) reset({ name: "", description: "" });
  }, [isOpen, reset]);

  const mutation = useMutation({
    mutationFn: async (input: TenantCreate) => convertPersonalToTenant(input),
    onSuccess: async (tenant) => {
      // Refresh the membership list, then drop into the new tenant (as admin)
      // so the moved data is visible right away. setActiveTenant invalidates
      // all cached queries for the new scope.
      // The user too: Personal is empty now, so a hide preference kept
      // from before applies again (#294).
      await refresh();
      await refreshTenants();
      setActiveTenant(tenant.id);
      onClose();
      onConverted?.();
    },
  });

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="sm"
      fit
    >
      {(close) => (
        <>
          <ModalHeader icon={Building2} title={t("convertTenant.title")} context={t("convertTenant.context")} />

          <ModalBody className="py-5">
            <form
              id="convert-to-tenant-form"
              onSubmit={handleSubmit((data) => mutation.mutate(data))}
              className="space-y-5"
            >
              <p className="text-xs text-default-500 leading-relaxed">
                <Trans
                  t={t}
                  i18nKey="convertTenant.body"
                  components={{ b: <span className="text-foreground font-medium" /> }}
                />
              </p>

              <div>
                <label htmlFor="convert-tenant-name" className={fieldLabel}>
                  {t("common:fields.name")}
                </label>
                <Controller
                  control={control}
                  name="name"
                  render={({ field }) => (
                    <TextInput
                      {...field}
                      id="convert-tenant-name"
                      aria-label={t("common:fields.name")}
                      isRequired
                      autoFocus
                      isInvalid={!!errors.name}
                      errorMessage={errors.name?.message}
                    />
                  )}
                />
              </div>

              <div>
                <label
                  htmlFor="convert-tenant-description"
                  className={fieldLabel}
                >
                  {t("common:fields.description")}{" "}
                  <span className={fieldLabelSuffix}>
                    {t("form.optional")}
                  </span>
                </label>
                <Controller
                  control={control}
                  name="description"
                  render={({ field }) => (
                    <TextAreaInput
                      {...field}
                      id="convert-tenant-description"
                      aria-label={t("common:fields.description")}
                      value={field.value ?? ""}
                      minRows={2}
                      isInvalid={!!errors.description}
                      errorMessage={errors.description?.message}
                    />
                  )}
                />
              </div>

            </form>
          </ModalBody>

          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            <Button
              type="submit"
              form="convert-to-tenant-form"
              variant="primary"
              isLoading={isSubmitting || mutation.isPending}
            >
              {t("convertTenant.title")}
            </Button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
