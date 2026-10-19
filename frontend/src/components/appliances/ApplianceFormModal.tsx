import { useEffect, useRef, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  LayoutGrid,
  Network as NetworkIcon,
  Router,
  Wifi as WifiIcon,
} from "lucide-react";
import { z } from "zod";

import {
  APPLIANCE_KINDS,
  ApplianceKind,
  NetworkAppliance,
  Network,
  Site,
  Wifi,
} from "@/api/schemas";
import { createAppliance, updateAppliance } from "@/api/endpoints/appliances";
import { formatApiError } from "@/api/client";
import { IpHint } from "@/components/networks/IpHint";
import { networkDetail, networkSearchText, networkLabel } from "@/lib/networks";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Segmented } from "@/components/common/Segmented";
import { KindChip } from "@/components/appliances/parts";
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
}

const KIND_META: Record<
  ApplianceKind,
  { label: string; icon: typeof Router }
> = {
  router: { label: "Router", icon: Router },
  switch: { label: "Switch", icon: NetworkIcon },
  ap: { label: "Access point", icon: WifiIcon },
};

const macRegex = /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$|^[0-9A-Fa-f]{12}$/;

const FormSchema = z
  .object({
    kind: z.enum(APPLIANCE_KINDS),
    name: z.string().min(1, "Name is required").max(120, "Max 120 characters"),
    model: z.string().max(120, "Max 120 characters"),
    description: z.string().max(500, "Max 500 characters"),
    site_id: z.string().min(1, "Site is required"),
    management_ip: z.string().max(45, "Max 45 characters"),
    management_mac: z.string(),
    management_network_id: z.string(),
    wifi_ids: z.array(z.string()),
  })
  .refine((v) => v.management_mac === "" || macRegex.test(v.management_mac), {
    message: "Must be a valid MAC address",
    path: ["management_mac"],
  });

type FormValues = z.infer<typeof FormSchema>;

const emptyForm = (): FormValues => ({
  kind: "switch",
  name: "",
  model: "",
  description: "",
  site_id: "",
  management_ip: "",
  management_mac: "",
  management_network_id: "",
  wifi_ids: [],
});

const fromAppliance = (a: NetworkAppliance): FormValues => ({
  kind: a.kind,
  name: a.name,
  model: a.model ?? "",
  description: a.description ?? "",
  site_id: a.site_id,
  management_ip: a.management_ip ?? "",
  management_mac: a.management_mac ?? "",
  management_network_id: a.management_network_id ?? "",
  wifi_ids: a.wifi_ids ?? [],
});

export function ApplianceFormModal({
  isOpen,
  onClose,
  appliance,
  sites,
  networks,
  wifis,
  defaultSiteId = null,
  onCreated,
  onEditLayout,
}: ApplianceFormModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!appliance;

  const {
    control,
    handleSubmit,
    reset,
    watch,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: emptyForm(),
  });

  const watchedKind = watch("kind");
  const watchedSiteId = watch("site_id");
  const watchedMgmtNet = watch("management_network_id");
  const watchedMgmtIp = watch("management_ip") ?? "";

  // Scope the management-network picker to the appliance's site (escape hatch:
  // the "Show all sites" toggle). Wi-Fi is cross-site, so it's never scoped.
  const [showAllSites, setShowAllSites] = useState(false);
  const siteGuard = useSiteScopeGuard();
  const networkById = new Map(networks.map((n) => [n.id, n]));
  const siteNameById = new Map(sites.map((s) => [s.id, s.name]));
  const scopeSiteId = showAllSites ? "" : watchedSiteId;
  const scopedNetworks = (() => {
    if (!scopeSiteId) return networks;
    const subset = networks.filter((n) => n.site_id === scopeSiteId);
    // Keep an already-selected cross-site network visible so it isn't silently
    // hidden from its own picker once the toggle goes back off.
    if (watchedMgmtNet && !subset.some((n) => n.id === watchedMgmtNet)) {
      const sel = networkById.get(watchedMgmtNet);
      if (sel) return [...subset, sel];
    }
    return subset;
  })();

  // Intercept a site change: if the chosen management network belongs to the
  // old site, defer behind a confirmation that clears it.
  const handleSiteChange = (newSiteId: string) => {
    const lost: string[] = [];
    if (newSiteId && watchedMgmtNet) {
      const net = networkById.get(watchedMgmtNet);
      if (net && net.site_id !== newSiteId) {
        lost.push(`Management network · ${net.subnet}`);
      }
    }
    siteGuard.request({
      siteName: sites.find((s) => s.id === newSiteId)?.name,
      lostItems: lost,
      apply: () => {
        setValue("site_id", newSiteId, { shouldValidate: true });
        if (lost.length) setValue("management_network_id", "");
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
      reset(appliance ? fromAppliance(appliance) : { ...emptyForm(), site_id: siteId });
    }
  }, [isOpen, appliance, reset, defaultSiteId]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const mgmtIp = values.management_ip.trim() || null;
      const mgmtMac = values.management_mac.trim() || null;
      const mgmtNet = values.management_network_id || null;

      if (isEdit) {
        return updateAppliance(appliance!.id, {
          name: values.name.trim(),
          model: values.model.trim() || null,
          description: values.description.trim() || null,
          site_id: values.site_id,
          management_ip: mgmtIp,
          management_mac: mgmtMac,
          management_network_id: mgmtNet,
          // Replace semantics — only meaningful for APs.
          ...(values.kind === "ap" ? { wifi_ids: values.wifi_ids } : {}),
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
        management_ip: mgmtIp,
        management_mac: mgmtMac,
        management_network_id: mgmtNet,
        wifi_ids: values.kind === "ap" ? values.wifi_ids : [],
      });
    },
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ["appliances"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // The site overview aggregates this (allocation, hosts, appliances).
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      // A cabled host interface shows the appliance's name and kind.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      onClose();
      if (!isEdit) onCreated?.(saved);
    },
  });

  return (
    <>
      <Modal
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        size="2xl"
      >
        {(close) => (
          <>
            <ModalHeader
              title={isEdit ? "Edit appliance" : "New appliance"}
              context={
                isEdit ? (
                  <>
                    <span className="font-mono">{appliance!.name}</span>
                    {siteNameById.get(appliance!.site_id) && <> · {siteNameById.get(appliance!.site_id)}</>}
                  </>
                ) : (
                  "A router, a switch or an access point at one site"
                )
              }
            />

            <ModalBody className="py-5">
              <form
                id="appliance-form"
                onSubmit={handleSubmit((values) => mutation.mutate(values))}
                className="flex flex-col gap-5"
              >
                <ModalSection title="Identity">
                  {/* Kind. Immutable once created: a read-only chip then. */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className={`${fieldLabel} mb-0`}>Type</span>
                    {isEdit ? (
                      <KindChip kind={appliance!.kind} />
                    ) : (
                      <Controller
                        control={control}
                        name="kind"
                        render={({ field }) => (
                          <Segmented<ApplianceKind>
                            label="Appliance type"
                            value={field.value}
                            onChange={field.onChange}
                            size="sm"
                            options={APPLIANCE_KINDS.map((k) => {
                              const Icon = KIND_META[k].icon;
                              return {
                                id: k,
                                label: KIND_META[k].label,
                                icon: <Icon size={12} aria-hidden />,
                              };
                            })}
                          />
                        )}
                      />
                    )}
                  </div>

                  {/* Name */}
                  <div>
                    <label htmlFor="appliance-name" className={fieldLabel}>
                      Name
                    </label>
                    <Controller
                      control={control}
                      name="name"
                      render={({ field }) => (
                        <TextInput
                          {...field}
                          id="appliance-name"
                          aria-label="Name"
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

                  {/* Model */}
                  <div>
                    <label htmlFor="appliance-model" className={fieldLabel}>
                      Model{" "}
                      <span className={fieldLabelSuffix}>
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="model"
                      render={({ field }) => (
                        <TextInput
                          {...field}
                          id="appliance-model"
                          aria-label="Model"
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
                          id="appliance-description"
                          aria-label="Description"
                          minRows={2}
                        />
                      )}
                    />
                  </div>

                  {/* Site */}
                  <div>
                    <label htmlFor="appliance-site" className={fieldLabel}>
                      Site
                    </label>
                    <Controller
                      control={control}
                      name="site_id"
                      render={({ field }) => (
                        <EntityAutocomplete<Site>
                          id="appliance-site"
                          ariaLabel="Site"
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
                          placeholder="Select a site"
                          emptyPlaceholder="No sites yet — create one first"
                          isInvalid={!!errors.site_id}
                          errorMessage={errors.site_id?.message}
                        />
                      )}
                    />
                  </div>
                </ModalSection>

                <ModalSection title="Management">
                  {/* Management IP + MAC */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="appliance-ip" className={fieldLabel}>
                        IP{" "}
                        <span className={fieldLabelSuffix}>
                          (optional)
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="management_ip"
                        render={({ field }) => (
                          <TextInput
                            {...field}
                            id="appliance-ip"
                            aria-label="Management IP"
                            isInvalid={!!errors.management_ip}
                            errorMessage={errors.management_ip?.message}
                            inputClassName="font-mono"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck="false"
                          />
                        )}
                      />
                      {!errors.management_ip && (
                        <IpHint
                          ip={watchedMgmtIp}
                          network={networkById.get(watchedMgmtNet ?? "")}
                          role="appliance"
                          self={{ applianceId: appliance?.id }}
                        />
                      )}
                    </div>
                    <div>
                      <label htmlFor="appliance-mac" className={fieldLabel}>
                        MAC{" "}
                        <span className={fieldLabelSuffix}>
                          (optional)
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="management_mac"
                        render={({ field }) => (
                          <TextInput
                            {...field}
                            id="appliance-mac"
                            aria-label="Management MAC"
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

                  {/* Management network */}
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <label
                        htmlFor="appliance-network"
                        className={`${fieldLabel} mb-0`}
                      >
                        Network{" "}
                        <span className={fieldLabelSuffix}>
                          (optional)
                        </span>
                      </label>
                      <ShowAllSitesToggle
                        isSelected={showAllSites}
                        onValueChange={setShowAllSites}
                      />
                    </div>
                    <Controller
                      control={control}
                      name="management_network_id"
                      render={({ field }) => (
                        <EntityAutocomplete<Network>
                          id="appliance-network"
                          ariaLabel="Management network"
                          items={scopedNetworks}
                          value={field.value}
                          onChange={(id) => field.onChange(id ?? "")}
                          getKey={(n) => n.id}
                          searchText={(n) =>
                            networkSearchText(n, siteNameById.get(n.site_id))
                          }
                          getLabel={networkLabel}
                          inputClassName="font-mono"
                          sortBy={(a, b) =>
                            a.subnet.localeCompare(b.subnet, undefined, {
                              sensitivity: "base",
                            })
                          }
                          getTitle={(n) => (
                            <span className="font-mono">{n.subnet}</span>
                          )}
                          getDescription={(n) =>
                            // The site only once the picker spans sites.
                            networkDetail(n, showAllSites ? siteNameById.get(n.site_id) : undefined)
                          }
                          placeholder="No management network"
                          emptyPlaceholder="No networks yet"
                        />
                      )}
                    />
                  </div>
                </ModalSection>

                {/* AP only: Wi-Fi multi-select */}
                {watchedKind === "ap" && (
                  <ModalSection title="Wi-Fi">
                    <div>
                      <label htmlFor="appliance-wifis" className={fieldLabel}>
                        Networks broadcast{" "}
                        <span className={fieldLabelSuffix}>
                          (optional, select one or more)
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="wifi_ids"
                        render={({ field }) => (
                          <EntityMultiPicker<Wifi>
                            id="appliance-wifis"
                            ariaLabel="Wi-Fi networks"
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
                            placeholder="Add a Wi-Fi…"
                            emptyPlaceholder="No Wi-Fi networks yet"
                          />
                        )}
                      />
                    </div>
                  </ModalSection>
                )}

                {/* Create only: ports come from the layout, next (#177) */}
                {!isEdit && (
                  <div className="flex items-start gap-3 rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] px-4 py-3">
                    <LayoutGrid
                      size={16}
                      className="mt-0.5 shrink-0 text-link"
                      aria-hidden
                    />
                    <p className="text-xs text-default-500 leading-relaxed">
                      <span className="font-medium text-foreground">
                        Ports come next.
                      </span>{" "}
                      Once it is created, its front-panel layout opens: the
                      blocks you draw there become its ports.
                      {watchedKind === "ap" &&
                        " An access point's uplink is built in."}
                    </p>
                  </div>
                )}

                {/* Edit: the board lives on the appliance page (#167) */}
                {isEdit && (
                  <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 pl-1 text-[11px] text-default-500">
                    <LayoutGrid size={12} className="text-default-400" aria-hidden />
                    Ports, cables and bonds are edited on the appliance page.
                    {onEditLayout && canWrite && (
                      <button
                        type="button"
                        onClick={onEditLayout}
                        className="font-medium text-link hover:underline"
                      >
                        Edit layout
                      </button>
                    )}
                  </p>
                )}

                <ModalError>
                  {mutation.isError &&
                    formatApiError(mutation.error, {
                      conflict: "An appliance with this name already exists.",
                    })}
                </ModalError>
              </form>
            </ModalBody>

            <ModalFooter>
              <Button variant="outline" onPress={close}>
                Cancel
              </Button>
              <ReadOnlyTooltip show={!canWrite}>
                <Button
                  variant="primary"
                  type="submit"
                  form="appliance-form"
                  isLoading={isSubmitting || mutation.isPending}
                  isDisabled={!canWrite}
                >
                  {isEdit ? "Save changes" : "Create appliance"}
                </Button>
              </ReadOnlyTooltip>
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
