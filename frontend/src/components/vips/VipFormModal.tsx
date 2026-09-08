import { useEffect, useMemo, useState } from "react";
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
import { useForm, useWatch, Controller } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import { Cluster, Network, Vip, VipCreate } from "@/api/schemas";
import { createVip, updateVip, deleteVip } from "@/api/endpoints/vips";
import { listSites } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { UuidChip } from "@/components/common/UuidChip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { networkSearchText } from "@/lib/networks";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { NetworkFormModal } from "@/components/networks/NetworkFormModal";
import { ClusterFormModal } from "@/components/clusters/ClusterFormModal";
import { ipInCidr, looksLikeIp } from "@/lib/ip";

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
  const { canWrite } = useTenant();
  const isEdit = !!vip;

  const {
    control,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ defaultValues: emptyForm(), mode: "onChange" });

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  // Inline-created networks/clusters merged into the picker lists so a freshly
  // created entity is selectable immediately (before the refetch lands).
  const [networkModalOpen, setNetworkModalOpen] = useState(false);
  const [clusterModalOpen, setClusterModalOpen] = useState(false);
  const [localNetworks, setLocalNetworks] = useState<Network[]>([]);
  const [localClusters, setLocalClusters] = useState<Cluster[]>([]);
  const allNetworks = useMemo(() => {
    const byId = new Map(networks.map((n) => [n.id, n]));
    for (const n of localNetworks) if (!byId.has(n.id)) byId.set(n.id, n);
    return Array.from(byId.values());
  }, [networks, localNetworks]);
  const allClusters = useMemo(() => {
    const byId = new Map(clusters.map((c) => [c.id, c]));
    for (const c of localClusters) if (!byId.has(c.id)) byId.set(c.id, c);
    return Array.from(byId.values());
  }, [clusters, localClusters]);

  // Live-read the IP field so the network selector can narrow itself
  // to the subnets that actually contain the IP the user is typing.
  // `useWatch` triggers a re-render on every keystroke in the IP
  // input but only this component cares — the rest of the form is
  // unaffected.
  const ipWatch = useWatch({ control, name: "ip" }) ?? "";
  const { networkItems, ipOutsideAllNetworks } = useMemo(() => {
    if (!looksLikeIp(ipWatch)) {
      return { networkItems: allNetworks, ipOutsideAllNetworks: false };
    }
    const subset = allNetworks.filter((n) => ipInCidr(ipWatch, n.subnet));
    // No-match → keep the full list so the user can still pick a
    // network (their IP might be the typo, not the subnet). The
    // warning hint below the selector tells them why.
    if (subset.length === 0) {
      return { networkItems: allNetworks, ipOutsideAllNetworks: true };
    }
    return { networkItems: subset, ipOutsideAllNetworks: false };
  }, [ipWatch, allNetworks]);

  useEffect(() => {
    if (isOpen) {
      reset(vip ? fromVip(vip) : emptyForm());
      setConfirmDeleteOpen(false);
      setNetworkModalOpen(false);
      setClusterModalOpen(false);
      setLocalNetworks([]);
      setLocalClusters([]);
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

  // Sites lookup — used to enrich each network row with the site name
  // in the dropdown. Cached across the app via React Query.
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
  });
  // Needed only to feed the inline "create network" sub-modal.
  const wifisQuery = useQuery({
    queryKey: ["wifis"],
    queryFn: listWifis,
    enabled: isOpen,
  });
  const siteNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of sitesQuery.data ?? []) m.set(s.id, s.name);
    return m;
  }, [sitesQuery.data]);

  const searchNetwork = (n: Network) =>
    networkSearchText(n, siteNameById.get(n.site_id));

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
                        <EntityAutocomplete<Network>
                          id="vip-network"
                          ariaLabel="Network"
                          isRequired
                          items={networkItems}
                          value={field.value}
                          onChange={(id) => field.onChange(id ?? "")}
                          onCreateNew={
                            canWrite ? () => setNetworkModalOpen(true) : undefined
                          }
                          createLabel="Create new network"
                          getKey={(n) => n.id}
                          searchText={searchNetwork}
                          sortBy={(a, b) =>
                            a.subnet.localeCompare(b.subnet, undefined, {
                              numeric: true,
                            })
                          }
                          getTitle={(n) => (
                            <span className="font-mono">{n.subnet}</span>
                          )}
                          getDescription={(n) => {
                            const siteName = siteNameById.get(n.site_id);
                            const parts = [
                              siteName,
                              n.vlan != null ? `VLAN ${n.vlan}` : null,
                            ].filter(Boolean) as string[];
                            return parts.length > 0
                              ? parts.join("  ·  ")
                              : undefined;
                          }}
                          placeholder="Select a network"
                          emptyPlaceholder="No networks yet — create one first"
                          isInvalid={!!errors.network_id}
                          errorMessage={errors.network_id?.message}
                        />
                      )}
                    />
                    {ipOutsideAllNetworks && (
                      <p className="text-xs text-warning mt-1 pl-1">
                        The IP doesn't fit inside any existing network.
                      </p>
                    )}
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
                            isRequired
                            isInvalid={!!errors.ip}
                            errorMessage={errors.ip?.message}
                            classNames={inputClassNames}
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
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
                            spellCheck="false"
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
                        <EntityAutocomplete<Cluster>
                          id="vip-cluster"
                          ariaLabel="Cluster"
                          items={allClusters}
                          value={field.value}
                          onChange={(id) => field.onChange(id ?? "")}
                          onCreateNew={
                            canWrite ? () => setClusterModalOpen(true) : undefined
                          }
                          createLabel="Create new cluster"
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
                          <span className="text-sm text-default-500 leading-tight">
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
                          <span className="text-sm text-default-500 leading-tight">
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
                      form="vip-form"
                      color="primary"
                      className="!rounded-2xl shadow-glow-sm font-medium"
                      isLoading={isSubmitting || mutation.isPending}
                      isDisabled={!canWrite}
                    >
                      {isEdit ? "Save changes" : "Create VIP"}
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
        title={vip ? `Delete VIP "${vip.hostname}"?` : "Delete VIP?"}
        description="This will permanently remove the VIP record. The IP becomes free again in its network."
        confirmLabel="Delete VIP"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />

      <NetworkFormModal
        isOpen={networkModalOpen}
        onClose={() => setNetworkModalOpen(false)}
        sites={sitesQuery.data ?? []}
        wifis={wifisQuery.data ?? []}
        onCreated={(createdNetwork) => {
          queryClient.invalidateQueries({ queryKey: ["networks"] });
          setLocalNetworks((prev) => [...prev, createdNetwork]);
          setValue("network_id", createdNetwork.id, {
            shouldValidate: true,
            shouldDirty: true,
          });
          setNetworkModalOpen(false);
        }}
      />

      <ClusterFormModal
        isOpen={clusterModalOpen}
        onClose={() => setClusterModalOpen(false)}
        hosts={[]}
        vips={[]}
        onCreated={(createdCluster) => {
          queryClient.invalidateQueries({ queryKey: ["clusters"] });
          setLocalClusters((prev) => [...prev, createdCluster]);
          setValue("cluster_id", createdCluster.id, { shouldDirty: true });
          setClusterModalOpen(false);
        }}
      />
    </>
  );
}
