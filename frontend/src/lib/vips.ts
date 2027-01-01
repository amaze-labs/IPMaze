import type { ApplianceOverview, Network, NetworkAppliance, Vip } from "@/api/schemas";
import { legOn } from "@/lib/infra/routing";
import { ipToInt } from "@/lib/subnet";

/** A router with its address on a VIP's network. */
export interface VipRouter<R = NetworkAppliance> { router: R; ip: string }
type VipNetwork = Pick<Network, "id" | "gateway">;

const byAddress = (a: { ip: string }, b: { ip: string }) => ipToInt(a.ip) - ipToInt(b.ip);

/** The routers a VIP on this network can be recorded on (#664): the ones with
 *  an address of their own there, in address order. The one on the gateway
 *  first when a router has several, as `legOn` says it. */
export function routersOn(network: VipNetwork | undefined, appliances: NetworkAppliance[]): VipRouter[] {
  if (!network) return [];
  return appliances
    .flatMap((router) => {
      const managed = router.management_network_id === network.id ? router.management_ip : null;
      const own = [...router.addresses.filter((x) => x.network_id === network.id).map((x) => x.ip), ...(managed ? [managed] : [])];
      const ip = own.find((x) => x === network.gateway) ?? own[0];
      return router.kind === "router" && ip ? [{ router, ip }] : [];
    })
    .sort(byAddress);
}

/** The routers recorded on a VIP, never the others on its network. */
export function vipRouters(vip: Vip, network: VipNetwork | undefined, appliances: ApplianceOverview[]): VipRouter<ApplianceOverview>[] {
  if (!network) return [];
  return appliances
    .flatMap((router) => {
      const ip = vip.appliance_ids.includes(router.id) && router.kind === "router" ? legOn(router, network)?.ip : null;
      return ip ? [{ router, ip }] : [];
    })
    .sort(byAddress);
}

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
