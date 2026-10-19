import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch, Controller } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Cluster, Network, Vip, VipCreate } from "@/api/schemas";
import { createVip, updateVip } from "@/api/endpoints/vips";
import { listSites } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import { formatApiError } from "@/api/client";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { TextAreaInput, TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalError,
  ModalFooter,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";
import { networkDetail, networkSearchText, networkLabel, networkOrder } from "@/lib/networks";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { NetworkFormModal } from "@/components/networks/NetworkFormModal";
import { IpHint } from "@/components/networks/IpHint";
import { ClusterFormModal } from "@/components/clusters/ClusterFormModal";
import { ipInCidr, looksLikeIp } from "@/lib/ip";

interface VipFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  vip?: Vip | null;
  networks: Network[];
  clusters: Cluster[];
  /** Create mode only: the site the page is filtered to. Its networks lead
   *  the network picker (#191). */
  preferredSiteId?: string | null;
  /** Fired with the freshly created VIP after a successful CREATE only. */
  onCreated?: (vip: Vip) => void;
}

interface FormValues {
  hostname: string;
  description: string;
  ip: string;
  mac: string;
  network_id: string;
  cluster_id: string; // "" = no cluster
}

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

export function VipFormModal({
  isOpen,
  onClose,
  vip,
  networks,
  clusters,
  preferredSiteId = null,
  onCreated,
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
  const networkIdWatch = useWatch({ control, name: "network_id" }) ?? "";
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
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ["vips"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // VIP addresses count in the site overview's network allocation.
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      if (!isEdit) onCreated?.(saved);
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
        size="xl"
      >
        {(close) => (
          <>
            <ModalHeader
              title={isEdit ? "Edit VIP" : "New VIP"}
              context={
                isEdit ? (
                  <>
                    <span className="font-mono">{vip!.hostname}</span> ·{" "}
                    <span className="font-mono text-[var(--color-vip)]">{vip!.ip}</span>
                  </>
                ) : (
                  "A floating address on one network"
                )
              }
            />

            <ModalBody className="gap-5 py-5">
              <form
                id="vip-form"
                onSubmit={handleSubmit((values) => mutation.mutate(values))}
                className="flex flex-col gap-5"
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
                      <TextInput
                        {...field}
                        id="vip-hostname"
                        aria-label="Hostname"
                        isRequired
                        isInvalid={!!errors.hostname}
                        errorMessage={errors.hostname?.message}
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
                        id="vip-description"
                        aria-label="Description"
                        minRows={2}
                      />
                    )}
                  />
                </div>

                <ModalSection title="Address">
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
                          getLabel={networkLabel}
                          inputClassName="font-mono"
                          sortBy={networkOrder(isEdit ? null : preferredSiteId)}
                          getTitle={(n) => (
                            <span className="font-mono">{n.subnet}</span>
                          )}
                          getDescription={(n) => networkDetail(n, siteNameById.get(n.site_id))}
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
                          <TextInput
                            {...field}
                            id="vip-ip"
                            aria-label="IP address"
                            isRequired
                            isInvalid={!!errors.ip}
                            errorMessage={errors.ip?.message}
                            inputClassName="font-mono"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
                          />
                        )}
                      />
                      {!errors.ip && (
                        <IpHint
                          ip={ipWatch}
                          network={allNetworks.find((n) => n.id === networkIdWatch)}
                          role="vip"
                          self={{ vipId: vip?.id }}
                        />
                      )}
                    </div>
                    <div>
                      <label htmlFor="vip-mac" className={fieldLabel}>
                        MAC{" "}
                        <span className={fieldLabelSuffix}>
                          (optional)
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="mac"
                        render={({ field }) => (
                          <TextInput
                            {...field}
                            id="vip-mac"
                            aria-label="MAC address"
                            isInvalid={!!errors.mac}
                            errorMessage={errors.mac?.message}
                            inputClassName="font-mono"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
                          />
                        )}
                      />
                    </div>
                  </div>
                </ModalSection>

                {/* Cluster (optional) */}
                <div>
                  <label htmlFor="vip-cluster" className={fieldLabel}>
                    Cluster{" "}
                    <span className={fieldLabelSuffix}>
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

                <ModalError>{mutation.isError && formatApiError(mutation.error)}</ModalError>
              </form>
            </ModalBody>

            <ModalFooter>
              <Button variant="outline" onPress={close}>
                Cancel
              </Button>
              <ReadOnlyTooltip show={!canWrite}>
                <Button
                  type="submit"
                  form="vip-form"
                  variant="primary"
                  isLoading={isSubmitting || mutation.isPending}
                  isDisabled={!canWrite}
                >
                  {isEdit ? "Save changes" : "Create VIP"}
                </Button>
              </ReadOnlyTooltip>
            </ModalFooter>
          </>
        )}
      </Modal>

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
