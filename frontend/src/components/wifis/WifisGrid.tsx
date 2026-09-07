import { useMemo } from "react";

import { Network, Wifi } from "@/api/schemas";
import { WifiCard, WifiSiteRef } from "./WifiCard";

interface WifisGridProps {
  wifis: Wifi[];
  networks: Network[];
  /** Derived by the page — see `WifiSiteRef`. Missing key = no site. */
  sitesByWifi: Map<string, WifiSiteRef[]>;
  onEdit: (wifi: Wifi) => void;
}

export function WifisGrid({
  wifis,
  networks,
  sitesByWifi,
  onEdit,
}: WifisGridProps) {
  const networkCountByWifi = useMemo(() => {
    const m = new Map<string, number>();
    for (const n of networks) {
      if (n.wifi_id) m.set(n.wifi_id, (m.get(n.wifi_id) ?? 0) + 1);
    }
    return m;
  }, [networks]);

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5">
      {wifis.map((wifi, i) => (
        <WifiCard
          key={wifi.id}
          wifi={wifi}
          networkCount={networkCountByWifi.get(wifi.id) ?? 0}
          sites={sitesByWifi.get(wifi.id) ?? []}
          onEdit={onEdit}
          index={i}
        />
      ))}
    </div>
  );
}
