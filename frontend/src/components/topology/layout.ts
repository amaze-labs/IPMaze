import ELK, { ElkNode } from "elkjs/lib/elk.bundled.js";
import { Node } from "@xyflow/react";

import { AugmentedTopoNode } from "./transform";
import { NODE_SIZES, GROUP_PADDING, NETWORK_GROUP_PADDING } from "./TopoNodes";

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

/**
 * Run ELK ('layered', DOWN) over the topology. Three nesting levels:
 *   root → site groups → { network groups → host copies | leaves }
 * A network that has ≥1 nested host copy (per #76) becomes an ELK sub-group
 * inside its site; otherwise it's a normal leaf. Site-less leaves drop into an
 * "Unscoped" lane. Returns React Flow nodes with absolute group positions and
 * parent-relative child positions. `edges` only inform the layout — the page
 * builds the rendered React Flow edges itself (with per-layer styling).
 */
export async function layoutTopology(
  topoNodes: AugmentedTopoNode[],
  edges: LayoutEdge[],
  sizes: Record<string, { width: number; height: number }> = {},
): Promise<Node[]> {
  const byId = new Map(topoNodes.map((n) => [n.id, n]));

  const siteNodes = topoNodes.filter((n) => n.type === "site");

  // raw site UUID (node.site_id) → site NODE id ("site:<uuid>")
  const groupIdByRawSite = new Map<string, string>();
  for (const s of siteNodes) {
    if (s.site_id) groupIdByRawSite.set(s.site_id, s.id);
  }

  // Host copies nest inside their network — but only if that network node is
  // actually present (e.g. not type-filtered out). A copy whose network is
  // gone falls back to site-level grouping so it still renders.
  const isCopyNested = (n: AugmentedTopoNode) =>
    n.type === "host" &&
    n.__parentNetworkId != null &&
    byId.has(n.__parentNetworkId);

  const hostCopiesByNet = new Map<string, AugmentedTopoNode[]>();
  for (const n of topoNodes) {
    if (isCopyNested(n)) {
      const netId = n.__parentNetworkId!;
      const arr = hostCopiesByNet.get(netId) ?? [];
      arr.push(n);
      hostCopiesByNet.set(netId, arr);
    }
  }
  const isNetworkGroup = (netId: string) =>
    (hostCopiesByNet.get(netId)?.length ?? 0) > 0;

  // Site-level children: networks, appliances, vips, and any host NOT nested in
  // a network (interface-less hosts, or copies whose network was filtered out).
  const siteLevel = topoNodes.filter(
    (n) =>
      n.type === "network" ||
      n.type === "appliance" ||
      n.type === "vip" ||
      (n.type === "host" && !isCopyNested(n)),
  );

  const childrenByGroup = new Map<string, AugmentedTopoNode[]>();
  let hasUnscoped = false;
  for (const leaf of siteLevel) {
    const group =
      (leaf.site_id && groupIdByRawSite.get(leaf.site_id)) || UNSCOPED_GROUP_ID;
    if (group === UNSCOPED_GROUP_ID) hasUnscoped = true;
    const arr = childrenByGroup.get(group) ?? [];
    arr.push(leaf);
    childrenByGroup.set(group, arr);
  }

  const leafElk = (n: AugmentedTopoNode): ElkNode => ({
    id: n.id,
    width: sizes[n.id]?.width ?? NODE_SIZES[n.type].width,
    height: sizes[n.id]?.height ?? NODE_SIZES[n.type].height,
  });

  // A network with nested hosts → an ELK group holding its host copies.
  const networkGroupElk = (netNode: AugmentedTopoNode): ElkNode => ({
    id: netNode.id,
    layoutOptions: {
      "elk.padding": NETWORK_GROUP_PADDING,
      "elk.spacing.nodeNode": "24",
    },
    children: (hostCopiesByNet.get(netNode.id) ?? []).map(leafElk),
  });

  const siteGroupElk = (id: string): ElkNode => {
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
      children: kids.map((k) =>
        k.type === "network" && isNetworkGroup(k.id)
          ? networkGroupElk(k)
          : leafElk(k),
      ),
    };
  };

  const groupChildren: ElkNode[] = siteNodes.map((s) => siteGroupElk(s.id));
  if (hasUnscoped) groupChildren.push(siteGroupElk(UNSCOPED_GROUP_ID));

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
  // React Flow needs parents before children: site, then its network groups
  // (each immediately followed by its host copies), then plain leaves.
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
      const node = byId.get(c.id);
      if (!node) continue;
      if (node.type === "network" && isNetworkGroup(c.id)) {
        // Network container — its host copies are positioned relative to it.
        rfNodes.push({
          id: c.id,
          type: "network",
          parentId: g.id,
          extent: "parent",
          position: { x: c.x ?? 0, y: c.y ?? 0 },
          data: node as unknown as Record<string, unknown>,
          style: { width: c.width, height: c.height },
          selectable: true,
          draggable: false,
        });
        for (const cc of c.children ?? []) {
          const copy = byId.get(cc.id);
          if (!copy) continue;
          rfNodes.push({
            id: cc.id,
            type: "host",
            parentId: c.id,
            extent: "parent",
            position: { x: cc.x ?? 0, y: cc.y ?? 0 },
            data: copy as unknown as Record<string, unknown>,
            style: { width: cc.width, height: cc.height },
            selectable: true,
            draggable: false,
          });
        }
      } else {
        rfNodes.push({
          id: c.id,
          type: node.type,
          parentId: g.id,
          extent: "parent",
          position: { x: c.x ?? 0, y: c.y ?? 0 },
          data: node as unknown as Record<string, unknown>,
          style: { width: c.width, height: c.height },
          draggable: false,
        });
      }
    }
  }
  return rfNodes;
}
