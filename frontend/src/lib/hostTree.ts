/**
 * Hosts list shapes (spec §3.3 tree, §3.4 flat group-by). Pure: rows in,
 * structure out — no React, no I/O. Both work on the overview rows as the
 * backend sends them; nothing about a host is recomputed here, only where it
 * sits.
 *
 * Tree: Site (or "Unplaced") → Cluster (or "Standalone") → physical node →
 * the VMs on it (current node, or sole eligible node); then one "any of A ·
 * B" pseudo-node per distinct eligible set of 2+ nodes for HA VMs whose
 * current node is unknown; then VMs with no placement at all.
 */
import type { HostOverview, Ref } from "@/api/schemas";

export type TreeNode =
  | { type: "site"; key: string; siteId: string | null; name: string; hosts: number; vms: number; children: TreeNode[] }
  | { type: "cluster"; key: string; clusterId: string | null; name: string; hosts: number; children: TreeNode[] }
  | { type: "host"; key: string; host: HostOverview; children: TreeNode[] }
  | { type: "any-of"; key: string; nodeIds: string[]; label: string; children: TreeNode[] };

export type GroupBy = "none" | "site" | "cluster" | "node";

export interface HostGroup {
  key: string;
  label: string;
  sub?: string;
  /** Top-level rows of the group, in display order. */
  rows: HostOverview[];
  /** Node grouping only: row id → the rows rendered under it with a tree
   *  line (a hypervisor node → the VMs currently on it). */
  nested?: Map<string, HostOverview[]>;
}

const UNPLACED = "Unplaced";
const STANDALONE = "Standalone";

/** Natural order: pve-2 before pve-10, case-insensitive. */
const natural = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
const byHostname = (a: HostOverview, b: HostOverview) =>
  natural(a.hostname, b.hostname) || natural(a.id, b.id);

/**
 * Where every row hangs, resolved once against the whole row set: `top`
 * (physical hosts, VMs with no placement), `guests` (node id → the VMs on
 * it: current node, or sole eligible node) and `anyOf` (HA VMs whose current
 * node is unknown among 2+ eligible nodes, one entry per distinct set). All lists come out in hostname order.
 *
 * A VM with placement is grouped by its NODE's site and its node's cluster
 * MEMBERSHIP, not by its own: the tree reads Site → hypervisor cluster → node
 * → VM, and a k8s VM on a Proxmox node belongs under that node (it keeps its
 * own cluster chip on the row). The eligible nodes of one VM are one cluster
 * (a backend rule), so for an HA VM the first node by hostname stands for
 * the set (`nodes[0]`). A VM with no current node but exactly ONE eligible
 * node can only run there, so it is that node's guest; `anyOf` is for sets
 * of 2+. Only physical rows present in `rows` can be nodes: a current node
 * that is missing counts as unknown, and a VM none of whose eligible nodes
 * are present is `top`, filed under its own site/cluster.
 * A physical row is always `top`, so every guest has a visible parent.
 */
function place(rows: HostOverview[]) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const node = (id: string | null) => {
    const h = id ? byId.get(id) : undefined;
    return h && h.kind === "physical" ? h : undefined;
  };
  const top: HostOverview[] = [];
  const guests = new Map<string, HostOverview[]>();
  const anyOf = new Map<string, { nodes: HostOverview[]; vms: HostOverview[] }>();
  for (const row of [...rows].sort(byHostname)) {
    if (row.kind === "physical") {
      top.push(row);
      continue;
    }
    const current = node(row.parent_host_id);
    if (current) {
      guests.set(current.id, [...(guests.get(current.id) ?? []), row]);
      continue;
    }
    const nodes = row.parent_host_ids
      .map(node)
      .filter((h): h is HostOverview => !!h)
      .sort(byHostname);
    if (nodes.length === 0) {
      top.push(row);
      continue;
    }
    if (nodes.length === 1) {
      // One eligible node: it can only run there — a plain guest, never an
      // "any of <one node>" pseudo-node.
      guests.set(nodes[0].id, [...(guests.get(nodes[0].id) ?? []), row]);
      continue;
    }
    const k = anyOfKey(nodes);
    const e = anyOf.get(k) ?? { nodes, vms: [] };
    e.vms.push(row);
    anyOf.set(k, e);
  }
  return { top, guests, anyOf };
}

/** The any-of key sorts the node ids themselves (not the hostnames), so it
 *  survives a rename. Every VM of one set resolves to the same anchor node,
 *  hence the same site/cluster group: the key is unique across the tree. */
const anyOfKey = (nodes: HostOverview[]) => `anyof:${nodes.map((n) => n.id).sort().join(",")}`;
const anyOfLabel = (nodes: HostOverview[]) => `any of ${nodes.map((n) => n.hostname).join(" · ")}`;

function siteName(siteId: string | null, sites: Map<string, { name: string }>): string {
  if (!siteId) return UNPLACED;
  return sites.get(siteId)?.name ?? "Unknown site";
}

/** Named groups by name, the null group ("Unplaced", "Standalone", …) last:
 *  it collects what could not be placed, so it closes the list instead of
 *  sorting among real names. */
function sortGroups<T extends { id: string | null; name: string }>(groups: T[]): T[] {
  return groups.sort((a, b) => {
    if ((a.id === null) !== (b.id === null)) return a.id === null ? 1 : -1;
    return natural(a.name, b.name) || natural(a.id ?? "", b.id ?? "");
  });
}

const hostLeaf = (host: HostOverview, children: TreeNode[] = []): TreeNode => ({
  type: "host",
  key: `host:${host.id}`,
  host,
  children,
});

function countHosts(nodes: TreeNode[]): { hosts: number; vms: number } {
  let hosts = 0;
  let vms = 0;
  for (const n of nodes) {
    if (n.type === "host") {
      hosts += 1;
      if (n.host.kind === "virtual") vms += 1;
    }
    const sub = countHosts(n.children);
    hosts += sub.hosts;
    vms += sub.vms;
  }
  return { hosts, vms };
}

interface ClusterBucket {
  id: string | null;
  name: string;
  top: HostOverview[];
  anyOf: { key: string; nodes: HostOverview[]; vms: HostOverview[] }[];
}

export function buildHostTree(rows: HostOverview[], sites: Map<string, { name: string }>): TreeNode[] {
  const { top, guests, anyOf } = place(rows);
  const siteBuckets = new Map<string, { id: string | null; name: string; clusters: Map<string, ClusterBucket> }>();

  const bucketFor = (anchor: HostOverview): ClusterBucket => {
    const sKey = anchor.site_id ?? "none";
    let site = siteBuckets.get(sKey);
    if (!site) {
      site = { id: anchor.site_id, name: siteName(anchor.site_id, sites), clusters: new Map() };
      siteBuckets.set(sKey, site);
    }
    const cKey = anchor.cluster?.id ?? "none";
    let bucket = site.clusters.get(cKey);
    if (!bucket) {
      bucket = { id: anchor.cluster?.id ?? null, name: anchor.cluster?.name ?? STANDALONE, top: [], anyOf: [] };
      site.clusters.set(cKey, bucket);
    }
    return bucket;
  };

  for (const row of top) bucketFor(row).top.push(row);
  for (const [key, e] of anyOf) bucketFor(e.nodes[0]).anyOf.push({ key, ...e });

  const out: TreeNode[] = [];
  for (const site of sortGroups([...siteBuckets.values()])) {
    const sKey = site.id ?? "none";
    const clusterNodes: TreeNode[] = [];
    for (const c of sortGroups([...site.clusters.values()])) {
      // Physical hosts (each with its current guests), then the any-of
      // pseudo-nodes, then VMs with no placement.
      const children: TreeNode[] = [
        ...c.top
          .filter((h) => h.kind === "physical")
          .map((h) => hostLeaf(h, (guests.get(h.id) ?? []).map((g) => hostLeaf(g)))),
        ...c.anyOf
          .map((e) => ({ ...e, label: anyOfLabel(e.nodes) }))
          .sort((a, b) => natural(a.label, b.label))
          .map((e): TreeNode => ({
            type: "any-of",
            key: e.key,
            nodeIds: e.nodes.map((n) => n.id),
            label: e.label,
            children: e.vms.map((v) => hostLeaf(v)),
          })),
        ...c.top.filter((h) => h.kind !== "physical").map((h) => hostLeaf(h)),
      ];
      if (children.length === 0) continue;
      clusterNodes.push({
        type: "cluster",
        key: `cluster:${sKey}:${c.id ?? "none"}`,
        clusterId: c.id,
        name: c.name,
        hosts: countHosts(children).hosts,
        children,
      });
    }
    if (clusterNodes.length === 0) continue;
    const { hosts, vms } = countHosts(clusterNodes);
    out.push({ type: "site", key: `site:${sKey}`, siteId: site.id, name: site.name, hosts, vms, children: clusterNodes });
  }
  return out;
}

/**
 * Filter a tree without breaking it: a node stays when it matches or any
 * descendant does. Returned sets are of node keys:
 * - `dimmed`: HOST rows kept only as context for a matching descendant
 *   (group headers never "match" — they are not hosts — so they are never
 *   dimmed; they are simply dropped when empty);
 * - `expand`: every ancestor of a match, so the path to it opens.
 * A matching host keeps only its matching children. Group counts are
 * recomputed over what stays visible (context rows included).
 */
export function visibleWithContext(
  tree: TreeNode[],
  match: (h: HostOverview) => boolean,
): { tree: TreeNode[]; dimmed: Set<string>; expand: Set<string> } {
  const dimmed = new Set<string>();
  const expand = new Set<string>();

  const walk = (node: TreeNode, ancestors: string[]): TreeNode | null => {
    const path = [...ancestors, node.key];
    const children = node.children
      .map((c) => walk(c, path))
      .filter((c): c is TreeNode => c !== null);
    const self = node.type === "host" && match(node.host);
    if (!self && children.length === 0) return null;
    if (self) for (const a of ancestors) expand.add(a);
    if (!self && node.type === "host") dimmed.add(node.key);
    if (node.type === "site") return { ...node, ...countHosts(children), children };
    if (node.type === "cluster") return { ...node, hosts: countHosts(children).hosts, children };
    return { ...node, children };
  };

  const kept = tree.map((n) => walk(n, [])).filter((n): n is TreeNode => n !== null);
  return { tree: kept, dimmed, expand };
}

/**
 * Flat-mode groups. Each grouping states exactly the value of the column it
 * replaces, so it uses the ROW's own facts (unlike the tree, which files a
 * VM under its node):
 * - `site`: the row's derived `site_id`; "Unplaced" last.
 * - `cluster`: membership, else the derived hypervisor cluster (a VM with no
 *   cluster of its own still reads as part of its nodes' cluster, as the
 *   dashed chip in the Cluster column does); "Standalone" last.
 * - `node`: one group per hypervisor node with guests (the node row
 *   on top, its VMs in `nested`), one "any of …" group per eligible set of
 *   HA VMs with an unknown current node, then "Not on a hypervisor" for
 *   everything else.
 * Rows are sorted by hostname; the table re-sorts inside groups.
 */
export function groupHosts(
  rows: HostOverview[],
  by: GroupBy,
  sites: Map<string, { name: string }>,
): HostGroup[] {
  const sorted = [...rows].sort(byHostname);
  if (by === "none") return [{ key: "all", label: "All hosts", rows: sorted }];

  if (by === "site" || by === "cluster") {
    const groups = new Map<string, { id: string | null; name: string; sub?: string; rows: HostOverview[] }>();
    for (const row of sorted) {
      const ref: Ref | null =
        by === "site"
          ? row.site_id
            ? { id: row.site_id, name: siteName(row.site_id, sites) }
            : null
          : (row.cluster ?? row.derived_cluster);
      const k = ref?.id ?? "none";
      const g = groups.get(k) ?? {
        id: ref?.id ?? null,
        name: ref?.name ?? (by === "site" ? UNPLACED : STANDALONE),
        sub: ref ? undefined : by === "site" ? "no derived site" : "no cluster",
        rows: [],
      };
      g.rows.push(row);
      groups.set(k, g);
    }
    return sortGroups([...groups.values()]).map((g) => ({
      key: `${by}:${g.id ?? "none"}`,
      label: g.name,
      sub: g.sub,
      rows: g.rows,
    }));
  }

  // by === "node"
  const { top, guests, anyOf } = place(rows);
  const out: HostGroup[] = top
    .filter((r) => guests.has(r.id))
    .map((node) => {
      const vms = guests.get(node.id) ?? [];
      return {
        key: `node:${node.id}`,
        label: node.hostname,
        sub: `${vms.length} VM${vms.length === 1 ? "" : "s"}`,
        rows: [node],
        nested: new Map([[node.id, vms]]),
      };
    });
  const anyOfGroups = [...anyOf.entries()]
    .map(([key, e]) => ({ key, label: anyOfLabel(e.nodes), sub: "current node unknown", rows: e.vms }))
    .sort((a, b) => natural(a.label, b.label));
  out.push(...anyOfGroups);
  const rest = top.filter((r) => !guests.has(r.id));
  if (rest.length > 0) out.push({ key: "node:none", label: "Not on a hypervisor", rows: rest });
  return out;
}
