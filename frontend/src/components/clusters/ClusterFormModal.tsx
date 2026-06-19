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
import { useForm, Controller } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import {
  Cluster,
  ClusterCreate,
  Host,
  Interface,
  Network,
  Site,
  Vip,
} from "@/api/schemas";
import {
  createCluster,
  updateCluster,
  deleteCluster,
} from "@/api/endpoints/clusters";
import { listInterfaces } from "@/api/endpoints/interfaces";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { UuidChip } from "@/components/common/UuidChip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";

interface ClusterFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  cluster?: Cluster | null;
  hosts: Host[];
  vips: Vip[];
  /** Fired with the freshly created cluster after a successful CREATE only. */
  onCreated?: (cluster: Cluster) => void;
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
  onCreated,
}: ClusterFormModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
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
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["clusters"] });
      if (!isEdit) onCreated?.(data);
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

  // Sites + networks + interfaces are needed to enrich BOTH host and
  // VIP rows with their network/site context. Cached app-wide via
  // React Query, so this is free when the user has already visited
  // other pages.
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
  });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
  });
  const interfacesQuery = useQuery({
    queryKey: ["interfaces"],
    queryFn: listInterfaces,
  });
  const siteById = useMemo(() => {
    const m = new Map<string, Site>();
    for (const s of sitesQuery.data ?? []) m.set(s.id, s);
    return m;
  }, [sitesQuery.data]);
  const networkById = useMemo(() => {
    const m = new Map<string, Network>();
    for (const n of networksQuery.data ?? []) m.set(n.id, n);
    return m;
  }, [networksQuery.data]);
  // host_id -> the host's interfaces, in creation order. We pick the
  // first one as "primary" when enriching the host row description so
  // that the layout mirrors the VIP picker (which shows IP · subnet ·
  // site).
  const interfacesByHost = useMemo(() => {
    const m = new Map<string, Interface[]>();
    for (const i of interfacesQuery.data ?? []) {
      let arr = m.get(i.host_id);
      if (!arr) {
        arr = [];
        m.set(i.host_id, arr);
      }
      arr.push(i);
    }
    return m;
  }, [interfacesQuery.data]);

  const otherClusterLabel = (clusterId: string | null | undefined): string =>
    clusterId && clusterId !== cluster?.id
      ? "in another cluster — will be moved"
      : "";

  // Resolve the host's primary interface (the first one we know of).
  // Used both for searching and to enrich the dropdown row so it has
  // a description as informative as the VIP one — without that, hosts
  // with kind="physical" got a single-word sub-line which HeroUI
  // rendered with very tight density and the rows looked glued
  // together.
  const primaryInterfaceContext = (h: Host) => {
    const ifaces = interfacesByHost.get(h.id) ?? [];
    const iface = ifaces[0];
    if (!iface) return { ip: null, subnet: null, siteName: null };
    const net = iface.network_id
      ? networkById.get(iface.network_id)
      : undefined;
    const site = net ? siteById.get(net.site_id) : undefined;
    return {
      ip: iface.ip,
      subnet: net?.subnet ?? null,
      siteName: site?.name ?? null,
    };
  };

  const hostSearchText = (h: Host) => {
    const ctx = primaryInterfaceContext(h);
    return [
      h.hostname,
      h.description ?? "",
      h.kind,
      ctx.ip ?? "",
      ctx.subnet ?? "",
      ctx.siteName ?? "",
      otherClusterLabel(h.cluster_id),
    ]
      .filter(Boolean)
      .join(" ");
  };

  const vipSearchText = (v: Vip) => {
    const net = networkById.get(v.network_id);
    const site = net ? siteById.get(net.site_id) : undefined;
    return [
      v.hostname,
      v.ip,
      net?.subnet ?? "",
      site?.name ?? "",
      otherClusterLabel(v.cluster_id),
    ]
      .filter(Boolean)
      .join(" ");
  };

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
                      // Host picker — this is a 1:1 copy of the VIP picker
                      // below, with `Vip` → `Host` and the data accessors
                      // rewritten to go through the host's primary
                      // interface (since a Host doesn't carry IP/network
                      // directly). Description shape is IDENTICAL to the
                      // VIP picker:  IP · subnet · site (+ moving warning).
                      render={({ field }) => (
                        <EntityMultiPicker<Host>
                          id="cluster-hosts"
                          ariaLabel="Host members"
                          items={sortedHosts}
                          selectedIds={field.value}
                          onChange={field.onChange}
                          getKey={(h) => h.id}
                          searchText={hostSearchText}
                          getTitle={(h) => h.hostname}
                          getDescription={(h) => {
                            const ctx = primaryInterfaceContext(h);
                            const movingNote = otherClusterLabel(h.cluster_id);
                            const parts = [
                              ctx.ip,
                              ctx.subnet ?? null,
                              ctx.siteName ?? null,
                            ].filter(Boolean) as string[];
                            const main =
                              parts.length > 0 ? parts.join("  ·  ") : "";
                            if (!main && !movingNote) return undefined;
                            return (
                              <>
                                {main && <span>{main}</span>}
                                {main && movingNote && (
                                  <span className="text-default-500">
                                    {"  ·  "}
                                  </span>
                                )}
                                {movingNote && (
                                  <span className="text-warning">
                                    {movingNote}
                                  </span>
                                )}
                              </>
                            );
                          }}
                          renderChip={(h) => h.hostname}
                          placeholder="Add a host…"
                          emptyPlaceholder="No hosts yet"
                        />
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
                        <EntityMultiPicker<Vip>
                          id="cluster-vips"
                          ariaLabel="VIP members"
                          items={sortedVips}
                          selectedIds={field.value}
                          onChange={field.onChange}
                          getKey={(v) => v.id}
                          searchText={vipSearchText}
                          getTitle={(v) => v.hostname}
                          getDescription={(v) => {
                            const net = networkById.get(v.network_id);
                            const site = net
                              ? siteById.get(net.site_id)
                              : undefined;
                            const movingNote = otherClusterLabel(v.cluster_id);
                            const parts = [
                              v.ip,
                              net?.subnet ?? null,
                              site?.name ?? null,
                            ].filter(Boolean) as string[];
                            const main =
                              parts.length > 0 ? parts.join("  ·  ") : "";
                            if (!main && !movingNote) return undefined;
                            return (
                              <>
                                {main && <span>{main}</span>}
                                {main && movingNote && (
                                  <span className="text-default-500">
                                    {"  ·  "}
                                  </span>
                                )}
                                {movingNote && (
                                  <span className="text-warning">
                                    {movingNote}
                                  </span>
                                )}
                              </>
                            );
                          }}
                          renderChip={(v) => v.hostname}
                          placeholder="Add a VIP…"
                          emptyPlaceholder="No VIPs yet"
                        />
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
                          <span className="text-sm text-default-500 leading-tight">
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
                          <span className="text-sm text-default-500 leading-tight">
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
                      form="cluster-form"
                      color="primary"
                      className="!rounded-2xl shadow-glow-sm font-medium"
                      isLoading={isSubmitting || mutation.isPending}
                      isDisabled={!canWrite}
                    >
                      {isEdit ? "Save changes" : "Create cluster"}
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
