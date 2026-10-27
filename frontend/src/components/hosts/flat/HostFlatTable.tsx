/**
 * Flat mode of the hosts list (spec §3.4, exploration A's rows): one dense
 * sortable table, optionally grouped by Site / Cluster / Hypervisor node
 * (`groupHosts`). The page owns every piece of state — sort, collapsed
 * groups, the open panel — so switching Tree ↔ Flat
 * or regrouping never loses it.
 */
import { useMemo, type CSSProperties } from "react";
import { ArrowUp, ChevronDown, Cpu, HardDrive, RefreshCw } from "lucide-react";

import type { HostOverview } from "@/api/schemas";
import { eyebrow, section } from "@/components/common/Section";
import { groupHosts, type GroupBy, type HostGroup, type HostNames } from "@/lib/hostTree";
import { ipToInt } from "@/lib/subnet";
import { ClusterRefChip, type HostsById } from "../parts/HostBits";
import type { SiteNameOf } from "../parts/HostInterfacesTable";
import { addressLines } from "../parts/HostAddresses";
import { HostFlatRow, type FlatColumns, type FlatDensity } from "./HostFlatRow";
import { plural } from "@/lib/utils";

export type { FlatDensity } from "./HostFlatRow";

export type HostSortKey = "hostname" | "site" | "cluster" | "ip" | "mac" | "updated";
export interface HostSort {
  key: HostSortKey;
  dir: "asc" | "desc";
}

export interface HostFlatTableProps {
  /** Already filtered by the page (search, pills, site scope). */
  rows: HostOverview[];
  groupBy: GroupBy;
  sort: HostSort;
  onSortChange: (sort: HostSort) => void;
  /** Keys of the collapsed groups (`HostGroup.key`). */
  collapsed: ReadonlySet<string>;
  onToggleGroup: (key: string) => void;
  openPanelId: string | null;
  onTogglePanel: (hostId: string) => void;
  /** The UNFILTERED overview by id: node names, guests, placement. */
  hostsById: HostsById;
  /** Site id → name (same resolver the inline panel takes). Keep it stable. */
  siteNameById: SiteNameOf;
  density: FlatDensity;
  canWrite: boolean;
  onEdit: (row: HostOverview) => void;
  /** Host whose editor is waiting on its pickers (its pencil spins). */
  editPendingId: string | null;
  /** Columns left out on top of the grouping's own rule: the Split view's
   *  narrow detail pane drops what its navigator already says (#260). */
  hide?: readonly (keyof FlatColumns)[];
}

const natural = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** The value a row sorts by; `null` always sorts last, whatever the
 *  direction (an IP-less host is not "smaller" than 0.0.0.0). */
/** Cluster sort key: `rank` 0 = membership, 1 = known only through the
 *  VM's nodes (derived), so a derived-only VM follows the members of the
 *  cluster of that name. Structured, not a `~` prefix: `localeCompare`
 *  puts punctuation before letters. */
type ClusterKey = { name: string; rank: 0 | 1 };
type SortVal = string | number | ClusterKey | null;

function sortValue(row: HostOverview, key: HostSortKey, siteName: SiteNameOf): SortVal {
  switch (key) {
    case "hostname":
      return row.hostname;
    case "site":
      return row.site_id ? (siteName(row.site_id) ?? null) : null;
    case "cluster":
      if (row.cluster) return { name: row.cluster.name, rank: 0 };
      return row.derived_cluster ? { name: row.derived_cluster.name, rank: 1 } : null;
    case "ip": {
      // The backend sends interfaces by integer IP, IP-less last: the first
      // one with an address is the host's lowest. IPv4 only, like the model.
      const ip = row.interfaces.find((i) => i.ip)?.ip;
      const n = ip ? ipToInt(ip) : Number.NaN;
      return Number.isNaN(n) ? null : n;
    }
    case "mac":
      // The MAC of the line the row leads with (its first address), as the
      // MAC column draws it.
      return addressLines(row, "one").shown[0]?.mac ?? null;
    case "updated": {
      const t = Date.parse(row.updated_at);
      return Number.isNaN(t) ? null : t;
    }
  }
}

function makeCompare(sort: HostSort, siteName: SiteNameOf) {
  const sign = sort.dir === "asc" ? 1 : -1;
  return (a: HostOverview, b: HostOverview) => {
    const A = sortValue(a, sort.key, siteName);
    const B = sortValue(b, sort.key, siteName);
    const tie = natural(a.hostname, b.hostname) || natural(a.id, b.id);
    if (A === null || B === null) return A === B ? tie : A === null ? 1 : -1;
    let r: number;
    if (typeof A === "number" && typeof B === "number") r = A - B;
    else if (typeof A === "object" && typeof B === "object") r = natural(A.name, B.name) || A.rank - B.rank;
    else r = natural(String(A), String(B));
    return r * sign || tie;
  };
}

/** Everything a group contains, nested guests included. */
function groupCounts(g: HostGroup) {
  const all = [...g.rows, ...[...(g.nested?.values() ?? [])].flat()];
  return { hosts: all.length, vms: all.filter((h) => h.kind === "virtual").length };
}


/** Hostname takes what the fixed columns leave, never less than this: the
 *  table's min width is this plus the visible fixed widths (it scrolls
 *  sideways below that), so no viewport squeezes the hostname away. All
 *  columns fit a 1440 screen without scrolling. */
const HOSTNAME_MIN = 180;
const NO_HIDE: readonly (keyof FlatColumns)[] = [];

const COLUMNS: { id: keyof FlatColumns | "hostname"; label: string; sort?: HostSortKey; width?: number }[] = [
  { id: "hostname", label: "Hostname", sort: "hostname" },
  { id: "site", label: "Site", sort: "site", width: 100 },
  { id: "cluster", label: "Cluster", sort: "cluster", width: 120 },
  { id: "runsOn", label: "Runs on", width: 120 },
  { id: "addresses", label: "Addresses", sort: "ip", width: 236 },
  { id: "mac", label: "MAC", sort: "mac", width: 138 },
  { id: "labels", label: "Labels", width: 104 },
  // Wide enough for the three row actions drawn over it on hover.
  { id: "updated", label: "Updated", sort: "updated", width: 100 },
];

function GroupHeader({
  group,
  groupBy,
  open,
  colSpan,
  onToggle,
}: {
  group: HostGroup;
  groupBy: GroupBy;
  open: boolean;
  colSpan: number;
  onToggle: (key: string) => void;
}) {
  const { hosts, vms } = groupCounts(group);
  const node = group.nested ? group.rows[0] : undefined;
  const anyOf = group.key.startsWith("anyof:");
  const agg = node
    ? `${plural(vms, "VM")}${group.failover ? ` · +${group.failover} HA` : ""}`
    : anyOf
      ? `${plural(vms, "VM")} · HA`
      : `${plural(hosts, "host")}${vms ? ` · ${plural(vms, "VM")}` : ""}`;
  const mono = groupBy === "node" || groupBy === "cluster";
  return (
    <tr className="max-md:block">
      <td colSpan={colSpan} className="max-md:block bg-content2 px-3 py-1 max-md:px-4 border-b border-foreground/[0.08]">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => onToggle(group.key)}
          className="flex w-full items-center gap-2.5 py-1.5 text-left rounded-lg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
        >
          <ChevronDown size={14} className={`shrink-0 text-default-400 transition-transform ${open ? "" : "-rotate-90"}`} aria-hidden />
          <span className={`truncate text-foreground ${mono ? "font-mono text-[13px] font-medium" : "text-sm font-semibold"}`}>
            {group.label}
          </span>
          {group.sub && !node && <span className="max-md:hidden text-xs text-default-400 truncate">{group.sub}</span>}
          <span className="shrink-0 rounded-full border border-foreground/[0.10] px-1.5 font-mono text-[11px] leading-4 text-default-400 tabular-nums">
            {hosts}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-2.5 font-mono text-[11px] text-default-400 tabular-nums">
            {agg}
            {node?.cluster && (
              <span className="max-md:hidden">
                <ClusterRefChip cluster={node.cluster} />
              </span>
            )}
          </span>
        </button>
      </td>
    </tr>
  );
}

export function HostFlatTable({
  rows,
  groupBy,
  sort,
  onSortChange,
  collapsed,
  onToggleGroup,
  openPanelId,
  onTogglePanel,
  hostsById,
  siteNameById,
  density,
  canWrite,
  onEdit,
  editPendingId,
  hide = NO_HIDE,
}: HostFlatTableProps) {
  // The column the grouping already states is hidden (§3.4). Memoised: the
  // rows are memo'd and compare it by reference.
  const cols = useMemo<FlatColumns>(() => {
    const c: FlatColumns = {
      site: groupBy !== "site",
      cluster: true,
      runsOn: groupBy !== "node",
      addresses: true,
      mac: true,
      labels: true,
      updated: true,
    };
    for (const k of hide) c[k] = false;
    return c;
  }, [groupBy, hide]);
  const visible = COLUMNS.filter((c) => c.id === "hostname" || cols[c.id]);
  const colSpan = visible.length;
  const minWidth = HOSTNAME_MIN + visible.reduce((sum, c) => sum + (c.width ?? 0), 0);

  const groups = useMemo(() => {
    const sites = new Map<string, { name: string }>();
    for (const r of rows) {
      const name = r.site_id && !sites.has(r.site_id) ? siteNameById(r.site_id) : undefined;
      if (r.site_id && name !== undefined) sites.set(r.site_id, { name });
    }
    const names: HostNames = new Map(hostsById);
    const cmp = makeCompare(sort, siteNameById);
    // Group order is groupHosts' (named groups by name, the catch-all last);
    // the sort applies inside each group, and to a node's guests.
    return groupHosts(rows, groupBy, sites, names).map((g) => ({
      ...g,
      rows: [...g.rows].sort(cmp),
      nested: g.nested && new Map([...g.nested].map(([id, vms]) => [id, [...vms].sort(cmp)])),
    }));
  }, [rows, groupBy, sort, siteNameById, hostsById]);

  const toggleSort = (key: HostSortKey) =>
    onSortChange(
      sort.key === key
        ? { key, dir: sort.dir === "asc" ? "desc" : "asc" }
        : // Most recent first is the useful start for Updated.
          { key, dir: key === "updated" ? "desc" : "asc" }
    );

  const rowProps = { cols, colSpan, hostsById, siteName: siteNameById, density, canWrite, onEdit, onTogglePanel };
  // The legend explains only the glyphs on screen: "mirrored" exists only
  // when an integration fills some row (#190).
  const anyMirrored = useMemo(() => rows.some((r) => r.external_source != null), [rows]);

  return (
    <div className={`${section} overflow-hidden`}>
      <div className="md:overflow-x-auto">
        <table
          className="max-md:block w-full md:min-w-(--flat-min) table-fixed border-separate border-spacing-0 text-sm"
          style={{ "--flat-min": `${minWidth}px` } as CSSProperties}
        >
          <colgroup className="max-md:hidden">
            {visible.map((c) => (
              <col key={c.id} style={c.width ? { width: c.width } : undefined} />
            ))}
          </colgroup>
          <thead className="max-md:hidden">
            <tr>
              {visible.map((c) => {
                const active = c.sort !== undefined && sort.key === c.sort;
                return (
                  <th
                    key={c.id}
                    scope="col"
                    aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                    className={`h-10 whitespace-nowrap border-b border-foreground/[0.08] px-3 text-left ${eyebrow}`}
                  >
                    {c.sort ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(c.sort!)}
                        className={`group/sort inline-flex items-center gap-1 rounded py-1 uppercase tracking-[inherit] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50 ${active ? "text-foreground" : ""}`}
                      >
                        {c.label}
                        <ArrowUp
                          size={12}
                          aria-hidden
                          className={`transition ${active ? "opacity-100" : "opacity-0 group-hover/sort:opacity-50"} ${active && sort.dir === "desc" ? "rotate-180" : ""}`}
                        />
                      </button>
                    ) : (
                      c.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          {rows.length === 0 && (
            <tbody className="max-md:block">
              <tr className="max-md:block">
                <td colSpan={colSpan} className="max-md:block px-4 py-10 text-center text-sm text-default-400">
                  No hosts to show.
                </td>
              </tr>
            </tbody>
          )}
          {groups.map((g) => {
            const open = !collapsed.has(g.key);
            return (
              <tbody key={g.key} className="max-md:block">
                {groupBy !== "none" && (
                  <GroupHeader group={g} groupBy={groupBy} open={open} colSpan={colSpan} onToggle={onToggleGroup} />
                )}
                {open &&
                  g.rows.flatMap((row, idx) => {
                    const guests = g.nested?.get(row.id) ?? [];
                    const own = (h: HostOverview, tree: "mid" | "last" | null, isNode = false) => (
                      <HostFlatRow
                        key={h.id}
                        {...rowProps}
                        row={h}
                        tree={tree}
                        isNode={isNode}
                        open={openPanelId === h.id}
                        editPending={editPendingId === h.id}
                      />
                    );
                    // An "any of" group has no node row: its header is the
                    // pseudo-node, so its VMs hang from it with the line.
                    const line = g.key.startsWith("anyof:") ? (idx === g.rows.length - 1 ? "last" : "mid") : null;
                    return [
                      // The node a node group is about, even with no
                      // current guests (it can still take failovers).
                      own(row, line, g.nested !== undefined),
                      ...guests.map((vm, i) => own(vm, i === guests.length - 1 ? "last" : "mid")),
                    ];
                  })}
              </tbody>
            );
          })}
        </table>
      </div>
      <div className="max-md:hidden flex flex-wrap items-center gap-4 px-4 py-2.5 border-t border-foreground/[0.08] text-[11px] text-default-400">
        <span className="inline-flex items-center gap-1.5"><HardDrive size={12} aria-hidden />physical</span>
        <span className="inline-flex items-center gap-1.5"><Cpu size={12} className="text-secondary" aria-hidden />virtual</span>
        {anyMirrored && (
          <span className="inline-flex items-center gap-1.5"><RefreshCw size={12} className="text-secondary" aria-hidden />mirrored by an integration</span>
        )}
        <span className="inline-flex items-center gap-1.5">
          <i className="inline-block w-3.5 border-t border-dashed border-default-400" aria-hidden />
          derived hypervisor cluster
        </span>
      </div>
    </div>
  );
}
