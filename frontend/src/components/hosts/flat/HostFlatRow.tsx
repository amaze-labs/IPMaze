import { memo, useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Spinner } from "@heroui/react";
import { format } from "date-fns";
import { Check, ChevronDown, Copy, Network as NetworkIcon, Pencil } from "lucide-react";

import type { HostOverview } from "@/api/schemas";
import { useCopyOnClick } from "@/components/common/CopyableValue";
import { useReadOnlyReason } from "@/components/common/ReadOnlyTooltip";
import { HostInlinePanel } from "../HostInlinePanel";
import { HostAddresses, HostMacs } from "../parts/HostAddresses";
import { ClusterRefChip, KindIcon, LabelChips, RunsOn, SyncGlyph, type HostsById } from "../parts/HostBits";
import type { SiteNameOf } from "../parts/HostInterfacesTable";
import { HostFlatCard } from "./HostFlatCard";
import { shortAgo } from "@/lib/shortAgo";

export type FlatDensity = "comfortable" | "compact";

/** Which optional columns are on (Hostname always is). */
export interface FlatColumns {
  site: boolean;
  cluster: boolean;
  runsOn: boolean;
  addresses: boolean;
  mac: boolean;
  labels: boolean;
  updated: boolean;
}

export interface HostFlatRowProps {
  row: HostOverview;
  cols: FlatColumns;
  /** Node grouping: a guest under its node ("last" closes the line). */
  tree: "mid" | "last" | null;
  /** Node grouping: the node the group is about. */
  isNode: boolean;
  open: boolean;
  hostsById: HostsById;
  siteName: SiteNameOf;
  density: FlatDensity;
  canWrite: boolean;
  onEdit: (row: HostOverview) => void;
  /** The editor for this row is waiting on its pickers: the pencil spins. */
  editPending: boolean;
  onTogglePanel: (hostId: string) => void;
  /** The network the list is about: its address leads the row (#524). */
  leadNetworkId?: string | null;
  /** What `useRowWindow` asks of a row (#615), undefined while the table is
   *  drawn whole. */
  index: number | undefined;
  rowRef: ((el: Element | null) => void) | undefined;
  /** Its place in the table, only while some rows are left out. */
  ariaRowIndex: number | undefined;
}

const dash = <span className="text-default-400/60 text-xs">—</span>;

const actionBtn =
  "inline-flex h-7 w-7 items-center justify-center rounded-lg text-default-400 hover:bg-content3 hover:text-foreground " +
  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-default-400";

/**
 * Copy hostname / open network / edit, over the Updated cell on hover or
 * focus (always on for touch). Plain buttons with native titles, not HeroUI
 * Tooltips: three react-aria overlays per row across hundreds of rows is the
 * cost CopyableValue already avoids. In the tab order only while focus is in
 * their row (`tabbable`), as the tree does: Tab walks rows, not 4 stops each.
 */
function RowActions({
  row,
  canWrite,
  onEdit,
  editPending,
  tabbable,
}: Pick<HostFlatRowProps, "row" | "canWrite" | "onEdit" | "editPending"> & { tabbable: boolean }) {
  const { t } = useTranslation(["hosts", "common"]);
  const readOnly = useReadOnlyReason();
  const tab = tabbable ? 0 : -1;
  const { copied, copy } = useCopyOnClick(row.hostname);
  const net = row.interfaces.find((i) => i.network)?.network;
  const stop = (e: MouseEvent | KeyboardEvent) => e.stopPropagation();
  return (
    <div
      className={`absolute right-1.5 top-1/2 -translate-y-1/2 flex gap-0.5 group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100 transition-opacity ${editPending ? "opacity-100" : "opacity-0"}`}
      onClick={stop}
      onKeyDown={stop}
    >
      <button type="button" tabIndex={tab} className={actionBtn} onClick={copy} title={copied ? t("common:actions.copied") : t("flat.row.copyHostname")} aria-label={t("treeView.copyHostname", { name: row.hostname })}>
        {copied ? <Check size={14} className="text-success" aria-hidden /> : <Copy size={14} aria-hidden />}
      </button>
      {net ? (
        <Link to={`/networks/${net.id}`} tabIndex={tab} className={actionBtn} title={t("treeView.openTitle", { name: net.subnet })} aria-label={t("flat.row.openNetworkOf", { host: row.hostname })}>
          <NetworkIcon size={14} aria-hidden />
        </Link>
      ) : (
        <button type="button" className={actionBtn} disabled title={t("flat.row.noNetwork")} aria-label={t("flat.row.noNetworkAria")}>
          <NetworkIcon size={14} aria-hidden />
        </button>
      )}
      <button
        type="button"
        tabIndex={tab}
        className={actionBtn}
        disabled={!canWrite}
        aria-busy={editPending || undefined}
        onClick={() => onEdit(row)}
        title={canWrite ? (editPending ? t("flat.row.opening") : t("common:actions.edit")) : readOnly}
        aria-label={t("treeView.edit", { name: row.hostname })}
      >
        {editPending ? <Spinner size="sm" color="current" /> : <Pencil size={14} aria-hidden />}
      </button>
    </div>
  );
}

function HostFlatRowImpl(props: HostFlatRowProps) {
  const { row, cols, tree, isNode, open, hostsById, siteName, density, canWrite, onEdit, editPending, onTogglePanel, leadNetworkId = null } = props;
  const { t } = useTranslation("hosts");
  // Focus is on the row or one of its actions: the actions join the tab order.
  const [focusIn, setFocusIn] = useState(false);
  const onRowBlur = (e: FocusEvent<HTMLTableRowElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusIn(false);
  };

  const toggle = () => onTogglePanel(row.id);
  const onClick = () => {
    // Selecting an IP to copy it is not a request for the panel.
    if (window.getSelection()?.toString()) return;
    toggle();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggle();
    }
  };

  const pad = density === "compact" ? "py-1" : "py-2";
  const td = `max-md:hidden px-3 ${pad} align-top whitespace-nowrap border-b border-foreground/[0.05]`;
  const bg = open ? "bg-primary/[0.06]" : "hover:bg-foreground/[0.03]";
  // Tree line from the node row down to this guest; the tick meets the
  // hostname's line (padding + half of the 20px line).
  const tick = density === "compact" ? "after:top-[14px]" : "after:top-[18px]";
  const line = tree
    ? `pl-[34px] relative before:absolute before:left-5 before:top-0 before:border-l before:border-default-300 ${
        tree === "last" ? (density === "compact" ? "before:h-[14px]" : "before:h-[18px]") : "before:bottom-0"
      } after:absolute after:left-5 after:w-2 after:border-t after:border-default-300 ${tick}`
    : "";
  const site = row.site_id ? siteName(row.site_id) : undefined;
  const derived = row.derived_cluster && row.derived_cluster.id !== row.cluster?.id ? row.derived_cluster : null;

  return (
    <tr
      ref={props.rowRef}
      data-index={props.index}
      aria-rowindex={props.ariaRowIndex}
      tabIndex={0}
      aria-expanded={open}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onFocus={() => setFocusIn(true)}
      onBlur={onRowBlur}
      className={`group/row max-md:block cursor-pointer transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-primary/60 ${bg}`}
    >
      <td className={`${td} ${line}`}>
        <span className="flex items-center gap-2 min-w-0 leading-5">
          <KindIcon kind={row.kind} size={15} />
          <span className={`font-mono text-[13px] text-foreground truncate ${isNode ? "font-semibold" : "font-medium"}`}>{row.hostname}</span>
          {row.external_source && <SyncGlyph source={row.external_source} />}
          <ChevronDown
            size={13}
            aria-hidden
            className={`ml-auto shrink-0 text-default-400 transition ${open ? "rotate-180 opacity-70" : "opacity-0 group-hover/row:opacity-70"}`}
          />
        </span>
      </td>
      {cols.site && (
        <td className={td}>
          {row.site_id ? (
            <span className="block truncate text-xs leading-5 text-foreground">{site ?? t("tree.unknownSite")}</span>
          ) : (
            <span title={t("flat.row.unplacedTitle")}>{dash}</span>
          )}
        </td>
      )}
      {cols.cluster && (
        <td className={td}>
          {/* One line, like every other cell: beside a member chip the
              hypervisor cluster folds into a `+1` (#532). */}
          <span className="flex min-h-5 min-w-0 items-center gap-1">
            {row.cluster && <ClusterRefChip cluster={row.cluster} />}
            {derived && <ClusterRefChip cluster={derived} derived compact={!!row.cluster} />}
            {!row.cluster && !derived && dash}
          </span>
        </td>
      )}
      {cols.runsOn && (
        <td className={td}>
          {/* A node's "node · 22 VMs · +1 HA" is wider than the column:
              cut it here (its title says it whole) rather than run over
              the addresses (#524). */}
          <span className="flex min-h-5 min-w-0 items-center overflow-hidden [&>*]:truncate">
            <RunsOn row={row} hostsById={hostsById} />
          </span>
        </td>
      )}
      {cols.addresses && (
        <td className={`${td} whitespace-normal`}>
          <HostAddresses row={row} lines={density === "compact" ? "one" : "addressed"} lead={leadNetworkId} />
        </td>
      )}
      {cols.mac && (
        <td className={td}>
          <HostMacs row={row} lines={density === "compact" ? "one" : "addressed"} lead={leadNetworkId} />
        </td>
      )}
      {cols.labels && (
        <td className={`${td} whitespace-normal`}>
          {row.labels.length ? <LabelChips labels={row.labels} max={3} /> : dash}
        </td>
      )}
      {cols.updated && (
        <td className={`${td} relative`}>
          <span
            className={`font-mono tabular-nums text-[11px] leading-5 text-default-400 group-hover/row:invisible group-focus-within/row:invisible pointer-coarse:invisible ${editPending ? "invisible" : ""}`}
            title={format(new Date(row.updated_at), "yyyy-MM-dd HH:mm")}
          >
            {shortAgo(row.updated_at)}
          </span>
          <RowActions row={row} canWrite={canWrite} onEdit={onEdit} editPending={editPending} tabbable={focusIn} />
        </td>
      )}
      {/* Phone (<md): the desktop cells hide and this one card stands in. */}
      <td className="hidden max-md:block border-b border-foreground/[0.05]">
        <HostFlatCard row={row} siteName={site} open={open} tree={tree} isNode={isNode} density={density} lead={leadNetworkId} />
      </td>
    </tr>
  );
}

/** The inline panel under an open row: a row of its own, because a long table
 *  draws and measures its rows one by one (#615). */
export function HostFlatPanelRow({
  row,
  colSpan,
  hostsById,
  siteName,
  onEdit,
  canWrite,
  editPending,
  index,
  rowRef,
  ariaRowIndex,
}: Pick<HostFlatRowProps, "row" | "hostsById" | "siteName" | "onEdit" | "canWrite" | "editPending" | "index" | "rowRef" | "ariaRowIndex"> & { colSpan: number }) {
  return (
    <tr ref={rowRef} data-index={index} aria-rowindex={ariaRowIndex} className="max-md:block">
      <td colSpan={colSpan} className="max-md:block p-0 border-b border-foreground/[0.08] whitespace-normal">
        <HostInlinePanel row={row} hostsById={hostsById} siteName={siteName} onEdit={onEdit} canWrite={canWrite} editPending={editPending} />
      </td>
    </tr>
  );
}

/** Memoised: toggling one panel or one group re-renders only the rows it
 *  touches, as long as the page keeps its callbacks stable. */
export const HostFlatRow = memo(HostFlatRowImpl);
