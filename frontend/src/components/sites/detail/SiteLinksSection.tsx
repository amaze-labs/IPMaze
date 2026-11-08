import { Fragment, ReactNode, useMemo } from "react";
import { Link } from "react-router-dom";
import { ArrowLeftRight, Waypoints } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";

import type {
  OverlayRouteState,
  Site,
  SiteOverview,
  SiteOverviewOverlayRoute,
  SiteOverviewVpn,
} from "@/api/schemas";
import { listSiteVpns } from "@/api/endpoints/siteVpns";
import { useTenant } from "@/auth/TenantContext";
import { SiteVpnRowActions } from "@/components/sites/SiteVpnSection";
import { SiteVpnAddRow } from "@/components/sites/SiteVpnAddRow";
import { cn } from "@/lib/utils";
import { locale } from "@/i18n";
import { siteLabel } from "@/lib/siteEmoji";
import { Section, tableHead } from "@/components/common/Section";

export interface SiteLinksSectionProps {
  /** The site being viewed ("this side" of every link). */
  siteId: string;
  /** Its overview row: `vpns` (already oriented, `local_ip` = this site)
   *  and `overlay_routes` (state derived server-side). */
  overview: Pick<SiteOverview, "vpns" | "overlay_routes">;
  /** Every site in scope, to name the peers. */
  sites: Site[];
}

type Row =
  | { kind: "vpn"; key: string; vpn: SiteOverviewVpn }
  | { kind: "route"; key: string; route: SiteOverviewOverlayRoute };

const STATE_DOT: Record<OverlayRouteState, string> = {
  up: "bg-success",
  degraded: "bg-warning",
  down: "bg-danger",
};

const th = `text-left px-2.5 py-2 whitespace-nowrap bg-content2 border-b border-foreground/[0.06] ${tableHead}`;
const td = "px-2.5 py-2 align-middle border-b border-foreground/[0.04] group-last:border-b-0";
const mono = "font-mono tabular-nums";

/**
 * §3.3 item 5 — links to other sites: every site-to-site VPN touching the
 * site and every overlay route advertised here. A route's up / degraded /
 * down and `redundant` come from the overview, derived from the router
 * members, never stored. The VPN add / swap / delete actions are the ones
 * the site form had (`SiteVpnAddRow` / `SiteVpnRowActions`, same mutations).
 *
 * Overlay routes come only from an integration, so everything about them is
 * drawn only when the site has at least one (#190): the Kind and State
 * columns (and the phone card's kind line and State field), "state not
 * tracked" on the VPN rows (a VPN has no live state in IPMaze — only worth
 * saying next to a route that has one) and the "state derived, never
 * stored" hint. VPNs alone read Peer site · Name · Addresses.
 *
 * Omitted when there is nothing to show and nothing the viewer may add.
 */
export function SiteLinksSection({ siteId, overview, sites }: SiteLinksSectionProps) {
  const { t } = useTranslation(["sites", "common"]);
  const { canWrite } = useTenant();
  // The stored records: swap needs both raw ends, the overview only has
  // the oriented pair. Same key as the site form's list, so one cache.
  const recordsQuery = useQuery({
    queryKey: ["site-vpns", siteId],
    queryFn: () => listSiteVpns(siteId),
  });
  const recordById = useMemo(
    () => new Map((recordsQuery.data ?? []).map((v) => [v.id, v])),
    [recordsQuery.data]
  );
  const nameOf = useMemo(() => {
    const m = new Map(sites.map((s) => [s.id, s.name]));
    return (id: string) => m.get(id);
  }, [sites]);
  const labelOf = useMemo(() => {
    const m = new Map(sites.map((s) => [s.id, siteLabel(s)]));
    return (id: string) => m.get(id);
  }, [sites]);

  const rows = useMemo<Row[]>(() => {
    const cmp = (a: string, b: string) => a.localeCompare(b, locale(), { numeric: true });
    const vpns = [...overview.vpns]
      .sort((a, b) => cmp(nameOf(a.peer_site_id) ?? "", nameOf(b.peer_site_id) ?? ""))
      .map((vpn): Row => ({ kind: "vpn", key: `v:${vpn.id}`, vpn }));
    const routes = [...overview.overlay_routes]
      .sort((a, b) => cmp(a.overlay_name, b.overlay_name) || cmp(a.subnet, b.subnet))
      .map((route): Row => ({ kind: "route", key: `r:${route.overlay_id}:${route.subnet}`, route }));
    return [...vpns, ...routes];
  }, [overview, nameOf]);

  const peerCount = useMemo(() => {
    const ids = new Set<string>();
    for (const v of overview.vpns) ids.add(v.peer_site_id);
    for (const r of overview.overlay_routes) for (const id of r.peer_site_ids) ids.add(id);
    return ids.size;
  }, [overview]);

  if (rows.length === 0 && !canWrite) return null;
  const hasRoutes = overview.overlay_routes.length > 0;

  const peerLink = (id: string) => (
    <Link
      key={id}
      to={`/sites/${id}`}
      className="text-link hover:underline underline-offset-2 whitespace-nowrap"
    >
      {labelOf(id) ?? t("links.unknownSite")}
    </Link>
  );
  const peersOf = (row: Row): ReactNode => {
    if (row.kind === "vpn") return peerLink(row.vpn.peer_site_id);
    const ids = [...row.route.peer_site_ids].sort((a, b) =>
      (nameOf(a) ?? "").localeCompare(nameOf(b) ?? "", locale(), { numeric: true })
    );
    if (ids.length === 0) return <span className="text-default-400">{t("links.noOtherSite")}</span>;
    return ids.map((id, i) => (
      <Fragment key={id}>
        {i > 0 && <span className="text-default-400">, </span>}
        {peerLink(id)}
      </Fragment>
    ));
  };
  const actionsOf = (row: Row) =>
    row.kind === "vpn" ? <SiteVpnRowActions vpnId={row.vpn.id} vpn={recordById.get(row.vpn.id)} /> : null;

  return (
    <Section
      title={t("links.title")}
      className="mb-[18px]"
      right={
        rows.length > 0 ? (
          <span className="flex items-center gap-3">
            <span>
              <Trans t={t} i18nKey="links.peerSites" count={peerCount} components={{ mono: <span className={mono} /> }} />
              {hasRoutes && <span className="hidden sm:inline">{t("links.stateDerived")}</span>}
            </span>
            <span className={mono}>{rows.length}</span>
          </span>
        ) : undefined
      }
    >
      <div className="@container space-y-3">
        {rows.length === 0 ? (
          <p className="text-xs text-default-400">{t("links.noVpn")}</p>
        ) : (
          <>
            <div className="hidden @2xl:block overflow-x-auto rounded-2xl border border-foreground/[0.06] bg-content1">
              <table className="w-full border-separate border-spacing-0 text-xs">
                <thead>
                  <tr>
                    {hasRoutes && <th className={th}>{t("links.columns.kind")}</th>}
                    <th className={th}>{t("vpn.peerSite")}</th>
                    <th className={th}>{t("common:fields.name")}</th>
                    <th className={th}>{hasRoutes ? t("links.columns.addressesRoutes") : t("links.columns.addresses")}</th>
                    {hasRoutes && <th className={th}>{t("links.columns.state")}</th>}
                    <th className={th}><span className="sr-only">{t("links.columns.actions")}</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.key} className="group">
                      {hasRoutes && <td className={cn(td, "whitespace-nowrap")}><KindCell row={row} /></td>}
                      <td className={td}>{peersOf(row)}</td>
                      <td className={cn(td, "whitespace-nowrap")}><NameCell row={row} /></td>
                      <td className={td}><AddressCell row={row} /></td>
                      {hasRoutes && <td className={cn(td, "whitespace-nowrap")}><StateCell row={row} /></td>}
                      <td className={cn(td, "text-right w-0")}>{actionsOf(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <ul className="@2xl:hidden flex flex-col gap-2">
              {rows.map((row) => (
                <li key={row.key} className="rounded-xl border border-foreground/[0.06] bg-content1 px-3 py-2.5 text-xs">
                  {hasRoutes ? (
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <KindCell row={row} />
                      {actionsOf(row)}
                    </div>
                  ) : (
                    // VPNs only: no kind line, the actions sit on the peer row.
                    <div className="float-right -mt-1 ml-2">{actionsOf(row)}</div>
                  )}
                  <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5">
                    <Field label={t("vpn.peerSite")}>{peersOf(row)}</Field>
                    <Field label={row.kind === "vpn" ? t("links.columns.thisPeer") : t("links.columns.route")}><AddressCell row={row} /></Field>
                    {(row.kind === "route" || row.vpn.name) && <Field label={t("common:fields.name")}><NameCell row={row} /></Field>}
                    {hasRoutes && <Field label={t("links.columns.state")}><StateCell row={row} /></Field>}
                  </dl>
                </li>
              ))}
            </ul>
          </>
        )}

        <SiteVpnAddRow siteId={siteId} />
      </div>
    </Section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className={`pt-0.5 ${tableHead}`}>{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

function KindCell({ row }: { row: Row }) {
  const { t } = useTranslation("sites");
  if (row.kind === "vpn") {
    return (
      <span className="inline-flex items-center gap-1.5 text-foreground">
        <ArrowLeftRight size={12} className="text-default-400 shrink-0" />
        {t("links.kind.vpn")}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-foreground">
      <Waypoints size={12} className="text-default-400 shrink-0" />
      {t("links.kind.route")}
      {/* Display only: the provider is a free string, nothing branches on it. */}
      <span className="rounded-full border border-secondary/30 bg-secondary/10 px-1.5 py-px text-[10px] text-secondary">
        {row.route.provider}
      </span>
    </span>
  );
}

function NameCell({ row }: { row: Row }) {
  if (row.kind === "route") return <span className={cn(mono, "text-foreground")}>{row.route.overlay_name}</span>;
  return row.vpn.name ? (
    <span className={cn(mono, "text-foreground")}>{row.vpn.name}</span>
  ) : (
    <span className="text-default-400">—</span>
  );
}

function AddressCell({ row }: { row: Row }) {
  if (row.kind === "vpn") {
    return (
      <span className={cn(mono, "text-foreground")}>
        {row.vpn.local_ip} <span className="text-default-400">↔</span> {row.vpn.peer_ip}
      </span>
    );
  }
  const { subnet, network_id } = row.route;
  // A link only on an exact CIDR match; anything else (a supernet, a
  // subnet IPMaze does not model) stays plain text.
  return network_id ? (
    <Link to={`/networks/${network_id}`} className={cn(mono, "text-link hover:underline underline-offset-2")}>
      {subnet}
    </Link>
  ) : (
    <span className={cn(mono, "text-foreground")}>{subnet}</span>
  );
}

function StateCell({ row }: { row: Row }) {
  const { t } = useTranslation("sites");
  if (row.kind === "vpn") {
    return (
      <span className="inline-flex items-center gap-1.5 text-default-400" title={t("links.vpnNoState")}>
        <span aria-hidden className="size-2 rounded-full border border-default-400" />
        {t("links.notTracked")}
      </span>
    );
  }
  const state = row.route.state;
  // Null (#343 M5): none of the route set's routers reports.
  if (state === null) {
    return (
      <span className="inline-flex items-center gap-1.5 text-default-400">
        <span aria-hidden className="size-2 rounded-full border border-default-400" />
        {t("links.notTracked")}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-foreground" title={t("links.stateTitle")}>
      <span aria-hidden className={cn("size-2 rounded-full", STATE_DOT[state])} />
      {t(`links.state.${state}`)}
      {row.route.redundant && (
        <span className="rounded-full border border-foreground/[0.10] px-1.5 py-px text-[10px] text-default-500">{t("links.redundant")}</span>
      )}
    </span>
  );
}
