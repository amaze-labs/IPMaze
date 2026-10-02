import { useEffect } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";

import { formatApiError } from "@/api/client";
import { TenantCreate, TenantCreateSchema } from "@/api/schemas";
import { createTenant } from "@/api/endpoints/tenants";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { TextAreaInput, TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";

interface CreateTenantModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function CreateTenantModal({ isOpen, onClose }: CreateTenantModalProps) {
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
    mutationFn: async (input: TenantCreate) => createTenant(input),
    onSuccess: async (tenant) => {
      // Pull the fresh membership list, then switch into the new tenant so
      // the user lands in the workspace they just created (as its admin).
      await refreshTenants();
      setActiveTenant(tenant.id);
      onClose();
    },
  });

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="md"
      fit
    >
      {(close) => (
        <>
          <ModalHeader
            title="New tenant"
            context="A shared workspace you can invite others into. You'll be its first admin."
          />

          <ModalBody className="py-5">
            <form
              id="create-tenant-form"
              onSubmit={handleSubmit((data) => mutation.mutate(data))}
              className="space-y-5"
            >
              <div>
                <label htmlFor="tenant-name" className={fieldLabel}>
                  Name
                </label>
                <Controller
                  control={control}
                  name="name"
                  render={({ field }) => (
                    <TextInput
                      {...field}
                      id="tenant-name"
                      aria-label="Name"
                      isRequired
                      autoFocus
                      isInvalid={!!errors.name}
                      errorMessage={errors.name?.message}
                    />
                  )}
                />
              </div>

              <div>
                <label htmlFor="tenant-description" className={fieldLabel}>
                  Description{" "}
                  <span className={fieldLabelSuffix}>
                    (optional)
                  </span>
                </label>
                <Controller
                  control={control}
                  name="description"
                  render={({ field }) => (
                    <TextAreaInput
                      {...field}
                      id="tenant-description"
                      aria-label="Description"
                      value={field.value ?? ""}
                      minRows={2}
                      isInvalid={!!errors.description}
                      errorMessage={errors.description?.message}
                    />
                  )}
                />
              </div>

              <ModalError>{mutation.isError && formatApiError(mutation.error)}</ModalError>
            </form>
          </ModalBody>

          <ModalFooter>
            <Button variant="outline" onPress={close}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="create-tenant-form"
              variant="primary"
              isLoading={isSubmitting || mutation.isPending}
            >
              Create tenant
            </Button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
