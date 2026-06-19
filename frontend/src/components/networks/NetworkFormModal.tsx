import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Chip,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Textarea,
  Tooltip,
} from "@heroui/react";
import { useForm, Controller, useWatch } from "react-hook-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

import { Network, NetworkCreate, Site, Wifi } from "@/api/schemas";
import {
  createNetwork,
  updateNetwork,
  deleteNetwork,
} from "@/api/endpoints/networks";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { UuidChip } from "@/components/common/UuidChip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { useTenant } from "@/auth/TenantContext";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { SiteFormModal } from "@/components/sites/SiteFormModal";
import { WifiFormModal } from "@/components/wifis/WifiFormModal";
import { isValidIPv4, isValidCidr, nthHost, lastHost } from "@/lib/net";

interface NetworkFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  network?: Network | null;
  sites: Site[];
  wifis: Wifi[];
  /** Fired with the freshly created network after a successful CREATE only. */
  onCreated?: (network: Network) => void;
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
  wifi_id: string;
}

const fieldLabel =
  "block text-[10px] uppercase tracking-[0.18em] text-default-500 font-medium pl-1 mb-1.5";

const inputClassNames = {
  inputWrapper:
    "bg-foreground/[0.03] border-foreground/[0.08] data-[hover=true]:border-foreground/[0.15] group-data-[focus=true]:border-primary/70 group-data-[focus=true]:bg-foreground/[0.05] data-[focus-visible=true]:!ring-0 data-[focus-visible=true]:!ring-offset-0 shadow-none",
  input: "text-sm placeholder:text-default-500",
};


const emptyForm = (): FormValues => ({
  subnet: "",
  description: "",
  gateway: "",
  dhcp_start: "",
  dhcp_end: "",
  dhcp_dns: [],
  vlan: "",
  site_id: "",
  wifi_id: "",
});

const fromNetwork = (n: Network): FormValues => ({
  subnet: n.subnet,
  description: n.description ?? "",
  gateway: n.gateway ?? "",
  dhcp_start: n.dhcp_start ?? "",
  dhcp_end: n.dhcp_end ?? "",
  dhcp_dns: n.dhcp_dns ?? [],
  vlan: n.vlan != null ? String(n.vlan) : "",
  site_id: n.site_id,
  wifi_id: n.wifi_id ?? "",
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
    wifi_id: values.wifi_id || null,
  };
  return payload;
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
  if (err instanceof Error) return err.message;
  return "Unknown error";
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
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const add = (raw: string) => {
    const ip = raw.trim();
    if (!ip) return;
    if (!isValidIPv4(ip)) {
      setError(`"${ip}" is not a valid IPv4 address`);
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
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((ip) => (
            <Chip
              key={ip}
              size="sm"
              variant="flat"
              onClose={disabled ? undefined : () => remove(ip)}
              classNames={{
                base: "h-7 bg-primary/15 border border-primary/30",
                content:
                  "text-[11px] font-medium tracking-wide text-primary-300 pl-1",
                closeButton:
                  "text-primary-300 hover:text-primary-200 opacity-70 hover:opacity-100",
              }}
            >
              {ip}
            </Chip>
          ))}
        </div>
      )}

      <Input
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          if (error) setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            add(draft);
          }
        }}
        onBlur={() => {
          if (draft.trim()) add(draft);
        }}
        isDisabled={disabled}
        placeholder="Add a DNS server and press Enter"
        aria-label="Add DNS server"
        variant="bordered"
        radius="md"
        isInvalid={!!error}
        errorMessage={error ?? undefined}
        classNames={inputClassNames}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck="false"
      />

      {!disabled && presets.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => add(p)}
              className="inline-flex items-center gap-1 rounded-full border border-foreground/[0.12] px-2.5 py-1 text-[11px] font-medium text-default-400 hover:text-primary-300 hover:border-primary/40 transition-colors"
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
}: NetworkFormModalProps) {
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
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

  useEffect(() => {
    if (isOpen) {
      reset(network ? fromNetwork(network) : emptyForm());
      setLocallyCreatedSites([]);
      setLocallyCreatedWifis([]);
    }
  }, [isOpen, network, reset]);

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

  // Smart defaults: when the subnet becomes a valid CIDR, propose a gateway
  // and DHCP range — but only into fields the user has left empty, so we never
  // clobber a value they typed (or an existing network's values in edit mode).
  const subnetValue = useWatch({ control, name: "subnet" });
  useEffect(() => {
    if (!subnetValue || !isValidCidr(subnetValue)) return;
    const suggest = (name: "gateway" | "dhcp_start" | "dhcp_end", v: string | null) => {
      if (!v) return;
      const current = getValues(name);
      if (current && current.trim() !== "") return;
      setValue(name, v, { shouldValidate: true });
    };
    suggest("gateway", nthHost(subnetValue, 1));
    suggest("dhcp_start", nthHost(subnetValue, 100) ?? nthHost(subnetValue, 1));
    suggest("dhcp_end", nthHost(subnetValue, 200) ?? lastHost(subnetValue));
  }, [subnetValue, getValues, setValue]);

  const mutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const payload = buildPayload(values);
      return isEdit
        ? updateNetwork(network!.id, payload)
        : createNetwork(payload);
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      if (!isEdit) onCreated?.(data);
      onClose();
    },
  });

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const deleteMutation = useMutation({
    mutationFn: async () => deleteNetwork(network!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["networks"] });
      queryClient.invalidateQueries({ queryKey: ["interfaces"] });
      setConfirmDeleteOpen(false);
      onClose();
    },
  });

  const onDeleteClick = () => {
    if (network) setConfirmDeleteOpen(true);
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        backdrop="blur"
        size="2xl"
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
              <ModalHeader className="flex flex-col gap-2 pb-4">
                <span className="text-[10px] uppercase tracking-[0.22em] text-primary-300 font-medium">
                  {isEdit ? "Edit network" : "New network"}
                </span>
                <span className="text-xl font-semibold tracking-tight font-mono leading-tight">
                  {isEdit ? network!.subnet : "Add a new network"}
                </span>
                {isEdit && network && (
                  <div className="pt-0.5">
                    <UuidChip value={network.id} truncate={false} />
                  </div>
                )}
              </ModalHeader>

              <ModalBody className="py-5">
                <form
                  id="network-form"
                  onSubmit={handleSubmit((values) => mutation.mutate(values))}
                  className="space-y-5"
                >
                  {/* Subnet */}
                  <div>
                    <label htmlFor="net-subnet" className={fieldLabel}>
                      Subnet (CIDR)
                    </label>
                    <Controller
                      control={control}
                      name="subnet"
                      rules={{
                        required: "Subnet is required",
                        pattern: {
                          value: /^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/,
                          message: "Must be valid CIDR (e.g. 192.168.1.0/24)",
                        },
                      }}
                      render={({ field }) => (
                        <Input
                          {...field}
                          id="net-subnet"
                          aria-label="Subnet"
                          variant="bordered"
                          radius="md"
                          isRequired
                          isInvalid={!!errors.subnet}
                          errorMessage={errors.subnet?.message}
                          classNames={inputClassNames}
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
                      Description{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
                    <Controller
                      control={control}
                      name="description"
                      render={({ field }) => (
                        <Textarea
                          {...field}
                          id="net-description"
                          aria-label="Description"
                          minRows={2}
                          variant="bordered"
                          radius="md"
                          classNames={inputClassNames}
                        />
                      )}
                    />
                  </div>

                  {/* Gateway + VLAN */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="net-gateway" className={fieldLabel}>
                        Gateway
                      </label>
                      <Controller
                        control={control}
                        name="gateway"
                        render={({ field }) => (
                          <Input
                            {...field}
                            id="net-gateway"
                            aria-label="Gateway"
                            variant="bordered"
                            radius="md"
                            isInvalid={!!errors.gateway}
                            errorMessage={errors.gateway?.message}
                            classNames={inputClassNames}
                          />
                        )}
                      />
                    </div>
                    <div>
                      <label htmlFor="net-vlan" className={fieldLabel}>
                        VLAN
                      </label>
                      <Controller
                        control={control}
                        name="vlan"
                        render={({ field }) => (
                          <Input
                            {...field}
                            id="net-vlan"
                            type="number"
                            min={1}
                            max={4094}
                            aria-label="VLAN"
                            variant="bordered"
                            radius="md"
                            isInvalid={!!errors.vlan}
                            errorMessage={errors.vlan?.message}
                            classNames={inputClassNames}
                          />
                        )}
                      />
                    </div>
                  </div>

                  {/* DHCP range */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="net-dhcp-start" className={fieldLabel}>
                        DHCP start
                      </label>
                      <Controller
                        control={control}
                        name="dhcp_start"
                        render={({ field }) => (
                          <Input
                            {...field}
                            id="net-dhcp-start"
                            aria-label="DHCP start"
                            variant="bordered"
                            radius="md"
                            classNames={inputClassNames}
                          />
                        )}
                      />
                    </div>
                    <div>
                      <label htmlFor="net-dhcp-end" className={fieldLabel}>
                        DHCP end
                      </label>
                      <Controller
                        control={control}
                        name="dhcp_end"
                        render={({ field }) => (
                          <Input
                            {...field}
                            id="net-dhcp-end"
                            aria-label="DHCP end"
                            variant="bordered"
                            radius="md"
                            classNames={inputClassNames}
                          />
                        )}
                      />
                    </div>
                  </div>

                  {/* DNS */}
                  <div>
                    <label className={fieldLabel}>
                      DNS servers{" "}
                      <span className="text-default-500 normal-case tracking-normal">
                        (optional)
                      </span>
                    </label>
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

                  <div className="border-t border-foreground/[0.05] pt-5 space-y-5">
                    {/* Site (required) */}
                    <div>
                      <label htmlFor="net-site" className={fieldLabel}>
                        Site
                      </label>
                      <Controller
                        control={control}
                        name="site_id"
                        rules={{ required: "Site is required" }}
                        render={({ field }) => (
                          <EntityAutocomplete<Site>
                            id="net-site"
                            ariaLabel="Site"
                            isRequired
                            items={allSites}
                            value={field.value}
                            onChange={(id) => field.onChange(id ?? "")}
                            onCreateNew={
                              canWrite ? () => setSiteModalOpen(true) : undefined
                            }
                            createLabel="Create new site"
                            getKey={(s) => s.id}
                            // Kept clean — extra context (public_subnet,
                            // coords) lives in the dropdown row's
                            // `description` slot instead. textValue is
                            // also what HeroUI shows in the trigger once
                            // an item is picked, so anything beyond the
                            // primary identifier pollutes that.
                            searchText={(s) => s.name}
                            sortBy={(a, b) =>
                              a.name.localeCompare(b.name, undefined, {
                                sensitivity: "base",
                              })
                            }
                            getTitle={(s) => s.name}
                            getDescription={(s) => {
                              const parts = [
                                s.public_subnet,
                                `${s.latitude.toFixed(3)}, ${s.longitude.toFixed(3)}`,
                              ].filter(Boolean) as string[];
                              return parts.length > 0
                                ? parts.join("  ·  ")
                                : undefined;
                            }}
                            placeholder="Select a site"
                            emptyPlaceholder="No sites yet — create one first"
                            isInvalid={!!errors.site_id}
                            errorMessage={errors.site_id?.message}
                          />
                        )}
                      />
                    </div>

                    {/* Wi-Fi (optional) */}
                    <div>
                      <label htmlFor="net-wifi" className={fieldLabel}>
                        Wi-Fi{" "}
                        <span className="text-default-500 normal-case tracking-normal">
                          (optional)
                        </span>
                      </label>
                      <Controller
                        control={control}
                        name="wifi_id"
                        render={({ field }) => (
                          <EntityAutocomplete<Wifi>
                            id="net-wifi"
                            ariaLabel="Wi-Fi"
                            items={allWifis}
                            value={field.value}
                            onChange={(id) => field.onChange(id ?? "")}
                            onCreateNew={
                              canWrite ? () => setWifiModalOpen(true) : undefined
                            }
                            createLabel="Create new Wi-Fi"
                            getKey={(w) => w.id}
                            searchText={(w) => w.ssid}
                            sortBy={(a, b) =>
                              a.ssid.localeCompare(b.ssid, undefined, {
                                sensitivity: "base",
                              })
                            }
                            getTitle={(w) => w.ssid}
                            getDescription={(w) => {
                              const parts = [w.security, w.band].filter(
                                Boolean
                              ) as string[];
                              return parts.length > 0
                                ? parts.join("  ·  ")
                                : undefined;
                            }}
                            placeholder="Select a Wi-Fi (optional)"
                            emptyPlaceholder="No Wi-Fi networks yet"
                          />
                        )}
                      />
                    </div>
                  </div>

                  {mutation.isError && (
                    <div className="rounded-lg bg-danger/10 border border-danger/20 px-3 py-2 text-xs text-danger">
                      {formatApiError(mutation.error)}
                    </div>
                  )}

                  {isEdit && network && (
                    <div className="pt-4 mt-1 border-t border-foreground/[0.05] grid grid-cols-2 gap-4">
                      <Tooltip
                        content={format(new Date(network.created_at), "PPpp")}
                        delay={300}
                        radius="md"
                        classNames={{
                          content:
                            "bg-content1/95 border border-foreground/[0.08]",
                        }}
                      >
                        <div className="flex flex-col gap-1 cursor-default">
                          <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
                            Created
                          </span>
                          <span className="text-sm text-default-500 leading-tight">
                            {formatDistanceToNow(new Date(network.created_at), {
                              addSuffix: true,
                            })}
                          </span>
                        </div>
                      </Tooltip>
                      <Tooltip
                        content={format(new Date(network.updated_at), "PPpp")}
                        delay={300}
                        radius="md"
                        classNames={{
                          content:
                            "bg-content1/95 border border-foreground/[0.08]",
                        }}
                      >
                        <div className="flex flex-col gap-1 cursor-default">
                          <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
                            Updated
                          </span>
                          <span className="text-sm text-default-500 leading-tight">
                            {formatDistanceToNow(new Date(network.updated_at), {
                              addSuffix: true,
                            })}
                          </span>
                        </div>
                      </Tooltip>
                    </div>
                  )}
                </form>
              </ModalBody>

              <ModalFooter className="pt-4 flex items-center justify-between">
                <div>
                  {isEdit && (
                    <ReadOnlyTooltip show={!canWrite}>
                      <Button
                        type="button"
                        variant="light"
                        color="danger"
                        className="!rounded-2xl"
                        startContent={<Trash2 size={14} />}
                        isLoading={deleteMutation.isPending}
                        isDisabled={!canWrite}
                        onPress={onDeleteClick}
                      >
                        Delete
                      </Button>
                    </ReadOnlyTooltip>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Button variant="light" className="!rounded-2xl" onPress={close}>
                    Cancel
                  </Button>
                  <ReadOnlyTooltip show={!canWrite}>
                    <Button
                      type="submit"
                      form="network-form"
                      color="primary"
                      className="!rounded-2xl shadow-glow-sm font-medium"
                      isLoading={isSubmitting || mutation.isPending}
                      isDisabled={!canWrite}
                    >
                      {isEdit ? "Save changes" : "Create network"}
                    </Button>
                  </ReadOnlyTooltip>
                </div>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={network ? `Delete "${network.subnet}"?` : "Delete network?"}
        description={
          <>
            This will permanently remove the network and{" "}
            <span className="text-foreground font-medium">cascade-delete</span>{" "}
            all interfaces inside it. This action cannot be undone.
          </>
        }
        confirmLabel="Delete network"
        cancelLabel="Cancel"
        variant="danger"
        icon={<Trash2 size={18} strokeWidth={2} />}
        isLoading={deleteMutation.isPending}
      />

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

      <WifiFormModal
        isOpen={wifiModalOpen}
        onClose={() => setWifiModalOpen(false)}
        onCreated={(createdWifi) => {
          queryClient.invalidateQueries({ queryKey: ["wifis"] });
          setLocallyCreatedWifis((prev) => [...prev, createdWifi]);
          setValue("wifi_id", createdWifi.id, {
            shouldValidate: true,
            shouldDirty: true,
          });
          setWifiModalOpen(false);
        }}
      />
    </>
  );
}
