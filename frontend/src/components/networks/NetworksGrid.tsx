import { useMemo } from "react";

import { Interface, Network, Site, Vip, Wifi } from "@/api/schemas";
import { NetworkCard } from "./NetworkCard";

interface NetworksGridProps {
  networks: Network[];
  sites: Site[];
  wifis: Wifi[];
  interfaces: Interface[];
  vips: Vip[];
  onEdit: (network: Network) => void;
}

export function NetworksGrid({
  networks,
  sites,
  wifis,
  interfaces,
  vips,
  onEdit,
}: NetworksGridProps) {
  const sitesById = useMemo(
    () => new Map(sites.map((s) => [s.id, s])),
    [sites]
  );
  const wifisById = useMemo(
    () => new Map(wifis.map((w) => [w.id, w])),
    [wifis]
  );

  // Per-network counters: unique hosts (a host may have multiple
  // interfaces on the same subnet — count it once) and VIPs.
  const counts = useMemo(() => {
    const hostSets = new Map<string, Set<string>>();
    for (const iface of interfaces) {
      if (!iface.network_id) continue; // network-less interface
      let set = hostSets.get(iface.network_id);
      if (!set) {
        set = new Set<string>();
        hostSets.set(iface.network_id, set);
      }
      set.add(iface.host_id);
    }
    const vipCount = new Map<string, number>();
    for (const v of vips) {
      vipCount.set(v.network_id, (vipCount.get(v.network_id) ?? 0) + 1);
    }
    return { hostSets, vipCount };
  }, [interfaces, vips]);

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5">
      {networks.map((network, i) => (
        <NetworkCard
          key={network.id}
          network={network}
          site={sitesById.get(network.site_id)}
          wifi={network.wifi_id ? wifisById.get(network.wifi_id) : undefined}
          hostCount={counts.hostSets.get(network.id)?.size ?? 0}
          vipCount={counts.vipCount.get(network.id) ?? 0}
          onEdit={onEdit}
          index={i}
        />
      ))}
    </div>
  );
}
