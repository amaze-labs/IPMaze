import { memo } from "react";
import { Handle, Position, NodeProps } from "@xyflow/react";
import {
  Cable,
  Cpu,
  MapPin,
  Network as NetworkIcon,
  Router,
  Server,
  Waypoints,
  Wifi as WifiIcon,
} from "lucide-react";

import { TopoNode } from "@/api/schemas";
import {
  AugmentedTopoNode,
  BondCluster,
  Endpoint,
  NODE_SOURCE_HANDLE,
  NODE_TARGET_HANDLE,
  bondHandleId,
} from "./transform";

// Compact fallback sizes (used by ELK only when the transform doesn't supply a
// computed size — e.g. nodes with no rendered ports).
export const NODE_SIZES: Record<string, { width: number; height: number }> = {
  network: { width: 220, height: 66 },
  appliance: { width: 244, height: 76 },
  host: { width: 224, height: 66 },
  vip: { width: 190, height: 58 },
};

// Padding ELK leaves inside a group so children clear the title bar.
export const GROUP_PADDING = "[top=46,left=18,bottom=18,right=18]";

// Padding ELK leaves inside a NETWORK container so nested host copies clear the
// network's header bar (~38px) plus a little breathing room.
export const NETWORK_GROUP_PADDING = "[top=42,left=14,bottom=14,right=14]";

function asNode(data: NodeProps["data"]): AugmentedTopoNode {
  return data as unknown as AugmentedTopoNode;
}

// Whole-node connection points for logical / VPN edges. Transparent so the
// diagram reads as boxes + lines.
function NodeHandles() {
  return (
    <>
      <Handle
        id={NODE_TARGET_HANDLE}
        type="target"
        position={Position.Top}
        className="!h-1.5 !w-1.5 !border-0 !bg-transparent"
      />
      <Handle
        id={NODE_SOURCE_HANDLE}
        type="source"
        position={Position.Bottom}
        className="!h-1.5 !w-1.5 !border-0 !bg-transparent"
      />
    </>
  );
}

const cardBase =
  "rounded-xl border bg-content1/90 backdrop-blur-sm shadow-sm " +
  "transition-colors hover:bg-content1 cursor-pointer select-none h-full w-full " +
  "flex flex-col overflow-hidden";

const headerRow = "px-3 py-2 flex items-center gap-2.5";

function IconBadge({
  children,
  tone,
}: {
  children: React.ReactNode;
  tone: string;
}) {
  return (
    <div
      className={`shrink-0 w-8 h-8 rounded-lg flex items-center justify-center ${tone}`}
    >
      {children}
    </div>
  );
}

// A single port/interface row carrying its own source+target handles, so a
// cable attaches to the exact endpoint. `dot` tints the handle marker.
function EndpointRow({ ep, dot }: { ep: Endpoint; dot: string }) {
  return (
    <div className="relative h-5 flex items-center text-[10px] text-default-500 font-mono">
      <Handle
        id={ep.id}
        type="target"
        position={Position.Left}
        className={`!h-2 !w-2 !-left-1 !border-0 ${dot}`}
      />
      <span className="truncate pl-1 pr-1">{ep.label}</span>
      <Handle
        id={ep.id}
        type="source"
        position={Position.Right}
        className={`!h-2 !w-2 !-right-1 !border-0 ${dot}`}
      />
    </div>
  );
}

// Bonded members rendered as a grouped sub-cluster, plus a bond-level handle
// (id "bond:<id>") that aggregated LAG edges attach to.
function BondClusterBox({ cluster, dot }: { cluster: BondCluster; dot: string }) {
  return (
    <div className="relative rounded-md border border-dashed border-foreground/20 bg-foreground/[0.03] px-1.5 pb-1">
      <Handle
        id={bondHandleId(cluster.bondId)}
        type="target"
        position={Position.Left}
        className={`!h-2.5 !w-2.5 !-left-1.5 !border-0 ${dot}`}
      />
      <Handle
        id={bondHandleId(cluster.bondId)}
        type="source"
        position={Position.Right}
        className={`!h-2.5 !w-2.5 !-right-1.5 !border-0 ${dot}`}
      />
      <div className="flex items-center gap-1 text-[9px] uppercase tracking-wider text-default-400 h-[15px]">
        <Cable size={9} />
        <span className="truncate">{cluster.bondName}</span>
      </div>
      {cluster.members.map((m) => (
        <EndpointRow key={m.id} ep={m} dot={dot} />
      ))}
    </div>
  );
}

function PortsArea({
  node,
  dot,
}: {
  node: AugmentedTopoNode;
  dot: string;
}) {
  const ep = node.__endpoints;
  if (!ep || (ep.clusters.length === 0 && ep.loose.length === 0)) return null;
  return (
    <div className="px-2 pb-2 flex flex-col gap-1.5">
      {ep.clusters.map((c) => (
        <BondClusterBox key={c.bondId} cluster={c} dot={dot} />
      ))}
      {ep.loose.map((e) => (
        <EndpointRow key={e.id} ep={e} dot={dot} />
      ))}
    </div>
  );
}

// Network = a React Flow container. Its nested host copies (#76) are
// positioned absolutely on top of the body by React Flow, below the header bar
// (which is kept clear via NETWORK_GROUP_PADDING). When a network has no host
// children it lays out at NODE_SIZES.network and the body is simply empty.
function NetworkNodeImpl({ data }: NodeProps) {
  const n = asNode(data);
  const vlan = (n.data as { vlan?: number | null }).vlan;
  const collapsedHosts =
    (data as { __collapsedHosts?: number }).__collapsedHosts ?? 0;
  return (
    <div className="h-full w-full rounded-2xl border border-primary/30 bg-primary/[0.03] transition-colors hover:bg-primary/[0.06] cursor-pointer select-none">
      <NodeHandles />
      <div className="absolute top-0 left-0 right-0 h-[38px] px-3 flex items-center gap-2 rounded-t-2xl bg-primary/[0.07] border-b border-primary/20">
        <NetworkIcon size={13} className="text-primary shrink-0" />
        <span className="font-mono text-[11px] font-medium truncate text-foreground">
          {n.label}
        </span>
        <span className="ml-auto text-[9px] uppercase tracking-[0.16em] text-default-400 whitespace-nowrap">
          Network{vlan != null ? ` · VLAN ${vlan}` : ""}
        </span>
      </div>
      {/* Hosts collapsed at overview zoom (#140): the count keeps the network
          honest about what it holds instead of rendering as an empty box. */}
      {collapsedHosts > 0 && (
        <div className="absolute inset-x-0 bottom-0 h-[calc(100%-38px)] flex items-center justify-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/[0.06] px-2.5 py-1 text-[10px] text-default-500">
            <Server size={10} className="text-primary/70" />
            {collapsedHosts} host{collapsedHosts === 1 ? "" : "s"}
          </span>
        </div>
      )}
    </div>
  );
}

const APPLIANCE_ICON: Record<string, typeof Router> = {
  router: Router,
  switch: Cpu,
  ap: WifiIcon,
};

function ApplianceNodeImpl({ data }: NodeProps) {
  const n = asNode(data);
  const d = n.data as {
    kind?: string;
    management_ip?: string | null;
    ports?: unknown[];
  };
  const Icon = APPLIANCE_ICON[d.kind ?? ""] ?? Router;
  const portCount = Array.isArray(d.ports) ? d.ports.length : 0;
  return (
    <div className={`${cardBase} border-secondary/30`}>
      <NodeHandles />
      <div className={headerRow}>
        <IconBadge tone="bg-secondary/15 text-secondary">
          <Icon size={15} />
        </IconBadge>
        <div className="min-w-0">
          <p className="text-xs font-medium truncate text-foreground">
            {n.label}
          </p>
          <p className="text-[10px] text-default-400 truncate">
            {(d.kind ?? "appliance").toUpperCase()} · {portCount} port
            {portCount === 1 ? "" : "s"}
            {d.management_ip ? (
              <span className="font-mono"> · {d.management_ip}</span>
            ) : null}
          </p>
        </div>
      </div>
      <PortsArea node={n} dot="!bg-secondary" />
    </div>
  );
}

function HostNodeImpl({ data }: NodeProps) {
  const n = asNode(data);
  const d = n.data as { kind?: string; interfaces?: unknown[] };
  const ifCount = Array.isArray(d.interfaces) ? d.interfaces.length : 0;
  // Host copies (#76) are distinguished by the host's IP on THAT network; the
  // "KIND · N ifaces" line is the fallback when there's no IP (or no network).
  const netIp = n.__netIp;
  return (
    <div className={`${cardBase} border-success/30`}>
      <NodeHandles />
      <div className={headerRow}>
        <IconBadge tone="bg-success/15 text-success">
          <Server size={15} />
        </IconBadge>
        <div className="min-w-0">
          <p className="text-xs font-medium truncate text-foreground">
            {n.label}
          </p>
          {netIp ? (
            <p className="font-mono text-[10px] text-default-400 truncate">
              {netIp}
            </p>
          ) : (
            <p className="text-[10px] text-default-400 truncate">
              {(d.kind ?? "host").toUpperCase()} · {ifCount} iface
              {ifCount === 1 ? "" : "s"}
            </p>
          )}
        </div>
      </div>
      <PortsArea node={n} dot="!bg-success" />
    </div>
  );
}

function VipNodeImpl({ data }: NodeProps) {
  const n = asNode(data);
  const ip = (n.data as { ip?: string }).ip;
  return (
    <div
      className="rounded-xl border border-warning/30 bg-content1/90 backdrop-blur-sm shadow-sm transition-colors hover:bg-content1 cursor-pointer select-none h-full w-full px-3 py-2 flex items-center gap-2.5"
    >
      <NodeHandles />
      <IconBadge tone="bg-warning/15 text-warning">
        <Waypoints size={15} />
      </IconBadge>
      <div className="min-w-0">
        <p className="text-xs font-medium truncate text-foreground">
          {n.label}
        </p>
        {ip ? (
          <p className="font-mono text-[10px] text-default-400 truncate">
            {ip}
          </p>
        ) : null}
      </div>
    </div>
  );
}

// Site = a React Flow group/parent. Renders a titled container; child nodes
// are positioned absolutely on top of it by React Flow.
function SiteGroupNodeImpl({ data }: NodeProps) {
  const n = asNode(data as unknown as TopoNode);
  return (
    <div className="h-full w-full rounded-2xl border border-foreground/[0.12] bg-foreground/[0.02]">
      <Handle
        id={NODE_TARGET_HANDLE}
        type="target"
        position={Position.Top}
        className="!h-1.5 !w-1.5 !border-0 !bg-transparent"
      />
      <Handle
        id={NODE_SOURCE_HANDLE}
        type="source"
        position={Position.Bottom}
        className="!h-1.5 !w-1.5 !border-0 !bg-transparent"
      />
      <div className="absolute top-0 left-0 right-0 h-[34px] px-3 flex items-center gap-2 rounded-t-2xl bg-foreground/[0.04] border-b border-foreground/[0.08]">
        <MapPin size={13} className="text-primary shrink-0" />
        <span className="text-[11px] font-semibold tracking-tight truncate text-foreground">
          {n.label}
        </span>
        <span className="ml-auto text-[9px] uppercase tracking-[0.18em] text-default-400">
          Site
        </span>
      </div>
    </div>
  );
}

function UnscopedGroupNodeImpl({ data }: NodeProps) {
  const n = asNode(data as unknown as TopoNode);
  return (
    <div className="h-full w-full rounded-2xl border border-dashed border-foreground/[0.12] bg-foreground/[0.01]">
      <div className="absolute top-0 left-0 right-0 h-[34px] px-3 flex items-center gap-2 rounded-t-2xl bg-foreground/[0.02] border-b border-dashed border-foreground/[0.08]">
        <span className="text-[11px] font-semibold tracking-tight truncate text-default-500">
          {n.label}
        </span>
      </div>
    </div>
  );
}

// Memoize: with neighbour-highlight dimming, the page hands React Flow new node
// arrays often; memo keeps unchanged nodes from re-rendering.
export const NetworkNode = memo(NetworkNodeImpl);
export const ApplianceNode = memo(ApplianceNodeImpl);
export const HostNode = memo(HostNodeImpl);
export const VipNode = memo(VipNodeImpl);
export const SiteGroupNode = memo(SiteGroupNodeImpl);
export const UnscopedGroupNode = memo(UnscopedGroupNodeImpl);

export const nodeTypes = {
  network: NetworkNode,
  appliance: ApplianceNode,
  host: HostNode,
  vip: VipNode,
  site: SiteGroupNode,
  unscoped: UnscopedGroupNode,
};
