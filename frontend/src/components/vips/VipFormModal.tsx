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
  Textarea,
  Tooltip,
} from "@heroui/react";
import { useForm, Controller } from "react-hook-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import { Cluster, Network, Vip, VipCreate } from "@/api/schemas";
import { createVip, updateVip, deleteVip } from "@/api/endpoints/vips";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { UuidChip } from "@/components/common/UuidChip";

interface VipFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  vip?: Vip | null;
  networks: Network[];
  clusters: Cluster[];
}

interface FormValues {
  hostname: string;
  description: string;
  ip: string;
  mac: string;
  network_id: string;
  cluster_id: string; // "" = no cluster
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
  hostname: "",
  description: "",
  ip: "",
  mac: "",
  network_id: "",
  cluster_id: "",
});

const fromVip = (v: Vip): FormValues => ({
  hostname: v.hostname,
  description: v.description ?? "",
  ip: v.ip,
  mac: v.mac ?? "",
  network_id: v.network_id,
  cluster_id: v.cluster_id ?? "",
});

function buildPayload(values: FormValues): VipCreate {
  return {
    hostname: values.hostname.trim(),
    description: values.description.trim() || null,
    ip: values.ip.trim(),
    mac: values.mac.trim() || null,
    network_id: values.network_id,
    cluster_id: values.cluster_id || null,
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
  if (err instanceof ApiError && err.status === 409) {
    // Cross-table IP collision OR hostname uniqueness — backend message is
    // already friendly.
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export function VipFormModal({
  isOpen,
  onClose,
  vip,
  networks,
  clusters,
}: VipFormModalProps) {
  const queryClient = useQueryClient();
  const isEdit = !!vip;

  const {
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ defaultValues: emptyForm() });

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  useEffect(() => {
    if (isOpen) {
      reset(vip ? fromVip(vip) : emptyForm());
      setConfirmDeleteOpen(false);
    }
  }, [isOpen, vip, reset]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const payload = buildPayload(values);
      return isEdit ? updateVip(vip!.id, payload) : createVip(payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["vips"] });
      onClose();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => deleteVip(vip!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["vips"] });
      setConfirmDeleteOpen(false);
      onClose();
    },
  });

  const sortedNetworks = [...networks].sort((a, b) =>
    a.subnet.localeCompare(b.subnet, undefined, { numeric: true })
  );

  return (
    <>
      <Modal
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        backdrop="blur"
        size="xl"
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
                  {isEdit ? "Edit VIP" : "New VIP"}
                </span>
                <span className="text-xl font-semibold tracking-tight leading-tight font-mono">
                  {isEdit ? vip!.hostname : "Add a virtual IP"}
                </span>
                {isEdit && vip && (
                  <div className="pt-0.5">
                    <UuidChip value={vip.id} truncate={false} />
                  </div>
                )}
              </ModalHeader>

              <ModalBody className="py-5">
                <form
                  id="vip-form"
                  onSubmit={handleSubmit((values) => mutation.mutate(values))}
                  className="space-y-5"
                >
                  {/* Hostname */}
                  <div>
                    <label htmlFor="vip-hostname" className={fieldLabel}>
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
                          id="vip-hostname"
                          aria-label="Hostname"
                          variant="bordered"
                          radius="md"
                          isInvalid={!!errors.hostname}
                          errorMessage={errors.hostname?.message}
                          classNames={inputClassNames}
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck={false}
                        />
                      )}
                    />
                  </div>

                  {/* Description */}
                  <div>
                    <label htmlFor="vip-description" className={fieldLabel}>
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
                          id="vip-description"
                          aria-label="Description"
                          minRows={2}
                          variant="bordered"
                          radius="md"
                          classNames={inputClassNames}
                        />
                      )}
                    />
                  </div>

                  {/* Network */}
                  <div>
                    <label htmlFor="vip-network" className={fieldLabel}>
                      Network
                    </label>
                    <Controller
                      control={control}
                      name="network_id"
                      rules={{ required: "Network is required" }}
                      render={({ field }) => (
                        <Select
                          id="vip-network"
                          aria-label="Network"
                          placeholder={
                            networks.length === 0
                              ? "No networks yet — create one first"
                              : "Select a network"
                          }
                          selectedKeys={field.value ? [field.value] : []}
                          onSelectionChange={(keys) => {
                            const k = Array.from(keys)[0];
                            field.onChange(k ? String(k) : "");
                          }}
                          variant="bordered"
                          radius="md"
                          isDisabled={networks.length === 0}
                          isInvalid={!!errors.network_id}
                          errorMessage={errors.network_id?.message}
                          classNames={selectClassNames}
                        >
                          {sortedNetworks.map((n) => (
                            <SelectItem
                              key={n.id}
                              textValue={n.subnet}
                              description={n.description ?? undefined}
                            >
                              <span className="font-mono">{n.subnet}</span>
                            </SelectItem>
                          ))}
                        </Select>
                      )}
                    />
                  </div>

                  {/* IP + MAC */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="vip-ip" className={fieldLabel}>
                        IP address
                      </label>
                      <Controller
                        control={control}
                        name="ip"
                        rules={{
                          required: "IP is required",
                          pattern: {
                            value: /^\d{1,3}(?:\.\d{1,3}){3}$/,
                            message: "Must be a valid IPv4",
                          },
                        }}
                        render={({ field }) => (
                          <Input
                            {...field}
                            id="vip-ip"
                            aria-label="IP address"
                            variant="bordered"
                            radius="md"
                            isInvalid={!!errors.ip}
                            errorMessage={errors.ip?.message}
                            classNames={inputClassNames}
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck={false}
                          />
                        )}
                      />
                    </div>
                    <div>
                      <label htmlFor="vip-mac" className={fieldLabel}>
                        MAC{" "}
                        <span className="text-default-500 normal-case tracking-normal">
                          (optional)
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="mac"
                        render={({ field }) => (
                          <Input
                            {...field}
                            id="vip-mac"
                            aria-label="MAC address"
                            variant="bordered"
                            radius="md"
                            isInvalid={!!errors.mac}
                            errorMessage={errors.mac?.message}
                            classNames={inputClassNames}
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck={false}
                          />
                        )}
                      />
                    </div>
                  </div>

                  {/* Cluster (optional) */}
                  <div>
                    <label htmlFor="vip-cluster" className={fieldLabel}>
                      Cluster{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="cluster_id"
                      render={({ field }) => (
                        <Select
                          id="vip-cluster"
                          aria-label="Cluster"
                          placeholder={
                            clusters.length === 0
                              ? "No clusters yet — create one first"
                              : "No cluster"
                          }
                          disallowEmptySelection={false}
                          selectedKeys={field.value ? [field.value] : []}
                          onSelectionChange={(keys) => {
                            const k = Array.from(keys)[0];
                            field.onChange(k ? String(k) : "");
                          }}
                          variant="bordered"
                          radius="md"
                          isDisabled={clusters.length === 0}
                          classNames={selectClassNames}
                        >
                          {[...clusters]
                            .sort((a, b) =>
                              a.name.localeCompare(b.name, undefined, {
                                sensitivity: "base",
                              })
                            )
                            .map((c) => (
                              <SelectItem key={c.id} textValue={c.name}>
                                {c.name}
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

                  {isEdit && vip && (
                    <div className="pt-4 mt-1 border-t border-foreground/[0.05] grid grid-cols-2 gap-4">
                      <Tooltip
                        content={format(new Date(vip.created_at), "PPpp")}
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
                            {formatDistanceToNow(new Date(vip.created_at), {
                              addSuffix: true,
                            })}
                          </span>
                        </div>
                      </Tooltip>
                      <Tooltip
                        content={format(new Date(vip.updated_at), "PPpp")}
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
                            {formatDistanceToNow(new Date(vip.updated_at), {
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
                    form="vip-form"
                    color="primary"
                    className="!rounded-2xl shadow-glow-sm font-medium"
                    isLoading={isSubmitting || mutation.isPending}
                  >
                    {isEdit ? "Save changes" : "Create VIP"}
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
        title={vip ? `Delete VIP "${vip.hostname}"?` : "Delete VIP?"}
        description="This will permanently remove the VIP record. The IP becomes free again in its network."
        confirmLabel="Delete VIP"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />
    </>
  );
}
