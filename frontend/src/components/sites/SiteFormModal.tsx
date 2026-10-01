import { useEffect, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import { Site, SiteCreate, SiteCreateSchema } from "@/api/schemas";
import { createSite, updateSite, deleteSite } from "@/api/endpoints/sites";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { UuidChip } from "@/components/common/UuidChip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { TextAreaInput, TextInput, ToggleSwitch } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { Tooltip } from "@/components/ui/Tooltip";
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
  /** Fired after the site was deleted from the editor: a page showing that
   *  site (its detail) has nothing left to show and can navigate away. */
  onDeleted?: () => void;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium pl-1 mb-1.5";

export function SiteFormModal({
  isOpen,
  onClose,
  site,
  onCreated,
  onDeleted,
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

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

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

  const deleteMutation = useMutation({
    mutationFn: async () => deleteSite(site!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      // The DB cascades the site's networks (and their interfaces): the
      // networks list and its usage / addresses must not keep showing them.
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["topology"] });
      setConfirmDeleteOpen(false);
      onClose();
      onDeleted?.();
    },
  });

  const onDeleteClick = () => {
    if (site) setConfirmDeleteOpen(true);
  };

  return (
    <>
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="2xl"
    >
      {(close) => (
        <>
          <ModalHeader className="flex flex-col gap-2 pb-4">
            <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
              {isEdit ? "Edit site" : "New site"}
            </span>
            <span className="text-xl font-semibold tracking-tight leading-tight">
              {isEdit ? site!.name : "Add a new physical location"}
            </span>
            {isEdit && site && (
              <div className="pt-0.5">
                <UuidChip value={site.id} truncate={false} />
              </div>
            )}
          </ModalHeader>

          <ModalBody className="py-5">
            <form
              id="site-form"
              onSubmit={handleSubmit(onSubmit)}
              className="space-y-5"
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
                        isRequired
                        isInvalid={!!errors.longitude}
                        errorMessage={errors.longitude?.message}
                      />
                    )}
                  />
                </div>
              </div>

              {/* Bandwidth */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="site-download" className={fieldLabel}>
                    Download (Mbps){" "}
                    <span className="text-default-500 normal-case tracking-normal">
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
                    <span className="text-default-500 normal-case tracking-normal">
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
                  <span className="text-default-500 normal-case tracking-normal">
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
                    className="rounded-xl border border-foreground/[0.06] px-3 py-2.5"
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
                labelClassName={fieldLabel}
              />

              {mutation.isError && (
                <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                  {(mutation.error as Error).message}
                </div>
              )}
            </form>

            {/* The next two blocks live OUTSIDE the site form on
                purpose: the VPN section has its own inputs and pressing
                Enter there must NOT submit the parent site form. They
                still belong to ModalBody so they scroll with the rest. */}

            {isEdit && site && (
              <div className="pt-5 mt-5 border-t border-foreground/[0.05]">
                <SiteVpnSection siteId={site.id} />
              </div>
            )}

            {isEdit && site && (
              <div className="pt-4 mt-5 border-t border-foreground/[0.05] grid grid-cols-2 gap-4">
                <Tooltip
                  content={format(new Date(site.created_at), "PPpp")}
                >
                  <div className="flex flex-col gap-1 cursor-default">
                    <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
                      Created
                    </span>
                    <span className="text-sm text-default-500 leading-tight">
                      {formatDistanceToNow(new Date(site.created_at), {
                        addSuffix: true,
                      })}
                    </span>
                  </div>
                </Tooltip>
                <Tooltip
                  content={format(new Date(site.updated_at), "PPpp")}
                >
                  <div className="flex flex-col gap-1 cursor-default">
                    <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
                      Updated
                    </span>
                    <span className="text-sm text-default-500 leading-tight">
                      {formatDistanceToNow(new Date(site.updated_at), {
                        addSuffix: true,
                      })}
                    </span>
                  </div>
                </Tooltip>
              </div>
            )}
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
                  form="site-form"
                  variant="primary"
                  className="!rounded-2xl shadow-glow-sm font-medium"
                  isLoading={isSubmitting || mutation.isPending}
                  isDisabled={!canWrite}
                >
                  {isEdit ? "Save changes" : "Create site"}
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
      title={site ? `Delete "${site.name}"?` : "Delete site?"}
      description={
        <>
          This will permanently remove the site and{" "}
          <span className="text-foreground font-medium">cascade-delete</span> all
          its networks and interfaces. This action cannot be undone.
        </>
      }
      confirmLabel="Delete site"
      cancelLabel="Cancel"
      variant="danger"
      icon={<Trash2 size={18} strokeWidth={2} />}
      isLoading={deleteMutation.isPending}
    />
    </>
  );
}
