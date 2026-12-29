import { useId } from "react";
import { useTranslation } from "react-i18next";

import type { ApplianceKind, Network, NetworkAppliance } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";
import { SubnetMultiSelect, useSubnetCreate } from "@/components/networks/SubnetPicker";
import { fieldLabel } from "@/components/ui/fields";
import { wayOutOf } from "@/lib/cloud";
import { cn } from "@/lib/utils";

const DOT: Partial<Record<ApplianceKind, string>> = { igw: "bg-success", natgw: "bg-warning", router: "bg-primary" };

/** How a subnet goes out: through something, or not at all. Draws nothing
 *  when it isn't recorded, which is never shown as "none". */
export function WayOutChip({ wayOut, none }: { wayOut: { name: string; kind: ApplianceKind } | null; none: boolean }) {
  const { t } = useTranslation("appliances");
  if (!wayOut && !none) return null;
  return (
    <Chip mono>
      <span aria-hidden className={cn("mr-1.5 inline-block h-1.5 w-1.5 rounded-full", wayOut ? (DOT[wayOut.kind] ?? "bg-primary") : "border border-default-400")} />
      {wayOut ? wayOut.name : t("cloud.noWayOut")}
    </Chip>
  );
}

/** "Subnets that go out through it", picked on the gateway or router. */
export function WayOutNetworksField({
  siteId,
  cloudNetworkId,
  networks,
  appliances,
  value,
  onChange,
}: {
  siteId: string;
  /** The component's virtual network: a subnet of another one can't use it. */
  cloudNetworkId: string | null;
  networks: Network[];
  appliances: NetworkAppliance[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const { t } = useTranslation("appliances");
  const id = useId();
  const create = useSubnetCreate({ siteId, cloudNetworkId });
  // one recorded with no way out has to lose that first, on the subnet itself
  const closed = networks.filter((n) => n.site_id === siteId && n.no_way_out).length;
  return (
    <div>
      <label htmlFor={id} className={fieldLabel}>
        {t("cloud.subnetsThrough")}
      </label>
      <SubnetMultiSelect
        id={id}
        ariaLabel={t("cloud.subnetsThrough")}
        siteId={siteId}
        networks={networks}
        appliances={appliances}
        create={create}
        value={value}
        onChange={onChange}
        offers={(n) => !n.no_way_out && (!cloudNetworkId || !n.cloud_network_id || n.cloud_network_id === cloudNetworkId)}
        nowIn={(n) => {
          const through = wayOutOf(n, appliances);
          return through && t("cloud.nowThrough", { name: through.name });
        }}
      />
      {closed > 0 && <p className="mt-1.5 text-xs text-default-400">{t("cloud.noWayOutHidden", { count: closed })}</p>}
      {create.modal}
    </div>
  );
}
