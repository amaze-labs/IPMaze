import { useMemo } from "react";

import { Cluster, Host, Vip } from "@/api/schemas";
import { ClusterCard } from "./ClusterCard";

interface ClustersGridProps {
  clusters: Cluster[];
  hosts: Host[];
  vips: Vip[];
  onEdit: (cluster: Cluster) => void;
}

export function ClustersGrid({
  clusters,
  hosts,
  vips,
  onEdit,
}: ClustersGridProps) {
  const counts = useMemo(() => {
    const hostsBy = new Map<string, number>();
    const vipsBy = new Map<string, number>();
    for (const h of hosts) {
      if (h.cluster_id)
        hostsBy.set(h.cluster_id, (hostsBy.get(h.cluster_id) ?? 0) + 1);
    }
    for (const v of vips) {
      if (v.cluster_id)
        vipsBy.set(v.cluster_id, (vipsBy.get(v.cluster_id) ?? 0) + 1);
    }
    return { hostsBy, vipsBy };
  }, [hosts, vips]);

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5">
      {clusters.map((cluster, i) => (
        <ClusterCard
          key={cluster.id}
          cluster={cluster}
          hostCount={counts.hostsBy.get(cluster.id) ?? 0}
          vipCount={counts.vipsBy.get(cluster.id) ?? 0}
          onEdit={onEdit}
          index={i}
        />
      ))}
    </div>
  );
}
