import { Handle, Position, NodeProps } from "@xyflow/react";
import {
  Cpu,
  MapPin,
  Network as NetworkIcon,
  Router,
  Server,
  Waypoints,
  Wifi as WifiIcon,
} from "lucide-react";

import { TopoNode } from "@/api/schemas";

// Fixed leaf sizes fed to ELK so it can reserve space; group (site /
// unscoped) sizes are computed by ELK from their children + padding.
export const NODE_SIZES: Record<string, { width: number; height: number }> = {
  network: { width: 210, height: 66 },
  appliance: { width: 224, height: 76 },
  host: { width: 210, height: 66 },
  vip: { width: 190, height: 58 },
};

// Padding ELK leaves inside a group so children clear the title bar.
export const GROUP_PADDING = "[top=46,left=18,bottom=18,right=18]";

// Invisible-but-present connection points. Edges attach top↔bottom (ELK lays
// out DOWN); we keep them transparent so the diagram reads as boxes + lines.
function Ports() {
  return (
    <>
      <Handle
        type="target"
        position={Position.Top}
        className="!h-1.5 !w-1.5 !border-0 !bg-transparent"
      />
      <Handle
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
  "px-3 py-2 flex items-center gap-2.5";

function asNode(data: NodeProps["data"]): TopoNode {
  return data as unknown as TopoNode;
}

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

export function NetworkNode({ data }: NodeProps) {
  const n = asNode(data);
  const vlan = (n.data as { vlan?: number | null }).vlan;
  return (
    <div className={`${cardBase} border-primary/30`}>
      <Ports />
      <IconBadge tone="bg-primary/15 text-primary">
        <NetworkIcon size={15} />
      </IconBadge>
      <div className="min-w-0">
        <p className="font-mono text-xs font-medium truncate text-foreground">
          {n.label}
        </p>
        <p className="text-[10px] uppercase tracking-[0.14em] text-default-400">
          Network{vlan != null ? ` · VLAN ${vlan}` : ""}
        </p>
      </div>
    </div>
  );
}

const APPLIANCE_ICON: Record<string, typeof Router> = {
  router: Router,
  switch: Cpu,
  ap: WifiIcon,
};

export function ApplianceNode({ data }: NodeProps) {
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
      <Ports />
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
  );
}

export function HostNode({ data }: NodeProps) {
  const n = asNode(data);
  const d = n.data as { kind?: string; interfaces?: unknown[] };
  const ifCount = Array.isArray(d.interfaces) ? d.interfaces.length : 0;
  return (
    <div className={`${cardBase} border-success/30`}>
      <Ports />
      <IconBadge tone="bg-success/15 text-success">
        <Server size={15} />
      </IconBadge>
      <div className="min-w-0">
        <p className="text-xs font-medium truncate text-foreground">
          {n.label}
        </p>
        <p className="text-[10px] text-default-400 truncate">
          {(d.kind ?? "host").toUpperCase()} · {ifCount} iface
          {ifCount === 1 ? "" : "s"}
        </p>
      </div>
    </div>
  );
}

export function VipNode({ data }: NodeProps) {
  const n = asNode(data);
  const ip = (n.data as { ip?: string }).ip;
  return (
    <div className={`${cardBase} border-warning/30`}>
      <Ports />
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
export function SiteGroupNode({ data }: NodeProps) {
  const n = asNode(data);
  return (
    <div className="h-full w-full rounded-2xl border border-foreground/[0.12] bg-foreground/[0.02]">
      <Handle
        type="target"
        position={Position.Top}
        className="!h-1.5 !w-1.5 !border-0 !bg-transparent"
      />
      <Handle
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

// Lane for hosts (etc.) with no/ambiguous site grouping.
export function UnscopedGroupNode({ data }: NodeProps) {
  const n = asNode(data);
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

export const nodeTypes = {
  network: NetworkNode,
  appliance: ApplianceNode,
  host: HostNode,
  vip: VipNode,
  site: SiteGroupNode,
  unscoped: UnscopedGroupNode,
};
