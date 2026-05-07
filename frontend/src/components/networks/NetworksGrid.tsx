import { useMemo } from "react";

import { Interface, Network, Site, Wifi } from "@/api/schemas";
import { NetworkCard } from "./NetworkCard";

interface NetworksGridProps {
  networks: Network[];
  sites: Site[];
  wifis: Wifi[];
  interfaces: Interface[];
  onEdit: (network: Network) => void;
  onViewIps: (network: Network) => void;
}

export function NetworksGrid({
  networks,
  sites,
  wifis,
  interfaces,
  onEdit,
  onViewIps,
}: NetworksGridProps) {
  const sitesById = useMemo(
    () => new Map(sites.map((s) => [s.id, s])),
    [sites]
  );
  const wifisById = useMemo(
    () => new Map(wifis.map((w) => [w.id, w])),
    [wifis]
  );

  // Pre-compute interface and host counts per network
  const counts = useMemo(() => {
    const ifaceCount = new Map<string, number>();
    const hostSets = new Map<string, Set<string>>();
    for (const iface of interfaces) {
      ifaceCount.set(
        iface.network_id,
        (ifaceCount.get(iface.network_id) ?? 0) + 1
      );
      let set = hostSets.get(iface.network_id);
      if (!set) {
        set = new Set<string>();
        hostSets.set(iface.network_id, set);
      }
      set.add(iface.host_id);
    }
    return { ifaceCount, hostSets };
  }, [interfaces]);

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5">
      {networks.map((network, i) => (
        <NetworkCard
          key={network.id}
          network={network}
          site={sitesById.get(network.site_id)}
          wifi={network.wifi_id ? wifisById.get(network.wifi_id) : undefined}
          interfaceCount={counts.ifaceCount.get(network.id) ?? 0}
          hostCount={counts.hostSets.get(network.id)?.size ?? 0}
          onEdit={onEdit}
          onViewIps={onViewIps}
          index={i}
        />
      ))}
    </div>
  );
}
