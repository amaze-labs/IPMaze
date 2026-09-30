import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, ChevronRight, Route } from "lucide-react";

import type { Network, NetworkUsage, Overlay, SiteOverviewOverlayRoute } from "@/api/schemas";
import { advertisedNetworkIds, deriveSupernets, overlayNetworkIds, type RouteLike } from "@/lib/overlaySupernets";
import { parseSubnet } from "@/lib/subnet";
import { aggregateUsage, allocatedOf, utilizationPercent, utilizationTone } from "@/lib/utilization";
import { cn } from "@/lib/utils";

export interface SiteNetworksSectionProps {
  siteId: string;
  /** Every network in scope (`["networks"]`); filtered to the site here. */
  networks: Network[];
  /** `["networks","usage"]` keyed by network id. A missing row shows "—". */
  usageById: Map<string, NetworkUsage>;
  /** `overview.overlay_routes`: supernet headers and exact-route chips. */
  overlayRoutes: SiteOverviewOverlayRoute[];
  /** `["overlays"]`, when loaded: marks a network that IS an overlay's
   *  address space. Optional — the page does not need to fetch it. */
  overlays?: Overlay[];
}

/** The detail's section card: title, count, a right-hand hint / links slot. */
export function SiteSection({ title, count, hint, children, footer }: {
  title: string; count?: number; hint?: ReactNode; children: ReactNode; footer?: ReactNode;
}) {
  return (
    <section className="@container mb-3.5 overflow-hidden rounded-3xl border border-foreground/[0.06] bg-content1/60">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-4 pb-2.5 pt-3.5 sm:px-5">
        <h2 className="text-sm font-semibold">{title}</h2>
        {count != null && (
          <span className="rounded-full border border-foreground/[0.08] px-1.5 font-mono text-[11px] leading-4 tabular-nums text-default-400">
            {count}
          </span>
        )}
        {hint && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-default-400 @3xl:ml-auto">{hint}</div>}
      </div>
      {children}
      {footer && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-foreground/[0.06] px-4 py-2.5 text-[11px] text-default-400 sm:px-5">
          {footer}
        </div>
      )}
    </section>
  );
}

/** "Open in Networks →" and friends: a ghost link into a scoped page. */
export function OpenInLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 font-medium text-foreground transition-colors hover:bg-foreground/[0.05]">
      {children}
      <ArrowRight size={12} aria-hidden />
    </Link>
  );
}

const TONE_FILL = { success: "bg-success", warning: "bg-warning", danger: "bg-danger" } as const;
const PILL = "inline-flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 text-[11px] leading-none";

/** Same arithmetic and anatomy as the Networks list row's bar: allocated in
 *  the utilization tone, the unowned DHCP pool as a secondary tint. */
function usageOf(u: NetworkUsage | undefined) {
  if (!u) return null;
  const allocated = allocatedOf(u);
  const usable = u.usable;
  const poolFree = Math.max(0, Math.min(u.dhcp_pool, usable - allocated - u.free));
  const allocW = usable > 0 ? Math.min(100, (allocated / usable) * 100) : 0;
  const poolW = usable > 0 ? Math.min(100 - allocW, (poolFree / usable) * 100) : 0;
  const full = u.next_ip == null || allocated >= usable;
  const pct = utilizationPercent(u);
  const tone = full ? "danger" : utilizationTone(pct) === "success" ? "success" : "warning";
  return { allocated, usable, allocW, poolW, full, pct, tone } as const;
}

const GRID = "@3xl:grid @3xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_17.5rem_8rem_1rem] @3xl:items-center @3xl:gap-4";

function Row({ network, usage, nested, routeNames, isOverlay }: {
  network: Network; usage?: NetworkUsage; nested: boolean; routeNames: string[]; isOverlay: boolean;
}) {
  const x = usageOf(usage);
  return (
    <Link
      to={`/networks/${network.id}`}
      className={cn(
        GRID,
        "group relative flex flex-col gap-1 border-t border-foreground/[0.05] py-2 pr-4 text-[12.5px] transition-colors hover:bg-foreground/[0.03] sm:pr-5",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/50",
        nested ? "pl-9 before:absolute before:bottom-0 before:left-5 before:top-0 before:border-l before:border-foreground/[0.12]" : "pl-4 sm:pl-5"
      )}
    >
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="font-mono text-[13px] font-medium tabular-nums">{network.subnet}</span>
        {network.vlan != null && (
          <span className={cn(PILL, "border-foreground/[0.1] font-mono tabular-nums text-default-400")}>VLAN {network.vlan}</span>
        )}
        {isOverlay && <span className={cn(PILL, "border-secondary/40 text-secondary")}>overlay</span>}
        {routeNames.map((name) => (
          <span key={name} className={cn(PILL, "border-secondary/40 text-secondary")} title={`Advertised on ${name}: exact match, so the route points at this network`}>
            <Route size={10} aria-hidden />
            {name} route
          </span>
        ))}
        {x?.full && <span className={cn(PILL, "border-danger/40 bg-danger/10 text-danger")}>Full</span>}
      </span>
      <span className={cn("min-w-0 truncate", network.description ? "text-default-500" : "italic text-default-400")}>
        {network.description || "No description"}
      </span>
      <span className="flex items-center gap-2.5">
        <span aria-hidden className="flex h-1 w-[120px] shrink-0 overflow-hidden rounded-full bg-content3 @3xl:flex-1">
          {x && <span className={cn("h-full", TONE_FILL[x.tone])} style={{ width: `${x.allocW}%` }} />}
          {x && x.poolW > 0 && <span className="h-full bg-secondary/40" style={{ width: `${x.poolW}%` }} />}
        </span>
        <span className="min-w-[4.5rem] font-mono text-xs tabular-nums text-default-500">
          {x ? `${x.allocated.toLocaleString()}/${x.usable.toLocaleString()}` : "—"}
        </span>
        <span className="w-9 text-right font-mono text-[11px] tabular-nums text-default-400">{x ? `${x.pct}%` : ""}</span>
      </span>
      <span className="font-mono tabular-nums">
        <span className="mr-1.5 font-sans text-[11px] text-default-400 @3xl:hidden">next free</span>
        {!usage ? (
          <span className="text-default-400">—</span>
        ) : usage.next_ip ? (
          usage.next_ip
        ) : (
          <span className="font-sans text-danger">none</span>
        )}
      </span>
      <ChevronRight size={14} aria-hidden className="hidden text-default-400 group-hover:text-foreground @3xl:block" />
    </Link>
  );
}

type Item = { kind: "super"; key: string; subnet: string; overlayName: string; count: number } | { kind: "row"; network: Network; nested: boolean };

/**
 * §3.3 item 3: the site's networks as a table sorted by integer address, an
 * advertised supernet as a muted containment header over the rows it holds
 * (never a Network row), and an exact overlay route as a chip on its row.
 * Omitted when the site has no networks.
 */
export function SiteNetworksSection({ siteId, networks, usageById, overlayRoutes, overlays }: SiteNetworksSectionProps) {
  const { items, rows, routeNamesById, overlayIds } = useMemo(() => {
    const rows = networks
      .filter((n) => n.site_id === siteId)
      .map((n) => ({ n, p: parseSubnet(n.subnet) }))
      .sort((a, b) => (a.p?.startInt ?? Infinity) - (b.p?.startInt ?? Infinity) || (a.p?.prefix ?? 0) - (b.p?.prefix ?? 0))
      .map(({ n }) => n);

    // The overview's grouped routes are all enabled and all at this site.
    const routes: RouteLike[] = overlayRoutes.map((r) => ({ ...r, site_id: siteId, enabled: true }));
    const ovs = overlayRoutes.map((r) => ({ id: r.overlay_id, name: r.overlay_name, provider: r.provider }));
    const supernets = deriveSupernets(routes, ovs, rows)
      .map((s) => ({ s, p: parseSubnet(s.subnet), ids: new Set(s.networkIds) }))
      .sort((a, b) => (a.p?.startInt ?? 0) - (b.p?.startInt ?? 0) || (a.p?.prefix ?? 0) - (b.p?.prefix ?? 0));

    // Nested supernets list the inner networks twice: each goes under the
    // most specific one, as in the Networks list pane.
    const owner = new Map<string, string>();
    for (const n of rows) {
      let best: { key: string; prefix: number } | null = null;
      for (const { s, p, ids } of supernets) {
        if (ids.has(n.id) && (!best || (p?.prefix ?? -1) > best.prefix)) best = { key: s.key, prefix: p?.prefix ?? -1 };
      }
      if (best) owner.set(n.id, best.key);
    }
    const items: Item[] = [];
    for (const { s } of supernets) {
      const inside = rows.filter((n) => owner.get(n.id) === s.key);
      if (inside.length === 0) continue;
      items.push({ kind: "super", key: s.key, subnet: s.subnet, overlayName: s.overlayName, count: inside.length });
      for (const n of inside) items.push({ kind: "row", network: n, nested: true });
    }
    for (const n of rows) if (!owner.has(n.id)) items.push({ kind: "row", network: n, nested: false });

    const advertised = advertisedNetworkIds(routes);
    const routeNamesById = new Map<string, string[]>();
    for (const r of overlayRoutes) {
      if (!r.network_id || !advertised.has(r.network_id)) continue;
      const list = routeNamesById.get(r.network_id) ?? [];
      if (!list.includes(r.overlay_name)) list.push(r.overlay_name);
      routeNamesById.set(r.network_id, list);
    }
    return { items, rows, routeNamesById, overlayIds: overlayNetworkIds(overlays ?? []) };
  }, [siteId, networks, overlayRoutes, overlays]);

  if (rows.length === 0) return null;
  const usages = rows.map((n) => usageById.get(n.id)).filter((u): u is NetworkUsage => u != null);
  const agg = aggregateUsage(usages);
  const full = rows.filter((n) => usageOf(usageById.get(n.id))?.full).map((n) => n.subnet);

  return (
    <SiteSection
      title="Networks"
      count={rows.length}
      hint={
        <>
          <span>
            <span className="font-mono tabular-nums">{agg.allocated.toLocaleString()}/{agg.usable.toLocaleString()}</span> used · {agg.percent}%
            {full.length > 0 && <span className="text-danger"> · <span className="font-mono">{full.join(", ")}</span> full</span>}
          </span>
          <OpenInLink to={`/networks?site=${siteId}`}>Open in Networks</OpenInLink>
        </>
      }
      footer={
        <>
          <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-[3px] bg-success" />allocated</span>
          <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-[3px] bg-secondary/40" />DHCP pool</span>
          <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-[3px] bg-content3" />free</span>
          <span className="ml-auto">sorted by address · bar turns amber at 85%, red when full</span>
        </>
      }
    >
      <div className={cn(GRID, "hidden border-t border-foreground/[0.06] bg-content2/60 py-1.5 pl-5 pr-5 text-[10px] uppercase tracking-[0.14em] text-default-400 @3xl:grid")}>
        <span>Subnet</span><span>Description</span><span>Utilization</span><span>Next free</span><span />
      </div>
      {items.map((it) =>
        it.kind === "super" ? (
          <div
            key={`super:${it.key}`}
            title={`Advertised by ${it.overlayName}. Not a network: matched by containment.`}
            className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-foreground/[0.05] bg-foreground/[0.02] px-4 py-1.5 text-xs text-default-400 sm:px-5"
          >
            <Route size={13} aria-hidden className="text-secondary" />
            <span className="font-mono tabular-nums text-default-500">{it.subnet}</span>
            <span>supernet · advertised on <span className="font-medium text-default-500">{it.overlayName}</span></span>
            <span>· {it.count} network{it.count === 1 ? "" : "s"} inside · matched by containment, not a Network row</span>
          </div>
        ) : (
          <Row
            key={it.network.id}
            network={it.network}
            usage={usageById.get(it.network.id)}
            nested={it.nested}
            routeNames={routeNamesById.get(it.network.id) ?? []}
            isOverlay={overlayIds.has(it.network.id)}
          />
        )
      )}
    </SiteSection>
  );
}
