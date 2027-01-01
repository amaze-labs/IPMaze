import { CopyPlus } from "lucide-react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { z } from "zod";

import { duplicateAppliance } from "@/api/endpoints/appliances";
import type { ApplianceOverview, Site } from "@/api/schemas";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { Button } from "@/components/ui/Button";
import { fieldLabel, TextInput } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import i18n from "@/i18n";

const FormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: () => i18n.t("appliances:form.nameRequired") })
    .max(120, { error: () => i18n.t("appliances:portForm.max120") }),
  site_id: z.string().min(1, { error: () => i18n.t("appliances:form.siteRequired") }),
  copy_labels: z.boolean(),
});
type FormValues = z.infer<typeof FormSchema>;

interface DuplicateApplianceModalProps {
  a: ApplianceOverview;
  sites: Site[];
  isOpen: boolean;
  onClose: () => void;
}

/** A new appliance like this one (#758); the API decides what is copied. */
export function DuplicateApplianceModal({ a, sites, isOpen, onClose }: DuplicateApplianceModalProps) {
  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="md"
      fit
    >
      {/* Mounted with the dialog: every opening starts from nothing. */}
      {(close) => <DuplicateForm a={a} sites={sites} close={close} onClose={onClose} />}
    </Modal>
  );
}

function DuplicateForm({ a, sites, close, onClose }: Omit<DuplicateApplianceModalProps, "isOpen"> & { close: () => void }) {
  const { t } = useTranslation(["appliances", "common"]);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const {
    control,
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: { name: "", site_id: a.site_id, copy_labels: true },
  });

  const mutation = useMutation({
    meta: { conflict: t("form.conflict") },
    mutationFn: (values: FormValues) => duplicateAppliance(a.id, values),
    onSuccess: (copy) => {
      // As for a new appliance (`ApplianceFormModal`).
      for (const key of ["appliances", "networks", "sites", "hosts"]) queryClient.invalidateQueries({ queryKey: [key] });
      onClose();
      navigate(`/appliances/${copy.id}`);
    },
  });

  return (
    <>
      <ModalHeader icon={CopyPlus} title={t("duplicate.title")} context={<span className="font-mono">{a.name}</span>} />
      <ModalBody className="py-5">
        <form id="duplicate-appliance-form" onSubmit={handleSubmit((values) => mutation.mutate(values))} className="space-y-5">
          <div>
            <label htmlFor="duplicate-name" className={fieldLabel}>
              {t("common:fields.name")}
            </label>
            <Controller
              control={control}
              name="name"
              render={({ field }) => (
                <TextInput
                  {...field}
                  id="duplicate-name"
                  aria-label={t("common:fields.name")}
                  isRequired
                  isInvalid={!!errors.name}
                  errorMessage={errors.name?.message}
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck="false"
                />
              )}
            />
          </div>

          <div>
            <label htmlFor="duplicate-site" className={fieldLabel}>
              {t("common:fields.site")}
            </label>
            <Controller
              control={control}
              name="site_id"
              render={({ field }) => (
                <EntityAutocomplete<Site>
                  id="duplicate-site"
                  ariaLabel={t("common:fields.site")}
                  isRequired
                  items={sites}
                  value={field.value}
                  onChange={(id) => field.onChange(id ?? "")}
                  getKey={(s) => s.id}
                  searchText={(s) => s.name}
                  sortBy={(x, y) => x.name.localeCompare(y.name, undefined, { sensitivity: "base" })}
                  getTitle={(s) => s.name}
                  placeholder={t("form.selectSite")}
                  isInvalid={!!errors.site_id}
                  errorMessage={errors.site_id?.message}
                />
              )}
            />
          </div>

          <div>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-primary"
                aria-describedby="duplicate-labels-hint"
                {...register("copy_labels")}
              />
              {t("duplicate.labels")}
            </label>
            <p id="duplicate-labels-hint" className="mt-1 text-xs text-default-500">
              {t("duplicate.labelsHint")}
            </p>
          </div>

          <p className="text-[13px] text-default-500">{t(a.virtual ? "duplicate.notCopiedVirtual" : "duplicate.notCopied")}</p>
        </form>
      </ModalBody>
      <ModalFooter>
        <Button variant="outline" onPress={close}>
          {t("common:actions.cancel")}
        </Button>
        <Button type="submit" form="duplicate-appliance-form" variant="primary" isLoading={mutation.isPending}>
          {t("duplicate.action")}
        </Button>
      </ModalFooter>
    </>
  );
}
