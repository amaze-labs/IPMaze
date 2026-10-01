import type { HostOverview } from "@/api/schemas";

/** What the hosts overview says about one label. A label stores only a name
 *  and a description: everything here is read off the hosts carrying it,
 *  whose Site the backend already derived (`site_id`). */
export interface LabelStats {
  hosts: HostOverview[];
  physical: number;
  virtual: number;
  /** [site_id or null for "no site", count], most hosts first. */
  sites: [string | null, number][];
  /** [cluster id, name, count] — Host.cluster_id membership. */
  clusters: [string, string, number][];
  /** [label id, name, count] — the other labels on the same hosts. */
  together: [string, string, number][];
}

const byCount = <T extends unknown[]>(a: T, b: T) =>
  (b[b.length - 1] as number) - (a[a.length - 1] as number);

export function labelStats(labelId: string, rows: HostOverview[]): LabelStats {
  const hosts = rows.filter((r) => r.labels.some((l) => l.id === labelId));
  const sites = new Map<string | null, number>();
  const clusters = new Map<string, [string, number]>();
  const together = new Map<string, [string, number]>();
  for (const h of hosts) {
    sites.set(h.site_id, (sites.get(h.site_id) ?? 0) + 1);
    if (h.cluster) clusters.set(h.cluster.id, [h.cluster.name, (clusters.get(h.cluster.id)?.[1] ?? 0) + 1]);
    for (const l of h.labels) {
      if (l.id !== labelId) together.set(l.id, [l.name, (together.get(l.id)?.[1] ?? 0) + 1]);
    }
  }
  return {
    hosts,
    physical: hosts.filter((h) => h.kind === "physical").length,
    virtual: hosts.filter((h) => h.kind === "virtual").length,
    sites: [...sites].sort(byCount),
    clusters: [...clusters].map(([id, [name, n]]): [string, string, number] => [id, name, n]).sort(byCount),
    together: [...together].map(([id, [name, n]]): [string, string, number] => [id, name, n]).sort(byCount),
  };
}

/** Host count per label in one pass, for the list pane. */
export function hostCounts(rows: HostOverview[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of rows) for (const l of r.labels) counts.set(l.id, (counts.get(l.id) ?? 0) + 1);
  return counts;
}
