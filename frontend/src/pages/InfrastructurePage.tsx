import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  useStore,
} from "@xyflow/react";
import { Spinner, Tabs } from "@heroui/react";
import {
  AlertTriangle,
  Crosshair,
  Maximize2,
  Minimize2,
  Router,
  Server,
  Share2,
  Network as NetworkIcon,
  Waypoints,
} from "lucide-react";

import { getTopology } from "@/api/endpoints/topology";
import { listSites } from "@/api/endpoints/sites";
import { listNetworks } from "@/api/endpoints/networks";
import { listHosts } from "@/api/endpoints/hosts";
import { listClusters } from "@/api/endpoints/clusters";
import { listLabels } from "@/api/endpoints/labels";
import { listAppliances } from "@/api/endpoints/appliances";
import { listVips } from "@/api/endpoints/vips";
import { NodeInspector } from "@/components/topology/NodeInspector";
import { TopoEdgeLayer } from "@/api/schemas";
import { EmptyState } from "@/components/common/EmptyState";
import { useTheme } from "@/theme/ThemeContext";
import { useConsumeSiteParam } from "@/lib/useSiteScope";
import { SelectInput, SelectItem, ToggleSwitch } from "@/components/ui/fields";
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
/** Below this zoom an edge label is unreadable anyway, so it isn't drawn. */
const EDGE_LABEL_MIN_ZOOM = 0.75;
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
    stroke: "var(--accent, #8b5cf6)",
    strokeWidth: 2,
    legendLabel: "Physical cabling",
    legendDash: false,
  },
  logical: {
    stroke: "var(--default-400, #9ca3af)",
    strokeWidth: 1.5,
    strokeDasharray: "6 4",
    legendLabel: "Logical network",
    legendDash: true,
  },
  site: {
    // HeroUI 2 generated secondary-500 from its own default (violet) scale —
    // our palette only ever overrode the bare cyan DEFAULT — so this edge
    // has always painted this violet, not the cyan `secondary`.
    stroke: "hsl(280 60% 58%)",
    strokeWidth: 2,
    strokeDasharray: "2 5",
    legendLabel: "Site-to-site VPN",
    legendDash: true,
  },
};

// VM-interface → parent-node bridge attachments (#75): a distinct dashed style
// so they read apart from plain logical-network membership lines.
const BRIDGE_EDGE_STYLE: React.CSSProperties = {
  stroke: "var(--success, #10b981)",
  strokeDasharray: "2 4",
  strokeWidth: 1.75,
};

function edgeStyle(
  layer: TopoEdgeLayer,
  aggregated?: boolean,
  kind?: string,
): React.CSSProperties {
  if (kind === "bridge") return BRIDGE_EDGE_STYLE;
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
  const { isDark } = useTheme();
  const prefs = useRef(loadPrefs()).current;

  // Arriving from the sidebar while working inside a site: `?site=` focuses
  // the graph on it. The param is consumed and dropped — this page keeps
  // its scope in its own prefs, so a lingering param would soon describe
  // something the graph no longer shows.
  const handedOffSite = useConsumeSiteParam();

  const [scope, setScope] = useState<Scope>(
    handedOffSite ? "site" : (prefs.scope ?? "all")
  );
  const [focusId, setFocusId] = useState<string | null>(
    handedOffSite ?? prefs.focusId ?? null
  );
  const [layers, setLayers] = useState<Layers>(
    prefs.layers ?? { physical: true, logical: true, siteVpn: true },
  );
  const [hiddenTypes, setHiddenTypes] = useState<Set<NodeTypeKey>>(
    new Set(prefs.hiddenTypes ?? []),
  );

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

  // Detail level (#140). The whole-estate view draws sites, networks and
  // appliances; the hosts inside a network collapse into a count on its
  // header, because a hundred host cards at fit-view zoom are just texture.
  // Scoping to one site or network is itself a request for detail, so it
  // expands them — unless the user says otherwise with the toggle.
  const [detailOverride, setDetailOverride] = useState<boolean | null>(null);
  const autoDetail = scope !== "all";
  const showHosts = detailOverride ?? autoDetail;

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

  // Everything the inspector shows beyond the graph itself. These are the same
  // query keys the rest of the app uses, so they usually resolve from cache.
  const hostsQuery = useQuery({ queryKey: ["hosts"], queryFn: listHosts });
  const clustersQuery = useQuery({
    queryKey: ["clusters"],
    queryFn: listClusters,
  });
  const labelsQuery = useQuery({ queryKey: ["labels"], queryFn: listLabels });
  const appliancesQuery = useQuery({
    queryKey: ["appliances"],
    queryFn: listAppliances,
  });
  const vipsQuery = useQuery({ queryKey: ["vips"], queryFn: listVips });

  const data = topologyQuery.data;
  const nodeCount = data?.nodes.length ?? 0;
  const isLarge = nodeCount > LARGE_GRAPH_THRESHOLD;

  // ---- structural transform (drives nodes + ELK; stable across hover) ----
  // Collapsing hosts reuses the type filter the transform already honours, so
  // there is exactly one code path that removes a node and its edges.
  const effectiveHiddenTypes = useMemo(() => {
    if (showHosts) return hiddenTypes;
    const next = new Set(hiddenTypes);
    next.add("host");
    return next;
  }, [hiddenTypes, showHosts]);

  // host copies per network, counted from the same source the transform uses:
  // a host's own interfaces. Survives the collapse, since it is read off the
  // raw payload rather than off the filtered nodes.
  const hostCountByNetwork = useMemo(() => {
    const m = new Map<string, number>();
    if (!data) return m;
    for (const n of data.nodes) {
      if (n.type !== "host") continue;
      const ifaces =
        (n.data as { interfaces?: { network_id?: string | null }[] })
          .interfaces ?? [];
      const nets = new Set(
        ifaces
          .map((i) => i.network_id)
          .filter((x): x is string => !!x)
          .map((id) => `network:${id}`),
      );
      for (const netId of nets) m.set(netId, (m.get(netId) ?? 0) + 1);
    }
    return m;
  }, [data]);

  const structural = useMemo(() => {
    if (!data) return { nodes: [], edges: [], sizes: {} };
    return transformTopology({
      data,
      layers,
      hiddenTypes: effectiveHiddenTypes,
      expandedBonds: EMPTY_SET, // node sizes/positions don't depend on this
    });
  }, [data, layers, effectiveHiddenTypes]);

  // ---- rendered edges (depend on bond expand/hover; no relayout) ----
  const renderEdgeSpecs: EdgeSpec[] = useMemo(() => {
    if (!data) return [];
    return transformTopology({
      data,
      layers,
      hiddenTypes: effectiveHiddenTypes,
      expandedBonds,
      previewBonds: hoveredBond ? new Set([hoveredBond]) : EMPTY_SET,
    }).edges;
  }, [data, layers, effectiveHiddenTypes, expandedBonds, hoveredBond]);

  // ---- run ELK (debounced) when structure changes ----
  const [rfNodes, setRfNodes] = useState<Node[]>([]);
  const [layingOut, setLayingOut] = useState(false);

  // The inspected node (#141). Kept as the raw React Flow node id so a host
  // COPY (`host:<uuid>@network:<uuid>`, #76) inspects the host it belongs to.
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedNodeId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Fullscreen (#140): a diagram is the one thing on this page worth the whole
  // screen. The browser API rather than a CSS overlay, so it escapes the app
  // chrome entirely and Esc behaves the way people expect.
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () =>
      setIsFullscreen(document.fullscreenElement === canvasRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void canvasRef.current?.requestFullscreen?.();
  }, []);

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
        style: edgeStyle(e.layer, e.aggregated, e.kind),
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

  // ---- display nodes: dim non-neighbours on hover ----
  const selectedNode = useMemo(
    () => data?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [data, selectedNodeId],
  );

  const inspectorLookups = useMemo(
    () => ({
      hosts: hostsQuery.data ?? [],
      networks: networksQuery.data ?? [],
      sites: sitesQuery.data ?? [],
      clusters: clustersQuery.data ?? [],
      labels: labelsQuery.data ?? [],
      appliances: appliancesQuery.data ?? [],
      vips: vipsQuery.data ?? [],
    }),
    [
      hostsQuery.data,
      networksQuery.data,
      sitesQuery.data,
      clustersQuery.data,
      labelsQuery.data,
      appliancesQuery.data,
      vipsQuery.data,
    ],
  );

  const displayNodes: Node[] = useMemo(
    () =>
      rfNodes.map((node) => {
        const isGroup = node.type === "site" || node.type === "unscoped";
        const dim =
          litNodes && !isGroup && !litNodes.has(node.id) ? 0.28 : 1;
        // With hosts collapsed, a network says how many it holds — otherwise
        // the count is simply gone from the diagram (#140).
        const collapsed =
          !showHosts && node.type === "network"
            ? hostCountByNetwork.get(node.id) ?? 0
            : 0;
        // The inspected node keeps a ring so the panel and the graph agree on
        // what is being looked at.
        const picked = node.id === selectedNodeId;
        return {
          ...node,
          data: collapsed
            ? { ...node.data, __collapsedHosts: collapsed }
            : node.data,
          style: {
            ...node.style,
            opacity: dim,
            ...(picked
              ? {
                  outline: "2px solid var(--accent, #8b5cf6)",
                  outlineOffset: "2px",
                  borderRadius: "16px",
                }
              : null),
          },
        };
      }),
    [rfNodes, litNodes, showHosts, hostCountByNetwork, selectedNodeId],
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

  // Clicking a node opens the inspector instead of navigating away (#141):
  // leaving the page cost the zoom, the pan, the scope and the filters, and in
  // fullscreen it dropped the mode entirely, since the canvas unmounts.
  const onNodeClick = (_: unknown, node: Node) => {
    setSelectedNodeId(node.id);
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
            selectedKey={scope}
            onSelectionChange={(k) => {
              setScope(k as Scope);
              setFocusId(null);
            }}
          >
            <Tabs.ListContainer className="rounded-full bg-foreground/[0.04]">
              <Tabs.List aria-label="Scope">
                {(
                  [
                    ["all", "All"],
                    ["site", "Site"],
                    ["network", "Network"],
                  ] as const
                ).map(([id, title]) => (
                  <Tabs.Tab
                    key={id}
                    id={id}
                    className="h-7 px-3 text-xs rounded-full"
                  >
                    {title}
                    <Tabs.Indicator className="rounded-full" />
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>

          {needsFocus && (
            <SelectInput
              aria-label={`Focus ${scope}`}
              placeholder={scope === "site" ? "Pick a site" : "Pick a network"}
              size="sm"
              value={focusId}
              onChange={(k) => setFocusId(k == null ? null : String(k))}
              isClearable
              className="w-[200px]"
            >
              {focusOptions.map((o) => (
                <SelectItem key={o.id} id={o.id} textValue={o.label}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectInput>
          )}

          <div className="flex items-center gap-4 ml-auto">
            <LayerToggle
              label="Hosts"
              tone="bg-foreground/40"
              checked={showHosts}
              onChange={(v) => setDetailOverride(v === autoDetail ? null : v)}
            />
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

        {/* Node-type filter chips ------------------------------------ */}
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
        </div>

        {isLarge && (
          <div className="flex items-center gap-2 text-xs text-warning bg-warning/10 border border-warning/30 rounded-xl px-3 py-2">
            <AlertTriangle size={14} className="shrink-0" />
            Large graph ({nodeCount} nodes) — narrow the scope to a single Site
            or Network above for a faster, clearer view.
          </div>
        )}
      </header>

      <div
        ref={canvasRef}
        className="topo-canvas relative w-full h-[calc(100dvh-340px)] min-h-[520px] rounded-2xl border border-foreground/[0.08] bg-background overflow-hidden"
      >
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
              isFullscreen={isFullscreen}
              onToggleFullscreen={toggleFullscreen}
              inspectorOpen={!!selectedNode}
            />
            {(topologyQuery.isLoading || layingOut) && (
              <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/40 backdrop-blur-xs">
                <Spinner color="accent" size="lg" />
              </div>
            )}
          </ReactFlowProvider>
        )}

        <NodeInspector
          node={selectedNode}
          lookups={inspectorLookups}
          onClose={() => setSelectedNodeId(null)}
          onFocusSite={(siteId) => {
            setScope("site");
            setFocusId(siteId);
            setSelectedNodeId(null);
          }}
          onFocusNetwork={(networkId) => {
            setScope("network");
            setFocusId(networkId);
            setSelectedNodeId(null);
          }}
        />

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
      <ToggleSwitch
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
  isFullscreen,
  onToggleFullscreen,
  inspectorOpen,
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
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  inspectorOpen: boolean;
}) {
  const { fitView } = useReactFlow();

  // Edge labels ("eth0", a port number) are worth pixels only from close up.
  // Drawn at every zoom they turned the overview into texture (#140). The
  // threshold is crossed rarely, so the derived edge list is cheap.
  const zoomedIn = useStore((st) => st.transform[2] >= EDGE_LABEL_MIN_ZOOM);
  const shownEdges = useMemo(
    () =>
      zoomedIn ? edges : edges.map((e) => (e.label ? { ...e, label: undefined } : e)),
    [edges, zoomedIn],
  );

  // Re-fit when a fresh layout lands (node count change is the structural cue)
  // and when the canvas changes size under us — entering or leaving fullscreen
  // otherwise leaves the diagram framed for the old viewport.
  const sig = nodes.length;
  useEffect(() => {
    if (sig === 0) return;
    const t = setTimeout(() => fitView({ padding: 0.15, duration: 300 }), 60);
    return () => clearTimeout(t);
  }, [sig, isFullscreen, fitView]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={shownEdges}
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
      {/* The panel sits bottom-right too — one of them has to go, and a
          minimap is decoration next to the thing you asked to inspect. */}
      {!inspectorOpen && <MiniMap pannable zoomable />}
      <Panel
        position="top-right"
        className={
          "flex items-center gap-1.5 transition-[margin] " +
          (inspectorOpen ? "sm:mr-[364px]" : "")
        }
      >
        <button
          type="button"
          onClick={() => fitView({ padding: 0.15, duration: 300 })}
          className="inline-flex items-center gap-1.5 rounded-lg bg-content1/90 backdrop-blur border border-foreground/[0.1] px-2.5 py-1.5 text-xs text-default-600 hover:text-foreground hover:bg-content1 transition-colors shadow-xs"
        >
          <Crosshair size={13} />
          Fit view
        </button>
        <button
          type="button"
          onClick={onToggleFullscreen}
          aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
          className="inline-flex items-center gap-1.5 rounded-lg bg-content1/90 backdrop-blur border border-foreground/[0.1] px-2.5 py-1.5 text-xs text-default-600 hover:text-foreground hover:bg-content1 transition-colors shadow-xs"
        >
          {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          {isFullscreen ? "Exit" : "Fullscreen"}
        </button>
      </Panel>
    </ReactFlow>
  );
}
