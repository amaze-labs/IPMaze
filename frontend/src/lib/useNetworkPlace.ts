import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { listOverlays } from "@/api/endpoints/overlays";
import { listSites } from "@/api/endpoints/sites";
import type { Network } from "@/api/schemas";
import { networkPlace } from "@/lib/networks";

/** `networkPlace` with its lookups loaded: the sites (`["sites"]`) and the
 *  overlays (`["overlays"]`, for a mesh network's `mesh · <name>`), the
 *  caches the Sites and Networks pages already fill. */
export function useNetworkPlace(enabled = true): (n: Network) => string | undefined {
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites, enabled });
  const overlaysQ = useQuery({ queryKey: ["overlays"], queryFn: listOverlays, enabled });
  const siteNameById = useMemo(() => new Map((sitesQ.data ?? []).map((s) => [s.id, s.name])), [sitesQ.data]);
  const overlayByNet = useMemo(
    () =>
      new Map(
        (overlaysQ.data ?? []).flatMap((o) => (o.network_id ? [[o.network_id, o.name] as [string, string]] : []))
      ),
    [overlaysQ.data]
  );
  return useCallback((n: Network) => networkPlace(n, siteNameById, overlayByNet), [siteNameById, overlayByNet]);
}
