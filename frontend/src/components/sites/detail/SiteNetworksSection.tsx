import { useMemo } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, Route } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { SubnetPlace } from "@/components/common/SubnetPlace";
import type { CloudSubnet, Network, NetworkUsage, Overlay, SiteOverviewOverlayRoute } from "@/api/schemas";
import { advertisedNetworkIds, deriveSupernets, overlayNetworkIds, supernetOwners, type RouteLike } from "@/lib/overlaySupernets";
import { parseSubnet } from "@/lib/subnet";
import { aggregateUsage, isFull, usedOf, utilizationPercent, utilizationTone } from "@/lib/utilization";
import { cn } from "@/lib/utils";
import { locale } from "@/i18n";
import { OpenInLink, RetryNote } from "./parts";
import { Section, tableHead } from "@/components/common/Section";

export interface SiteNetworksSectionProps {
  siteId: string;
  /** Every network in scope (`["networks"]`); filtered to the site here. */
  networks: Network[];
  /** `["networks","usage"]` keyed by network id. A missing row shows "—". */
  usageById: Map<string, NetworkUsage>;
  /** `overview.overlay_routes`: supernet headers and exact-route chips. */
  overlayRoutes: SiteOverviewOverlayRoute[];
  /** `["overlays"]`, when loaded: marks a network that IS an overlay's
   *  address space with the "overlay" pill. */
  overlays?: Overlay[];
  /** A cloud site's `overview.subnets` (#717): adds the way out. */
  cloudSubnets?: CloudSubnet[];
  /** `["networks"]` or `["networks","usage"]` failed: said inline with a
   *  Retry, so the section never just vanishes (no networks) or silently
   *  shows "—" everywhere (no usage). */
  error?: { what: string; error: unknown; onRetry: () => void };
}

const TONE_FILL = { success: "bg-success", warning: "bg-warning", danger: "bg-danger" } as const;
const PILL = "inline-flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 text-[11px] leading-none";

/** Same numbers and anatomy as the Networks list row's bar: used (static +
 *  DHCP clients) in the utilization tone, the leases still available as a
 *  secondary tint. Fullness is the backend's `full` (#163). */
function usageOf(u: NetworkUsage | undefined) {
  if (!u) return null;
  const used = usedOf(u);
  const usable = u.usable;
  const allocW = usable > 0 ? Math.min(100, (used / usable) * 100) : 0;
  const poolW = usable > 0 ? Math.min(100 - allocW, (u.dhcp_free / usable) * 100) : 0;
  const full = isFull(u);
  const pct = utilizationPercent(u);
  const tone = full ? "danger" : utilizationTone(pct) === "success" ? "success" : "warning";
  return { used, usable, allocW, poolW, full, pct, tone } as const;
}

const GRID = "@3xl:grid @3xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_17.5rem_8rem_1rem] @3xl:items-center @3xl:gap-4";

const GRID_WAY = "@3xl:grid @3xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,11rem)_15rem_8rem_1rem] @3xl:items-center @3xl:gap-4";

/** Public through an Internet gateway, private through anything else. "Not
 *  recorded" is said as such, never as none. */
function WayOut({ cloud }: { cloud: CloudSubnet | undefined }) {
  const { t } = useTranslation("sites");
  const way = cloud?.way_out;
  const text = way
    ? t(way.kind === "igw" ? "cloudPage.public" : "cloudPage.private", { name: way.name })
    : cloud?.no_way_out
      ? t("cloudPage.noWayOut")
      : t("cloudPage.wayOutNotRecorded");
  return (
    <span className="flex min-w-0">
      <span className={cn(PILL, "max-w-full border-foreground/[0.1]", !way && "text-default-400")}>
        {way && <i aria-hidden className={cn("h-1.5 w-1.5 shrink-0 rounded-full", way.kind === "igw" ? "bg-success" : "bg-warning")} />}
        {cloud?.no_way_out && <i aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full border border-default-400" />}
        <span className="truncate">{text}</span>
      </span>
    </span>
  );
}

function Row({ network, usage, nested, routeNames, isOverlay, way }: {
  network: Network; usage?: NetworkUsage; nested: boolean; routeNames: string[]; isOverlay: boolean;
  way?: { cloud: CloudSubnet | undefined };
}) {
  const { t } = useTranslation("sites");
  const x = usageOf(usage);
  return (
    <Link
      to={`/networks/${network.id}`}
      className={cn(
        way ? GRID_WAY : GRID,
        "group relative flex flex-col gap-1 border-t border-foreground/[0.06] py-2 text-[12.5px] first:border-t-0 @3xl:first:border-t",
        "rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/50",
        nested && "pl-5 before:absolute before:bottom-0 before:left-2 before:top-0 before:border-l before:border-foreground/[0.12]"
      )}
    >
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="font-mono text-[13px] font-medium tabular-nums transition-colors group-hover:text-link">
          {network.subnet}
          <SubnetPlace id={network.id} siteShown />
        </span>
        {network.vlan != null && (
          <span className={cn(PILL, "border-foreground/[0.1] font-mono tabular-nums text-default-400")}>{t("networks.vlan", { vlan: network.vlan })}</span>
        )}
        {isOverlay && <span className={cn(PILL, "border-secondary/40 text-secondary")}>{t("networks.overlayPill")}</span>}
        {/* Same tones as the Networks list row: overlay = secondary, advertised = accent. */}
        {routeNames.map((name) => (
          <span key={name} className={cn(PILL, "border-primary/40 text-primary")} title={t("networks.advertisedTitle", { name })}>
            <Route size={10} aria-hidden />
            {t("networks.advertised", { name })}
          </span>
        ))}
        {x?.full && <span className={cn(PILL, "border-danger/40 bg-danger/10 text-danger")}>{t("networks.full")}</span>}
      </span>
      {/* No description: no line (the grid keeps its empty cell). */}
      {network.description ? (
        <span className="min-w-0 truncate text-default-500">{network.description}</span>
      ) : (
        <span aria-hidden className="hidden @3xl:block" />
      )}
      {way && <WayOut cloud={way.cloud} />}
      {/* Count and percentage stay together at the end of the bar, on a
          phone as in the column. */}
      <span className="flex items-center gap-2.5">
        <span aria-hidden className="flex h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-content3">
          {x && <span className={cn("h-full", TONE_FILL[x.tone])} style={{ width: `${x.allocW}%` }} />}
          {x && x.poolW > 0 && <span className="h-full bg-secondary/40" style={{ width: `${x.poolW}%` }} />}
        </span>
        <span className="flex shrink-0 items-baseline gap-1.5 @3xl:gap-2.5">
          <span className="font-mono text-xs tabular-nums text-default-500 @3xl:min-w-[4.5rem]">
            {x ? `${x.used.toLocaleString(locale())}/${x.usable.toLocaleString(locale())}` : "—"}
          </span>
          {x && <span className="font-mono text-[11px] tabular-nums text-default-400 @3xl:w-9 @3xl:text-right">{x.pct}%</span>}
        </span>
      </span>
      <span className="font-mono tabular-nums">
        <span className="mr-1.5 font-sans text-[11px] text-default-400 @3xl:hidden">{t("networks.nextFreeShort")}</span>
        {!usage ? (
          <span className="text-default-400">—</span>
        ) : usage.next_ip ? (
          usage.next_ip
        ) : isFull(usage) ? (
          <span className="font-sans text-danger">{t("networks.none")}</span>
        ) : (
          <span
            className="font-sans text-default-400"
            title={t("networks.dhcpOnlyTitle", { count: usage.dhcp_free, n: usage.dhcp_free.toLocaleString(locale()) })}
          >
            {t("networks.dhcpOnly")}
          </span>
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
 * A supernet's group sits where its first network falls in that order, so
 * groups and loose rows interleave by address. Omitted when the site has no
 * networks, unless a read failed.
 */
export function SiteNetworksSection({ siteId, networks, usageById, overlayRoutes, overlays, cloudSubnets, error }: SiteNetworksSectionProps) {
  const { t } = useTranslation(["sites", "common"]);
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
      .map((s) => ({ s, p: parseSubnet(s.subnet) }))
      .sort((a, b) => (a.p?.startInt ?? 0) - (b.p?.startInt ?? 0) || (a.p?.prefix ?? 0) - (b.p?.prefix ?? 0));

    // Nested supernets list the inner networks twice: each goes under the
    // most specific one, as in the Networks list pane.
    const owner = supernetOwners(rows, supernets.map(({ s }) => s));
    const superByKey = new Map(supernets.map(({ s }) => [s.key, s]));
    // Walk the rows in address order; a supernet's whole group is emitted
    // at its first network, a loose row where it falls.
    const items: Item[] = [];
    const emitted = new Set<string>();
    for (const n of rows) {
      const key = owner.get(n.id);
      if (key == null) {
        items.push({ kind: "row", network: n, nested: false });
        continue;
      }
      if (emitted.has(key)) continue;
      emitted.add(key);
      const s = superByKey.get(key)!;
      const inside = rows.filter((r) => owner.get(r.id) === key);
      items.push({ kind: "super", key, subnet: s.subnet, overlayName: s.overlayName, count: inside.length });
      for (const r of inside) items.push({ kind: "row", network: r, nested: true });
    }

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

  const errorNote = error && (
    <RetryNote
      error={error.error}
      onRetry={error.onRetry}
      className="mb-2 text-xs text-default-500"
    >
      <span className="text-danger">{t("networks.loadError", { what: error.what })}</span>
    </RetryNote>
  );
  const title = cloudSubnets ? t("cloudPage.subnets") : t("common:entities.networks");
  if (rows.length === 0) return error ? <Section title={title} className="mb-[18px]">{errorNote}</Section> : null;
  const usages = rows.map((n) => usageById.get(n.id)).filter((u): u is NetworkUsage => u != null);
  const agg = aggregateUsage(usages);
  const full = rows.filter((n) => usageOf(usageById.get(n.id))?.full).map((n) => n.subnet);

  return (
    <Section
      title={title}
      className="@container mb-[18px]"
      right={
        <span className="flex items-center gap-3">
          <span className="max-sm:hidden">
            <Trans
              t={t}
              i18nKey="networks.usedSummary"
              values={{ used: agg.used.toLocaleString(locale()), usable: agg.usable.toLocaleString(locale()), pct: agg.percent }}
              components={{ mono: <span className="font-mono tabular-nums" /> }}
            />
            {full.length > 0 && (
              <span className="text-danger">
                <Trans
                  t={t}
                  i18nKey="networks.fullSummary"
                  values={{ subnets: full.join(", ") }}
                  components={{ mono: <span className="font-mono" /> }}
                />
              </span>
            )}
          </span>
          <OpenInLink to={`/networks?site=${siteId}`}>{t("networks.openNetworks")}</OpenInLink>
          <span className="font-mono tabular-nums">{rows.length}</span>
        </span>
      }
    >
      {errorNote}
      <div className={cn(cloudSubnets ? GRID_WAY : GRID, tableHead, "hidden pb-1.5 @3xl:grid")}>
        <span>{t("common:fields.subnet")}</span>
        <span>{t("common:fields.description")}</span>
        {cloudSubnets && <span>{t("cloudPage.wayOut")}</span>}
        <span>{t("networks.columns.utilization")}</span>
        <span>{t("networks.columns.nextFree")}</span>
        <span />
      </div>
      <div>
        {items.map((it) =>
          it.kind === "super" ? (
            <div
              key={`super:${it.key}`}
              title={t("networks.supernetTitle", { name: it.overlayName })}
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-foreground/[0.06] py-1.5 text-xs text-default-400 first:border-t-0 @3xl:first:border-t"
            >
              <Route size={13} aria-hidden className="text-secondary" />
              <span className="font-mono tabular-nums text-default-500">{it.subnet}</span>
              <span>
                <Trans
                  t={t}
                  i18nKey="networks.supernet"
                  values={{ name: it.overlayName }}
                  components={{ b: <span className="font-medium text-default-500" /> }}
                />
              </span>
              <span>{t("networks.supernetInside", { networks: t("common:counts.networks", { count: it.count }) })}</span>
            </div>
          ) : (
            <Row
              key={it.network.id}
              network={it.network}
              usage={usageById.get(it.network.id)}
              nested={it.nested}
              routeNames={routeNamesById.get(it.network.id) ?? []}
              isOverlay={overlayIds.has(it.network.id)}
              way={cloudSubnets && { cloud: cloudSubnets.find((c) => c.id === it.network.id) }}
            />
          )
        )}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-foreground/[0.06] pt-3 text-[11px] text-default-400">
        <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-[3px] bg-success" />{t("networks.legend.used")}</span>
        <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-[3px] bg-secondary/40" />{t("networks.legend.dhcpFree")}</span>
        <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-[3px] bg-content3" />{t("networks.legend.free")}</span>
        {/* Flush left once the legend wraps; pushed right only when it fits. */}
        <span className="@3xl:ml-auto">{t("networks.legend.note")}</span>
      </div>
    </Section>
  );
}
