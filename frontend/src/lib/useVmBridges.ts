import { createContext, useContext, useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";

import { APPLIANCES_OVERVIEW_KEY, applianceOverviewKey, getApplianceOverview, listAppliancesOverview } from "@/api/endpoints/appliances";
import { listHostBridges } from "@/api/endpoints/hostLinks";
import { listHostsOverview } from "@/api/endpoints/hosts";
import type { HostOverview } from "@/api/schemas";

/** A host page has its own host's row and the ones around it (#754), its guests
 *  among them: what is on that host's interfaces is read off those, never off
 *  the whole lists. `hosts`: not here yet while undefined. */
export const VmBridgesAround = createContext<{ row: HostOverview; hosts: HostOverview[] | undefined } | null>(null);

/** The interfaces a VM or a virtual appliance is bridged to. It is recorded at
 *  that end only: the node's own row doesn't say it. `only`: a form, which
 *  asks about its own host and no other (none yet while its row isn't here).
 *  Under `VmBridgesAround` only the ends on that host's interfaces are known. */
export function useVmBridges(only?: { row: HostOverview | undefined }): ReadonlySet<string> {
  const page = useContext(VmBridgesAround);
  const around = only ? null : page;
  const whole = !only && !around;
  const { data: hosts } = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview, enabled: whole });
  const { data: appliances } = useQuery({ queryKey: APPLIANCES_OVERVIEW_KEY, queryFn: listAppliancesOverview, enabled: whole });
  const node = only?.row;
  const { data: vms } = useQuery({
    queryKey: ["interface-bridges", { host: node?.id }],
    queryFn: () => listHostBridges(node!.id),
    enabled: !!node,
  });
  // The virtual appliances placed on the one host asked about, by id.
  const guests = useQueries({
    queries: ((node ?? around?.row)?.appliances ?? []).map(({ id }) => ({ queryKey: applianceOverviewKey(id), queryFn: () => getApplianceOverview(id) })),
    combine: (all) => ({ rows: all.flatMap((q) => q.data ?? []), pending: all.some((q) => !q.data) }),
  });
  return useMemo(() => {
    // Until both are here any of them may carry a VM: none is called unused.
    if (around && (!around.hosts || guests.pending)) return new Set(around.row.interfaces.map((i) => i.id));
    const vmEnds = only ? [] : (around ? around.hosts! : (hosts ?? [])).flatMap((h) => h.interfaces);
    const ports = (whole ? (appliances ?? []) : guests.rows).flatMap((a) => a.ports);
    return new Set([
      ...[...vmEnds, ...ports].flatMap((end) =>
        (end.bridges ?? []).map((b) => ("interface_id" in b ? b.interface_id : b.bridge_interface_id))
      ),
      ...(vms ?? []).map((b) => b.bridge_interface_id),
    ]);
    // `only` is a new object at every render: what it stands for is in `node`.
  }, [!only, around, hosts, appliances, guests, vms]);
}
