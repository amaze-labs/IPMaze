import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Background,
  Controls,
  Edge,
  MiniMap,
  Node,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import { Select, SelectItem, Spinner, Switch, Tab, Tabs } from "@heroui/react";
import { AlertTriangle, Share2 } from "lucide-react";

import { getTopology } from "@/api/endpoints/topology";
import { listSites } from "@/api/endpoints/sites";
import { listNetworks } from "@/api/endpoints/networks";
import { TopoEdge, TopoEdgeLayer } from "@/api/schemas";
import { EmptyState } from "@/components/common/EmptyState";
import { useTheme } from "@/theme/ThemeContext";
import { nodeTypes } from "@/components/topology/TopoNodes";
import { layoutTopology } from "@/components/topology/layout";

type Scope = "all" | "site" | "network";

const LARGE_GRAPH_THRESHOLD = 400;

// Per-layer edge styling, driven by accent / semantic CSS variables so it
// stays theme-aware (light + dark) and follows the user's accent choice.
function edgeStyle(layer: TopoEdgeLayer): React.CSSProperties {
  if (layer === "physical") {
    return {
      stroke: "hsl(var(--heroui-primary-500, 258 90% 66%))",
      strokeWidth: 2,
    };
  }
  if (layer === "logical") {
    return {
      stroke: "hsl(var(--heroui-default-400, 0 0% 56%))",
      strokeWidth: 1.5,
      strokeDasharray: "6 4",
    };
  }
  // site / vpn
  return {
    stroke: "hsl(var(--heroui-secondary-500, 280 60% 58%))",
    strokeWidth: 2,
    strokeDasharray: "2 5",
  };
}

interface Layers {
  physical: boolean;
  logical: boolean;
  siteVpn: boolean;
}

// Map a topology edge to whether it should be drawn given the toggles.
// Containment edges are never drawn — site grouping is shown via the parent
// (group) nodes instead.
function edgeVisible(e: TopoEdge, layers: Layers): boolean {
  if (e.kind === "containment") return false;
  if (e.kind === "cable") return layers.physical;
  if (e.kind === "membership") return layers.logical;
  if (e.kind === "vpn") return layers.siteVpn;
  return false;
}

export function InfrastructurePage() {
  const navigate = useNavigate();
  const { isDark } = useTheme();

  const [scope, setScope] = useState<Scope>("all");
  const [focusId, setFocusId] = useState<string | null>(null);
  const [layers, setLayers] = useState<Layers>({
    physical: true,
    logical: true,
    siteVpn: true,
  });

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

  // Rendered edges (filtered by the layer toggles).
  const rfEdges: Edge[] = useMemo(() => {
    if (!data) return [];
    return data.edges
      .filter((e) => edgeVisible(e, layers))
      .map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        type: "smoothstep",
        animated: e.kind === "vpn",
        style: edgeStyle(e.layer),
      }));
  }, [data, layers]);

  // Run ELK whenever the data or layer toggles change.
  const [rfNodes, setRfNodes] = useState<Node[]>([]);
  const [layingOut, setLayingOut] = useState(false);

  useEffect(() => {
    if (!data) {
      setRfNodes([]);
      return;
    }
    let cancelled = false;
    setLayingOut(true);
    const layoutEdges = data.edges.filter((e) => edgeVisible(e, layers));
    layoutTopology(data.nodes, layoutEdges)
      .then((nodes) => {
        if (!cancelled) setRfNodes(nodes);
      })
      .finally(() => {
        if (!cancelled) setLayingOut(false);
      });
    return () => {
      cancelled = true;
    };
  }, [data, layers]);

  const onNodeClick = (_: unknown, node: Node) => {
    // node.id is "<type>:<uuid>"; the synthetic unscoped lane has no detail.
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
        // No per-appliance detail route yet — land on the list.
        navigate("/appliances");
        break;
      default:
        break;
    }
  };

  const nodeCount = data?.nodes.length ?? 0;
  const isLarge = nodeCount > LARGE_GRAPH_THRESHOLD;

  const focusOptions =
    scope === "site"
      ? (sitesQuery.data ?? []).map((s) => ({ id: s.id, label: s.name }))
      : scope === "network"
        ? (networksQuery.data ?? []).map((n) => ({
            id: n.id,
            label: n.subnet,
          }))
        : [];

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
            between them. Click any node to open it.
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

        {isLarge && (
          <div className="flex items-center gap-2 text-xs text-warning bg-warning/10 border border-warning/30 rounded-xl px-3 py-2">
            <AlertTriangle size={14} className="shrink-0" />
            Large graph ({nodeCount} nodes) — rendering and layout may be slow.
            Use the Site / Network focus to narrow it down.
          </div>
        )}
      </header>

      <div className="relative w-full h-[calc(100dvh-300px)] min-h-[520px] rounded-2xl border border-foreground/[0.08] bg-foreground/[0.015] overflow-hidden">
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
              nodes={rfNodes}
              edges={rfEdges}
              onNodeClick={onNodeClick}
              colorMode={isDark ? "dark" : "light"}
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
          <LegendRow color="bg-primary" dash={false} label="Physical cabling" />
          <LegendRow color="bg-default-400" dash label="Logical network" />
          <LegendRow color="bg-secondary" dash label="Site-to-site VPN" />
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
  color,
  dash,
  label,
}: {
  color: string;
  dash: boolean;
  label: string;
}) {
  return (
    <div className="flex items-center gap-2 text-default-500">
      <span
        className={`inline-block w-5 h-0 border-t-2 ${
          dash ? "border-dashed" : "border-solid"
        }`}
        style={{
          borderColor: "currentColor",
        }}
      />
      <span className={`inline-block w-2 h-2 rounded-full ${color}`} />
      {label}
    </div>
  );
}

// Inner canvas: lives under ReactFlowProvider so it can re-fit the view
// whenever a fresh layout lands.
function Flow({
  nodes,
  edges,
  onNodeClick,
  colorMode,
}: {
  nodes: Node[];
  edges: Edge[];
  onNodeClick: (e: unknown, node: Node) => void;
  colorMode: "dark" | "light";
}) {
  const { fitView } = useReactFlow();

  useEffect(() => {
    if (nodes.length === 0) return;
    // Defer until React Flow has the new nodes measured.
    const t = setTimeout(() => {
      fitView({ padding: 0.15, duration: 300 });
    }, 50);
    return () => clearTimeout(t);
  }, [nodes, fitView]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      onNodeClick={onNodeClick}
      colorMode={colorMode}
      fitView
      minZoom={0.15}
      maxZoom={2}
      proOptions={{ hideAttribution: true }}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable
    >
      <Background gap={20} size={1} />
      <Controls showInteractive={false} />
      <MiniMap pannable zoomable />
    </ReactFlow>
  );
}
