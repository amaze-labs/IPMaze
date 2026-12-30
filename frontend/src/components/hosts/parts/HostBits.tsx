/**
 * Small pieces of a host row, shared by the tree (§3.3), the flat table
 * (§3.4), the inline panel (§3.5) and the detail page (§3.6). They read the
 * overview row as the backend sends it and recompute nothing but wording.
 */
import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";
import { Cpu, HardDrive, RefreshCw, Tag as TagIcon } from "lucide-react";

import type { HostKind, HostOverview, HostRole, Ref } from "@/api/schemas";
import { CLUSTER_CHIP_FIT, ClusterChip } from "@/components/common/ClusterChip";
import { Chip } from "@/components/common/Chip";
import { clusterColor } from "@/lib/clusterColor";
import { locale } from "@/i18n";
import { ROLE_META } from "@/lib/hostRoles";
import { currentNodeId, nodesHidden } from "@/lib/hostTree";
import { labelColor } from "@/lib/labelColor";
import { SITE_PARAM } from "@/lib/useSiteScope";
import { HiddenEnd } from "@/components/common/HiddenEnd";

/** Every row map the pieces resolve other hosts through (node / guest
 *  hostnames, placement). */
export type HostsById = ReadonlyMap<string, HostOverview>;

const natural = (a: string, b: string) =>
  a.localeCompare(b, locale(), { numeric: true, sensitivity: "base" });

/** `/hosts/:id`, keeping the `?site=` scope the user is working in so Back
 *  and the sidebar land on the same list. */
export function useHostHref(): (hostId: string) => string {
  const [params] = useSearchParams();
  const site = params.get(SITE_PARAM);
  return useCallback(
    (hostId: string) =>
      `/hosts/${hostId}${site ? `?${SITE_PARAM}=${encodeURIComponent(site)}` : ""}`,
    [site]
  );
}

/** Kind glyph, as the old hosts table drew it: physical = grey HardDrive,
 *  virtual = secondary Cpu. A host drawn with its `role` (#211, a VM too
 *  since #584) gets the role's glyph instead, in its kind's colour. */
export function KindIcon({
  kind,
  role = null,
  size = 14,
  className = "",
}: {
  kind: HostKind;
  role?: HostRole | null;
  size?: number;
  className?: string;
}) {
  const { t } = useTranslation("hosts");
  const asRole = role ? ROLE_META[role] : null;
  const kindLabel = kind === "virtual" ? t("bits.kind.virtual") : t("bits.kind.physical");
  const Icon = asRole ? asRole.icon : kind === "virtual" ? Cpu : HardDrive;
  const tone = kind === "virtual" ? "text-secondary" : "text-default-400";
  return (
    <Icon
      size={size}
      strokeWidth={1.75}
      className={`shrink-0 ${tone} ${className}`}
      aria-label={asRole ? `${asRole.label} · ${kindLabel}` : kindLabel}
      role="img"
    />
  );
}

/** Marks a row an integration owns (`external_source`). A native title,
 *  not a HeroUI Tooltip: the tooltip's trigger is a tab stop, and this
 *  sits in every mirrored row of a list (it would sit between a row and
 *  its actions, one per row). */
export function SyncGlyph({ source }: { source: string }) {
  const { t } = useTranslation("hosts");
  return (
    <span
      className="inline-flex shrink-0 text-secondary"
      title={t("bits.mirroredBy", { source })}
      aria-label={t("bits.mirroredBy", { source })}
      role="img"
    >
      <RefreshCw size={12} strokeWidth={2} aria-hidden />
    </span>
  );
}

/**
 * Border-only cluster chip. `derived` is the hypervisor cluster a VM runs on
 * (from its nodes, never stored): dashed and dimmed so membership ("runs
 * this") never reads like placement ("runs on this"). `compact` folds a
 * derived one into a `+1` in its colour, its title naming it: next to the
 * member chip, two names don't fit a table cell and the row would grow a
 * line (#532).
 */
export function ClusterRefChip({
  cluster,
  derived = false,
  compact = false,
}: {
  cluster: Ref;
  derived?: boolean;
  compact?: boolean;
}) {
  const { t } = useTranslation("hosts");
  if (!derived) return <ClusterChip cluster={cluster} />;
  // Native title for the same reason as `SyncGlyph`: no tab stop per row.
  if (compact)
    return (
      <Chip mono dashed tone={clusterColor(cluster.id)} className="px-1.5 text-[10px] opacity-70" title={t("bits.runsOnNodesOf", { cluster: cluster.name })}>
        <span aria-hidden>+1</span>
        <span className="sr-only">{t("bits.runsOnNodesOf", { cluster: cluster.name })}</span>
      </Chip>
    );
  return (
    <Chip uppercase dashed tone={clusterColor(cluster.id)} className={`${CLUSTER_CHIP_FIT} opacity-70`} title={t("bits.runsOnNodesOf", { cluster: cluster.name })}>
      <span className="truncate">
        <Trans
          t={t}
          i18nKey="bits.runsOnNodesOfSr"
          values={{ cluster: cluster.name }}
          components={{ sr: <span className="sr-only" /> }}
        />
      </span>
    </Chip>
  );
}

/** Label chips (`labelColor`), the ones past `max` folded into `+N` whose
 *  title names them. */
export function LabelChips({ labels, max }: { labels: Ref[]; max?: number }) {
  if (labels.length === 0) return null;
  const shown = max !== undefined ? labels.slice(0, max) : labels;
  const rest = labels.slice(shown.length);
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {shown.map((l) => (
        <Chip key={l.id} uppercase tone={labelColor(l.id)}>
          <TagIcon size={9} aria-hidden />
          {l.name}
        </Chip>
      ))}
      {rest.length > 0 && (
        <Chip mono tone="muted" className="px-1.5 text-[10px]" title={rest.map((l) => l.name).join(", ")}>
          +{rest.length}
        </Chip>
      )}
    </span>
  );
}

/**
 * The VMs a physical node hosts, read off the eligible sets (#133):
 * `current` — known to run here (its current node, or its only eligible
 * node, the same rule the tree nests by); `eligible` — can fail over here but
 * currently runs elsewhere or nobody knows where. Both by hostname.
 */
export function guestsOf(row: HostOverview, hostsById: HostsById) {
  const current: HostOverview[] = [];
  const eligible: HostOverview[] = [];
  for (const id of row.guest_ids) {
    const vm = hostsById.get(id);
    if (!vm) continue;
    (currentNodeId(vm) === row.id ? current : eligible).push(vm);
  }
  const byName = (a: HostOverview, b: HostOverview) => natural(a.hostname, b.hostname);
  return { current: current.sort(byName), eligible: eligible.sort(byName) };
}

/** Hostnames of a VM's eligible nodes, by hostname; unknown ids are dropped. */
export function eligibleNodes(row: HostOverview, hostsById: HostsById): HostOverview[] {
  return row.parent_host_ids
    .map((id) => hostsById.get(id))
    .filter((h): h is HostOverview => !!h)
    .sort((a, b) => natural(a.hostname, b.hostname));
}

const dash = <span className="text-default-400/60 text-xs">—</span>;

/**
 * "Runs on" cell: `pve-01`, `pve-01 HA 3` (current node known, more eligible:
 * muted, nothing to worry about), `any of 3` in warning tone (HA, current
 * node unknown — never guessed),
 * `node · 3 VMs` for a physical node.
 */
export function RunsOn({ row, hostsById }: { row: HostOverview; hostsById: HostsById }) {
  const { t } = useTranslation("hosts");
  if (row.kind === "physical") {
    if (row.guest_ids.length === 0) return dash;
    const { current, eligible } = guestsOf(row, hostsById);
    const title = eligible.length
      ? t("bits.runsOn.placedHa", { count: current.length, more: eligible.length })
      : t("bits.runsOn.placed", { count: current.length });
    return (
      <span className="text-xs text-default-400 whitespace-nowrap" title={title}>
        {t("bits.runsOn.node", { count: current.length })}
        {eligible.length > 0 && <span className="text-default-400/70"> {t("bits.runsOn.haMore", { n: eligible.length })}</span>}
      </span>
    );
  }

  const n = row.parent_host_ids.length;
  if (nodesHidden(row) && currentNodeId(row) === null) return <HiddenEnd className="text-xs" />;
  if (n === 0) return dash;
  const names = eligibleNodes(row, hostsById).map((h) => h.hostname);
  const currentId = currentNodeId(row);
  const current = currentId !== null ? hostsById.get(currentId) : undefined;

  if (currentId === null) {
    return (
      <span
        className="font-mono text-xs text-warning whitespace-nowrap"
        title={t("bits.runsOn.unknownTitle", { names: names.join(", ") })}
      >
        {t("bits.runsOn.anyOf", { n })}
      </span>
    );
  }
  return (
    <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
      <span className="font-mono text-xs text-foreground">{current?.hostname ?? t("bits.runsOn.unknownNode")}</span>
      {n > 1 && (
        <span
          className="font-mono text-[10px] font-semibold text-default-400"
          title={t("bits.runsOn.haTitle", { names: names.join(", ") })}
        >
          {t("bits.runsOn.ha", { n })}
        </span>
      )}
    </span>
  );
}
