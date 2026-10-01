import { useEffect, useState } from "react";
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
import { Button } from "@/components/ui/Button";
import { TextAreaInput, TextInput } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { Tooltip } from "@/components/ui/Tooltip";

interface LabelFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  label?: Label | null;
  /** Fired with the freshly created label after a successful CREATE only. */
  onCreated?: (label: Label) => void;
  /** Fired after the label was deleted from the editor. */
  onDeleted?: () => void;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

export function LabelFormModal({
  isOpen,
  onClose,
  label,
  onCreated,
  onDeleted,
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
      // A rename changes the label chips on the hosts overview rows.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      if (!isEdit) onCreated?.(data);
      onClose();
    },
  });

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const deleteMutation = useMutation({
    mutationFn: async () => deleteLabel(label!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["labels"] });
      // Hosts carrying this label lose the chip.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      setConfirmDeleteOpen(false);
      onClose();
      onDeleted?.();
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
        size="lg"
      >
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
                      <TextInput
                        {...field}
                        id="label-name"
                        aria-label="Name"
                        isRequired
                        isInvalid={!!errors.name}
                        errorMessage={errors.name?.message}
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
                      <TextAreaInput
                        {...field}
                        id="label-description"
                        aria-label="Description"
                        value={field.value ?? ""}
                        minRows={3}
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

                {isEdit && label && (
                  <div className="pt-4 mt-1 border-t border-foreground/[0.05] grid grid-cols-2 gap-4">
                    <Tooltip
                      content={format(new Date(label.created_at), "PPpp")}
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
                      variant="ghost"
                      className="!rounded-2xl text-danger"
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
                <Button variant="ghost" className="!rounded-2xl" onPress={close}>
                  Cancel
                </Button>
                <ReadOnlyTooltip show={!canWrite}>
                  <Button
                    type="submit"
                    form="label-form"
                    variant="primary"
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
