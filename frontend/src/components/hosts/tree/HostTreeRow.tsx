import { useEffect, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { buttonVariants } from "@heroui/react";
import { format, formatDistanceToNowStrict } from "date-fns";
import { Check, ChevronDown, Copy, Network, Pencil } from "lucide-react";

import type { HostOverview } from "@/api/schemas";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { copyToClipboard } from "@/lib/utils";
import { SITE_PARAM } from "@/lib/useSiteScope";
import { HostAddresses } from "../parts/HostAddresses";
import {
  ClusterRefChip,
  KindIcon,
  LabelChips,
  SyncGlyph,
  eligibleNodes,
  type HostsById,
} from "../parts/HostBits";

/** Guides | name line | Addresses | Updated. Phones keep two columns and
 *  move the addresses under the name (see `HostTreeRow`). */
export const ROW_GRID =
  "grid grid-cols-[auto_minmax(0,1fr)] md:grid-cols-[auto_minmax(0,1fr)_minmax(0,280px)_84px] lg:grid-cols-[auto_minmax(0,1fr)_316px_100px]";
/** The same columns without the guides, for the column header. */
export const HEAD_GRID =
  "md:grid-cols-[minmax(0,1fr)_minmax(0,280px)_84px] lg:grid-cols-[minmax(0,1fr)_316px_100px]";

/** Where a row sits in the tree, as drawn: `lines[i]` says whether the
 *  ancestor at level i+1 still has siblings below (its guide continues),
 *  `last` whether this row closes its own sibling list. */
export interface RowFrame {
  depth: number;
  lines: boolean[];
  last: boolean;
  hasChildren: boolean;
  open: boolean;
  onToggle: () => void;
  dimmed: boolean;
  compact: boolean;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const stop = (e: MouseEvent) => e.stopPropagation();

/** Tree guides: 12px per level on phones, 20px from `md`. */
export function Guides({ lines, last, depth, className = "" }: { lines: boolean[]; last: boolean; depth: number; className?: string }) {
  if (depth === 0) return <span className={className} aria-hidden />;
  const cell = "relative w-3 md:w-5 shrink-0";
  const vline = "before:absolute before:left-1/2 before:top-0 before:border-l before:border-default-300/70";
  return (
    <span className={`flex self-stretch ${className}`} aria-hidden>
      {lines.map((on, i) => (
        <span key={i} className={`${cell} ${on ? `${vline} before:bottom-0` : ""}`} />
      ))}
      <span
        className={`${cell} ${vline} ${last ? "before:bottom-1/2" : "before:bottom-0"} after:absolute after:left-1/2 after:right-0 after:top-1/2 after:border-t after:border-default-300/70`}
      />
    </span>
  );
}

/** Element ids a host treeitem is described by: its addresses, and the
 *  "3 VMs" aggregate when it has guests (the label is only the hostname). */
const addrId = (hostId: string) => `hosttree-addr-${hostId}`;
const aggId = (hostId: string) => `hosttree-agg-${hostId}`;
export function rowDescribedBy(host: HostOverview, guestCount: number): string {
  return host.kind === "physical" && guestCount > 0 ? `${aggId(host.id)} ${addrId(host.id)}` : addrId(host.id);
}

/** Disclosure caret. A mouse affordance: the keyboard uses ←/→ on the
 *  treeitem, so it stays out of the tab order, and a press moves focus to
 *  its treeitem (not to itself), so the arrows keep working after it. */
export function Caret({ frame, label }: { frame: RowFrame; label: string }) {
  if (!frame.hasChildren) return <span className="w-5 h-5 shrink-0" aria-hidden />;
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={`${frame.open ? "Collapse" : "Expand"} ${label}`}
      onMouseDown={(e) => {
        e.preventDefault();
        e.currentTarget.closest<HTMLElement>('[role="treeitem"]')?.focus({ preventScroll: true });
      }}
      onClick={(e) => {
        e.stopPropagation();
        frame.onToggle();
      }}
      className="inline-flex w-5 h-5 shrink-0 items-center justify-center rounded-md text-default-400 hover:bg-content3 hover:text-foreground"
    >
      <ChevronDown size={12} className={`transition-transform ${frame.open ? "" : "-rotate-90"}`} aria-hidden />
    </button>
  );
}

/** `updated_at` as the list says it: just now, 12m, 5h, 2d, 3w, 4mo, 1y. */
function updatedAgo(iso: string): { short: string; full: string } | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const [n, unit = ""] = formatDistanceToNowStrict(d, { roundingMethod: "floor" }).split(" ");
  const v = Number(n);
  let short: string;
  if (unit.startsWith("second")) short = "just now";
  else if (unit.startsWith("minute")) short = `${v}m`;
  else if (unit.startsWith("hour")) short = `${v}h`;
  else if (unit.startsWith("day")) short = v >= 7 ? `${Math.floor(v / 7)}w` : `${v}d`;
  else if (unit.startsWith("month")) short = `${v}mo`;
  else short = `${v}y`;
  return { short, full: format(d, "d MMM yyyy, HH:mm") };
}

const actCls = "rounded-full h-7 w-7 min-w-7 text-default-400 hover:text-foreground";

/** Copy hostname / open network / edit — shown on hover or focus, always on
 *  touch screens (where there is no hover). */
function RowActions({
  row,
  onEdit,
  canWrite,
  editPending,
  tabbable,
}: {
  row: HostOverview;
  onEdit: (row: HostOverview) => void;
  canWrite: boolean;
  editPending: boolean;
  tabbable: boolean;
}) {
  const [params] = useSearchParams();
  const site = params.get(SITE_PARAM);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1200);
    return () => window.clearTimeout(t);
  }, [copied]);
  const network = row.interfaces.find((i) => i.network)?.network ?? null;

  return (
    <span className="flex gap-0.5" onClick={stop}>
      <Button
        isIconOnly
        size="sm"
        variant="ghost"
        className={actCls}
        excludeFromTabOrder={!tabbable}
        aria-label={`Copy hostname ${row.hostname}`}
        onPress={async () => setCopied(await copyToClipboard(row.hostname))}
      >
        {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
      </Button>
      {network ? (
        <Link
          to={`/networks/${network.id}${site ? `?${SITE_PARAM}=${encodeURIComponent(site)}` : ""}`}
          tabIndex={tabbable ? 0 : -1}
          aria-label={`Open network ${network.subnet}`}
          title={`Open ${network.description || network.subnet}`}
          className={`${buttonVariants({ variant: "ghost", size: "sm", isIconOnly: true })} ${actCls}`}
        >
          <Network size={14} />
        </Link>
      ) : (
        <span className="w-7" aria-hidden />
      )}
      <ReadOnlyTooltip show={!canWrite}>
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          className={actCls}
          excludeFromTabOrder={!tabbable}
          isDisabled={!canWrite}
          isLoading={editPending}
          aria-label={`Edit ${row.hostname}`}
          onPress={() => onEdit(row)}
          startContent={<Pencil size={14} />}
        />
      </ReadOnlyTooltip>
    </span>
  );
}

/** The kind of tag a VM's placement earns on its row: `HA N` (muted) when
 *  the current node is known, `any of N` (warning) when it is not and no
 *  "any of" pseudo-node above already says so. */
function PlacementTag({ row, hostsById, inAnyOf }: { row: HostOverview; hostsById: HostsById; inAnyOf: boolean }) {
  const n = row.parent_host_ids.length;
  if (row.kind !== "virtual" || n < 2) return null;
  const names = eligibleNodes(row, hostsById).map((h) => h.hostname).join(", ");
  if (row.parent_host_id !== null) {
    return (
      <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-default-400 whitespace-nowrap" title={`HA — eligible nodes: ${names}`}>
        HA {n}
      </span>
    );
  }
  if (inAnyOf) return null;
  return (
    <span className="font-mono text-[11px] text-warning whitespace-nowrap" title={`Current node unknown — eligible: ${names}`}>
      any of {n}
    </span>
  );
}

export interface HostTreeRowProps {
  frame: RowFrame;
  row: HostOverview;
  hostsById: HostsById;
  /** Cluster the enclosing group already names (`null` = Standalone). */
  groupClusterId: string | null;
  inAnyOf: boolean;
  /** VMs drawn under this node (the ones known to run here). */
  guestCount: number;
  highlighted: boolean;
  highlightIfaceId: string | null;
  panelOpen: boolean;
  onTogglePanel: () => void;
  onEdit: (row: HostOverview) => void;
  /** The editor for this row is waiting on its pickers: the pencil spins. */
  editPending: boolean;
  canWrite: boolean;
  /** This row's treeitem is the tree's tab stop: its actions follow it. */
  tabbable: boolean;
}

/** A host row (§3.3). Click toggles the inline panel; the caret toggles
 *  the children; the pencil edits. */
export function HostTreeRow(p: HostTreeRowProps): ReactNode {
  const { frame, row } = p;
  const upd = updatedAgo(row.updated_at);
  const guests = row.kind === "physical" && p.guestCount > 0;
  const fade = frame.dimmed ? "opacity-50" : "";
  const tone = p.highlighted
    ? "bg-primary/10 shadow-[inset_3px_0_0_var(--accent)]"
    : p.panelOpen
      ? "bg-primary/[0.06]"
      : "hover:bg-foreground/[0.03]";

  return (
    <div
      data-row
      onClick={p.onTogglePanel}
      className={`group/row ${ROW_GRID} cursor-pointer border-b border-foreground/[0.05] px-3 md:pl-4 ${tone} [:focus-visible>&]:ring-1 [:focus-visible>&]:ring-inset [:focus-visible>&]:ring-primary/60`}
    >
      <Guides lines={frame.lines} last={frame.last} depth={frame.depth} className="row-span-2 md:row-span-1" />
      <div className={`flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 pr-2 ${frame.compact ? "min-h-7 py-0.5" : "min-h-8 py-1.5"} ${fade}`}>
        {/* One unbreakable unit: a long hostname truncates on its line
            instead of wrapping away from its caret and icon. */}
        <span className="flex min-w-0 max-w-full items-center gap-1.5">
          <Caret frame={frame} label={row.hostname} />
          <KindIcon kind={row.kind} size={14} />
          <span className="min-w-0 truncate font-mono text-[13px] font-medium text-foreground" title={row.hostname}>{row.hostname}</span>
          {row.external_source && <SyncGlyph source={row.external_source} />}
        </span>
        {guests && (
          <span
            id={aggId(row.id)}
            className="max-md:ml-auto inline-flex h-[18px] items-center rounded-full border border-foreground/[0.10] px-1.5 text-[10.5px] text-default-400 whitespace-nowrap"
            title={`VMs whose current node is ${row.hostname}`}
          >
            {plural(p.guestCount, "VM")}
          </span>
        )}
        {row.cluster && row.cluster.id !== p.groupClusterId && <ClusterRefChip cluster={row.cluster} />}
        <PlacementTag row={row} hostsById={p.hostsById} inAnyOf={p.inAnyOf} />
        <span className="hidden md:inline-flex">
          <LabelChips labels={row.labels} max={4} />
        </span>
      </div>
      {/* 46px = caret + icon + their gaps: phone addresses line up under the hostname. */}
      <div id={addrId(row.id)} className={`col-start-2 md:col-start-auto flex min-w-0 flex-col justify-center pb-2 pl-[46px] md:pl-0 md:pr-2 ${frame.compact ? "md:py-0.5" : "md:py-1.5"} ${fade}`}>
        <HostAddresses row={row} highlightIfaceId={p.highlightIfaceId} compact={frame.compact} />
      </div>
      <div className={`relative hidden md:flex items-center justify-end ${fade}`}>
        {upd && (
          <span
            className={`font-mono tabular-nums text-[11px] text-default-400 whitespace-nowrap group-hover/row:invisible group-focus-within/row:invisible pointer-coarse:invisible ${p.editPending ? "invisible" : ""}`}
            title={upd.full}
          >
            {upd.short}
          </span>
        )}
        {/* Kept visible while the editor is opening, so the spinner is seen. */}
        <span className={`absolute -right-1.5 top-1/2 -translate-y-1/2 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100 ${p.editPending ? "opacity-100" : "opacity-0"}`}>
          <RowActions row={row} onEdit={p.onEdit} canWrite={p.canWrite} editPending={p.editPending} tabbable={p.tabbable} />
        </span>
      </div>
    </div>
  );
}
