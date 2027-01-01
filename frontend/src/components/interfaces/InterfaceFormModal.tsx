import { EthernetPort, Network as NetworkIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useForm, useWatch, Controller } from "react-hook-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import { Addressing, Interface, InterfaceCreate, type InterfaceUpdate, Network, type InterfaceMedia, type PortSpeed, hasOwnIp, isOnDhcp, portPoeAllowed } from "@/api/schemas";
import {
  createInterface,
  deleteInterfaceUplink,
  setInterfaceUplink,
  updateInterface,
} from "@/api/endpoints/interfaces";
import { getHostOverview, listHosts } from "@/api/endpoints/hosts";
import { getNextIp } from "@/api/endpoints/networks";
import { ApiError } from "@/api/client";
import { locale } from "@/i18n";
import { isMeshNetwork, networkDetail, networkSearchText } from "@/lib/networks";
import { extraPublicAddresses, invalidatePublicAddresses } from "@/lib/publicAddresses";
import type { FoundDevice } from "@/lib/scanFinds";
import { uplinkDraft, uplinkWrite, type UplinkDraft } from "@/lib/uplinks";
import { useNetworkPlace } from "@/lib/useNetworkPlace";
import { useSubnetLabel } from "@/lib/useSubnetLabel";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { PublicAddressesField, recordPublicAddresses, splitPublicAddresses, type PublicAddressesHandle } from "@/components/common/PublicAddressesField";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { UplinkFields } from "@/components/common/UplinkFields";
import { IpHint } from "@/components/networks/IpHint";
import { FoundLine } from "@/components/scan/FoundLine";
import { Segmented } from "@/components/common/Segmented";
import { usePathReady } from "@/components/inLine/PathFields";
import { PortTypeFields } from "@/components/interfaces/PortTypeFields";
import { PoeNeedSection } from "@/components/common/Poe";
import { useTenant } from "@/auth/TenantContext";
import { useSubnetCreate } from "@/components/networks/SubnetPicker";
import type { PoeSupply } from "@/lib/poe";
import { Button } from "@/components/ui/Button";
import { TextInput, ToggleSwitch, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalColumns,
  ModalError,
  ModalFooter,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";

interface InterfaceFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  hostId: string;
  iface?: Interface | null;
  networks: Network[];
  /** The host's site: where a network created from here starts. */
  siteId?: string | null;
  /** Create mode only: the device a scan found (#595), filled in. State of
   *  the page's, never an inline literal: a new object resets the form. */
  found?: FoundDevice | null;
  /** Saved, right before `onClose`. */
  onSaved?: () => void;
}

interface FormValues {
  name: string;
  ip: string;
  mac: string;
  network_id: string;
  tagged: boolean;
  addressing: Addressing;
  poe_needed: PoeSupply;
  media: InterfaceMedia | "";
  speed: PortSpeed | "";
}

/** The modes of the picker, in order. A DHCP reservation is not one of them:
 *  the device is on DHCP, and what it gets is the Lease choice (#607). */
const ADDRESSING_MODES = ["static", "dhcp", "none"] as const;
const LEASES = ["dhcp", "reserved"] as const;

interface SaveInput {
  values: FormValues;
  /** The line to record; null = left as it is. */
  uplink: UplinkDraft | null;
  /** The recorded line goes; its addresses stay at the site. */
  removeLine: boolean;
  /** The machine's public addresses; absent = left as they are. */
  list?: string[];
  /** Or each recorded on its own, at a site only the form could ask for. */
  record?: { siteId: string; addresses: string[] };
}

const emptyForm = (): FormValues => ({
  name: "",
  ip: "",
  mac: "",
  network_id: "",
  tagged: false,
  addressing: "static",
  poe_needed: "none",
  media: "",
  speed: "",
});

const fromFound = (f: FoundDevice): FormValues => ({
  ...emptyForm(),
  ip: f.ip ?? "",
  mac: f.mac ?? "",
  network_id: f.network_id,
  addressing: f.addressing,
});

const fromInterface = (i: Interface): FormValues => ({
  name: i.name ?? "",
  ip: i.ip ?? "",
  mac: i.mac ?? "",
  network_id: i.network_id ?? "",
  tagged: !!i.tagged,
  addressing: i.addressing ?? "static",
  poe_needed: i.poe_needed ?? "none",
  media: i.media ?? "",
  speed: i.speed ?? "",
});

// No network ⇒ no IP, and only a static or reserved one carries one at all: the
// form keeps network_id/ip as strings, and the outbound value is where "" → null
// and the addressing rules are applied, so the API never sees a contradiction.
const outboundIp = (values: FormValues): string | null =>
  hasOwnIp(values.addressing) && values.network_id
    ? values.ip.trim() || null
    : null;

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
    poe_needed: values.poe_needed === "none" ? null : values.poe_needed,
    media: values.media || null,
    speed: values.speed || null,
  };
}

/** An edit sends the port's own fields only when they were changed here: an
 *  imported pair the rules refuse must not stop a rename, nor an old copy undo
 *  somebody else's edit (#726). */
function buildUpdate(values: FormValues, before: Interface): InterfaceUpdate {
  const payload: InterfaceUpdate = buildPayload(values, before.host_id);
  const shown = fromInterface(before);
  for (const field of ["poe_needed", "media", "speed"] as const) {
    if (values[field] === shown[field]) delete payload[field];
  }
  return payload;
}

export function InterfaceFormModal({
  isOpen,
  onClose,
  hostId,
  iface,
  networks,
  siteId = null,
  found = null,
  onSaved,
}: InterfaceFormModalProps) {
  const { t } = useTranslation(["hosts", "common"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!iface;
  // Set when the picked network is full (next-ip returned 409): we leave the IP
  // empty and let the user type one manually.
  const [networkFull, setNetworkFull] = useState(false);

  const {
    control,
    handleSubmit,
    reset,
    setValue,
    getValues,
    clearErrors,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ defaultValues: emptyForm() });

  // Every network, whatever site it belongs to (#138): a silent filter whose
  // only visible trace was an escape hatch made the list look arbitrary.
  const networkItems = networks;

  // The IP field is only meaningful with a network selected AND an address
  // that stays — a dynamic lease is not ours to write down.
  const networkWatch = useWatch({ control, name: "network_id" }) ?? "";
  const addressingWatch =
    (useWatch({ control, name: "addressing" }) as Addressing | undefined) ??
    "static";
  const reserved = addressingWatch === "reserved";
  const onDhcp = isOnDhcp(addressingWatch);
  const ipEditable = hasOwnIp(addressingWatch) && !!networkWatch;
  const mediaWatch = useWatch({ control, name: "media" }) ?? "";
  const speedWatch = useWatch({ control, name: "speed" }) ?? "";
  const ipWatch = useWatch({ control, name: "ip" }) ?? "";

  // Authoritative "next free IP" — auto-fills (overwriting) the IP on every
  // network selection change. 409 ⇒ network full, leave IP blank for manual
  // entry.
  const suggested = useRef(new Set<string>());
  const nextIpMutation = useMutation({
    meta: { errorToast: false }, // its 409 IS the "network full" hint (#287)
    mutationFn: (networkId: string) => getNextIp(networkId),
    onSuccess: (res) => {
      // Switched to another mode while it was asked: not its address.
      if (getValues("addressing") !== "static") return;
      setNetworkFull(false);
      suggested.current.add(res.ip);
      setValue("ip", res.ip, { shouldValidate: true });
    },
    onError: (err) => {
      if (getValues("addressing") !== "static") return;
      if (err instanceof ApiError && err.status === 409) {
        setNetworkFull(true);
        setValue("ip", "", { shouldValidate: true });
      }
    },
  });

  // Connected directly to the Internet (#597): a line, public addresses, or
  // both. The interface row doesn't carry the line, the host overview does:
  // `line` and `direct` are null until the user touches them, so the saved
  // one arriving late never lands on top of an edit.
  const [direct, setDirect] = useState<boolean | null>(null);
  const [askOff, setAskOff] = useState(false);
  const [directEmpty, setDirectEmpty] = useState(false);
  const [line, setLine] = useState<UplinkDraft | null>(null);
  // It also says the host's site, where a public address is recorded when the
  // interface's network has none.
  const overview = useQuery({
    queryKey: ["hosts", "overview", hostId],
    queryFn: () => getHostOverview(hostId),
    enabled: isOpen,
  });
  const savedLine = overview.data?.interfaces.find((i) => i.id === iface?.id)?.uplink ?? null;
  // A create that got as far as the interface and failed on its line: the
  // next save goes on from there, never creates it twice.
  const createdId = useRef<string | null>(null);

  // The machine's public addresses (#610): none on a bond's member, on a mesh
  // interface, or where an Internet line carries them. `publics` is null until
  // the user touches it, and then the whole set goes with the interface.
  const [publics, setPublics] = useState<string[] | null>(null);
  const [ownSite, setOwnSite] = useState("");
  const [siteMissing, setSiteMissing] = useState(false);
  const publicsRef = useRef<PublicAddressesHandle>(null);
  const lineRef = useRef<PublicAddressesHandle>(null);
  const lineDraft = line ?? uplinkDraft(savedLine);
  const pathOk = usePathReady(lineDraft.recorded ? lineDraft.path : []);
  const network = networks.find((n) => n.id === networkWatch);
  const shownPublics = publics ?? extraPublicAddresses(iface?.ip, iface?.public_addresses ?? []);
  const knownSite = network?.site_id ?? overview.data?.site_id;
  // Nothing says the site (a machine on no network): the form asks for it.
  const askSite = !knownSite && !!overview.data;
  // A bond's member has none (the bond's own interface does), a mesh
  // interface neither.
  const canBeDirect = !iface?.bond_id && !(network && isMeshNetwork(network));
  const recordedPublics = extraPublicAddresses(iface?.ip, iface?.public_addresses ?? []);
  const wasDirect = !!savedLine || (!iface?.network_id && recordedPublics.length > 0);
  const isDirect = canBeDirect && (direct ?? wasDirect);

  // The last address typed (or saved) on this network, so a static one can
  // become a reservation without typing it again (#607). One the form filled
  // in (`suggested`) doesn't count: only the server knows which address it
  // reserves.
  const typedIp = useRef("");
  // Where the scan saw it, offered while it is on that network (#595).
  const seenAt = !isEdit && found?.network_id === networkWatch ? found.seenAt : "";

  const changeAddressing = (next: Addressing) => {
    // A click on the mode it is in: the typed IP stays.
    if (next === addressingWatch) return;
    const ip = getValues("ip").trim();
    if (hasOwnIp(addressingWatch) && ip && !suggested.current.has(ip)) typedIp.current = ip;
    setValue("addressing", next);
    setNetworkFull(false);
    clearErrors("ip");
    if (next === "reserved" || (next === "static" && seenAt && !ip)) {
      setValue("ip", typedIp.current || seenAt);
    } else if (next !== "static") {
      setValue("ip", "");
    } else if (networkWatch && !(reserved && ip)) {
      // Coming back to static with a network chosen: offer the next free
      // address again, unless a reservation's is there to keep.
      nextIpMutation.mutate(networkWatch);
    }
  };

  useEffect(() => {
    if (isOpen) {
      typedIp.current = "";
      suggested.current.clear();
      setNetworkFull(false);
      setLine(null);
      setDirect(null);
      setAskOff(false);
      setDirectEmpty(false);
      createdId.current = null;
      setPublics(null);
      setOwnSite("");
      setSiteMissing(false);
      reset(iface ? fromInterface(iface) : found ? fromFound(found) : emptyForm());
    }
  }, [isOpen, iface, reset, found]);

  const mutation = useMutation({
    meta: { conflict: t("ifaceForm.conflict") },
    mutationFn: async ({ values, uplink, removeLine, list, record }: SaveInput) => {
      const publics = list && { public_addresses: list };
      const payload = { ...buildPayload(values, hostId), ...publics };
      const id = iface?.id ?? createdId.current;
      // Before the interface takes its addresses: the line lets them go.
      if (removeLine && id) await deleteInterfaceUplink(id, true);
      const saved = id
        ? await updateInterface(id, iface ? { ...buildUpdate(values, iface), ...publics } : payload)
        : await createInterface(payload);
      if (!isEdit) createdId.current = saved.id;
      if (uplink) await setInterfaceUplink(saved.id, uplinkWrite(uplink));
      if (record) await recordPublicAddresses(queryClient, record.addresses, record.siteId, { interface_id: saved.id });
      return saved;
    },
    onSuccess: () => {
      onSaved?.();
      onClose();
    },
    // Also after a failure: the interface may be saved and its line not.
    onSettled: () => invalidatePublicAddresses(queryClient),
  });

  const save = (values: FormValues) => {
    let uplink = isDirect && lineDraft.recorded ? line : null;
    if (isDirect && lineDraft.recorded) {
      // What is still typed in an address field counts too.
      const addresses = lineRef.current?.commit();
      if (addresses === null) return;
      if (addresses && addresses !== lineDraft.addresses) uplink = { ...lineDraft, addresses };
    }
    const removeLine = canBeDirect && !!savedLine && !(isDirect && lineDraft.recorded);
    let list: string[] | undefined;
    let record: SaveInput["record"];
    if (isDirect && !lineDraft.recorded) {
      const typed = publicsRef.current?.commit();
      if (typed === null) return;
      if (!(typed ?? shownPublics).length) return setDirectEmpty(true);
      if (typed && askSite) {
        const split = splitPublicAddresses(typed, iface?.public_addresses ?? [], iface?.ip);
        if (split.added.length && !ownSite) return setSiteMissing(true);
        list = split.list;
        if (split.added.length) record = { siteId: ownSite, addresses: split.added };
      } else if (typed && (publics || typed !== shownPublics)) {
        list = typed;
      }
    } else if (canBeDirect && !isDirect && wasDirect && !savedLine) {
      // Switched off: they stay recorded at the site, on nobody.
      list = [];
    }
    mutation.mutate({ values, uplink, removeLine, list, record });
  };

  // Where each network row is: its site's name, or `mesh · <overlay>` for a
  // mesh VPN's range (#343). Cached across the app via React Query.
  const placeOf = useNetworkPlace();
  const subnetLabel = useSubnetLabel();
  const create = useSubnetCreate({ siteId, anySite: true });

  const searchNetwork = (n: Network) =>
    networkSearchText(n, placeOf(n));

  // The host's name for the header, from the host list the host editor
  // already holds in the cache.
  const hostsQuery = useQuery({
    queryKey: ["hosts"],
    queryFn: listHosts,
    enabled: isOpen,
  });
  const host = hostsQuery.data?.find((h) => h.id === hostId);
  const hostName = host?.hostname;
  const ifaceName = iface?.name;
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
            icon={EthernetPort}
            title={isEdit ? t("ifaceForm.editTitle") : t("ifaceForm.newTitle")}
            context={context}
          />

          <ModalBody className="py-5">
            <form
              id="interface-form"
              onSubmit={handleSubmit(save)}
              className="flex flex-col gap-5"
            >
              {!isEdit && found && <FoundLine found={found} />}
              <ModalColumns at="sm">
                <ModalSection icon={NetworkIcon} title={t("ifaceTable.addressing")}>
                  {/* Network */}
                  <div>
                    <label htmlFor="iface-network" className={fieldLabel}>
                      {t("common:fields.network")}{" "}
                      {!onDhcp && (
                        <span className={fieldLabelSuffix}>
                          {t("form.optional")}
                        </span>
                      )}
                    </label>
                    <Controller
                      control={control}
                      name="network_id"
                      render={({ field }) => {
                        const pick = (id: string | null) => {
                            const nid = id ?? "";
                            field.onChange(nid);
                            setNetworkFull(false);
                            typedIp.current = "";
                            if (nid && addressingWatch === "static") {
                              // Auto-fill (overwrite) the IP with the next free
                              // address for the chosen network. Suppressed for
                              // DHCP: the address is not ours to pick, and
                              // filling it in was exactly what forced people to
                              // delete it again (#134).
                              nextIpMutation.mutate(nid);
                            } else {
                              // No network, or no address of our own ⇒ no IP.
                              // A reservation's is the server's to say.
                              clearErrors("ip");
                              setValue("ip", "", { shouldValidate: !reserved });
                            }
                        };
                        return (
                        <EntityAutocomplete<Network>
                          id="iface-network"
                          ariaLabel={t("common:fields.network")}
                          items={networkItems}
                          value={field.value}
                          onChange={pick}
                          onCreateNew={create.createNew((n) => pick(n.id))}
                          createLabel={create.createLabel}
                          getKey={(n) => n.id}
                          searchText={searchNetwork}
                          getLabel={subnetLabel}
                          inputClassName="font-mono"
                          sortBy={(a, b) =>
                            a.subnet.localeCompare(b.subnet, locale(), {
                              sensitivity: "base",
                            })
                          }
                          getTitle={(n) => (
                            <span className="font-mono">{n.subnet}</span>
                          )}
                          getDescription={(n) => networkDetail(n, placeOf(n))}
                          placeholder={t("form.noNetwork")}
                          emptyPlaceholder={t("form.noNetworks")}
                        />
                        );
                      }}
                    />
                  </div>

                  {/* Addressing — what a missing IP means here (#134). */}
                  <div>
                    <label className={fieldLabel}>{t("bondForm.modeLabel")}</label>
                    <Controller
                      control={control}
                      name="addressing"
                      render={({ field }) => (
                        <Segmented<(typeof ADDRESSING_MODES)[number]>
                          label={t("ifaceTable.addressing")}
                          value={field.value === "reserved" ? "dhcp" : field.value}
                          onChange={(v) => {
                            if (v === "dhcp" && onDhcp) return;
                            changeAddressing(v);
                          }}
                          options={ADDRESSING_MODES.map((m) => ({
                            id: m,
                            label: t(`ifaceForm.addressing.${m}.label`),
                          }))}
                        />
                      )}
                    />
                    {/* On DHCP the line under Lease says it. */}
                    {(addressingWatch === "static" || addressingWatch === "none") && (
                      <p className="text-[11px] text-default-500/80 mt-1.5 pl-1">
                        {t(`ifaceForm.addressing.${addressingWatch}.hint`)}
                      </p>
                    )}
                  </div>

                  {/* On DHCP: an address that can change, or always the same
                      one, a DHCP reservation (#607). */}
                  {(addressingWatch === "dhcp" || addressingWatch === "reserved") && (
                    <div>
                      <label className={fieldLabel}>{t("ifaceForm.lease.label")}</label>
                      <Segmented<(typeof LEASES)[number]>
                        label={t("ifaceForm.lease.label")}
                        value={addressingWatch}
                        onChange={changeAddressing}
                        options={LEASES.map((l) => ({ id: l, label: t(`ifaceForm.lease.${l}.label`) }))}
                      />
                      <p className="text-[11px] text-default-500/80 mt-1.5 pl-1">
                        {t(`ifaceForm.lease.${addressingWatch}.hint`)}
                      </p>
                    </div>
                  )}

                  {/* IP */}
                  <div>
                    <label htmlFor="iface-ip" className={fieldLabel}>
                      {t("form.ipLabel")}{" "}
                      {!reserved && (
                        <span className={fieldLabelSuffix}>
                          {t("form.optional")}
                        </span>
                      )}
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
                        validate: (v) =>
                          !reserved || !!v.trim() ||
                          (networkWatch ? t("ifaceForm.reservedNeedsIp") : t("form.selectNetworkFirst")),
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
                        self={{ interfaceId: iface?.id, reserved }}
                        seenAt={seenAt}
                      />
                    )}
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

                <div className="flex min-w-0 flex-col gap-5">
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

                  {/* The network port's own (#726): not a VM's, a bond's device's
                      nor that of an interface on a Wi-Fi. */}
                  {host?.kind === "physical" && !iface?.represents_bond_id && !iface?.wifi_id && (
                    <PortTypeFields
                      media={mediaWatch}
                      speed={speedWatch}
                      onChange={(next) => {
                        setValue("media", next.media, { shouldDirty: true });
                        setValue("speed", next.speed, { shouldDirty: true });
                        if (!portPoeAllowed(next.media)) setValue("poe_needed", "none", { shouldDirty: true });
                      }}
                    />
                  )}

                  {/* PoE comes down a cable (#583): not a VM's, nor a bond's
                      device — its members are the ports. */}
                  {host?.kind === "physical" && !iface?.represents_bond_id && portPoeAllowed(mediaWatch) && (
                    <Controller
                      control={control}
                      name="poe_needed"
                      render={({ field }) => (
                        <PoeNeedSection value={field.value} onChange={field.onChange} hint={t("ifaceForm.poeHint")} />
                      )}
                    />
                  )}

                  {canBeDirect && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-4">
                        <div className="leading-tight">
                          <p className="text-sm font-medium">{t("ifaceForm.direct.label")}</p>
                          <p className="text-xs text-default-500 mt-0.5">{t("ifaceForm.direct.hint")}</p>
                        </div>
                        <ToggleSwitch
                          size="md"
                          isSelected={isDirect}
                          isDisabled={isEdit && !overview.data}
                          onValueChange={(on) => {
                            setDirectEmpty(false);
                            if (!on && wasDirect) setAskOff(true);
                            else setDirect(on);
                          }}
                          aria-label={t("ifaceForm.direct.label")}
                        />
                      </div>
                      {!isDirect && !!network && recordedPublics.length > 0 && (
                        <p className="text-xs text-default-500">
                          <Trans
                            t={t}
                            i18nKey="ifaceForm.direct.forwarded"
                            values={{ addresses: recordedPublics.join(", ") }}
                            components={{
                              anchor: <Link to={`/sites/${knownSite}`} onClick={onClose} className="text-link hover:underline" />,
                            }}
                          />
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </ModalColumns>

              {isDirect && (
                <UplinkFields
                  siteId={knownSite}
                  uplinkId={savedLine?.id}
                  from={host?.hostname ?? ""}
                  addressesRef={lineRef}
                  value={lineDraft}
                  onChange={(next) => {
                    setDirectEmpty(false);
                    // The addresses go with the choice, from the machine to the line and back.
                    if (!next.recorded && lineDraft.recorded) setPublics(extraPublicAddresses(ipWatch.trim(), next.addresses));
                    setLine(next.recorded && !lineDraft.recorded && !next.addresses.length ? { ...next, addresses: shownPublics } : next);
                  }}
                  noLine={t("ifaceForm.direct.noLine")}
                  isDisabled={isEdit && !overview.data}
                >
                  <PublicAddressesField
                    ref={publicsRef}
                    on="machine"
                    value={shownPublics}
                    onChange={(list) => {
                      setDirectEmpty(false);
                      setPublics(list);
                    }}
                    siteId={knownSite ?? (ownSite || null)}
                    self={{ interfaceId: iface?.id }}
                    ownIp={ipWatch.trim() || null}
                    askSite={
                      askSite && shownPublics.some((a) => !iface?.public_addresses.includes(a))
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
                  {directEmpty && <ModalError>{t("ifaceForm.direct.needs")}</ModalError>}
                </UplinkFields>
              )}

              <ConfirmDialog
                isOpen={askOff}
                onClose={() => setAskOff(false)}
                onConfirm={() => {
                  setDirect(false);
                  setLine(null);
                  setPublics(null);
                  setAskOff(false);
                }}
                title={t("ifaceForm.direct.offTitle")}
                description={t("ifaceForm.direct.offBody")}
                confirmLabel={t("ifaceForm.direct.offConfirm")}
                cancelLabel={t("common:actions.cancel")}
                variant="danger"
              />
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
                isDisabled={!canWrite || (isDirect && !pathOk)}
              >
                {isEdit ? t("form.saveChanges") : t("ifaceForm.create")}
              </Button>
            </ReadOnlyTooltip>
          </ModalFooter>
        </>
      )}
    </Modal>
    {create.modal}
    </>
  );
}
