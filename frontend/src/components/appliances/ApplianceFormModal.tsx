import { useEffect, useRef, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { LayoutGrid, Network as NetworkIcon, Plus, Router, Wifi as WifiIcon } from "lucide-react";
import { z } from "zod";

import {
  APPLIANCE_KINDS,
  ApplianceKind,
  NetworkAppliance,
  Network,
  Site,
  Wifi,
} from "@/api/schemas";
import { listAppliances } from "@/api/endpoints/appliances";
import { CloudComponentForm, type CloudDraft } from "@/components/appliances/CloudComponentForm";
import { CloudKindTiles, type CloudTile } from "@/components/appliances/CloudKindTiles";
import { WayOutNetworksField } from "@/components/appliances/WayOut";
import { BOX_APPLIANCE_KINDS, type CloudApplianceKind } from "@/api/schemas";
import { isCloudKind, standingAt } from "@/lib/cloud";
import { createAppliance, updateAppliance } from "@/api/endpoints/appliances";
import { listClusters } from "@/api/endpoints/clusters";
import { listHosts } from "@/api/endpoints/hosts";
import { PlacementFields } from "@/components/common/PlacementFields";
import {
  ApplianceAddressesField,
  addressesOf,
  canRecordGateway,
  isBlankAddress,
  newAddress,
} from "@/components/appliances/ApplianceAddressesField";
import { FoundLine } from "@/components/scan/FoundLine";
import { isMeshNetwork } from "@/lib/networks";
import type { FoundDevice } from "@/lib/scanFinds";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Segmented } from "@/components/common/Segmented";
import { KindChip, KIND_ICON } from "@/components/appliances/parts";
import { PoeNeedSection } from "@/components/common/Poe";
import { useTenant } from "@/auth/TenantContext";
import i18n from "@/i18n";
import { Button } from "@/components/ui/Button";
import { TextAreaInput, TextInput, ToggleSwitch, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalColumns,
  ModalFooter,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";
import {
  ShowAllSitesToggle,
  SiteMigrationConfirm,
  useSiteScopeGuard,
} from "@/lib/siteScope";

interface ApplianceFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  appliance?: NetworkAppliance | null;
  sites: Site[];
  networks: Network[];
  wifis: Wifi[];
  /** Create mode only: the site the page is filtered to, picked up front
   *  (#191). Ignored when it is no longer a site. */
  defaultSiteId?: string | null;
  /** Fired with the freshly created appliance after a successful CREATE only. */
  onCreated?: (appliance: NetworkAppliance) => void;
  /** Opens the front-panel layout, where ports are added and removed
   *  (#177). Without it the edit-mode hint just names the appliance page. */
  onEditLayout?: () => void;
  /** A port of the edited appliance has a cable: it can't become virtual. */
  cabledPorts?: boolean;
  /** The device a scan found (#595), filled in on a new appliance or added to
   *  `appliance`. State of the page's: a new object resets the form. */
  found?: FoundDevice | null;
  /** Saved, new or not, right before `onClose`. */
  onSaved?: () => void;
}

const ADD_ADDRESS_ID = "appliance-add-address";

const macRegex = /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$|^[0-9A-Fa-f]{12}$/;

const FormSchema = z
  .object({
    kind: z.enum(APPLIANCE_KINDS),
    name: z
      .string()
      .min(1, { error: () => i18n.t("appliances:form.nameRequired") })
      .max(120, { error: () => i18n.t("appliances:portForm.max120") }),
    model: z.string().max(120, { error: () => i18n.t("appliances:portForm.max120") }),
    description: z.string().max(500, { error: () => i18n.t("appliances:form.max500") }),
    site_id: z.string().min(1, { error: () => i18n.t("appliances:form.siteRequired") }),
    management_mac: z.string(),
    addresses: z.array(
      z.object({
        key: z.string(),
        network_id: z.string(),
        ip: z.string().max(45, { error: () => i18n.t("appliances:form.max45") }),
        port_id: z.string(),
        management: z.boolean(),
        record_as_gateway: z.boolean(),
      }),
    ),
    managed: z.boolean(),
    virtual: z.boolean(),
    integrated_ap: z.boolean(),
    parent_host_ids: z.array(z.string()),
    parent_host_id: z.string(),
    poe_needed: z.enum(["none", "af", "at", "bt3", "bt4", "passive", "unknown"]),
    wifi_ids: z.array(z.string()),
  })
  .refine((v) => v.management_mac === "" || macRegex.test(v.management_mac), {
    error: () => i18n.t("appliances:form.macInvalid"),
    path: ["management_mac"],
  })
  .superRefine((v, ctx) => {
    // Unmanaged (#529): the rows are hidden and none is saved.
    if (!v.managed) return;
    const seen = new Set<string>();
    v.addresses.forEach((a, i) => {
      const ip = a.ip.trim().toLowerCase();
      const issue = (field: "network_id" | "ip", message: string) => ctx.addIssue({ code: "custom", path: ["addresses", i, field], message });
      if (!a.management && !isBlankAddress(a)) {
        if (!a.network_id) issue("network_id", i18n.t("appliances:form.addresses.networkRequired"));
        if (!ip) issue("ip", i18n.t("appliances:form.addresses.ipRequired"));
      }
      if (!a.network_id || !ip) return;
      const pair = `${a.network_id} ${ip}`;
      if (seen.has(pair)) issue("ip", i18n.t("appliances:form.addresses.twice"));
      seen.add(pair);
    });
  });

type FormValues = z.infer<typeof FormSchema>;

const NO_PORTS: NetworkAppliance["ports"] = [];

const emptyForm = (): FormValues => ({
  kind: "switch",
  name: "",
  model: "",
  description: "",
  site_id: "",
  management_mac: "",
  addresses: [newAddress({ management: true })],
  managed: true,
  virtual: false,
  integrated_ap: false,
  parent_host_ids: [],
  parent_host_id: "",
  poe_needed: "none",
  wifi_ids: [],
});

const fromAppliance = (a: NetworkAppliance): FormValues => ({
  kind: a.kind,
  name: a.name,
  model: a.model ?? "",
  description: a.description ?? "",
  site_id: a.site_id,
  management_mac: a.management_mac ?? "",
  addresses: addressesOf(a),
  managed: a.managed ?? true,
  virtual: a.virtual ?? false,
  integrated_ap: a.integrated_ap ?? false,
  parent_host_ids: a.parent_host_ids ?? [],
  parent_host_id: a.parent_host_id ?? "",
  poe_needed: a.poe_needed ?? "none",
  wifi_ids: a.wifi_ids ?? [],
});

/** With what the scan saw (#595): in the management fields while they are free
 *  for it, else as one address more. A MAC recorded there is another
 *  interface's, or the scan would have known the device. */
function withFound(values: FormValues, found: FoundDevice): FormValues {
  const seen = { network_id: found.network_id, ip: found.ip ?? "" };
  const management = values.addresses.find((a) => a.management);
  const further = values.addresses.filter((a) => !a.management);
  const free =
    values.site_id === found.site_id &&
    !management?.ip &&
    (!management?.network_id || management.network_id === found.network_id) &&
    !(values.management_mac && found.mac);
  // Above the others, or a router with many would hide what it adds.
  if (!free) return { ...values, addresses: [...(management ? [management] : []), newAddress(seen), ...further] };
  return {
    ...values,
    management_mac: values.management_mac || (found.mac ?? ""),
    addresses: [newAddress({ ...seen, management: true }), ...further],
  };
}

/** A cloud site's dialog is the component one (#717) until "Virtual router"
 *  is chosen; a site of ours gets the appliance one. */
export function ApplianceFormModal(props: ApplianceFormModalProps) {
  const { isOpen, appliance, sites, defaultSiteId = null, found } = props;
  const [pick, setPick] = useState<(CloudDraft & { kind: CloudTile | "box" }) | null>(null);
  useEffect(() => {
    if (!isOpen) setPick(null);
  }, [isOpen]);
  const siteId = pick?.siteId ?? appliance?.site_id ?? (sites.some((s) => s.id === defaultSiteId) ? defaultSiteId! : "");
  const cloud = !!sites.find((s) => s.id === siteId)?.cloud;
  const kind = appliance ? appliance.kind : pick?.kind && pick.kind !== "box" ? pick.kind : "vnet";
  // What a scan sees there is a machine, so a router of ours: a component has
  // no management address and no MAC.
  if (isCloudKind(kind as ApplianceKind) && (appliance || cloud) && !(found && !pick)) {
    return (
      <CloudComponentForm
        {...props}
        kind={kind as CloudApplianceKind}
        siteId={siteId}
        draft={pick}
        onKind={(k, draft) => setPick({ ...draft, kind: k })}
        onOwnSite={(draft) => setPick({ ...draft, kind: "box" })}
      />
    );
  }
  return <BoxForm {...props} draft={pick} onCloudSite={(draft, k) => setPick({ ...draft, kind: k })} />;
}

function BoxForm({
  isOpen,
  onClose,
  appliance,
  sites,
  networks,
  wifis,
  defaultSiteId = null,
  onCreated,
  onEditLayout,
  cabledPorts = false,
  found = null,
  onSaved,
  draft,
  onCloudSite,
}: ApplianceFormModalProps & {
  draft: (CloudDraft & { kind: CloudTile | "box" }) | null;
  onCloudSite: (draft: CloudDraft, kind: CloudTile) => void;
}) {
  const { t } = useTranslation(["appliances", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!appliance;

  const {
    control,
    handleSubmit,
    reset,
    watch,
    setValue,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: emptyForm(),
  });

  const watchedKind = watch("kind");
  const watchedSiteId = watch("site_id");
  const watchedManaged = watch("managed");
  const watchedAddresses = watch("addresses");
  // An access point is a radio, never a VM (#584).
  const canBeVirtual = watchedKind !== "ap";
  const isVirtual = watch("virtual") && canBeVirtual;
  // A router that broadcasts Wi-Fi itself (#630): a box, so never virtual.
  // Each of the two switches is off limits while the other is on.
  const hasRadio = watch("integrated_ap") && watchedKind === "router";
  const nodeIds = watch("parent_host_ids");
  const primaryId = watch("parent_host_id");
  const hostsQ = useQuery({ queryKey: ["hosts"], queryFn: listHosts, enabled: isOpen && isVirtual });
  const clustersQ = useQuery({ queryKey: ["clusters"], queryFn: listClusters, enabled: isOpen && isVirtual });
  // A box turned virtual loses its front panel; with a cable or a bond on a
  // port it is refused.
  const wasVirtual = appliance?.virtual ?? false;
  const cabled = !!appliance?.ports.some((p) => p.bond_id) || cabledPorts;

  // Scope the addresses' network pickers to the appliance's site (escape hatch:
  // the "Show all sites" toggle). Wi-Fi is cross-site, so it's never scoped.
  const [showAllSites, setShowAllSites] = useState(false);
  const siteGuard = useSiteScopeGuard();
  const networkById = new Map(networks.map((n) => [n.id, n]));
  const siteNameById = new Map(sites.map((s) => [s.id, s.name]));
  const scopeSiteId = showAllSites ? "" : watchedSiteId;
  // A mesh VPN's range (#343) never carries an appliance's address (the API
  // says 422): it is not offered.
  const siteNetworks = networks.filter((n) => !isMeshNetwork(n));

  // Intercept a site change: if the chosen management network belongs to the
  // old site, defer behind a confirmation that clears it. The other addresses
  // stay (#624): a router keeps what it routes, as the API does on a move.
  const handleSiteChange = (newSiteId: string) => {
    const lost: string[] = [];
    const management = getValues("addresses").find((a) => a.management);
    if (newSiteId && management?.network_id) {
      const net = networkById.get(management.network_id);
      if (net && net.site_id !== newSiteId) {
        lost.push(t("form.lostMgmtNetwork", { subnet: net.subnet }));
      }
    }
    siteGuard.request({
      siteName: sites.find((s) => s.id === newSiteId)?.name,
      lostItems: lost,
      apply: () => {
        setValue("site_id", newSiteId, { shouldValidate: true });
        if (lost.length) {
          setValue("addresses", getValues("addresses").map((a) => (a.management ? { ...a, network_id: "", record_as_gateway: false } : a)));
        }
      },
    });
  };

  // `sites` is read at open time only: a refetch while the form is open must
  // not reset what the user typed.
  const sitesRef = useRef(sites);
  sitesRef.current = sites;
  useEffect(() => {
    if (isOpen) {
      const siteId = defaultSiteId && sitesRef.current.some((s) => s.id === defaultSiteId) ? defaultSiteId : "";
      const fresh: FormValues = draft
        ? {
            ...emptyForm(),
            site_id: draft.siteId,
            name: draft.name,
            description: draft.description,
            ...(draft.kind === "router" ? { kind: "router", virtual: true } : {}),
          }
        : {
            ...emptyForm(),
            site_id: siteId,
            ...(found && { name: found.hostname, virtual: found.virtual }),
            ...(found && sitesRef.current.find((s) => s.id === siteId)?.cloud && { kind: "router", virtual: true }),
          };
      const values = appliance ? fromAppliance(appliance) : fresh;
      reset(found ? withFound(values, found) : values);
      setWays(appliance?.way_out_network_ids ?? []);
    }
  }, [isOpen, appliance, reset, defaultSiteId, draft, found]);

  // At a cloud site only a router is one of these (#717).
  const atCloud = !!sites.find((s) => s.id === watchedSiteId)?.cloud;
  const [ways, setWays] = useState<string[]>([]);
  const draftNow = (): CloudDraft => ({ siteId: getValues("site_id"), name: getValues("name"), description: getValues("description") });
  useEffect(() => {
    // `getValues`, not the watched kind: right after a reset it is the true one.
    if (isOpen && !appliance && atCloud && getValues("kind") !== "router") onCloudSite(draftNow(), "vnet");
  }, [atCloud, isOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  const appliancesQ = useQuery({ queryKey: ["appliances"], queryFn: listAppliances, enabled: isOpen && atCloud });

  const mutation = useMutation({
    meta: { conflict: t("form.conflict") },
    mutationFn: async (values: FormValues) => {
      // Unmanaged (#529): no management address at all, whatever the
      // hidden fields still hold — switching back finds them again.
      const managed = values.managed;
      const mgmtMac = managed ? values.management_mac.trim() || null : null;
      const rows = managed ? values.addresses.filter((a) => !isBlankAddress(a)) : [];
      const asGateway = (a: (typeof rows)[number]) => a.record_as_gateway && canRecordGateway(a, networkById.get(a.network_id));
      const mgmt = rows.find((a) => a.management);
      const further = rows
        .filter((a) => !a.management)
        .map((a) => ({
          network_id: a.network_id,
          ip: a.ip.trim(),
          port_id: a.port_id || null,
          ...(asGateway(a) ? { record_as_gateway: true } : {}),
        }));
      // Sent only when they were changed: a write replaces the set, and an
      // address recorded meanwhile would go with it.
      const recorded = appliance?.addresses ?? [];
      const furtherChanged =
        further.length !== recorded.length ||
        further.some(
          (a) =>
            a.record_as_gateway ||
            !recorded.some((r) => r.network_id === a.network_id && r.ip === a.ip && r.port_id === a.port_id)
        );
      const mgmtIp = mgmt?.ip.trim() || null;
      const mgmtNetwork = mgmt?.network_id || null;
      const mgmtGateway = !!mgmt && asGateway(mgmt);
      // The management one too: with the further ones, or an address that was
      // moved between the two meanwhile would be on neither side.
      const managementChanged =
        !appliance ||
        furtherChanged ||
        mgmtGateway ||
        mgmtIp !== (appliance.management_ip ?? null) ||
        mgmtNetwork !== (appliance.management_network_id ?? null);
      const addressBody = {
        ...(managementChanged ? { management_ip: mgmtIp, management_network_id: mgmtNetwork } : {}),
        ...(!appliance || mgmtMac !== (appliance.management_mac ?? null) ? { management_mac: mgmtMac } : {}),
        ...(mgmtGateway ? { management_record_as_gateway: true } : {}),
        ...(furtherChanged ? { addresses: further } : {}),
      };
      // An access point's only (#583).
      // An access point is never virtual, and only a virtual one runs on nodes.
      const virtual = values.kind !== "ap" && values.virtual;
      const placement = {
        virtual,
        parent_host_ids: virtual ? values.parent_host_ids : [],
        parent_host_id: (virtual && values.parent_host_id) || null,
      };
      const integratedAp = values.kind === "router" && values.integrated_ap && !virtual;
      const wifiIds = values.kind === "ap" || integratedAp ? values.wifi_ids : null;
      const poeNeeded = values.kind === "ap" && values.poe_needed !== "none" ? values.poe_needed : null;

      const before = appliance?.way_out_network_ids ?? [];
      const waysHere = atCloud ? standingAt(ways, networks, values.site_id) : [];
      const waysChanged = waysHere.length !== before.length || waysHere.some((id) => !before.includes(id));
      const wayBody = values.kind === "router" && waysChanged ? { way_out_network_ids: waysHere } : {};

      if (isEdit) {
        return updateAppliance(appliance!.id, {
          name: values.name.trim(),
          model: values.model.trim() || null,
          description: values.description.trim() || null,
          site_id: values.site_id,
          ...wayBody,
          ...addressBody,
          managed,
          ...placement,
          poe_needed: poeNeeded,
          ...(values.kind === "router" ? { integrated_ap: integratedAp } : {}),
          // Replace semantics — only for one that broadcasts.
          ...(wifiIds ? { wifi_ids: wifiIds } : {}),
        });
      }

      // No port_count: a new appliance starts empty and gets its ports from
      // the front-panel layout, which opens right after (#177).
      return createAppliance({
        kind: values.kind,
        name: values.name.trim(),
        model: values.model.trim() || null,
        description: values.description.trim() || null,
        site_id: values.site_id,
        ...wayBody,
        ...addressBody,
        managed,
        ...placement,
        poe_needed: poeNeeded,
        integrated_ap: integratedAp,
        wifi_ids: wifiIds ?? [],
      });
    },
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // The site overview aggregates this (allocation, hosts, appliances).
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      // A cabled host interface shows the appliance's name and kind.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      onSaved?.();
      onClose();
      if (!isEdit) onCreated?.(saved);
    },
  });

  // What it broadcasts: an access point's, and an integrated one's (#630).
  const addressesRef = useRef<{ add: () => void }>(null);

  const wifiPicker = (
    <div>
      <label htmlFor="appliance-wifis" className={fieldLabel}>
        {t("form.networksBroadcast")}{" "}
        <span className={fieldLabelSuffix}>
          {t("form.optionalMany")}
        </span>
      </label>
      <Controller
        control={control}
        name="wifi_ids"
        render={({ field }) => (
          <EntityMultiPicker<Wifi>
            id="appliance-wifis"
            ariaLabel={t("form.wifiNetworks")}
            items={wifis}
            selectedIds={field.value}
            onChange={field.onChange}
            getKey={(w) => w.id}
            searchText={(w) => w.ssid}
            sortBy={(a, b) =>
              a.ssid.localeCompare(b.ssid, undefined, {
                sensitivity: "base",
              })
            }
            getTitle={(w) => w.ssid}
            getDescription={(w) => w.band ?? undefined}
            renderChip={(w) => w.ssid}
            placeholder={t("form.addWifi")}
            emptyPlaceholder={t("form.noWifis")}
          />
        )}
      />
    </div>
  );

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
              icon={Router}
              title={isEdit ? t("form.editTitle") : t("form.newTitle")}
              context={
                isEdit ? (
                  <>
                    <span className="font-mono">{appliance!.name}</span>
                    {siteNameById.get(appliance!.site_id) && <> · {siteNameById.get(appliance!.site_id)}</>}
                  </>
                ) : (
                  t("form.newContext")
                )
              }
            />

            <ModalBody className="py-5">
              <form
                id="appliance-form"
                onSubmit={handleSubmit((values) => mutation.mutate(values))}
                className="flex flex-col gap-5"
              >
                {found && <FoundLine found={found} />}
                <ModalColumns at="lg">
                  <div className="flex min-w-0 flex-col gap-5">
                    {atCloud && !isEdit && watchedKind === "router" && (
                      <CloudKindTiles value="router" onChange={(k) => k !== "router" && onCloudSite(draftNow(), k)} />
                    )}
                    {/* Kind. Immutable once created: a read-only chip then. */}
                    <div hidden={atCloud && !isEdit} className="flex flex-wrap items-center justify-between gap-3">
                      <span className={`${fieldLabel} mb-0`}>{t("form.type")}</span>
                      {isEdit ? (
                        <KindChip kind={appliance!.kind} />
                      ) : (
                        <Controller
                          control={control}
                          name="kind"
                          render={({ field }) => (
                            <Segmented<ApplianceKind>
                              label={t("form.applianceType")}
                              value={field.value}
                              onChange={(kind) => {
                                field.onChange(kind);
                                // Another type starts without the radio (#630).
                                setValue("integrated_ap", false);
                              }}
                              size="sm"
                              options={BOX_APPLIANCE_KINDS.map((k) => {
                                const Icon = KIND_ICON[k];
                                return {
                                  id: k,
                                  label: t(`form.kind.${k}`),
                                  icon: <Icon size={12} aria-hidden />,
                                };
                              })}
                            />
                          )}
                        />
                      )}
                    </div>

                    <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
                      {/* Name */}
                      <div>
                        <label htmlFor="appliance-name" className={fieldLabel}>
                          {t("common:fields.name")}
                        </label>
                        <Controller
                          control={control}
                          name="name"
                          render={({ field }) => (
                            <TextInput
                              {...field}
                              id="appliance-name"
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

                      {/* Site */}
                      <div>
                        <label htmlFor="appliance-site" className={fieldLabel}>
                          {t("common:fields.site")}
                        </label>
                        <Controller
                          control={control}
                          name="site_id"
                          render={({ field }) => (
                            <EntityAutocomplete<Site>
                              id="appliance-site"
                              ariaLabel={t("common:fields.site")}
                              isRequired
                              items={sites}
                              value={field.value}
                              onChange={(id) => handleSiteChange(id ?? "")}
                              getKey={(s) => s.id}
                              searchText={(s) => s.name}
                              sortBy={(a, b) =>
                                a.name.localeCompare(b.name, undefined, {
                                  sensitivity: "base",
                                })
                              }
                              getTitle={(s) => s.name}
                              placeholder={t("form.selectSite")}
                              emptyPlaceholder={t("form.noSites")}
                              isInvalid={!!errors.site_id}
                              errorMessage={errors.site_id?.message}
                            />
                          )}
                        />
                      </div>
                    </div>

                    {/* Model */}
                    <div>
                      <label htmlFor="appliance-model" className={fieldLabel}>
                        {t("common:fields.model")}{" "}
                        <span className={fieldLabelSuffix}>
                          {t("portForm.optional")}
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="model"
                        render={({ field }) => (
                          <TextInput
                            {...field}
                            id="appliance-model"
                            aria-label={t("common:fields.model")}
                            isInvalid={!!errors.model}
                            errorMessage={errors.model?.message}
                          />
                        )}
                      />
                    </div>

                    {/* Description */}
                    <div>
                      <label
                        htmlFor="appliance-description"
                        className={fieldLabel}
                      >
                        {t("common:fields.description")}{" "}
                        <span className={fieldLabelSuffix}>
                          {t("portForm.optional")}
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="description"
                        render={({ field }) => (
                          <TextAreaInput
                            {...field}
                            id="appliance-description"
                            aria-label={t("common:fields.description")}
                            minRows={2}
                          />
                        )}
                      />
                    </div>

                  {watchedKind === "router" && (
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium">{t("form.integratedAp.title")}</p>
                          <p className="text-xs text-default-500">
                            {t(isVirtual ? "form.integratedAp.virtual" : hasRadio ? "form.integratedAp.on" : "form.integratedAp.off")}
                          </p>
                        </div>
  <Controller
                          control={control}
                          name="integrated_ap"
                          render={({ field }) => (
                            <ToggleSwitch
                              isSelected={field.value}
                              onValueChange={field.onChange}
                              isDisabled={isVirtual}
                              aria-label={t("form.integratedAp.title")}
                            />
                          )}
                        />
                      </div>
                      {!hasRadio && !!appliance?.integrated_ap && appliance.wifi_ids.length > 0 && (
                        <p className="text-xs text-warning">{t("form.integratedAp.drops")}</p>
                      )}
                      {hasRadio && wifiPicker}
                    </div>
                  )}

                  {canBeVirtual && (
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium">{t("form.virtual.title")}</p>
                          <p className="text-xs text-default-500">{t(hasRadio ? "form.virtual.radio" : "form.virtual.hint")}</p>
                        </div>
  <Controller
                          control={control}
                          name="virtual"
                          render={({ field }) => (
                            <ToggleSwitch
                              isSelected={field.value}
                              onValueChange={field.onChange}
                              isDisabled={hasRadio}
                              aria-label={t("form.virtual.title")}
                            />
                          )}
                        />
                      </div>
                      {isVirtual && !wasVirtual && isEdit && (
                        <p className="text-xs text-warning">{t(cabled ? "form.virtual.cabled" : "form.virtual.clears")}</p>
                      )}
                      {!isVirtual && wasVirtual && <p className="text-xs text-warning">{t("form.virtual.drops")}</p>}
                      {isVirtual && (
                        <PlacementFields
                          hosts={hostsQ.data ?? []}
                          clusters={clustersQ.data ?? []}
                          nodeIds={nodeIds}
                          primaryId={primaryId}
                          onChange={(ids, primary) => {
                            setValue("parent_host_ids", ids, { shouldDirty: true });
                            setValue("parent_host_id", primary, { shouldDirty: true });
                          }}
                        />
                      )}
                    </div>
                  )}

                  {/* AP only: powered over its uplink (#583) */}
                  {watchedKind === "ap" && (
                    <Controller
                      control={control}
                      name="poe_needed"
                      render={({ field }) => (
                        <PoeNeedSection value={field.value} onChange={field.onChange} hint={t("form.poeHint")} />
                      )}
                    />
                  )}

                  {/* AP only: Wi-Fi multi-select */}
                  {watchedKind === "ap" && (
                    <ModalSection icon={WifiIcon} title={t("common:entities.wifi")}>
                      {wifiPicker}
                    </ModalSection>
                  )}

                  {/* Create only: ports come from the layout, next (#177). From
                      a scan's list one goes back to the list. */}
                  {!isEdit && !isVirtual && !found && (
                    <div className="flex items-start gap-3 rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] px-4 py-3">
                      <LayoutGrid
                        size={16}
                        className="mt-0.5 shrink-0 text-link"
                        aria-hidden
                      />
                      <p className="text-xs text-default-500 leading-relaxed">
                        <span className="font-medium text-foreground">
                          {t("form.portsNext")}
                        </span>{" "}
                        {t("form.portsNextBody")}
                        {watchedKind === "ap" && ` ${t("form.apUplinkBuiltIn")}`}
                      </p>
                    </div>
                  )}

                  {/* Edit: the board lives on the appliance page (#167) */}
                  {isEdit && !isVirtual && (
                    <p className="flex items-center gap-1.5 pl-1 text-[11px] text-default-500">
                      <LayoutGrid size={12} className="shrink-0 text-default-400" aria-hidden />
                      {t("form.editedOnPage")}
                    </p>
                  )}
                  </div>

                  <div className="min-w-0">
                    <ModalSection
                      icon={NetworkIcon}
                      title={
                        <>
                          {t("form.addresses.title")}{" "}
                          {watchedManaged && <span className="font-mono normal-case tracking-normal">({watchedAddresses.length})</span>}
                        </>
                      }
                      right={
                        watchedManaged && (
                          <div className="flex flex-wrap items-center justify-end gap-3">
                            <ShowAllSitesToggle isSelected={showAllSites} onValueChange={setShowAllSites} />
                            <Button id={ADD_ADDRESS_ID} variant="outline" size="sm" onPress={() => addressesRef.current?.add()}>
                              <Plus size={13} aria-hidden />
                              {t("form.addresses.add")}
                            </Button>
                          </div>
                        )
                      }
                    >
                      <Controller
                        control={control}
                        name="managed"
                        render={({ field }) => (
                          // Off = unmanaged (#529): no address to record. The
                          // text is the switch's own label.
                          <ToggleSwitch isSelected={field.value} onValueChange={field.onChange} className="w-full py-1 [&>*]:w-full [&>*]:flex-row-reverse [&>*]:justify-between">
                            <span className="flex min-w-0 flex-col">
                              <span className="text-sm font-medium">{t("form.managed.label")}</span>
                              <span className="text-xs text-default-400">{t("form.managed.hint")}</span>
                            </span>
                          </ToggleSwitch>
                        )}
                      />
                      <div hidden={!watchedManaged} className="flex flex-col gap-4">
                        <Controller
                          control={control}
                          name="addresses"
                          render={({ field }) => (
                            <ApplianceAddressesField
                              ref={addressesRef}
                              addId={ADD_ADDRESS_ID}
                              value={field.value}
                              onChange={field.onChange}
                              errors={errors.addresses as Parameters<typeof ApplianceAddressesField>[0]["errors"]}
                              networks={siteNetworks}
                              siteId={scopeSiteId}
                              showSite={showAllSites}
                              kind={watchedKind}
                              ports={appliance?.ports ?? NO_PORTS}
                              applianceId={appliance?.id}
                              found={found}
                            />
                          )}
                        />
                        <div>
                          <label htmlFor="appliance-mac" className={fieldLabel}>
                            {t("form.managementMac")}{" "}
                            <span className={fieldLabelSuffix}>
                              {t("portForm.optional")}
                            </span>
                          </label>
                          <Controller
                            control={control}
                            name="management_mac"
                            render={({ field }) => (
                              <TextInput
                                {...field}
                                id="appliance-mac"
                                aria-label={t("form.managementMac")}
                                isInvalid={!!errors.management_mac}
                                errorMessage={errors.management_mac?.message}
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
                    {atCloud && watchedKind === "router" && (
                      <WayOutNetworksField
                        siteId={watchedSiteId}
                        cloudNetworkId={null}
                        networks={networks}
                        appliances={appliancesQ.data ?? []}
                        value={ways}
                        onChange={setWays}
                      />
                    )}
                  </div>
                </ModalColumns>
              </form>
            </ModalBody>

            <ModalFooter>
              {isEdit && !isVirtual && onEditLayout && canWrite && (
                <Button variant="ghost" className="px-0 text-link" onPress={onEditLayout}>
                  {t("form.editLayout")}
                </Button>
              )}
              {/* together, so a long language wraps them as one */}
              <div className="ml-auto flex gap-2">
                <Button variant="outline" onPress={close}>
                  {t("common:actions.cancel")}
                </Button>
                <ReadOnlyTooltip show={!canWrite}>
                  <Button
                    variant="primary"
                    type="submit"
                    form="appliance-form"
                    isLoading={isSubmitting || mutation.isPending}
                    isDisabled={!canWrite}
                  >
                    {isEdit ? t("portForm.saveChanges") : t("form.create")}
                  </Button>
                </ReadOnlyTooltip>
              </div>
            </ModalFooter>
          </>
        )}
      </Modal>

      <SiteMigrationConfirm
        pending={siteGuard.pending}
        onConfirm={siteGuard.confirm}
        onClose={siteGuard.cancel}
      />
    </>
  );
}
