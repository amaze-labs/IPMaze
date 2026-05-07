import { useMemo } from "react";

import { Interface, Network, Site } from "@/api/schemas";
import { SiteCard } from "./SiteCard";

interface SitesGridProps {
  sites: Site[];
  networks: Network[];
  interfaces: Interface[];
  onEdit: (site: Site) => void;
}

export function SitesGrid({
  sites,
  networks,
  interfaces,
  onEdit,
}: SitesGridProps) {
  const counts = useMemo(() => {
    // network_id -> site_id
    const networkSite = new Map<string, string>();
    // site_id -> count of networks
    const networkCount = new Map<string, number>();
    for (const n of networks) {
      networkSite.set(n.id, n.site_id);
      networkCount.set(n.site_id, (networkCount.get(n.site_id) ?? 0) + 1);
    }

    // site_id -> Set<host_id> (unique hosts using any network of this site)
    const hostSets = new Map<string, Set<string>>();
    for (const iface of interfaces) {
      const siteId = networkSite.get(iface.network_id);
      if (!siteId) continue;
      let set = hostSets.get(siteId);
      if (!set) {
        set = new Set<string>();
        hostSets.set(siteId, set);
      }
      set.add(iface.host_id);
    }

    return { networkCount, hostSets };
  }, [networks, interfaces]);

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5">
      {sites.map((site, i) => (
        <SiteCard
          key={site.id}
          site={site}
          networkCount={counts.networkCount.get(site.id) ?? 0}
          hostCount={counts.hostSets.get(site.id)?.size ?? 0}
          onEdit={onEdit}
          index={i}
        />
      ))}
    </div>
  );
}
