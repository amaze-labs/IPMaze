import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";

import type { CloudApplianceKind, Network, NetworkAppliance, Site } from "@/api/schemas";
import { createAppliance, listAppliances, updateAppliance } from "@/api/endpoints/appliances";
import { useTenant } from "@/auth/TenantContext";
import { CloudKindTiles, type CloudTile } from "@/components/appliances/CloudKindTiles";
import { KIND_ICON, KIND_LABEL, KindChip } from "@/components/appliances/parts";
import { WayOutNetworksField } from "@/components/appliances/WayOut";
import { PublicAddressesField, type PublicAddressesHandle } from "@/components/common/PublicAddressesField";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { SubnetMultiSelect, SubnetSelect, useSubnetCreate } from "@/components/networks/SubnetPicker";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem, TextAreaInput, TextInput, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { Modal, ModalBody, ModalColumns, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { cloudNetworkOf, isCloudKind, standingAt } from "@/lib/cloud";
import { invalidatePublicAddresses } from "@/lib/publicAddresses";

const HAS_ADDRESSES: CloudApplianceKind[] = ["natgw", "vpngw", "lb"];
const IS_WAY_OUT: CloudApplianceKind[] = ["igw", "natgw"];

interface FormValues {
  name: string;
  description: string;
  ranges: string;
  cloud_network_id: string;
  public_addresses: string[];
  addresses: { network_id: string; ip: string }[];
  way_out_network_ids: string[];
  subnet_ids: string[];
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const addressKey = (a: { network_id: string; ip: string }) => `${a.network_id} ${a.ip}`;
/** Half filled in; a blank row is simply not saved. */
const isIncomplete = (a: { network_id: string; ip: string }) => !a.network_id !== !a.ip.trim();

export interface CloudDraft {
  siteId: string;
  name: string;
  description: string;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  appliance?: NetworkAppliance | null;
  sites: Site[];
  networks: Network[];
  kind: CloudApplianceKind;
  siteId: string;
  draft?: CloudDraft | null;
  onKind: (kind: CloudTile, draft: CloudDraft) => void;
  /** A site of ours was picked: the appliance form takes over. */
  onOwnSite: (draft: CloudDraft) => void;
  onCreated?: (appliance: NetworkAppliance) => void;
}

/** The provider's components at a cloud site (#717): only the fields their
 *  kind has. */
export function CloudComponentForm({ isOpen, onClose, appliance, sites, networks, kind, siteId: initialSiteId, draft, onKind, onOwnSite, onCreated }: Props) {
  const { t } = useTranslation(["appliances", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!appliance;
  const appliancesQ = useQuery({ queryKey: ["appliances"], queryFn: listAppliances, enabled: isOpen });
  const appliances = appliancesQ.data ?? [];

  const { control, handleSubmit, reset, getValues, formState } = useForm<FormValues>();
  const [siteId, setSiteId] = useState(initialSiteId);
  const publicsRef = useRef<PublicAddressesHandle>(null);
  useEffect(() => {
    if (!isOpen) return;
    setSiteId(initialSiteId);
    reset({
      name: appliance?.name ?? draft?.name ?? "",
      description: appliance?.description ?? draft?.description ?? "",
      ranges: (appliance?.ranges ?? []).join("\n"),
      cloud_network_id: appliance?.cloud_network_id ?? "",
      public_addresses: appliance?.public_addresses ?? [],
      addresses: (appliance?.addresses ?? []).map((a) => ({ network_id: a.network_id, ip: a.ip })),
      way_out_network_ids: appliance?.way_out_network_ids ?? [],
      subnet_ids: appliance?.subnet_ids ?? [],
    });
  }, [isOpen, appliance, initialSiteId, draft, reset]);

  const cloudNetworkId = useWatch({ control, name: "cloud_network_id" }) || null;
  const site = sites.find((s) => s.id === siteId);
  const vnets = appliances.filter((a) => a.kind === "vnet" && a.site_id === siteId);
  // a subnet made here starts in this virtual network, or in the component's
  const create = useSubnetCreate({ siteId, cloudNetworkId: kind === "vnet" ? appliance?.id : cloudNetworkId });
  const currentDraft = (id = siteId): CloudDraft => ({ siteId: id, name: getValues("name") ?? "", description: getValues("description") ?? "" });

  const mutation = useMutation({
    meta: { conflict: t("form.conflict") },
    mutationFn: async ({ values, publics }: { values: FormValues; publics: string[] }) => {
      const ways = standingAt(values.way_out_network_ids, networks, siteId);
      const subnets = standingAt(values.subnet_ids, networks, siteId);
      const ranges = values.ranges.split(/[\s,;]+/).filter(Boolean);
      const addresses = values.addresses.filter((a) => a.network_id && a.ip.trim()).map((a) => ({ network_id: a.network_id, ip: a.ip.trim(), port_id: null }));
      // Each set is sent only when it was changed: a write replaces it, and
      // what was recorded meanwhile would go with it.
      const changed = (now: string[], before: string[] | null | undefined) => !appliance || !sameSet(now, before ?? []);
      const body = {
        name: values.name.trim(),
        description: values.description.trim() || null,
        site_id: siteId,
        ...(kind === "vnet"
          ? {
              ...(changed(ranges, appliance?.ranges) ? { ranges } : {}),
              ...(changed(subnets, appliance?.subnet_ids) ? { subnet_ids: subnets } : {}),
            }
          : { cloud_network_id: standingAt([values.cloud_network_id], appliances, siteId)[0] || null }),
        ...(HAS_ADDRESSES.includes(kind)
          ? {
              ...(changed(publics, appliance?.public_addresses) ? { public_addresses: publics } : {}),
              ...(changed(addresses.map(addressKey), appliance?.addresses.map(addressKey)) ? { addresses } : {}),
            }
          : {}),
        ...(IS_WAY_OUT.includes(kind) && changed(ways, appliance?.way_out_network_ids) ? { way_out_network_ids: ways } : {}),
      };
      return appliance ? updateAppliance(appliance.id, body) : createAppliance({ kind, wifi_ids: [], ...body });
    },
    onSuccess: (saved) => {
      for (const key of ["appliances", "networks", "sites"]) queryClient.invalidateQueries({ queryKey: [key] });
      invalidatePublicAddresses(queryClient);
      onClose();
      if (!isEdit) onCreated?.(saved);
    },
  });

  const onSubmit = (values: FormValues) => {
    const publics = HAS_ADDRESSES.includes(kind) ? publicsRef.current?.commit() : [];
    if (publics) mutation.mutate({ values, publics });
  };

  const Icon = KIND_ICON[kind];
  const siteOptions = isEdit ? sites.filter((s) => s.cloud) : sites;

  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => !open && onClose()} size="xl">
      {(close) => (
        <>
          <ModalHeader
            icon={Icon}
            title={isEdit ? t("cloud.editTitle") : t("cloud.newTitle")}
            context={
              isEdit ? (
                <>
                  <span className="font-mono">{appliance!.name}</span>
                  {site && <> · {site.name}</>}
                </>
              ) : (
                t("cloud.context", { site: site?.name })
              )
            }
          />
          <ModalBody className="py-5">
            <form id="cloud-component-form" onSubmit={handleSubmit(onSubmit)}>
              <ModalColumns at="lg">
                <div className="flex min-w-0 flex-col gap-5">
                  <SelectInput
                    label={t("common:fields.site")}
                    value={siteId}
                    onChange={(v) => {
                      const id = String(v);
                      if (sites.find((s) => s.id === id)?.cloud) setSiteId(id);
                      else onOwnSite(currentDraft(id));
                    }}
                  >
                    {siteOptions.map((s) => (
                      <SelectItem key={s.id} id={s.id} textValue={s.name}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectInput>
                  {isEdit ? (
                    <div className="flex items-center justify-between gap-3">
                      <span className={`${fieldLabel} mb-0`}>{t("form.type")}</span>
                      <KindChip kind={appliance!.kind} />
                    </div>
                  ) : (
                    <CloudKindTiles value={kind} onChange={(k) => k !== kind && onKind(k, currentDraft())} />
                  )}
                  <Controller
                    control={control}
                    name="name"
                    rules={{ validate: (v) => !!v?.trim() || t("cloud.nameRequired") }}
                    render={({ field }) => (
                      <TextInput
                        {...field}
                        value={field.value ?? ""}
                        label={t("common:fields.name")}
                        isRequired
                        isInvalid={!!formState.errors.name}
                        errorMessage={formState.errors.name?.message}
                      />
                    )}
                  />
                </div>

                <div className="flex min-w-0 flex-col gap-5">
                  {kind === "vnet" ? (
                    <>
                      <Controller
                        control={control}
                        name="subnet_ids"
                        render={({ field }) => (
                          <div>
                            <label htmlFor="cloud-subnets" className={fieldLabel}>
                              {t("cloud.subnets")}
                            </label>
                            <SubnetMultiSelect
                              id="cloud-subnets"
                              ariaLabel={t("cloud.subnets")}
                              siteId={siteId}
                              networks={networks}
                              appliances={appliances}
                              create={create}
                              value={field.value ?? []}
                              onChange={field.onChange}
                              nowIn={(n) => {
                                const vnet = cloudNetworkOf(n, appliances);
                                return vnet && t("cloud.nowIn", { name: vnet.name });
                              }}
                            />
                          </div>
                        )}
                      />
                      <Controller
                        control={control}
                        name="ranges"
                        render={({ field }) => (
                          <TextAreaInput
                            {...field}
                            value={field.value ?? ""}
                            label={
                              <>
                                {t("cloud.ranges")} <span className={fieldLabelSuffix}>{t("cloud.optional")}</span>
                              </>
                            }
                            description={t("cloud.rangesHint")}
                            minRows={2}
                            inputClassName="font-mono"
                          />
                        )}
                      />
                    </>
                  ) : (
                    <Controller
                      control={control}
                      name="cloud_network_id"
                      render={({ field }) => (
                        <SelectInput
                          label={t("cloud.virtualNetwork")}
                          placeholder={t("cloud.noneRecorded")}
                          value={field.value || null}
                          onChange={(v) => field.onChange(v == null ? "" : String(v))}
                          isClearable
                        >
                          {vnets.map((v) => (
                            <SelectItem key={v.id} id={v.id} textValue={v.name}>
                              {[v.name, ...(v.ranges ?? [])].join(", ")}
                            </SelectItem>
                          ))}
                        </SelectInput>
                      )}
                    />
                  )}

                  {HAS_ADDRESSES.includes(kind) && (
                    <>
                      <Controller
                        control={control}
                        name="public_addresses"
                        render={({ field }) => (
                          <PublicAddressesField
                            ref={publicsRef}
                            on="machine"
                            value={field.value ?? []}
                            onChange={field.onChange}
                            siteId={siteId || null}
                            self={{ applianceId: appliance?.id }}
                          />
                        )}
                      />
                      <Controller
                        control={control}
                        name="addresses"
                        rules={{ validate: (rows) => !rows?.some(isIncomplete) }}
                        render={({ field, fieldState }) => {
                          const rows = field.value ?? [];
                          const set = (i: number, patch: Partial<FormValues["addresses"][number]>) =>
                            field.onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
                          return (
                            <div className="flex flex-col gap-2">
                              <span className={`${fieldLabel} mb-0`}>
                                {t("cloud.privateAddresses")} <span className={fieldLabelSuffix}>{t("cloud.optional")}</span>
                              </span>
                              {rows.map((row, i) => (
                                <div key={i} className="flex items-start gap-2">
                                  <div className="min-w-0 flex-1">
                                    <SubnetSelect
                                      ariaLabel={t("cloud.subnet")}
                                      placeholder={t("cloud.subnet")}
                                      siteId={siteId}
                                      networks={networks}
                                      appliances={appliances}
                                      create={create}
                                      value={row.network_id}
                                      isInvalid={fieldState.invalid && isIncomplete(row) && !row.network_id}
                                      errorMessage={t("form.addresses.networkRequired")}
                                      onChange={(id) => set(i, { network_id: id })}
                                    />
                                  </div>
                                  <TextInput
                                    aria-label="IP"
                                    placeholder="IP"
                                    className="min-w-0 flex-1"
                                    inputClassName="font-mono"
                                    value={row.ip}
                                    isInvalid={fieldState.invalid && isIncomplete(row) && !row.ip.trim()}
                                    errorMessage={t("form.addresses.ipRequired")}
                                    onChange={(e) => set(i, { ip: e.target.value })}
                                  />
                                  <Button variant="outline" size="sm" aria-label={t("common:actions.remove")} onPress={() => field.onChange(rows.filter((_, j) => j !== i))}>
                                    <X size={14} aria-hidden />
                                  </Button>
                                </div>
                              ))}
                              <Button variant="outline" size="sm" className="self-start" onPress={() => field.onChange([...rows, { network_id: "", ip: "" }])}>
                                <Plus size={14} aria-hidden />
                                {t("cloud.addAddress")}
                              </Button>
                            </div>
                          );
                        }}
                      />
                    </>
                  )}

                  {IS_WAY_OUT.includes(kind) && (
                    <Controller
                      control={control}
                      name="way_out_network_ids"
                      render={({ field }) => (
                        <WayOutNetworksField
                          siteId={siteId}
                          cloudNetworkId={cloudNetworkId}
                          networks={networks}
                          appliances={appliances}
                          value={field.value ?? []}
                          onChange={field.onChange}
                        />
                      )}
                    />
                  )}

                  <Controller
                    control={control}
                    name="description"
                    render={({ field }) => <TextInput {...field} value={field.value ?? ""} label={t("common:fields.description")} />}
                  />
                </div>
              </ModalColumns>
              {create.modal}
            </form>
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            <ReadOnlyTooltip show={!canWrite}>
              <Button type="submit" form="cloud-component-form" variant="primary" isLoading={mutation.isPending} isDisabled={!canWrite}>
                {isEdit ? t("cloud.save") : t("cloud.create", { kind: isCloudKind(kind) ? KIND_LABEL[kind] : "" })}
              </Button>
            </ReadOnlyTooltip>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
