import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { listNetworks } from "@/api/endpoints/networks";
import type { Network } from "@/api/schemas";
import { networkLabel, repeatedSubnets } from "@/lib/networks";
import { useNetworkPlace } from "@/lib/useNetworkPlace";

/** `SubnetPlace` for a string: where a network is, only when the workspace
 *  has its subnet more than once (#724). With `siteShown`, its virtual
 *  network alone, only when its site has the subnet twice. */
export function useSubnetPlace(enabled = true): (n: Network, siteShown?: boolean) => string | undefined {
  const { data: networks } = useQuery({ queryKey: ["networks"], queryFn: listNetworks, enabled });
  const placeOf = useNetworkPlace(enabled);
  return useCallback(
    (n, siteShown = false) => {
      const repeat = networks && repeatedSubnets(networks).get(n.id);
      if (!repeat || (siteShown && repeat !== "here")) return undefined;
      return placeOf(siteShown ? { ...n, site_id: null } : n);
    },
    [networks, placeOf]
  );
}

/** `networkLabel` for a picked network, with its place after it when its
 *  subnet is repeated: `10.20.0.0/24 · site-a`. */
export function useSubnetLabel(enabled = true): (n: Network) => string {
  const placeOf = useSubnetPlace(enabled);
  return useCallback((n) => [networkLabel(n), placeOf(n)].filter(Boolean).join(" · "), [placeOf]);
}
