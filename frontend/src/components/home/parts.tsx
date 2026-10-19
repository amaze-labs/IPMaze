/**
 * The Home's sections (#239), below the map: counters, address space by
 * network, the sites table and hosts by role. Every number is read off an
 * existing read model; nothing is coloured by health.
 */
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, Tag, type LucideIcon } from "lucide-react";

import { HOST_ROLES, type HostOverview, type HostRole, type Network, type NetworkUsage, type Site, type SiteOverview } from "@/api/schemas";
import { Section, card, tableHead } from "@/components/common/Section";
import { LinkLine, Space, subscriptionText } from "@/components/sites/SiteCard";
import { ROLE_META } from "@/lib/hostRoles";
import { linkLine } from "@/lib/siteFormat";
import { cn, plural } from "@/lib/utils";

/** A query that failed, said in place. */
export function Failed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-xs text-default-400">
      <span>Couldn&apos;t load {what}.</span>
      <button type="button" onClick={onRetry} className="text-link hover:underline">
        Retry
      </button>
    </p>
  );
}

// ---- 1. Counters ------------------------------------------------------------

export interface Counter {
  to: string;
  label: string;
  icon: LucideIcon;
  /** null = its query failed. */
  value: number | null;
  line: ReactNode;
}

export function Counters({ items }: { items: Counter[] }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {items.map(({ to, label, icon: Icon, value, line }) => (
        <Link
          key={to}
          to={to}
          className={cn(
            card,
            "group relative flex min-w-0 flex-col px-4 py-3.5 transition-colors",
            "hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          )}
        >
          <span className="flex items-center gap-1.5 text-xs font-medium text-default-500">
            <Icon size={13} aria-hidden />
            {label}
          </span>
          <ArrowUpRight
            size={14}
            aria-hidden
            className="absolute right-3 top-3 text-default-400 transition-colors group-hover:text-foreground"
          />
          <span className="mt-1.5 font-mono text-2xl font-semibold tabular-nums">
            {value == null ? "—" : value.toLocaleString()}
          </span>
          <span className="mt-0.5 truncate text-[11.5px] text-default-400">{value == null ? "not loaded" : line}</span>
        </Link>
      ))}
    </div>
  );
}

// ---- 3. Address space -------------------------------------------------------

const byVlan = (a: Network, b: Network) =>
  (a.vlan ?? Infinity) - (b.vlan ?? Infinity) || a.subnet.localeCompare(b.subnet, undefined, { numeric: true });

const SEGMENTS = [
  { key: "static", label: "static", fill: "bg-success" },
  { key: "leased", label: "DHCP clients", fill: "bg-secondary" },
  { key: "pool", label: "DHCP pool left", fill: "bg-secondary/35" },
  { key: "free", label: "free", fill: "bg-content3" },
] as const;

/** One network as a column, the whole subnet stacked bottom-up. The parts
 *  are the backend's (`used + free + dhcp_free == usable`): static is `used`
 *  minus the DHCP clients' leases. */
function Column({ net, u }: { net: Network; u?: NetworkUsage }) {
  const tag = net.vlan != null ? String(net.vlan) : net.subnet;
  const parts = u && u.usable > 0
    ? [
        { fill: SEGMENTS[0].fill, n: u.used - u.dhcp_leased },
        { fill: SEGMENTS[1].fill, n: u.dhcp_leased },
        { fill: SEGMENTS[2].fill, n: u.dhcp_free },
      ]
    : [];
  const title =
    [net.description, net.subnet, net.vlan != null ? `VLAN ${net.vlan}` : null].filter(Boolean).join(" · ") +
    (u
      ? ` — ${u.used - u.dhcp_leased} static, ${u.dhcp_leased} DHCP clients, ${u.dhcp_free} leases free, ${u.free} free of ${u.usable}`
      : "");
  return (
    <Link
      to={`/networks/${net.id}`}
      title={title}
      aria-label={title}
      className="group flex min-w-[6px] max-w-[72px] flex-1 flex-col items-stretch gap-1 focus-visible:outline-none"
    >
      <span className="flex h-28 flex-col-reverse overflow-hidden rounded-md bg-content3 ring-primary/60 transition-[box-shadow] group-hover:ring-1 group-focus-visible:ring-2 sm:h-40">
        {parts.map((p, i) =>
          p.n > 0 ? (
            <span key={i} className={p.fill} style={{ height: `max(2px, ${(p.n / u!.usable) * 100}%)` }} />
          ) : null
        )}
      </span>
      <span className="truncate text-center font-mono text-[9px] tabular-nums text-default-400 sm:text-[10.5px]">{tag}</span>
    </Link>
  );
}

export function AddressSpace({
  sites,
  networks,
  usage,
}: {
  sites: Site[];
  networks: Network[];
  usage: Map<string, NetworkUsage>;
}) {
  const groups = sites.map((s) => ({ site: s, nets: networks.filter((n) => n.site_id === s.id).sort(byVlan) }));
  const rows = [...usage.values()];
  const free = rows.reduce((t, u) => t + u.free, 0);
  const leases = rows.reduce((t, u) => t + u.dhcp_free, 0);
  const noStatic = rows.filter((u) => u.next_ip == null && !u.full).length;
  return (
    <Section title="Address space">
      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_190px]">
        <div className="min-w-0">
          <div className="flex gap-4 sm:gap-6">
            {groups.map(({ site, nets }) => (
              <div key={site.id} className="min-w-0" style={{ flex: `${Math.max(1, nets.length)} 1 0` }}>
                <div className="flex gap-1 sm:gap-1.5">
                  {nets.length === 0 ? (
                    <span className="flex h-28 items-center text-xs text-default-400 sm:h-40">No networks</span>
                  ) : (
                    nets.map((n) => <Column key={n.id} net={n} u={usage.get(n.id)} />)
                  )}
                </div>
                <Link
                  to={`/sites/${site.id}`}
                  className="mt-2 block truncate border-t border-foreground/[0.08] pt-1.5 text-xs font-medium hover:underline"
                >
                  {site.icon_emoji && <span aria-hidden className="mr-1">{site.icon_emoji}</span>}
                  {site.name}
                </Link>
              </div>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-default-500">
            {SEGMENTS.map((s) => (
              <span key={s.key} className="flex items-center gap-1.5">
                <span aria-hidden className={cn("h-2.5 w-2.5 rounded-sm", s.fill, s.key === "free" && "ring-1 ring-foreground/10")} />
                {s.label}
              </span>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 content-start gap-4 border-foreground/[0.08] max-md:border-t max-md:pt-4 md:grid-cols-1 md:border-l md:pl-5">
          <div>
            <p className="font-mono text-2xl font-semibold tabular-nums">{free.toLocaleString()}</p>
            <p className="text-xs text-default-400">static addresses free</p>
          </div>
          <div>
            <p className="font-mono text-2xl font-semibold tabular-nums">{leases.toLocaleString()}</p>
            <p className="text-xs text-default-400">DHCP leases free</p>
          </div>
          {noStatic > 0 && (
            <p className="col-span-2 text-xs text-default-500 md:col-span-1">
              {plural(noStatic, "network")} {noStatic === 1 ? "has" : "have"} no static address left outside the DHCP pool
            </p>
          )}
        </div>
      </div>
    </Section>
  );
}

// ---- 4. Sites table -----------------------------------------------------------

const COLS_LINK = "md:grid-cols-[minmax(130px,1fr)_minmax(150px,1.2fr)_minmax(150px,1.2fr)_90px_120px_56px]";
const COLS = "md:grid-cols-[minmax(130px,1fr)_minmax(180px,1.6fr)_90px_120px_56px]";

function Cell({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <span className={cn(tableHead, "mb-0.5 block md:hidden")}>{label}</span>
      <div className="flex min-w-0 items-center gap-2 font-mono text-xs tabular-nums">{children}</div>
    </div>
  );
}

export function SitesTable({ sites, overview }: { sites: Site[]; overview: Map<string, SiteOverview> | null }) {
  // The link column only when some site has a speedtest or a subscription (#190).
  const withLink = sites.some((s) => s.latest_speedtest || s.download_mbps != null || s.upload_mbps != null);
  const cols = withLink ? COLS_LINK : COLS;
  const heads = ["Site", ...(withLink ? ["Link"] : []), "Address space", "Hosts", "Appliances", "Tunnels"];
  return (
    <Section title="Sites" right={sites.length}>
      <div className={cn("hidden gap-x-4 pb-2 md:grid", cols)}>
        {heads.map((h) => (
          <span key={h} className={tableHead}>
            {h}
          </span>
        ))}
      </div>
      <div className="flex flex-col gap-2.5 md:gap-0">
        {sites.map((s) => {
          const o = overview?.get(s.id);
          const line = linkLine(s);
          const sub = line ? null : subscriptionText(s);
          const tunnels = o ? o.vpns.length + new Set(o.overlay_routes.flatMap((r) => r.peer_site_ids)).size : null;
          const appliances = o ? o.appliances.router + o.appliances.switch + o.appliances.ap : null;
          return (
            <div
              key={s.id}
              className={cn(
                "grid grid-cols-2 items-center gap-x-4 gap-y-2.5 rounded-2xl border border-foreground/[0.08] p-3",
                "md:rounded-none md:border-0 md:border-t md:px-0 md:py-2.5",
                cols
              )}
            >
              <Link
                to={`/sites/${s.id}`}
                className="col-span-2 min-w-0 truncate text-sm font-semibold hover:underline md:col-span-1"
              >
                {s.icon_emoji && <span aria-hidden className="mr-1.5">{s.icon_emoji}</span>}
                {s.name}
              </Link>
              {withLink && (
                <Cell label="Link" className="col-span-2 md:col-span-1">
                  {line ? (
                    <LinkLine line={line} />
                  ) : (
                    <span className="truncate font-sans text-default-400">{sub ?? "—"}</span>
                  )}
                </Cell>
              )}
              <Cell label="Address space" className="col-span-2 md:col-span-1">
                <Space o={o} compact />
              </Cell>
              <Cell label="Hosts">{o ? `${o.hosts} · ${o.virtual} VM` : "—"}</Cell>
              <Cell label="Appliances">
                {o ? `${appliances} · ${o.appliances.switch} sw · ${o.appliances.ap} AP` : "—"}
              </Cell>
              <Cell label="Tunnels">{tunnels == null ? "—" : `⇆ ${tunnels}`}</Cell>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

// ---- 5. Hosts by role ---------------------------------------------------------

type RoleKey = HostRole | "unset";
const ORDER: RoleKey[] = [...HOST_ROLES, "unset"];
const roleLabel = (r: RoleKey) => (r === "unset" ? "Not set" : ROLE_META[r].label);
const RoleIcon = ({ r }: { r: RoleKey }) => {
  const Icon = r === "unset" ? Tag : ROLE_META[r].icon;
  return <Icon size={13} aria-hidden className="text-default-400" />;
};

/** Hosts by role, one bar per site — drawn only once some host has a role. */
export function RolesBars({ sites, hosts }: { sites: Site[]; hosts: HostOverview[] }) {
  const count = (list: HostOverview[]) => {
    const m = new Map<RoleKey, number>();
    for (const h of list) m.set(h.role ?? "unset", (m.get(h.role ?? "unset") ?? 0) + 1);
    return m;
  };
  const rows = sites
    .map((s) => {
      const here = hosts.filter((h) => h.site_id === s.id);
      return { site: s, total: here.length, counts: count(here) };
    })
    .filter((r) => r.total > 0);
  const totals = count(hosts.filter((h) => rows.some((r) => r.site.id === h.site_id)));
  return (
    <Section title="What's on the network" right="hosts by role">
      <div className="flex flex-col gap-2.5">
        {rows.map(({ site, total, counts }) => (
          <div key={site.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[150px_minmax(0,1fr)_auto]">
            <Link to={`/hosts?site=${site.id}`} className="truncate text-xs font-medium hover:underline max-sm:col-span-2">
              {site.icon_emoji && <span aria-hidden className="mr-1">{site.icon_emoji}</span>}
              {site.name}
            </Link>
            <div className="flex h-3.5 gap-px overflow-hidden rounded-full">
              {ORDER.filter((r) => counts.get(r)).map((r) => (
                <span
                  key={r}
                  title={`${roleLabel(r)} · ${counts.get(r)}`}
                  className={cn("h-full", r === "unset" && "rounded-r-full border border-dashed border-default-400")}
                  style={{
                    flexGrow: counts.get(r),
                    background: r === "unset" ? undefined : `var(--role-${r})`,
                  }}
                />
              ))}
            </div>
            <span className="font-mono text-xs tabular-nums text-default-500">{total}</span>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
        {ORDER.filter((r) => totals.get(r)).map((r) => (
          <span key={r} className="flex items-center gap-1.5">
            <span
              aria-hidden
              className={cn("h-2.5 w-2.5 rounded-sm", r === "unset" && "border border-dashed border-default-400")}
              style={{ background: r === "unset" ? undefined : `var(--role-${r})` }}
            />
            <RoleIcon r={r} />
            {roleLabel(r)}
            <span className="font-mono tabular-nums text-default-400">{totals.get(r)}</span>
          </span>
        ))}
      </div>
    </Section>
  );
}
