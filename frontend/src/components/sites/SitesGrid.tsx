import { useMemo } from "react";

import { Host, Interface, Network, Site, Vip } from "@/api/schemas";
import { SiteCard } from "./SiteCard";

interface SitesGridProps {
  sites: Site[];
  networks: Network[];
  interfaces: Interface[];
  hosts: Host[];
  vips: Vip[];
  onEdit: (site: Site) => void;
}

export function SitesGrid({
  sites,
  networks,
  interfaces,
  hosts,
  vips,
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

    // host_id -> cluster_id
    const hostCluster = new Map<string, string | null>();
    for (const h of hosts) {
      hostCluster.set(h.id, h.cluster_id ?? null);
    }

    // site_id -> Set<host_id> (unique hosts using any network of this site)
    const hostSets = new Map<string, Set<string>>();
    // site_id -> Set<cluster_id> (unique clusters touching this site)
    const clusterSets = new Map<string, Set<string>>();
    for (const iface of interfaces) {
      const siteId = networkSite.get(iface.network_id);
      if (!siteId) continue;
      let hSet = hostSets.get(siteId);
      if (!hSet) {
        hSet = new Set<string>();
        hostSets.set(siteId, hSet);
      }
      hSet.add(iface.host_id);

      const cid = hostCluster.get(iface.host_id);
      if (cid) {
        let cSet = clusterSets.get(siteId);
        if (!cSet) {
          cSet = new Set<string>();
          clusterSets.set(siteId, cSet);
        }
        cSet.add(cid);
      }
    }

    // site_id -> count of vips (vip.network_id -> site_id)
    const vipCount = new Map<string, number>();
    for (const v of vips) {
      const siteId = networkSite.get(v.network_id);
      if (!siteId) continue;
      vipCount.set(siteId, (vipCount.get(siteId) ?? 0) + 1);

      if (v.cluster_id) {
        let cSet = clusterSets.get(siteId);
        if (!cSet) {
          cSet = new Set<string>();
          clusterSets.set(siteId, cSet);
        }
        cSet.add(v.cluster_id);
      }
    }

    return { networkCount, hostSets, vipCount, clusterSets };
  }, [networks, interfaces, hosts, vips]);

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5">
      {sites.map((site, i) => (
        <SiteCard
          key={site.id}
          site={site}
          networkCount={counts.networkCount.get(site.id) ?? 0}
          hostCount={counts.hostSets.get(site.id)?.size ?? 0}
          vipCount={counts.vipCount.get(site.id) ?? 0}
          clusterCount={counts.clusterSets.get(site.id)?.size ?? 0}
          onEdit={onEdit}
          index={i}
        />
      ))}
    </div>
  );
}
