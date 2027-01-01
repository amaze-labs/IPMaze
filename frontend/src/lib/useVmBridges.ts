import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";

import { APPLIANCES_OVERVIEW_KEY, applianceOverviewKey, getApplianceOverview, listAppliancesOverview } from "@/api/endpoints/appliances";
import { listHostBridges } from "@/api/endpoints/hostLinks";
import { listHostsOverview } from "@/api/endpoints/hosts";
import type { HostOverview } from "@/api/schemas";

/** The interfaces a VM or a virtual appliance is bridged to. It is recorded at
 *  that end only: the node's own row doesn't say it. `only`: a form, which
 *  asks about its own host and no other (none yet while its row isn't here). */
export function useVmBridges(only?: { row: HostOverview | undefined }): ReadonlySet<string> {
  const { data: hosts } = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview, enabled: !only });
  const { data: appliances } = useQuery({ queryKey: APPLIANCES_OVERVIEW_KEY, queryFn: listAppliancesOverview, enabled: !only });
  const node = only?.row;
  const { data: vms } = useQuery({
    queryKey: ["interface-bridges", { host: node?.id }],
    queryFn: () => listHostBridges(node!.id),
    enabled: !!node,
  });
  const guests = useQueries({
    queries: (node?.appliances ?? []).map(({ id }) => ({ queryKey: applianceOverviewKey(id), queryFn: () => getApplianceOverview(id) })),
    combine: (all) => all.flatMap((q) => q.data ?? []),
  });
  return useMemo(
    () =>
      new Set([
        ...[...(only ? [] : (hosts ?? [])).flatMap((h) => h.interfaces), ...(only ? guests : (appliances ?? [])).flatMap((a) => a.ports)].flatMap((end) =>
          (end.bridges ?? []).map((b) => ("interface_id" in b ? b.interface_id : b.bridge_interface_id))
        ),
        ...(vms ?? []).map((b) => b.bridge_interface_id),
      ]),
    // `only` is a new object at every render: what it stands for is in `node`.
    [!only, hosts, appliances, guests, vms]
  );
}
