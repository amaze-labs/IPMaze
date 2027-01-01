import { useQuery } from "@tanstack/react-query";

import { listAppliancesWhere } from "@/api/endpoints/appliances";

/** Under "appliances": what refreshes the appliances refreshes them. */
export const cloudPartsKey = (siteId: string) => ["appliances", { parts: siteId }];

/** The virtual networks of a cloud site, and what its subnets go out through
 *  (#717): all a form there chooses from. Undefined until they are in. */
export function useCloudParts(siteId: string, enabled: boolean) {
  return useQuery({
    queryKey: cloudPartsKey(siteId),
    queryFn: () => listAppliancesWhere({ kind: ["vnet", "igw", "natgw", "router"], site_id: siteId }),
    enabled: enabled && !!siteId,
  }).data;
}

/** What a form holds, unless it is no part of its site: moved to another one,
 *  it stays behind. Kept while the parts aren't in. */
export const amongParts = (id: string, parts: { id: string }[] | undefined) =>
  !parts || parts.some((p) => p.id === id) ? id : "";
