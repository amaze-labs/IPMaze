import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { listHostsOverview } from "@/api/endpoints/hosts";
import { listNetworks } from "@/api/endpoints/networks";
import { listSites } from "@/api/endpoints/sites";
import { isMeshNetwork } from "@/lib/networks";

/**
 * Where the two ends of a cable are (#376): a cable joins two things at ONE
 * site, so the connect dialogs never offer an end at another site.
 *
 * An interface is where its network is, else where its host is (the host
 * overview's `site_id`, from `derive_host_sites`); a mesh range has no site
 * and doesn't count. An appliance is at its own site. An end whose site is
 * not known (a new host with no address yet) is offered everywhere: nothing
 * says it is elsewhere, and cabling it is how it gets placed.
 */
export const sameSiteOrUnknown = (a: string | null, b: string | null) => a === null || b === null || a === b;

/** The reads behind it: the Networks, Hosts and Sites pages' own caches. */
export function useCableSites(enabled: boolean) {
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks, enabled });
  const hostsQ = useQuery({ queryKey: ["hosts", "overview"], queryFn: listHostsOverview, enabled });
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites, enabled });
  const netSite = useMemo(() => new Map((networksQ.data ?? []).map((n) => [n.id, n.site_id ?? null])), [networksQ.data]);
  const hostSite = useMemo(() => new Map((hostsQ.data ?? []).map((h) => [h.id, h.site_id ?? null])), [hostsQ.data]);
  const meshIds = useMemo(() => new Set((networksQ.data ?? []).filter(isMeshNetwork).map((n) => n.id)), [networksQ.data]);
  const siteName = useMemo(() => new Map((sitesQ.data ?? []).map((s) => [s.id, s.name])), [sitesQ.data]);

  /** The site of an interface, null when not known. */
  const siteOf = useCallback(
    (i: { host_id: string; network_id?: string | null }) =>
      (i.network_id ? netSite.get(i.network_id) : null) ?? hostSite.get(i.host_id) ?? null,
    [netSite, hostSite],
  );
  /** An interface on a mesh range (`wt0`, #343) is a tunnel: no cable. */
  const isTunnel = useCallback((i: { network_id?: string | null }) => !!i.network_id && meshIds.has(i.network_id), [meshIds]);
  return {
    siteOf,
    isTunnel,
    siteName: (id: string | null) => (id ? siteName.get(id) ?? null : null),
    /** True once the reads are in: until then nothing is filtered. */
    ready: !!networksQ.data && !!hostsQ.data,
  };
}
