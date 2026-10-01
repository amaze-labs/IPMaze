import { useMemo } from "react";
import { Link } from "react-router-dom";
import {
  Boxes,
  Cable,
  Cpu,
  Crosshair,
  ExternalLink,
  HardDrive,
  MapPin,
  Network as NetworkIcon,
  Router,
  Server,
  Tag as TagIcon,
  Waypoints,
  X,
} from "lucide-react";

import type {
  Cluster,
  Host,
  Label,
  Network,
  NetworkAppliance,
  Site,
  TopoNode,
  Vip,
} from "@/api/schemas";

/**
 * The side panel that opens when a topology node is clicked (#141).
 *
 * A panel and not a modal on purpose: it lives inside the canvas container, so
 * the diagram stays visible and clickable behind it, clicking another node
 * swaps the content, and it survives fullscreen — where navigating to a page
 * is not even possible, since unmounting the canvas drops the mode.
 *
 * It reads the graph-derived bits (interfaces, ports) off the topology node
 * itself and everything else — cluster, placement, labels, ownership — from
 * the REST lists React Query already caches for the other pages.
 */

export interface InspectorData {
  hosts: Host[];
  networks: Network[];
  sites: Site[];
  clusters: Cluster[];
  labels: Label[];
  appliances: NetworkAppliance[];
  vips: Vip[];
}

const TITLE_ICON: Record<string, typeof Server> = {
  host: Server,
  network: NetworkIcon,
  appliance: Router,
  vip: Waypoints,
  site: MapPin,
  overlay: Waypoints,
};

/** "host:<uuid>@network:<uuid>" → the plain resource uuid (#76 host copies). */
function rawId(nodeId: string): string {
  const sep = nodeId.indexOf(":");
  if (sep < 0) return nodeId;
  return nodeId.slice(sep + 1).split("@")[0];
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  if (children === null || children === undefined || children === false)
    return null;
  return (
    <div className="flex items-baseline gap-3 py-1.5">
      <span className="w-[92px] shrink-0 text-[10px] uppercase tracking-[0.16em] text-default-400">
        {label}
      </span>
      <span className="min-w-0 flex-1 text-xs text-foreground/90">
        {children}
      </span>
    </div>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="border-t border-foreground/[0.06] pt-3 mt-3">
      <h4 className="text-[10px] uppercase tracking-[0.18em] text-default-500 mb-1.5">
        {title}
      </h4>
      {children}
    </div>
  );
}

const linkCls =
  "font-mono hover:text-primary-300 transition-colors underline-offset-2 hover:underline";

export function NodeInspector({
  node,
  lookups,
  onClose,
  onFocusSite,
  onFocusNetwork,
}: {
  node: TopoNode | null;
  lookups: InspectorData;
  onClose: () => void;
  onFocusSite: (siteId: string) => void;
  onFocusNetwork: (networkId: string) => void;
}) {
  const body = useMemo(() => {
    if (!node) return null;
    const id = rawId(node.id);
    switch (node.type) {
      case "host":
        return <HostBody id={id} node={node} lookups={lookups} />;
      case "network":
        return <NetworkBody id={id} lookups={lookups} />;
      case "appliance":
        return <ApplianceBody id={id} node={node} lookups={lookups} />;
      case "vip":
        return <VipBody id={id} lookups={lookups} />;
      case "site":
        return <SiteBody id={id} lookups={lookups} />;
      default:
        return null;
    }
  }, [node, lookups]);

  if (!node) return null;
  const Icon = TITLE_ICON[node.type] ?? Server;
  const id = rawId(node.id);
  const pagePath =
    node.type === "appliance"
      ? `/appliances/${id}`
      : node.type === "site"
        ? `/sites/${id}`
        : node.type === "network"
          ? `/networks/${id}`
          : node.type === "host"
            ? `/hosts/${id}`
            : node.type === "vip"
              ? `/vips/${id}`
              : null;

  const siteId = node.site_id ?? null;

  return (
    <aside
      className="absolute top-0 right-0 z-20 h-full w-full sm:w-[360px] flex flex-col bg-content1/95 backdrop-blur-md border-l border-foreground/[0.08] shadow-2xl"
      aria-label="Node details"
    >
      <header className="flex items-start gap-2 px-4 py-3 border-b border-foreground/[0.06]">
        <Icon size={15} className="text-primary mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="font-mono text-sm font-medium truncate">{node.label}</p>
          <p className="text-[10px] uppercase tracking-[0.18em] text-default-400">
            {node.type}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="rounded-lg p-1 text-default-400 hover:text-foreground hover:bg-foreground/[0.06] transition-colors"
        >
          <X size={15} />
        </button>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-3">{body}</div>

      <footer className="flex items-center gap-2 px-4 py-3 border-t border-foreground/[0.06]">
        {pagePath && (
          <Link
            to={pagePath}
            className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/[0.1] px-2.5 py-1.5 text-xs text-default-600 hover:text-foreground hover:bg-foreground/[0.04] transition-colors"
          >
            <ExternalLink size={13} />
            Open page
          </Link>
        )}
        {node.type === "network" ? (
          <button
            type="button"
            onClick={() => onFocusNetwork(id)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1.5 text-xs text-foreground hover:bg-primary/15 transition-colors"
          >
            <Crosshair size={13} />
            Focus here
          </button>
        ) : siteId ? (
          <button
            type="button"
            onClick={() => onFocusSite(siteId)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1.5 text-xs text-foreground hover:bg-primary/15 transition-colors"
          >
            <Crosshair size={13} />
            Focus site
          </button>
        ) : null}
      </footer>
    </aside>
  );
}

// ---------------------------------------------------------------------
// Per-type bodies
// ---------------------------------------------------------------------

function SiteLink({ siteId, sites }: { siteId?: string | null; sites: Site[] }) {
  const site = siteId ? sites.find((s) => s.id === siteId) : undefined;
  if (!site) return null;
  return (
    <Link to={`/sites/${site.id}`} className={linkCls}>
      {site.name}
    </Link>
  );
}

function ManagedBy({ source }: { source?: string | null }) {
  if (!source) return null;
  return (
    <span className="inline-flex items-center h-5 px-2 rounded-full border border-warning/40 text-[9px] uppercase tracking-wider text-warning">
      managed by {source}
    </span>
  );
}

function HostBody({
  id,
  node,
  lookups,
}: {
  id: string;
  node: TopoNode;
  lookups: InspectorData;
}) {
  const host = lookups.hosts.find((h) => h.id === id);
  const cluster = host?.cluster_id
    ? lookups.clusters.find((c) => c.id === host.cluster_id)
    : undefined;
  const hostsById = useMemo(
    () => new Map(lookups.hosts.map((h) => [h.id, h])),
    [lookups.hosts],
  );
  const netById = useMemo(
    () => new Map(lookups.networks.map((n) => [n.id, n])),
    [lookups.networks],
  );

  // Placement, both ways (#133): where this VM may run, and — for a physical
  // node — which VMs run on it. The reverse direction is the one the diagram
  // never showed.
  const placement = host?.parent_host_ids ?? [];
  const guests = useMemo(
    () => lookups.hosts.filter((h) => h.parent_host_ids?.includes(id)),
    [lookups.hosts, id],
  );

  const ifaces =
    ((node.data as { interfaces?: RawIface[] }).interfaces ?? []) as RawIface[];

  const labels = (host?.label_ids ?? [])
    .map((lid) => lookups.labels.find((l) => l.id === lid))
    .filter((l): l is Label => !!l);

  return (
    <>
      <Row label="Type">
        <span className="inline-flex items-center gap-1.5">
          {host?.kind === "virtual" ? <Cpu size={12} /> : <HardDrive size={12} />}
          {host?.kind === "virtual" ? "Virtual" : "Physical"}
        </span>
      </Row>
      <Row label="Site">
        <SiteLink siteId={node.site_id} sites={lookups.sites} />
      </Row>
      <Row label="Cluster">
        {cluster ? (
          <Link to={`/clusters/${cluster.id}`} className={linkCls}>
            {cluster.name}
          </Link>
        ) : null}
      </Row>
      {host?.description && <Row label="Notes">{host.description}</Row>}
      <Row label="Owner">
        <ManagedBy source={host?.external_source} />
      </Row>

      {host?.kind === "virtual" && placement.length > 0 && (
        <Section title="Runs on">
          <ul className="space-y-1">
            {placement.map((pid) => {
              const p = hostsById.get(pid);
              const current = host.parent_host_id === pid;
              return (
                <li key={pid} className="flex items-center gap-2 text-xs">
                  <span
                    className={
                      "h-1.5 w-1.5 rounded-full " +
                      (current ? "bg-primary" : "bg-default-400/50")
                    }
                  />
                  <Link to={`/hosts/${pid}`} className={linkCls}>
                    {p?.hostname ?? pid}
                  </Link>
                  {current && (
                    <span className="text-[9px] uppercase tracking-wider text-primary">
                      current
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {!host.parent_host_id && (
            <p className="text-[11px] text-default-400 italic mt-1">
              Current node unknown — managed by HA.
            </p>
          )}
        </Section>
      )}

      {guests.length > 0 && (
        <Section title={`Guests (${guests.length})`}>
          <ul className="space-y-1">
            {guests.map((g) => (
              <li key={g.id} className="flex items-center gap-2 text-xs">
                <Cpu size={11} className="text-default-400" />
                <Link to={`/hosts/${g.id}`} className={linkCls}>
                  {g.hostname}
                </Link>
                {g.parent_host_id === id && (
                  <span className="text-[9px] uppercase tracking-wider text-primary">
                    here
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {ifaces.length > 0 && (
        <Section title={`Interfaces (${ifaces.length})`}>
          <ul className="space-y-1.5">
            {ifaces.map((i) => {
              const net = i.network_id ? netById.get(i.network_id) : undefined;
              return (
                <li key={i.id} className="text-xs">
                  <div className="flex items-center gap-2">
                    <Cable size={11} className="text-default-400 shrink-0" />
                    <span className="font-mono text-default-500">{i.name}</span>
                    <span className="font-mono ml-auto">{i.ip ?? "—"}</span>
                  </div>
                  {net && (
                    <div className="pl-[19px] text-[11px] text-default-400 font-mono">
                      {net.subnet}
                      {net.vlan != null ? ` · VLAN ${net.vlan}` : ""}
                      {i.bond_name ? ` · ${i.bond_name}` : ""}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      {labels.length > 0 && (
        <Section title="Labels">
          <div className="flex flex-wrap gap-1.5">
            {labels.map((l) => (
              <span
                key={l.id}
                className="inline-flex items-center gap-1 h-5 px-2 rounded-full border border-foreground/[0.12] text-[9px] uppercase tracking-wider text-default-500"
              >
                <TagIcon size={9} />
                {l.name}
              </span>
            ))}
          </div>
        </Section>
      )}
    </>
  );
}

interface RawIface {
  id: string;
  name: string;
  ip: string | null;
  network_id: string | null;
  bond_name: string | null;
}

function NetworkBody({ id, lookups }: { id: string; lookups: InspectorData }) {
  const net = lookups.networks.find((n) => n.id === id);
  if (!net) return null;
  return (
    <>
      <Row label="Subnet">
        <span className="font-mono">{net.subnet}</span>
      </Row>
      <Row label="Site">
        <SiteLink siteId={net.site_id} sites={lookups.sites} />
      </Row>
      <Row label="VLAN">{net.vlan != null ? String(net.vlan) : null}</Row>
      <Row label="Gateway">
        {net.gateway ? <span className="font-mono">{net.gateway}</span> : null}
      </Row>
      <Row label="DHCP">
        {net.dhcp_start && net.dhcp_end ? (
          <span className="font-mono">
            {net.dhcp_start} – {net.dhcp_end}
          </span>
        ) : null}
      </Row>
      {net.description && <Row label="Notes">{net.description}</Row>}
    </>
  );
}

function ApplianceBody({
  id,
  node,
  lookups,
}: {
  id: string;
  node: TopoNode;
  lookups: InspectorData;
}) {
  const appliance = lookups.appliances.find((a) => a.id === id);
  const ports =
    ((node.data as { ports?: { id: string; number: number; label?: string | null }[] })
      .ports ?? []);
  return (
    <>
      <Row label="Kind">{appliance?.kind ?? null}</Row>
      <Row label="Model">{appliance?.model ?? null}</Row>
      <Row label="Site">
        <SiteLink siteId={node.site_id} sites={lookups.sites} />
      </Row>
      <Row label="Mgmt IP">
        {appliance?.management_ip ? (
          <span className="font-mono">{appliance.management_ip}</span>
        ) : null}
      </Row>
      <Row label="Ports">{ports.length ? String(ports.length) : null}</Row>
      <Row label="Owner">
        <ManagedBy source={appliance?.external_source} />
      </Row>
      {appliance?.description && <Row label="Notes">{appliance.description}</Row>}
    </>
  );
}

function VipBody({ id, lookups }: { id: string; lookups: InspectorData }) {
  const vip = lookups.vips.find((v) => v.id === id);
  const net = vip?.network_id
    ? lookups.networks.find((n) => n.id === vip.network_id)
    : undefined;
  const cluster = vip?.cluster_id
    ? lookups.clusters.find((c) => c.id === vip.cluster_id)
    : undefined;
  if (!vip) return null;
  return (
    <>
      <Row label="IP">
        <span className="font-mono">{vip.ip}</span>
      </Row>
      <Row label="Network">
        {net ? (
          <Link to={`/networks/${net.id}`} className={linkCls}>
            {net.subnet}
          </Link>
        ) : null}
      </Row>
      <Row label="Cluster">
        {cluster ? (
          <Link to={`/clusters/${cluster.id}`} className={linkCls}>
            <span className="inline-flex items-center gap-1.5">
              <Boxes size={11} />
              {cluster.name}
            </span>
          </Link>
        ) : null}
      </Row>
      {vip.description && <Row label="Notes">{vip.description}</Row>}
    </>
  );
}

function SiteBody({ id, lookups }: { id: string; lookups: InspectorData }) {
  const site = lookups.sites.find((s) => s.id === id);
  const nets = lookups.networks.filter((n) => n.site_id === id);
  const appliances = lookups.appliances.filter((a) => a.site_id === id);
  if (!site) return null;
  return (
    <>
      <Row label="Networks">{String(nets.length)}</Row>
      <Row label="Appliances">{String(appliances.length)}</Row>
      {site.description && <Row label="Notes">{site.description}</Row>}
    </>
  );
}
