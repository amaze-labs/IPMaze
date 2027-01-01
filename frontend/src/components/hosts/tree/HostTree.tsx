import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleDashed, Folder, Layers, MapPin, Shuffle } from "lucide-react";
import { SiteBand } from "@/components/common/SiteBand";

import type { HostOverview, SiteColor } from "@/api/schemas";
import { eyebrow, section } from "@/components/common/Section";
import type { TreeNode } from "@/lib/hostTree";
import { useRowWindow } from "@/lib/useRowWindow";
import { HostInlinePanel } from "../HostInlinePanel";
import { addressLineCount } from "../parts/HostAddresses";
import type { HostsById } from "../parts/HostBits";
import type { SiteNameOf } from "../parts/HostInterfacesTable";
import { ROLE_META } from "@/lib/hostRoles";
import { Caret, Guides, HEAD_GRID, HostTreeRow, ROW_GRID, TREE_COLUMNS_MIN, rowDescribedBy, type RowFrame } from "./HostTreeRow";
import { TREE_KEY_ATTR, useTreeKeyboard, type TreeItemInfo } from "./useTreeKeyboard";

export interface HostTreeProps {
  /** Built by the page (`buildHostTree`, then `visibleWithContext`). */
  tree: TreeNode[];
  /** Node keys kept only as context for a match: drawn faded. */
  dimmed: ReadonlySet<string>;
  /** Node keys whose children are shown. */
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
  /** Host id whose inline panel is open under its row. */
  openPanelId: string | null;
  onTogglePanel: (hostId: string) => void;
  hostsById: HostsById;
  /** Site id → name, the resolver `HostInlinePanel` takes. */
  siteNameById: SiteNameOf;
  density: "comfortable" | "compact";
  canChange: (id: string) => boolean;
  onEdit: (row: HostOverview) => void;
  /** Host whose editor is waiting on its pickers (its pencil spins). */
  editPendingId: string | null;
}

function vmsIn(nodes: TreeNode[]): number {
  let n = 0;
  for (const c of nodes) n += (c.type === "host" && c.host.kind === "virtual" ? 1 : 0) + vmsIn(c.children);
  return n;
}

const countPill =
  "inline-flex items-center h-[18px] px-1.5 rounded-full border border-foreground/[0.10] font-mono tabular-nums text-[11px] text-default-400 whitespace-nowrap";

/** Site, cluster ("Standalone"), role (inside Standalone) and "any of …"
 *  header rows, with their aggregates: the count of what is under them, as
 *  drawn. */
function GroupRow({ node, frame }: { node: Exclude<TreeNode, { type: "host" }>; frame: RowFrame }) {
  const { t } = useTranslation(["hosts", "common"]);
  const hosts = (count: number) => t("common:counts.hosts", { count });
  const vmCount = (count: number) => t("common:counts.vms", { count });
  let icon;
  let name;
  let pill: number | null = null;
  let agg: string;
  if (node.type === "site") {
    icon = <MapPin size={15} className="shrink-0 text-link" aria-hidden />;
    name = <span className="truncate text-[13.5px] font-semibold text-foreground">{node.name}</span>;
    pill = node.hosts;
    agg = hosts(node.hosts) + (node.vms ? ` · ${vmCount(node.vms)}` : "");
  } else if (node.type === "cluster") {
    const vms = vmsIn(node.children);
    pill = node.hosts;
    if (node.clusterId === null) {
      icon = <Folder size={15} className="shrink-0 text-default-400" aria-hidden />;
      name = (
        <>
          <span className="truncate text-[13px] font-semibold text-foreground">{node.name}</span>
          <span className="hidden @2xl:inline text-xs text-default-400 whitespace-nowrap">{t("tree.noCluster")}</span>
        </>
      );
      agg = hosts(node.hosts) + (vms ? ` · ${vmCount(vms)}` : "");
    } else {
      icon = <Layers size={15} className="shrink-0 text-default-400" aria-hidden />;
      name = <span className="truncate font-mono text-[13px] font-semibold text-foreground">{node.name}</span>;
      const nodes = node.hosts - vms;
      agg = [nodes ? t("treeView.nodes", { count: nodes }) : "", vms ? vmCount(vms) : ""].filter(Boolean).join(" · ");
    }
  } else if (node.type === "role") {
    // Like a node row: a neutral glyph, never the accent.
    const Icon = node.role ? ROLE_META[node.role].icon : CircleDashed;
    const vms = vmsIn(node.children);
    icon = <Icon size={15} strokeWidth={1.75} className="shrink-0 text-default-400" aria-hidden />;
    name = (
      <span className={`truncate text-[13px] font-semibold ${node.role ? "text-foreground" : "text-default-500"}`}>
        {node.name}
      </span>
    );
    pill = node.hosts;
    agg = hosts(node.hosts - vms) + (vms ? ` · ${vmCount(vms)}` : "");
  } else {
    icon = <Shuffle size={15} className="shrink-0 text-warning" aria-hidden />;
    name = (
      <span className="min-w-0 truncate rounded-full border border-dashed border-warning/55 px-2 font-mono text-xs font-medium leading-[18px] text-warning">
        {node.label}
      </span>
    );
    agg = t("treeView.anyOfAgg", { vms: vmCount(node.children.length) });
  }
  const label = node.type === "any-of" ? node.label : node.name;

  return (
    <div
      data-row
      onClick={frame.hasChildren ? frame.onToggle : undefined}
      className={`${ROW_GRID} border-b border-foreground/[0.05] px-3 @2xl:pl-4 ${frame.hasChildren ? "cursor-pointer" : ""} ${
        node.type === "site" ? "bg-content2 hover:bg-content2/80" : "hover:bg-foreground/[0.03]"
      } [:focus-visible>&]:ring-1 [:focus-visible>&]:ring-inset [:focus-visible>&]:ring-primary/60`}
    >
      <Guides lines={frame.lines} last={frame.last} depth={frame.depth} />
      <div className={`flex min-w-0 items-center gap-1.5 pr-2 ${frame.compact ? "min-h-7 py-0.5" : "min-h-8 py-1.5"} ${frame.dimmed ? "opacity-50" : ""}`}>
        <Caret frame={frame} label={label} />
        {icon}
        {name}
        {pill !== null && <span className={countPill}>{pill}</span>}
        {node.type === "site" && (
          <span className="@2xl:hidden ml-auto font-mono text-[11px] text-default-400 whitespace-nowrap">{agg}</span>
        )}
      </div>
      <div className={`hidden @2xl:flex items-center min-w-0 pr-2 ${frame.dimmed ? "opacity-50" : ""}`}>
        <span className="truncate font-mono text-[11px] text-default-400">{agg}</span>
      </div>
      <div className="hidden @2xl:block" />
    </div>
  );
}

/** What a node takes from the ones above it. */
interface Ctx {
  depth: number;
  lines: boolean[];
  parentKey: string | null;
  clusterId: string | null;
  inAnyOf: boolean;
  /** The site's colour down its whole subtree (#247); null = no site. */
  band: { color: SiteColor | null | undefined } | null;
}

/** One VISIBLE node, with everything its row needs to be drawn alone. */
interface TreeRow extends TreeItemInfo, Ctx {
  node: TreeNode;
  last: boolean;
  posInSet: number;
  setSize: number;
}

const ROOT: Ctx = { depth: 0, lines: [], parentKey: null, clusterId: null, inAnyOf: false, band: null };

/** A row's height before it is measured, as `HostTreeRow` lays it out: one
 *  20px line per address, beside the name where the tree has its columns, under it where it doesn't. */
function rowHeight(row: TreeRow, compact: boolean, narrow: boolean): number {
  const name = compact ? 29 : 33;
  if (row.node.type !== "host") return name;
  const lines = compact ? 1 : addressLineCount(row.node.host);
  return narrow ? name + lines * 20 + 8 : name + (lines - 1) * 20;
}

/**
 * Tree mode of the hosts list (§3.3): Site → Cluster → node → VM, with the
 * "any of" pseudo-nodes for HA VMs whose current node is unknown. Renders
 * what the page built; the only state here is the keyboard's tab stop.
 * An ARIA tree, flat: every visible node is a `treeitem` holding its row and
 * its inline panel, one after the other in display order, and its level and
 * place among its siblings are said by `aria-level` / `-posinset` /
 * `-setsize`. Flat so that a long tree draws only the rows around the screen
 * (`useRowWindow`, #615).
 */
export function HostTree(props: HostTreeProps) {
  const { t } = useTranslation("hosts");
  const { tree, dimmed, expanded, onToggle, openPanelId, onTogglePanel, density } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const compact = density === "compact";

  // Visible nodes in display order: what is drawn, and what the keyboard
  // walks.
  const items = useMemo(() => {
    const out: TreeRow[] = [];
    const walk = (nodes: TreeNode[], ctx: Ctx) => {
      nodes.forEach((n, i) => {
        const last = i === nodes.length - 1;
        const hasChildren = n.children.length > 0;
        const open = hasChildren && expanded.has(n.key);
        const band = n.type === "site" ? (n.siteId ? { color: n.color } : null) : ctx.band;
        out.push({ ...ctx, node: n, key: n.key, hasChildren, open, last, posInSet: i + 1, setSize: nodes.length, band });
        if (!open) return;
        walk(n.children, {
          depth: ctx.depth + 1,
          lines: ctx.depth ? [...ctx.lines, !last] : [],
          parentKey: n.key,
          clusterId: n.type === "cluster" ? n.clusterId : ctx.clusterId,
          inAnyOf: ctx.inAnyOf || n.type === "any-of",
          band,
        });
      });
    };
    walk(tree, ROOT);
    return out;
  }, [tree, expanded]);
  const keys = useMemo(() => items.map((it) => it.key), [items]);

  // Every node's parent, collapsed branches included: where the tab stop
  // falls back to when its row disappears.
  const parents = useMemo(() => {
    const m = new Map<string, string | null>();
    const walk = (nodes: TreeNode[], parent: string | null) => {
      for (const n of nodes) {
        m.set(n.key, parent);
        walk(n.children, n.key);
      }
    };
    walk(tree, null);
    return m;
  }, [tree]);

  const hostIdOf = useMemo(() => {
    const m = new Map<string, string>();
    const walk = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (n.type === "host") m.set(n.key, n.host.id);
        walk(n.children);
      }
    };
    walk(tree);
    return m;
  }, [tree]);

  const onActivate = useCallback(
    (it: TreeItemInfo) => {
      const hostId = hostIdOf.get(it.key);
      if (hostId) onTogglePanel(hostId);
      else if (it.hasChildren) onToggle(it.key);
    },
    [hostIdOf, onToggle, onTogglePanel]
  );
  const { tabbableKey, onKeyDown, onFocus, onBlur } = useTreeKeyboard({ items, parents, containerRef, onToggle, onActivate });

  // The rows' own breakpoint, read off the tree as their container query does.
  const [narrow, setNarrow] = useState(false);
  const empty = tree.length === 0;
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const read = () => setNarrow(el.clientWidth < TREE_COLUMNS_MIN);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [empty]);
  const estimate = useCallback((i: number) => rowHeight(items[i], compact, narrow), [items, compact, narrow]);
  const { rows, after, windowed, rowRef } = useRowWindow({ keys, estimate, listRef: containerRef, keepKey: tabbableKey });

  const render = (it: TreeRow, index: number) => {
    const n = it.node;
    const frame: RowFrame = {
      depth: it.depth,
      lines: it.lines,
      last: it.last,
      hasChildren: it.hasChildren,
      open: it.open,
      onToggle: () => onToggle(n.key),
      dimmed: dimmed.has(n.key),
      compact,
    };
    const host = n.type === "host" ? n.host : null;
    const label = n.type === "host" ? n.host.hostname : n.type === "any-of" ? n.label : n.name;

    return (
      <div
        key={n.key}
        ref={rowRef}
        data-index={index}
        role="treeitem"
        {...{ [TREE_KEY_ATTR]: n.key }}
        aria-label={label}
        aria-describedby={host ? rowDescribedBy(host, n.children.length) : undefined}
        aria-level={it.depth + 1}
        aria-setsize={it.setSize}
        aria-posinset={it.posInSet}
        aria-expanded={it.hasChildren ? it.open : undefined}
        aria-selected={host ? openPanelId === host.id : undefined}
        tabIndex={tabbableKey === n.key ? 0 : -1}
        className="relative outline-none"
      >
        {/* The site's colour down its whole subtree (#247). */}
        {it.band && <SiteBand color={it.band.color} />}
        {host ? (
          <HostTreeRow
            frame={frame}
            row={host}
            hostsById={props.hostsById}
            groupClusterId={it.clusterId}
            inAnyOf={it.inAnyOf}
            guestCount={host.kind === "physical" ? n.children.length : 0}
            panelOpen={openPanelId === host.id}
            onTogglePanel={() => onTogglePanel(host.id)}
            onEdit={props.onEdit}
            editPending={props.editPendingId === host.id}
            canWrite={props.canChange(host.id)}
            tabbable={tabbableKey === n.key}
          />
        ) : (
          n.type !== "host" && <GroupRow node={n} frame={frame} />
        )}
        {host && openPanelId === host.id && (
          <div className="border-b border-foreground/[0.05]">
            <HostInlinePanel
              row={host}
              hostsById={props.hostsById}
              siteName={props.siteNameById}
              onEdit={props.onEdit}
              canWrite={props.canChange(host.id)}
              editPending={props.editPendingId === host.id}
            />
          </div>
        )}
      </div>
    );
  };

  if (empty) return null;

  return (
    <div className={`${section} @container overflow-hidden`}>
      <div
        aria-hidden
        className={`hidden @2xl:grid ${HEAD_GRID} h-[38px] items-center border-b border-foreground/[0.08] pl-4 pr-3 ${eyebrow}`}
      >
        <span>{t("treeView.head.path")}</span>
        <span>{t("treeView.head.addresses")}</span>
        <span className="text-right">{t("treeView.head.updated")}</span>
      </div>
      <div
        ref={containerRef}
        role="tree"
        aria-label={t("treeView.aria")}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={onBlur}
        className={windowed ? "[overflow-anchor:none]" : undefined}
      >
        {rows.flatMap(({ index, gap }) => {
          const row = render(items[index], index);
          return gap > 0 ? [<div key={`gap:${items[index].key}`} aria-hidden style={{ height: gap }} />, row] : [row];
        })}
        {after > 0 && <div key="gap:end" aria-hidden style={{ height: after }} />}
      </div>
    </div>
  );
}
