import { Fragment, ReactNode, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeftRight, Waypoints } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";

import type {
  OverlayRouteState,
  Site,
  NetworkAppliance,
  SiteMesh,
  SiteOverview,
  SiteOverviewVpn,
} from "@/api/schemas";
import { HiddenEnd } from "@/components/common/HiddenEnd";
import { SubnetPlace } from "@/components/common/SubnetPlace";
import { listSiteVpns } from "@/api/endpoints/siteVpns";
import { listNetworks } from "@/api/endpoints/networks";
import { useSiteAccess } from "@/auth/siteAccess";
import { useTenant } from "@/auth/TenantContext";
import { KIND_LABEL } from "@/components/appliances/parts";
import { SiteVpnRowActions } from "@/components/sites/SiteVpnRowActions";
import { SiteVpnAddRow } from "@/components/sites/SiteVpnAddRow";
import { MeshRowActions } from "@/components/sites/MeshRowActions";
import { MeshJoinModal } from "@/components/sites/MeshJoinModal";
import { SyncGlyph } from "@/components/hosts/parts/HostBits";
import { Chip } from "@/components/common/Chip";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { locale } from "@/i18n";
import { siteLabel } from "@/lib/siteEmoji";
import { Section, tableHead } from "@/components/common/Section";
import { addressContains } from "@/lib/publicAddresses";

export interface SiteLinksSectionProps {
  /** The site being viewed ("this side" of every link). */
  site: Site;
  /** Its overview row: `vpns` (already oriented, `local_ip` = this site)
   *  and `meshes` (this site's part of each mesh, state derived
   *  server-side). */
  overview: Pick<SiteOverview, "vpns" | "meshes">;
  /** Every site in scope, to name the peers. */
  sites: Site[];
  /** At a cloud site: names the provider's VPN gateway a tunnel ends on. */
  appliances?: NetworkAppliance[];
}

type Row =
  | { kind: "vpn"; key: string; vpn: SiteOverviewVpn }
  | { kind: "mesh"; key: string; mesh: SiteMesh };

const STATE_DOT: Record<OverlayRouteState, string> = {
  up: "bg-success",
  degraded: "bg-warning",
  down: "bg-danger",
};

const th = `text-left px-2.5 py-2 whitespace-nowrap bg-content2 border-b border-foreground/[0.06] ${tableHead}`;
const td = "px-2.5 py-2 align-top border-b border-foreground/[0.04] group-last:border-b-0";
const mono = "font-mono tabular-nums";

/**
 * §3.3 item 5 — links to other sites: every site-to-site VPN touching the
 * site and every mesh it is part of (#343), one row per mesh with its
 * routing peers, what it exposes and the peer sites. A mesh's up /
 * degraded / down comes from the overview, derived from the router
 * members, never stored; a mesh nobody reports on reads "state not
 * tracked". The VPN add / swap / delete actions are `SiteVpnAddRow` /
 * `SiteVpnRowActions`; a manual mesh is joined, edited and left through
 * `MeshJoinModal` / `MeshRowActions`. A mesh an integration mirrors
 * (`external_source`) is read-only here: `SyncGlyph`, no actions.
 *
 * The Kind and State columns (and the phone card's kind line and State
 * field), "state not tracked" on the VPN rows and the "state derived,
 * never stored" hint exist only next to a mesh row. VPNs alone read Peer
 * site · Name · Addresses.
 *
 * Omitted when there is nothing to show and nothing the viewer may add.
 */
export function SiteLinksSection({ site, overview, sites, appliances }: SiteLinksSectionProps) {
  const { t } = useTranslation(["sites", "common"]);
  const { canWrite } = useTenant();
  const { limited } = useSiteAccess();
  const siteId = site.id;
  const [joinOpen, setJoinOpen] = useState(false);
  // The stored records: swap needs both raw ends, the overview only has
  // the oriented pair.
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
    return (id: string | null) => (id ? m.get(id) : undefined);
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
    const meshes = [...overview.meshes]
      .sort((a, b) => cmp(a.name, b.name))
      .map((mesh): Row => ({ kind: "mesh", key: `m:${mesh.overlay_id}`, mesh }));
    return [...vpns, ...meshes];
  }, [overview, nameOf]);

  const peerCount = useMemo(() => {
    const ids = new Set<string>();
    // Each hidden one counts for itself: whether two are the same isn't said.
    for (const v of overview.vpns) ids.add(v.peer_site_id ?? v.id);
    for (const m of overview.meshes) for (const id of m.peer_site_ids) ids.add(id);
    return ids.size;
  }, [overview]);

  if (rows.length === 0 && !canWrite) return null;
  const hasMeshes = overview.meshes.length > 0;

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
    if (row.kind === "vpn")
      return row.vpn.peer_site_id ? peerLink(row.vpn.peer_site_id) : <HiddenEnd>{t("links.anotherSite")}</HiddenEnd>;
    const ids = [...row.mesh.peer_site_ids].sort((a, b) =>
      (nameOf(a) ?? "").localeCompare(nameOf(b) ?? "", locale(), { numeric: true })
    );
    // Whether there are others isn't said to somebody kept to some sites.
    if (ids.length === 0) return <span className="text-default-400">{limited ? "—" : t("links.noOtherSite")}</span>;
    return ids.map((id, i) => (
      <Fragment key={id}>
        {i > 0 && <span className="text-default-400">, </span>}
        {peerLink(id)}
      </Fragment>
    ));
  };
  // Matched at read time, on the gateway's public address (#717).
  const gatewayOf = (vpn: SiteOverviewVpn) =>
    appliances?.find((a) => a.kind === "vpngw" && a.site_id === siteId && a.public_addresses?.some((x) => addressContains(x, vpn.local_ip)));
  const actionsOf = (row: Row) => {
    if (row.kind === "vpn") return <SiteVpnRowActions vpnId={row.vpn.id} vpn={recordById.get(row.vpn.id)} />;
    // An integration's mesh is its own (M7): nothing to edit here.
    if (!canWrite || row.mesh.external_source) return null;
    return <MeshRowActions site={site} mesh={row.mesh} />;
  };

  return (
    <Section
      title={t("links.title")}
      className="mb-[18px]"
      right={
        rows.length > 0 ? (
          <span className="flex items-center gap-3">
            <span>
              <Trans t={t} i18nKey="links.peerSites" count={peerCount} components={{ mono: <span className={mono} /> }} />
              {hasMeshes && <span className="hidden sm:inline">{t("links.stateDerived")}</span>}
            </span>
            <span className={mono}>{rows.length}</span>
          </span>
        ) : undefined
      }
    >
      <div className="@container space-y-3">
        {rows.length === 0 ? (
          <p className="text-xs text-default-400">{t("links.noLinks")}</p>
        ) : (
          <>
            <div className="hidden @2xl:block overflow-x-auto rounded-2xl border border-foreground/[0.06] bg-content1">
              <table className="w-full border-separate border-spacing-0 text-xs">
                <thead>
                  <tr>
                    {hasMeshes && <th className={th}>{t("links.columns.kind")}</th>}
                    <th className={th}>{t("vpn.peerSite")}</th>
                    <th className={th}>{t("common:fields.name")}</th>
                    <th className={th}>{hasMeshes ? t("links.columns.addressesMeshes") : t("links.columns.addresses")}</th>
                    {hasMeshes && <th className={th}>{t("links.columns.state")}</th>}
                    <th className={th}><span className="sr-only">{t("links.columns.actions")}</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.key} className="group">
                      {hasMeshes && <td className={cn(td, "whitespace-nowrap")}><KindCell row={row} /></td>}
                      <td className={td}>{peersOf(row)}</td>
                      <td className={cn(td, "whitespace-nowrap")}><NameCell row={row} /></td>
                      <td className={td}>{row.kind === "vpn" ? <VpnAddresses vpn={row.vpn} gateway={gatewayOf(row.vpn)} /> : <MeshDetails mesh={row.mesh} />}</td>
                      {hasMeshes && <td className={cn(td, "whitespace-nowrap")}><StateCell row={row} /></td>}
                      <td className={cn(td, "text-right w-0")}>{actionsOf(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <ul className="@2xl:hidden flex flex-col gap-2">
              {rows.map((row) => (
                <li key={row.key} className="rounded-xl border border-foreground/[0.06] bg-content1 px-3 py-2.5 text-xs">
                  {hasMeshes ? (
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
                    {row.kind === "vpn" ? (
                      <>
                        <Field label={t("links.columns.thisPeer")}><VpnAddresses vpn={row.vpn} gateway={gatewayOf(row.vpn)} /></Field>
                        {row.vpn.name && <Field label={t("common:fields.name")}><NameCell row={row} /></Field>}
                      </>
                    ) : (
                      <>
                        <Field label={t("common:fields.name")}><NameCell row={row} /></Field>
                        <Field label={t("mesh.routersLabel")}><MeshRouters mesh={row.mesh} /></Field>
                        <Field label={t("mesh.exposedLabel")}><MeshEntries mesh={row.mesh} /></Field>
                      </>
                    )}
                    {hasMeshes && <Field label={t("links.columns.state")}><StateCell row={row} /></Field>}
                  </dl>
                </li>
              ))}
            </ul>
          </>
        )}

        <SiteVpnAddRow siteId={siteId} />
        {canWrite && (
          <div>
            <Button size="sm" variant="ghost" className="text-link" startContent={<Waypoints size={14} />} onPress={() => setJoinOpen(true)}>
              {t("links.join")}
            </Button>
          </div>
        )}
      </div>

      {canWrite && <MeshJoinModal site={site} isOpen={joinOpen} onClose={() => setJoinOpen(false)} />}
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
      {t("links.kind.mesh")}
    </span>
  );
}

function NameCell({ row }: { row: Row }) {
  if (row.kind === "mesh") {
    const { mesh } = row;
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <span className={cn(mono, "text-foreground")}>{mesh.name}</span>
        {mesh.external_source && <SyncGlyph source={mesh.external_source} />}
        {/* Display only: the provider is a free string, nothing branches on it. */}
        <Chip tone="muted">{mesh.provider}</Chip>
      </span>
    );
  }
  return row.vpn.name ? (
    <span className={cn(mono, "text-foreground")}>{row.vpn.name}</span>
  ) : (
    <span className="text-default-400">—</span>
  );
}

function VpnAddresses({ vpn, gateway }: { vpn: SiteOverviewVpn; gateway?: NetworkAppliance }) {
  const { t } = useTranslation("sites");
  return (
    <span className={cn(mono, "text-foreground")}>
      {vpn.local_ip} <span className="text-default-400">↔</span>{" "}
      {vpn.peer_ip ?? <span className="font-sans text-default-500">{t("links.hiddenAddress")}</span>}
      {gateway && (
        <Link to={`/appliances/${gateway.id}`} className="block text-link hover:underline underline-offset-2">
          {gateway.name} <span className="font-sans text-default-400">· {KIND_LABEL.vpngw}</span>
        </Link>
      )}
    </span>
  );
}

/** The table's one cell for a mesh: its routers, then what it exposes. */
function MeshDetails({ mesh }: { mesh: SiteMesh }) {
  return (
    <div className="flex flex-col gap-1.5">
      <MeshRouters mesh={mesh} />
      <MeshEntries mesh={mesh} />
    </div>
  );
}

/** `hostname · wt0 · 100.64.0.1`, each linking to the host, under a count
 *  ("2 routers": a second one is the redundancy). */
export function MeshRouters({ mesh }: { mesh: Pick<SiteMesh, "routers"> }) {
  const { t } = useTranslation("sites");
  if (mesh.routers.length === 0) return <span className="text-default-400">{t("mesh.noRouter")}</span>;
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-default-400">{t("mesh.routers", { count: mesh.routers.length })}</span>
      {mesh.routers.map((r) => (
        <Link
          key={r.member_id}
          // A host, or the appliance running the VPN server (#401).
          to={r.appliance_id ? `/appliances/${r.appliance_id}` : `/hosts/${r.host_id}`}
          className={cn(mono, "text-link hover:underline underline-offset-2 break-all")}
        >
          {[r.hostname, r.interface_label, r.ip].filter(Boolean).join(" · ")}
        </Link>
      ))}
    </div>
  );
}

/** `name · cidr, cidr` (a missing name shows the CIDRs alone); a CIDR that
 *  is exactly a site network (the entry's `network_ids`, matched to its
 *  subnet through the networks list) links to it. Anything else — a
 *  supernet, a host route — stays plain text. */
export function MeshEntries({ mesh }: { mesh: Pick<SiteMesh, "entries"> }) {
  const { t } = useTranslation("sites");
  // The Networks page's cache; the site page already loads it.
  const networksQ = useQuery({ queryKey: ["networks"], queryFn: listNetworks });
  const subnetOf = useMemo(() => new Map((networksQ.data ?? []).map((n) => [n.id, n.subnet])), [networksQ.data]);
  if (mesh.entries.length === 0) return <span className="text-default-400">{t("mesh.nothingExposed")}</span>;
  return (
    <div className="flex flex-col gap-0.5">
      {mesh.entries.map((e) => (
        <span key={`${e.name ?? ""}:${e.subnets.join(",")}`} className={cn(mono, "text-foreground")}>
          {e.name && (
            <>
              {e.name} <span className="text-default-400">·</span>{" "}
            </>
          )}
          {e.subnets.map((s, i) => {
            const id = e.network_ids.find((nid) => subnetOf.get(nid) === s);
            return (
              <Fragment key={s}>
                {i > 0 && <span className="text-default-400">, </span>}
                {id ? (
                  <Link to={`/networks/${id}`} className="text-link hover:underline underline-offset-2">
                    {s}
                    <SubnetPlace id={id} />
                  </Link>
                ) : (
                  s
                )}
              </Fragment>
            );
          })}
        </span>
      ))}
    </div>
  );
}

function StateCell({ row }: { row: Row }) {
  const { t } = useTranslation("sites");
  const untracked = (title?: string) => (
    <span className="inline-flex items-center gap-1.5 text-default-400" title={title}>
      <span aria-hidden className="size-2 rounded-full border border-default-400" />
      {t("links.notTracked")}
    </span>
  );
  if (row.kind === "vpn") return untracked(t("links.vpnNoState"));
  const state = row.mesh.state;
  // Null (#343 M5): none of the mesh's routers here reports.
  if (state === null) return untracked();
  const redundant = row.mesh.entries.length > 0 && row.mesh.entries.every((e) => e.redundant);
  return (
    <span className="inline-flex items-center gap-1.5 text-foreground" title={t("links.stateTitle")}>
      <span aria-hidden className={cn("size-2 rounded-full", STATE_DOT[state])} />
      {t(`links.state.${state}`)}
      {redundant && (
        <span className="rounded-full border border-foreground/[0.10] px-1.5 py-px text-[10px] text-default-500">{t("links.redundant")}</span>
      )}
    </span>
  );
}
