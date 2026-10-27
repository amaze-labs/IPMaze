/**
 * The Hosts Split view (#260): what its navigator lists and what a pick
 * holds. Pure, and read off `buildHostTree` — a pick is a node of the SAME
 * tree the Tree view draws, so a host is never placed differently in the
 * two views (a VM sits under its node's site, #133).
 *
 * A pick is a tree node key (`site:<id>`, `cluster:<site>:<id|none>`,
 * `role:<site>:<role|none>`) or `all`.
 */
import type { HostOverview } from "@/api/schemas";
import type { TreeNode } from "@/lib/hostTree";

export const ALL_PICK = "all";

/** The site id a pick key sits in (`null`: every site, or Unplaced). Tree
 *  keys carry it second: `cluster:<site>:…`, `role:<site>:…`, `site:<site>`. */
export function pickSite(key: string): string | null {
  if (key === ALL_PICK) return null;
  const site = key.split(":")[1];
  return !site || site === "none" ? null : site;
}

/** Every host under a tree node, in tree order (a node, then its guests). */
export function hostsUnder(node: TreeNode): HostOverview[] {
  const out: HostOverview[] = [];
  const walk = (n: TreeNode) => {
    if (n.type === "host") out.push(n.host);
    n.children.forEach(walk);
  };
  walk(node);
  return out;
}

/** The site, cluster or role node a key names, with the site it sits in;
 *  never a host or an "any of" (they are not picks). */
export function findPick(tree: TreeNode[], key: string): { node: TreeNode; site: Extract<TreeNode, { type: "site" }> } | null {
  for (const site of tree) {
    if (site.type !== "site") continue;
    if (site.key === key) return { node: site, site };
    for (const c of site.children) {
      if (c.key === key) return { node: c, site };
      for (const r of c.children) if (r.type === "role" && r.key === key) return { node: r, site };
    }
  }
  return null;
}
