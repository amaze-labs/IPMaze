import { useEffect, useState } from "react";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Select,
  SelectItem,
  Switch,
  Textarea,
} from "@heroui/react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Network as NetworkIcon, Router, Trash2, Wifi as WifiIcon } from "lucide-react";
import { z } from "zod";

import {
  APPLIANCE_KINDS,
  ApplianceKind,
  NetworkAppliance,
  Network,
  PortMedia,
  PortSpeed,
  PORT_MEDIA,
  PORT_SPEEDS,
  Site,
  Wifi,
} from "@/api/schemas";
import {
  createAppliance,
  updateAppliance,
  deleteAppliance,
} from "@/api/endpoints/appliances";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";

interface ApplianceFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  appliance?: NetworkAppliance | null;
  sites: Site[];
  networks: Network[];
  wifis: Wifi[];
}

const KIND_META: Record<
  ApplianceKind,
  { label: string; icon: typeof Router }
> = {
  router: { label: "Router", icon: Router },
  switch: { label: "Switch", icon: NetworkIcon },
  ap: { label: "Access point", icon: WifiIcon },
};

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

const macRegex = /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$|^[0-9A-Fa-f]{12}$/;

const FormSchema = z
  .object({
    kind: z.enum(APPLIANCE_KINDS),
    name: z.string().min(1, "Name is required").max(120, "Max 120 characters"),
    model: z.string().max(120, "Max 120 characters"),
    description: z.string().max(500, "Max 500 characters"),
    site_id: z.string().min(1, "Site is required"),
    management_ip: z.string().max(45, "Max 45 characters"),
    management_mac: z.string(),
    management_network_id: z.string(),
    wifi_ids: z.array(z.string()),
    port_count: z.string(),
    default_speed: z.string(),
    default_media: z.string(),
    default_poe: z.boolean(),
  })
  .refine(
    (v) =>
      v.port_count === "" ||
      (/^\d+$/.test(v.port_count) &&
        +v.port_count >= 1 &&
        +v.port_count <= 1024),
    { message: "Enter a number between 1 and 1024", path: ["port_count"] },
  )
  .refine((v) => v.management_mac === "" || macRegex.test(v.management_mac), {
    message: "Must be a valid MAC address",
    path: ["management_mac"],
  });

type FormValues = z.infer<typeof FormSchema>;

const emptyForm = (): FormValues => ({
  kind: "switch",
  name: "",
  model: "",
  description: "",
  site_id: "",
  management_ip: "",
  management_mac: "",
  management_network_id: "",
  wifi_ids: [],
  port_count: "",
  default_speed: "",
  default_media: "",
  default_poe: false,
});

const fromAppliance = (a: NetworkAppliance): FormValues => ({
  kind: a.kind,
  name: a.name,
  model: a.model ?? "",
  description: a.description ?? "",
  site_id: a.site_id,
  management_ip: a.management_ip ?? "",
  management_mac: a.management_mac ?? "",
  management_network_id: a.management_network_id ?? "",
  wifi_ids: a.wifi_ids ?? [],
  // Port bulk-generation is create-only.
  port_count: "",
  default_speed: "",
  default_media: "",
  default_poe: false,
});

function formatApiError(err: unknown): string {
  if (err instanceof ApiError && err.status === 422 && err.detail) {
    const detailArr = (err.detail as { detail?: unknown }).detail;
    if (Array.isArray(detailArr)) {
      return detailArr
        .map((d: { loc?: unknown; msg?: string }) => {
          const loc = Array.isArray(d.loc) ? d.loc[d.loc.length - 1] : "field";
          return `${loc}: ${d.msg}`;
        })
        .join("  ·  ");
    }
    // String-detail 422 (e.g. "Only access points can broadcast Wi-Fi").
    if (typeof err.message === "string") return err.message;
  }
  if (err instanceof ApiError && err.status === 409) {
    return "An appliance with this name already exists.";
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export function ApplianceFormModal({
  isOpen,
  onClose,
  appliance,
  sites,
  networks,
  wifis,
}: ApplianceFormModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!appliance;
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const {
    control,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: emptyForm(),
  });

  const watchedKind = watch("kind");
  const watchedPortCount = watch("port_count");

  useEffect(() => {
    if (isOpen) {
      reset(appliance ? fromAppliance(appliance) : emptyForm());
    }
  }, [isOpen, appliance, reset]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const mgmtIp = values.management_ip.trim() || null;
      const mgmtMac = values.management_mac.trim() || null;
      const mgmtNet = values.management_network_id || null;

      if (isEdit) {
        return updateAppliance(appliance!.id, {
          name: values.name.trim(),
          model: values.model.trim() || null,
          description: values.description.trim() || null,
          site_id: values.site_id,
          management_ip: mgmtIp,
          management_mac: mgmtMac,
          management_network_id: mgmtNet,
          // Replace semantics — only meaningful for APs.
          ...(values.kind === "ap" ? { wifi_ids: values.wifi_ids } : {}),
        });
      }

      const portCount =
        values.port_count !== "" ? parseInt(values.port_count, 10) : null;
      const hasDefaults =
        !!values.default_speed || !!values.default_media || values.default_poe;

      return createAppliance({
        kind: values.kind,
        name: values.name.trim(),
        model: values.model.trim() || null,
        description: values.description.trim() || null,
        site_id: values.site_id,
        management_ip: mgmtIp,
        management_mac: mgmtMac,
        management_network_id: mgmtNet,
        wifi_ids: values.kind === "ap" ? values.wifi_ids : [],
        port_count: portCount,
        port_defaults:
          portCount && hasDefaults
            ? {
                speed: (values.default_speed || null) as PortSpeed | null,
                media: (values.default_media || null) as PortMedia | null,
                poe: values.default_poe,
              }
            : null,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      onClose();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => deleteAppliance(appliance!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      setConfirmDeleteOpen(false);
      onClose();
    },
  });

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
                  {isEdit ? "Edit appliance" : "New appliance"}
                </span>
                <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
                  {isEdit ? appliance!.name : "Add a new appliance"}
                </span>
              </ModalHeader>

              <ModalBody className="py-5">
                <form
                  id="appliance-form"
                  onSubmit={handleSubmit((values) => mutation.mutate(values))}
                  className="space-y-5"
                >
                  {/* Kind (segmented). Immutable once created. */}
                  <div>
                    <label className={fieldLabel}>Type</label>
                    <Controller
                      control={control}
                      name="kind"
                      render={({ field }) => (
                        <div className="grid grid-cols-3 gap-2">
                          {APPLIANCE_KINDS.map((k) => {
                            const meta = KIND_META[k];
                            const Icon = meta.icon;
                            const selected = field.value === k;
                            return (
                              <button
                                key={k}
                                type="button"
                                disabled={isEdit}
                                onClick={() => field.onChange(k)}
                                className={
                                  "flex flex-col items-center justify-center gap-1.5 rounded-2xl border p-3 transition-colors " +
                                  (selected
                                    ? "border-primary/60 bg-primary/10 text-primary"
                                    : "border-foreground/[0.08] bg-foreground/[0.03] text-default-500 hover:text-foreground hover:bg-foreground/[0.05]") +
                                  (isEdit ? " opacity-60 cursor-not-allowed" : "")
                                }
                                aria-pressed={selected}
                              >
                                <Icon size={18} strokeWidth={1.75} />
                                <span className="text-xs font-medium">
                                  {meta.label}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    />
                  </div>

                  {/* Name */}
                  <div>
                    <label htmlFor="appliance-name" className={fieldLabel}>
                      Name
                    </label>
                    <Controller
                      control={control}
                      name="name"
                      render={({ field }) => (
                        <Input
                          {...field}
                          id="appliance-name"
                          aria-label="Name"
                          variant="bordered"
                          radius="md"
                          isRequired
                          isInvalid={!!errors.name}
                          errorMessage={errors.name?.message}
                          classNames={inputClassNames}
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck="false"
                        />
                      )}
                    />
                  </div>

                  {/* Model */}
                  <div>
                    <label htmlFor="appliance-model" className={fieldLabel}>
                      Model{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="model"
                      render={({ field }) => (
                        <Input
                          {...field}
                          id="appliance-model"
                          aria-label="Model"
                          variant="bordered"
                          radius="md"
                          isInvalid={!!errors.model}
                          errorMessage={errors.model?.message}
                          classNames={inputClassNames}
                        />
                      )}
                    />
                  </div>

                  {/* Description */}
                  <div>
                    <label
                      htmlFor="appliance-description"
                      className={fieldLabel}
                    >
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
                          id="appliance-description"
                          aria-label="Description"
                          minRows={2}
                          variant="bordered"
                          radius="md"
                          classNames={inputClassNames}
                        />
                      )}
                    />
                  </div>

                  {/* Site */}
                  <div>
                    <label htmlFor="appliance-site" className={fieldLabel}>
                      Site
                    </label>
                    <Controller
                      control={control}
                      name="site_id"
                      render={({ field }) => (
                        <EntityAutocomplete<Site>
                          id="appliance-site"
                          ariaLabel="Site"
                          isRequired
                          items={sites}
                          value={field.value}
                          onChange={(id) => field.onChange(id ?? "")}
                          getKey={(s) => s.id}
                          searchText={(s) => s.name}
                          sortBy={(a, b) =>
                            a.name.localeCompare(b.name, undefined, {
                              sensitivity: "base",
                            })
                          }
                          getTitle={(s) => s.name}
                          placeholder="Select a site"
                          emptyPlaceholder="No sites yet — create one first"
                          isInvalid={!!errors.site_id}
                          errorMessage={errors.site_id?.message}
                        />
                      )}
                    />
                  </div>

                  {/* Management IP + MAC */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="appliance-ip" className={fieldLabel}>
                        Management IP{" "}
                        <span className="text-default-500 normal-case tracking-normal">
                          (optional)
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="management_ip"
                        render={({ field }) => (
                          <Input
                            {...field}
                            id="appliance-ip"
                            aria-label="Management IP"
                            variant="bordered"
                            radius="md"
                            isInvalid={!!errors.management_ip}
                            errorMessage={errors.management_ip?.message}
                            classNames={inputClassNames}
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
                          />
                        )}
                      />
                    </div>
                    <div>
                      <label htmlFor="appliance-mac" className={fieldLabel}>
                        Management MAC{" "}
                        <span className="text-default-500 normal-case tracking-normal">
                          (optional)
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="management_mac"
                        render={({ field }) => (
                          <Input
                            {...field}
                            id="appliance-mac"
                            aria-label="Management MAC"
                            variant="bordered"
                            radius="md"
                            isInvalid={!!errors.management_mac}
                            errorMessage={errors.management_mac?.message}
                            classNames={inputClassNames}
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
                          />
                        )}
                      />
                    </div>
                  </div>

                  {/* Management network */}
                  <div>
                    <label htmlFor="appliance-network" className={fieldLabel}>
                      Management network{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="management_network_id"
                      render={({ field }) => (
                        <EntityAutocomplete<Network>
                          id="appliance-network"
                          ariaLabel="Management network"
                          items={networks}
                          value={field.value}
                          onChange={(id) => field.onChange(id ?? "")}
                          getKey={(n) => n.id}
                          searchText={(n) => n.subnet}
                          sortBy={(a, b) =>
                            a.subnet.localeCompare(b.subnet, undefined, {
                              sensitivity: "base",
                            })
                          }
                          getTitle={(n) => (
                            <span className="font-mono">{n.subnet}</span>
                          )}
                          placeholder="No management network"
                          emptyPlaceholder="No networks yet"
                        />
                      )}
                    />
                  </div>

                  {/* AP only: Wi-Fi multi-select */}
                  {watchedKind === "ap" && (
                    <div>
                      <label htmlFor="appliance-wifis" className={fieldLabel}>
                        Wi-Fi networks broadcast{" "}
                        <span className="text-default-500 normal-case tracking-normal">
                          (optional, select one or more)
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="wifi_ids"
                        render={({ field }) => (
                          <EntityMultiPicker<Wifi>
                            id="appliance-wifis"
                            ariaLabel="Wi-Fi networks"
                            items={wifis}
                            selectedIds={field.value}
                            onChange={field.onChange}
                            getKey={(w) => w.id}
                            searchText={(w) => w.ssid}
                            sortBy={(a, b) =>
                              a.ssid.localeCompare(b.ssid, undefined, {
                                sensitivity: "base",
                              })
                            }
                            getTitle={(w) => w.ssid}
                            getDescription={(w) => w.band ?? undefined}
                            renderChip={(w) => w.ssid}
                            placeholder="Add a Wi-Fi…"
                            emptyPlaceholder="No Wi-Fi networks yet"
                          />
                        )}
                      />
                    </div>
                  )}

                  {/* Create only: bulk port generation */}
                  {!isEdit && (
                    <div className="pt-5 mt-1 border-t border-foreground/[0.05] space-y-4">
                      <h3 className="text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1">
                        Ports{" "}
                        <span className="text-default-400 normal-case tracking-normal">
                          (optional — auto-generate now, edit later)
                        </span>
                      </h3>
                      <div>
                        <label
                          htmlFor="appliance-port-count"
                          className={fieldLabel}
                        >
                          Port count
                        </label>
                        <Controller
                          control={control}
                          name="port_count"
                          render={({ field }) => (
                            <Input
                              {...field}
                              id="appliance-port-count"
                              aria-label="Port count"
                              type="number"
                              min={1}
                              max={1024}
                              placeholder="e.g. 24"
                              variant="bordered"
                              radius="md"
                              isInvalid={!!errors.port_count}
                              errorMessage={errors.port_count?.message}
                              classNames={inputClassNames}
                            />
                          )}
                        />
                      </div>

                      {watchedPortCount !== "" && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <div>
                            <label className={fieldLabel}>Default speed</label>
                            <Controller
                              control={control}
                              name="default_speed"
                              render={({ field }) => (
                                <Select
                                  aria-label="Default speed"
                                  variant="bordered"
                                  radius="md"
                                  selectedKeys={
                                    field.value ? [field.value] : []
                                  }
                                  onChange={(e) => field.onChange(e.target.value)}
                                  placeholder="—"
                                  classNames={{ trigger: inputClassNames.inputWrapper }}
                                >
                                  {PORT_SPEEDS.map((s) => (
                                    <SelectItem key={s}>{s}</SelectItem>
                                  ))}
                                </Select>
                              )}
                            />
                          </div>
                          <div>
                            <label className={fieldLabel}>Default media</label>
                            <Controller
                              control={control}
                              name="default_media"
                              render={({ field }) => (
                                <Select
                                  aria-label="Default media"
                                  variant="bordered"
                                  radius="md"
                                  selectedKeys={
                                    field.value ? [field.value] : []
                                  }
                                  onChange={(e) => field.onChange(e.target.value)}
                                  placeholder="—"
                                  classNames={{ trigger: inputClassNames.inputWrapper }}
                                >
                                  {PORT_MEDIA.map((m) => (
                                    <SelectItem key={m}>{m}</SelectItem>
                                  ))}
                                </Select>
                              )}
                            />
                          </div>
                          <div>
                            <label className={fieldLabel}>PoE</label>
                            <Controller
                              control={control}
                              name="default_poe"
                              render={({ field }) => (
                                <div className="flex items-center h-10 px-3 rounded-xl bg-foreground/[0.03] border border-foreground/[0.08]">
                                  <Switch
                                    size="sm"
                                    color="primary"
                                    isSelected={field.value}
                                    onValueChange={field.onChange}
                                    aria-label="Default PoE"
                                  >
                                    <span className="text-xs text-default-500">
                                      PoE enabled
                                    </span>
                                  </Switch>
                                </div>
                              )}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {mutation.isError && (
                    <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                      {formatApiError(mutation.error)}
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
                        variant="light"
                        color="danger"
                        className="!rounded-2xl"
                        startContent={<Trash2 size={14} />}
                        isLoading={deleteMutation.isPending}
                        isDisabled={!canWrite}
                        onPress={() => setConfirmDeleteOpen(true)}
                      >
                        Delete
                      </Button>
                    </ReadOnlyTooltip>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="light"
                    className="!rounded-2xl"
                    onPress={close}
                  >
                    Cancel
                  </Button>
                  <ReadOnlyTooltip show={!canWrite}>
                    <Button
                      type="submit"
                      form="appliance-form"
                      color="primary"
                      className="!rounded-2xl shadow-glow-sm font-medium"
                      isLoading={isSubmitting || mutation.isPending}
                      isDisabled={!canWrite}
                    >
                      {isEdit ? "Save changes" : "Create appliance"}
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
        title={appliance ? `Delete "${appliance.name}"?` : "Delete appliance?"}
        description={
          <>
            This permanently removes the appliance and{" "}
            <span className="text-foreground font-medium">cascade-deletes</span>{" "}
            its ports and connections. This action cannot be undone.
          </>
        }
        confirmLabel="Delete appliance"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </>
  );
}
