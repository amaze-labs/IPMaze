import { EthernetPort } from "lucide-react";
import { useEffect, useRef } from "react";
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
  Uplink,
  isCellularMedia,
  portPoeAllowed,
  portSpeedsFor,
} from "@/api/schemas";
import { setPortUplink, updateAppliancePort } from "@/api/endpoints/appliances";
import { PoeSelect } from "@/components/common/Poe";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { UplinkFields } from "@/components/common/UplinkFields";
import { usePathReady } from "@/components/inLine/PathFields";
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
import { cn } from "@/lib/utils";
import { Modal, ModalBody, ModalError, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import i18n from "@/i18n";
import { poeFields } from "@/lib/poe";
import { isIntrinsicUplink, portName, printedNumber } from "@/lib/ports";
import { LinesGoNote } from "@/components/common/LinesGoNote";
import type { PublicAddressesHandle } from "@/components/common/PublicAddressesField";
import { VlanFields } from "@/components/appliances/PortVlans";
import { hasVlans, parseVlans, vlanDraft, vlanWrite, type VlanDraft, type VlanNames } from "@/lib/vlans";
import { invalidatePublicAddresses } from "@/lib/publicAddresses";
import { uplinkDraft, uplinkWrite, type UplinkDraft } from "@/lib/uplinks";

interface AppliancePortFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  applianceId: string;
  /** Names the appliance on the header's context line. */
  applianceName?: string;
  // Parent appliance kind — gates the "WAN" role, which only routers may use.
  applianceKind: ApplianceKind;
  /** An unmanaged one tags nothing (#632). */
  managed: boolean;
  siteId: string;
  /** What the site's VLANs are called. */
  vlanNames: VlanNames;
  /** The LAG the port is in, with its ports: they have the same VLANs. */
  bond?: { name: string; ports: string };
  /** The port to edit; null while closed. There is no "new port" here: the
   *  front-panel layout is where ports are added and removed (#177). */
  port: (AppliancePort & { uplink?: Uplink | null }) | null;
}

// The number printed on the device (#519): empty = none.
const PRINTED_RE = /^\d{1,5}$/;
const POE_WAYS = ["none", "supplies", "takes"] as const;
const FormSchema = z.object({
  disabled: z.boolean(),
  printed: z
    .string()
    .refine((v) => v.trim() === "" || (PRINTED_RE.test(v.trim()) && Number(v.trim()) <= 65535), {
      error: () => i18n.t("appliances:portForm.numberInvalid"),
    }),
  label: z.string().max(120, { error: () => i18n.t("appliances:portForm.max120") }),
  speed: z.string(),
  media: z.string(),
  role: z.enum(PORT_ROLES),
  // A port supplies PoE or takes it, never both (#634), and which standard.
  poe: z.enum(POE_WAYS),
  poeStandard: z.enum(["af", "at", "bt3", "bt4", "passive", "unknown"]),
  vlans: z.custom<VlanDraft>(),
  // The Internet line of a WAN port (#361).
  uplink: z.custom<UplinkDraft>(),
});

type FormValues = z.infer<typeof FormSchema>;

const emptyForm = (): FormValues => ({
  disabled: false,
  printed: "",
  label: "",
  speed: "",
  media: "",
  role: "access",
  poe: "none",
  poeStandard: "unknown",
  vlans: vlanDraft(),
  uplink: uplinkDraft(null),
});

const fromPort = (p: AppliancePort & { uplink?: Uplink | null }): FormValues => ({
  disabled: !!p.disabled,
  printed: printedNumber(p)?.toString() ?? "",
  label: p.label ?? "",
  speed: p.speed ?? "",
  media: p.media ?? "",
  role: p.role,
  poe: p.poe ? "supplies" : p.poe_needed ? "takes" : "none",
  poeStandard: (p.poe ? p.poe_standard : p.poe_needed) ?? "unknown",
  vlans: vlanDraft(p),
  uplink: uplinkDraft(p.uplink),
});

export function AppliancePortFormModal({
  isOpen,
  onClose,
  applianceId,
  applianceName,
  applianceKind,
  managed,
  siteId,
  vlanNames,
  bond,
  port,
}: AppliancePortFormModalProps) {
  const { t } = useTranslation(["appliances", "common", "errors"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const addresses = useRef<PublicAddressesHandle>(null);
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
  const role = watch("role");
  const uplink = watch("uplink");
  const cellular = isCellularMedia(media);
  const lineKept = role === "wan" && uplink.recorded;
  const pathOk = usePathReady(lineKept && !cellular ? uplink.path : []);
  // The port is written before its line, so what the line goes through comes
  // off first, with "Edit path": said here, where the API would refuse it.
  const pathInTheWay = cellular && lineKept && !!port?.uplink?.path.length;
  const vlansShown = (managed && !cellular) || (!!port && hasVlans(port));
  // A cellular modem is a WAN port, and WAN is router-only.
  const mediaOptions = PORT_MEDIA.filter((m) => !isCellularMedia(m) || applianceKind === "router" || m === port?.media);

  useEffect(() => {
    if (isOpen) reset(port ? fromPort(port) : emptyForm());
  }, [isOpen, port, reset]);

  const printedValue = watch("printed");
  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      // The place (`number`) is the layout's; the printed number is sent
      // only when it changed, so an untouched port never meets a 409.
      const printed = values.printed.trim() === "" ? null : Number(values.printed.trim());
      const body = {
        ...(!isIntrinsic && printed !== printedNumber(port!) ? { printed_number: printed } : {}),
        label: values.label.trim() || null,
        speed: (values.speed || null) as PortSpeed | null,
        media: (values.media || null) as PortMedia | null,
        role: values.role,
        disabled: values.disabled,
        ...poeFields(values.poe === "supplies" ? values.poeStandard : "none"),
        // An access point's need is on the appliance, never on a port.
        ...(applianceKind === "ap" ? {} : { poe_needed: values.poe === "takes" ? values.poeStandard : null }),
      };
      // Each sent only when it changed: on a LAG it reaches the other ports
      // too, and what they have in the field left alone stays.
      const vlans = vlansShown ? vlanWrite(values.vlans) : null;
      const newVlans = {
        ...(vlans && vlans.untagged_vlan !== (port!.untagged_vlan ?? null) ? { untagged_vlan: vlans.untagged_vlan } : {}),
        ...(vlans && vlans.tagged_vlans !== (port!.tagged_vlans ?? null) ? { tagged_vlans: vlans.tagged_vlans } : {}),
      };
      // The uplink is a WAN port's (#361): dropped with the save that ends it
      // (#567: a refused save keeps it), written after the port when it is one.
      const keep = values.role === "wan" && values.uplink.recorded;
      const saved = await updateAppliancePort(applianceId, port!.id, {
        ...body,
        ...newVlans,
        ...(bond && Object.keys(newVlans).length > 0 ? { whole_bond: true } : {}),
        ...(port!.uplink && !keep ? { remove_uplink: true } : {}),
      });
      if (keep) {
        await setPortUplink(applianceId, port!.id, uplinkWrite(values.uplink, isCellularMedia(values.media)));
      }
      return saved;
    },
    onSuccess: () => {
      // A site lists its Internet lines (#361) and their public addresses
      // (#610); a cabled host interface shows the port's number, label and role.
      invalidatePublicAddresses(queryClient);
      queryClient.invalidateQueries({ queryKey: ["appliance", applianceId] });
      onClose();
    },
    // Two saves racing for one number reach the unique constraint (#519).
    meta: { conflict: t("portForm.numberTaken", { n: `${port?.number_prefix ?? ""}${printedValue.trim()}` }) },
  });

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size={role === "wan" ? "lg" : "md"}
      fit={role !== "wan"}
    >
      {(close) => (
        <>
          <ModalHeader
            icon={EthernetPort}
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
              onSubmit={handleSubmit((values) => {
                if (vlansShown && !vlanWrite(values.vlans)) {
                  setValue("vlans", { ...values.vlans, bad: parseVlans(values.vlans.typed) === null });
                  return;
                }
                // What is still typed in the address field counts too.
                const list = addresses.current?.commit();
                if (list === null) return;
                mutation.mutate(list ? { ...values, uplink: { ...values.uplink, addresses: list } } : values);
              })}
            >
              {/* A WAN port has its line beside it. The fields stay where
                  they are in the DOM, so a role switch keeps what was typed
                  and the focus. */}
              <div className={cn("grid grid-cols-1 items-start gap-5", role === "wan" && "sm:grid-cols-2")}>
                <div className="flex min-w-0 flex-col gap-5">
                  <Controller
                    control={control}
                    name="disabled"
                    render={({ field }) => (
                      <ToggleSwitch
                        isSelected={field.value}
                        onValueChange={field.onChange}
                        className="w-full rounded-2xl border border-foreground/[0.08] px-3.5 py-2.5 [&>*]:w-full [&>*]:flex-row-reverse [&>*]:justify-between"
                      >
                        <span className="flex min-w-0 flex-col">
                          <span className="text-sm font-medium">{t("common:states.disabled")}</span>
                          <span className="text-xs text-default-400">{t("portForm.disabledHint")}</span>
                        </span>
                      </ToggleSwitch>
                    )}
                  />
                  <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
                    {/* Name and number, media and speed, role and PoE. */}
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
                    <div>
                      <label htmlFor="port-number" className={fieldLabel}>
                        {t("portForm.number")}
                      </label>
                      {isIntrinsic ? (
                        <TextInput
                          id="port-number"
                          aria-label={t("portForm.number")}
                          value=""
                          isDisabled
                          description={t("portForm.numberIntrinsic")}
                        />
                      ) : (
                        <Controller
                          control={control}
                          name="printed"
                          render={({ field }) => (
                            <TextInput
                              {...field}
                              id="port-number"
                              aria-label={t("portForm.number")}
                              inputMode="numeric"
                              isInvalid={!!errors.printed}
                              errorMessage={errors.printed?.message}
                              description={
                                port?.number_prefix
                                  ? `${t("portForm.numberHint")} ${t("portForm.prefixHint", { prefix: port.number_prefix })}`
                                  : t("portForm.numberHint")
                              }
                              startContent={port?.number_prefix ? <span className="font-mono">{port.number_prefix}</span> : undefined}
                            />
                          )}
                        />
                      )}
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
                                  setValue("poe", "none", { shouldDirty: true });
                                }
                                // a cellular modem faces outside: a WAN port
                                // on a cellular line (#361)
                                if (isCellularMedia(next)) {
                                  setValue("role", "wan", { shouldDirty: true });
                                  if (!uplink.recorded) {
                                    setValue("uplink", { ...uplink, recorded: true, kind: "cellular" }, { shouldDirty: true });
                                  }
                                }
                              }
                            }}
                            isClearable
                            placeholder="—"
                          >
                            {mediaOptions.map((m) => (
                              <SelectItem key={m} id={m} textValue={m} />
                            ))}
                          </SelectInput>
                        )}
                      />
                    </div>
                    <div>
                      <label className={fieldLabel}>{t("portForm.speed")}</label>
                      <Controller
                        control={control}
                        name="speed"
                        render={({ field }) => (
                          <SelectInput
                            isDisabled={speedOptions.length === 0 && !field.value}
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
                      <label className={fieldLabel}>{t("common:fields.role")}</label>
                      <Controller
                        control={control}
                        name="role"
                        render={({ field }) => (
                          <SelectInput
                            isDisabled={isIntrinsic || cellular}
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

                    {/* What the port supplies (#583) or, on a switch or a router,
                        takes (#634). Not on an access point's own uplink, which
                        takes PoE (the appliance's "PoE it needs"), unless a supply
                        was recorded there and has to be cleared. */}
                    {(!isIntrinsic || port?.poe) && (
                      <>
                        <div>
                          <label className={fieldLabel}>PoE</label>
                          {/* Copper only; still open while on, so a cage stored
                              with PoE before #295 can be turned off. */}
                          <Controller
                            control={control}
                            name="poe"
                            render={({ field }) => (
                              <SelectInput
                                aria-label="PoE"
                                value={field.value}
                                onChange={(k) => k != null && field.onChange(String(k))}
                                isDisabled={!poeAllowed && poe === "none"}
                              >
                                {POE_WAYS.filter((w) => w !== "takes" || applianceKind !== "ap").map((w) => (
                                  <SelectItem key={w} id={w} textValue={t(`portForm.poeWay.${w}`)} />
                                ))}
                              </SelectInput>
                            )}
                          />
                        </div>
                        {poe !== "none" && (
                          <div>
                            <label className={fieldLabel}>{t("portForm.poeStandard")}</label>
                            <Controller
                              control={control}
                              name="poeStandard"
                              render={({ field }) => (
                                <PoeSelect
                                  standardOnly
                                  need={poe === "takes"}
                                  aria-label={t("portForm.poeStandard")}
                                  value={field.value}
                                  onChange={field.onChange}
                                />
                              )}
                            />
                          </div>
                        )}
                        {(!poeAllowed || poe !== "none") && (
                          <p className="pl-1 text-[11px] sm:col-span-2 text-default-500">
                            {t(!poeAllowed ? "portForm.poeCopperOnly" : poe === "takes" ? "portForm.poeTakesHint" : "portForm.poeHint")}
                          </p>
                        )}
                      </>
                    )}
                  </div>

                  {vlansShown && (
                    <Controller
                      control={control}
                      name="vlans"
                      render={({ field }) => (
                        <VlanFields value={field.value} onChange={field.onChange} names={vlanNames} wan={role === "wan"} bond={bond} />
                      )}
                    />
                  )}

                  {port?.uplink && !(role === "wan" && uplink.recorded) && (
                    <p className="text-xs">
                      <LinesGoNote lines={[port.uplink]} />
                    </p>
                  )}
                </div>

                {pathInTheWay && <ModalError>{t("errors:port_line_has_path")}</ModalError>}
                {role === "wan" && (
                  <Controller
                    control={control}
                    name="uplink"
                    render={({ field }) => (
                      <UplinkFields
                        value={field.value}
                        onChange={field.onChange}
                        none={t("portForm.uplink.none")}
                        siteId={siteId}
                        uplinkId={port?.uplink?.id}
                        from={cellular ? undefined : (applianceName ?? "")}
                        addressesRef={addresses}
                      />
                    )}
                  />
                )}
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
                isDisabled={!canWrite || !pathOk || pathInTheWay}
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
