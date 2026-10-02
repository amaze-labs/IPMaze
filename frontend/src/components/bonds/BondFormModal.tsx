import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp } from "lucide-react";

import { Bond, BOND_MODES, BondMode, Network } from "@/api/schemas";
import { createBond, updateBond } from "@/api/endpoints/bonds";
import { getNextIp } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { listHosts } from "@/api/endpoints/hosts";
import { listAppliances } from "@/api/endpoints/appliances";
import { ApiError, formatApiError } from "@/api/client";
import { networkSearchText, networkLabel } from "@/lib/networks";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Chip } from "@/components/common/Chip";
import { useTenant } from "@/auth/TenantContext";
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
  ModalError,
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
  /** Host bonds: the host's site (from its networked interfaces). When set
   *  the picker is filtered to that site; null/undefined = all networks. */
  /** Called after a successful create/edit (e.g. to clear a selection). */
  onDone?: () => void;
}

const MODE_LABEL: Record<BondMode, string> = {
  lacp: "LACP (802.3ad)",
  static: "Static",
  "active-backup": "Active-backup",
};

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
  onDone,
}: BondFormModalProps) {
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
  // The picked network is full (next-ip 409): leave the IP for manual entry.
  const [networkFull, setNetworkFull] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setName(bond?.name ?? "");
      setMode((bond?.mode as BondMode) ?? "lacp");
      setOrdered(members ?? []);
      setNetworkId(bond?.network_id ?? "");
      setIp(bond?.ip ?? "");
      setNetworkFull(false);
    }
    // `members` is rebuilt by the parent on every render; keying the reset
    // on the modal opening (and the bond) is what we want.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, bond]);

  const isHostBond = !!(parent?.host_id ?? bond?.host_id);
  // The IP block only exists for host bonds whose parent handed us networks.
  const showPlacement = isHostBond && !!networks;
  // Every network, like the host form's own picker (#138). This one was
  // filtered to the host's derived site with no way out at all — not even the
  // "Show all sites" switch, which never reached this modal.
  const networkItems = networks ?? [];
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: listSites,
    enabled: showPlacement && isOpen,
  });
  const siteNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of sitesQuery.data ?? []) m.set(s.id, s.name);
    return m;
  }, [sitesQuery.data]);
  // Authoritative next free IP, auto-filled on every network change.
  const nextIpMutation = useMutation({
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
  const ownerName = hostId
    ? hostsQuery.data?.find((h) => h.id === hostId)?.hostname
    : appliancesQuery.data?.find((a) => a.id === applianceId)?.name;

  const memberCount = ordered.length || bond?.member_ids.length || 0;
  const memberNoun = isHostBond ? "interfaces" : "ports";
  const isActiveBackup = mode === "active-backup";

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="md"
    >
      {(close) => (
        <>
          <ModalHeader
            title={isEdit ? "Edit bond" : "New bond"}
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
                  <span className="font-mono">{ownerName}</span> · {memberCount}{" "}
                  {memberNoun}
                </>
              ) : (
                `${memberCount} ${memberNoun} in one logical link`
              )
            }
          />

          <ModalBody className="py-5">
            <div className="flex flex-col gap-5">
              <div>
                <label htmlFor="bond-name" className={fieldLabel}>
                  Name
                </label>
                <TextInput
                  id="bond-name"
                  aria-label="Bond name"
                  value={name}
                  onValueChange={setName}
                  placeholder="e.g. bond0 / lag1"
                  inputClassName="font-mono"
                  autoFocus
                />
              </div>
              <div>
                <label htmlFor="bond-mode" className={fieldLabel}>
                  Mode
                </label>
                <SelectInput
                  id="bond-mode"
                  aria-label="Bond mode"
                  value={mode}
                  onChange={(k) => {
                    if (k != null) setMode(k as BondMode);
                  }}
                >
                  {BOND_MODES.map((m) => (
                    <SelectItem key={m} id={m} textValue={MODE_LABEL[m]} />
                  ))}
                </SelectInput>
              </div>

              {/* Host bonds: the bond's own address. It lives on the
                  bond's device interface (bond0) — a real interface on
                  the host that can be bridged to, so no IP is a valid
                  state (Proxmox: vmbr0 carries the IP, bond0 doesn't). */}
              {showPlacement && (
                <ModalSection title="Addressing">
                  <div>
                    <label htmlFor="bond-network" className={fieldLabel}>
                      Network{" "}
                      <span className={fieldLabelSuffix}>
                        (optional)
                      </span>
                    </label>
                    <EntityAutocomplete<Network>
                      id="bond-network"
                      ariaLabel="Bond network"
                      items={networkItems}
                      value={networkId}
                      onChange={(id) => {
                        const nid = id ?? "";
                        setNetworkId(nid);
                        setNetworkFull(false);
                        if (nid) nextIpMutation.mutate(nid);
                        else setIp("");
                      }}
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
                      getDescription={(n) => {
                        const parts = [
                          siteNameById.get(n.site_id),
                          n.vlan != null ? `VLAN ${n.vlan}` : null,
                        ].filter(Boolean) as string[];
                        return parts.length > 0 ? parts.join("  ·  ") : undefined;
                      }}
                      placeholder="No network"
                      emptyPlaceholder="No networks yet — create one first"
                      isDisabled={!canWrite}
                    />
                  </div>
                  <div>
                    <label htmlFor="bond-ip" className={fieldLabel}>
                      IP address{" "}
                      <span className={fieldLabelSuffix}>
                        (optional)
                      </span>
                    </label>
                    <TextInput
                      id="bond-ip"
                      aria-label="Bond IP address"
                      inputClassName="font-mono"
                      value={ip}
                      onValueChange={setIp}
                      isDisabled={!canWrite || !networkId}
                      isInvalid={ipInvalid}
                      errorMessage={ipInvalid ? "Must be a valid IPv4" : undefined}
                      placeholder={networkId ? undefined : "Select a network first"}
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck="false"
                    />
                    {networkFull && (
                      <p className="text-xs text-warning mt-1 pl-1">
                        No free static address — enter an IP manually.
                      </p>
                    )}
                  </div>
                </ModalSection>
              )}

              {/* Ordered members. For active-backup the first entry is the
                  primary and the rest is the failover order; for every mode
                  the order also decides how members pair up when cabling
                  bond to bond. */}
              {ordered.length > 0 && (
                <ModalSection
                  title={isActiveBackup ? "Failover order" : "Members"}
                  right={
                    <span className="font-mono text-[11px] tabular-nums text-default-400">
                      {ordered.length}
                    </span>
                  }
                >
                  <div>
                    <ol
                      aria-label="Bond members in order"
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
                              {i === 0 ? "Primary" : `Backup ${i}`}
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
                              aria-label={`Move ${m.label} up`}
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
                              aria-label={`Move ${m.label} down`}
                            >
                              <ChevronDown size={13} />
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ol>
                    <p className="text-[11px] text-default-500 pl-1 mt-1.5">
                      {isActiveBackup
                        ? `The first ${isHostBond ? "interface" : "port"} carries traffic; the others take over in this order.`
                        : "Members pair up in this order when a bond is cabled to another bond."}
                    </p>
                  </div>
                </ModalSection>
              )}

              {!isEdit && ordered.length === 0 && (
                <p className="text-[11px] text-default-500 pl-1">
                  Grouping{" "}
                  <span className="text-foreground font-medium">
                    {memberCount}
                  </span>{" "}
                  {memberNoun} into one logical link.
                </p>
              )}

              <ModalError>
                {mutation.isError &&
                  formatApiError(mutation.error, {
                    conflict: "A bond with this name already exists here.",
                  })}
              </ModalError>
            </div>
          </ModalBody>

          <ModalFooter>
            <Button variant="outline" onPress={close}>
              Cancel
            </Button>
            <ReadOnlyTooltip show={!canWrite}>
              <Button
                type="button"
                variant="primary"
                isLoading={mutation.isPending}
                isDisabled={!canWrite || name.trim() === "" || ipInvalid}
                onPress={() => mutation.mutate()}
              >
                {isEdit ? "Save changes" : "Create bond"}
              </Button>
            </ReadOnlyTooltip>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
