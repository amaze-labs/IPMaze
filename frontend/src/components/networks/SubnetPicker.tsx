import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { Network, NetworkAppliance } from "@/api/schemas";
import { listSites } from "@/api/endpoints/sites";
import { listWifis } from "@/api/endpoints/wifis";
import { useTenant } from "@/auth/TenantContext";
import { EntityAutocomplete } from "@/components/common/EntityAutocomplete";
import { EntityMultiPicker } from "@/components/common/EntityMultiPicker";
import { NetworkFormModal } from "@/components/networks/NetworkFormModal";
import { cloudNetworkOf } from "@/lib/cloud";
import { isMeshNetwork, networkDetail, networkLabel, networkOrder, networkSearchText, repeatedSubnets } from "@/lib/networks";

/**
 * "Create subnet" from a field that picks one: opens the network form on the
 * field's site and hands the new subnet back. One per form, its `modal`
 * rendered once. With `anySite` the field takes a network of any site, and
 * `siteId` is only where the form starts.
 */
export function useSubnetCreate({
  siteId,
  cloudNetworkId = null,
  anySite = false,
}: {
  siteId: string | null;
  cloudNetworkId?: string | null;
  anySite?: boolean;
}) {
  const { t } = useTranslation(["appliances", "vips"]);
  const queryClient = useQueryClient();
  const { canWrite } = useTenant();
  const sites = useQuery({ queryKey: ["sites"], queryFn: listSites }).data;
  const wifis = useQuery({ queryKey: ["wifis"], queryFn: listWifis }).data;
  const [done, setDone] = useState<{ pick: (network: Network) => void } | null>(null);
  // Mounted the first time it is asked for, and kept for its closing.
  const [used, setUsed] = useState(false);
  const ready = canWrite && (anySite || !!siteId) && !!sites;

  return {
    createLabel: anySite ? t("vips:form.createNetwork") : t("cloud.createSubnet"),
    /** Undefined for who can't create one: the pickers then offer nothing. */
    createNew: (pick: (network: Network) => void) => (ready ? () => (setUsed(true), setDone({ pick })) : undefined),
    // Rendered inside the form that picks: React bubbles the submit of a form
    // in a portal up to it, and would save it too.
    modal: used && (
      <div className="contents" onSubmit={(e) => e.stopPropagation()}>
        <NetworkFormModal
          isOpen={!!done}
          onClose={() => setDone(null)}
          sites={sites ?? []}
          wifis={wifis ?? []}
          defaultSiteId={siteId}
          defaultCloudNetworkId={cloudNetworkId}
          onCreated={(network) => {
            // pickable at once, before the list is read again
            queryClient.setQueryData<Network[]>(["networks"], (list) =>
              list && !list.some((n) => n.id === network.id) ? [...list, network] : list
            );
            // created at another site after all: not one this field can hold
            if (anySite || network.site_id === siteId) done?.pick(network);
          }}
        />
      </div>
    ),
  };
}

type SubnetCreate = ReturnType<typeof useSubnetCreate>;

const atSite = (networks: Network[], siteId: string) => networks.filter((n) => !isMeshNetwork(n) && n.site_id === siteId);

/** A picked subnet, with its virtual network when the site has it twice. */
function labelAtSite(n: Network, networks: Network[], appliances: NetworkAppliance[]): string {
  const vnet = repeatedSubnets(networks).get(n.id) === "here" ? cloudNetworkOf(n, appliances)?.name : undefined;
  return vnet ? `${networkLabel(n)} · ${vnet}` : networkLabel(n);
}

/** One of a site's subnets. Two may have the same address, each in its own
 *  virtual network, so that one is always named. */
export function SubnetSelect({
  siteId,
  networks,
  appliances,
  create,
  value,
  onChange,
  ariaLabel,
  placeholder,
  isInvalid,
  errorMessage,
}: {
  siteId: string;
  networks: Network[];
  appliances: NetworkAppliance[];
  create: SubnetCreate;
  value: string;
  onChange: (id: string) => void;
  ariaLabel: string;
  placeholder?: string;
  isInvalid?: boolean;
  errorMessage?: string;
}) {
  const { t } = useTranslation("appliances");
  const vnetName = (n: Network) => cloudNetworkOf(n, appliances)?.name;
  return (
    <EntityAutocomplete<Network>
      ariaLabel={ariaLabel}
      items={atSite(networks, siteId)}
      value={value || null}
      onChange={(id) => onChange(id ?? "")}
      getKey={(n) => n.id}
      searchText={(n) => networkSearchText(n, vnetName(n))}
      getLabel={(n) => labelAtSite(n, networks, appliances)}
      inputClassName="font-mono"
      sortBy={networkOrder()}
      getTitle={(n) => <span className="font-mono">{n.subnet}</span>}
      getDescription={(n) => networkDetail(n, vnetName(n))}
      placeholder={placeholder}
      emptyPlaceholder={t("cloud.noSubnets")}
      isInvalid={isInvalid}
      errorMessage={errorMessage}
      onCreateNew={create.createNew((n) => onChange(n.id))}
      createLabel={create.createLabel}
    />
  );
}

/** Any number of a site's subnets. `nowIn` says where one that isn't picked
 *  is now, as picking it moves it here. */
export function SubnetMultiSelect({
  siteId,
  networks,
  appliances,
  create,
  value,
  onChange,
  id,
  ariaLabel,
  offers = () => true,
  nowIn,
}: {
  siteId: string;
  networks: Network[];
  appliances: NetworkAppliance[];
  create: SubnetCreate;
  value: string[];
  onChange: (ids: string[]) => void;
  id?: string;
  ariaLabel: string;
  /** Which subnets can be picked; one already picked always stays. */
  offers?: (network: Network) => boolean;
  nowIn: (network: Network) => string | null;
}) {
  const { t } = useTranslation("appliances");
  const detail = (n: Network): ReactNode => [networkDetail(n), value.includes(n.id) ? null : nowIn(n)].filter(Boolean).join("  ·  ") || undefined;
  return (
    <EntityMultiPicker<Network>
      id={id}
      ariaLabel={ariaLabel}
      items={atSite(networks, siteId).filter((n) => value.includes(n.id) || offers(n))}
      selectedIds={value}
      onChange={onChange}
      getKey={(n) => n.id}
      searchText={(n) => networkSearchText(n, cloudNetworkOf(n, appliances)?.name)}
      sortBy={networkOrder()}
      getTitle={(n) => <span className="font-mono">{n.subnet}</span>}
      getDescription={detail}
      renderChip={(n) => <span className="font-mono">{labelAtSite(n, networks, appliances)}</span>}
      placeholder={t("cloud.pickSubnets")}
      emptyPlaceholder={t("cloud.noSubnets")}
      onCreateNew={create.createNew((n) => onChange([...value, n.id]))}
      createLabel={create.createLabel}
    />
  );
}
