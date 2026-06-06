import ELK, { ElkNode } from "elkjs/lib/elk.bundled.js";
import { Node } from "@xyflow/react";

import { TopoNode } from "@/api/schemas";
import { NODE_SIZES, GROUP_PADDING } from "./TopoNodes";

// Minimal edge shape ELK needs — both TopoEdge and the page's EdgeSpec satisfy
// it, so layout doesn't care which it's handed.
interface LayoutEdge {
  id: string;
  source: string;
  target: string;
}

const elk = new ELK();

export const UNSCOPED_GROUP_ID = "group:unscoped";

const ROOT_OPTIONS: Record<string, string> = {
  "elk.algorithm": "layered",
  "elk.direction": "DOWN",
  // Lay nested children out together with their parents so cross-group
  // edges (cabling between sites, VPNs) route correctly.
  "elk.hierarchyHandling": "INCLUDE_CHILDREN",
  "elk.layered.spacing.nodeNodeBetweenLayers": "64",
  "elk.spacing.nodeNode": "44",
  "elk.spacing.componentComponent": "70",
  "elk.padding": "[top=24,left=24,bottom=24,right=24]",
};

const LEAF_TYPES = new Set(["network", "appliance", "host", "vip"]);

/**
 * Run ELK ('layered', DOWN) over the topology, grouping leaves under their
 * site (parent) nodes and dropping site-less leaves into an "Unscoped" lane.
 * Returns React Flow nodes with absolute group positions and parent-relative
 * child positions. `edges` are used only to inform the layout — the page
 * builds the rendered React Flow edges itself (with per-layer styling).
 */
export async function layoutTopology(
  topoNodes: TopoNode[],
  edges: LayoutEdge[],
  sizes: Record<string, { width: number; height: number }> = {},
): Promise<Node[]> {
  const byId = new Map(topoNodes.map((n) => [n.id, n]));

  const siteNodes = topoNodes.filter((n) => n.type === "site");
  const leaves = topoNodes.filter((n) => LEAF_TYPES.has(n.type));

  // raw site UUID (leaf.site_id) → site NODE id ("site:<uuid>")
  const groupIdByRawSite = new Map<string, string>();
  for (const s of siteNodes) {
    if (s.site_id) groupIdByRawSite.set(s.site_id, s.id);
  }

  const childrenByGroup = new Map<string, TopoNode[]>();
  let hasUnscoped = false;
  for (const leaf of leaves) {
    const group =
      (leaf.site_id && groupIdByRawSite.get(leaf.site_id)) || UNSCOPED_GROUP_ID;
    if (group === UNSCOPED_GROUP_ID) hasUnscoped = true;
    const arr = childrenByGroup.get(group) ?? [];
    arr.push(leaf);
    childrenByGroup.set(group, arr);
  }

  const leafElk = (n: TopoNode): ElkNode => ({
    id: n.id,
    width: sizes[n.id]?.width ?? NODE_SIZES[n.type].width,
    height: sizes[n.id]?.height ?? NODE_SIZES[n.type].height,
  });

  const groupElk = (id: string): ElkNode => {
    const kids = childrenByGroup.get(id) ?? [];
    if (kids.length === 0) {
      // Empty group: give it a stable footprint instead of collapsing.
      return { id, width: 200, height: 90 };
    }
    return {
      id,
      layoutOptions: {
        "elk.padding": GROUP_PADDING,
        "elk.spacing.nodeNode": "30",
      },
      children: kids.map(leafElk),
    };
  };

  const groupChildren: ElkNode[] = siteNodes.map((s) => groupElk(s.id));
  if (hasUnscoped) groupChildren.push(groupElk(UNSCOPED_GROUP_ID));

  const elkEdges = edges
    .filter((e) => byId.has(e.source) && byId.has(e.target))
    .map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] }));

  const graph: ElkNode = {
    id: "root",
    layoutOptions: ROOT_OPTIONS,
    children: groupChildren,
    edges: elkEdges,
  };

  const res = await elk.layout(graph);

  const rfNodes: Node[] = [];
  for (const g of res.children ?? []) {
    const isUnscoped = g.id === UNSCOPED_GROUP_ID;
    const topo = byId.get(g.id);
    rfNodes.push({
      id: g.id,
      type: isUnscoped ? "unscoped" : "site",
      position: { x: g.x ?? 0, y: g.y ?? 0 },
      data: topo
        ? (topo as unknown as Record<string, unknown>)
        : { id: g.id, type: "site", label: "Unscoped", data: {} },
      style: { width: g.width ?? 200, height: g.height ?? 90 },
      draggable: false,
      selectable: false,
    });
    for (const c of g.children ?? []) {
      const leaf = byId.get(c.id);
      if (!leaf) continue;
      rfNodes.push({
        id: c.id,
        type: leaf.type,
        parentId: g.id,
        extent: "parent",
        position: { x: c.x ?? 0, y: c.y ?? 0 },
        data: leaf as unknown as Record<string, unknown>,
        style: { width: c.width, height: c.height },
        draggable: false,
      });
    }
  }
  return rfNodes;
}
