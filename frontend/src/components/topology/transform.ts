// Pure transforms turning a TopologyResponse + UI state into the node and
// edge descriptors React Flow renders. Kept side-effect-free and memoizable:
// the page calls this inside useMemo so toggles/filters/hover don't re-run ELK
// unnecessarily.
import type { TopologyResponse, TopoNode, TopoEdgeLayer } from "@/api/schemas";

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
  // Host COPIES only. A multi-homed host is duplicated into one copy per
  // network it has an interface on (#76). `__parentNetworkId` is the network
  // node id this copy nests inside; `__netIp` is the host's IP on THAT network
  // (joined when several, null when none — IP is optional per #67).
  __parentNetworkId?: string;
  __netIp?: string | null;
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
  ip?: string | null;
  network_id?: string;
  bond_id?: string | null;
  bond_name?: string | null;
}

interface IfaceLocation {
  hostNodeId: string;
  networkNodeId: string;
}

// Host-copy node id: one per (host, network) pair so multi-homed hosts split
// into a card per network and every interface (and its React Flow handle id)
// lives on exactly one copy.
const hostCopyId = (hostNodeId: string, networkNodeId: string) =>
  `${hostNodeId}@${networkNodeId}`;
interface RawCable {
  source_port_id?: string;
  // Host-to-host cables (#74) carry a source interface; appliance cables only
  // set source_port_id.
  source_interface_id?: string;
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

// Group the "relevant" endpoints (cabled or bonded) of one node into bonded
// sub-clusters + loose rows.
function endpointsPlan(relevant: Endpoint[]): NodeEndpoints {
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
  return { clusters: [...clustersMap.values()], loose };
}

// Height of a host/appliance card from its rendered port/interface rows.
function plannedHeight(plan: NodeEndpoints, type: "host" | "appliance"): number {
  let h = HEADER_H;
  for (const c of plan.clusters)
    h += CLUSTER_LABEL_H + c.members.length * ROW_H + CLUSTER_PAD + SECTION_GAP;
  if (plan.loose.length) h += plan.loose.length * ROW_H + SECTION_GAP;
  h += 8;
  return Math.max(h, BASE_HEIGHT[type]);
}

export function transformTopology(opts: TransformOptions): TransformResult {
  const { data, layers, hiddenTypes, expandedBonds, previewBonds } = opts;

  // ---- index every endpoint (for labels + relevance) ----
  // Appliance ports keep a node-keyed list; host interfaces are read raw so we
  // can split a host into per-network copies below.
  const endpointById = new Map<string, Endpoint>();
  const appliancePorts = new Map<string, Endpoint[]>();
  const hostIfaces = new Map<string, RawIface[]>();
  for (const n of data.nodes) {
    if (n.type === "appliance") {
      const ports = ((n.data as { ports?: RawPort[] }).ports ?? []).map(
        portEndpoint,
      );
      appliancePorts.set(n.id, ports);
      for (const e of ports) endpointById.set(e.id, e);
    } else if (n.type === "host") {
      const ifaces = (n.data as { interfaces?: RawIface[] }).interfaces ?? [];
      hostIfaces.set(n.id, ifaces);
      for (const i of ifaces) endpointById.set(i.id, ifaceEndpoint(i));
    }
  }

  // ---- interface → its (host, network) location, for remapping cables to the
  // right host copy and for grouping interfaces per network ----
  const ifaceLoc = new Map<string, IfaceLocation>();
  for (const [hostNodeId, ifaces] of hostIfaces) {
    for (const i of ifaces) {
      if (i.network_id) {
        ifaceLoc.set(i.id, {
          hostNodeId,
          networkNodeId: `network:${i.network_id}`,
        });
      }
    }
  }

  // ---- type-filter visibility ----
  const typeHidden = (n: TopoNode) =>
    n.type !== "site" && hiddenTypes.has(n.type as NodeTypeKey);

  // Networks the host actually touches (deduped network node ids), in stable
  // first-seen order. Empty → the host has no networked interface.
  const hostNetworkIds = (hostNodeId: string): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const i of hostIfaces.get(hostNodeId) ?? []) {
      if (!i.network_id) continue;
      const netId = `network:${i.network_id}`;
      if (!seen.has(netId)) {
        seen.add(netId);
        out.push(netId);
      }
    }
    return out;
  };

  // ---- the set of node ids that actually render (drives edge relevance) ----
  // Host copies replace the original host id; an interface-less host keeps its
  // original id and stays site-level.
  const visibleIds = new Set<string>();
  for (const n of data.nodes) {
    if (n.type === "site") {
      visibleIds.add(n.id);
      continue;
    }
    if (typeHidden(n)) continue;
    if (n.type === "host") {
      const netIds = hostNetworkIds(n.id);
      if (netIds.length === 0) {
        visibleIds.add(n.id);
      } else {
        for (const netId of netIds) visibleIds.add(hostCopyId(n.id, netId));
      }
    } else {
      visibleIds.add(n.id);
    }
  }

  // A cable's host endpoint moves from `host:<uuid>` to the copy that owns the
  // relevant interface; everything else keeps its id. Targets use
  // target_interface_id; host-to-host cables (#74) also have a host SOURCE via
  // source_interface_id, so the source remaps the same way.
  const cableTarget = (e: { target: string; data: unknown }): string => {
    const d = e.data as RawCable;
    if (d.target_interface_id) {
      const loc = ifaceLoc.get(d.target_interface_id);
      if (loc) return hostCopyId(loc.hostNodeId, loc.networkNodeId);
    }
    return e.target;
  };
  const cableSource = (e: { source: string; data: unknown }): string => {
    const d = e.data as RawCable;
    if (d.source_interface_id) {
      const loc = ifaceLoc.get(d.source_interface_id);
      if (loc) return hostCopyId(loc.hostNodeId, loc.networkNodeId);
    }
    return e.source;
  };

  // ---- which endpoints are "relevant" (so their interface/port row renders:
  // cabled-visible, bridge-attached, or bonded) ----
  const cabledEndpoints = new Set<string>();
  if (layers.physical) {
    for (const e of data.edges) {
      if (e.kind !== "cable") continue;
      const src = cableSource(e);
      const tgt = cableTarget(e);
      if (!visibleIds.has(src) || !visibleIds.has(tgt)) continue;
      const d = e.data as RawCable;
      if (d.source_port_id) cabledEndpoints.add(d.source_port_id);
      if (d.source_interface_id) cabledEndpoints.add(d.source_interface_id);
      if (d.target_port_id) cabledEndpoints.add(d.target_port_id);
      if (d.target_interface_id) cabledEndpoints.add(d.target_interface_id);
    }
  }
  // Bridge attachments (#75) are logical: their interface rows must render when
  // the logical layer is on so the dashed edge can anchor to them.
  if (layers.logical) {
    for (const e of data.edges) {
      if (e.kind !== "bridge") continue;
      const src = cableSource(e);
      const tgt = cableTarget(e);
      if (!visibleIds.has(src) || !visibleIds.has(tgt)) continue;
      const d = e.data as RawCable;
      if (d.source_interface_id) cabledEndpoints.add(d.source_interface_id);
      if (d.target_interface_id) cabledEndpoints.add(d.target_interface_id);
    }
  }

  // ---- build augmented nodes + ELK sizes ----
  const nodes: AugmentedTopoNode[] = [];
  const sizes: Record<string, { width: number; height: number }> = {};

  for (const n of data.nodes) {
    if (n.type === "site") {
      nodes.push({ ...n }); // groups; layout computes their size
      continue;
    }
    if (typeHidden(n)) continue;

    if (n.type === "appliance") {
      const all = appliancePorts.get(n.id) ?? [];
      const relevant = all.filter(
        (e) => e.bondId !== null || cabledEndpoints.has(e.id),
      );
      const plan = endpointsPlan(relevant);
      nodes.push({ ...n, __endpoints: plan });
      sizes[n.id] = {
        width: BASE_WIDTH.appliance,
        height: plannedHeight(plan, "appliance"),
      };
    } else if (n.type === "host") {
      const ifaces = hostIfaces.get(n.id) ?? [];
      const netIds = hostNetworkIds(n.id);

      if (netIds.length === 0) {
        // No networked interface → a normal site-level host card.
        const relevant = ifaces
          .map(ifaceEndpoint)
          .filter((e) => e.bondId !== null || cabledEndpoints.has(e.id));
        const plan = endpointsPlan(relevant);
        nodes.push({ ...n, __endpoints: plan });
        sizes[n.id] = {
          width: BASE_WIDTH.host,
          height: plannedHeight(plan, "host"),
        };
        continue;
      }

      // One copy per network this host touches, each carrying only that
      // network's interfaces and the host's IP there.
      for (const netId of netIds) {
        const here = ifaces.filter((i) => `network:${i.network_id}` === netId);
        const relevant = here
          .map(ifaceEndpoint)
          .filter((e) => e.bondId !== null || cabledEndpoints.has(e.id));
        const plan = endpointsPlan(relevant);
        const ips = here
          .map((i) => i.ip)
          .filter((x): x is string => !!x);
        const copyId = hostCopyId(n.id, netId);
        nodes.push({
          ...n,
          id: copyId,
          __parentNetworkId: netId,
          __netIp: ips.length ? ips.join(", ") : null,
          __endpoints: plan,
        });
        sizes[copyId] = {
          width: BASE_WIDTH.host,
          height: plannedHeight(plan, "host"),
        };
      }
    } else if (n.type === "network") {
      // Container node — base size is only used when it has no host children;
      // layout computes the real size otherwise.
      nodes.push({ ...n });
      sizes[n.id] = { width: BASE_WIDTH.network, height: BASE_HEIGHT.network };
    } else if (n.type === "vip") {
      nodes.push({ ...n });
      sizes[n.id] = { width: BASE_WIDTH.vip, height: BASE_HEIGHT.vip };
    }
  }

  // ---- edges ----
  const edges: EdgeSpec[] = [];

  // logical (membership) + vpn — node-level handles
  for (const e of data.edges) {
    if (!visibleIds.has(e.source) || !visibleIds.has(e.target)) continue;
    if (e.kind === "membership" && layers.logical) {
      // Host↔network membership is now expressed by containment (the host copy
      // nests inside its network), so drawing a line to its own parent would be
      // redundant. Keep appliance↔network and vip↔network memberships.
      if (e.source.startsWith("host:")) continue;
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

  // VM interface → parent-node bridge (#75). Handled separately from the
  // membership loop: both endpoints are host interfaces, so they remap to their
  // per-network copy (#76) — the un-remapped host ids aren't in visibleIds.
  if (layers.logical) {
    for (const e of data.edges) {
      if (e.kind !== "bridge") continue;
      const source = cableSource(e);
      const target = cableTarget(e);
      if (!visibleIds.has(source) || !visibleIds.has(target)) continue;
      const d = e.data as RawCable;
      edges.push({
        id: e.id,
        source,
        target,
        sourceHandle: d.source_interface_id,
        targetHandle: d.target_interface_id,
        layer: "logical",
        kind: "bridge",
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
      // Both host endpoints attach to the copy that owns their interface. The
      // appliance side (source_port_id) is never remapped (appliances aren't
      // duplicated).
      const source = cableSource(e);
      const target = cableTarget(e);
      if (!visibleIds.has(source) || !visibleIds.has(target)) continue;
      const d = e.data as RawCable;
      const srcHandle = d.source_port_id || d.source_interface_id;
      const tgtHandle = d.target_port_id || d.target_interface_id;
      const srcLabel = srcHandle ? endpointById.get(srcHandle)?.label : null;
      const tgtLabel = tgtHandle ? endpointById.get(tgtHandle)?.label : null;
      const spec: EdgeSpec = {
        id: e.id,
        source,
        target,
        sourceHandle: srcHandle,
        targetHandle: tgtHandle,
        layer: "physical",
        kind: "cable",
        label:
          srcLabel && tgtLabel ? `${srcLabel} ↔ ${tgtLabel}` : undefined,
      };

      if (d.source_bond_id && d.target_bond_id) {
        const key = `${source}|${d.source_bond_id}->${target}|${d.target_bond_id}`;
        const g = bondGroups.get(key) ?? {
          key,
          source,
          target,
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
