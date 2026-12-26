import type { Cluster, HostOverview, Vip } from "@/api/schemas";
import i18n, { locale } from "@/i18n";
import { currentNodeId } from "@/lib/hostTree";

export interface ClusterFacts {
  cluster: Cluster;
  /** Hosts with this cluster_id, by hostname. */
  members: HostOverview[];
  /** VMs placed on its nodes: the overview's `derived_cluster`, never re-derived. */
  guests: HostOverview[];
  /** Virtual appliances that may run on its nodes (#584), once each, by name. */
  appliances: GuestAppliance[];
  /** The clusters its members are placed on (their `derived_cluster`). */
  runsOn: { id: string; name: string }[];
  /** Its VIPs, by address. */
  vips: Vip[];
  /** Distinct derived sites of its members. */
  siteIds: string[];
}

/** `parent_host_id`: the node it is known to run on, else null. */
export type GuestAppliance = Omit<HostOverview["appliances"][number], "current"> & Pick<HostOverview, "parent_host_id" | "parent_host_ids">;

const byHostname = (a: HostOverview, b: HostOverview) =>
  a.hostname.localeCompare(b.hostname, locale(), { numeric: true, sensitivity: "base" });

/** The virtual appliances of some nodes, from what each node lists. */
function guestAppliances(nodes: HostOverview[]): GuestAppliance[] {
  const out = new Map<string, GuestAppliance>();
  for (const node of nodes)
    for (const { current, ...a } of node.appliances) {
      const g = out.get(a.id) ?? { ...a, parent_host_id: null, parent_host_ids: [] };
      g.parent_host_ids.push(node.id);
      if (current) g.parent_host_id = node.id;
      out.set(a.id, g);
    }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, locale(), { numeric: true, sensitivity: "base" }));
}

/** Everything the Clusters board shows, per cluster, in name order. A cluster
 *  stores only a name and a description: the rest is read off the overview. */
export function clusterFacts(clusters: Cluster[], rows: HostOverview[], vips: Vip[]): ClusterFacts[] {
  const sorted = [...rows].sort(byHostname);
  return [...clusters]
    .sort((a, b) => a.name.localeCompare(b.name, locale(), { numeric: true, sensitivity: "base" }))
    .map((cluster) => {
      const members = sorted.filter((r) => r.cluster?.id === cluster.id);
      const runsOn = new Map<string, { id: string; name: string }>();
      for (const m of members) if (m.derived_cluster) runsOn.set(m.derived_cluster.id, m.derived_cluster);
      return {
        cluster,
        members,
        guests: sorted.filter((r) => r.derived_cluster?.id === cluster.id),
        appliances: guestAppliances(members),
        runsOn: [...runsOn.values()],
        // By address: numeric collation orders each IPv4 octet as a number.
        vips: vips
          .filter((v) => v.cluster_id === cluster.id)
          .sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true })),
        siteIds: [...new Set(members.flatMap((m) => (m.site_id ? [m.site_id] : [])))],
      };
    });
}

/** Whether a cluster has a member at the site (its `siteIds`, the overview's
 *  `site_id` of its members). No site picked: every cluster is. */
export const atSite = (f: ClusterFacts, siteId: string | null) => !siteId || f.siteIds.includes(siteId);

/** A cluster's members split by the site scope: the ones drawn, and the
 *  ones at another site (or at none) that the board must say it left out. */
export function scopeMembers(f: ClusterFacts, siteId: string | null): { shown: HostOverview[]; hidden: HostOverview[] } {
  if (!siteId) return { shown: f.members, hidden: [] };
  return {
    shown: f.members.filter((m) => m.site_id === siteId),
    hidden: f.members.filter((m) => m.site_id !== siteId),
  };
}

/** What the scope left out, said in one muted line: "also at SITE-B",
 *  "1 with no site", or both. Null when nothing was. */
export function elsewhereLabel(hidden: HostOverview[], siteName: (id: string) => string | undefined): string | null {
  if (hidden.length === 0) return null;
  const sites = [...new Set(hidden.flatMap((m) => (m.site_id ? [m.site_id] : [])))].map((id) => siteName(id) ?? "—");
  const siteless = hidden.filter((m) => !m.site_id).length;
  return [sites.length > 0 && i18n.t("clusters:board.alsoAt", { sites: sites.join(", ") }), siteless > 0 && i18n.t("clusters:board.noSiteCount", { count: siteless })].filter(Boolean).join(" · ");
}

/** A hypervisor's nodes with the VMs and the virtual appliances KNOWN to run
 *  on each (`currentNodeId`), plus the guests whose current node is unknown.
 *  Never guessed (#133).
 *  With a site picked, only the nodes at that site are drawn: a VM on a
 *  node elsewhere goes with its node, and a VM whose node is unknown stays
 *  while one of its eligible nodes is drawn. A node is a physical member:
 *  a VM recorded as a member is in `strays`, unless it is a guest as well. */
export function placeGuests(
  f: ClusterFacts,
  siteId: string | null = null
): {
  nodes: { node: HostOverview; vms: HostOverview[]; appliances: GuestAppliance[] }[];
  unknown: HostOverview[];
  unknownAppliances: GuestAppliance[];
  strays: HostOverview[];
} {
  const { shown } = scopeMembers(f, siteId);
  const nodes = shown.filter((m) => m.kind === "physical").map((node) => ({ node, vms: [] as HostOverview[], appliances: [] as GuestAppliance[] }));
  const byId = new Map(nodes.map((n) => [n.node.id, n]));
  const members = new Set(f.members.map((m) => m.id));
  const place = <T extends Pick<HostOverview, "parent_host_id" | "parent_host_ids">>(guests: T[], on: (n: (typeof nodes)[number]) => T[]) =>
    guests.filter((g) => {
      const current = currentNodeId(g);
      const at = byId.get(current ?? "");
      if (at) on(at).push(g);
      if (at || (current && members.has(current))) return false; // drawn, or on a node at another site
      return !siteId || g.parent_host_ids.some((id) => byId.has(id));
    });
  const guests = new Set(f.guests.map((g) => g.id));
  return {
    nodes,
    unknown: place(f.guests, (n) => n.vms),
    unknownAppliances: place(f.appliances, (n) => n.appliances),
    strays: shown.filter((m) => m.kind !== "physical" && !guests.has(m.id)),
  };
}

/** A cluster drawn only through its guests: every member is a VM placed on
 *  a hypervisor (`derived_cluster`), so the band already draws them. Its
 *  card is the compact one — VIPs and member chips, pointing at the band. */
export const onlyGuests = (f: ClusterFacts) => f.members.length > 0 && f.members.every((m) => m.derived_cluster);

const hasGuests = (f: ClusterFacts) => f.guests.length + f.appliances.length > 0;

/** Board sections: hypervisors (they have guests, VMs or virtual appliances)
 *  get a band; every other cluster gets a card — a k8s of VMs too, compact
 *  (`onlyGuests`), since its name and its VIPs have no other place on the
 *  board (#365). */
export function boardSections(facts: ClusterFacts[]): { hypervisors: ClusterFacts[]; others: ClusterFacts[] } {
  return {
    hypervisors: facts.filter(hasGuests),
    others: facts.filter((f) => !hasGuests(f)),
  };
}
