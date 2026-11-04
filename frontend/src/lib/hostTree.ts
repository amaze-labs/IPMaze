/**
 * Hosts list shapes (spec §3.3 tree, §3.4 flat group-by). Pure: rows in,
 * structure out — no React, no I/O. Both work on the overview rows as the
 * backend sends them; nothing about a host is recomputed here, only where it
 * sits.
 *
 * Tree: Site (or "Unplaced") → Cluster (or "Standalone") → physical node →
 * the VMs on it (current node, or sole eligible node); then one "any of A ·
 * B" pseudo-node per distinct eligible set of 2+ nodes for HA VMs whose
 * current node is unknown; then VMs with no placement at all. Inside
 * Standalone the physical hosts sit one level lower, under their role
 * (#211), as soon as any of them has one.
 */
import type { HostOverview, HostRole, Ref, SiteColor } from "@/api/schemas";
import { ROLE_META, roleRank } from "@/lib/hostRoles";
import i18n, { locale } from "@/i18n";

export type TreeNode =
  | { type: "site"; key: string; siteId: string | null; name: string; color: SiteColor | null; hosts: number; vms: number; children: TreeNode[] }
  | { type: "cluster"; key: string; clusterId: string | null; name: string; hosts: number; children: TreeNode[] }
  | { type: "role"; key: string; role: HostRole | null; name: string; hosts: number; children: TreeNode[] }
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
  /** Node grouping only: VMs of `rows` that can fail over to the node but
   *  are not known to run on it (the "+N HA" of the header). Counted over
   *  the same rows as the guests, so both numbers of the header agree. */
  failover?: number;
}

const UNPLACED = () => i18n.t("hosts:tree.unplaced");
const STANDALONE = () => i18n.t("hosts:tree.standalone");
const ROLE_NOT_SET = () => i18n.t("hosts:tree.roleNotSet");

/** Natural order: pve-2 before pve-10, case-insensitive. */
const natural = (a: string, b: string) =>
  a.localeCompare(b, locale(), { numeric: true, sensitivity: "base" });
const byHostname = (a: HostOverview, b: HostOverview) =>
  natural(a.hostname, b.hostname) || natural(a.id, b.id);

/** Hosts beyond `rows` (e.g. the unfiltered overview), used only to NAME
 *  eligible nodes that a filter removed. Never used to place or count a
 *  row. */
export type HostNames = ReadonlyMap<string, { hostname: string }>;

/**
 * The node a VM is KNOWN to run on: its recorded current node, else its only
 * eligible node (it can only be there), else null — "current node unknown"
 * under HA, never guessed (#133). The one rule the tree, the flat grouping,
 * the rows, the inline panel and the detail page all place a VM by.
 * (`parent_host_ids` has no duplicates: `host_parent` is keyed by the pair.)
 */
export function currentNodeId(row: Pick<HostOverview, "parent_host_id" | "parent_host_ids">): string | null {
  return row.parent_host_id ?? (row.parent_host_ids.length === 1 ? row.parent_host_ids[0] : null);
}

/** A VM is known to run on `nodeId` (the rule `place` nests by). */
const runsOn = (vm: HostOverview, nodeId: string) => currentNodeId(vm) === nodeId;

interface AnyOfEntry {
  key: string;
  /** The FULL eligible set: named nodes by hostname, then unnamed ones. */
  nodeIds: string[];
  label: string;
  /** First present node by hostname: whose site/cluster the entry sits in. */
  anchor: HostOverview;
  vms: HostOverview[];
}

/**
 * Where every row hangs, resolved once against the whole row set: `top`
 * (physical hosts, and VMs with no placement we can draw), `guests` (node id
 * → the VMs on it) and `anyOf` (one entry per distinct eligible set of HA
 * VMs whose current node is unknown). All lists come out in hostname order.
 *
 * Placement is decided from the row's own facts, never from what survived a
 * filter — drawing a VM on a node it is not known to run on is the
 * guessed-primary falsification #133 forbids:
 * - guest of N: `parent_host_id === N`, or `parent_host_id === null` with
 *   exactly one eligible node N (it can only run there) — and N is present;
 * - any-of: `parent_host_id === null` with 2+ eligible nodes, keyed and
 *   labelled by the FULL set (absent nodes named via `names` when known,
 *   else counted as "+N"), provided at least one of them is present;
 * - otherwise top, under the VM's own site/cluster. In particular a current
 *   node that is filtered out is not guessed: the VM does not move to
 *   another eligible node.
 * A placed VM is grouped by its NODE's site and cluster MEMBERSHIP, not its
 * own: the tree reads Site → hypervisor cluster → node → VM, and a k8s VM on
 * a Proxmox node belongs under that node (it keeps its own cluster chip on
 * the row). The eligible nodes of one VM are one cluster (a backend rule),
 * so for an HA VM the first present node by hostname stands for the set.
 * Only physical rows can be nodes, and a physical row is always top, so
 * every guest has a visible parent.
 */
function place(rows: HostOverview[], names?: HostNames) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const node = (id: string | null) => {
    const h = id ? byId.get(id) : undefined;
    return h && h.kind === "physical" ? h : undefined;
  };
  const top: HostOverview[] = [];
  const guests = new Map<string, HostOverview[]>();
  const anyOf = new Map<string, AnyOfEntry>();
  const addGuest = (n: HostOverview, vm: HostOverview) => guests.set(n.id, [...(guests.get(n.id) ?? []), vm]);

  for (const row of [...rows].sort(byHostname)) {
    const eligible = [...new Set(row.parent_host_ids)];
    const currentId = currentNodeId(row);
    if (row.kind === "physical") {
      top.push(row);
    } else if (currentId !== null) {
      const current = node(currentId);
      if (current) addGuest(current, row);
      else top.push(row);
    } else if (eligible.length >= 2) {
      const present = eligible.map(node).filter((h): h is HostOverview => !!h).sort(byHostname);
      if (present.length === 0) {
        top.push(row);
        continue;
      }
      // Key: the full set's ids sorted as ids (not hostnames), so it
      // survives a rename. Every VM of one set resolves to the same anchor,
      // hence the same site/cluster group: the key is unique in the tree.
      const key = `anyof:${[...eligible].sort().join(",")}`;
      let e = anyOf.get(key);
      if (!e) {
        const hostname = (id: string) => byId.get(id)?.hostname ?? names?.get(id)?.hostname;
        const named = eligible
          .filter((id) => hostname(id) !== undefined)
          .sort((a, b) => natural(hostname(a)!, hostname(b)!) || natural(a, b));
        const unnamed = eligible.filter((id) => hostname(id) === undefined).sort();
        const parts = named.map((id) => hostname(id)!);
        if (unnamed.length > 0) parts.push(`+${unnamed.length}`);
        e = { key, nodeIds: [...named, ...unnamed], label: i18n.t("hosts:tree.anyOf", { nodes: parts.join(" · ") }), anchor: present[0], vms: [] };
        anyOf.set(key, e);
      }
      e.vms.push(row);
    } else {
      top.push(row);
    }
  }
  return { top, guests, anyOf: [...anyOf.values()] };
}

function siteName(siteId: string | null, sites: Map<string, { name: string }>): string {
  if (!siteId) return UNPLACED();
  return sites.get(siteId)?.name ?? i18n.t("hosts:tree.unknownSite");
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

/**
 * Standalone's physical hosts, one group per role in the catalogue's order,
 * "Not set" last (#211). Left as they are while none has a role: a site
 * nobody has given roles to reads as before, with no lone "Not set". The
 * role is the host's own field, never guessed from its name.
 */
function byRole(leaves: TreeNode[], sKey: string): TreeNode[] {
  const roleOf = (n: TreeNode) => (n.type === "host" ? n.host.role : null);
  if (leaves.every((n) => roleOf(n) === null)) return leaves;
  const groups = new Map<HostRole | null, TreeNode[]>();
  for (const n of leaves) groups.set(roleOf(n), [...(groups.get(roleOf(n)) ?? []), n]);
  return [...groups.entries()]
    .sort(([a], [b]) => roleRank(a) - roleRank(b))
    .map(([role, children]): TreeNode => ({
      type: "role",
      key: `role:${sKey}:${role ?? "none"}`,
      role,
      name: role === null ? ROLE_NOT_SET() : ROLE_META[role].group,
      hosts: countHosts(children).hosts,
      children,
    }));
}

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
  anyOf: AnyOfEntry[];
}

export function buildHostTree(
  rows: HostOverview[],
  sites: Map<string, { name: string; color?: SiteColor | null }>,
  names?: HostNames,
): TreeNode[] {
  const { top, guests, anyOf } = place(rows, names);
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
      bucket = { id: anchor.cluster?.id ?? null, name: anchor.cluster?.name ?? STANDALONE(), top: [], anyOf: [] };
      site.clusters.set(cKey, bucket);
    }
    return bucket;
  };

  for (const row of top) bucketFor(row).top.push(row);
  for (const e of anyOf) bucketFor(e.anchor).anyOf.push(e);

  const out: TreeNode[] = [];
  for (const site of sortGroups([...siteBuckets.values()])) {
    const sKey = site.id ?? "none";
    const clusterNodes: TreeNode[] = [];
    for (const c of sortGroups([...site.clusters.values()])) {
      // Physical hosts (each with its current guests) — in Standalone,
      // under their role once any has one — then the any-of pseudo-nodes,
      // then VMs with no placement.
      const physical = c.top
        .filter((h) => h.kind === "physical")
        .map((h) => hostLeaf(h, (guests.get(h.id) ?? []).map((g) => hostLeaf(g))));
      const children: TreeNode[] = [
        ...(c.id === null ? byRole(physical, sKey) : physical),
        ...c.anyOf
          .sort((a, b) => natural(a.label, b.label))
          .map((e): TreeNode => ({
            type: "any-of",
            key: e.key,
            nodeIds: e.nodeIds,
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
    const color = site.id ? (sites.get(site.id)?.color ?? null) : null;
    out.push({ type: "site", key: `site:${sKey}`, siteId: site.id, name: site.name, color, hosts, vms, children: clusterNodes });
  }
  return out;
}

/**
 * Filter a tree without breaking it: a node stays when it matches or any
 * descendant does. Returned sets are of node keys:
 * - `dimmed`: row-like nodes — hosts and "any of" pseudo-nodes — kept only
 *   as context for a matching descendant. A pseudo-node is not a host, so
 *   it never matches itself and is always dimmed when it stays. Site,
 *   cluster and role headers are never dimmed; they are dropped when empty;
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
    if (!self && (node.type === "host" || node.type === "any-of")) dimmed.add(node.key);
    if (node.type === "site") return { ...node, ...countHosts(children), children };
    if (node.type === "cluster" || node.type === "role") return { ...node, hosts: countHosts(children).hosts, children };
    return { ...node, children };
  };

  const kept = tree.map((n) => walk(n, [])).filter((n): n is TreeNode => n !== null);
  return { tree: kept, dimmed, expand };
}

/** Keys of `key`'s ancestors, root first; empty when it is not in the tree. */
export function ancestorsOf(tree: TreeNode[], key: string): string[] {
  const walk = (nodes: TreeNode[], path: string[]): string[] | null => {
    for (const n of nodes) {
      if (n.key === key) return path;
      const r = walk(n.children, [...path, n.key]);
      if (r) return r;
    }
    return null;
  };
  return walk(tree, []) ?? [];
}

/** Keys of every node that has children, in display order. */
export function parentKeys(tree: TreeNode[]): string[] {
  const out: string[] = [];
  const walk = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      if (n.children.length === 0) continue;
      out.push(n.key);
      walk(n.children);
    }
  };
  walk(tree);
  return out;
}

/**
 * Flat-mode groups. Each grouping states exactly the value of the column it
 * replaces, so it uses the ROW's own facts (unlike the tree, which files a
 * VM under its node):
 * - `site`: the row's derived `site_id`; "Unplaced" last.
 * - `cluster`: membership, else the derived hypervisor cluster (a VM with no
 *   cluster of its own still reads as part of its nodes' cluster, as the
 *   dashed chip in the Cluster column does); "Standalone" last.
 * - `node`: one group per hypervisor node (the node row on top, the VMs
 *   known to run on it in `nested`), then one "any of …" group per eligible
 *   set of HA VMs with an unknown current node, then "Node hidden by
 *   filters" for VMs that have a placement but none of whose nodes survived
 *   the filter (the node is never guessed, #133), then "Not on a
 *   hypervisor" for everything else. A hypervisor is a physical host in ANY
 *   VM's eligible set (its own `guest_ids`, so a filter never demotes it):
 *   it keeps its group with zero current guests, and `failover` counts the
 *   VMs of `rows` that can only fail over to it.
 * Rows are sorted by hostname; the table re-sorts inside groups.
 */
export function groupHosts(
  rows: HostOverview[],
  by: GroupBy,
  sites: Map<string, { name: string }>,
  names?: HostNames,
): HostGroup[] {
  const sorted = [...rows].sort(byHostname);
  if (by === "none") return [{ key: "all", label: i18n.t("hosts:tree.allHosts"), rows: sorted }];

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
        name: ref?.name ?? (by === "site" ? UNPLACED() : STANDALONE()),
        sub: ref ? undefined : by === "site" ? i18n.t("hosts:tree.noDerivedSite") : i18n.t("hosts:tree.noCluster"),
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
  const { top, guests, anyOf } = place(rows, names);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const isHypervisor = (r: HostOverview) => r.kind === "physical" && (guests.has(r.id) || r.guest_ids.length > 0);
  const out: HostGroup[] = top.filter(isHypervisor).map((node) => {
    const vms = guests.get(node.id) ?? [];
    // Over the rows present only, like `vms`: a VM a filter removed is
    // counted neither as a guest nor as a failover.
    const failover = node.guest_ids.filter((id) => {
      const vm = byId.get(id);
      return vm !== undefined && !runsOn(vm, node.id);
    }).length;
    return {
      key: `node:${node.id}`,
      label: node.hostname,
      sub: failover
        ? i18n.t("hosts:tree.nodeSubHa", { vms: i18n.t("common:counts.vms", { count: vms.length }), failover })
        : i18n.t("common:counts.vms", { count: vms.length }),
      rows: [node],
      nested: new Map([[node.id, vms]]),
      failover,
    };
  });
  const anyOfGroups = anyOf
    .map((e) => ({ key: e.key, label: e.label, sub: i18n.t("hosts:tree.currentNodeUnknown"), rows: e.vms }))
    .sort((a, b) => natural(a.label, b.label));
  out.push(...anyOfGroups);
  const rest = top.filter((r) => !isHypervisor(r));
  // A VM with a placement lands in `top` when the node it is known to run on
  // is not in `rows` — even if another of its eligible nodes is: it is never
  // moved there — or when it is HA with none of its eligible nodes present.
  // It does run on a hypervisor, we just cannot draw it. Why the node is
  // missing (a filter, the `?site=` scope) is not ours to say.
  const placed = (r: HostOverview) => r.kind === "virtual" && (r.parent_host_id != null || r.parent_host_ids.length > 0);
  const hidden = rest.filter(placed);
  const none = rest.filter((r) => !placed(r));
  if (hidden.length > 0) out.push({ key: "node:hidden", label: i18n.t("hosts:tree.nodeNotShown"), rows: hidden });
  if (none.length > 0) out.push({ key: "node:none", label: i18n.t("hosts:tree.notOnHypervisor"), rows: none });
  return out;
}
