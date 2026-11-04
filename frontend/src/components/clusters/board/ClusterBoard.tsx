import type { CSSProperties } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

import type { HostOverview } from "@/api/schemas";
import { Chip } from "@/components/common/Chip";
import { card, eyebrow, section } from "@/components/common/Section";
import { KindIcon } from "@/components/hosts/parts/HostBits";
import { elsewhereLabel, placeGuests, scopeMembers, type ClusterFacts } from "@/lib/clusterBoard";
import i18n from "@/i18n";
import { clusterColor } from "@/lib/clusterColor";
import { cn } from "@/lib/utils";

export const firstIp = (h: HostOverview) => h.interfaces.find((i) => i.ip)?.ip ?? null;

export function Swatch({ id, className }: { id: string; className?: string }) {
  return <span aria-hidden className={cn("h-2.5 w-2.5 shrink-0 rounded-[3px]", className)} style={{ background: clusterColor(id).color }} />;
}

/** JetBrains Mono advances 0.6em per glyph, so a name's width is known
 *  without measuring it (same idea as `textW` in lib/infra/draw.ts). */
const monoW = (text: string | null | undefined, px: number) => Math.ceil((text?.length ?? 0) * px * 0.6);

/** A Block's natural width: border + padding, icon, name, tag and their gaps. */
const blockW = (name: string, end: string | null | undefined) => 22 + 13 + 8 + monoW(name, 12.5) + 8 + monoW(end, 10.5);
const vmTag = (vm: HostOverview) => vm.cluster?.name ?? i18n.t("clusters:board.noCluster");

/** Equal columns never narrower than `--col` (the longest name, set with
 *  `colVar`) that grow into the room left over. `auto-fit` drops the empty
 *  tracks, so one node is not squeezed into the first of five; `min(100%)`
 *  lets a phone shrink the column and truncate instead of scrolling. */
const fitCols = "grid-cols-[repeat(auto-fit,minmax(min(100%,var(--col)),1fr))]";
const colVar = (floor: number, px: number) => ({ "--col": `${Math.ceil(Math.max(floor, px))}px` }) as CSSProperties;

/** A host as a block, washed in the colour of ITS OWN cluster. */
function Block({ host, lit, end }: { host: HostOverview; lit: boolean; end?: string | null }) {
  const { t } = useTranslation(["clusters", "common"]);
  const c = host.cluster ? clusterColor(host.cluster.id) : null;
  return (
    <Link
      to={`/hosts/${host.id}`}
      className={cn(
        "flex h-8 min-w-0 items-center gap-2 rounded-[10px] border px-2.5 font-mono text-[12.5px] transition-opacity hover:brightness-125",
        !c && "border-foreground/[0.08] bg-foreground/[0.04]",
        !lit && "opacity-55 dark:opacity-30"
      )}
      style={c ? { borderColor: c.borderColor, background: c.fill } : undefined}
    >
      <KindIcon kind={host.kind} size={13} className="text-default-400" />
      <span className="min-w-0 truncate" title={host.hostname}>
        {host.hostname}
      </span>
      <span className="ml-auto shrink-0 text-[10.5px]" style={c ? { color: c.color } : undefined}>
        {end !== undefined ? end : (host.cluster?.name ?? <span className="text-default-400">{t("board.noCluster")}</span>)}
      </span>
    </Link>
  );
}

interface Common {
  selectedId: string | null;
  /** The site scope: only the members at it are drawn. */
  siteId: string | null;
  siteName: (id: string) => string | undefined;
  /** A cluster's route, with the scope kept. */
  href: (id: string) => string;
}

function Band({ f, selectedId, siteId, siteName, href }: Common & { f: ClusterFacts }) {
  const { t } = useTranslation(["clusters", "common"]);
  const { nodes, unknown } = placeGuests(f, siteId);
  const guests = nodes.reduce((n, { vms }) => n + vms.length, unknown.length);
  const elsewhere = elsewhereLabel(scopeMembers(f, siteId).hidden, siteName);
  const own = selectedId === f.cluster.id;
  const lit = (vm: HostOverview) => !selectedId || own || vm.cluster?.id === selectedId;
  const byId = new Map(f.members.map((m) => [m.id, m.hostname]));
  // Node column = the widest of its header (icon, hostname, IP) and its VM
  // blocks, plus the column's own padding and border; the band takes the max
  // so every column is equal and the rows line up.
  const col = Math.max(
    ...nodes.map(({ node, vms }) =>
      Math.max(4 + 13 + 8 + monoW(node.hostname, 12.5) + 8 + monoW(firstIp(node), 11), ...vms.map((vm) => blockW(vm.hostname, vmTag(vm)))) + 22 + 4
    )
  );
  return (
    <div className={cn(section, "mb-4 p-4")}>
      <div className="mb-3.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <Swatch id={f.cluster.id} />
        <Link to={href(f.cluster.id)} className="font-mono text-[15px] font-semibold hover:underline">
          {f.cluster.name}
        </Link>
        {f.cluster.description && <span className="min-w-0 flex-1 truncate text-[12.5px] text-default-400">{f.cluster.description}</span>}
        <span className="ml-auto flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-default-400 max-sm:ml-0 max-sm:basis-full">
          <span>
            {t("board.nodes", { count: nodes.length })} · {t("board.guests", { count: guests })}
            {/* Scoped, the picker names the site; what it left out is said next. */}
            {!siteId && f.siteIds.length > 0 && ` · ${f.siteIds.map((id) => siteName(id) ?? "—").join(", ")}`}
          </span>
          {elsewhere && <Chip tone="muted">{elsewhere}</Chip>}
        </span>
      </div>
      <div className={cn("grid gap-2.5", fitCols)} style={colVar(210, col)}>
        {nodes.map(({ node, vms }) => (
          <div key={node.id} className="min-w-0 rounded-2xl border border-foreground/[0.08] bg-content1 p-2.5">
            <Link
              to={`/hosts/${node.id}`}
              className={cn("flex items-center gap-2 px-0.5 pb-1.5 font-mono text-[12.5px] font-medium hover:underline", selectedId && !own && "opacity-55 dark:opacity-30")}
            >
              <KindIcon kind={node.kind} size={13} className="text-default-400" />
              <span className="min-w-0 truncate" title={node.hostname}>
                {node.hostname}
              </span>
              <span className="ml-auto shrink-0 text-[11px] font-normal text-default-400">{firstIp(node)}</span>
            </Link>
            <div className="flex flex-col gap-1.5">
              {vms.map((vm) => (
                <Block key={vm.id} host={vm} lit={lit(vm)} />
              ))}
              {vms.length === 0 && <p className="px-0.5 py-1 text-xs text-default-400">{t("board.noVmHere")}</p>}
            </div>
          </div>
        ))}
      </div>
      {unknown.map((vm) => (
        <div key={vm.id} className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl border border-dashed border-foreground/[0.1] px-3 py-2.5 text-[12.5px] text-default-400">
          <span className="min-w-0 max-w-full" style={{ width: `min(100%, ${blockW(vm.hostname, vmTag(vm)) + 4}px)` }}>
            <Block host={vm} lit={lit(vm)} />
          </span>
          {t("board.unknownNode", { nodes: vm.parent_host_ids.map((id) => byId.get(id) ?? "—").join(", ") })}
        </div>
      ))}
    </div>
  );
}

/** An OtherCard's natural width: its header (swatch, name, sites) and its
 *  member blocks, plus the card's padding and border. */
const otherW = (f: ClusterFacts, siteId: string | null, siteName: (id: string) => string | undefined) => {
  const { shown, hidden } = scopeMembers(f, siteId);
  return (
    Math.max(
      10 + 8 + monoW(f.cluster.name, 14) + 8 + monoW(otherWhere(f, siteId, siteName), 11.5) + (siteId && hidden.length ? 18 : 0),
      ...shown.map((m) => blockW(m.hostname, firstIp(m)))
    ) +
    30 +
    4
  );
};

/** The card's right-hand line: its sites, or under a scope what was left
 *  out ("also at SITE-B"), or just the scope's name when nothing was. */
const otherWhere = (f: ClusterFacts, siteId: string | null, siteName: (id: string) => string | undefined) =>
  siteId
    ? (elsewhereLabel(scopeMembers(f, siteId).hidden, siteName) ?? siteName(siteId) ?? "—")
    : f.siteIds.map((id) => siteName(id) ?? "—").join(", ") || i18n.t("clusters:board.noSite");

function OtherCard({ f, selectedId, siteId, siteName, href }: Common & { f: ClusterFacts }) {
  const { t } = useTranslation(["clusters", "common"]);
  const lit = !selectedId || selectedId === f.cluster.id;
  const { shown, hidden } = scopeMembers(f, siteId);
  return (
    <div className={cn(card, "min-w-0 p-3.5 transition-opacity", !lit && "opacity-55 dark:opacity-35")}>
      <div className="mb-2.5 flex items-center gap-2">
        <Swatch id={f.cluster.id} />
        <Link to={href(f.cluster.id)} className="whitespace-nowrap font-mono text-sm font-semibold hover:underline">
          {f.cluster.name}
        </Link>
        {siteId && hidden.length > 0 ? (
          <Chip tone="muted" className="ml-auto min-w-0">
            <span className="min-w-0 truncate">{otherWhere(f, siteId, siteName)}</span>
          </Chip>
        ) : (
          <span className="ml-auto min-w-0 truncate text-[11.5px] text-default-400">{otherWhere(f, siteId, siteName)}</span>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        {shown.map((m) => (
          <Block key={m.id} host={m} lit end={firstIp(m)} />
        ))}
        {f.members.length === 0 && (
          <p className="rounded-[10px] border border-dashed border-foreground/[0.1] px-2.5 py-1.5 text-xs text-default-400">{t("board.noMembers")}</p>
        )}
      </div>
    </div>
  );
}

/** The whole cluster inventory at once: hypervisors as node columns with
 *  their guests inside, every other cluster as a card. A selection dims
 *  everything that is not that cluster. A site scope draws only the members
 *  at that site, and each cluster says what it left out. */
export function ClusterBoard({ hypervisors, others, ...common }: Common & { hypervisors: ClusterFacts[]; others: ClusterFacts[] }) {
  const { t } = useTranslation(["clusters", "common"]);
  const { siteId, siteName } = common;
  return (
    <div className="min-w-0">
      {hypervisors.length > 0 && (
        <>
          <div className="mb-2.5 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className={eyebrow}>{t("board.hypervisors")}</h2>
            <span className="ml-auto text-xs text-default-400 max-sm:ml-0 max-sm:basis-full">
              {t("board.hypervisorsHint")}
            </span>
          </div>
          {hypervisors.map((f) => (
            <Band key={f.cluster.id} f={f} {...common} />
          ))}
        </>
      )}
      {others.length > 0 && (
        <>
          {hypervisors.length > 0 && (
            <div className="mb-2.5 mt-5 flex items-center gap-2">
              <h2 className={eyebrow}>{t("board.otherClusters")}</h2>
              <span className="ml-auto font-mono text-xs text-default-400">{others.length}</span>
            </div>
          )}
          <div className={cn("grid gap-3", fitCols)} style={colVar(240, Math.max(...others.map((f) => otherW(f, siteId, siteName))))}>
            {others.map((f) => (
              <OtherCard key={f.cluster.id} f={f} {...common} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
