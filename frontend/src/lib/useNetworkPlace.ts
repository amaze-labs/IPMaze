import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { listAppliances } from "@/api/endpoints/appliances";
import { listOverlays } from "@/api/endpoints/overlays";
import { listSites } from "@/api/endpoints/sites";
import type { Network } from "@/api/schemas";
import { networkPlace } from "@/lib/networks";

/** `networkPlace` with its lookups loaded: the sites (`["sites"]`), the
 *  overlays (`["overlays"]`, for a mesh network's `mesh · <name>`) and the
 *  appliances (`["appliances"]`, for a subnet's virtual network), the caches
 *  the pages already fill. */
export function useNetworkPlace(enabled = true): (n: Network) => string | undefined {
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites, enabled });
  const overlaysQ = useQuery({ queryKey: ["overlays"], queryFn: listOverlays, enabled });
  const appliancesQ = useQuery({ queryKey: ["appliances"], queryFn: listAppliances, enabled });
  const siteNameById = useMemo(() => new Map((sitesQ.data ?? []).map((s) => [s.id, s.name])), [sitesQ.data]);
  const overlayByNet = useMemo(
    () =>
      new Map(
        (overlaysQ.data ?? []).flatMap((o) => (o.network_id ? [[o.network_id, o.name] as [string, string]] : []))
      ),
    [overlaysQ.data]
  );
  const cloudNetworkById = useMemo(
    () => new Map((appliancesQ.data ?? []).filter((a) => a.kind === "vnet").map((a) => [a.id, a.name])),
    [appliancesQ.data]
  );
  return useCallback(
    (n: Network) => networkPlace(n, siteNameById, overlayByNet, cloudNetworkById),
    [siteNameById, overlayByNet, cloudNetworkById]
  );
}
