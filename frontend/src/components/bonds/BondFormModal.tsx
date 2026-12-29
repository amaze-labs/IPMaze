import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Layers } from "lucide-react";

import { Addressing, Bond, BOND_MODES, BondMode, Network } from "@/api/schemas";
import { createBond, updateBond } from "@/api/endpoints/bonds";
import { getNextIp } from "@/api/endpoints/networks";
import { listHosts } from "@/api/endpoints/hosts";
import { listAppliances } from "@/api/endpoints/appliances";
import { ApiError } from "@/api/client";
import { locale } from "@/i18n";
import { networkDetail, networkSearchText } from "@/lib/networks";
import { useNetworkPlace } from "@/lib/useNetworkPlace";
import { useSubnetLabel } from "@/lib/useSubnetLabel";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { IpHint } from "@/components/networks/IpHint";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Chip } from "@/components/common/Chip";
import { useTenant } from "@/auth/TenantContext";
import { useSubnetCreate } from "@/components/networks/SubnetPicker";
import { Button } from "@/components/ui/Button";
import {
  SelectInput,
  SelectItem,
  TextInput,
  fieldLabel,
  fieldLabelSuffix,
} from "@/components/ui/fields";
import {
  Modal,
  ModalBody,
  ModalColumns,
  ModalFooter,
  ModalHeader,
  ModalSection,
} from "@/components/ui/Modal";
import { invalidateWiring } from "@/components/bonds/wiring";

/** A bond member as shown in the ordered list: the port / interface id plus
 *  the label the parent form renders for it ("eth0", "Port 3 · uplink"). */
export interface BondMember {
  id: string;
  label: string;
}

interface BondFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Create: bind the given members under this parent. */
  parent?: { appliance_id?: string; host_id?: string };
  /** Members in their initial order (create: selection order; edit: the
   *  bond's current order). The list is reorderable; its final order is what
   *  gets saved as `member_ids`. */
  members?: BondMember[];
  /** Edit: rename / change mode / reorder an existing bond. */
  bond?: Bond | null;
  /** Host bonds: networks offered for the bond's own IP (`bond0`). Omit for
   *  appliance bonds — ports carry no IP, so no picker is shown. */
  networks?: Network[];
  /** Host bonds: the host's site, where a network created from here starts. */
  siteId?: string | null;
  /** Host bonds: the host's site (from its networked interfaces). When set
   *  the picker is filtered to that site; null/undefined = all networks. */
  /** Edit, host bonds: its device's addressing. */
  addressing?: Addressing;
  /** Called after a successful create/edit (e.g. to clear a selection). */
  onDone?: () => void;
}


// Only enforce IPv4 shape when a value is present (empty = no IP).
const IPV4_RE = /^(?:\d{1,3}(?:\.\d{1,3}){3})?$/;

/** Move the item at `from` to `to`, returning a new array. */
function moveItem<T>(arr: T[], from: number, to: number): T[] {
  if (to < 0 || to >= arr.length || from === to) return arr;
  const next = [...arr];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function BondFormModal({
  isOpen,
  onClose,
  parent,
  members,
  bond,
  networks,
  siteId = null,
  addressing,
  onDone,
}: BondFormModalProps) {
  const { t } = useTranslation(["hosts", "common"]);
  const modeLabel = (m: BondMode) => (m === "lacp" ? "LACP (802.3ad)" : t(`bondForm.mode.${m}`));
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const isEdit = !!bond;

  const [name, setName] = useState("");
  const [mode, setMode] = useState<BondMode>("lacp");
  // Member order as it will be saved. Reset from `members` on every open so
  // a cancelled reorder doesn't leak into the next session of the modal.
  const [ordered, setOrdered] = useState<BondMember[]>([]);
  // Host bonds: where the bond's device interface (bond0) sits. Strings so
  // the inputs stay controlled; "" = none.
  const [networkId, setNetworkId] = useState("");
  const [ip, setIp] = useState("");
  // Its device is on a DHCP reservation (#607), and stays so while the bond
  // has an address: only the server knows which, so none is filled in.
  const reserved = addressing === "reserved";
  // The picked network is full (next-ip 409): leave the IP for manual entry.
  const [networkFull, setNetworkFull] = useState(false);

  // Seeded on open only: `members` is rebuilt by the parent on every render,
  // and a refetched bond must not reset the form (#565).
  const wasOpen = useRef(false);
  useEffect(() => {
    const opening = isOpen && !wasOpen.current;
    wasOpen.current = isOpen;
    if (!opening) return;
    setName(bond?.name ?? "");
    setMode((bond?.mode as BondMode) ?? "lacp");
    setOrdered(members ?? []);
    setNetworkId(bond?.network_id ?? "");
    setIp(bond?.ip ?? "");
    setNetworkFull(false);
  }, [isOpen, bond, members]);

  const isHostBond = !!(parent?.host_id ?? bond?.host_id);
  // The IP block only exists for host bonds whose parent handed us networks.
  const showPlacement = isHostBond && !!networks;
  // Every network, like the host form's own picker (#138). This one was
  // filtered to the host's derived site with no way out at all — not even the
  // "Show all sites" switch, which never reached this modal.
  const networkItems = networks ?? [];
  // A row's place: its site, or `mesh · <overlay>` for a mesh range (#343).
  const placeOf = useNetworkPlace(showPlacement && isOpen);
  const subnetLabel = useSubnetLabel(showPlacement && isOpen);
  const create = useSubnetCreate({ siteId, anySite: true });
  // Authoritative next free IP, auto-filled on every network change.
  const nextIpMutation = useMutation({
    meta: { errorToast: false }, // its 409 IS the "network full" hint (#287)
    mutationFn: (nid: string) => getNextIp(nid),
    onSuccess: (res) => {
      setNetworkFull(false);
      setIp(res.ip);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        setNetworkFull(true);
        setIp("");
      }
    },
  });
  const ipInvalid = !!networkId && ip.trim() !== "" && !IPV4_RE.test(ip.trim());

  const mutation = useMutation({
    meta: { conflict: t("bondForm.conflict") },
    mutationFn: async () => {
      const member_ids = ordered.map((m) => m.id);
      // No network ⇒ no IP. Always sent for host bonds so clearing works
      // (the API's exclude_unset semantics treat "omitted" as untouched).
      const placement = showPlacement
        ? {
            network_id: networkId || null,
            ip: networkId ? ip.trim() || null : null,
          }
        : {};
      if (isEdit) {
        return updateBond(bond!.id, {
          name: name.trim(),
          mode,
          // Only send the order when the parent gave us the members —
          // otherwise leave membership untouched (legacy callers).
          ...(members ? { member_ids } : {}),
          ...placement,
        });
      }
      return createBond({
        name: name.trim(),
        mode,
        appliance_id: parent?.appliance_id,
        host_id: parent?.host_id,
        member_ids,
        ...placement,
      });
    },
    onSuccess: () => {
      invalidateWiring(queryClient);
      onDone?.();
      onClose();
    },
  });

  // The owner's name for the header, from the host / appliance list the
  // parent editor already holds in the cache.
  const hostId = parent?.host_id ?? bond?.host_id ?? null;
  const applianceId = parent?.appliance_id ?? bond?.appliance_id ?? null;
  const hostsQuery = useQuery({
    queryKey: ["hosts"],
    queryFn: listHosts,
    enabled: isOpen && !!hostId,
  });
  const appliancesQuery = useQuery({
    queryKey: ["appliances"],
    queryFn: listAppliances,
    enabled: isOpen && !hostId && !!applianceId,
  });
  const owner = hostsQuery.data?.find((h) => h.id === hostId);
  const ownerName = hostId
    ? owner?.hostname
    : appliancesQuery.data?.find((a) => a.id === applianceId)?.name;

  const memberCount = ordered.length || bond?.member_ids.length || 0;
  const memberText = isHostBond
    ? t("common:counts.interfaces", { count: memberCount })
    : t("common:counts.ports", { count: memberCount });
  const isActiveBackup = mode === "active-backup";

  const pickNetwork = (id: string | null) => {
    const nid = id ?? "";
    setNetworkId(nid);
    setNetworkFull(false);
    if (nid && !reserved) nextIpMutation.mutate(nid);
    else setIp("");
  };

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
            icon={Layers}
            title={isEdit ? t("bondForm.editTitle") : t("bondForm.newTitle")}
            context={
              isEdit ? (
                ownerName ? (
                  <>
                    <span className="font-mono">{ownerName}</span> ·{" "}
                    <span className="font-mono">{bond!.name}</span>
                  </>
                ) : (
                  <span className="font-mono">{bond!.name}</span>
                )
              ) : ownerName ? (
                <>
                  <span className="font-mono">{ownerName}</span> · {memberText}
                </>
              ) : (
                t("bondForm.oneLink", { members: memberText })
              )
            }
          />

          <ModalBody className="py-5">
            <ModalColumns at="sm">
              <div className="flex min-w-0 flex-col gap-5">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="bond-name" className={fieldLabel}>
                      {t("common:fields.name")}
                    </label>
                    <TextInput
                      id="bond-name"
                      aria-label={t("bondForm.nameAria")}
                      value={name}
                      onValueChange={setName}
                      placeholder={t("bondForm.namePlaceholder")}
                      inputClassName="font-mono"
                      autoFocus
                    />
                  </div>
                  <div>
                    <label htmlFor="bond-mode" className={fieldLabel}>
                      {t("bondForm.modeLabel")}
                    </label>
                    <SelectInput
                      id="bond-mode"
                      aria-label={t("bondForm.modeAria")}
                      value={mode}
                      onChange={(k) => {
                        if (k != null) setMode(k as BondMode);
                      }}
                    >
                      {BOND_MODES.map((m) => (
                        <SelectItem key={m} id={m} textValue={modeLabel(m)} />
                      ))}
                    </SelectInput>
                  </div>
                </div>

                {/* Host bonds: the bond's own address. It lives on the
                    bond's device interface (bond0) — a real interface on
                    the host that can be bridged to, so no IP is a valid
                    state (Proxmox: vmbr0 carries the IP, bond0 doesn't). */}
                {showPlacement && (
                  <>
                    <div>
                      <label htmlFor="bond-network" className={fieldLabel}>
                        {t("common:fields.network")}{" "}
                        <span className={fieldLabelSuffix}>
                          {t("form.optional")}
                        </span>
                      </label>
                      <EntityAutocomplete<Network>
                        id="bond-network"
                        ariaLabel={t("bondForm.networkAria")}
                        items={networkItems}
                        value={networkId}
                        onChange={pickNetwork}
                        onCreateNew={create.createNew((n) => pickNetwork(n.id))}
                        createLabel={create.createLabel}
                        getKey={(n) => n.id}
                        searchText={(n) =>
                          networkSearchText(n, placeOf(n))
                        }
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
                        isDisabled={!canWrite}
                      />
                    </div>
                    <div>
                      <label htmlFor="bond-ip" className={fieldLabel}>
                        {t("form.ipLabel")}{" "}
                        <span className={fieldLabelSuffix}>
                          {t("form.optional")}
                        </span>
                      </label>
                      <TextInput
                        id="bond-ip"
                        aria-label={t("bondForm.ipAria")}
                        inputClassName="font-mono"
                        value={ip}
                        onValueChange={setIp}
                        isDisabled={!canWrite || !networkId}
                        isInvalid={ipInvalid}
                        errorMessage={ipInvalid ? t("form.ipInvalid") : undefined}
                        placeholder={networkId ? undefined : t("form.selectNetworkFirst")}
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck="false"
                      />
                      {reserved && !ipInvalid && (
                        <p className="text-[11px] text-default-500/80 mt-1.5 pl-1">
                          {t("bondForm.reservedHint")}
                        </p>
                      )}
                      {networkFull && (
                        <p className="text-xs text-warning mt-1 pl-1">
                          {t("form.networkFull")}
                        </p>
                      )}
                      {!ipInvalid && ip && (
                        <IpHint
                          ip={ip}
                          network={networkItems.find((n) => n.id === networkId)}
                          role="interface"
                          self={{ interfaceId: bond?.interface_id }}
                        />
                      )}
                    </div>
                  </>
                )}
              </div>

              <div className="min-w-0">
                {/* Ordered members. For active-backup the first entry is the
                    primary and the rest is the failover order; for every mode
                    the order also decides how members pair up when cabling
                    bond to bond. */}
                {ordered.length > 0 && (
                  <ModalSection
                    icon={Layers}
                    title={isActiveBackup ? t("bondForm.failoverOrder") : t("bondForm.members")}
                    right={
                      <span className="font-mono text-[11px] tabular-nums text-default-400">
                        {ordered.length}
                      </span>
                    }
                  >
                    <div>
                      <ol
                        aria-label={t("bondForm.membersAria")}
                        className="rounded-2xl bg-foreground/[0.02] border border-foreground/[0.06] divide-y divide-foreground/[0.05] overflow-hidden"
                      >
                        {ordered.map((m, i) => (
                          <li
                            key={m.id}
                            className="px-3 py-2 flex items-center gap-2.5"
                          >
                            <span className="w-5 text-[10px] font-mono text-default-400 text-right tabular-nums shrink-0">
                              {i + 1}
                            </span>
                            <span className="flex-1 min-w-0 font-mono text-xs font-medium truncate">
                              {m.label}
                            </span>
                            {isActiveBackup && (
                              <Chip
                                uppercase
                                tone={i === 0 ? "neutral" : "muted"}
                                className={i === 0 ? "text-foreground" : undefined}
                              >
                                {i === 0 ? t("bondForm.primary") : t("bondForm.backup", { n: i })}
                              </Chip>
                            )}
                            <div className="flex items-center shrink-0">
                              <Button
                                type="button"
                                isIconOnly
                                size="sm"
                                variant="ghost"
                                className="rounded-full h-6 w-6 min-w-6 text-default-400 hover:text-foreground"
                                isDisabled={!canWrite || i === 0}
                                onPress={() =>
                                  setOrdered((prev) => moveItem(prev, i, i - 1))
                                }
                                aria-label={t("bondForm.moveUp", { name: m.label })}
                              >
                                <ChevronUp size={13} />
                              </Button>
                              <Button
                                type="button"
                                isIconOnly
                                size="sm"
                                variant="ghost"
                                className="rounded-full h-6 w-6 min-w-6 text-default-400 hover:text-foreground"
                                isDisabled={!canWrite || i === ordered.length - 1}
                                onPress={() =>
                                  setOrdered((prev) => moveItem(prev, i, i + 1))
                                }
                                aria-label={t("bondForm.moveDown", { name: m.label })}
                              >
                                <ChevronDown size={13} />
                              </Button>
                            </div>
                          </li>
                        ))}
                      </ol>
                      <p className="text-[11px] text-default-500 pl-1 mt-1.5">
                        {isActiveBackup
                          ? isHostBond
                            ? t("bondForm.activeBackupHintIface")
                            : t("bondForm.activeBackupHintPort")
                          : t("bondForm.pairHint")}
                      </p>
                    </div>
                  </ModalSection>
                )}

                {!isEdit && ordered.length === 0 && (
                  <p className="text-[11px] text-default-500 pl-1">
                    <Trans
                      t={t}
                      i18nKey={isHostBond ? "bondForm.groupingIfaces" : "bondForm.groupingPorts"}
                      count={memberCount}
                      components={{ b: <span className="text-foreground font-medium" /> }}
                    />
                  </p>
                )}
              </div>
            </ModalColumns>
          </ModalBody>

          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            <ReadOnlyTooltip show={!canWrite}>
              <Button
                type="button"
                variant="primary"
                isLoading={mutation.isPending}
                isDisabled={!canWrite || name.trim() === "" || ipInvalid}
                onPress={() => mutation.mutate()}
              >
                {isEdit ? t("form.saveChanges") : t("bondForm.create")}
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
