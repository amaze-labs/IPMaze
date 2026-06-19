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

import { Site, SiteCreate, SiteCreateSchema } from "@/api/schemas";
import { createSite, updateSite, deleteSite } from "@/api/endpoints/sites";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { UuidChip } from "@/components/common/UuidChip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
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

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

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

  useEffect(() => {
    if (isOpen) {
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
            }
          : ({
              name: "",
              description: "",
              public_subnet: "",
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

  const deleteMutation = useMutation({
    mutationFn: async () => deleteSite(site!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      setConfirmDeleteOpen(false);
      onClose();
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
      backdrop="blur"
      size="2xl"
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
                onSubmit={handleSubmit((data) => mutation.mutate(data))}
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
                      <Input
                        {...field}
                        id="site-name"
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
                      <Textarea
                        {...field}
                        id="site-description"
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

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="site-lat" className={fieldLabel}>
                      Latitude
                    </label>
                    <Controller
                      control={control}
                      name="latitude"
                      render={({ field }) => (
                        <Input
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
                          variant="bordered"
                          radius="md"
                          isRequired
                          isInvalid={!!errors.latitude}
                          errorMessage={errors.latitude?.message}
                          classNames={inputClassNames}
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
                        <Input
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
                          variant="bordered"
                          radius="md"
                          isRequired
                          isInvalid={!!errors.longitude}
                          errorMessage={errors.longitude?.message}
                          classNames={inputClassNames}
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
                        <Input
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
                          variant="bordered"
                          radius="md"
                          isInvalid={!!errors.download_mbps}
                          errorMessage={errors.download_mbps?.message}
                          classNames={inputClassNames}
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
                        <Input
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
                          variant="bordered"
                          radius="md"
                          isInvalid={!!errors.upload_mbps}
                          errorMessage={errors.upload_mbps?.message}
                          classNames={inputClassNames}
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
                      <Input
                        id="site-public-subnet"
                        aria-label="Public subnet"
                        value={field.value ?? ""}
                        onChange={(e) => field.onChange(e.target.value)}
                        variant="bordered"
                        radius="md"
                        isInvalid={!!errors.public_subnet}
                        errorMessage={errors.public_subnet?.message}
                        classNames={inputClassNames}
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck="false"
                      />
                    )}
                  />
                </div>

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
                    delay={300}
                    radius="md"
                    classNames={{ content: "bg-content1/95 border border-foreground/[0.08]" }}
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
                    delay={300}
                    radius="md"
                    classNames={{ content: "bg-content1/95 border border-foreground/[0.08]" }}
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
                    form="site-form"
                    color="primary"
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
      </ModalContent>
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
