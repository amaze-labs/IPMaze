import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { listCloudNetworks } from "@/api/endpoints/appliances";
import { listOverlays } from "@/api/endpoints/overlays";
import { listSites } from "@/api/endpoints/sites";
import type { Network } from "@/api/schemas";
import { networkPlace } from "@/lib/networks";

/** Under `["appliances"]`: a saved one is asked again with them. */
const CLOUD_NETWORKS_KEY = ["appliances", "cloud-networks"] as const;

/** `networkPlace` with its lookups loaded: the sites (`["sites"]`), the
 *  overlays (`["overlays"]`, for a mesh network's `mesh · <name>`) and the
 *  virtual networks (for a cloud subnet's). */
export function useNetworkPlace(enabled = true): (n: Network) => string | undefined {
  const sitesQ = useQuery({ queryKey: ["sites"], queryFn: listSites, enabled });
  const overlaysQ = useQuery({ queryKey: ["overlays"], queryFn: listOverlays, enabled });
  const cloudQ = useQuery({ queryKey: CLOUD_NETWORKS_KEY, queryFn: listCloudNetworks, enabled });
  const siteNameById = useMemo(() => new Map((sitesQ.data ?? []).map((s) => [s.id, s.name])), [sitesQ.data]);
  const overlayByNet = useMemo(
    () =>
      new Map(
        (overlaysQ.data ?? []).flatMap((o) => (o.network_id ? [[o.network_id, o.name] as [string, string]] : []))
      ),
    [overlaysQ.data]
  );
  const cloudNetworkById = useMemo(
    () => new Map((cloudQ.data ?? []).map((a) => [a.id, a.name])),
    [cloudQ.data]
  );
  return useCallback(
    (n: Network) => networkPlace(n, siteNameById, overlayByNet, cloudNetworkById),
    [siteNameById, overlayByNet, cloudNetworkById]
  );
}
