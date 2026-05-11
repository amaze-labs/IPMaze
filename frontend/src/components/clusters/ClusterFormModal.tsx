import { useEffect, useMemo, useState } from "react";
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
  Textarea,
  Tooltip,
} from "@heroui/react";
import { useForm, Controller } from "react-hook-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import { Cluster, ClusterCreate, Host, Vip } from "@/api/schemas";
import {
  createCluster,
  updateCluster,
  deleteCluster,
} from "@/api/endpoints/clusters";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { UuidChip } from "@/components/common/UuidChip";

interface ClusterFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  cluster?: Cluster | null;
  hosts: Host[];
  vips: Vip[];
}

interface FormValues {
  name: string;
  description: string;
  host_ids: string[];
  vip_ids: string[];
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};

const selectClassNames = {
  trigger:
    "bg-foreground/[0.03] border border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] data-[focus=true]:border-primary/70 data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  popoverContent:
    "bg-content1/95 border border-foreground/[0.08] backdrop-blur-xl",
};

const emptyForm = (): FormValues => ({
  name: "",
  description: "",
  host_ids: [],
  vip_ids: [],
});

const fromCluster = (
  c: Cluster,
  hosts: Host[],
  vips: Vip[]
): FormValues => ({
  name: c.name,
  description: c.description ?? "",
  host_ids: hosts.filter((h) => h.cluster_id === c.id).map((h) => h.id),
  vip_ids: vips.filter((v) => v.cluster_id === c.id).map((v) => v.id),
});

function buildPayload(values: FormValues): ClusterCreate {
  return {
    name: values.name.trim(),
    description: values.description.trim() || null,
    // We always send the lists so the backend treats them as authoritative.
    // An empty list correctly translates to "no members".
    host_ids: values.host_ids,
    vip_ids: values.vip_ids,
  };
}

function formatApiError(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) {
    return "A cluster with this name already exists.";
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export function ClusterFormModal({
  isOpen,
  onClose,
  cluster,
  hosts,
  vips,
}: ClusterFormModalProps) {
  const queryClient = useQueryClient();
  const isEdit = !!cluster;

  const {
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ defaultValues: emptyForm() });

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  // Sort hosts/vips alphabetically for the multi-select — stable order
  // makes it easier to scan a long list.
  const sortedHosts = useMemo(
    () =>
      [...hosts].sort((a, b) =>
        a.hostname.localeCompare(b.hostname, undefined, {
          sensitivity: "base",
        })
      ),
    [hosts]
  );
  const sortedVips = useMemo(
    () =>
      [...vips].sort((a, b) =>
        a.hostname.localeCompare(b.hostname, undefined, {
          sensitivity: "base",
        })
      ),
    [vips]
  );

  useEffect(() => {
    if (isOpen) {
      reset(
        cluster ? fromCluster(cluster, hosts, vips) : emptyForm()
      );
      setConfirmDeleteOpen(false);
    }
  }, [isOpen, cluster, hosts, vips, reset]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const payload = buildPayload(values);
      return isEdit
        ? updateCluster(cluster!.id, payload)
        : createCluster(payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["clusters"] });
      // Membership sync changed host.cluster_id / vip.cluster_id, so
      // hosts and vips lists must be refetched too.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["vips"] });
      onClose();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => deleteCluster(cluster!.id),
    onSuccess: () => {
      // Deleting the cluster nullifies cluster_id on members — invalidate
      // hosts and vips too so the UI re-fetches them with the updated FK.
      queryClient.invalidateQueries({ queryKey: ["clusters"] });
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["vips"] });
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
        size="lg"
        placement="center"
        scrollBehavior="inside"
        classNames={{
          base: "sm:!rounded-3xl !rounded-none !m-0 sm:my-0 h-dvh sm:h-auto !max-h-dvh sm:!max-h-[calc(100dvh-2rem)] bg-content1/95 border border-foreground/[0.08]",
          wrapper: "items-stretch sm:items-center !p-0 sm:p-4",
          backdrop: "bg-background/70 backdrop-blur-md",
          header: "border-b border-foreground/[0.06]",
          footer: "border-t border-foreground/[0.06]",
          closeButton: "hover:bg-foreground/[0.06]",
        }}
      >
        <ModalContent>
          {(close) => (
            <>
              <ModalHeader className="flex flex-col gap-2 pb-4">
                <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                  {isEdit ? "Edit cluster" : "New cluster"}
                </span>
                <span className="text-xl font-semibold tracking-tight leading-tight font-mono">
                  {isEdit ? cluster!.name : "Add a cluster"}
                </span>
                {isEdit && cluster && (
                  <div className="pt-0.5">
                    <UuidChip value={cluster.id} truncate={false} />
                  </div>
                )}
              </ModalHeader>

              <ModalBody className="py-5">
                <form
                  id="cluster-form"
                  onSubmit={handleSubmit((values) => mutation.mutate(values))}
                  className="space-y-5"
                >
                  <div>
                    <label htmlFor="cluster-name" className={fieldLabel}>
                      Name
                    </label>
                    <Controller
                      control={control}
                      name="name"
                      rules={{
                        required: "Name is required",
                        maxLength: { value: 120, message: "Max 120 characters" },
                      }}
                      render={({ field }) => (
                        <Input
                          {...field}
                          id="cluster-name"
                          aria-label="Name"
                          variant="bordered"
                          radius="md"
                          isInvalid={!!errors.name}
                          errorMessage={errors.name?.message}
                          classNames={inputClassNames}
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck={false}
                        />
                      )}
                    />
                  </div>

                  <div>
                    <label htmlFor="cluster-description" className={fieldLabel}>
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
                          id="cluster-description"
                          aria-label="Description"
                          minRows={2}
                          variant="bordered"
                          radius="md"
                          classNames={inputClassNames}
                        />
                      )}
                    />
                  </div>

                  {/* Host members (multi-select). Hosts are filtered to the
                      user's own scope by the API; we list them all here so
                      the user can move a host from another cluster into
                      this one in a single Save. */}
                  <div>
                    <label htmlFor="cluster-hosts" className={fieldLabel}>
                      Host members{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="host_ids"
                      render={({ field }) => (
                        <Select
                          id="cluster-hosts"
                          aria-label="Host members"
                          placeholder={
                            sortedHosts.length === 0
                              ? "No hosts yet"
                              : "Select hosts to include in this cluster"
                          }
                          selectionMode="multiple"
                          selectedKeys={new Set(field.value)}
                          onSelectionChange={(keys) => {
                            field.onChange(
                              Array.from(keys).map((k) => String(k))
                            );
                          }}
                          variant="bordered"
                          radius="md"
                          isDisabled={sortedHosts.length === 0}
                          classNames={selectClassNames}
                          renderValue={(items) => (
                            <span className="text-sm">
                              {items.length === 0
                                ? null
                                : items.length === 1
                                  ? sortedHosts.find(
                                      (h) => h.id === items[0].key
                                    )?.hostname ?? items[0].textValue
                                  : `${items.length} hosts`}
                            </span>
                          )}
                        >
                          {sortedHosts.map((h) => (
                            <SelectItem
                              key={h.id}
                              textValue={h.hostname}
                              description={
                                h.cluster_id && h.cluster_id !== cluster?.id
                                  ? "Currently in another cluster — will be moved"
                                  : undefined
                              }
                            >
                              {h.hostname}
                            </SelectItem>
                          ))}
                        </Select>
                      )}
                    />
                  </div>

                  {/* VIP members (multi-select) */}
                  <div>
                    <label htmlFor="cluster-vips" className={fieldLabel}>
                      VIP members{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="vip_ids"
                      render={({ field }) => (
                        <Select
                          id="cluster-vips"
                          aria-label="VIP members"
                          placeholder={
                            sortedVips.length === 0
                              ? "No VIPs yet"
                              : "Select VIPs to include in this cluster"
                          }
                          selectionMode="multiple"
                          selectedKeys={new Set(field.value)}
                          onSelectionChange={(keys) => {
                            field.onChange(
                              Array.from(keys).map((k) => String(k))
                            );
                          }}
                          variant="bordered"
                          radius="md"
                          isDisabled={sortedVips.length === 0}
                          classNames={selectClassNames}
                          renderValue={(items) => (
                            <span className="text-sm">
                              {items.length === 0
                                ? null
                                : items.length === 1
                                  ? sortedVips.find(
                                      (v) => v.id === items[0].key
                                    )?.hostname ?? items[0].textValue
                                  : `${items.length} VIPs`}
                            </span>
                          )}
                        >
                          {sortedVips.map((v) => (
                            <SelectItem
                              key={v.id}
                              textValue={v.hostname}
                              description={
                                v.cluster_id && v.cluster_id !== cluster?.id
                                  ? "Currently in another cluster — will be moved"
                                  : undefined
                              }
                            >
                              {v.hostname}
                            </SelectItem>
                          ))}
                        </Select>
                      )}
                    />
                  </div>

                  {mutation.isError && (
                    <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                      {formatApiError(mutation.error)}
                    </div>
                  )}

                  {isEdit && cluster && (
                    <div className="pt-4 mt-1 border-t border-foreground/[0.05] grid grid-cols-2 gap-4">
                      <Tooltip
                        content={format(new Date(cluster.created_at), "PPpp")}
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
                          <span className="text-sm text-default-300 leading-tight">
                            {formatDistanceToNow(new Date(cluster.created_at), {
                              addSuffix: true,
                            })}
                          </span>
                        </div>
                      </Tooltip>
                      <Tooltip
                        content={format(new Date(cluster.updated_at), "PPpp")}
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
                          <span className="text-sm text-default-300 leading-tight">
                            {formatDistanceToNow(new Date(cluster.updated_at), {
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
                    <Button
                      type="button"
                      variant="light"
                      color="danger"
                      className="!rounded-2xl"
                      startContent={<Trash2 size={14} />}
                      isLoading={deleteMutation.isPending}
                      onPress={() => setConfirmDeleteOpen(true)}
                    >
                      Delete
                    </Button>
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
                  <Button
                    type="submit"
                    form="cluster-form"
                    color="primary"
                    className="!rounded-2xl shadow-glow-sm font-medium"
                    isLoading={isSubmitting || mutation.isPending}
                  >
                    {isEdit ? "Save changes" : "Create cluster"}
                  </Button>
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
        title={
          cluster ? `Delete cluster "${cluster.name}"?` : "Delete cluster?"
        }
        description={
          <>
            The cluster itself will be removed. Its host and VIP{" "}
            <span className="text-foreground font-medium">members are kept</span>
            ; they just lose their cluster reference.
          </>
        }
        confirmLabel="Delete cluster"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </>
  );
}
