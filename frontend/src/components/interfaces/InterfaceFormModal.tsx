import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch, Controller } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { Addressing, Interface, InterfaceCreate, Network } from "@/api/schemas";
import {
  createInterface,
  updateInterface,
} from "@/api/endpoints/interfaces";
import { listSites } from "@/api/endpoints/sites";
import { listHosts } from "@/api/endpoints/hosts";
import { getNextIp } from "@/api/endpoints/networks";
import { ApiError } from "@/api/client";
import { locale } from "@/i18n";
import { networkDetail, networkSearchText, networkLabel } from "@/lib/networks";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { IpHint } from "@/components/networks/IpHint";
import { Segmented } from "@/components/common/Segmented";
import { useTenant } from "@/auth/TenantContext";
import { Button } from "@/components/ui/Button";
import { TextInput, ToggleSwitch, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";

// The normalized values handed back when STAGING an interface during host
// creation (no host_id yet). Mirrors the persisted payload minus host_id.
export interface StagedInterfaceValues {
  name: string;
  // null = no IP (e.g. a NIC used only as a bridge/uplink). The form field
  // itself stays a string; only this outbound value coerces "" → null.
  ip: string | null;
  mac: string | null;
  // null = not on any network (in which case there is no IP either).
  network_id: string | null;
  tagged: boolean;
  // Which of the three meanings a missing IP has (#134).
  addressing: Addressing;
}

interface InterfaceFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  // Optional: absent in "staging" mode (host doesn't exist yet).
  hostId?: string;
  iface?: Interface | null;
  networks: Network[];
  // The host's site (derived by the caller from the host's networked
  // interfaces). When set, the network picker is filtered to it; null = the
  // host has no networked interface yet, so all networks are offered.
  // When provided, the modal does NOT hit the API on submit — it hands the
  // validated values back to the caller to stage in local state, then closes.
  onStage?: (values: StagedInterfaceValues) => void;
  // Prefill when editing a not-yet-saved (staged) interface.
  stagedValues?: StagedInterfaceValues | null;
}

interface FormValues {
  name: string;
  ip: string;
  mac: string;
  network_id: string;
  tagged: boolean;
  addressing: Addressing;
}

/** The three addressing modes, in the order they appear in the picker. */
const ADDRESSING_MODES: Addressing[] = ["static", "dhcp", "none"];

const emptyForm = (): FormValues => ({
  name: "",
  ip: "",
  mac: "",
  network_id: "",
  tagged: false,
  addressing: "static",
});

const fromInterface = (i: Interface): FormValues => ({
  name: i.name ?? "",
  ip: i.ip ?? "",
  mac: i.mac ?? "",
  network_id: i.network_id ?? "",
  tagged: !!i.tagged,
  addressing: i.addressing ?? "static",
});

const fromStaged = (s: StagedInterfaceValues): FormValues => ({
  name: s.name,
  ip: s.ip ?? "",
  mac: s.mac ?? "",
  network_id: s.network_id ?? "",
  tagged: !!s.tagged,
  addressing: s.addressing ?? "static",
});

// No network ⇒ no IP, and only a `static` interface carries one at all: the
// form keeps network_id/ip as strings, and the outbound value is where "" → null
// and the addressing rules are applied, so the API never sees a contradiction.
const outboundIp = (values: FormValues): string | null =>
  values.addressing === "static" && values.network_id
    ? values.ip.trim() || null
    : null;

const toStaged = (values: FormValues): StagedInterfaceValues => ({
  name: values.name.trim(),
  ip: outboundIp(values),
  mac: values.mac.trim() || null,
  network_id: values.network_id || null,
  tagged: values.tagged,
  addressing: values.addressing,
});

function buildPayload(values: FormValues, hostId: string): InterfaceCreate {
  return {
    // Blank = no name recorded (#201): most devices expose none.
    name: values.name.trim() || null,
    ip: outboundIp(values),
    mac: values.mac.trim() || null,
    network_id: values.network_id || null,
    host_id: hostId,
    tagged: values.tagged,
    addressing: values.addressing,
  };
}

export function InterfaceFormModal({
  isOpen,
  onClose,
  hostId,
  iface,
  networks,
  onStage,
  stagedValues,
}: InterfaceFormModalProps) {
  const { t } = useTranslation(["hosts", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  // "Edit" covers both a persisted interface and a staged (not-yet-saved) one.
  const isEdit = !!iface || !!stagedValues;
  // Set when the picked network is full (next-ip returned 409): we leave the IP
  // empty and let the user type one manually.
  const [networkFull, setNetworkFull] = useState(false);

  const {
    control,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ defaultValues: emptyForm() });

  // Every network, whatever site it belongs to (#138): a silent filter whose
  // only visible trace was an escape hatch made the list look arbitrary.
  const networkItems = networks;

  // The IP field is only meaningful with a network selected AND a static
  // assignment — a DHCP lease is not ours to write down.
  const networkWatch = useWatch({ control, name: "network_id" }) ?? "";
  const addressingWatch =
    (useWatch({ control, name: "addressing" }) as Addressing | undefined) ??
    "static";
  const ipEditable = addressingWatch === "static" && !!networkWatch;
  const ipWatch = useWatch({ control, name: "ip" }) ?? "";

  // Authoritative "next free IP" — auto-fills (overwriting) the IP on every
  // network selection change. 409 ⇒ network full, leave IP blank for manual
  // entry.
  const nextIpMutation = useMutation({
    meta: { errorToast: false }, // its 409 IS the "network full" hint (#287)
    mutationFn: (networkId: string) => getNextIp(networkId),
    onSuccess: (res) => {
      setNetworkFull(false);
      setValue("ip", res.ip, { shouldValidate: true });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        setNetworkFull(true);
        setValue("ip", "", { shouldValidate: true });
      }
    },
  });

  useEffect(() => {
    if (isOpen) {
      setNetworkFull(false);
      // Prefill order: persisted edit → staged edit → empty.
      reset(
        iface
          ? fromInterface(iface)
          : stagedValues
            ? fromStaged(stagedValues)
            : emptyForm()
      );
    }
  }, [isOpen, iface, stagedValues, reset]);

  const mutation = useMutation({
    meta: { conflict: t("ifaceForm.conflict") },
    mutationFn: async (values: FormValues) => {
      // Only reached in persisted (non-staging) mode, where hostId is set.
      if (!hostId) throw new Error("hostId is required to save an interface");
      const payload = buildPayload(values, hostId);
      return isEdit
        ? updateInterface(iface!.id, payload)
        : createInterface(payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      // The site overview aggregates this (allocation, hosts, appliances).
      queryClient.invalidateQueries({ queryKey: ["sites"] });
      // The hosts overview rows (list, tree, detail) carry every interface.
      queryClient.invalidateQueries({ queryKey: ["hosts"] });
      onClose();
    },
  });

  // Sites are needed only to enrich each network row with the site name.
  // Cached across the app via React Query, so this is a free lookup.
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
  });
  const siteNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of sitesQuery.data ?? []) m.set(s.id, s.name);
    return m;
  }, [sitesQuery.data]);

  const searchNetwork = (n: Network) =>
    networkSearchText(n, siteNameById.get(n.site_id));

  // The host's name for the header, from the host list the host editor
  // already holds in the cache. Absent while staging (no host yet).
  const hostsQuery = useQuery({
    queryKey: ["hosts"],
    queryFn: listHosts,
    enabled: isOpen && !!hostId,
  });
  const hostName = hostId
    ? hostsQuery.data?.find((h) => h.id === hostId)?.hostname
    : undefined;
  const ifaceName = iface?.name ?? stagedValues?.name;
  const context =
    isEdit && ifaceName ? (
      hostName ? (
        <>
          <span className="font-mono">{hostName}</span> ·{" "}
          <span className="font-mono">{ifaceName}</span>
        </>
      ) : (
        <span className="font-mono">{ifaceName}</span>
      )
    ) : hostName ? (
      <span className="font-mono">{hostName}</span>
    ) : (
      t("ifaceForm.context")
    );

  return (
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
            title={isEdit ? t("ifaceForm.editTitle") : t("ifaceForm.newTitle")}
            context={context}
          />

          <ModalBody className="py-5">
            <form
              id="interface-form"
              onSubmit={handleSubmit((values) => {
                // Staging mode: hand validated values back, don't touch the
                // API (the host doesn't exist yet).
                if (onStage) {
                  onStage(toStaged(values));
                  onClose();
                  return;
                }
                mutation.mutate(values);
              })}
              className="flex flex-col gap-5"
            >
              {/* Name */}
              <div>
                <label htmlFor="iface-name" className={fieldLabel}>
                  {t("common:fields.name")}{" "}
                  <span className={fieldLabelSuffix}>
                    {t("form.optional")}
                  </span>
                </label>
                {/* Optional (#201): a printer or a phone exposes no
                    interface name. Left blank, it is called by its
                    network or MAC — never by an invented one. */}
                <Controller
                  control={control}
                  name="name"
                  rules={{
                    maxLength: { value: 120, message: t("ifaceForm.maxName") },
                  }}
                  render={({ field }) => (
                    <TextInput
                      {...field}
                      id="iface-name"
                      aria-label={t("common:fields.name")}
                      placeholder={t("ifaceForm.namePlaceholder")}
                      isInvalid={!!errors.name}
                      errorMessage={errors.name?.message}
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck="false"
                    />
                  )}
                />
              </div>

              <ModalSection title={t("ifaceTable.addressing")}>
                {/* Network */}
                <div>
                  <label htmlFor="iface-network" className={fieldLabel}>
                    {t("common:fields.network")}{" "}
                    <span className={fieldLabelSuffix}>
                      {t("form.optional")}
                    </span>
                  </label>
                  <Controller
                    control={control}
                    name="network_id"
                    render={({ field }) => (
                      <EntityAutocomplete<Network>
                        id="iface-network"
                        ariaLabel={t("common:fields.network")}
                        items={networkItems}
                        value={field.value}
                        onChange={(id) => {
                          const nid = id ?? "";
                          field.onChange(nid);
                          setNetworkFull(false);
                          if (nid && addressingWatch === "static") {
                            // Auto-fill (overwrite) the IP with the next free
                            // address for the chosen network. Suppressed for
                            // DHCP: the address is not ours to pick, and
                            // filling it in was exactly what forced people to
                            // delete it again (#134).
                            nextIpMutation.mutate(nid);
                          } else {
                            // No network, or no address of our own ⇒ no IP.
                            setValue("ip", "", { shouldValidate: true });
                          }
                        }}
                        getKey={(n) => n.id}
                        searchText={searchNetwork}
                        getLabel={networkLabel}
                        inputClassName="font-mono"
                        sortBy={(a, b) =>
                          a.subnet.localeCompare(b.subnet, locale(), {
                            sensitivity: "base",
                          })
                        }
                        getTitle={(n) => (
                          <span className="font-mono">{n.subnet}</span>
                        )}
                        getDescription={(n) => networkDetail(n, siteNameById.get(n.site_id))}
                        placeholder={t("form.noNetwork")}
                        emptyPlaceholder={t("form.noNetworks")}
                      />
                    )}
                  />
                </div>

                {/* Addressing — what a missing IP means here (#134). */}
                <div>
                  <label className={fieldLabel}>{t("bondForm.modeLabel")}</label>
                  <Controller
                    control={control}
                    name="addressing"
                    render={({ field }) => (
                      <Segmented<Addressing>
                        label={t("ifaceTable.addressing")}
                        value={field.value}
                        onChange={(v) => {
                          field.onChange(v);
                          if (v === "static") {
                            // Coming back to static with a network
                            // chosen: offer the next free address again.
                            if (networkWatch) {
                              nextIpMutation.mutate(networkWatch);
                            }
                          } else {
                            setValue("ip", "", { shouldValidate: true });
                            setNetworkFull(false);
                          }
                        }}
                        options={ADDRESSING_MODES.map((m) => ({
                          id: m,
                          label: t(`ifaceForm.addressing.${m}.label`),
                        }))}
                      />
                    )}
                  />
                  <p className="text-[11px] text-default-500/80 mt-1.5 pl-1">
                    {t(`ifaceForm.addressing.${addressingWatch}.hint`)}
                  </p>
                </div>

                {/* IP + MAC */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="iface-ip" className={fieldLabel}>
                      {t("form.ipLabel")}{" "}
                      <span className={fieldLabelSuffix}>
                        {t("form.optional")}
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="ip"
                      rules={{
                        pattern: {
                          // Allow an empty field; only enforce IPv4 shape when
                          // a value is present.
                          value: /^(?:\d{1,3}(?:\.\d{1,3}){3})?$/,
                          message: t("form.ipInvalid"),
                        },
                      }}
                      render={({ field }) => (
                        <TextInput
                          {...field}
                          id="iface-ip"
                          aria-label={t("form.ipLabel")}
                          inputClassName="font-mono"
                          // No network, or an address we don't own ⇒ the
                          // field is not ours to fill.
                          isDisabled={!ipEditable}
                          isInvalid={!!errors.ip}
                          errorMessage={errors.ip?.message}
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck="false"
                          placeholder={
                            addressingWatch === "dhcp"
                              ? t("ifaceForm.assignedByDhcp")
                              : addressingWatch === "none"
                                ? t("ifaceForm.addressing.none.label")
                                : networkWatch
                                  ? undefined
                                  : t("form.selectNetworkFirst")
                          }
                        />
                      )}
                    />
                    {networkFull && (
                      <p className="text-xs text-warning mt-1 pl-1">
                        {t("form.networkFull")}
                      </p>
                    )}
                    {ipEditable && !errors.ip && (
                      <IpHint
                        ip={ipWatch}
                        network={networks.find((n) => n.id === networkWatch)}
                        role="interface"
                        self={{ interfaceId: iface?.id }}
                      />
                    )}
                  </div>
                  <div>
                    <label htmlFor="iface-mac" className={fieldLabel}>
                      MAC{" "}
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
                          id="iface-mac"
                          aria-label={t("ifaceForm.macAria")}
                          inputClassName="font-mono"
                          isInvalid={!!errors.mac}
                          errorMessage={errors.mac?.message}
                          autoCapitalize="off"
                          autoCorrect="off"
                          spellCheck="false"
                        />
                      )}
                    />
                  </div>
                </div>

                {/* Tagged switch */}
                <div>
                  <Controller
                    control={control}
                    name="tagged"
                    render={({ field }) => (
                      <div className="flex items-center justify-between gap-4">
                        <div className="leading-tight">
                          <p className="text-sm font-medium">{t("ifaceCells.tagged")}</p>
                          <p className="text-xs text-default-500 mt-0.5">
                            {t("ifaceForm.taggedHint")}
                          </p>
                        </div>
                        <ToggleSwitch
                          size="md"
                          isSelected={!!field.value}
                          onValueChange={field.onChange}
                          aria-label={t("ifaceCells.tagged")}
                        />
                      </div>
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
                form="interface-form"
                variant="primary"
                isLoading={isSubmitting || mutation.isPending}
                isDisabled={!canWrite}
              >
                {isEdit ? t("form.saveChanges") : t("ifaceForm.create")}
              </Button>
            </ReadOnlyTooltip>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
