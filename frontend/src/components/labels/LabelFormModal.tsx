import { useEffect, useState } from "react";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Textarea,
  Tooltip,
} from "@heroui/react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import { Label, LabelCreate, LabelCreateSchema } from "@/api/schemas";
import { createLabel, updateLabel, deleteLabel } from "@/api/endpoints/labels";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { UuidChip } from "@/components/common/UuidChip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";

interface LabelFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  label?: Label | null;
  /** Fired with the freshly created label after a successful CREATE only. */
  onCreated?: (label: Label) => void;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

export function LabelFormModal({
  isOpen,
  onClose,
  label,
  onCreated,
}: LabelFormModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!label;

  const {
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<LabelCreate>({
    resolver: zodResolver(LabelCreateSchema),
    defaultValues: {
      name: "",
      description: "",
    },
  });

  useEffect(() => {
    if (isOpen) {
      reset(
        label
          ? {
              name: label.name,
              description: label.description ?? "",
            }
          : {
              name: "",
              description: "",
            }
      );
    }
  }, [isOpen, label, reset]);

  const mutation = useMutation({
    mutationFn: async (input: LabelCreate) =>
      isEdit ? updateLabel(label!.id, input) : createLabel(input),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["labels"] });
      if (!isEdit) onCreated?.(data);
      onClose();
    },
  });

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const deleteMutation = useMutation({
    mutationFn: async () => deleteLabel(label!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["labels"] });
      // Hosts using this label may be invalidated too once we have hosts
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      setConfirmDeleteOpen(false);
      onClose();
    },
  });

  const onDeleteClick = () => {
    if (label) setConfirmDeleteOpen(true);
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        backdrop="blur"
        size="lg"
        placement="center"
        scrollBehavior="inside"
        classNames={{
          base: "my-0 sm:my-8 rounded-none sm:rounded-large h-[100dvh] sm:h-auto max-h-[100dvh] sm:max-h-[85vh] bg-content1/95 border border-foreground/[0.08]",
          wrapper: "items-end sm:items-center !p-0 sm:p-4",
          backdrop: "bg-background/70 backdrop-blur-md",
          header: "border-b border-foreground/[0.06] pt-safe-modal sm:!pt-3",
          footer: "border-t border-foreground/[0.06] pb-safe-modal sm:!pb-3",
          closeButton: "hover:bg-foreground/[0.06] top-safe-modal sm:!top-2",
        }}
      >
        <ModalContent>
          {(close) => (
            <>
              <ModalHeader className="flex flex-col gap-2 pb-4">
                <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                  {isEdit ? "Edit label" : "New label"}
                </span>
                <span className="text-xl font-semibold tracking-tight leading-tight">
                  {isEdit ? label!.name : "Add a new label"}
                </span>
                {isEdit && label && (
                  <div className="pt-0.5">
                    <UuidChip value={label.id} truncate={false} />
                  </div>
                )}
              </ModalHeader>

              <ModalBody className="py-5">
                <form
                  id="label-form"
                  onSubmit={handleSubmit((data) => mutation.mutate(data))}
                  className="space-y-5"
                >
                  <div>
                    <label htmlFor="label-name" className={fieldLabel}>
                      Name
                    </label>
                    <Controller
                      control={control}
                      name="name"
                      render={({ field }) => (
                        <Input
                          {...field}
                          id="label-name"
                          aria-label="Name"
                          variant="bordered"
                          radius="md"
                          isRequired
                          isInvalid={!!errors.name}
                          errorMessage={errors.name?.message}
                          classNames={inputClassNames}
                        />
                      )}
                    />
                  </div>

                  <div>
                    <label htmlFor="label-description" className={fieldLabel}>
                      Description{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="description"
                      render={({ field }) => (
                        <Textarea
                          {...field}
                          id="label-description"
                          aria-label="Description"
                          value={field.value ?? ""}
                          minRows={3}
                          variant="bordered"
                          radius="md"
                          isInvalid={!!errors.description}
                          errorMessage={errors.description?.message}
                          classNames={inputClassNames}
                        />
                      )}
                    />
                  </div>

                  {mutation.isError && (
                    <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                      {(mutation.error as Error).message}
                    </div>
                  )}

                  {isEdit && label && (
                    <div className="pt-4 mt-1 border-t border-foreground/[0.05] grid grid-cols-2 gap-4">
                      <Tooltip
                        content={format(new Date(label.created_at), "PPpp")}
                        delay={300}
                        radius="md"
                        classNames={{
                          content:
                            "bg-content1/95 border border-foreground/[0.08]",
                        }}
                      >
                        <div className="flex flex-col gap-1 cursor-default">
                          <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
                            Created
                          </span>
                          <span className="text-sm text-default-500 leading-tight">
                            {formatDistanceToNow(new Date(label.created_at), {
                              addSuffix: true,
                            })}
                          </span>
                        </div>
                      </Tooltip>
                      <Tooltip
                        content={format(new Date(label.updated_at), "PPpp")}
                        delay={300}
                        radius="md"
                        classNames={{
                          content:
                            "bg-content1/95 border border-foreground/[0.08]",
                        }}
                      >
                        <div className="flex flex-col gap-1 cursor-default">
                          <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
                            Updated
                          </span>
                          <span className="text-sm text-default-500 leading-tight">
                            {formatDistanceToNow(new Date(label.updated_at), {
                              addSuffix: true,
                            })}
                          </span>
                        </div>
                      </Tooltip>
                    </div>
                  )}
                </form>
              </ModalBody>

              <ModalFooter className="pt-4 flex items-center justify-between">
                <div>
                  {isEdit && (
                    <ReadOnlyTooltip show={!canWrite}>
                      <Button
                        type="button"
                        variant="light"
                        color="danger"
                        className="!rounded-2xl"
                        startContent={<Trash2 size={14} />}
                        isLoading={deleteMutation.isPending}
                        isDisabled={!canWrite}
                        onPress={onDeleteClick}
                      >
                        Delete
                      </Button>
                    </ReadOnlyTooltip>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Button variant="light" className="!rounded-2xl" onPress={close}>
                    Cancel
                  </Button>
                  <ReadOnlyTooltip show={!canWrite}>
                    <Button
                      type="submit"
                      form="label-form"
                      color="primary"
                      className="!rounded-2xl shadow-glow-sm font-medium"
                      isLoading={isSubmitting || mutation.isPending}
                      isDisabled={!canWrite}
                    >
                      {isEdit ? "Save changes" : "Create label"}
                    </Button>
                  </ReadOnlyTooltip>
                </div>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={label ? `Delete "${label.name}"?` : "Delete label?"}
        description={
          <>
            Hosts currently using this label will be{" "}
            <span className="text-foreground font-medium">unlabelled</span> but
            not deleted. This action cannot be undone.
          </>
        }
        confirmLabel="Delete label"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </>
  );
}
