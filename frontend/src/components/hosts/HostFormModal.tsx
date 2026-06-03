import { useEffect, useState } from "react";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Switch,
  Textarea,
  Tooltip,
} from "@heroui/react";
import { useForm, Controller } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Cable,
  Cpu,
  HardDrive,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import {
  Cluster,
  Host,
  HostCreate,
  HostKind,
  Interface,
  Label,
  Network,
} from "@/api/schemas";
import {
  createHost,
  updateHost,
  deleteHost,
  listHosts,
} from "@/api/endpoints/hosts";
import {
  deleteInterface,
  listInterfaces,
} from "@/api/endpoints/interfaces";
import { listNetworks } from "@/api/endpoints/networks";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { UuidChip } from "@/components/common/UuidChip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { InterfaceFormModal } from "@/components/interfaces/InterfaceFormModal";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";

interface HostFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  host?: Host | null;
  labels: Label[];
  clusters: Cluster[];
}

interface FormValues {
  hostname: string;
  description: string;
  label_ids: string[];
  kind: HostKind;
  cluster_id: string; // "" means "no cluster"
  parent_host_id: string; // "" means "no parent host" (or N/A for physical)
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};


const emptyForm = (): FormValues => ({
  hostname: "",
  description: "",
  label_ids: [],
  kind: "physical",
  cluster_id: "",
  parent_host_id: "",
});

const fromHost = (h: Host): FormValues => ({
  hostname: h.hostname,
  description: h.description ?? "",
  label_ids: h.label_ids ?? [],
  kind: h.kind ?? "physical",
  cluster_id: h.cluster_id ?? "",
  parent_host_id: h.parent_host_id ?? "",
});

function buildPayload(values: FormValues): HostCreate {
  return {
    hostname: values.hostname.trim(),
    description: values.description.trim() || null,
    label_ids: values.label_ids,
    kind: values.kind,
    cluster_id: values.cluster_id || null,
    // Parent host is only valid for VMs. If the user has flipped a VM
    // back to physical, drop any stale parent reference so we don't
    // send an inconsistent payload to the backend.
    parent_host_id:
      values.kind === "virtual" ? values.parent_host_id || null : null,
  };
}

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
  }
  if (
    err instanceof ApiError &&
    err.status === 409
  ) {
    return "A host with this hostname already exists.";
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export function HostFormModal({
  isOpen,
  onClose,
  host,
  labels,
  clusters,
}: HostFormModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!host;

  const {
    control,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ defaultValues: emptyForm() });

  // Track the live value of `kind` so we can show/hide the parent host
  // picker. Parent host is only meaningful for VMs.
  const watchedKind = watch("kind");

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  // Interface management state (only used in edit mode)
  const [ifaceModalOpen, setIfaceModalOpen] = useState(false);
  const [editingIface, setEditingIface] = useState<Interface | null>(null);
  const [confirmDeleteIface, setConfirmDeleteIface] = useState<Interface | null>(
    null
  );

  // Load interfaces + networks only when editing an existing host
  const interfacesQuery = useQuery({
    queryKey: ["interfaces"],
    queryFn: listInterfaces,
    enabled: isEdit && isOpen,
  });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
    enabled: isEdit && isOpen,
  });
  // We need the full host list to populate the "Parent host" picker
  // with PHYSICAL hosts only. Loaded whenever the modal is open
  // (regardless of create/edit) because the picker is relevant both
  // when creating a new VM and editing an existing one.
  const hostsQuery = useQuery({
    queryKey: ["hosts"],
    queryFn: listHosts,
    enabled: isOpen,
  });

  const allInterfaces = interfacesQuery.data ?? [];
  const networks = networksQuery.data ?? [];
  const networksById = new Map(networks.map((n) => [n.id, n]));

  const hostInterfaces = host
    ? allInterfaces.filter((i) => i.host_id === host.id)
    : [];

  const ifaceDeleteMutation = useMutation({
    mutationFn: async (id: string) => deleteInterface(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      setConfirmDeleteIface(null);
    },
  });

  useEffect(() => {
    if (isOpen) {
      reset(host ? fromHost(host) : emptyForm());
      setIfaceModalOpen(false);
      setEditingIface(null);
      setConfirmDeleteIface(null);
    }
  }, [isOpen, host, reset]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const payload = buildPayload(values);
      return isEdit ? updateHost(host!.id, payload) : createHost(payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      onClose();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => deleteHost(host!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      setConfirmDeleteOpen(false);
      onClose();
    },
  });

  const onDeleteClick = () => {
    if (host) setConfirmDeleteOpen(true);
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
                  {isEdit ? "Edit host" : "New host"}
                </span>
                <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
                  {isEdit ? host!.hostname : "Add a new host"}
                </span>
                {isEdit && host && (
                  <div className="pt-0.5">
                    <UuidChip value={host.id} truncate={false} />
                  </div>
                )}
              </ModalHeader>

              <ModalBody className="py-5">
                <form
                  id="host-form"
                  onSubmit={handleSubmit((values) => mutation.mutate(values))}
                  className="space-y-5"
                >
                  {/* Hostname */}
                  <div>
                    <label htmlFor="host-hostname" className={fieldLabel}>
                      Hostname
                    </label>
                    <Controller
                      control={control}
                      name="hostname"
                      rules={{
                        required: "Hostname is required",
                        maxLength: { value: 64, message: "Max 64 characters" },
                      }}
                      render={({ field }) => (
                        <Input
                          {...field}
                          id="host-hostname"
                          aria-label="Hostname"
                          variant="bordered"
                          radius="md"
                          isRequired
                          isInvalid={!!errors.hostname}
                          errorMessage={errors.hostname?.message}
                          classNames={inputClassNames}
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck="false"
                        />
                      )}
                    />
                  </div>

                  {/* Description */}
                  <div>
                    <label htmlFor="host-description" className={fieldLabel}>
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
                          id="host-description"
                          aria-label="Description"
                          minRows={2}
                          variant="bordered"
                          radius="md"
                          classNames={inputClassNames}
                        />
                      )}
                    />
                  </div>

                  {/* Labels (multi-select) */}
                  <div>
                    <label htmlFor="host-labels" className={fieldLabel}>
                      Labels{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional, select one or more)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="label_ids"
                      render={({ field }) => (
                        <EntityMultiPicker<Label>
                          id="host-labels"
                          ariaLabel="Labels"
                          items={labels}
                          selectedIds={field.value}
                          onChange={field.onChange}
                          getKey={(l) => l.id}
                          searchText={(l) =>
                            [l.name, l.description ?? ""]
                              .filter(Boolean)
                              .join(" ")
                          }
                          sortBy={(a, b) =>
                            a.name.localeCompare(b.name, undefined, {
                              sensitivity: "base",
                            })
                          }
                          getTitle={(l) => l.name}
                          getDescription={(l) => l.description ?? undefined}
                          renderChip={(l) => l.name}
                          placeholder="Add a label…"
                          emptyPlaceholder="No labels yet"
                        />
                      )}
                    />
                  </div>

                  {/* Cluster (single-select, optional) */}
                  <div>
                    <label htmlFor="host-cluster" className={fieldLabel}>
                      Cluster{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="cluster_id"
                      render={({ field }) => (
                        <EntityAutocomplete<Cluster>
                          id="host-cluster"
                          ariaLabel="Cluster"
                          items={clusters}
                          value={field.value}
                          onChange={(id) => field.onChange(id ?? "")}
                          getKey={(c) => c.id}
                          searchText={(c) => c.name}
                          sortBy={(a, b) =>
                            a.name.localeCompare(b.name, undefined, {
                              sensitivity: "base",
                            })
                          }
                          getTitle={(c) => c.name}
                          getDescription={(c) => c.description ?? undefined}
                          placeholder="No cluster"
                          emptyPlaceholder="No clusters yet — create one first"
                        />
                      )}
                    />
                  </div>

                  {/* Parent host (single-select, only for VMs) — the
                      hypervisor the VM is pinned to. Independent from
                      cluster_id: a Proxmox HA VM has both (belongs to
                      a cluster AND currently runs on a specific
                      node). Hidden entirely when the host is physical
                      because the concept doesn't apply. */}
                  {watchedKind === "virtual" && (
                    <div>
                      <label htmlFor="host-parent" className={fieldLabel}>
                        Parent host{" "}
                        <span className="text-default-500 normal-case tracking-normal">
                          (optional, physical host)
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="parent_host_id"
                        render={({ field }) => {
                          const allHosts = hostsQuery.data ?? [];
                          // Only physical hosts qualify, and never offer
                          // the host itself (a host can't be its own
                          // parent). For a new host (no `host` prop yet)
                          // there's nothing to exclude.
                          const physicalHosts = allHosts.filter(
                            (h) =>
                              h.kind === "physical" &&
                              (!host || h.id !== host.id)
                          );
                          return (
                            <EntityAutocomplete<Host>
                              id="host-parent"
                              ariaLabel="Parent host"
                              items={physicalHosts}
                              value={field.value}
                              onChange={(id) => field.onChange(id ?? "")}
                              getKey={(h) => h.id}
                              searchText={(h) => h.hostname}
                              sortBy={(a, b) =>
                                a.hostname.localeCompare(b.hostname, undefined, {
                                  sensitivity: "base",
                                })
                              }
                              getTitle={(h) => h.hostname}
                              getDescription={(h) =>
                                h.description ?? undefined
                              }
                              placeholder="No parent"
                              emptyPlaceholder="No physical hosts yet"
                            />
                          );
                        }}
                      />
                    </div>
                  )}

                  {/* Type (physical / virtual) — switch style. The wire
                      model is still the string enum `kind`, but the UI
                      reads as "is it a VM? yes/no". */}
                  <div>
                    <label className={fieldLabel}>Type</label>
                    <Controller
                      control={control}
                      name="kind"
                      render={({ field }) => {
                        const isVirtual = field.value === "virtual";
                        return (
                          <div className="flex items-center justify-between gap-4 p-4 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06]">
                            <div className="flex items-center gap-3">
                              <div className="w-9 h-9 rounded-xl bg-foreground/[0.04] border border-foreground/[0.06] flex items-center justify-center text-default-500">
                                {isVirtual ? (
                                  <Cpu size={16} strokeWidth={1.75} />
                                ) : (
                                  <HardDrive size={16} strokeWidth={1.75} />
                                )}
                              </div>
                              <div className="leading-tight">
                                <p className="text-sm font-medium">
                                  {isVirtual ? "Virtual machine" : "Physical host"}
                                </p>
                                <p className="text-xs text-default-500 mt-0.5">
                                  {isVirtual
                                    ? "Runs on a hypervisor or container"
                                    : "Bare-metal device or appliance"}
                                </p>
                              </div>
                            </div>
                            <Switch
                              size="md"
                              color="primary"
                              isSelected={isVirtual}
                              onValueChange={(v) =>
                                field.onChange(v ? "virtual" : "physical")
                              }
                              aria-label="Virtual machine"
                            />
                          </div>
                        );
                      }}
                    />
                  </div>

                  {/* Interfaces (edit mode only) */}
                  {isEdit && host && (
                    <div className="pt-5 mt-1 border-t border-foreground/[0.05] space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1">
                          Interfaces{" "}
                          <span className="text-default-400 font-mono normal-case tracking-normal">
                            ({hostInterfaces.length})
                          </span>
                        </h3>
                        <Button
                          type="button"
                          size="sm"
                          variant="flat"
                          startContent={<Plus size={14} />}
                          className="!rounded-full bg-foreground/[0.04] border border-foreground/[0.06] text-default-400 hover:text-foreground hover:bg-foreground/[0.07]"
                          onPress={() => {
                            setEditingIface(null);
                            setIfaceModalOpen(true);
                          }}
                          isDisabled={networks.length === 0 || !canWrite}
                        >
                          Add interface
                        </Button>
                      </div>

                      {networks.length === 0 ? (
                        <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-4 text-center text-xs text-default-500">
                          Create a network first to add interfaces.
                        </div>
                      ) : interfacesQuery.isLoading ? (
                        <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-4 text-center text-xs text-default-500">
                          Loading interfaces…
                        </div>
                      ) : hostInterfaces.length === 0 ? (
                        <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] p-4 text-center text-xs text-default-500">
                          No interfaces yet on this host
                        </div>
                      ) : (
                        <div className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] divide-y divide-foreground/[0.05] overflow-hidden">
                          {hostInterfaces.map((iface) => {
                            const network = networksById.get(iface.network_id);
                            return (
                              <div
                                key={iface.id}
                                className="px-4 py-3 flex items-start gap-3 hover:bg-foreground/[0.025] transition-colors group"
                              >
                                <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                                  {/* Row 1: name + IP + tagged */}
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <div className="flex items-center gap-1.5">
                                      <Cable
                                        size={12}
                                        className="text-default-400 shrink-0"
                                      />
                                      <span className="font-mono text-xs font-medium">
                                        {iface.name}
                                      </span>
                                    </div>
                                    <span className="font-mono text-xs text-foreground/90">
                                      {iface.ip}
                                    </span>
                                    {iface.tagged && (
                                      <span className="text-[9px] uppercase tracking-wider text-warning font-medium px-1.5 py-0.5 rounded-full bg-warning/15 border border-warning/30">
                                        tagged
                                      </span>
                                    )}
                                  </div>
                                  {/* Row 2: arrow + network subnet (full, wraps if needed) */}
                                  <div className="flex items-center gap-1.5 text-default-400 pl-[18px]">
                                    <ArrowRight
                                      size={11}
                                      className="shrink-0"
                                    />
                                    <span className="font-mono text-xs break-all">
                                      {network?.subnet ?? "Unknown network"}
                                    </span>
                                  </div>
                                </div>
                                <div className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                                  <Button
                                    type="button"
                                    isIconOnly
                                    size="sm"
                                    radius="full"
                                    variant="light"
                                    className="h-7 w-7 min-w-7 text-default-400 hover:text-foreground"
                                    isDisabled={!canWrite}
                                    onPress={() => {
                                      setEditingIface(iface);
                                      setIfaceModalOpen(true);
                                    }}
                                    aria-label={`Edit ${iface.name}`}
                                  >
                                    <Pencil size={13} />
                                  </Button>
                                  <Button
                                    type="button"
                                    isIconOnly
                                    size="sm"
                                    radius="full"
                                    variant="light"
                                    color="danger"
                                    className="h-7 w-7 min-w-7"
                                    isDisabled={!canWrite}
                                    onPress={() => setConfirmDeleteIface(iface)}
                                    aria-label={`Delete ${iface.name}`}
                                  >
                                    <Trash2 size={13} />
                                  </Button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {mutation.isError && (
                    <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                      {formatApiError(mutation.error)}
                    </div>
                  )}

                  {isEdit && host && (
                    <div className="pt-4 mt-1 border-t border-foreground/[0.05] grid grid-cols-2 gap-4">
                      <Tooltip
                        content={format(new Date(host.created_at), "PPpp")}
                        delay={300}
                        radius="md"
                        classNames={{
                          content:
                            "bg-content1/95 border border-foreground/[0.08]",
                        }}
                      >
                        <div className="flex flex-col gap-1 cursor-default">
                          <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
                            Created
                          </span>
                          <span className="text-sm text-default-500 leading-tight">
                            {formatDistanceToNow(new Date(host.created_at), {
                              addSuffix: true,
                            })}
                          </span>
                        </div>
                      </Tooltip>
                      <Tooltip
                        content={format(new Date(host.updated_at), "PPpp")}
                        delay={300}
                        radius="md"
                        classNames={{
                          content:
                            "bg-content1/95 border border-foreground/[0.08]",
                        }}
                      >
                        <div className="flex flex-col gap-1 cursor-default">
                          <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
                            Updated
                          </span>
                          <span className="text-sm text-default-500 leading-tight">
                            {formatDistanceToNow(new Date(host.updated_at), {
                              addSuffix: true,
                            })}
                          </span>
                        </div>
                      </Tooltip>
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
                        onPress={onDeleteClick}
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
                      form="host-form"
                      color="primary"
                      className="!rounded-2xl shadow-glow-sm font-medium"
                      isLoading={isSubmitting || mutation.isPending}
                      isDisabled={!canWrite}
                    >
                      {isEdit ? "Save changes" : "Create host"}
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
        title={host ? `Delete "${host.hostname}"?` : "Delete host?"}
        description={
          <>
            This will permanently remove the host and{" "}
            <span className="text-foreground font-medium">cascade-delete</span>{" "}
            all its interfaces. This action cannot be undone.
          </>
        }
        confirmLabel="Delete host"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />

      {/* Interface CRUD sub-modals (only meaningful in edit mode) */}
      {host && (
        <InterfaceFormModal
          isOpen={ifaceModalOpen}
          onClose={() => {
            setIfaceModalOpen(false);
            setEditingIface(null);
          }}
          hostId={host.id}
          iface={editingIface}
          networks={networks}
        />
      )}

      <ConfirmDialog
        isOpen={!!confirmDeleteIface}
        onClose={() => setConfirmDeleteIface(null)}
        onConfirm={() => {
          if (confirmDeleteIface) {
            ifaceDeleteMutation.mutate(confirmDeleteIface.id);
          }
        }}
        title={
          confirmDeleteIface
            ? `Delete interface "${confirmDeleteIface.name}"?`
            : "Delete interface?"
        }
        description={
          <>
            The interface{" "}
            {confirmDeleteIface && (
              <span className="text-foreground font-mono font-medium">
                {confirmDeleteIface.ip}
              </span>
            )}{" "}
            will be permanently removed. This action cannot be undone.
          </>
        }
        confirmLabel="Delete interface"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={ifaceDeleteMutation.isPending}
      />
    </>
  );
}
