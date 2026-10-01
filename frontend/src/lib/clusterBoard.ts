import type { Cluster, HostOverview, Vip } from "@/api/schemas";
import { currentNodeId } from "@/lib/hostTree";

export interface ClusterFacts {
  cluster: Cluster;
  /** Hosts with this cluster_id, by hostname. */
  members: HostOverview[];
  /** VMs placed on its nodes: the overview's `derived_cluster`, never re-derived. */
  guests: HostOverview[];
  /** The clusters its members are placed on (their `derived_cluster`). */
  runsOn: { id: string; name: string }[];
  vips: Vip[];
  /** Distinct derived sites of its members. */
  siteIds: string[];
}

const byHostname = (a: HostOverview, b: HostOverview) =>
  a.hostname.localeCompare(b.hostname, undefined, { numeric: true, sensitivity: "base" });

/** Everything the Clusters board shows, per cluster, in name order. A cluster
 *  stores only a name and a description: the rest is read off the overview. */
export function clusterFacts(clusters: Cluster[], rows: HostOverview[], vips: Vip[]): ClusterFacts[] {
  const sorted = [...rows].sort(byHostname);
  return [...clusters]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }))
    .map((cluster) => {
      const members = sorted.filter((r) => r.cluster?.id === cluster.id);
      const runsOn = new Map<string, { id: string; name: string }>();
      for (const m of members) if (m.derived_cluster) runsOn.set(m.derived_cluster.id, m.derived_cluster);
      return {
        cluster,
        members,
        guests: sorted.filter((r) => r.derived_cluster?.id === cluster.id),
        runsOn: [...runsOn.values()],
        vips: vips.filter((v) => v.cluster_id === cluster.id),
        siteIds: [...new Set(members.flatMap((m) => (m.site_id ? [m.site_id] : [])))],
      };
    });
}

/** A hypervisor's nodes with the VMs KNOWN to run on each (`currentNodeId`),
 *  plus the guests whose current node is unknown. Never guessed (#133). */
export function placeGuests(f: ClusterFacts): { nodes: { node: HostOverview; vms: HostOverview[] }[]; unknown: HostOverview[] } {
  const nodes = f.members.map((node) => ({ node, vms: [] as HostOverview[] }));
  const byId = new Map(nodes.map((n) => [n.node.id, n]));
  const unknown: HostOverview[] = [];
  for (const g of f.guests) {
    const at = byId.get(currentNodeId(g) ?? "");
    if (at) at.vms.push(g);
    else unknown.push(g);
  }
  return { nodes, unknown };
}

/** Board sections: hypervisors (they have guests) get a band; every other
 *  cluster gets a card, unless all its members are already drawn as guests
 *  in a band (a k8s made of VMs) — then the band is where it shows. */
export function boardSections(facts: ClusterFacts[]): { hypervisors: ClusterFacts[]; others: ClusterFacts[] } {
  const hypervisors = facts.filter((f) => f.guests.length > 0);
  const others = facts.filter(
    (f) => f.guests.length === 0 && (f.members.length === 0 || f.members.some((m) => !m.derived_cluster))
  );
  return { hypervisors, others };
}
