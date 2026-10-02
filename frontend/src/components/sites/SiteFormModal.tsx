import { useEffect, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { formatApiError } from "@/api/client";
import { Site, SiteCreate, SiteCreateSchema } from "@/api/schemas";
import { createSite, updateSite } from "@/api/endpoints/sites";
import { eyebrow } from "@/components/common/Section";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import {
  TextAreaInput,
  TextInput,
  ToggleSwitch,
  fieldLabel,
  fieldLabelSuffix,
} from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalError,
  ModalFooter,
  ModalHeader,
  ModalSection,
  modalSection,
} from "@/components/ui/Modal";
import { SiteLookField, siteLookMode, type SiteLookMode } from "./SiteLookField";
import { SiteVpnSection } from "./SiteVpnSection";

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
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!site;

  const {
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<SiteCreate>({
    resolver: zodResolver(SiteCreateSchema),
    // Lat/lng intentionally left undefined so the create form starts empty.
    defaultValues: {
      name: "",
      description: "",
    } as Partial<SiteCreate> as SiteCreate,
  });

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
      reset(
        site
          ? {
              name: site.name,
              description: site.description ?? "",
              latitude: site.latitude,
              longitude: site.longitude,
              download_mbps: site.download_mbps ?? undefined,
              upload_mbps: site.upload_mbps ?? undefined,
              public_subnet: site.public_subnet ?? "",
              speedtest_expected: site.speedtest_expected,
            }
          : ({
              name: "",
              description: "",
              public_subnet: "",
              speedtest_expected: true,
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
      if (!emoji) return setLookError("Pick an emoji, or switch the look back to Map.");
      look = { icon_emoji: emoji, image_base64: null };
    } else if (lookMode === "photo") {
      if (!image) return setLookError("Choose a photo, or switch the look back to Map.");
      // An unchanged photo is not re-uploaded: clearing the emoji is enough.
      look = image === site?.image_base64 ? { icon_emoji: null } : { icon_emoji: null, image_base64: image };
    } else {
      look = { icon_emoji: null, image_base64: null };
    }
    setLookError(null);
    mutation.mutate({ ...data, ...look });
  };

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="2xl"
    >
      {(close) => (
        <>
          <ModalHeader
            title={isEdit ? "Edit site" : "New site"}
            context={isEdit ? site!.name : "A physical location"}
          />

          <ModalBody className="gap-5 py-5">
            <form
              id="site-form"
              onSubmit={handleSubmit(onSubmit)}
              className="flex flex-col gap-5"
            >
              <div>
                <label htmlFor="site-name" className={fieldLabel}>
                  Name
                </label>
                <Controller
                  control={control}
                  name="name"
                  render={({ field }) => (
                    <TextInput
                      {...field}
                      id="site-name"
                      aria-label="Name"
                      isRequired
                      isInvalid={!!errors.name}
                      errorMessage={errors.name?.message}
                    />
                  )}
                />
              </div>

              <div>
                <label htmlFor="site-description" className={fieldLabel}>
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
                      id="site-description"
                      aria-label="Description"
                      value={field.value ?? ""}
                      minRows={3}
                      isInvalid={!!errors.description}
                      errorMessage={errors.description?.message}
                    />
                  )}
                />
              </div>

              <ModalSection title="Location">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="site-lat" className={fieldLabel}>
                      Latitude
                    </label>
                    <Controller
                      control={control}
                      name="latitude"
                      render={({ field }) => (
                        <TextInput
                          id="site-lat"
                          aria-label="Latitude"
                          value={
                            field.value === undefined || Number.isNaN(field.value)
                              ? ""
                              : String(field.value)
                          }
                          onChange={(e) => {
                            const v = e.target.value;
                            field.onChange(v === "" ? undefined : parseFloat(v));
                          }}
                          type="number"
                          step="any"
                          inputClassName="font-mono"
                          isRequired
                          isInvalid={!!errors.latitude}
                          errorMessage={errors.latitude?.message}
                        />
                      )}
                    />
                  </div>
                  <div>
                    <label htmlFor="site-lng" className={fieldLabel}>
                      Longitude
                    </label>
                    <Controller
                      control={control}
                      name="longitude"
                      render={({ field }) => (
                        <TextInput
                          id="site-lng"
                          aria-label="Longitude"
                          value={
                            field.value === undefined || Number.isNaN(field.value)
                              ? ""
                              : String(field.value)
                          }
                          onChange={(e) => {
                            const v = e.target.value;
                            field.onChange(v === "" ? undefined : parseFloat(v));
                          }}
                          type="number"
                          step="any"
                          inputClassName="font-mono"
                          isRequired
                          isInvalid={!!errors.longitude}
                          errorMessage={errors.longitude?.message}
                        />
                      )}
                    />
                  </div>
                </div>

              </ModalSection>

              <ModalSection title="Uplink">
                {/* Bandwidth */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="site-download" className={fieldLabel}>
                      Download (Mbps){" "}
                      <span className={fieldLabelSuffix}>
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="download_mbps"
                      render={({ field }) => (
                        <TextInput
                          id="site-download"
                          aria-label="Download Mbps"
                          value={
                            field.value === undefined ||
                            field.value === null ||
                            Number.isNaN(field.value)
                              ? ""
                              : String(field.value)
                          }
                          onChange={(e) => {
                            const v = e.target.value;
                            field.onChange(v === "" ? null : parseFloat(v));
                          }}
                          type="number"
                          step="any"
                          min={0}
                          isInvalid={!!errors.download_mbps}
                          errorMessage={errors.download_mbps?.message}
                        />
                      )}
                    />
                  </div>
                  <div>
                    <label htmlFor="site-upload" className={fieldLabel}>
                      Upload (Mbps){" "}
                      <span className={fieldLabelSuffix}>
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="upload_mbps"
                      render={({ field }) => (
                        <TextInput
                          id="site-upload"
                          aria-label="Upload Mbps"
                          value={
                            field.value === undefined ||
                            field.value === null ||
                            Number.isNaN(field.value)
                              ? ""
                              : String(field.value)
                          }
                          onChange={(e) => {
                            const v = e.target.value;
                            field.onChange(v === "" ? null : parseFloat(v));
                          }}
                          type="number"
                          step="any"
                          min={0}
                          isInvalid={!!errors.upload_mbps}
                          errorMessage={errors.upload_mbps?.message}
                        />
                      )}
                    />
                  </div>
                </div>

                {/* Public subnet (CIDR) */}
                <div>
                  <label htmlFor="site-public-subnet" className={fieldLabel}>
                    Public subnet (CIDR){" "}
                    <span className={fieldLabelSuffix}>
                      (optional)
                    </span>
                  </label>
                  <Controller
                    control={control}
                    name="public_subnet"
                    render={({ field }) => (
                      <TextInput
                        id="site-public-subnet"
                        aria-label="Public subnet"
                        value={field.value ?? ""}
                        onChange={(e) => field.onChange(e.target.value)}
                        isInvalid={!!errors.public_subnet}
                        errorMessage={errors.public_subnet?.message}
                        inputClassName="font-mono"
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck="false"
                      />
                    )}
                  />
                </div>

                {/* #180: off = no speedtest agent will run here, so the
                    site stops showing the set-up panel and "No speedtest".
                    Once an agent reports, the history shows regardless. */}
                <Controller
                  control={control}
                  name="speedtest_expected"
                  render={({ field }) => (
                    // The text is the switch's own label: it names it and
                    // takes the click.
                    <ToggleSwitch
                      isSelected={field.value ?? true}
                      onValueChange={field.onChange}
                      className="py-1"
                    >
                      <span className="ml-1 flex min-w-0 flex-col">
                        <span className="text-sm font-medium">Speedtest agent expected</span>
                        <span className="text-xs text-default-400">
                          Off hides the agent set-up panel and the "No speedtest" state until one reports.
                        </span>
                      </span>
                    </ToggleSwitch>
                  )}
                />

              </ModalSection>

              <div className={modalSection}>
                <SiteLookField
                  key={lookNonce}
                  mode={lookMode}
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
                  labelClassName={eyebrow}
                />

              </div>

              <ModalError>{mutation.isError && formatApiError(mutation.error)}</ModalError>
            </form>

            {/* Outside the site form on purpose: the VPN section has its
                own inputs and pressing Enter there must NOT submit the
                parent site form. It still belongs to ModalBody so it
                scrolls with the rest. */}
            {isEdit && site && <SiteVpnSection siteId={site.id} />}
          </ModalBody>

          <ModalFooter>
            <Button variant="outline" onPress={close}>
              Cancel
            </Button>
            <ReadOnlyTooltip show={!canWrite}>
              <Button
                type="submit"
                form="site-form"
                variant="primary"
                isLoading={isSubmitting || mutation.isPending}
                isDisabled={!canWrite}
              >
                {isEdit ? "Save changes" : "Create site"}
              </Button>
            </ReadOnlyTooltip>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
