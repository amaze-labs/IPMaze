import { useEffect } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import {
  ApplianceKind,
  AppliancePort,
  PortMedia,
  PortRole,
  PortSpeed,
  PORT_MEDIA,
  PORT_MEDIA_TYPICAL_SPEED,
  PORT_ROLES,
  portPoeAllowed,
  portSpeedsFor,
} from "@/api/schemas";
import { updateAppliancePort } from "@/api/endpoints/appliances";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import {
  SelectInput,
  SelectItem,
  TextInput,
  ToggleSwitch,
  fieldLabel,
  fieldLabelSuffix,
} from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import i18n from "@/i18n";
import { isIntrinsicUplink, portName } from "@/lib/ports";

interface AppliancePortFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  applianceId: string;
  /** Names the appliance on the header's context line. */
  applianceName?: string;
  // Parent appliance kind — gates the "WAN" role, which only routers may use.
  applianceKind: ApplianceKind;
  /** The port to edit; null while closed. There is no "new port" here: the
   *  front-panel layout is where ports are added and removed (#177). */
  port: AppliancePort | null;
}

const FormSchema = z.object({
  label: z.string().max(120, { error: () => i18n.t("appliances:portForm.max120") }),
  speed: z.string(),
  media: z.string(),
  role: z.enum(PORT_ROLES),
  poe: z.boolean(),
});

type FormValues = z.infer<typeof FormSchema>;

const emptyForm = (): FormValues => ({
  label: "",
  speed: "",
  media: "",
  role: "access",
  poe: false,
});

const fromPort = (p: AppliancePort): FormValues => ({
  label: p.label ?? "",
  speed: p.speed ?? "",
  media: p.media ?? "",
  role: p.role,
  poe: p.poe,
});

export function AppliancePortFormModal({
  isOpen,
  onClose,
  applianceId,
  applianceName,
  applianceKind,
  port,
}: AppliancePortFormModalProps) {
  const { t } = useTranslation(["appliances", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  // The AP's built-in uplink keeps port 0 / role uplink (the API refuses a
  // change); the rest of the fields stay editable.
  const isIntrinsic = !!port && isIntrinsicUplink(port, applianceKind);

  // WAN is router-only (matches the backend 422). Keep the current value in
  // the list when editing a port that is already WAN, so the Select can't end
  // up empty even in the unexpected case of a WAN port on a non-router.
  const roleOptions = PORT_ROLES.filter(
    (r) => r !== "wan" || applianceKind === "router" || port?.role === "wan",
  );

  const {
    control,
    handleSubmit,
    reset,
    setValue,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: emptyForm(),
  });

  // Speed and PoE follow the media (#295). A stored speed the media can't run
  // at (a row from before the rule) stays in the list, so the field shows
  // what is recorded and the save's 422 says why.
  const media = watch("media");
  const speed = watch("speed");
  const poe = watch("poe");
  const speedOptions = portSpeedsFor(media);
  const speedItems =
    speed && !speedOptions.includes(speed as PortSpeed)
      ? [...speedOptions, speed as PortSpeed]
      : speedOptions;
  const poeAllowed = portPoeAllowed(media);

  useEffect(() => {
    if (isOpen) reset(port ? fromPort(port) : emptyForm());
  }, [isOpen, port, reset]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      // The number is not editable: it is the port's place in the layout.
      const body = {
        label: values.label.trim() || null,
        speed: (values.speed || null) as PortSpeed | null,
        media: (values.media || null) as PortMedia | null,
        role: values.role,
        poe: values.poe,
      };
      return updateAppliancePort(applianceId, port!.id, body);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      queryClient.invalidateQueries({ queryKey: ["appliance", applianceId] });
      // A cabled host interface shows the port's number, label and role.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      onClose();
    },
  });

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
      fit
    >
      {(close) => (
        <>
          <ModalHeader
            title={t("inspector.editPort")}
            context={
              port && (
                <>
                  {applianceName && (
                    <>
                      <span className="font-mono">{applianceName}</span> ·{" "}
                    </>
                  )}
                  {portName(port, applianceKind)}
                </>
              )
            }
          />

          <ModalBody className="py-5">
            <form
              id="port-form"
              onSubmit={handleSubmit((values) => mutation.mutate(values))}
              className="space-y-5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="port-number" className={fieldLabel}>
                    {t("portForm.number")}
                  </label>
                  <TextInput
                    id="port-number"
                    aria-label={t("portForm.number")}
                    value={port ? String(port.number) : ""}
                    isDisabled
                    description={
                      isIntrinsic
                        ? t("portForm.numberIntrinsic")
                        : t("portForm.numberLayout")
                    }
                  />
                </div>
                <div>
                  <label htmlFor="port-label" className={fieldLabel}>
                    {t("common:fields.name")}{" "}
                    <span className={fieldLabelSuffix}>
                      {t("portForm.optional")}
                    </span>
                  </label>
                  <Controller
                    control={control}
                    name="label"
                    render={({ field }) => (
                      <TextInput
                        {...field}
                        id="port-label"
                        aria-label={t("common:fields.name")}
                        isInvalid={!!errors.label}
                        errorMessage={errors.label?.message}
                      />
                    )}
                  />
                </div>
              </div>

              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className={fieldLabel}>{t("portForm.speed")}</label>
                    <Controller
                      control={control}
                      name="speed"
                      render={({ field }) => (
                        <SelectInput
                          aria-label={t("portForm.speed")}
                          value={field.value || null}
                          onChange={(k) => field.onChange(k == null ? "" : String(k))}
                          isClearable
                          placeholder="—"
                        >
                          {speedItems.map((s) => (
                            <SelectItem key={s} id={s} textValue={s} />
                          ))}
                        </SelectInput>
                      )}
                    />
                  </div>
                  <div>
                    <label className={fieldLabel}>{t("inspector.media")}</label>
                    <Controller
                      control={control}
                      name="media"
                      render={({ field }) => (
                        <SelectInput
                          aria-label={t("inspector.media")}
                          value={field.value || null}
                          onChange={(k) => {
                            const next = k == null ? "" : String(k);
                            field.onChange(next);
                            // A picked media brings its typical speed;
                            // clearing it leaves the speed alone.
                            if (next && next !== media) {
                              setValue(
                                "speed",
                                PORT_MEDIA_TYPICAL_SPEED[next as PortMedia],
                                { shouldDirty: true },
                              );
                              if (!portPoeAllowed(next)) {
                                setValue("poe", false, { shouldDirty: true });
                              }
                            }
                          }}
                          isClearable
                          placeholder="—"
                        >
                          {PORT_MEDIA.map((m) => (
                            <SelectItem key={m} id={m} textValue={m} />
                          ))}
                        </SelectInput>
                      )}
                    />
                  </div>
                  <div>
                    <label className={fieldLabel}>{t("common:fields.role")}</label>
                    <Controller
                      control={control}
                      name="role"
                      render={({ field }) => (
                        <SelectInput
                          isDisabled={isIntrinsic}
                          aria-label={t("common:fields.role")}
                          value={field.value}
                          onChange={(k) => {
                            if (k != null) field.onChange(String(k));
                          }}
                        >
                          {roleOptions.map((r) => (
                            <SelectItem key={r} id={r} textValue={t(`role.${r}` as `role.${PortRole}`)} />
                          ))}
                        </SelectInput>
                      )}
                    />
                  </div>
                </div>

                {/* PoE sits in the row, small, as "Gap after" does in the
                    layout editor — a PoE port is just an amber dot elsewhere. */}
                <Controller
                  control={control}
                  name="poe"
                  render={({ field }) => (
                    // Copper only; still clickable while on, so a cage stored
                    // with PoE before #295 can be turned off.
                    <ToggleSwitch
                      size="sm"
                      isSelected={field.value}
                      onValueChange={field.onChange}
                      isDisabled={!poeAllowed && !poe}
                    >
                      <span className="text-xs text-default-500">
                        {poeAllowed ? "PoE" : t("portForm.poeCopperOnly")}
                      </span>
                    </ToggleSwitch>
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
                form="port-form"
                variant="primary"
                isLoading={isSubmitting || mutation.isPending}
                isDisabled={!canWrite}
              >
                {t("portForm.saveChanges")}
              </Button>
            </ReadOnlyTooltip>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
