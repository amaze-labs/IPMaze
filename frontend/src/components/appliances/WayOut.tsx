import { useTranslation } from "react-i18next";

import type { ApplianceKind, Network, NetworkAppliance } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";
import { fieldLabel } from "@/components/ui/fields";
import { cloudNetworkOf, wayOutOf } from "@/lib/cloud";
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

/** "Subnets that go out through it", ticked on the gateway or router. */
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
  const subnets = networks.filter((n) => {
    if (n.kind === "mesh" || n.site_id !== siteId) return false;
    const vnet = cloudNetworkOf(n, appliances);
    return value.includes(n.id) || !cloudNetworkId || !vnet || vnet.id === cloudNetworkId;
  });
  return (
    <div>
      <span className={fieldLabel}>{t("cloud.subnetsThrough")}</span>
      {subnets.length === 0 ? (
        <p className="text-xs text-default-400">{t("cloud.noSubnets")}</p>
      ) : (
        <ul className="divide-y divide-foreground/[0.08] rounded-xl border border-foreground/[0.08]">
          {subnets.map((n) => (
            <li key={n.id}>
              <label className={cn("flex items-center gap-3 px-4 py-2.5", n.no_way_out ? "opacity-60" : "cursor-pointer")}>
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0 accent-primary"
                  checked={value.includes(n.id)}
                  disabled={n.no_way_out}
                  onChange={(e) => onChange(e.target.checked ? [...value, n.id] : value.filter((id) => id !== n.id))}
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-mono text-sm">{n.subnet}</span>
                  {n.description && <span className="truncate text-xs text-default-400">{n.description}</span>}
                </span>
                <WayOutChip wayOut={wayOutOf(n, appliances)} none={n.no_way_out} />
              </label>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
