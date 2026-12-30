import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Trash2 } from "lucide-react";

import { listNetworkAddresses } from "@/api/endpoints/networks";
import type { ApplianceKind, AppliancePort, Network, NetworkAppliance } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { Pill } from "@/components/common/Pill";
import { IpHint } from "@/components/networks/IpHint";
import { useSubnetCreate } from "@/components/networks/SubnetPicker";
import { Button } from "@/components/ui/Button";
import { TextInput, ToggleSwitch, fieldLabel, fieldLabelSuffix } from "@/components/ui/fields";
import { ipInCidr } from "@/lib/ip";
import { networkDetail, networkSearchText } from "@/lib/networks";
import { useNetworkPlace } from "@/lib/useNetworkPlace";
import type { FoundDevice } from "@/lib/scanFinds";
import { useSubnetLabel } from "@/lib/useSubnetLabel";
import { portName, rankUnnumbered } from "@/lib/ports";

/** One address of the appliance form (#624). The management one may lack its
 *  IP or its network; every other has both. */
export interface AddressDraft {
  key: string;
  network_id: string;
  ip: string;
  port_id: string;
  management: boolean;
  /** Write it as its network's gateway, which has none recorded. */
  record_as_gateway: boolean;
}

// A counter, not crypto.randomUUID(): browsers expose that one only over HTTPS
// or on localhost, and the app is also used over plain http on a LAN.
let lastKey = 0;

export const newAddress = (patch: Partial<AddressDraft> = {}): AddressDraft => ({
  key: `address-${++lastKey}`,
  network_id: "",
  ip: "",
  port_id: "",
  management: false,
  record_as_gateway: false,
  ...patch,
});

/** The management address first, an empty one when nothing is recorded. */
export function addressesOf(a: NetworkAppliance): AddressDraft[] {
  const further = a.addresses.map((x) => newAddress({ network_id: x.network_id, ip: x.ip, port_id: x.port_id ?? "" }));
  if (!a.management_ip && !a.management_network_id && further.length) return further;
  return [
    newAddress({ network_id: a.management_network_id ?? "", ip: a.management_ip ?? "", management: true }),
    ...further,
  ];
}

/** A row nothing was typed in: it is not an address yet, and not an error. */
export const isBlankAddress = (a: AddressDraft) => !a.network_id && !a.ip.trim();

/** Its network has no gateway, and this address could be it. */
export function canRecordGateway(a: AddressDraft, network: Network | undefined): boolean {
  return !!network && !network.gateway && ipInCidr(a.ip.trim(), network.subnet);
}

const isGateway = (a: AddressDraft, network: Network | undefined) => !!network?.gateway && network.gateway === a.ip.trim().toLowerCase();

type RowErrors = { network_id?: { message?: string }; ip?: { message?: string } } | undefined;

/**
 * Every address of an appliance, one row per network (#624): a router is `.1`
 * in each network it routes. Picking a network fills in its gateway when
 * nobody has it — on the management row only for a router, as a switch's own
 * address is seldom the gateway. Marking a row as management unmarks the
 * other, so a swap is two rows and one save.
 */
export function ApplianceAddressesField({
  value,
  onChange,
  errors,
  networks,
  siteId,
  showSite,
  kind,
  ports,
  applianceId,
  addId,
  found,
  ref,
}: {
  value: AddressDraft[];
  onChange: (next: AddressDraft[]) => void;
  errors?: RowErrors[];
  /** Every network an address can be on: no mesh. */
  networks: Network[];
  /** The appliance's site, which narrows the pickers; "" = every site. */
  siteId: string;
  /** The pickers span sites, so each network says its own. */
  showSite: boolean;
  kind: ApplianceKind;
  /** None on a new appliance: its ports come from the layout, next. */
  ports: AppliancePort[];
  applianceId?: string;
  /** The "Add address" button: it takes the focus when the last row goes. */
  addId: string;
  /** The device a scan found (#595), whose address is one of these. */
  found?: FoundDevice | null;
  ref?: Ref<{ add: () => void }>;
}) {
  const { t } = useTranslation(["appliances", "common", "scan"]);
  const queryClient = useQueryClient();
  const create = useSubnetCreate({ siteId: siteId || null, anySite: true });
  const placeOf = useNetworkPlace();
  const subnetLabel = useSubnetLabel();
  const networkById = new Map(networks.map((n) => [n.id, n]));
  const named = rankUnnumbered(ports, kind);
  const optional = <span className={fieldLabelSuffix}>{t("portForm.optional")}</span>;

  // the rows as they are once an answer arrives, not as they were at the pick
  const latest = useRef(value);
  latest.current = value;
  const update = (next: AddressDraft[]) => {
    latest.current = next;
    onChange(next);
  };
  const patch = (key: string, p: Partial<AddressDraft>) => update(latest.current.map((a) => (a.key === key ? { ...a, ...p } : a)));

  // a new row takes the focus; the last one removed gives it to "Add"
  const focusKey = useRef<string | null>(null);
  useEffect(() => {
    if (!focusKey.current) return;
    document.getElementById(`address-network-${focusKey.current}`)?.focus();
    focusKey.current = null;
  }, [value]);

  const pickNetwork = async (row: AddressDraft, net: Network | undefined) => {
    const before = networkById.get(row.network_id);
    // the old network's gateway was filled in with it, and goes with it
    const ip = isGateway(row, before) && net && !ipInCidr(row.ip.trim(), net.subnet) ? "" : row.ip;
    patch(row.key, { network_id: net?.id ?? "", ip, record_as_gateway: false });
    if (!net?.gateway || ip.trim() || (row.management && kind !== "router")) return;
    const gateway = net.gateway;
    const rows = await queryClient
      .fetchQuery({ queryKey: ["networks", net.id, "addresses"], queryFn: () => listNetworkAddresses(net.id) })
      .catch(() => null);
    const holder = rows?.find((r) => r.ip === gateway);
    if (!rows || (holder && holder.kind !== "gateway" && (!applianceId || holder.appliance_id !== applianceId))) return;
    const now = latest.current;
    const mine = now.find((a) => a.key === row.key);
    if (!mine || mine.network_id !== net.id || mine.ip.trim()) return;
    if (now.some((a) => a.network_id === net.id && a.ip.trim() === gateway)) return;
    patch(row.key, { ip: gateway });
  };

  const setManagement = (key: string, on: boolean) =>
    update(latest.current.map((a) => ({ ...a, management: a.key === key ? on : on ? false : a.management })));
  // a network has one gateway
  const setRecord = (row: AddressDraft, on: boolean) =>
    update(
      latest.current.map((a) =>
        a.key === row.key ? { ...a, record_as_gateway: on } : on && a.network_id === row.network_id ? { ...a, record_as_gateway: false } : a,
      ),
    );

  const add = () => {
    const row = newAddress({ management: latest.current.length === 0 });
    focusKey.current = row.key;
    update([...latest.current, row]);
  };
  // "Add address" sits in the section's title row, outside this list
  useImperativeHandle(ref, () => ({ add }));
  const remove = (key: string) => {
    update(latest.current.filter((a) => a.key !== key));
    document.getElementById(addId)?.focus();
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-3">
        {value.map((row, i) => {
          const net = networkById.get(row.network_id);
          const err = errors?.[i];
          const items = networks.filter((n) => !siteId || n.site_id === siteId || n.id === row.network_id);
          const n = i + 1;
          const seenAt = found?.network_id === row.network_id ? found.seenAt : null;
          return (
            <div
              key={row.key}
              role="group"
              aria-label={t("form.addresses.row", { n })}
              className="flex flex-col gap-3 rounded-2xl border border-foreground/[0.08] p-3"
            >
              <div className="flex min-h-6 flex-wrap items-center gap-2">
                <Pill size="sm" on={row.management} onToggle={() => setManagement(row.key, !row.management)}>
                  {t("form.addresses.management")}
                </Pill>
                {isGateway(row, net) && (
                  <Chip uppercase tone="appliance">
                    {t("form.addresses.gateway")}
                  </Chip>
                )}
                <Button
                  isIconOnly
                  variant="ghost"
                  size="sm"
                  className="ml-auto text-default-500"
                  aria-label={t("form.addresses.remove", { n })}
                  onPress={() => remove(row.key)}
                >
                  <Trash2 size={13} aria-hidden />
                </Button>
              </div>

              <div>
                <label htmlFor={`address-network-${row.key}`} className={fieldLabel}>
                  {t("common:fields.network")} {row.management && optional}
                </label>
                <EntityAutocomplete<Network>
                  id={`address-network-${row.key}`}
                  ariaLabel={t("common:fields.network")}
                  items={items}
                  value={row.network_id}
                  onChange={(id) => void pickNetwork(row, id ? networkById.get(id) : undefined)}
                  onCreateNew={create.createNew((created) => void pickNetwork(row, created))}
                  createLabel={create.createLabel}
                  getKey={(x) => x.id}
                  searchText={(x) => networkSearchText(x, placeOf(x))}
                  getLabel={subnetLabel}
                  inputClassName="font-mono"
                  sortBy={(a, b) => a.subnet.localeCompare(b.subnet, undefined, { numeric: true, sensitivity: "base" })}
                  getTitle={(x) => <span className="font-mono">{x.subnet}</span>}
                  getDescription={(x) =>
                    networkDetail(x, showSite || x.site_id !== siteId || x.cloud_network_id ? placeOf(x) : undefined)
                  }
                  placeholder={t("form.addresses.pickNetwork")}
                  emptyPlaceholder={t("form.noNetworks")}
                  isInvalid={!!err?.network_id}
                  errorMessage={err?.network_id?.message}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className={row.management || !named.length ? "sm:col-span-2" : undefined}>
                  <label htmlFor={`address-ip-${row.key}`} className={fieldLabel}>
                    IP {row.management && optional}
                  </label>
                  <TextInput
                    id={`address-ip-${row.key}`}
                    aria-label="IP"
                    value={row.ip}
                    onValueChange={(ip) => patch(row.key, { ip })}
                    isInvalid={!!err?.ip}
                    errorMessage={err?.ip?.message}
                    inputClassName="font-mono"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck="false"
                  />
                  {!err?.ip && <IpHint ip={row.ip} network={net} role="appliance" self={{ applianceId }} seenAt={seenAt} />}
                  {/* An appliance can't be on DHCP: only a person knows
                      whether the address is its own. */}
                  {seenAt && found?.addressing === "dhcp" && !row.ip.trim() && (
                    <p className="mt-1 pl-1 text-xs text-default-400">{t(row.management ? "scan:found.typeIfFixed" : "scan:found.furtherFixed", { ip: seenAt })}</p>
                  )}
                </div>
                {!row.management && named.length > 0 && (
                  <div>
                    <label htmlFor={`address-port-${row.key}`} className={fieldLabel}>
                      {t("form.addresses.port")} {optional}
                    </label>
                    <EntityAutocomplete<AppliancePort>
                      id={`address-port-${row.key}`}
                      ariaLabel={t("form.addresses.port")}
                      items={named}
                      value={row.port_id}
                      onChange={(id) => patch(row.key, { port_id: id ?? "" })}
                      getKey={(p) => p.id}
                      searchText={(p) => portName(p, kind)}
                      getTitle={(p) => portName(p, kind)}
                      sortBy={(a, b) => a.number - b.number}
                      placeholder={t("form.addresses.noPort")}
                    />
                  </div>
                )}
              </div>

              {canRecordGateway(row, net) && (
                <ToggleSwitch size="sm" isSelected={row.record_as_gateway} onValueChange={(on) => setRecord(row, on)}>
                  <span className="ml-1 flex min-w-0 flex-col">
                    <span className="text-sm">{t("form.addresses.recordGateway", { subnet: net!.subnet })}</span>
                    <span className="text-xs text-default-400">{t("form.addresses.recordGatewayHint")}</span>
                  </span>
                </ToggleSwitch>
              )}
            </div>
          );
        })}
      </div>
      {create.modal}
    </div>
  );
}
