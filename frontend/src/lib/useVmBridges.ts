import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { APPLIANCES_OVERVIEW_KEY, listAppliancesOverview } from "@/api/endpoints/appliances";
import { listHostsOverview } from "@/api/endpoints/hosts";

/** The interfaces a VM or a virtual appliance is bridged to. It is recorded at
 *  that end only: the node's own row doesn't say it. */
export function useVmBridges(): ReadonlySet<string> {
  const { data: hosts } = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview });
  const { data: appliances } = useQuery({ queryKey: APPLIANCES_OVERVIEW_KEY, queryFn: listAppliancesOverview });
  return useMemo(
    () =>
      new Set(
        [...(hosts ?? []).flatMap((h) => h.interfaces), ...(appliances ?? []).flatMap((a) => a.ports)].flatMap((end) =>
          (end.bridges ?? []).map((b) => ("interface_id" in b ? b.interface_id : b.bridge_interface_id))
        )
      ),
    [hosts, appliances]
  );
}
