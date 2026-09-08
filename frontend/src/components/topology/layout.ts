import ELK, { ElkNode } from "elkjs/lib/elk.bundled.js";
import { Node } from "@xyflow/react";

import { AugmentedTopoNode } from "./transform";
import { NODE_SIZES, GROUP_PADDING, NETWORK_GROUP_PADDING } from "./TopoNodes";

const elk = new ELK();

export const UNSCOPED_GROUP_ID = "group:unscoped";

// Each SITE is laid out on its own and the lanes are stacked by hand below
// (#140). The root used to be one `layered` pass with INCLUDE_CHILDREN: sites
// have few edges between them, so ELK treated them as independent components
// and packed them SIDE BY SIDE — two sites were already enough to produce a
// 10:1 strip that fit-view shrank into illegibility. Flattening the hierarchy
// also let a single cable route straight across the whole diagram.
//
// Inside a site, `rectpacking` is the right algorithm precisely because the
// relation that matters there is containment, not flow: it wraps the network
// boxes onto several rows instead of stretching them into one.
const SITE_OPTIONS: Record<string, string> = {
  "elk.algorithm": "rectpacking",
  // A wide-ish lane: sites are stacked vertically, so horizontal room is what
  // there is most of.
  "elk.aspectRatio": "3.2",
  "elk.spacing.nodeNode": "26",
  "elk.padding": GROUP_PADDING,
};

// Hosts inside a network have no edges among themselves, so the same packing
// applies — closer to square, since a network box sits inside a lane.
const NETWORK_OPTIONS: Record<string, string> = {
  "elk.algorithm": "rectpacking",
  "elk.aspectRatio": "1.8",
  "elk.spacing.nodeNode": "16",
  "elk.padding": NETWORK_GROUP_PADDING,
};

/** Vertical gap between two site lanes. */
const LANE_GAP = 56;

/**
 * Lay the topology out as vertical LANES: one ELK run per site, stacked (#140).
 * Three nesting levels are preserved —
 *   lane (site) → { network groups → host copies | leaves }
 * A network that has ≥1 nested host copy (per #76) becomes an ELK sub-group
 * inside its site; otherwise it's a normal leaf. Site-less leaves drop into an
 * "Unscoped" lane. Returns React Flow nodes with absolute lane positions and
 * parent-relative child positions.
 *
 * Edges are NOT part of the layout: `rectpacking` places by containment, and
 * the page draws the rendered React Flow edges itself (with per-layer styling)
 * between whatever positions come out of here. That is the point — routing
 * every cable through one flattened graph is what used to drag single edges
 * across the entire diagram.
 */
export async function layoutTopology(
  topoNodes: AugmentedTopoNode[],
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
    layoutOptions: NETWORK_OPTIONS,
    children: (hostCopiesByNet.get(netNode.id) ?? []).map(leafElk),
  });

  const siteGroupElk = (id: string): ElkNode => {
    const kids = childrenByGroup.get(id) ?? [];
    if (kids.length === 0) {
      // Empty group: give it a stable footprint instead of collapsing.
      return { id, width: 260, height: 110 };
    }
    return {
      id,
      layoutOptions: SITE_OPTIONS,
      children: kids.map((k) =>
        k.type === "network" && isNetworkGroup(k.id)
          ? networkGroupElk(k)
          : leafElk(k),
      ),
    };
  };

  const laneIds = siteNodes.map((s) => s.id);
  if (hasUnscoped) laneIds.push(UNSCOPED_GROUP_ID);

  // One layout per lane, then stacked by hand. Each site is packed for its own
  // contents instead of being stretched to fit a neighbour's shape, and the
  // diagram grows DOWN — the direction a page scrolls.
  const lanes = await Promise.all(
    laneIds.map((id) => elk.layout(siteGroupElk(id))),
  );

  const maxWidth = Math.max(0, ...lanes.map((l) => l.width ?? 0));
  let laneY = 0;
  for (const lane of lanes) {
    lane.x = 0;
    lane.y = laneY;
    laneY += (lane.height ?? 0) + LANE_GAP;
    // Widen every lane to the widest one: the children keep the positions ELK
    // gave them, and the lanes read as full-width bands rather than a ragged
    // column of boxes.
    lane.width = maxWidth;
  }

  const rfNodes: Node[] = [];
  // React Flow needs parents before children: site, then its network groups
  // (each immediately followed by its host copies), then plain leaves.
  for (const g of lanes) {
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
