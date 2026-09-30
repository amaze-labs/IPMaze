import { useEffect, useMemo, useRef } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Cable, Cpu, HardDrive, Router, Waypoints, type LucideIcon } from "lucide-react";

import type { AddressKind, Network, NetworkAddress } from "@/api/schemas";
import { CopyableValue } from "@/components/common/CopyableValue";
import { ToggleSwitch } from "@/components/ui/fields";
import { clusterColor } from "@/lib/clusterColor";
import { blockCount, blockRange } from "@/lib/ipSearch";
import { intToIp, ipToInt } from "@/lib/subnet";

/**
 * Where a row leads: hosts win over VIPs, VIPs over appliances. Appliances
 * have no detail route yet, so they link to the list. `null` for reserved
 * and bare gateway rows — nothing to open.
 */
export function rowLinkTarget(row: NetworkAddress): string | null {
  if (row.host_id) return `/hosts/${row.host_id}`;
  if (row.vip_id) return `/vips/${row.vip_id}`;
  // No appliance detail route yet — link to the appliances list.
  if (row.appliance_id) return `/appliances`;
  return null;
}

/** Status chip look per address kind. Categorical colours never follow the
 *  accent (VIP pink, appliance orange); gateway is a foreground outline, never
 *  a colour, so it stays distinct from all of them whatever accent the user
 *  picked. */
export const KIND_META: Record<AddressKind, { label: string; className: string }> = {
  reserved: { label: "Reserved", className: "border-warning/35 bg-warning/10 text-warning" },
  gateway: { label: "Gateway", className: "border-foreground/50 bg-transparent text-foreground" },
  host: { label: "Host", className: "border-success/35 bg-success/10 text-success" },
  vip: { label: "VIP", className: "border-vip/35 bg-vip/10 text-vip" },
  appliance: { label: "Appliance", className: "border-appliance/35 bg-appliance/10 text-appliance" },
};

/** Solid fill per address kind, plus the unowned DHCP pool and free: one
 *  map for the address-map cells, its legend and the utilization bar, so the
 *  three always agree. `gateway` is the bar's segment; on the map a gateway
 *  cell is hollow instead (a foreground ring and dot, drawn there). */
export const KIND_FILL: Record<AddressKind | "pool" | "free", string> = {
  host: "bg-success",
  vip: "bg-vip",
  appliance: "bg-appliance",
  gateway: "bg-foreground/70",
  reserved: "bg-warning",
  pool: "bg-secondary/30",
  free: "bg-content3",
};

const CHIP =
  "inline-flex items-center h-5 px-2 rounded-full border text-[10px] uppercase tracking-wider font-medium whitespace-nowrap";

/** Kind chip, plus a "+ GW" outline chip when the row also sits at the gateway. */
export function KindChips({ row }: { row: NetworkAddress }) {
  const meta = KIND_META[row.kind];
  return (
    <span className="inline-flex items-center gap-1">
      <span className={`${CHIP} ${meta.className}`}>{meta.label}</span>
      {row.gateway && row.kind !== "gateway" && (
        <span className={`${CHIP} ${KIND_META.gateway.className}`}>+ GW</span>
      )}
    </span>
  );
}

/** Icon for the owner of an address. */
export function ownerIcon(row: NetworkAddress): LucideIcon {
  if (row.kind === "vip") return Waypoints;
  if (row.kind === "appliance" || row.kind === "gateway") return Router;
  return row.host_kind === "virtual" ? Cpu : HardDrive;
}

/** Border-only cluster chip, coloured from the cluster id. */
export function ClusterChip({ cluster }: { cluster: { id: string; name: string } }) {
  const color = clusterColor(cluster.id);
  return (
    <span
      className="inline-flex items-center h-5 px-2 rounded-full border text-[9px] uppercase tracking-wider font-medium whitespace-nowrap"
      style={{ borderColor: color.borderColor, color: color.color }}
    >
      {cluster.name}
    </span>
  );
}

/** A table row: an allocated address, or (with Show free) an unowned one of
 *  the current block. `inPool` marks the unowned addresses inside the DHCP
 *  pool: they are not free (next-ip never hands them out). */
type Row =
  | { type: "addr"; ip: string; row: NetworkAddress }
  | { type: "free"; ip: string; inPool: boolean };

const dash = <span className="text-default-400/60 text-xs">—</span>;

export interface AddressTableProps {
  network: Network;
  addresses: NetworkAddress[];
  highlightIp: string | null;
  showFree: boolean;
  onShowFreeChange: (v: boolean) => void;
  /** Index of the /24 block whose free addresses Show free lists. */
  block: number;
  /** Addresses still loading: draws skeleton rows under the header. */
  loading?: boolean;
}

export default function AddressTable({
  network,
  addresses,
  highlightIp,
  showFree,
  onShowFreeChange,
  block,
  loading = false,
}: AddressTableProps) {
  const allocated = useMemo(() => addresses.filter((a) => a.kind !== "reserved"), [addresses]);
  // IPv6 has no blocks, so there is nothing to enumerate for Show free.
  const canShowFree = blockCount(network.subnet) > 0;

  const rows = useMemo<Row[]>(() => {
    const own: Row[] = addresses.map((row) => ({ type: "addr", ip: row.ip, row }));
    if (!showFree || !canShowFree) return own;
    const { startInt, endInt } = blockRange(network.subnet, block);
    const taken = new Set(addresses.map((a) => ipToInt(a.ip)));
    const poolStart = network.dhcp_start ? ipToInt(network.dhcp_start) : Number.NaN;
    const poolEnd = network.dhcp_end ? ipToInt(network.dhcp_end) : Number.NaN;
    const free: Row[] = [];
    // One block is at most 256 addresses: the enumeration is bounded.
    for (let n = startInt; n <= endInt; n++) {
      if (taken.has(n)) continue;
      free.push({ type: "free", ip: intToIp(n), inPool: n >= poolStart && n <= poolEnd });
    }
    return [...own, ...free].sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip));
  }, [addresses, showFree, canShowFree, network.subnet, network.dhcp_start, network.dhcp_end, block]);

  // A map click or a search hit on an unowned address of the current block
  // has no row until Show free is on: turn it on so the row exists. Once per
  // highlight (and block): `showFree` is deliberately not a trigger, so a
  // user switching it off again wins until the next highlight.
  const autoShownFor = useRef<string | null>(null);
  useEffect(() => {
    if (!highlightIp) {
      autoShownFor.current = null;
      return;
    }
    if (!canShowFree || loading) return;
    const key = `${highlightIp}|${block}`;
    if (autoShownFor.current === key) return;
    if (addresses.some((a) => a.ip === highlightIp)) return;
    const n = ipToInt(highlightIp);
    const { startInt, endInt } = blockRange(network.subnet, block);
    if (n < startInt || n > endInt) return;
    autoShownFor.current = key;
    onShowFreeChange(true);
  }, [highlightIp, canShowFree, loading, addresses, network.subnet, block, onShowFreeChange]);

  // Scroll the highlighted row into view once per highlight, as soon as the
  // row exists (it may appear a render later, after Show free kicks in).
  const scrolledTo = useRef<string | null>(null);
  useEffect(() => {
    if (!highlightIp) {
      scrolledTo.current = null;
      return;
    }
    if (scrolledTo.current === highlightIp) return;
    // Desktop table row and phone list item both exist; scroll the visible one.
    const candidates = [
      document.getElementById(`addr-${highlightIp}`),
      document.getElementById(`addr-m-${highlightIp}`),
    ];
    const el = candidates.find((c) => c && c.offsetParent !== null);
    if (!el) return;
    scrolledTo.current = highlightIp;
    el.scrollIntoView({ block: "nearest" });
  }, [highlightIp, rows]);

  return (
    // The query container for the table/list switch below.
    <div className="@container">
      <div className="flex items-center gap-3 px-4 md:px-6 pt-5 pb-3">
        <h3 className="text-sm font-medium">Addresses</h3>
        <span className="text-xs text-default-400 font-mono tabular-nums">
          {allocated.length} allocated
        </span>
        {canShowFree && (
          <ToggleSwitch
            size="sm"
            isSelected={showFree}
            onValueChange={onShowFreeChange}
            aria-label="Show free addresses"
            className="ml-auto"
          >
            <span className="text-xs text-default-500">Show free</span>
          </ToggleSwitch>
        )}
      </div>

      {loading ? (
        <div className="px-4 md:px-6 pb-6 flex flex-col gap-2" aria-busy="true" aria-label="Loading addresses">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="h-8 rounded-medium bg-content2/60 animate-pulse" />
          ))}
        </div>
      ) : (
        <>
          {/* Narrow PANE (phones, and laptops once the sidebar and the list
              pane have taken their share): compact rows. A container query,
              not a viewport one: at 1280px the pane is ~640px. */}
          <ul className="@xl:hidden divide-y divide-foreground/[0.05] border-t border-foreground/[0.06]">
            {rows.length === 0 && (
              <li className="py-10 text-center text-sm text-default-500">No allocated addresses.</li>
            )}
            {rows.map((r) => (
              <MobileRow key={r.ip} r={r} highlighted={r.ip === highlightIp} />
            ))}
          </ul>

          {/* The table drops MAC, then Notes, as the pane narrows, so Host
              (the flexible column) keeps its room. */}
          <table aria-label="Addresses" className="hidden @xl:table w-full table-fixed text-[13px] border-collapse">
            <thead>
              <tr>
                {COLUMNS.map((c) => (
                  <th
                    key={c.label}
                    // Sticks under the pane's own sticky header strip, whose
                    // height the pane publishes as --detail-head.
                    className={`sticky top-[var(--detail-head,0px)] z-[5] bg-background text-left text-[11px] font-medium text-default-400 py-2 border-b border-foreground/[0.08] whitespace-nowrap ${c.th} ${c.cell}`}
                  >
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={COLUMNS.length} className="py-10 text-center text-sm text-default-500">
                    No allocated addresses.
                  </td>
                </tr>
              )}
              {rows.map((r) => (
                <TableRow key={r.ip} r={r} highlighted={r.ip === highlightIp} />
              ))}
            </tbody>
          </table>
        </>
      )}

      {network.dhcp_start && (
        <p className="px-4 md:px-6 pt-3 pb-8 text-xs text-default-400">
          DHCP leases are not listed: a DHCP interface has no address in IPMaze.
        </p>
      )}
    </div>
  );
}

/**
 * The table's columns. `th` carries the width (table-fixed takes it from the
 * header row); `cell` is shared by the header and every body cell, so a
 * hidden column hides whole and the outer 24px gutter moves to whichever
 * column is last at that pane width. Host has no width: it takes the rest.
 */
const COLUMNS = [
  { label: "IP", th: "w-[150px]", cell: "pl-6 pr-3" },
  { label: "Status", th: "w-[128px]", cell: "px-3" },
  { label: "Host", th: "", cell: "px-3" },
  { label: "Interface", th: "w-[108px] @3xl:w-[96px]", cell: "pl-3 pr-6 @3xl:pr-3" },
  { label: "MAC", th: "w-[172px] @4xl:w-[160px]", cell: "hidden @3xl:table-cell pl-3 pr-6 @4xl:pr-3" },
  { label: "Notes", th: "w-[18%]", cell: "hidden @4xl:table-cell pl-3 pr-6" },
] as const;
const [C_IP, C_STATUS, C_HOST, C_IFACE, C_MAC, C_NOTES] = COLUMNS.map((c) => `py-1.5 ${c.cell}`);

// Scroll margin keeps a scrolled-to row clear of the sticky strip + thead.
const SCROLL_MARGIN = "scroll-mt-[calc(var(--detail-head,0px)+2.5rem)]";

/** Chip for an unowned address: inside the DHCP pool, or free. */
export function FreeChip({ inPool }: { inPool: boolean }) {
  return inPool ? (
    <span className={`${CHIP} border-secondary/30 bg-secondary/10 text-secondary`}>DHCP pool</span>
  ) : (
    <span className={`${CHIP} border-foreground/[0.1] bg-foreground/[0.03] text-default-400`}>Free</span>
  );
}

function TableRow({ r, highlighted }: { r: Row; highlighted: boolean }) {
  const navigate = useNavigate();
  const hl = highlighted ? " bg-primary/[0.08]" : "";

  if (r.type === "free") {
    return (
      <tr id={`addr-${r.ip}`} className={`${SCROLL_MARGIN} border-b border-foreground/[0.04] text-default-400${hl}`}>
        <td className={C_IP}>
          <CopyableValue value={r.ip} kind="IP" className="font-mono tabular-nums" />
        </td>
        <td className={C_STATUS}>
          <FreeChip inPool={r.inPool} />
        </td>
        <td className={C_HOST}>{dash}</td>
        <td className={C_IFACE}>{dash}</td>
        <td className={C_MAC}>{dash}</td>
        <td className={C_NOTES}>{dash}</td>
      </tr>
    );
  }

  const row = r.row;
  const linkTo = rowLinkTarget(row);
  const Icon = ownerIcon(row);
  const notes = row.label ?? row.model;

  // A <tr> can't be wrapped in a <Link> (invalid HTML), so the row
  // replicates browser-link semantics:
  //   - left click             → navigate same tab
  //   - ctrl/meta + left click → new tab (window.open)
  //   - middle click           → new tab (via onAuxClick + button=1)
  const handleClick = (e: React.MouseEvent<HTMLTableRowElement>) => {
    if (!linkTo) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      window.open(linkTo, "_blank", "noopener,noreferrer");
      return;
    }
    navigate(linkTo);
  };
  const handleAuxClick = (e: React.MouseEvent<HTMLTableRowElement>) => {
    if (!linkTo) return;
    if (e.button === 1) {
      e.preventDefault();
      window.open(linkTo, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <tr
      id={`addr-${row.ip}`}
      className={
        `${SCROLL_MARGIN} border-b border-foreground/[0.04]` +
        (linkTo ? " cursor-pointer hover:bg-content1 transition-colors" : "") +
        hl
      }
      onClick={linkTo ? handleClick : undefined}
      onAuxClick={linkTo ? handleAuxClick : undefined}
    >
      <td className={C_IP}>
        <CopyableValue value={row.ip} kind="IP" className="font-mono text-foreground tabular-nums" />
      </td>
      <td className={C_STATUS}>
        <KindChips row={row} />
      </td>
      <td className={C_HOST}>
        {row.hostname ? (
          <div className="flex items-center gap-2 min-w-0">
            <Icon size={13} className="text-default-400 shrink-0" />
            {linkTo ? (
              // The row's click is for the mouse; this link is what Tab
              // reaches. It stops the event so the row does not open the
              // target a second time (ctrl-click would open two tabs).
              <Link
                to={linkTo}
                onClick={(e) => e.stopPropagation()}
                onAuxClick={(e) => e.stopPropagation()}
                title={row.hostname}
                className="font-medium truncate rounded-small hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                {row.hostname}
              </Link>
            ) : (
              <span className="font-medium truncate" title={row.hostname}>
                {row.hostname}
              </span>
            )}
            {row.cluster && <ClusterChip cluster={row.cluster} />}
          </div>
        ) : linkTo ? (
          <Link
            to={linkTo}
            onClick={(e) => e.stopPropagation()}
            onAuxClick={(e) => e.stopPropagation()}
            className="text-xs text-default-400 rounded-small hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          >
            Open
          </Link>
        ) : (
          dash
        )}
      </td>
      <td className={C_IFACE}>
        {row.interface ? (
          <span className="font-mono text-xs truncate block">{row.interface}</span>
        ) : (
          dash
        )}
      </td>
      <td className={C_MAC}>
        {row.mac ? (
          <CopyableValue
            value={row.mac}
            kind="MAC"
            className="font-mono text-xs text-default-500 tabular-nums"
          />
        ) : (
          dash
        )}
      </td>
      <td className={C_NOTES}>
        {notes ? (
          <span className="block truncate text-xs text-default-400" title={notes}>
            {notes}
          </span>
        ) : (
          dash
        )}
      </td>
    </tr>
  );
}

function MobileRow({ r, highlighted }: { r: Row; highlighted: boolean }) {
  const hl = highlighted ? " bg-primary/[0.08]" : "";

  if (r.type === "free") {
    return (
      <li id={`addr-m-${r.ip}`} className={`${SCROLL_MARGIN} px-4 py-2.5 flex items-center justify-between gap-2${hl}`}>
        <CopyableValue value={r.ip} kind="IP" className="font-mono tabular-nums text-sm text-default-400" />
        <FreeChip inPool={r.inPool} />
      </li>
    );
  }

  const row = r.row;
  const linkTo = rowLinkTarget(row);
  const Icon = ownerIcon(row);
  const body = (
    <div className="px-4 py-2.5 flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <CopyableValue value={row.ip} kind="IP" className="font-mono text-foreground tabular-nums text-sm" />
        <KindChips row={row} />
      </div>
      {(row.hostname || row.interface || row.label) && (
        <div className="flex items-center gap-2 text-[11px] text-default-500 min-w-0">
          {row.hostname && (
            <span className="inline-flex items-center gap-1 min-w-0">
              <Icon size={11} className="text-default-400 shrink-0" />
              <span className="truncate text-foreground/80">{row.hostname}</span>
            </span>
          )}
          {row.interface && (
            <span className="inline-flex items-center gap-1 min-w-0">
              <Cable size={11} className="text-default-400 shrink-0" />
              <span className="font-mono truncate">{row.interface}</span>
            </span>
          )}
          {!row.hostname && row.label && <span className="truncate">{row.label}</span>}
          {row.cluster && <ClusterChip cluster={row.cluster} />}
        </div>
      )}
    </div>
  );

  return (
    <li id={`addr-m-${row.ip}`} className={`${SCROLL_MARGIN}${hl}`}>
      {linkTo ? (
        <Link to={linkTo} className="block hover:bg-foreground/[0.04] transition-colors">
          {body}
        </Link>
      ) : (
        body
      )}
    </li>
  );
}
