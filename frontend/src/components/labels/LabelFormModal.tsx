import { Tag } from "lucide-react";
import { useEffect } from "react";
import { useForm, Controller, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { Label, LabelCreate, LabelCreateSchema } from "@/api/schemas";
import { createLabel, updateLabel } from "@/api/endpoints/labels";
import { LabelBadge } from "@/components/labels/LabelBadge";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { TextAreaInput, TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";

interface LabelFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  label?: Label | null;
  /** Fired with the freshly created label after a successful CREATE only. */
  onCreated?: (label: Label) => void;
}

export function LabelFormModal({
  isOpen,
  onClose,
  label,
  onCreated,
}: LabelFormModalProps) {
  const { t } = useTranslation(["labels", "common"]);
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

  // The header previews the badge as it will read: the typed name in the
  // label's own colour (a new label has no id, hence no colour, yet).
  const name = useWatch({ control, name: "name" });
  const preview = name?.trim() || label?.name || "";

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
            icon={Tag}
            title={isEdit ? t("form.editTitle") : t("form.newTitle")}
            context={
              isEdit ? (
                <LabelBadge id={label!.id} name={preview} size="sm" />
              ) : (
                t("form.newContext")
              )
            }
          />

          <ModalBody className="py-5">
            <form
              id="label-form"
              onSubmit={handleSubmit((data) => mutation.mutate(data))}
              className="space-y-5"
            >
              <div>
                <label htmlFor="label-name" className={fieldLabel}>
                  {t("common:fields.name")}
                </label>
                <Controller
                  control={control}
                  name="name"
                  render={({ field }) => (
                    <TextInput
                      {...field}
                      id="label-name"
                      aria-label={t("common:fields.name")}
                      isRequired
                      isInvalid={!!errors.name}
                      errorMessage={errors.name?.message}
                    />
                  )}
                />
              </div>

              <div>
                <label htmlFor="label-description" className={fieldLabel}>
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
                      id="label-description"
                      aria-label={t("common:fields.description")}
                      value={field.value ?? ""}
                      minRows={3}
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
            <ReadOnlyTooltip show={!canWrite}>
              <Button
                type="submit"
                form="label-form"
                variant="primary"
                isLoading={isSubmitting || mutation.isPending}
                isDisabled={!canWrite}
              >
                {isEdit ? t("form.saveChanges") : t("form.create")}
              </Button>
            </ReadOnlyTooltip>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
