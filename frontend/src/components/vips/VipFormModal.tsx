import { Waypoints, Network as NetworkIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch, Controller } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { locale } from "@/i18n";
import { Cluster, Network, Vip, VipCreate } from "@/api/schemas";
import { listAppliancesWhere } from "@/api/endpoints/appliances";
import { createVip, listVips, updateVip } from "@/api/endpoints/vips";
import { PublicAddressesField, recordPublicAddresses, splitPublicAddresses, type PublicAddressesHandle } from "@/components/common/PublicAddressesField";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Segmented } from "@/components/common/Segmented";
import { useSiteAccess } from "@/auth/siteAccess";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { TextAreaInput, TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalColumns,
  ModalFooter,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";
import { isMeshNetwork, networkDetail, networkOrder, networkSearchText } from "@/lib/networks";
import { useNetworkPlace } from "@/lib/useNetworkPlace";
import { useSubnetLabel } from "@/lib/useSubnetLabel";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";
import { useSubnetCreate } from "@/components/networks/SubnetPicker";
import { IpHint } from "@/components/networks/IpHint";
import { ClusterFormModal } from "@/components/clusters/ClusterFormModal";
import { ipInCidr, looksLikeIp } from "@/lib/ip";
import { extraPublicAddresses, invalidatePublicAddresses } from "@/lib/publicAddresses";
import { knownGroups, routersOn, type VipRouter } from "@/lib/vips";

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
  /** A cluster or routers (#664), never both: only the one shown is saved. */
  heldBy: "cluster" | "routers";
  cluster_id: string; // "" = no cluster
  appliance_ids: string[];
}

interface SaveInput {
  values: FormValues;
  /** The routers that hold it; absent = left as they are. */
  routers?: string[];
  /** The VIP's public addresses; absent = left as they are. */
  list?: string[];
  /** Or each recorded on its own, at a site only the form could ask for. */
  record?: { siteId: string; addresses: string[] };
}

const emptyForm = (): FormValues => ({
  hostname: "",
  description: "",
  ip: "",
  mac: "",
  network_id: "",
  heldBy: "cluster",
  cluster_id: "",
  appliance_ids: [],
});

const fromVip = (v: Vip): FormValues => ({
  hostname: v.hostname,
  description: v.description ?? "",
  ip: v.ip,
  mac: v.mac ?? "",
  network_id: v.network_id,
  heldBy: v.appliance_ids.length ? "routers" : "cluster",
  cluster_id: v.cluster_id ?? "",
  appliance_ids: v.appliance_ids,
});

function buildPayload(values: FormValues): VipCreate {
  return {
    hostname: values.hostname.trim(),
    description: values.description.trim() || null,
    ip: values.ip.trim(),
    mac: values.mac.trim() || null,
    network_id: values.network_id,
    cluster_id: (values.heldBy === "cluster" && values.cluster_id) || null,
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
  const { t } = useTranslation(["vips", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const { canWriteAll } = useSiteAccess();
  const isEdit = !!vip;

  const {
    control,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ defaultValues: emptyForm(), mode: "onChange" });

  // Inline-created clusters merged into the picker lists so a freshly
  // created entity is selectable immediately (before the refetch lands).
  const [clusterModalOpen, setClusterModalOpen] = useState(false);
  const [localClusters, setLocalClusters] = useState<Cluster[]>([]);
  // A mesh VPN's range (#343) never carries a VIP (the API says 422): it is
  // not offered.
  const allNetworks = useMemo(() => networks.filter((n) => !isMeshNetwork(n)), [networks]);
  const placeOf = useNetworkPlace();
  const subnetLabel = useSubnetLabel();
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

  // The VIP's public addresses (#610): null until the user touches them, and
  // then the whole set goes with the VIP.
  const [publics, setPublics] = useState<string[] | null>(null);
  const [ownSite, setOwnSite] = useState("");
  const [siteMissing, setSiteMissing] = useState(false);
  const publicsRef = useRef<PublicAddressesHandle>(null);
  const network = allNetworks.find((n) => n.id === networkIdWatch);
  const create = useSubnetCreate({ siteId: network?.site_id ?? preferredSiteId, anySite: true });
  // The routers that can hold it: the ones with an address on its network.
  const appliancesQ = useQuery({
    queryKey: ["appliances", { routersOn: networkIdWatch }],
    queryFn: () => listAppliancesWhere({ kind: ["router"], network_id: networkIdWatch }),
    enabled: isOpen && !!networkIdWatch,
  });
  const vipsQ = useQuery({ queryKey: ["vips"], queryFn: listVips, enabled: isOpen });
  const heldBy = useWatch({ control, name: "heldBy" });
  const chosenRouters = useWatch({ control, name: "appliance_ids" });
  const candidates = useMemo(() => routersOn(network, appliancesQ.data ?? []), [network, appliancesQ.data]);
  const groups = useMemo(() => knownGroups(vipsQ.data ?? [], candidates, vip?.id), [vipsQ.data, candidates, vip?.id]);
  const togetherOn = (r: VipRouter) => groups.find((g) => g.routers.includes(r))?.vip.ip;
  const chosenOn = chosenRouters.filter((id) => candidates.some((c) => c.router.id === id));
  const shownPublics = publics ?? extraPublicAddresses(vip?.ip, vip?.public_addresses ?? []);
  // A network on no site can't say where they come in: the field asks.
  const askSite = !!network && !network.site_id;

  useEffect(() => {
    if (isOpen) {
      setPublics(null);
      setOwnSite("");
      setSiteMissing(false);
      reset(vip ? fromVip(vip) : emptyForm());
      setClusterModalOpen(false);
      setLocalClusters([]);
    }
  }, [isOpen, vip, reset]);

  const mutation = useMutation({
    mutationFn: async ({ values, routers, list, record }: SaveInput) => {
      const payload = { ...buildPayload(values), ...(routers && { appliance_ids: routers }), ...(list && { public_addresses: list }) };
      const saved = isEdit ? await updateVip(vip!.id, payload) : await createVip(payload);
      if (record) await recordPublicAddresses(queryClient, record.addresses, record.siteId, { vip_id: saved.id });
      return saved;
    },
    onSuccess: (saved) => {
      // VIP addresses count in the site overview's network allocation too.
      invalidatePublicAddresses(queryClient);
      if (!isEdit) onCreated?.(saved);
      onClose();
    },
  });

  const save = (values: FormValues) => {
    // What is still typed in the address field counts too.
    const typed = publicsRef.current?.commit();
    if (typed === null) return;
    // Only when changed: a write replaces the set. A router with no address on
    // the network chosen here is not shown, so it is not sent either.
    const held = values.heldBy === "cluster" ? [] : appliancesQ.data ? chosenOn : values.appliance_ids;
    const before = vip?.appliance_ids ?? [];
    const routers = held.length === before.length && held.every((id) => before.includes(id)) ? undefined : held;
    if (typed && askSite) {
      const { added, list } = splitPublicAddresses(typed, vip?.public_addresses ?? [], vip?.ip);
      if (added.length && !ownSite) return setSiteMissing(true);
      return mutation.mutate({ values, routers, list, record: added.length ? { siteId: ownSite, addresses: added } : undefined });
    }
    mutation.mutate({ values, routers, list: typed && (publics || typed !== shownPublics) ? typed : undefined });
  };

  const searchNetwork = (n: Network) =>
    networkSearchText(n, placeOf(n));
  return (
    <>
      <Modal
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        size="lg"
      >
        {(close) => (
          <>
            <ModalHeader
              icon={Waypoints}
              title={isEdit ? t("form.editTitle") : t("form.newTitle")}
              context={
                isEdit ? (
                  <>
                    <span className="font-mono">{vip!.hostname}</span> ·{" "}
                    <span className="font-mono text-[var(--color-vip)]">{vip!.ip}</span>
                  </>
                ) : (
                  t("form.newContext")
                )
              }
            />

            <ModalBody className="gap-5 py-5">
              <form
                id="vip-form"
                onSubmit={handleSubmit(save)}
                className="flex flex-col gap-5"
              >
                <ModalColumns at="sm">
                  <div className="flex min-w-0 flex-col gap-5">
                    {/* Hostname */}
                    <div>
                      <label htmlFor="vip-hostname" className={fieldLabel}>
                        {t("form.hostname")}
                      </label>
                      <Controller
                        control={control}
                        name="hostname"
                        rules={{
                          required: t("form.hostnameRequired"),
                          maxLength: { value: 64, message: t("form.maxLength", { max: 64 }) },
                        }}
                        render={({ field }) => (
                          <TextInput
                            {...field}
                            id="vip-hostname"
                            aria-label={t("form.hostname")}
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
                            id="vip-description"
                            aria-label={t("common:fields.description")}
                            minRows={2}
                          />
                        )}
                      />
                    </div>

                    {/* Who holds it (optional): a cluster or routers (#664) */}
                    <div className="flex flex-col gap-2">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className={`${fieldLabel} mb-0`}>
                          {t("detail.heldBy")}{" "}
                          <span className={fieldLabelSuffix}>
                            {t("form.optional")}
                          </span>
                        </span>
                        <Controller
                          control={control}
                          name="heldBy"
                          render={({ field }) => (
                            <Segmented
                              label={t("detail.heldBy")}
                              value={field.value}
                              onChange={field.onChange}
                              size="sm"
                              options={[
                                { id: "cluster", label: t("common:fields.cluster") },
                                { id: "routers", label: t("detail.routers") },
                              ]}
                            />
                          )}
                        />
                      </div>
                      {heldBy === "routers" ? (
                        <>
                          <EntityMultiPicker<VipRouter>
                            id="vip-routers"
                            ariaLabel={t("detail.routers")}
                            items={candidates}
                            selectedIds={chosenOn}
                            onChange={(ids) => setValue("appliance_ids", ids, { shouldDirty: true })}
                            getKey={(r) => r.router.id}
                            searchText={(r) => `${r.router.name} ${r.ip}`}
                            getTitle={(r) => r.router.name}
                            getDescription={(r) => {
                              const ip = togetherOn(r);
                              return ip ? `${r.ip} · ${t("form.togetherOn", { ip })}` : r.ip;
                            }}
                            renderChip={(r) => r.router.name}
                            chipTone={() => "appliance"}
                            sortBy={(a, b) => Number(!togetherOn(a)) - Number(!togetherOn(b))}
                            placeholder={t("form.addRouter")}
                            emptyPlaceholder={network ? t("form.noRouters") : t("form.networkFirst")}
                          />
                          {/* Proposed, never filled in: the user picks it. */}
                          {chosenOn.length === 0 &&
                            groups.map((g) => (
                              <button
                                key={g.vip.id}
                                type="button"
                                onClick={() => setValue("appliance_ids", g.routers.map((r) => r.router.id), { shouldDirty: true })}
                                className="self-start pl-1 text-left text-xs font-medium text-link hover:underline"
                              >
                                {t("form.useGroup", { names: g.routers.map((r) => r.router.name).join(", "), ip: g.vip.ip })}
                              </button>
                            ))}
                        </>
                      ) : (
                        <Controller
                          control={control}
                          name="cluster_id"
                          render={({ field }) => (
                            <EntityAutocomplete<Cluster>
                              id="vip-cluster"
                              ariaLabel={t("common:fields.cluster")}
                              items={allClusters}
                              value={field.value}
                              onChange={(id) => field.onChange(id ?? "")}
                              onCreateNew={
                                canWriteAll ? () => setClusterModalOpen(true) : undefined
                              }
                              createLabel={t("form.createCluster")}
                              getKey={(c) => c.id}
                              searchText={(c) => c.name}
                              sortBy={(a, b) =>
                                a.name.localeCompare(b.name, locale(), {
                                  sensitivity: "base",
                                })
                              }
                              getTitle={(c) => c.name}
                              getDescription={(c) => c.description ?? undefined}
                              placeholder={t("form.noCluster")}
                              emptyPlaceholder={t("form.noClusters")}
                            />
                          )}
                        />
                      )}
                    </div>
                  </div>

                  <ModalSection icon={NetworkIcon} title={t("common:fields.address")}>
                    {/* Network */}
                    <div>
                      <label htmlFor="vip-network" className={fieldLabel}>
                        {t("common:fields.network")}
                      </label>
                      <Controller
                        control={control}
                        name="network_id"
                        rules={{ required: t("form.networkRequired") }}
                        render={({ field }) => (
                          <EntityAutocomplete<Network>
                            id="vip-network"
                            ariaLabel={t("common:fields.network")}
                            isRequired
                            items={networkItems}
                            value={field.value}
                            onChange={(id) => field.onChange(id ?? "")}
                            onCreateNew={create.createNew((n) => setValue("network_id", n.id, { shouldValidate: true, shouldDirty: true }))}
                            createLabel={create.createLabel}
                            getKey={(n) => n.id}
                            searchText={searchNetwork}
                            getLabel={subnetLabel}
                            inputClassName="font-mono"
                            sortBy={networkOrder(isEdit ? null : preferredSiteId)}
                            getTitle={(n) => (
                              <span className="font-mono">{n.subnet}</span>
                            )}
                            getDescription={(n) => networkDetail(n, placeOf(n))}
                            placeholder={t("form.selectNetwork")}
                            emptyPlaceholder={t("form.noNetworks")}
                            isInvalid={!!errors.network_id}
                            errorMessage={errors.network_id?.message}
                          />
                        )}
                      />
                      {ipOutsideAllNetworks && (
                        <p className="text-xs text-warning mt-1 pl-1">
                          {t("form.outsideAll")}
                        </p>
                      )}
                    </div>

                    {/* IP + MAC */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="vip-ip" className={fieldLabel}>
                          {t("form.ip")}
                        </label>
                        <Controller
                          control={control}
                          name="ip"
                          rules={{
                            required: t("form.ipRequired"),
                            pattern: {
                              value: /^\d{1,3}(?:\.\d{1,3}){3}$/,
                              message: t("form.ipPattern"),
                            },
                          }}
                          render={({ field }) => (
                            <TextInput
                              {...field}
                              id="vip-ip"
                              aria-label={t("form.ip")}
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
                          {t("common:fields.mac")}{" "}
                          <span className={fieldLabelSuffix}>
                            {t("form.optional")}
                          </span>
                        </label>
                        <Controller
                          control={control}
                          name="mac"
                          render={({ field }) => (
                            <TextInput
                              {...field}
                              id="vip-mac"
                              aria-label={t("form.macAria")}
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

                    <PublicAddressesField
                      ref={publicsRef}
                      on="machine"
                      value={shownPublics}
                      onChange={setPublics}
                      siteId={network?.site_id ?? (ownSite || null)}
                      self={{ vipId: vip?.id }}
                      ownIp={ipWatch.trim() || null}
                      askSite={
                        askSite && shownPublics.some((a) => !vip?.public_addresses.includes(a))
                          ? {
                              value: ownSite,
                              onChange: (id) => {
                                setOwnSite(id);
                                setSiteMissing(false);
                              },
                              missing: siteMissing,
                            }
                          : null
                      }
                    />
                  </ModalSection>
                </ModalColumns>
              </form>
            </ModalBody>

            <ModalFooter>
              <Button variant="outline" onPress={close}>
                {t("common:actions.cancel")}
              </Button>
              <ReadOnlyTooltip show={!canWrite}>
                <Button
                  type="submit"
                  form="vip-form"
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

      {create.modal}

      <ClusterFormModal
        isOpen={clusterModalOpen}
        onClose={() => setClusterModalOpen(false)}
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
