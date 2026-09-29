import { useEffect } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";

import { TenantCreate, TenantCreateSchema } from "@/api/schemas";
import { createTenant } from "@/api/endpoints/tenants";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { TextAreaInput, TextInput } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";

interface CreateTenantModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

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
    >
      {(close) => (
        <>
          <ModalHeader className="flex flex-col gap-2 pb-4">
            <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
              New workspace
            </span>
            <span className="text-xl font-semibold tracking-tight leading-tight">
              Create a tenant
            </span>
            <span className="text-sm text-default-500 font-normal tracking-normal normal-case leading-relaxed">
              A shared workspace you can invite others into. You'll be its
              first admin.
            </span>
          </ModalHeader>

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
                  <span className="text-default-500 normal-case tracking-normal">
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

              {mutation.isError && (
                <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                  {(mutation.error as Error).message}
                </div>
              )}
            </form>
          </ModalBody>

          <ModalFooter className="pt-4 flex items-center justify-end gap-2">
            <Button variant="ghost" className="!rounded-2xl" onPress={close}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="create-tenant-form"
              variant="primary"
              className="!rounded-2xl shadow-glow-sm font-medium"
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
