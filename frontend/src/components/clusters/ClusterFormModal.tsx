import { Boxes, Server } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { useForm, useWatch, Controller } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import {
  Choice,
  Cluster,
  ClusterUpdate,
  Host,
  Network,
  Site,
  Vip,
} from "@/api/schemas";
import { createCluster, updateCluster } from "@/api/endpoints/clusters";
import { getHost, listClusterHosts, updateHost } from "@/api/endpoints/hosts";
import { clusterNodes } from "@/lib/placement";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { locale } from "@/i18n";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";
import { useChoices } from "@/components/common/useChoices";
import { Button } from "@/components/ui/Button";
import { TextAreaInput, TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";

interface ClusterFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  cluster?: Cluster | null;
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

const emptyForm = (): FormValues => ({
  name: "",
  description: "",
  host_ids: [],
  vip_ids: [],
});

const NO_HOSTS: Host[] = [];

const fromCluster = (
  c: Cluster,
  members: Host[],
  vips: Vip[]
): FormValues => ({
  name: c.name,
  description: c.description ?? "",
  host_ids: members.map((h) => h.id),
  vip_ids: vips.filter((v) => v.cluster_id === c.id).map((v) => v.id),
});

function buildPayload(values: FormValues) {
  return {
    name: values.name.trim(),
    description: values.description.trim() || null,
    // We always send the lists so the backend treats them as authoritative.
    // An empty list correctly translates to "no members".
    host_ids: values.host_ids,
    vip_ids: values.vip_ids,
  };
}

export function ClusterFormModal({
  isOpen,
  onClose,
  cluster,
  vips,
  onCreated,
}: ClusterFormModalProps) {
  const { t } = useTranslation(["clusters", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!cluster;

  const {
    control,
    handleSubmit,
    reset,
    // Read here so that it is tracked: `keepDirtyValues` below needs it too.
    formState: { errors, isSubmitting, dirtyFields },
  } = useForm<FormValues>({ defaultValues: emptyForm() });

  // A VM added to a cluster of physical machines is not made a member: it is
  // recorded as running on any of its nodes, the current one unknown unless it
  // was one of them (#133).
  const membersQ = useQuery({
    queryKey: ["hosts", { cluster: cluster?.id }],
    queryFn: () => listClusterHosts(cluster!.id),
    enabled: isOpen && isEdit,
    staleTime: 0,
  });
  const members = (isEdit && membersQ.data) || NO_HOSTS;
  const chosenIds = useWatch({ control, name: "host_ids" }) ?? [];
  const known = useMemo(
    () =>
      members.map((h): Choice => ({ kind: "host", id: h.id, name: h.hostname, type: h.kind, cluster_id: h.cluster_id ?? undefined, description: h.description ?? undefined })),
    [members],
  );
  const hosts = useChoices("host", {}, { value: chosenIds, known, enabled: isOpen });
  const physicalCluster = !!cluster && !!clusterNodes(cluster.id, members);
  const picked = (ids: string[], kind: string) => ids.flatMap((id) => hosts.get(id) ?? []).filter((h) => h.type === kind);
  const nodesIn = (ids: string[]) => picked(ids, "physical").map((h) => h.id);
  const placed = (ids: string[]) =>
    physicalCluster && nodesIn(ids).length > 0 ? picked(ids, "virtual").filter((h) => h.cluster_id !== cluster!.id) : [];
  const placedNames = placed(chosenIds).map((h) => h.name);

  // Sorted for the multi-select: a long list is easier to scan.
  const sortedVips = useMemo(
    () =>
      // one held by routers (#664) can't join a cluster: 409
      vips.filter((v) => !v.appliance_ids.length).sort((a, b) =>
        a.hostname.localeCompare(b.hostname, locale(), {
          sensitivity: "base",
        })
      ),
    [vips]
  );

  // Seeded when the form opens. A refetch while it is open (#551) only brings
  // the fields nobody touched up to date — the members, when they and
  // the VIPs land after the opening — never what was typed.
  const seeded = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen) {
      seeded.current = null;
      return;
    }
    const target = cluster?.id ?? "new";
    const again = seeded.current === target;
    seeded.current = target;
    reset(cluster ? fromCluster(cluster, members, vips) : emptyForm(), again ? { keepDirtyValues: true } : undefined);
  }, [isOpen, cluster, members, vips, reset]);

  const mutation = useMutation({
    meta: { conflict: t("form.conflict") },
    mutationFn: async (values: FormValues) => {
      const vms = placed(values.host_ids);
      const payload: ClusterUpdate & { name: string } = buildPayload({ ...values, host_ids: values.host_ids.filter((id) => !vms.some((v) => v.id === id)) });
      if (!isEdit) return createCluster(payload);
      // Members nobody touched are left alone: what is shown may be older than
      // what is recorded, or may never have come.
      if (!membersQ.data || !dirtyFields.host_ids) delete payload.host_ids;
      const saved = await updateCluster(cluster!.id, payload);
      const nodes = nodesIn(values.host_ids);
      for (const { id } of vms) {
        const vm = await getHost(id);
        const primary = vm.parent_host_id && nodes.includes(vm.parent_host_id) ? vm.parent_host_id : null;
        await updateHost(vm.id, { parent_host_ids: nodes, parent_host_id: primary });
      }
      return saved;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["clusters"] });
      if (!isEdit) onCreated?.(data);
      // Membership sync changed host.cluster_id / vip.cluster_id, so
      // hosts and vips lists must be refetched too.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      queryClient.invalidateQueries({ queryKey: ["interface-bridges"] });
      queryClient.invalidateQueries({ queryKey: ["vips"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // The site overview lists its clusters (name, members) and their VIPs count in the allocation.
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      onClose();
    },
  });

  // What a VIP's row says: its network and site.
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
  });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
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
  const otherClusterLabel = (clusterId: string | null | undefined): string =>
    clusterId && clusterId !== cluster?.id
      ? t("form.otherCluster")
      : "";

  const hostSearchText = (h: Choice) => [h.name, h.description, h.type, h.address, h.subnet, h.site, otherClusterLabel(h.cluster_id)].filter(Boolean).join(" ");

  const vipSearchText = (v: Vip) => {
    const net = networkById.get(v.network_id);
    const site = net?.site_id ? siteById.get(net.site_id) : undefined;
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
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="md"
    >
      {(close) => (
        <>
          <ModalHeader
            icon={Boxes}
            title={isEdit ? t("form.editTitle") : t("form.newTitle")}
            context={
              isEdit ? (
                <span className="font-mono">{cluster!.name}</span>
              ) : (
                t("form.newContext")
              )
            }
          />

          <ModalBody className="gap-5 py-5">
            <form
              id="cluster-form"
              onSubmit={handleSubmit((values) => mutation.mutate(values))}
              className="flex flex-col gap-5"
            >
              <div>
                <label htmlFor="cluster-name" className={fieldLabel}>
                  {t("common:fields.name")}
                </label>
                <Controller
                  control={control}
                  name="name"
                  rules={{
                    required: t("form.nameRequired"),
                    maxLength: { value: 120, message: t("form.nameMax", { max: 120 }) },
                  }}
                  render={({ field }) => (
                    <TextInput
                      {...field}
                      id="cluster-name"
                      aria-label={t("common:fields.name")}
                      isRequired
                      isInvalid={!!errors.name}
                      errorMessage={errors.name?.message}
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck="false"
                    />
                  )}
                />
              </div>

              <div>
                <label htmlFor="cluster-description" className={fieldLabel}>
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
                      id="cluster-description"
                      aria-label={t("common:fields.description")}
                      minRows={2}
                    />
                  )}
                />
              </div>

              <ModalSection icon={Server} title={t("form.members")}>
                {/* Host members (multi-select). Hosts are filtered to the
                    user's own scope by the API; we list them all here so
                    the user can move a host from another cluster into
                    this one in a single Save. */}
                <div>
                  <label htmlFor="cluster-hosts" className={fieldLabel}>
                    {t("form.hostMembers")}{" "}
                    <span className={fieldLabelSuffix}>
                    {t("form.optional")}
                    </span>
                  </label>
                  <Controller
                    control={control}
                    name="host_ids"
                    render={({ field }) => (
                      <EntityMultiPicker<Choice>
                        id="cluster-hosts"
                        ariaLabel={t("form.hostMembers")}
                        items={hosts.items}
                        remote={hosts.remote}
                        isDisabled={isEdit && !membersQ.data}
                        selectedIds={field.value}
                        onChange={field.onChange}
                        getKey={(h) => h.id}
                        searchText={hostSearchText}
                        getTitle={(h) => h.name}
                        getDescription={(h) => {
                          const movingNote = otherClusterLabel(h.cluster_id);
                          const parts = [h.address, h.subnet, h.site].filter(Boolean) as string[];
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
                        renderChip={(h) => h.name}
                        placeholder={t("form.addHost")}
                        emptyPlaceholder={t("form.noHosts")}
                      />
                    )}
                  />
                  {placedNames.length > 0 && (
                    <p className="text-[11px] text-default-500 mt-1.5 pl-1">
                      {t("form.placedOnNodes", { names: new Intl.ListFormat(locale(), { type: "conjunction" }).format(placedNames) })}
                    </p>
                  )}
                </div>

                {/* VIP members (multi-select) */}
                <div>
                  <label htmlFor="cluster-vips" className={fieldLabel}>
                    {t("form.vipMembers")}{" "}
                    <span className={fieldLabelSuffix}>
                    {t("form.optional")}
                    </span>
                  </label>
                  <Controller
                    control={control}
                    name="vip_ids"
                    render={({ field }) => (
                      <EntityMultiPicker<Vip>
                        id="cluster-vips"
                        ariaLabel={t("form.vipMembers")}
                        items={sortedVips}
                        selectedIds={field.value}
                        onChange={field.onChange}
                        getKey={(v) => v.id}
                        searchText={vipSearchText}
                        getTitle={(v) => v.hostname}
                        getDescription={(v) => {
                          const net = networkById.get(v.network_id);
                          const site = net?.site_id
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
                        chipTone={() => "vip"}
                        placeholder={t("form.addVip")}
                        emptyPlaceholder={t("form.noVips")}
                      />
                    )}
                  />
                </div>
              </ModalSection>

            </form>
          </ModalBody>

          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            <ReadOnlyTooltip show={!canWrite}>
              <Button
                type="submit"
                form="cluster-form"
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
