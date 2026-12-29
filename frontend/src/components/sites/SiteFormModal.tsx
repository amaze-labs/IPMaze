import { MapPin, Gauge } from "lucide-react";
import { useEffect, useState } from "react";
import { siteColorVar } from "@/components/common/SiteBand";
import { useForm, useWatch, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { Site, SiteCreate, SiteFormSchema, SITE_COLORS, type SiteColor } from "@/api/schemas";
import { createSite, updateSite } from "@/api/endpoints/sites";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import {
  NumberInput,
  TextAreaInput,
  TextInput,
  fieldLabel,
  fieldLabelSuffix,
} from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalColumns,
  ModalFooter,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";
import { sitePosition } from "@/lib/siteFormat";
import { SiteCloudPosition } from "./SiteCloudPosition";
import { SiteTypeChoice } from "./SiteTypeChoice";
import { SiteLookField, siteLookMode, type SiteLookMode } from "./SiteLookField";
import { SiteSpeedtestAgentSection } from "./SiteSpeedtestAgentSection";

interface SiteFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  site?: Site | null;
  /**
   * Fired with the freshly created site after a successful CREATE (never on
   * update). Lets a parent form select a site it just created inline.
   */
  onCreated?: (site: Site) => void;
}

export function SiteFormModal({
  isOpen,
  onClose,
  site,
  onCreated,
}: SiteFormModalProps) {
  const { t } = useTranslation(["sites", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!site;

  const {
    control,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<SiteCreate>({
    resolver: zodResolver(SiteFormSchema),
    // Lat/lng intentionally left undefined so the create form starts empty.
    defaultValues: {
      name: "",
      description: "",
    } as Partial<SiteCreate> as SiteCreate,
  });

  const [lat, lon, cloud, region] = useWatch({ control, name: ["latitude", "longitude", "cloud", "region"] });
  // A cloud site's coordinates open on request, or when it already has them.
  const [exact, setExact] = useState(false);
  const showCoords = !cloud || exact || lat != null || lon != null;
  const position = sitePosition({ latitude: lat ?? null, longitude: lon ?? null, cloud: cloud ?? false, region });

  // The look lives outside RHF: three exclusive modes. Switching mode keeps
  // both values, so going back finds them again; the payload is built from
  // the ACTIVE mode alone in `onSubmit` (the API keeps them exclusive too).
  const [lookMode, setLookMode] = useState<SiteLookMode>("map");
  const [emoji, setEmoji] = useState<string | null>(null);
  const [image, setImage] = useState<string | null>(null);
  const [lookError, setLookError] = useState<string | null>(null);
  // Bumped on every open, AFTER the look state above is reset: remounts the
  // field so its free-text draft starts from the site's own emoji.
  const [lookNonce, setLookNonce] = useState(0);
  // The "Speedtest agent" section, collapsed on every open.
  const [agentOpen, setAgentOpen] = useState(false);

  const onLookModeChange = (m: SiteLookMode) => {
    setLookMode(m);
    setLookError(null);
  };

  useEffect(() => {
    if (isOpen) {
      setLookMode(siteLookMode(site));
      setEmoji(site?.image_base64 ? null : (site?.icon_emoji ?? null));
      setImage(site?.image_base64 ?? null);
      setLookError(null);
      setLookNonce((n) => n + 1);
      setAgentOpen(false);
      setExact(false);
      reset(
        site
          ? {
              name: site.name,
              description: site.description ?? "",
              latitude: site.latitude,
              longitude: site.longitude,
              download_mbps: site.download_mbps ?? undefined,
              upload_mbps: site.upload_mbps ?? undefined,
              speedtest_expected: site.speedtest_expected,
              cloud: site.cloud,
              region: site.region ?? "",
              zone: site.zone ?? "",
              color: site.color ?? undefined,
            }
          : ({
              name: "",
              description: "",
              speedtest_expected: false,
              cloud: false,
              // color omitted = Auto: the API picks the least-used one.
              // latitude and longitude omitted on create so fields render empty
            } as Partial<SiteCreate> as SiteCreate)
      );
    }
  }, [isOpen, site, reset]);

  const mutation = useMutation({
    mutationFn: async (input: SiteCreate) =>
      isEdit ? updateSite(site!.id, input) : createSite(input),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      if (!isEdit) onCreated?.(data);
      onClose();
    },
  });

  const onSubmit = (data: SiteCreate) => {
    let look: Pick<SiteCreate, "icon_emoji" | "image_base64">;
    if (lookMode === "emoji") {
      if (!emoji) return setLookError(t("form.look.pickEmoji"));
      look = { icon_emoji: emoji, image_base64: null };
    } else if (lookMode === "photo") {
      if (!image) return setLookError(t("form.look.choosePhoto"));
      // An unchanged photo is not re-uploaded: clearing the emoji is enough.
      look = image === site?.image_base64 ? { icon_emoji: null } : { icon_emoji: null, image_base64: image };
    } else {
      look = { icon_emoji: null, image_base64: null };
    }
    setLookError(null);
    // An empty text is "not recorded".
    const region = data.region?.trim() || null;
    const zone = data.zone?.trim() || null;
    mutation.mutate({ ...data, ...look, region, zone });
  };

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
    >
      {(close) => (
        <>
          <ModalHeader
            icon={MapPin}
            title={isEdit ? t("form.editTitle") : t("form.newTitle")}
            context={isEdit ? site!.name : t(cloud ? "form.type.cloudContext" : "form.type.onPremisesContext")}
          />

          <ModalBody className="gap-5 py-5">
            <form
              id="site-form"
              onSubmit={handleSubmit(onSubmit)}
              className="flex flex-col gap-5"
            >
              <Controller
                control={control}
                name="cloud"
                render={({ field }) => <SiteTypeChoice cloud={field.value ?? false} onChange={field.onChange} />}
              />

              <ModalColumns at="sm">
                <div className="flex min-w-0 flex-col gap-5">
                  <div>
                    <label htmlFor="site-name" className={fieldLabel}>
                      {t("common:fields.name")}
                    </label>
                    <Controller
                      control={control}
                      name="name"
                      render={({ field }) => (
                        <TextInput
                          {...field}
                          id="site-name"
                          aria-label={t("common:fields.name")}
                          isRequired
                          isInvalid={!!errors.name}
                          errorMessage={errors.name?.message}
                        />
                      )}
                    />
                  </div>

                  <div>
                    <label htmlFor="site-description" className={fieldLabel}>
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
                          id="site-description"
                          aria-label={t("common:fields.description")}
                          value={field.value ?? ""}
                          minRows={3}
                          isInvalid={!!errors.description}
                          errorMessage={errors.description?.message}
                        />
                      )}
                    />
                  </div>

                  <div>
                    <span className={fieldLabel}>{t("form.colour.label")}</span>
                    <Controller
                      control={control}
                      name="color"
                      render={({ field }) => (
                        <SiteColorPicker value={field.value} onChange={field.onChange} allowAuto={!isEdit} />
                      )}
                    />
                    <p className="mt-1.5 text-xs text-default-400">
                      {t("form.colour.hint")}
                    </p>
                  </div>

                  <SiteLookField
                    key={lookNonce}
                    mode={lookMode}
                    placed={position != null}
                    cloud={cloud ?? false}
                    onModeChange={onLookModeChange}
                    emoji={emoji}
                    onEmojiChange={(e) => {
                      setEmoji(e);
                      setLookError(null);
                    }}
                    image={image}
                    onImageChange={(i) => {
                      setImage(i);
                      setLookError(null);
                    }}
                    error={lookError}
                    labelClassName={fieldLabel}
                  />
                </div>

                <div className="flex min-w-0 flex-col gap-5">
                  <ModalSection icon={MapPin} title={t("form.location")}>
                    {cloud && (
                      <>
                        <div>
                          <label htmlFor="site-region" className={fieldLabel}>
                            {t("form.region")} <span className={fieldLabelSuffix}>{t("form.optional")}</span>
                          </label>
                          <Controller
                            control={control}
                            name="region"
                            render={({ field }) => (
                              <TextInput
                                {...field}
                                id="site-region"
                                aria-label={t("form.region")}
                                value={field.value ?? ""}
                                isInvalid={!!errors.region}
                                errorMessage={errors.region?.message}
                              />
                            )}
                          />
                          <p className="mt-1.5 text-xs text-default-400">{t("form.regionHint")}</p>
                        </div>
                        <div>
                          <label htmlFor="site-zone" className={fieldLabel}>
                            {t("form.zone")} <span className={fieldLabelSuffix}>{t("form.optional")}</span>
                          </label>
                          <Controller
                            control={control}
                            name="zone"
                            render={({ field }) => (
                              <TextInput
                                {...field}
                                id="site-zone"
                                aria-label={t("form.zone")}
                                value={field.value ?? ""}
                                isInvalid={!!errors.zone}
                                errorMessage={errors.zone?.message}
                              />
                            )}
                          />
                          <p className="mt-1.5 text-xs text-default-400">{t("form.zoneHint")}</p>
                        </div>
                      </>
                    )}

                    {showCoords ? (
                      <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="site-lat" className={fieldLabel}>
                          {t("form.latitude")}{" "}
                          <span className={fieldLabelSuffix}>{t("form.optional")}</span>
                        </label>
                        <Controller
                          control={control}
                          name="latitude"
                          // The error sits on the empty field: clearing the other one lifts it.
                          rules={{ deps: "longitude" }}
                          render={({ field }) => (
                            <NumberInput
                              id="site-lat"
                              aria-label={t("form.latitude")}
                              value={field.value}
                              onValueChange={field.onChange}
                              inputClassName="font-mono"
                              isInvalid={!!errors.latitude}
                              errorMessage={errors.latitude?.message}
                            />
                          )}
                        />
                      </div>
                      <div>
                        <label htmlFor="site-lng" className={fieldLabel}>
                          {t("form.longitude")}{" "}
                          <span className={fieldLabelSuffix}>{t("form.optional")}</span>
                        </label>
                        <Controller
                          control={control}
                          name="longitude"
                          rules={{ deps: "latitude" }}
                          render={({ field }) => (
                            <NumberInput
                              id="site-lng"
                              aria-label={t("form.longitude")}
                              value={field.value}
                              onValueChange={field.onChange}
                              inputClassName="font-mono"
                              isInvalid={!!errors.longitude}
                              errorMessage={errors.longitude?.message}
                            />
                          )}
                        />
                      </div>
                    </div>
                        <p className="-mt-1 text-xs text-default-400">
                          {cloud && sitePosition({ latitude: null, longitude: null, cloud: true, region })
                            ? t("form.coordsHint")
                            : t("form.positionHint")}
                        </p>
                      </>
                    ) : (
                      <SiteCloudPosition
                        region={region ?? ""}
                        onRegionChange={(r) => setValue("region", r, { shouldDirty: true })}
                        onSetExact={() => setExact(true)}
                      />
                    )}
                  </ModalSection>

                  {!cloud && (
                  <ModalSection icon={Gauge} title={t("form.uplink")}>
                    {/* Bandwidth */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="site-download" className={fieldLabel}>
                          {t("form.download")}{" "}
                          <span className={fieldLabelSuffix}>
                            {t("form.optional")}
                          </span>
                        </label>
                        <Controller
                          control={control}
                          name="download_mbps"
                          render={({ field }) => (
                            <NumberInput
                              id="site-download"
                              aria-label={t("form.downloadAria")}
                              value={field.value}
                              onValueChange={field.onChange}
                              min={0}
                              isInvalid={!!errors.download_mbps}
                              errorMessage={errors.download_mbps?.message}
                            />
                          )}
                        />
                      </div>
                      <div>
                        <label htmlFor="site-upload" className={fieldLabel}>
                          {t("form.upload")}{" "}
                          <span className={fieldLabelSuffix}>
                            {t("form.optional")}
                          </span>
                        </label>
                        <Controller
                          control={control}
                          name="upload_mbps"
                          render={({ field }) => (
                            <NumberInput
                              id="site-upload"
                              aria-label={t("form.uploadAria")}
                              value={field.value}
                              onValueChange={field.onChange}
                              min={0}
                              isInvalid={!!errors.upload_mbps}
                              errorMessage={errors.upload_mbps?.message}
                            />
                          )}
                        />
                      </div>
                    </div>
                  </ModalSection>
                  )}
                </div>
              </ModalColumns>

              {/* The agent's set-up and its opt-in alert (#190): edit only,
                  the env block needs the site's id. A new site starts with
                  the alert off, the API default. */}
              {isEdit && site && (
                <SiteSpeedtestAgentSection
                  cloud={cloud ?? false}
                  siteId={site.id}
                  control={control}
                  open={agentOpen}
                  onOpenChange={setAgentOpen}
                />
              )}

            </form>
          </ModalBody>

          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            <ReadOnlyTooltip show={!canWrite}>
              <Button
                type="submit"
                form="site-form"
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

/** The six site colours (#247) as swatches; "Auto" (create only) leaves it
 *  to the API, which picks the least-used one. */
function SiteColorPicker({
  value,
  onChange,
  allowAuto,
}: {
  value: SiteColor | undefined;
  onChange: (v: SiteColor | undefined) => void;
  allowAuto: boolean;
}) {
  const { t } = useTranslation(["sites", "common"]);
  const ring = "ring-2 ring-foreground ring-offset-2 ring-offset-content1";
  return (
    <div role="group" aria-label={t("form.colour.label")} className="flex flex-wrap items-center gap-2.5">
      {SITE_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          aria-label={t(`form.colour.names.${c}`)}
          aria-pressed={value === c}
          title={t(`form.colour.names.${c}`)}
          onClick={() => onChange(c)}
          className={`h-7 w-7 rounded-full transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${value === c ? ring : ""}`}
          style={{ background: siteColorVar(c) }}
        />
      ))}
      {allowAuto && (
        <button
          type="button"
          aria-pressed={value === undefined}
          onClick={() => onChange(undefined)}
          className={`h-7 rounded-full border border-dashed border-foreground/20 px-3 text-xs text-default-500 ${value === undefined ? ring : ""}`}
        >
          {t("form.colour.auto")}
        </button>
      )}
    </div>
  );
}
