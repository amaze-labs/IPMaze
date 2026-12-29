import { Globe } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { APPLIANCES_OVERVIEW_KEY, listAppliancesOverview } from "@/api/endpoints/appliances";
import { listHostsOverview } from "@/api/endpoints/hosts";
import { listNetworks } from "@/api/endpoints/networks";
import { createPublicAddress, updatePublicAddress } from "@/api/endpoints/publicAddresses";
import { getSite, listSitesOverview, SITES_OVERVIEW_KEY } from "@/api/endpoints/sites";
import { listVips } from "@/api/endpoints/vips";
import type { PublicAddressRow, PublicAddressUpdate, SiteUplink } from "@/api/schemas";
import { PublicAddressHint } from "@/components/common/PublicAddressHint";
import { Button } from "@/components/ui/Button";
import { ComboBoxInput, SelectInput, SelectItem, TextInput, ToggleSwitch } from "@/components/ui/fields";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/Modal";
import { sameSiteOrUnknown, useCableSites } from "@/lib/cableSites";
import { portName } from "@/lib/ports";
import { publicAddressHint, type PublicAddressContext } from "@/lib/publicAddressHint";
import { invalidatePublicAddresses, narrowestAround, parsePublicAddress } from "@/lib/publicAddresses";
import { uplinkKind, uplinkName, uplinkRole } from "@/lib/uplinks";

/** What the dialog opens on: a recorded row to edit, else what a new one
 *  starts with. */
export interface PublicAddressDraft {
  row?: PublicAddressRow;
  address?: string;
  uplinkId?: string | null;
}

const NO_LINE = "none";

interface HolderOption {
  key: string;
  name: string;
  ip: string | null;
  siteId: string | null;
  /** Offered without asking: a router's port, a host with its own line. */
  first: boolean;
}

/** What names a holder in a write. */
const HOLDER_FIELD = { i: "interface_id", v: "vip_id", p: "port_id", a: "appliance_id" } as const;

/** One address: what it is, the line it comes with and who has it (#610). */
export function PublicAddressDialog({
  draft,
  siteId: pageSiteId,
  lines,
  onClose,
}: {
  draft: PublicAddressDraft;
  /** Null = no site can be told: it goes on one of `lines`. */
  siteId: string | null;
  lines: SiteUplink[];
  onClose: () => void;
}) {
  const { t } = useTranslation(["publicAddresses", "common"]);
  const queryClient = useQueryClient();
  const { row } = draft;
  const siteId = row?.derived_site_id ?? pageSiteId;

  const [address, setAddress] = useState(row?.address ?? draft.address ?? "");
  const [entered, setEntered] = useState(false);
  // Undefined = not chosen by hand: the address says it.
  const [chosen, setChosen] = useState<string | null | undefined>(row ? row.uplink_id : undefined);
  const initialHolder = row?.holder ? `${({ interface: "i", vip: "v", port: "p", appliance: "a" } as const)[row.holder.kind]}:${row.holder.id}` : null;
  const [holder, setHolder] = useState<string | null>(initialHolder);
  const [note, setNote] = useState(row?.description ?? "");

  const siteQuery = useQuery({ queryKey: ["sites", siteId], queryFn: () => getSite(siteId!), enabled: !!siteId });
  const overviewQuery = useQuery({ queryKey: SITES_OVERVIEW_KEY, queryFn: listSitesOverview, enabled: !!siteId });
  const hostsQuery = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  const vipsQuery = useQuery({ queryKey: ["vips"], queryFn: listVips });
  const networksQuery = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  const appliancesQuery = useQuery({ queryKey: APPLIANCES_OVERVIEW_KEY, queryFn: listAppliancesOverview });
  const sites = useCableSites(true);
  const [showAll, setShowAll] = useState(false);
  // In a cloud any machine can have one: all are offered, the hosts first.
  const cloud = !!siteQuery.data?.cloud;

  const site = overviewQuery.data?.find((s) => s.site_id === siteId) ?? null;
  const options = (site?.uplinks ?? lines).filter((u) => u.id);

  const parsed = parsePublicAddress(address);
  // Recorded already: not judged again, nor read (an old text may be no address).
  const unchanged = !!row && address === row.address;
  const found =
    !row && parsed?.length === 1
      ? (narrowestAround(site?.public_addresses.filter((r) => r.listed_uplink_id) ?? [], parsed[0])?.listed_uplink_id ?? null)
      : null;
  const picked = chosen !== undefined ? chosen : (draft.uplinkId ?? found);
  // With no site it can only go on a line.
  const lineId = picked ?? (siteId ? null : (options[0]?.id ?? null));
  const line = options.find((u) => u.id === lineId) ?? null;

  const context: PublicAddressContext = { site, on: "record", self: { addressId: row?.id } };

  // The site's routers' ports (WAN first), then the hosts with their own line;
  // the rest of the site only when asked.
  const ports = (appliancesQuery.data ?? []).flatMap((a) =>
    a.ports.map((p) => ({
      key: `p:${p.id}`,
      name: `${a.name} · ${portName(p, a.kind)}`,
      ip: null,
      siteId: a.site_id,
      first: a.kind === "router",
      wan: p.role === "wan",
    })),
  );
  // The components that have public addresses of their own (#717).
  const components = (appliancesQuery.data ?? [])
    .filter((a) => a.kind === "natgw" || a.kind === "vpngw" || a.kind === "lb")
    .map((a) => ({ key: `a:${a.id}`, name: a.name, ip: null, siteId: a.site_id, first: true }));
  const hostIfaces = (hostsQuery.data ?? []).flatMap((h) => {
    const own = h.interfaces.some((i) => i.uplink);
    return h.interfaces
      .filter((i) => !i.bond_id)
      .map((i) => ({
        key: `i:${i.id}`,
        name: `${h.hostname} · ${i.label}`,
        ip: i.ip,
        siteId: sites.siteOf({ host_id: h.id, network_id: i.network?.id }),
        first: own,
      }));
  });
  const byName = (a: HolderOption, b: HolderOption) => a.name.localeCompare(b.name);
  ports.sort((a, b) => Number(b.wan) - Number(a.wan) || byName(a, b));
  hostIfaces.sort(byName);
  const holders: HolderOption[] = [
    ...components,
    ...(cloud ? [...hostIfaces, ...ports] : [...ports, ...hostIfaces]),
    ...(vipsQuery.data ?? [])
      .map((v) => ({
        key: `v:${v.id}`,
        name: v.hostname,
        ip: v.ip,
        siteId: networksQuery.data?.find((n) => n.id === v.network_id)?.site_id ?? null,
        first: false,
      }))
      .sort(byName),
  ];
  // Without a site nothing is narrowed. What has it already stays shown.
  const offered = holders.filter((h) => h.key === holder || !siteId || (sameSiteOrUnknown(h.siteId, siteId) && (cloud || showAll || h.first)));
  const held = holders.find((h) => h.key === holder) ?? null;
  const siteName = siteQuery.data?.name;
  const heldAt = held?.siteId && held.siteId !== siteId ? overviewQuery.data && held.siteId : null;
  const otherSite = useQuery({ queryKey: ["sites", heldAt], queryFn: () => getSite(heldAt!), enabled: !!heldAt });

  const router = line?.appliance_name ?? line?.hostname;
  const holderHint =
    heldAt && otherSite.data && siteName
      ? t("dialog.otherSite", { there: otherSite.data.name, here: siteName })
      : holder
        ? null
        : router
          ? t("dialog.routers", { name: router })
          : t("dialog.stays");
  const lineHint = chosen === undefined && lineId && lineId === found ? t("dialog.fromAddress") : null;

  const save = useMutation({
    mutationFn: async () => {
      const value = unchanged ? address : parsed![0];
      const description = note.trim() || null;
      const holderIds = holder ? { [HOLDER_FIELD[holder[0] as keyof typeof HOLDER_FIELD]]: holder.slice(2) } : {};
      if (!row) {
        await createPublicAddress({ address: value, ...(lineId ? { uplink_id: lineId } : { site_id: siteId }), ...holderIds, description });
        return;
      }
      const changes: PublicAddressUpdate = {};
      if (value !== row.address) changes.address = value;
      if (lineId !== row.uplink_id) Object.assign(changes, lineId ? { uplink_id: lineId } : { site_id: siteId });
      if (holder !== initialHolder) {
        Object.assign(changes, holder ? holderIds : { [HOLDER_FIELD[initialHolder![0] as keyof typeof HOLDER_FIELD]]: null });
      }
      if (description !== (row.description ?? null)) changes.description = description;
      if (Object.keys(changes).length) await updatePublicAddress(row.id!, changes);
    },
    onSuccess: () => {
      invalidatePublicAddresses(queryClient);
      onClose();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setEntered(true);
    if (!unchanged && (!parsed || publicAddressHint(address, context, true)?.tone === "error")) return;
    save.mutate();
  };

  return (
    <Modal size="md" isOpen onOpenChange={(open) => !open && onClose()} fit>
      {(close) => (
        <>
          <ModalHeader icon={Globe} title={row ? t("dialog.editTitle") : draft.address ? t("dialog.recordTitle") : t("dialog.addTitle")} context={siteName} />
          <ModalBody className="py-4">
            <form id="public-address-form" className="flex flex-col gap-4" onSubmit={submit} noValidate>
              <div>
                <TextInput
                  label={t("dialog.address")}
                  placeholder={t("field.placeholder")}
                  autoFocus={!row && !draft.address}
                  autoComplete="off"
                  spellCheck={false}
                  inputClassName="font-mono"
                  value={address}
                  onValueChange={(v) => {
                    setAddress(v);
                    setEntered(false);
                  }}
                />
                {/* An empty field still says so once Save was tried. */}
                {!unchanged && <PublicAddressHint value={address || (entered ? "-" : "")} context={context} entered={entered} />}
              </div>
              {(!cloud || options.length > 0) && (
                <div>
                  <SelectInput
                    label={t("dialog.line")}
                    value={lineId ?? NO_LINE}
                    onChange={(key) => setChosen(key == null || key === NO_LINE ? null : String(key))}
                  >
                    {[
                      ...options.map((u) => (
                        <SelectItem key={u.id!} id={u.id!} textValue={`${uplinkName(u)}, ${uplinkKind(u)}`} description={`${uplinkKind(u)}, ${uplinkRole(u)}`}>
                          {uplinkName(u)}
                        </SelectItem>
                      )),
                      ...(siteId
                        ? [
                            <SelectItem key={NO_LINE} id={NO_LINE} textValue={t("dialog.noLine")}>
                              {t("dialog.noLine")}
                            </SelectItem>,
                          ]
                        : []),
                    ]}
                  </SelectInput>
                  {lineHint && <p className="mt-1 pl-1 text-xs text-default-400">{lineHint}</p>}
                </div>
              )}
              <div>
                <p id="public-address-holder" className="mb-1 text-sm">
                  {t("dialog.holder")}
                </p>
                <ComboBoxInput<HolderOption>
                  aria-label={t("dialog.holder")}
                  items={offered}
                  getKey={(h) => h.key}
                  getLabel={(h) => h.name}
                  searchText={(h) => h.ip ?? ""}
                  getDescription={(h) => h.ip}
                  selectedKey={holder}
                  onSelectionChange={setHolder}
                  onClear={() => setHolder(null)}
                  placeholder={router ? t("dialog.lineRouter", { name: router }) : t("dialog.nobody")}
                />
                {holderHint && <p className="mt-1 pl-1 text-xs text-default-400">{holderHint}</p>}
                {siteId && !cloud && (
                  <ToggleSwitch size="sm" className="mt-2" isSelected={showAll} onValueChange={setShowAll}>
                    <span className="text-xs text-default-500">{t("dialog.showAll")}</span>
                  </ToggleSwitch>
                )}
              </div>
              <TextInput label={t("dialog.note")} placeholder={t("dialog.notePlaceholder")} maxLength={500} value={note} onValueChange={setNote} />
            </form>
          </ModalBody>
          <ModalFooter>
            <Button variant="outline" onPress={close}>
              {t("common:actions.cancel")}
            </Button>
            <Button type="submit" form="public-address-form" variant="primary" isLoading={save.isPending} isDisabled={!siteId && !lineId}>
              {row ? t("common:actions.save") : draft.address ? t("detected.record") : t("common:actions.add")}
            </Button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
}
