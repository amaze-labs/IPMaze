import { useQuery } from "@tanstack/react-query";

import { listNetworks } from "@/api/endpoints/networks";
import type { Network } from "@/api/schemas";
import { repeatedSubnets } from "@/lib/networks";
import { useNetworkPlace } from "@/lib/useNetworkPlace";
import { cn } from "@/lib/utils";

/** Where a subnet is, right after it: only when the workspace has the same
 *  one more than once (#724), nothing otherwise. `siteShown` where the site
 *  is on screen already: then only its virtual network, and only when the
 *  site itself has the subnet twice. */
export function SubnetPlace({ id, siteShown = false, className }: { id: string; siteShown?: boolean; className?: string }) {
  const { data: networks } = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  const repeat = networks && repeatedSubnets(networks).get(id);
  if (!repeat || (siteShown && repeat !== "here")) return null;
  return <Place network={networks.find((n) => n.id === id)!} siteShown={siteShown} className={className} />;
}

function Place({ network, siteShown, className }: { network: Network; siteShown: boolean; className?: string }) {
  const placeOf = useNetworkPlace();
  // Without its site, the place is the virtual network alone.
  const place = placeOf(siteShown ? { ...network, site_id: null } : network);
  return place ? <span className={cn("font-sans font-normal text-default-400", className)}> · {place}</span> : null;
}
