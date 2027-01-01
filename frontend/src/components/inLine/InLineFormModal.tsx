import { useEffect } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { GitCommitHorizontal } from "lucide-react";
import { Controller, useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { createInLineDevice, updateInLineDevice } from "@/api/endpoints/inLineDevices";
import { IN_LINE_KINDS, type InLineDevice, type InLineKind, type InLineWrite, type Site } from "@/api/schemas";
import { useTenant } from "@/auth/TenantContext";
import { invalidateWiring } from "@/components/bonds/wiring";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { PoeSelect } from "@/components/common/Poe";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { IN_LINE_ICON, inLineKind } from "@/components/inLine/parts";
import { Button } from "@/components/ui/Button";
import { NumberInput, TextAreaInput, TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import i18n from "@/i18n";
import { manyPositions } from "@/lib/inLine";
import { cn } from "@/lib/utils";

const MAX_POSITIONS = 144;

const formSchema = (highest: number) =>
  z.object({
    kind: z.enum(IN_LINE_KINDS),
    name: z.string().trim().min(1, { error: () => i18n.t("inLine:form.nameRequired") }).max(120, { error: () => i18n.t("inLine:form.max120") }),
    site_id: z.string().min(1, { error: () => i18n.t("inLine:form.siteRequired") }),
    model: z.string().max(120, { error: () => i18n.t("inLine:form.max120") }),
    description: z.string().max(500, { error: () => i18n.t("inLine:form.max500") }),
    positions: z
      .number({ error: () => i18n.t("inLine:form.positionsRange") })
      .int({ error: () => i18n.t("inLine:form.positionsRange") })
      .min(1, { error: () => i18n.t("inLine:form.positionsRange") })
      .max(MAX_POSITIONS, { error: () => i18n.t("inLine:form.positionsRange") })
      .min(highest, { error: () => i18n.t("inLine:form.positionsInUse", { n: highest }) }),
    poe: z.enum(["none", "af", "at", "bt3", "bt4", "passive", "unknown"]),
  });
type FormValues = z.infer<ReturnType<typeof formSchema>>;

const usualPositions = (kind: InLineKind) => (kind === "patch_panel" ? 24 : 1);

const valuesOf = (d: InLineDevice | null, siteId: string): FormValues => ({
  kind: d?.kind ?? "patch_panel",
  name: d?.name ?? "",
  site_id: d?.site_id ?? siteId,
  model: d?.model ?? "",
  description: d?.description ?? "",
  positions: d?.positions ?? usualPositions("patch_panel"),
  poe: d?.poe_standard ?? "unknown",
});

/** Something a cable or an Internet line passes through (#749). */
export function InLineFormModal({
  isOpen,
  onClose,
  device,
  sites,
  defaultSiteId = null,
  onCreated,
}: {
  isOpen: boolean;
  onClose: () => void;
  /** The device to edit; null = a new one. */
  device: InLineDevice | null;
  sites: Site[];
  /** A new one's site: the one the page is filtered to. */
  defaultSiteId?: string | null;
  onCreated?: (d: InLineDevice) => void;
}) {
  const { t } = useTranslation(["inLine", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const inUse = !!device?.used.length;
  const startSite = sites.some((s) => s.id === defaultSiteId) ? defaultSiteId! : "";
  const {
    control,
    handleSubmit,
    reset,
    resetField,
    watch,
    setValue,
    formState: { errors, dirtyFields },
  } = useForm<FormValues>({
    resolver: zodResolver(formSchema(Math.max(0, ...(device?.used ?? [])))),
    defaultValues: valuesOf(device, startSite),
  });
  useEffect(() => {
    if (isOpen) reset(valuesOf(device, startSite));
    // Only when it opens: a refetch must not undo what is typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, device, reset]);

  const kind = watch("kind");
  const positions = watch("positions");
  // One that has several already keeps the field, whatever it is.
  const asksPositions = manyPositions(kind) || (device?.positions ?? 1) > 1;

  const save = useMutation({
    mutationFn: (v: FormValues) => {
      const input: InLineWrite = {
        kind: v.kind,
        name: v.name.trim(),
        site_id: v.site_id,
        model: v.model.trim() || null,
        description: v.description.trim() || null,
        positions: asksPositions ? v.positions : 1,
        poe_standard: v.kind === "poe_injector" && v.poe !== "unknown" && v.poe !== "none" ? v.poe : null,
      };
      return device ? updateInLineDevice(device.id, input) : createInLineDevice(input);
    },
    meta: { conflict: t("form.conflict") },
    onSuccess: (saved) => {
      // Its name and its standard are in every path it is on.
      invalidateWiring(queryClient);
      onClose();
      if (!device) onCreated?.(saved);
    },
  });

  const pickKind = (k: InLineKind) => {
    setValue("kind", k);
    // Without the field, what was typed in it must not stop the save.
    if (!manyPositions(k) && (device?.positions ?? 1) === 1) resetField("positions", { defaultValue: 1 });
    else if (!device && !dirtyFields.positions) setValue("positions", usualPositions(k));
  };

  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      {(close) => (
        <>
          <ModalHeader
            icon={GitCommitHorizontal}
            title={t(device ? "form.editTitle" : "form.newTitle")}
            context={device ? <span className="font-mono">{device.name}</span> : t("form.newContext")}
          />
          <ModalBody className="py-5">
            <form id="in-line-form" onSubmit={handleSubmit((v) => save.mutate(v))} className="flex flex-col gap-5">
              <div>
                <span className={fieldLabel}>{t("form.type")}</span>
                <div role="group" aria-label={t("form.type")} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {IN_LINE_KINDS.map((k) => {
                    const Icon = IN_LINE_ICON[k];
                    return (
                      <button
                        key={k}
                        type="button"
                        aria-pressed={kind === k}
                        disabled={inUse && kind !== k}
                        onClick={() => pickKind(k)}
                        className={cn(
                          "flex min-h-10 items-center gap-2 rounded-xl border px-3 py-2 text-left text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-40",
                          kind === k ? "border-primary bg-primary/15" : "border-foreground/[0.08] enabled:hover:border-foreground/20"
                        )}
                      >
                        <Icon size={15} aria-hidden className="shrink-0" />
                        {inLineKind(k)}
                      </button>
                    );
                  })}
                </div>
                {inUse && <p className="mt-1.5 pl-1 text-[11px] text-default-500">{t("form.inUse")}</p>}
              </div>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 sm:gap-3">
                <div>
                  <label htmlFor="in-line-name" className={fieldLabel}>
                    {t("common:fields.name")}
                  </label>
                  <Controller
                    control={control}
                    name="name"
                    render={({ field }) => (
                      <TextInput
                        {...field}
                        id="in-line-name"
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
                  <label htmlFor="in-line-site" className={fieldLabel}>
                    {t("common:fields.site")}
                  </label>
                  <Controller
                    control={control}
                    name="site_id"
                    render={({ field }) => (
                      <EntityAutocomplete<Site>
                        id="in-line-site"
                        ariaLabel={t("common:fields.site")}
                        isRequired
                        isDisabled={inUse}
                        items={sites}
                        value={field.value}
                        onChange={(id) => field.onChange(id ?? "")}
                        getKey={(s) => s.id}
                        searchText={(s) => s.name}
                        sortBy={(a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })}
                        getTitle={(s) => s.name}
                        placeholder={t("form.selectSite")}
                        emptyPlaceholder={t("form.noSites")}
                        isInvalid={!!errors.site_id}
                        errorMessage={errors.site_id?.message}
                      />
                    )}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="in-line-model" className={fieldLabel}>
                  {t("common:fields.model")} <span className={fieldLabelSuffix}>{t("form.optional")}</span>
                </label>
                <Controller
                  control={control}
                  name="model"
                  render={({ field }) => (
                    <TextInput {...field} id="in-line-model" aria-label={t("common:fields.model")} isInvalid={!!errors.model} errorMessage={errors.model?.message} />
                  )}
                />
              </div>

              {asksPositions && (
                <div>
                  <label htmlFor="in-line-positions" className={fieldLabel}>
                    {t("form.positions")}
                  </label>
                  <Controller
                    control={control}
                    name="positions"
                    render={({ field }) => (
                      <NumberInput
                        id="in-line-positions"
                        aria-label={t("form.positions")}
                        inputMode="numeric"
                        value={field.value}
                        onValueChange={field.onChange}
                        onBlur={field.onBlur}
                        isInvalid={!!errors.positions}
                        errorMessage={errors.positions?.message}
                      />
                    )}
                  />
                  {!errors.positions && positions >= 1 && (
                    <p className="mt-1.5 pl-1 text-[11px] text-default-500">{positions === 1 ? t("form.positionsOne") : t("form.positionsMany", { count: positions })}</p>
                  )}
                </div>
              )}
              {kind === "poe_injector" && (
                <div>
                  <span className={fieldLabel}>{t("form.gives")}</span>
                  <Controller
                    control={control}
                    name="poe"
                    render={({ field }) => <PoeSelect standardOnly aria-label={t("form.gives")} value={field.value} onChange={field.onChange} />}
                  />
                </div>
              )}

              <div>
                <label htmlFor="in-line-description" className={fieldLabel}>
                  {t("common:fields.description")} <span className={fieldLabelSuffix}>{t("form.optional")}</span>
                </label>
                <Controller
                  control={control}
                  name="description"
                  render={({ field }) => (
                    <TextAreaInput
                      {...field}
                      id="in-line-description"
                      aria-label={t("common:fields.description")}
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
            <ReadOnlyTooltip show={!canWrite}>
              <Button variant="primary" type="submit" form="in-line-form" isLoading={save.isPending} isDisabled={!canWrite}>
                {t(device ? "form.save" : "form.create")}
              </Button>
            </ReadOnlyTooltip>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
