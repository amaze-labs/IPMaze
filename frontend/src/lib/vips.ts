import type { ApplianceOverview, Network, Vip } from "@/api/schemas";
import { legOn } from "@/lib/infra/routing";
import { ipToInt } from "@/lib/subnet";

/** A router with its address on a VIP's network. */
export interface VipRouter { router: ApplianceOverview; ip: string }

/** The routers a VIP on this network can be recorded on (#664): the ones with
 *  an address of their own there, in address order. */
export function routersOn(network: Pick<Network, "id" | "gateway"> | undefined, appliances: ApplianceOverview[]): VipRouter[] {
  if (!network) return [];
  return appliances
    .flatMap((router) => {
      const ip = router.kind === "router" ? legOn(router, network)?.ip : null;
      return ip ? [{ router, ip }] : [];
    })
    .sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip));
}

/** The routers recorded on a VIP, never the others on its network. */
export const vipRouters = (vip: Vip, network: Network | undefined, appliances: ApplianceOverview[]): VipRouter[] =>
  routersOn(network, appliances).filter((r) => vip.appliance_ids.includes(r.router.id));

/** The groups already together on another VIP and all among `candidates`: what
 *  the form proposes. Each group once, with the VIP it was read off. */
export function knownGroups(vips: Vip[], candidates: VipRouter[], selfId: string | undefined): { vip: Vip; routers: VipRouter[] }[] {
  const seen = new Set<string>();
  return vips.flatMap((vip) => {
    const routers = candidates.filter((c) => vip.appliance_ids.includes(c.router.id));
    const key = routers.map((r) => r.router.id).join();
    if (vip.id === selfId || routers.length < 2 || routers.length !== vip.appliance_ids.length || seen.has(key)) return [];
    seen.add(key);
    return [{ vip, routers }];
  });
}
