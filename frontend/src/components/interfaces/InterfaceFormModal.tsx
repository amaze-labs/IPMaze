import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Switch,
} from "@heroui/react";
import { useForm, useWatch, Controller } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Addressing, Interface, InterfaceCreate, Network } from "@/api/schemas";
import {
  createInterface,
  updateInterface,
} from "@/api/endpoints/interfaces";
import { listSites } from "@/api/endpoints/sites";
import { getNextIp } from "@/api/endpoints/networks";
import { ApiError } from "@/api/client";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";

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
  hostSiteId?: string | null;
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

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};


const emptyForm = (): FormValues => ({
  name: "",
  ip: "",
  mac: "",
  network_id: "",
  tagged: false,
  addressing: "static",
});

const fromInterface = (i: Interface): FormValues => ({
  name: i.name,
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
    name: values.name.trim(),
    ip: outboundIp(values),
    mac: values.mac.trim() || null,
    network_id: values.network_id || null,
    host_id: hostId,
    tagged: values.tagged,
    addressing: values.addressing,
  };
}

function formatApiError(err: unknown): string {
  if (err instanceof ApiError && err.status === 422 && err.detail) {
    const detailArr = (err.detail as { detail?: unknown }).detail;
    if (Array.isArray(detailArr)) {
      return detailArr
        .map((d: { loc?: unknown; msg?: string }) => {
          const loc = Array.isArray(d.loc) ? d.loc[d.loc.length - 1] : "field";
          return `${loc}: ${d.msg}`;
        })
        .join("  ·  ");
    }
  }
  if (err instanceof ApiError && err.status === 409) {
    return "An interface with this IP already exists in this network.";
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export function InterfaceFormModal({
  isOpen,
  onClose,
  hostId,
  iface,
  networks,
  hostSiteId,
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

  // Once the host is on a site (it has ≥1 networked interface), only that
  // site's networks are offered; otherwise all networks.
  const networkItems = useMemo(
    () =>
      hostSiteId ? networks.filter((n) => n.site_id === hostSiteId) : networks,
    [networks, hostSiteId]
  );

  // The IP field is only meaningful with a network selected AND a static
  // assignment — a DHCP lease is not ours to write down.
  const networkWatch = useWatch({ control, name: "network_id" }) ?? "";
  const addressingWatch =
    (useWatch({ control, name: "addressing" }) as Addressing | undefined) ??
    "static";
  const ipEditable = addressingWatch === "static" && !!networkWatch;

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

  // Kept to just the subnet — extra context (site name, VLAN) lives
  // in the dropdown row's `description` slot instead. textValue is
  // what HeroUI shows in the trigger after pick, so anything else
  // would pollute that display.
  const networkSearchText = (n: Network) => n.subnet;

  return (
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
            <ModalHeader className="flex flex-col gap-0.5 pb-4">
              <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                {isEdit ? "Edit interface" : "New interface"}
              </span>
              <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
                {isEdit
                  ? iface?.name ?? stagedValues?.name ?? "Edit interface"
                  : "Add a new interface"}
              </span>
            </ModalHeader>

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
                className="space-y-5"
              >
                {/* Name */}
                <div>
                  <label htmlFor="iface-name" className={fieldLabel}>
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
                        id="iface-name"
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

                {/* Network */}
                <div>
                  <label htmlFor="iface-network" className={fieldLabel}>
                    Network{" "}
                    <span className="text-default-500 normal-case tracking-normal">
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
                        searchText={networkSearchText}
                        sortBy={(a, b) =>
                          a.subnet.localeCompare(b.subnet, undefined, {
                            sensitivity: "base",
                          })
                        }
                        getTitle={(n) => (
                          <span className="font-mono">{n.subnet}</span>
                        )}
                        getDescription={(n) => {
                          const siteName = siteNameById.get(n.site_id);
                          const parts = [
                            siteName,
                            n.vlan != null ? `VLAN ${n.vlan}` : null,
                          ].filter(Boolean) as string[];
                          return parts.length > 0
                            ? parts.join("  ·  ")
                            : undefined;
                        }}
                        placeholder="No network"
                        emptyPlaceholder="No networks yet — create one first"
                      />
                    )}
                  />
                </div>

                {/* Addressing — what a missing IP means here (#134). */}
                <div>
                  <label className={fieldLabel}>Addressing</label>
                  <Controller
                    control={control}
                    name="addressing"
                    render={({ field }) => (
                      <div
                        role="radiogroup"
                        aria-label="Addressing"
                        className="grid grid-cols-3 gap-1.5"
                      >
                        {ADDRESSING_MODES.map((m) => {
                          const active = field.value === m.value;
                          return (
                            <button
                              key={m.value}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              title={m.hint}
                              onClick={() => {
                                field.onChange(m.value);
                                if (m.value === "static") {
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
                              className={
                                "rounded-lg border px-2 py-2 text-center text-xs transition-colors " +
                                (active
                                  ? "border-primary/50 bg-primary/10 text-foreground"
                                  : "border-foreground/[0.08] bg-foreground/[0.02] text-default-500 hover:text-foreground hover:bg-foreground/[0.04]")
                              }
                            >
                              {m.label}
                            </button>
                          );
                        })}
                      </div>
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
                      <span className="text-default-500 normal-case tracking-normal">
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
                        <Input
                          {...field}
                          id="iface-ip"
                          aria-label="IP address"
                          variant="bordered"
                          radius="md"
                          // No network, or an address we don't own ⇒ the
                          // field is not ours to fill.
                          isDisabled={!ipEditable}
                          isInvalid={!!errors.ip}
                          errorMessage={errors.ip?.message}
                          classNames={inputClassNames}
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
                        Network is full — enter an IP manually.
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="iface-mac" className={fieldLabel}>
                      MAC{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="mac"
                      render={({ field }) => (
                        <Input
                          {...field}
                          id="iface-mac"
                          aria-label="MAC address"
                          variant="bordered"
                          radius="md"
                          isInvalid={!!errors.mac}
                          errorMessage={errors.mac?.message}
                          classNames={inputClassNames}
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
                      <div className="flex items-center justify-between gap-4 p-4 rounded-2xl bg-foreground/[0.03] border border-foreground/[0.06]">
                        <div className="leading-tight">
                          <p className="text-sm font-medium">Tagged</p>
                          <p className="text-xs text-default-500 mt-0.5">
                            Traffic arrives with a VLAN tag (802.1Q). Leave off for untagged / access traffic.
                          </p>
                        </div>
                        <Switch
                          size="md"
                          color="primary"
                          isSelected={!!field.value}
                          onValueChange={field.onChange}
                          aria-label="Tagged"
                        />
                      </div>
                    )}
                  />
                </div>

                {mutation.isError && (
                  <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                    {formatApiError(mutation.error)}
                  </div>
                )}
              </form>
            </ModalBody>

            <ModalFooter className="pt-4">
              <Button variant="light" className="!rounded-2xl" onPress={close}>
                Cancel
              </Button>
              <ReadOnlyTooltip show={!canWrite}>
                <Button
                  type="submit"
                  form="interface-form"
                  color="primary"
                  className="!rounded-2xl shadow-glow-sm font-medium"
                  isLoading={isSubmitting || mutation.isPending}
                  isDisabled={!canWrite}
                >
                  {isEdit ? "Save changes" : "Create interface"}
                </Button>
              </ReadOnlyTooltip>
            </ModalFooter>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
