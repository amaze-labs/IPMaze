import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Background,
  Controls,
  Edge,
  MiniMap,
  Node,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import { Select, SelectItem, Spinner, Switch, Tab, Tabs } from "@heroui/react";
import {
  AlertTriangle,
  Maximize2,
  Router,
  Server,
  Share2,
  Network as NetworkIcon,
  Waypoints,
} from "lucide-react";

import { getTopology } from "@/api/endpoints/topology";
import { listSites } from "@/api/endpoints/sites";
import { listNetworks } from "@/api/endpoints/networks";
import { TopoEdgeLayer } from "@/api/schemas";
import { EmptyState } from "@/components/common/EmptyState";
import { useTheme } from "@/theme/ThemeContext";
import { nodeTypes } from "@/components/topology/TopoNodes";
import { layoutTopology } from "@/components/topology/layout";
import {
  AugmentedTopoNode,
  EdgeSpec,
  Layers,
  NodeTypeKey,
  transformTopology,
} from "@/components/topology/transform";

type Scope = "all" | "site" | "network";

const LARGE_GRAPH_THRESHOLD = 400;
const PREFS_KEY = "ipmaze.topology.prefs";
const EMPTY_SET: Set<string> = new Set();

interface Prefs {
  scope: Scope;
  focusId: string | null;
  layers: Layers;
  hiddenTypes: NodeTypeKey[];
}

function loadPrefs(): Partial<Prefs> {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? (JSON.parse(raw) as Partial<Prefs>) : {};
  } catch {
    return {};
  }
}

// Per-layer (+ aggregated) edge styling via accent / semantic CSS variables so
// it stays theme-aware (light + dark) and follows the user's accent.
const EDGE_LAYER_STYLES: Record<
  TopoEdgeLayer,
  {
    stroke: string;
    strokeWidth: number;
    strokeDasharray?: string;
    legendLabel: string;
    legendDash: boolean;
  }
> = {
  physical: {
    stroke: "hsl(var(--heroui-primary-500, 258 90% 66%))",
    strokeWidth: 2,
    legendLabel: "Physical cabling",
    legendDash: false,
  },
  logical: {
    stroke: "hsl(var(--heroui-default-400, 0 0% 56%))",
    strokeWidth: 1.5,
    strokeDasharray: "6 4",
    legendLabel: "Logical network",
    legendDash: true,
  },
  site: {
    stroke: "hsl(var(--heroui-secondary-500, 280 60% 58%))",
    strokeWidth: 2,
    strokeDasharray: "2 5",
    legendLabel: "Site-to-site VPN",
    legendDash: true,
  },
};

function edgeStyle(
  layer: TopoEdgeLayer,
  aggregated?: boolean,
): React.CSSProperties {
  const { stroke, strokeWidth, strokeDasharray } = EDGE_LAYER_STYLES[layer];
  return {
    stroke,
    strokeDasharray,
    strokeWidth: layer === "physical" && aggregated ? 3.5 : strokeWidth,
  };
}

const TYPE_FILTERS: { key: NodeTypeKey; label: string; icon: typeof Router }[] =
  [
    { key: "network", label: "Networks", icon: NetworkIcon },
    { key: "appliance", label: "Appliances", icon: Router },
    { key: "host", label: "Hosts", icon: Server },
    { key: "vip", label: "VIPs", icon: Waypoints },
  ];

export function InfrastructurePage() {
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const prefs = useRef(loadPrefs()).current;

  const [scope, setScope] = useState<Scope>(prefs.scope ?? "all");
  const [focusId, setFocusId] = useState<string | null>(prefs.focusId ?? null);
  const [layers, setLayers] = useState<Layers>(
    prefs.layers ?? { physical: true, logical: true, siteVpn: true },
  );
  const [hiddenTypes, setHiddenTypes] = useState<Set<NodeTypeKey>>(
    new Set(prefs.hiddenTypes ?? []),
  );

  // Host-collapse (large graphs). Auto-managed unless the user toggles it.
  const [collapseHosts, setCollapseHosts] = useState(false);
  const userTouchedCollapse = useRef(false);
  const [expandedNets, setExpandedNets] = useState<Set<string>>(new Set());

  // Bond aggregation: click toggles persistent expansion; hover previews.
  const [expandedBonds, setExpandedBonds] = useState<Set<string>>(new Set());
  const [hoveredBond, setHoveredBond] = useState<string | null>(null);

  // Neighbour highlight on hover.
  const [hoveredNode, setHoveredNode] = useState<string | null>(null);

  // ---- persist prefs ----
  useEffect(() => {
    const toSave: Prefs = {
      scope,
      focusId,
      layers,
      hiddenTypes: [...hiddenTypes],
    };
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(toSave));
    } catch {
      /* ignore quota / private-mode errors */
    }
  }, [scope, focusId, layers, hiddenTypes]);

  // ---- queries ----
  const sitesQuery = useQuery({ queryKey: ["sites"], queryFn: listSites });
  const networksQuery = useQuery({
    queryKey: ["networks"],
    queryFn: listNetworks,
  });

  const needsFocus = scope !== "all";
  const topologyQuery = useQuery({
    queryKey: ["topology", scope, scope === "all" ? null : focusId],
    queryFn: () =>
      getTopology(
        scope === "site"
          ? { siteId: focusId ?? undefined }
          : scope === "network"
            ? { networkId: focusId ?? undefined }
            : {},
      ),
    enabled: !needsFocus || !!focusId,
  });

  const data = topologyQuery.data;
  const nodeCount = data?.nodes.length ?? 0;
  const isLarge = nodeCount > LARGE_GRAPH_THRESHOLD;

  // Auto-collapse hosts on large graphs (until the user takes over).
  useEffect(() => {
    if (!data || userTouchedCollapse.current) return;
    setCollapseHosts(data.nodes.length > LARGE_GRAPH_THRESHOLD);
  }, [data]);

  // ---- structural transform (drives nodes + ELK; stable across hover) ----
  const structural = useMemo(() => {
    if (!data) return { nodes: [], edges: [], sizes: {} };
    return transformTopology({
      data,
      layers,
      hiddenTypes,
      collapseHosts,
      expandedNets,
      expandedBonds: EMPTY_SET, // node sizes/positions don't depend on this
    });
  }, [data, layers, hiddenTypes, collapseHosts, expandedNets]);

  // ---- rendered edges (depend on bond expand/hover; no relayout) ----
  const renderEdgeSpecs: EdgeSpec[] = useMemo(() => {
    if (!data) return [];
    return transformTopology({
      data,
      layers,
      hiddenTypes,
      collapseHosts,
      expandedNets,
      expandedBonds,
      previewBonds: hoveredBond ? new Set([hoveredBond]) : EMPTY_SET,
    }).edges;
  }, [
    data,
    layers,
    hiddenTypes,
    collapseHosts,
    expandedNets,
    expandedBonds,
    hoveredBond,
  ]);

  // ---- run ELK (debounced) when structure changes ----
  const [rfNodes, setRfNodes] = useState<Node[]>([]);
  const [layingOut, setLayingOut] = useState(false);

  useEffect(() => {
    if (structural.nodes.length === 0) {
      setRfNodes([]);
      return;
    }
    let cancelled = false;
    setLayingOut(true);
    const handle = setTimeout(() => {
      layoutTopology(
        structural.nodes as AugmentedTopoNode[],
        structural.edges,
        structural.sizes,
      )
        .then((nodes) => {
          if (!cancelled) setRfNodes(nodes);
        })
        .finally(() => {
          if (!cancelled) setLayingOut(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [structural]);

  // ---- React Flow edges from specs ----
  const rfEdges: Edge[] = useMemo(
    () =>
      renderEdgeSpecs.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle,
        targetHandle: e.targetHandle,
        type: "smoothstep",
        animated: e.kind === "vpn",
        label: e.label,
        labelShowBg: true,
        labelBgPadding: [4, 2] as [number, number],
        style: edgeStyle(e.layer, e.aggregated),
        data: { aggregated: e.aggregated },
      })),
    [renderEdgeSpecs],
  );

  // ---- neighbour-highlight sets ----
  const { litNodes, litEdges } = useMemo(() => {
    if (!hoveredNode)
      return { litNodes: null as Set<string> | null, litEdges: null };
    const ln = new Set<string>([hoveredNode]);
    const le = new Set<string>();
    for (const e of rfEdges) {
      if (e.source === hoveredNode || e.target === hoveredNode) {
        le.add(e.id);
        ln.add(e.source);
        ln.add(e.target);
      }
    }
    return { litNodes: ln, litEdges: le };
  }, [hoveredNode, rfEdges]);

  const toggleNet = useCallback((networkNodeId: string) => {
    setExpandedNets((prev) => {
      const next = new Set(prev);
      if (next.has(networkNodeId)) next.delete(networkNodeId);
      else next.add(networkNodeId);
      return next;
    });
  }, []);

  // ---- display nodes: inject expand callback + dim non-neighbours ----
  const displayNodes: Node[] = useMemo(
    () =>
      rfNodes.map((node) => {
        const isGroup = node.type === "site" || node.type === "unscoped";
        const dim =
          litNodes && !isGroup && !litNodes.has(node.id) ? 0.28 : 1;
        return {
          ...node,
          data: { ...node.data, __onToggleNet: toggleNet },
          style: { ...node.style, opacity: dim },
        };
      }),
    [rfNodes, litNodes, toggleNet],
  );

  const displayEdges: Edge[] = useMemo(
    () =>
      rfEdges.map((e) => {
        if (!litEdges) return e;
        const lit = litEdges.has(e.id);
        return {
          ...e,
          style: {
            ...e.style,
            opacity: lit ? 1 : 0.12,
          },
        };
      }),
    [rfEdges, litEdges],
  );

  const onNodeClick = (_: unknown, node: Node) => {
    const sep = node.id.indexOf(":");
    if (sep < 0) return;
    const type = node.id.slice(0, sep);
    const id = node.id.slice(sep + 1);
    switch (type) {
      case "site":
        navigate(`/sites/${id}`);
        break;
      case "network":
        navigate(`/networks/${id}`);
        break;
      case "host":
        navigate(`/hosts/${id}`);
        break;
      case "vip":
        navigate(`/vips/${id}`);
        break;
      case "appliance":
        navigate("/appliances");
        break;
      default:
        break;
    }
  };

  const onEdgeClick = useCallback((_: unknown, edge: Edge) => {
    if (!(edge.data as { aggregated?: boolean })?.aggregated) return;
    setExpandedBonds((prev) => {
      const next = new Set(prev);
      if (next.has(edge.id)) next.delete(edge.id);
      else next.add(edge.id);
      return next;
    });
  }, []);

  const onEdgeEnter = useCallback((_: unknown, edge: Edge) => {
    if ((edge.data as { aggregated?: boolean })?.aggregated)
      setHoveredBond(edge.id);
  }, []);
  const onEdgeLeave = useCallback(() => setHoveredBond(null), []);

  const focusOptions =
    scope === "site"
      ? (sitesQuery.data ?? []).map((s) => ({ id: s.id, label: s.name }))
      : scope === "network"
        ? (networksQuery.data ?? []).map((n) => ({ id: n.id, label: n.subnet }))
        : [];

  const toggleType = (key: NodeTypeKey) =>
    setHiddenTypes((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="animate-fade-in">
      <header className="flex flex-col gap-4 pb-5">
        <div>
          <p className="text-[10px] uppercase tracking-[0.22em] text-default-400 font-medium mb-2.5 inline-flex items-center gap-2">
            <span className="relative flex h-1.5 w-1.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
              <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-primary" />
            </span>
            Topology
          </p>
          <h1 className="text-2xl sm:text-3xl md:text-4xl font-semibold tracking-tight">
            <span className="bg-gradient-text bg-clip-text text-transparent">
              Infrastructure
            </span>
          </h1>
          <p className="text-sm text-default-500 mt-2 leading-relaxed">
            A read-only diagram of your sites, networks, devices and the links
            between them. Click a node to open it; click an aggregated bond to
            expand its cables.
          </p>
        </div>

        {/* Controls -------------------------------------------------- */}
        <div className="flex flex-wrap items-center gap-3">
          <Tabs
            aria-label="Scope"
            selectedKey={scope}
            onSelectionChange={(k) => {
              setScope(k as Scope);
              setFocusId(null);
            }}
            size="sm"
            radius="full"
            classNames={{ tabList: "bg-foreground/[0.04]" }}
          >
            <Tab key="all" title="All" />
            <Tab key="site" title="Site" />
            <Tab key="network" title="Network" />
          </Tabs>

          {needsFocus && (
            <Select
              aria-label={`Focus ${scope}`}
              placeholder={scope === "site" ? "Pick a site" : "Pick a network"}
              size="sm"
              selectedKeys={focusId ? [focusId] : []}
              onSelectionChange={(keys) => {
                const k = Array.from(keys)[0];
                setFocusId(k ? String(k) : null);
              }}
              className="w-[200px]"
            >
              {focusOptions.map((o) => (
                <SelectItem key={o.id} textValue={o.label}>
                  {o.label}
                </SelectItem>
              ))}
            </Select>
          )}

          <div className="flex items-center gap-4 ml-auto">
            <LayerToggle
              label="Physical"
              tone="bg-primary"
              checked={layers.physical}
              onChange={(v) => setLayers((s) => ({ ...s, physical: v }))}
            />
            <LayerToggle
              label="Logical"
              tone="bg-default-400"
              checked={layers.logical}
              onChange={(v) => setLayers((s) => ({ ...s, logical: v }))}
            />
            <LayerToggle
              label="Sites & VPN"
              tone="bg-secondary"
              checked={layers.siteVpn}
              onChange={(v) => setLayers((s) => ({ ...s, siteVpn: v }))}
            />
          </div>
        </div>

        {/* Node-type filter chips + collapse toggle ------------------ */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 mr-1">
            Show
          </span>
          {TYPE_FILTERS.map((f) => {
            const active = !hiddenTypes.has(f.key);
            const Icon = f.icon;
            return (
              <button
                key={f.key}
                type="button"
                onClick={() => toggleType(f.key)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                  active
                    ? "border-primary/40 bg-primary/10 text-foreground"
                    : "border-foreground/[0.08] bg-foreground/[0.02] text-default-400 line-through"
                }`}
              >
                <Icon size={12} />
                {f.label}
              </button>
            );
          })}
          <label className="ml-2 flex items-center gap-1.5 cursor-pointer select-none">
            <Switch
              size="sm"
              isSelected={collapseHosts}
              onValueChange={(v) => {
                userTouchedCollapse.current = true;
                setCollapseHosts(v);
              }}
              aria-label="Collapse hosts"
            />
            <span className="text-xs text-default-500">Collapse hosts</span>
          </label>
        </div>

        {isLarge && (
          <div className="flex items-center gap-2 text-xs text-warning bg-warning/10 border border-warning/30 rounded-xl px-3 py-2">
            <AlertTriangle size={14} className="shrink-0" />
            Large graph ({nodeCount} nodes) — hosts are collapsed by default.
            Expand a network or narrow the scope to see more.
          </div>
        )}
      </header>

      <div className="relative w-full h-[calc(100dvh-340px)] min-h-[520px] rounded-2xl border border-foreground/[0.08] bg-foreground/[0.015] overflow-hidden">
        {needsFocus && !focusId ? (
          <EmptyState
            icon={<Share2 size={24} />}
            title={`Select a ${scope}`}
            description={`Pick a ${scope} above to render its topology.`}
          />
        ) : topologyQuery.isError ? (
          <EmptyState
            icon={<Share2 size={24} />}
            title="Couldn't load the topology"
            description={(topologyQuery.error as Error).message}
          />
        ) : !topologyQuery.isLoading && nodeCount === 0 ? (
          <EmptyState
            icon={<Share2 size={24} />}
            title="Nothing to diagram yet"
            description="Add sites, networks and devices to see them connected here."
          />
        ) : (
          <ReactFlowProvider>
            <Flow
              nodes={displayNodes}
              edges={displayEdges}
              onNodeClick={onNodeClick}
              onEdgeClick={onEdgeClick}
              onEdgeEnter={onEdgeEnter}
              onEdgeLeave={onEdgeLeave}
              onNodeEnter={(id) => setHoveredNode(id)}
              onNodeLeave={() => setHoveredNode(null)}
              colorMode={isDark ? "dark" : "light"}
              dense={isLarge}
            />
            {(topologyQuery.isLoading || layingOut) && (
              <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/40 backdrop-blur-sm">
                <Spinner color="primary" size="lg" />
              </div>
            )}
          </ReactFlowProvider>
        )}

        {/* Legend */}
        <div className="absolute bottom-3 left-3 z-10 flex flex-col gap-1.5 rounded-xl bg-content1/85 backdrop-blur-md border border-foreground/[0.08] px-3 py-2 text-[10px]">
          <LegendRow layer="physical" />
          <LegendRow layer="logical" />
          <LegendRow layer="site" />
        </div>
      </div>
    </div>
  );
}

function LayerToggle({
  label,
  tone,
  checked,
  onChange,
}: {
  label: string;
  tone: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-1.5 cursor-pointer select-none">
      <Switch
        size="sm"
        isSelected={checked}
        onValueChange={onChange}
        aria-label={label}
      />
      <span className="inline-flex items-center gap-1.5 text-xs text-default-500">
        <span className={`inline-block w-2.5 h-0.5 rounded-full ${tone}`} />
        {label}
      </span>
    </label>
  );
}

function LegendRow({
  layer,
}: {
  layer: TopoEdgeLayer;
}) {
  const style = EDGE_LAYER_STYLES[layer];
  return (
    <div className={`flex items-center gap-2 text-default-500`}>
      <span
        className={`inline-block w-6 border-t-2 ${
          style.strokeDasharray ? "border-dashed" : "border-solid"
        }`}
        style={{ borderColor: style.stroke, height: 0 }}
      />
      {style.legendLabel}
    </div>
  );
}

// Inner canvas: lives under ReactFlowProvider so it can re-fit the view and
// expose a fit-view button.
function Flow({
  nodes,
  edges,
  onNodeClick,
  onEdgeClick,
  onEdgeEnter,
  onEdgeLeave,
  onNodeEnter,
  onNodeLeave,
  colorMode,
  dense,
}: {
  nodes: Node[];
  edges: Edge[];
  onNodeClick: (e: unknown, node: Node) => void;
  onEdgeClick: (e: unknown, edge: Edge) => void;
  onEdgeEnter: (e: unknown, edge: Edge) => void;
  onEdgeLeave: () => void;
  onNodeEnter: (id: string) => void;
  onNodeLeave: () => void;
  colorMode: "dark" | "light";
  dense: boolean;
}) {
  const { fitView } = useReactFlow();

  // Re-fit when a fresh layout lands (node count change is the structural cue).
  const sig = nodes.length;
  useEffect(() => {
    if (sig === 0) return;
    const t = setTimeout(() => fitView({ padding: 0.15, duration: 300 }), 60);
    return () => clearTimeout(t);
  }, [sig, fitView]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      onNodeClick={onNodeClick}
      onEdgeClick={onEdgeClick}
      onEdgeMouseEnter={onEdgeEnter}
      onEdgeMouseLeave={onEdgeLeave}
      onNodeMouseEnter={(_, n) => onNodeEnter(n.id)}
      onNodeMouseLeave={onNodeLeave}
      colorMode={colorMode}
      fitView
      minZoom={0.1}
      maxZoom={2}
      proOptions={{ hideAttribution: true }}
      nodesDraggable={false}
      nodesConnectable={false}
      onlyRenderVisibleElements={dense}
      elementsSelectable
    >
      <Background gap={20} size={1} />
      <Controls showInteractive={false} />
      <MiniMap pannable zoomable />
      <Panel position="top-right">
        <button
          type="button"
          onClick={() => fitView({ padding: 0.15, duration: 300 })}
          className="inline-flex items-center gap-1.5 rounded-lg bg-content1/90 backdrop-blur border border-foreground/[0.1] px-2.5 py-1.5 text-xs text-default-600 hover:text-foreground hover:bg-content1 transition-colors shadow-sm"
        >
          <Maximize2 size={13} />
          Fit view
        </button>
      </Panel>
    </ReactFlow>
  );
}
