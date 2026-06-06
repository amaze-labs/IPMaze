// Pure transforms turning a TopologyResponse + UI state into the node and
// edge descriptors React Flow renders. Kept side-effect-free and memoizable:
// the page calls this inside useMemo so toggles/filters/hover don't re-run ELK
// unnecessarily.
import { TopologyResponse, TopoNode, TopoEdgeLayer } from "@/api/schemas";

export type NodeTypeKey = "appliance" | "host" | "vip" | "network";

export interface Layers {
  physical: boolean;
  logical: boolean;
  siteVpn: boolean;
}

// A connectable endpoint on an appliance (port) or host (interface). `id` is
// also the React Flow handle id, so cables attach to the exact port.
export interface Endpoint {
  id: string;
  label: string;
  bondId: string | null;
  bondName: string | null;
}

export interface BondCluster {
  bondId: string;
  bondName: string;
  members: Endpoint[];
}

// Per-node rendering plan for its ports/interfaces.
export interface NodeEndpoints {
  clusters: BondCluster[]; // bonded members, grouped (sub-clusters)
  loose: Endpoint[]; // relevant but un-bonded endpoints
}

// Augmented node carried as React Flow node.data. Extends TopoNode with the
// computed rendering extras (prefixed `__` to avoid clashing with the API
// `data` bag).
export interface AugmentedTopoNode extends TopoNode {
  __endpoints?: NodeEndpoints;
  __hostCount?: number; // networks only, when host-collapse is active
  __expanded?: boolean; // networks only: are this net's hosts shown
  __onToggleNet?: (networkNodeId: string) => void; // injected by the page
}

export interface EdgeSpec {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
  layer: TopoEdgeLayer;
  kind: string;
  label?: string;
  aggregated?: boolean;
  memberCount?: number;
}

export interface TransformOptions {
  data: TopologyResponse;
  layers: Layers;
  hiddenTypes: Set<NodeTypeKey>;
  collapseHosts: boolean;
  expandedNets: Set<string>; // network node ids whose hosts are shown
  expandedBonds: Set<string>; // aggregated-edge ids expanded (click) → members only
  previewBonds?: Set<string>; // aggregated-edge ids hovered → show members too
}

export interface TransformResult {
  nodes: AugmentedTopoNode[];
  edges: EdgeSpec[];
  sizes: Record<string, { width: number; height: number }>;
}

// Node-level (whole-box) handle ids, used by logical / VPN edges. Per-port and
// per-bond handles use the port/interface id and `bond:<id>` respectively.
export const NODE_SOURCE_HANDLE = "n-s";
export const NODE_TARGET_HANDLE = "n-t";
export const bondHandleId = (bondId: string) => `bond:${bondId}`;

const HEADER_H = 46;
const ROW_H = 20;
const CLUSTER_LABEL_H = 15;
const CLUSTER_PAD = 10;
const SECTION_GAP = 6;
const BASE_WIDTH: Record<string, number> = {
  appliance: 244,
  host: 224,
  network: 220,
  vip: 190,
};
const BASE_HEIGHT: Record<string, number> = {
  appliance: 76,
  host: 66,
  network: 66,
  vip: 58,
};

interface RawPort {
  id: string;
  number?: number;
  label?: string | null;
  bond_id?: string | null;
  bond_name?: string | null;
}
interface RawIface {
  id: string;
  name?: string;
  bond_id?: string | null;
  bond_name?: string | null;
}
interface RawCable {
  source_port_id?: string;
  target_port_id?: string;
  target_interface_id?: string;
  source_bond_id?: string | null;
  target_bond_id?: string | null;
  source_bond_name?: string | null;
  target_bond_name?: string | null;
}

function portEndpoint(p: RawPort): Endpoint {
  return {
    id: p.id,
    label: p.label || `#${p.number ?? "?"}`,
    bondId: p.bond_id ?? null,
    bondName: p.bond_name ?? null,
  };
}
function ifaceEndpoint(i: RawIface): Endpoint {
  return {
    id: i.id,
    label: i.name || "iface",
    bondId: i.bond_id ?? null,
    bondName: i.bond_name ?? null,
  };
}

export function transformTopology(opts: TransformOptions): TransformResult {
  const {
    data,
    layers,
    hiddenTypes,
    collapseHosts,
    expandedNets,
    expandedBonds,
    previewBonds,
  } = opts;

  // ---- index every endpoint (for labels + relevance) ----
  const endpointById = new Map<string, Endpoint>();
  const endpointsByNode = new Map<string, Endpoint[]>();
  for (const n of data.nodes) {
    if (n.type === "appliance") {
      const ports = ((n.data as { ports?: RawPort[] }).ports ?? []).map(
        portEndpoint,
      );
      endpointsByNode.set(n.id, ports);
      for (const e of ports) endpointById.set(e.id, e);
    } else if (n.type === "host") {
      const ifaces = (
        (n.data as { interfaces?: RawIface[] }).interfaces ?? []
      ).map(ifaceEndpoint);
      endpointsByNode.set(n.id, ifaces);
      for (const e of ifaces) endpointById.set(e.id, e);
    }
  }

  // ---- host ↔ network membership (from raw edges, layer-independent) ----
  const hostNetworks = new Map<string, Set<string>>();
  const hostCountByNet = new Map<string, number>();
  for (const e of data.edges) {
    if (e.kind !== "membership") continue;
    if (e.source.startsWith("host:") && e.target.startsWith("network:")) {
      const set = hostNetworks.get(e.source) ?? new Set<string>();
      set.add(e.target);
      hostNetworks.set(e.source, set);
    }
  }
  for (const [, nets] of hostNetworks) {
    for (const net of nets) {
      hostCountByNet.set(net, (hostCountByNet.get(net) ?? 0) + 1);
    }
  }

  // ---- decide node visibility (type filters + host collapse) ----
  const collapseActive = collapseHosts && !hiddenTypes.has("host");
  const hiddenNodeIds = new Set<string>();
  for (const n of data.nodes) {
    if (n.type !== "site" && hiddenTypes.has(n.type as NodeTypeKey)) {
      hiddenNodeIds.add(n.id);
      continue;
    }
    if (collapseActive && n.type === "host") {
      const nets = hostNetworks.get(n.id);
      // Collapsible only if it belongs to ≥1 network and none are expanded.
      if (nets && nets.size > 0) {
        const anyExpanded = [...nets].some((net) => expandedNets.has(net));
        if (!anyExpanded) hiddenNodeIds.add(n.id);
      }
    }
  }

  const visibleNodes = data.nodes.filter((n) => !hiddenNodeIds.has(n.id));
  const visibleIds = new Set(visibleNodes.map((n) => n.id));

  // ---- which endpoints are "relevant" (cabled-visible or bonded) ----
  const cabledEndpoints = new Set<string>();
  if (layers.physical) {
    for (const e of data.edges) {
      if (e.kind !== "cable") continue;
      if (!visibleIds.has(e.source) || !visibleIds.has(e.target)) continue;
      const d = e.data as RawCable;
      if (d.source_port_id) cabledEndpoints.add(d.source_port_id);
      if (d.target_port_id) cabledEndpoints.add(d.target_port_id);
      if (d.target_interface_id) cabledEndpoints.add(d.target_interface_id);
    }
  }

  // ---- build augmented nodes + ELK sizes ----
  const nodes: AugmentedTopoNode[] = [];
  const sizes: Record<string, { width: number; height: number }> = {};

  for (const n of visibleNodes) {
    const aug: AugmentedTopoNode = { ...n };

    if (n.type === "appliance" || n.type === "host") {
      const all = endpointsByNode.get(n.id) ?? [];
      const relevant = all.filter(
        (e) => e.bondId !== null || cabledEndpoints.has(e.id),
      );
      const clustersMap = new Map<string, BondCluster>();
      const loose: Endpoint[] = [];
      for (const e of relevant) {
        if (e.bondId) {
          const c = clustersMap.get(e.bondId) ?? {
            bondId: e.bondId,
            bondName: e.bondName || "bond",
            members: [],
          };
          c.members.push(e);
          clustersMap.set(e.bondId, c);
        } else {
          loose.push(e);
        }
      }
      const clusters = [...clustersMap.values()];
      aug.__endpoints = { clusters, loose };

      // size from rendered rows
      let h = HEADER_H;
      for (const c of clusters)
        h += CLUSTER_LABEL_H + c.members.length * ROW_H + CLUSTER_PAD + SECTION_GAP;
      if (loose.length) h += loose.length * ROW_H + SECTION_GAP;
      h += 8;
      sizes[n.id] = {
        width: BASE_WIDTH[n.type],
        height: Math.max(h, BASE_HEIGHT[n.type]),
      };
    } else if (n.type === "network") {
      if (collapseActive) {
        aug.__hostCount = hostCountByNet.get(n.id) ?? 0;
        aug.__expanded = expandedNets.has(n.id);
      }
      sizes[n.id] = {
        width: BASE_WIDTH.network,
        height: BASE_HEIGHT.network,
      };
    } else if (n.type === "vip") {
      sizes[n.id] = { width: BASE_WIDTH.vip, height: BASE_HEIGHT.vip };
    }

    nodes.push(aug);
  }

  // ---- edges ----
  const edges: EdgeSpec[] = [];

  // logical (membership) + vpn — node-level handles
  for (const e of data.edges) {
    if (!visibleIds.has(e.source) || !visibleIds.has(e.target)) continue;
    if (e.kind === "membership" && layers.logical) {
      edges.push({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: NODE_SOURCE_HANDLE,
        targetHandle: NODE_TARGET_HANDLE,
        layer: "logical",
        kind: "membership",
      });
    } else if (e.kind === "vpn" && layers.siteVpn) {
      edges.push({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: NODE_SOURCE_HANDLE,
        targetHandle: NODE_TARGET_HANDLE,
        layer: "site",
        kind: "vpn",
      });
    }
  }

  // physical (cables) with bond aggregation
  if (layers.physical) {
    interface Group {
      key: string;
      source: string;
      target: string;
      srcBond: string;
      tgtBond: string;
      bondName: string;
      members: EdgeSpec[];
    }
    const bondGroups = new Map<string, Group>();
    const singles: EdgeSpec[] = [];

    for (const e of data.edges) {
      if (e.kind !== "cable") continue;
      if (!visibleIds.has(e.source) || !visibleIds.has(e.target)) continue;
      const d = e.data as RawCable;
      const srcHandle = d.source_port_id;
      const tgtHandle = d.target_port_id || d.target_interface_id;
      const srcLabel = srcHandle ? endpointById.get(srcHandle)?.label : null;
      const tgtLabel = tgtHandle ? endpointById.get(tgtHandle)?.label : null;
      const spec: EdgeSpec = {
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: srcHandle,
        targetHandle: tgtHandle,
        layer: "physical",
        kind: "cable",
        label:
          srcLabel && tgtLabel ? `${srcLabel} ↔ ${tgtLabel}` : undefined,
      };

      if (d.source_bond_id && d.target_bond_id) {
        const key = `${e.source}|${d.source_bond_id}->${e.target}|${d.target_bond_id}`;
        const g = bondGroups.get(key) ?? {
          key,
          source: e.source,
          target: e.target,
          srcBond: d.source_bond_id,
          tgtBond: d.target_bond_id,
          bondName: d.source_bond_name || d.target_bond_name || "bond",
          members: [],
        };
        g.members.push(spec);
        bondGroups.set(key, g);
      } else {
        singles.push(spec);
      }
    }

    edges.push(...singles);

    for (const g of bondGroups.values()) {
      const aggId = `bondagg:${g.key}`;
      // Only collapse when there's more than one member; a lone bonded cable
      // renders as a normal labeled cable.
      if (g.members.length < 2) {
        edges.push(...g.members);
        continue;
      }
      if (expandedBonds.has(aggId)) {
        // Click-expanded: show the individual cables only.
        edges.push(...g.members);
      } else {
        edges.push({
          id: aggId,
          source: g.source,
          target: g.target,
          sourceHandle: bondHandleId(g.srcBond),
          targetHandle: bondHandleId(g.tgtBond),
          layer: "physical",
          kind: "cable",
          aggregated: true,
          memberCount: g.members.length,
          label: `${g.bondName} ×${g.members.length}`,
        });
        // Hover-preview: also reveal the member cables (port-to-port) without
        // removing the aggregated edge, so it never unmounts mid-hover.
        if (previewBonds?.has(aggId)) edges.push(...g.members);
      }
    }
  }

  return { nodes, edges, sizes };
}
