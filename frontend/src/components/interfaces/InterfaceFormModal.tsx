import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch, Controller } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Addressing, Interface, InterfaceCreate, Network } from "@/api/schemas";
import {
  createInterface,
  updateInterface,
} from "@/api/endpoints/interfaces";
import { listSites } from "@/api/endpoints/sites";
import { listHosts } from "@/api/endpoints/hosts";
import { getNextIp } from "@/api/endpoints/networks";
import { ApiError, formatApiError } from "@/api/client";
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
  ModalError,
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
const ADDRESSING_MODES: {
  value: Addressing;
  label: string;
  hint: string;
}[] = [
  { value: "static", label: "Static", hint: "You assign the address" },
  { value: "dhcp", label: "DHCP", hint: "A server on the network assigns it" },
  { value: "none", label: "No address", hint: "Bridge member, uplink, trunk" },
];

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
      "A network interface"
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
            title={isEdit ? "Edit interface" : "New interface"}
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
                  Name{" "}
                  <span className={fieldLabelSuffix}>
                    (optional)
                  </span>
                </label>
                {/* Optional (#201): a printer or a phone exposes no
                    interface name. Left blank, it is called by its
                    network or MAC — never by an invented one. */}
                <Controller
                  control={control}
                  name="name"
                  rules={{
                    maxLength: { value: 120, message: "Max 120 characters" },
                  }}
                  render={({ field }) => (
                    <TextInput
                      {...field}
                      id="iface-name"
                      aria-label="Name"
                      placeholder="e.g. eth0 — leave blank if the device doesn't say"
                      isInvalid={!!errors.name}
                      errorMessage={errors.name?.message}
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck="false"
                    />
                  )}
                />
              </div>

              <ModalSection title="Addressing">
                {/* Network */}
                <div>
                  <label htmlFor="iface-network" className={fieldLabel}>
                    Network{" "}
                    <span className={fieldLabelSuffix}>
                      (optional)
                    </span>
                  </label>
                  <Controller
                    control={control}
                    name="network_id"
                    render={({ field }) => (
                      <EntityAutocomplete<Network>
                        id="iface-network"
                        ariaLabel="Network"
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
                          a.subnet.localeCompare(b.subnet, undefined, {
                            sensitivity: "base",
                          })
                        }
                        getTitle={(n) => (
                          <span className="font-mono">{n.subnet}</span>
                        )}
                        getDescription={(n) => networkDetail(n, siteNameById.get(n.site_id))}
                        placeholder="No network"
                        emptyPlaceholder="No networks yet — create one first"
                      />
                    )}
                  />
                </div>

                {/* Addressing — what a missing IP means here (#134). */}
                <div>
                  <label className={fieldLabel}>Mode</label>
                  <Controller
                    control={control}
                    name="addressing"
                    render={({ field }) => (
                      <Segmented<Addressing>
                        label="Addressing"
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
                          id: m.value,
                          label: m.label,
                        }))}
                      />
                    )}
                  />
                  <p className="text-[11px] text-default-500/80 mt-1.5 pl-1">
                    {
                      ADDRESSING_MODES.find((m) => m.value === addressingWatch)
                        ?.hint
                    }
                  </p>
                </div>

                {/* IP + MAC */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="iface-ip" className={fieldLabel}>
                      IP address{" "}
                      <span className={fieldLabelSuffix}>
                        (optional)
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
                          message: "Must be a valid IPv4",
                        },
                      }}
                      render={({ field }) => (
                        <TextInput
                          {...field}
                          id="iface-ip"
                          aria-label="IP address"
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
                              ? "Assigned by DHCP"
                              : addressingWatch === "none"
                                ? "No address"
                                : networkWatch
                                  ? undefined
                                  : "Select a network first"
                          }
                        />
                      )}
                    />
                    {networkFull && (
                      <p className="text-xs text-warning mt-1 pl-1">
                        No free static address — enter an IP manually.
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
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="mac"
                      render={({ field }) => (
                        <TextInput
                          {...field}
                          id="iface-mac"
                          aria-label="MAC address"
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
                          <p className="text-sm font-medium">Tagged</p>
                          <p className="text-xs text-default-500 mt-0.5">
                            Traffic arrives with a VLAN tag (802.1Q). Leave off for untagged / access traffic.
                          </p>
                        </div>
                        <ToggleSwitch
                          size="md"
                          isSelected={!!field.value}
                          onValueChange={field.onChange}
                          aria-label="Tagged"
                        />
                      </div>
                    )}
                  />
                </div>
              </ModalSection>

              <ModalError>
                {mutation.isError &&
                  formatApiError(mutation.error, {
                    conflict: "An interface with this IP already exists in this network.",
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
                type="submit"
                form="interface-form"
                variant="primary"
                isLoading={isSubmitting || mutation.isPending}
                isDisabled={!canWrite}
              >
                {isEdit ? "Save changes" : "Create interface"}
              </Button>
            </ReadOnlyTooltip>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
