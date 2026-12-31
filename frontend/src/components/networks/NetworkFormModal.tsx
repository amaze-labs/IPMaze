import { SubnetPlace } from "@/components/common/SubnetPlace";
import i18n from "@/i18n";
import { SelectInput, SelectItem } from "@/components/ui/fields";
import { listAppliances } from "@/api/endpoints/appliances";
import { standingAt } from "@/lib/cloud";
import { Network as NetworkIcon, MapPin } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, Controller, useWatch, type Control } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { locale } from "@/i18n";
import { publicAddressesText } from "@/lib/publicAddresses";
import { Network, NetworkAppliance, NetworkCreate, Site, Wifi } from "@/api/schemas";
import { createNetwork, updateNetwork } from "@/api/endpoints/networks";
import { ChipInput, chipPreset } from "@/components/common/ChipInput";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useSiteAccess } from "@/auth/siteAccess";
import { useTenant } from "@/auth/TenantContext";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";
import { SiteFormModal } from "@/components/sites/SiteFormModal";
import { WifiFormModal } from "@/components/wifis/WifiFormModal";
import { sameIds } from "@/lib/utils";
import { isValidIPv4, parseCidr, nthHost, lastHost } from "@/lib/net";
import { sitePosition } from "@/lib/siteFormat";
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

interface NetworkFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  network?: Network | null;
  sites: Site[];
  wifis: Wifi[];
  /** Fired with the freshly created network after a successful CREATE only. */
  onCreated?: (network: Network) => void;
  /** Create mode: the Site picker starts on this site (e.g. the page's
   *  `?site=` scope). Ignored in edit mode and when it is not in `sites`. */
  defaultSiteId?: string | null;
  /** Create mode, with `defaultSiteId` a cloud site: the virtual network the
   *  new subnet starts in (#717). */
  defaultCloudNetworkId?: string | null;
}

interface FormValues {
  subnet: string;
  description: string;
  gateway: string;
  dhcp_start: string;
  dhcp_end: string;
  dhcp_dns: string[];
  vlan: string; // input type=number gives string; parse on submit
  site_id: string;
  wifi_ids: string[];
  /** A cloud subnet's virtual network (#717), "" = not recorded. */
  cloud_network_id: string;
  /** A cloud subnet's way out (#717): an id, "none", or "" = not recorded. */
  way_out: string;
}

const wayOutValue = (n: Network) => (n.no_way_out ? "none" : (n.way_out_id ?? ""));

const emptyForm = (): FormValues => ({
  subnet: "",
  description: "",
  gateway: "",
  dhcp_start: "",
  dhcp_end: "",
  dhcp_dns: [],
  vlan: "",
  site_id: "",
  wifi_ids: [],
  cloud_network_id: "",
  way_out: "",
});

const fromNetwork = (n: Network): FormValues => ({
  subnet: n.subnet,
  description: n.description ?? "",
  gateway: n.gateway ?? "",
  dhcp_start: n.dhcp_start ?? "",
  dhcp_end: n.dhcp_end ?? "",
  dhcp_dns: n.dhcp_dns ?? [],
  vlan: n.vlan != null ? String(n.vlan) : "",
  // Never opened on a mesh network (#343): it has no site to edit.
  site_id: n.site_id ?? "",
  wifi_ids: n.wifi_ids,
  cloud_network_id: n.cloud_network_id ?? "",
  way_out: wayOutValue(n),
});

function buildPayload(values: FormValues): NetworkCreate {
  const payload: NetworkCreate = {
    subnet: values.subnet.trim(),
    description: values.description.trim() || null,
    gateway: values.gateway.trim() || null,
    dhcp_start: values.dhcp_start.trim() || null,
    dhcp_end: values.dhcp_end.trim() || null,
    dhcp_dns: values.dhcp_dns.length > 0 ? values.dhcp_dns : null,
    vlan: values.vlan === "" ? null : Number(values.vlan),
    site_id: values.site_id,
    wifi_ids: values.wifi_ids,
  };
  return payload;
}

/** Only for a subnet of a cloud site (#717): the virtual network it is in, and
 *  the gateway or router it goes out through, among those of that network. */
function CloudPlacementFields({ control, sites }: { control: Control<FormValues>; sites: Site[] }) {
  const { t } = useTranslation("appliances");
  const [siteId, vnetId, value] = useWatch({ control, name: ["site_id", "cloud_network_id", "way_out"] });
  const cloud = !!sites.find((s) => s.id === siteId)?.cloud;
  const { data: appliances = [] } = useQuery({ queryKey: ["appliances"], queryFn: listAppliances, enabled: cloud });
  if (!cloud) return null;
  const vnets = appliances.filter((a) => a.kind === "vnet" && a.site_id === siteId);
  const gateways = appliances.filter(
    (a) =>
      a.site_id === siteId &&
      (a.kind === "igw" || a.kind === "natgw" || a.kind === "router") &&
      (a.id === value || !a.cloud_network_id || !vnetId || a.cloud_network_id === vnetId),
  );
  const fields = [
    { name: "cloud_network_id" as const, label: t("cloud.virtualNetwork"), options: vnets },
    { name: "way_out" as const, label: t("cloud.wayOut"), options: [{ id: "none", name: t("cloud.noWayOut") }, ...gateways] },
  ];
  return fields.map(({ name, label, options }) => (
    <Controller
      key={name}
      control={control}
      name={name}
      render={({ field }) => (
        <div>
          <span className={fieldLabel}>{label}</span>
          <SelectInput
            aria-label={label}
            placeholder={t("cloud.noneRecorded")}
            value={field.value || null}
            onChange={(v) => field.onChange(v == null ? "" : String(v))}
            isClearable
          >
            {options.map((o) => (
              <SelectItem key={o.id} id={o.id} textValue={o.name}>
                {o.name}
              </SelectItem>
            ))}
          </SelectInput>
        </div>
      )}
    />
  ));
}

const DNS_PRESETS = ["1.1.1.1", "8.8.8.8", "9.9.9.9"];

/**
 * Chip-based DNS server editor. Each server is a removable chip; typing an
 * IPv4 and pressing Enter (or comma) adds it. Invalid entries surface an
 * inline error instead of being silently accepted. Common public resolvers
 * are offered as one-click presets.
 */
function DnsChipsField({
  value,
  onChange,
  disabled,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation(["networks", "common"]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const add = (raw: string) => {
    const ip = raw.trim();
    if (!ip) return;
    if (!isValidIPv4(ip)) {
      setError(t("form.dns.invalid", { ip }));
      return;
    }
    if (!value.includes(ip)) onChange([...value, ip]);
    setDraft("");
    setError(null);
  };
  const remove = (ip: string) => onChange(value.filter((v) => v !== ip));

  const presets = DNS_PRESETS.filter((p) => !value.includes(p));

  return (
    <div className="space-y-2">
      <ChipInput
        values={value}
        draft={draft}
        onDraftChange={(text) => {
          setDraft(text);
          if (error) setError(null);
        }}
        onCommit={() => add(draft)}
        onRemove={remove}
        removeLabel={(ip) => t("form.dns.remove", { ip })}
        disabled={disabled}
        placeholder={t("form.dns.placeholder")}
        aria-label={t("form.dns.add")}
        isInvalid={!!error}
        errorMessage={error ?? undefined}
      />

      {!disabled && presets.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => add(p)}
              className={chipPreset}
            >
              + {p}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function NetworkFormModal({
  isOpen,
  onClose,
  network,
  sites,
  wifis,
  onCreated,
  defaultSiteId = null,
  defaultCloudNetworkId = null,
}: NetworkFormModalProps) {
  const { t } = useTranslation(["networks", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const { canWriteAll } = useSiteAccess();
  const isEdit = !!network;

  const {
    control,
    handleSubmit,
    reset,
    setValue,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    defaultValues: emptyForm(),
    mode: "onChange",
  });

  // Suggestions written by the smart defaults below, per field. A field whose
  // value still equals its suggestion was never touched by the user, so a
  // later subnet may replace it; anything else is the user's and stays.
  const suggested = useRef<Partial<Record<"gateway" | "dhcp_start" | "dhcp_end", string>>>({});

  // `sites` is read at open time only: a refetch while the form is open must
  // not reset what the user typed.
  const sitesRef = useRef(sites);
  sitesRef.current = sites;
  useEffect(() => {
    if (isOpen) {
      const siteId = defaultSiteId && sitesRef.current.some((s) => s.id === defaultSiteId) ? defaultSiteId : "";
      reset(network ? fromNetwork(network) : { ...emptyForm(), site_id: siteId, cloud_network_id: siteId ? (defaultCloudNetworkId ?? "") : "" });
      suggested.current = {};
      setLocallyCreatedSites([]);
      setLocallyCreatedWifis([]);
    }
  }, [isOpen, network, reset, defaultSiteId, defaultCloudNetworkId]);

  // Inline-created entities merged into the picker lists so a freshly created
  // site/Wi-Fi is selectable immediately, before the refetch propagates a new
  // prop from the parent.
  const [siteModalOpen, setSiteModalOpen] = useState(false);
  const [wifiModalOpen, setWifiModalOpen] = useState(false);
  const [locallyCreatedSites, setLocallyCreatedSites] = useState<Site[]>([]);
  const [locallyCreatedWifis, setLocallyCreatedWifis] = useState<Wifi[]>([]);
  const allSites = useMemo(() => {
    const byId = new Map(sites.map((s) => [s.id, s]));
    for (const s of locallyCreatedSites) if (!byId.has(s.id)) byId.set(s.id, s);
    return Array.from(byId.values());
  }, [sites, locallyCreatedSites]);
  const allWifis = useMemo(() => {
    const byId = new Map(wifis.map((w) => [w.id, w]));
    for (const w of locallyCreatedWifis) if (!byId.has(w.id)) byId.set(w.id, w);
    return Array.from(byId.values());
  }, [wifis, locallyCreatedWifis]);

  // Smart defaults, for a NEW network only: when the subnet becomes a complete
  // CIDR, propose a gateway and DHCP range — but only into fields that are
  // empty or still hold our own earlier suggestion, so we never clobber a
  // value the user typed. Never in edit mode (#340): opening the editor
  // resets `subnet` to the stored CIDR, and a stored network's EMPTY gateway
  // or DHCP range is its value, not a blank to fill. "Complete" means the typed base
  // IS the network address and the prefix leaves room for hosts: half-way
  // through "10.10.44.0/24" the input reads "10.10.44.0/2", a valid CIDR
  // whose network is 0.0.0.0, and suggesting 0.0.0.1 from it is what made
  // the create 422.
  const subnetValue = useWatch({ control, name: "subnet" });
  useEffect(() => {
    if (isEdit || !subnetValue) return;
    const parsed = parseCidr(subnetValue);
    if (!parsed || parsed.prefix > 30 || parsed.network !== subnetValue.trim().split("/")[0]) return;
    const suggest = (name: "gateway" | "dhcp_start" | "dhcp_end", v: string | null) => {
      if (!v) return;
      const current = getValues(name)?.trim() ?? "";
      if (current !== "" && current !== suggested.current[name]) return;
      suggested.current[name] = v;
      setValue(name, v, { shouldValidate: true });
    };
    suggest("gateway", nthHost(subnetValue, 1));
    suggest("dhcp_start", nthHost(subnetValue, 100) ?? nthHost(subnetValue, 1));
    suggest("dhcp_end", nthHost(subnetValue, 200) ?? lastHost(subnetValue));
  }, [isEdit, subnetValue, getValues, setValue]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const payload = buildPayload(values);
      // The set replaces the stored one: sent only when changed here, or saving
      // another field would undo a link made elsewhere meanwhile (#576).
      if (network && sameIds(values.wifi_ids, network.wifi_ids)) delete payload.wifi_ids;
      // Moved to another site, the virtual network and the way out of the old
      // one don't follow.
      const cloud = !!allSites.find((s) => s.id === values.site_id)?.cloud;
      const appliances = queryClient.getQueryData<NetworkAppliance[]>(["appliances"]) ?? [];
      const wayOut = !cloud ? "" : values.way_out === "none" ? "none" : (standingAt([values.way_out], appliances, values.site_id)[0] ?? "");
      const vnetId = cloud ? (standingAt([values.cloud_network_id], appliances, values.site_id)[0] ?? "") : "";
      // Sent only when they change, as for the Wi-Fis.
      if (vnetId !== (network?.cloud_network_id ?? "")) payload.cloud_network_id = vnetId || null;
      if (wayOut !== (network ? wayOutValue(network) : "")) {
        payload.way_out_id = wayOut && wayOut !== "none" ? wayOut : null;
        payload.no_way_out = wayOut === "none";
      }
      return isEdit
        ? updateNetwork(network!.id, payload)
        : createNetwork(payload);
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // The site overview aggregates this (allocation, networks).
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      // The hosts overview embeds each interface's network (subnet, VLAN,
      // site — the host's derived site follows it).
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      // Each gateway lists the networks that go out through it (#717).
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      // Each Wi-Fi lists its networks (#576).
      queryClient.invalidateQueries({ queryKey: ["wifis"] });
      if (!isEdit) onCreated?.(data);
      onClose();
    },
  });

  // Edit context: the site it sits at, then the subnet.
  const siteName = network ? allSites.find((st) => st.id === network.site_id)?.name : undefined;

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
              icon={NetworkIcon}
              title={isEdit ? t("form.editTitle") : t("form.newTitle")}
              context={
                isEdit && network ? (
                  <>
                    {siteName && <>{siteName} · </>}
                    <span className="font-mono">{network.subnet}</span>
                    <SubnetPlace id={network.id} siteShown />
                  </>
                ) : (
                  t("form.newContext")
                )
              }
            />

            <ModalBody className="gap-5 py-5">
              <form
                id="network-form"
                onSubmit={handleSubmit((values) => mutation.mutate(values))}
                className="flex flex-col gap-5"
              >
                <div className="grid grid-cols-1 items-start gap-5 sm:grid-cols-2">
                  {/* Subnet */}
                  <div>
                    <label htmlFor="net-subnet" className={fieldLabel}>
                      {t("form.subnetCidr")}
                    </label>
                    <Controller
                      control={control}
                      name="subnet"
                      rules={{
                        required: t("form.subnetRequired"),
                        pattern: {
                          value: /^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/,
                          message: t("form.subnetPattern"),
                        },
                      }}
                      render={({ field }) => (
                        <TextInput
                          {...field}
                          id="net-subnet"
                          inputClassName="font-mono"
                          aria-label={t("common:fields.subnet")}
                          isRequired
                          isInvalid={!!errors.subnet}
                          errorMessage={errors.subnet?.message}
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck="false"
                        />
                      )}
                    />
                  </div>

                  {/* Description */}
                  <div>
                    <label htmlFor="net-description" className={fieldLabel}>
                      {t("common:fields.description")}{" "}
                      <span className={fieldLabelSuffix}>
                        {t("optional")}
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="description"
                      render={({ field }) => (
                        <TextAreaInput
                          {...field}
                          id="net-description"
                          aria-label={t("common:fields.description")}
                          minRows={1}
                        />
                      )}
                    />
                  </div>
                </div>

                <ModalColumns at="sm">
                  <ModalSection icon={NetworkIcon} title={t("form.addressing")}>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="net-gateway" className={fieldLabel}>
                          {t("common:fields.gateway")}
                        </label>
                        <Controller
                          control={control}
                          name="gateway"
                          render={({ field }) => (
                            <TextInput
                              {...field}
                              id="net-gateway"
                              inputClassName="font-mono"
                              aria-label={t("common:fields.gateway")}
                              isInvalid={!!errors.gateway}
                              errorMessage={errors.gateway?.message}
                            />
                          )}
                        />
                      </div>
                      <div>
                        <label htmlFor="net-vlan" className={fieldLabel}>
                          {t("common:fields.vlan")}
                        </label>
                        <Controller
                          control={control}
                          name="vlan"
                          render={({ field }) => (
                            <TextInput
                              {...field}
                              id="net-vlan"
                              inputClassName="font-mono"
                              type="number"
                              min={1}
                              max={4094}
                              aria-label={t("common:fields.vlan")}
                              isInvalid={!!errors.vlan}
                              errorMessage={errors.vlan?.message}
                            />
                          )}
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="net-dhcp-start" className={fieldLabel}>
                          {t("form.dhcpStart")}
                        </label>
                        <Controller
                          control={control}
                          name="dhcp_start"
                          render={({ field }) => (
                            <TextInput
                              {...field}
                              id="net-dhcp-start"
                              inputClassName="font-mono"
                              aria-label={t("form.dhcpStart")}
                            />
                          )}
                        />
                      </div>
                      <div>
                        <label htmlFor="net-dhcp-end" className={fieldLabel}>
                          {t("form.dhcpEnd")}
                        </label>
                        <Controller
                          control={control}
                          name="dhcp_end"
                          render={({ field }) => (
                            <TextInput
                              {...field}
                              id="net-dhcp-end"
                              inputClassName="font-mono"
                              aria-label={t("form.dhcpEnd")}
                            />
                          )}
                        />
                      </div>
                    </div>
                    <div>
                      <span className={fieldLabel}>
                        {t("form.dnsServers")}{" "}
                        <span className={fieldLabelSuffix}>{t("optional")}</span>
                      </span>
                      <Controller
                        control={control}
                        name="dhcp_dns"
                        render={({ field }) => (
                          <DnsChipsField
                            value={field.value}
                            onChange={field.onChange}
                            disabled={!canWrite}
                          />
                        )}
                      />
                    </div>
                  </ModalSection>

                  <ModalSection icon={MapPin} title={t("form.placement")}>
                    {/* Site (required) */}
                    <div>
                      <label htmlFor="net-site" className={fieldLabel}>
                        {t("common:fields.site")}
                      </label>
                      <Controller
                        control={control}
                        name="site_id"
                        rules={{ required: t("form.siteRequired") }}
                        render={({ field }) => (
                          <EntityAutocomplete<Site>
                            id="net-site"
                            ariaLabel={t("common:fields.site")}
                            isRequired
                            items={allSites}
                            value={field.value}
                            onChange={(id) => field.onChange(id ?? "")}
                            onCreateNew={
                              canWriteAll ? () => setSiteModalOpen(true) : undefined
                            }
                            createLabel={t("form.createSite")}
                            getKey={(s) => s.id}
                            // Kept clean — extra context (public addresses,
                            // coords) lives in the dropdown row's
                            // `description` slot instead. textValue is
                            // also what HeroUI shows in the trigger once
                            // an item is picked, so anything beyond the
                            // primary identifier pollutes that.
                            searchText={(s) => s.name}
                            sortBy={(a, b) =>
                              a.name.localeCompare(b.name, locale(), {
                                sensitivity: "base",
                              })
                            }
                            getTitle={(s) => s.name}
                            getDescription={(s) => {
                              const p = sitePosition(s);
                              const parts = [
                                publicAddressesText(s.public_addresses),
                                p && (p.estimated ? `${p.place} · ${i18n.t("sites:position.estimated")}` : `${p.lat.toFixed(3)}, ${p.lon.toFixed(3)}`),
                              ].filter(Boolean) as string[];
                              return parts.length > 0
                                ? parts.join("  ·  ")
                                : undefined;
                            }}
                            placeholder={t("form.selectSite")}
                            emptyPlaceholder={t("form.noSites")}
                            isInvalid={!!errors.site_id}
                            errorMessage={errors.site_id?.message}
                          />
                        )}
                      />
                    </div>

                    <CloudPlacementFields control={control} sites={allSites} />

                    {/* Wi-Fis (optional, several: #576) */}
                    <div>
                      <label htmlFor="net-wifi" className={fieldLabel}>
                        {t("common:entities.wifi")}{" "}
                        <span className={fieldLabelSuffix}>
                          {t("form.wifisOptional")}
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="wifi_ids"
                        render={({ field }) => (
                          <EntityMultiPicker<Wifi>
                            id="net-wifi"
                            ariaLabel={t("common:entities.wifi")}
                            items={allWifis}
                            selectedIds={field.value}
                            onChange={field.onChange}
                            onCreateNew={
                              canWriteAll ? () => setWifiModalOpen(true) : undefined
                            }
                            createLabel={t("form.createWifi")}
                            getKey={(w) => w.id}
                            searchText={(w) => w.ssid}
                            sortBy={(a, b) =>
                              a.ssid.localeCompare(b.ssid, locale(), {
                                sensitivity: "base",
                              })
                            }
                            getTitle={(w) => w.ssid}
                            renderChip={(w) => w.ssid}
                            getDescription={(w) => {
                              const parts = [w.security, w.band].filter(
                                Boolean
                              ) as string[];
                              return parts.length > 0
                                ? parts.join("  ·  ")
                                : undefined;
                            }}
                            placeholder={t("form.addWifi")}
                            emptyPlaceholder={t("form.noWifis")}
                          />
                        )}
                      />
                    </div>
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
                  form="network-form"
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

      <SiteFormModal
        isOpen={siteModalOpen}
        onClose={() => setSiteModalOpen(false)}
        onCreated={(createdSite) => {
          queryClient.invalidateQueries({ queryKey: ["sites"] });
          setLocallyCreatedSites((prev) => [...prev, createdSite]);
          setValue("site_id", createdSite.id, {
            shouldValidate: true,
            shouldDirty: true,
          });
          setSiteModalOpen(false);
        }}
      />

      {/* The link is made by this form's own save. */}
      <WifiFormModal
        hideNetworks
        isOpen={wifiModalOpen}
        onClose={() => setWifiModalOpen(false)}
        onCreated={(createdWifi) => {
          queryClient.invalidateQueries({ queryKey: ["wifis"] });
          setLocallyCreatedWifis((prev) => [...prev, createdWifi]);
          setValue("wifi_ids", [...getValues("wifi_ids"), createdWifi.id], {
            shouldValidate: true,
            shouldDirty: true,
          });
          setWifiModalOpen(false);
        }}
      />
    </>
  );
}
