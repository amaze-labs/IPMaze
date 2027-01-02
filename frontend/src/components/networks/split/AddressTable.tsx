import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Bookmark, Cable, Cpu, Globe, HardDrive, Router, Smartphone, Waypoints, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { AddressKind, Network, NetworkAddress } from "@/api/schemas";
import i18n from "@/i18n";
import { ClusterChip } from "@/components/common/ClusterChip";
import { Chip } from "@/components/common/Chip";
import { CopyableValue } from "@/components/common/CopyableValue";
import { TableGap } from "@/components/common/WindowGap";
import { ToggleSwitch } from "@/components/ui/fields";
import { blockCount, blockRange } from "@/lib/ipSearch";
import { HiddenEnd } from "@/components/common/HiddenEnd";
import { isUnassignedPublic, ownerHidden } from "@/lib/publicAddresses";
import { intToIp, ipToInt } from "@/lib/subnet";
import { useRowWindow } from "@/lib/useRowWindow";

/**
 * Where a row leads: hosts win over VIPs, VIPs over appliances. Appliances
 * have no detail route yet, so they link to the list. `null` for reserved
 * and bare gateway rows — nothing to open. A public address nobody has leads
 * to the network's site, where it is recorded.
 */
export function rowLinkTarget(row: NetworkAddress, siteId?: string | null): string | null {
  if (isUnassignedPublic(row)) return siteId ? `/sites/${siteId}` : null;
  if (row.host_id) return `/hosts/${row.host_id}`;
  if (row.vip_id) return `/vips/${row.vip_id}`;
  if (row.appliance_id) return `/appliances/${row.appliance_id}`;
  return null;
}

// Moved to common (the hosts list uses it too); re-exported for the map.
export { ClusterChip } from "@/components/common/ClusterChip";

/** Status chip look per address kind. Categorical colours never follow the
 *  accent (VIP pink, appliance orange); gateway is a foreground outline, never
 *  a colour, so it stays distinct from all of them whatever accent the user
 *  picked. Reserved is not an owner, so it is neutral grey, not a hue (the
 *  light warning amber read as the appliance orange). Text goes through the
 *  `-fg` tokens: the fills are too pale as text on white. */
const KIND_META: Record<AddressKind, { className: string }> = {
  reserved: { className: "border-default-400/40 bg-default-400/10 text-default-500" },
  gateway: { className: "border-foreground/50 bg-transparent text-foreground" },
  host: { className: "border-success/35 bg-success/10 text-success-fg" },
  vip: { className: "border-vip/35 bg-vip/10 text-vip-fg" },
  appliance: { className: "border-appliance/35 bg-appliance/10 text-appliance-fg" },
  // Kept for later (#246): not an owner either, so neutral like reserved —
  // dashed, because nothing is there yet.
  reservation: { className: "border-dashed border-default-400/70 bg-transparent text-default-500" },
  // A mesh member with no host (#401): a node on the range like a host's
  // interface, so the host green, dashed — it has no host page.
  member: { className: "border-dashed border-success/45 bg-success/5 text-success-fg" },
};

/** The kind's label ("Host", "Reserved", …). */
export const kindLabel = (kind: AddressKind) => i18n.t(`networks:kinds.${kind}`);

/** Solid fill per address kind, plus the unowned DHCP pool and free: one
 *  map for the address-map cells, its legend and the utilization bar, so the
 *  three always agree. `gateway` is the bar's segment; on the map a gateway
 *  cell is hollow instead (a foreground ring and dot, drawn there). `dhcp` is
 *  the bar's leased part of the pool (#163): DHCP clients have no address, so
 *  the map has no cell for them. */
export const KIND_FILL: Record<AddressKind | "dhcp" | "pool" | "free", string> = {
  host: "bg-success",
  vip: "bg-vip",
  appliance: "bg-appliance",
  gateway: "bg-foreground/70",
  // Neutral, not a hue; dimmer in dark so it never reads as the gateway's
  // foreground/70 segment in the bar.
  reserved: "bg-default-400 dark:bg-default-400/55",
  // A reservation is striped (#732): the place is taken, nothing is in it.
  // Neutral like `reserved`, and apart from free at 8px as well.
  // The edge is an inset ring: globals.css drops the outline of every button,
  // and a cell of the map is one.
  reservation:
    "[--stripe:var(--color-default-500)] dark:[--stripe:var(--color-default-400)] bg-content3 " +
    "bg-[repeating-linear-gradient(135deg,var(--stripe)_0_1.5px,transparent_1.5px_4px)] " +
    "inset-ring-1 inset-ring-(--stripe)",
  member: "bg-success/60",
  dhcp: "bg-secondary",
  pool: "bg-secondary/45 dark:bg-secondary/30",
  free: "bg-content3",
};

/** A host on a DHCP reservation (#607), drawn with `RESERVED_SPLIT`. */
export const isDhcpReserved = (row: NetworkAddress) => row.kind === "host" && row.addressing === "reserved";

/** Kind chip, plus "+ DHCP" on a DHCP reservation (#607) and a "+ GW" outline
 *  chip when the row also sits at the gateway. */
export function KindChips({ row }: { row: NetworkAddress }) {
  const { t } = useTranslation("networks");
  const meta = KIND_META[row.kind];
  return (
    // Wraps rather than spill into the Host column if a pair outgrows it.
    <span className="inline-flex max-w-full flex-wrap items-center gap-1">
      <Chip uppercase className={meta.className}>
        {t(isUnassignedPublic(row) ? "kinds.publicAddress" : `kinds.${row.kind}`)}
      </Chip>
      {isDhcpReserved(row) && (
        <Chip uppercase tone="secondary" title={t("table.dhcpReservation")}>
          {t("table.dhcp")}
        </Chip>
      )}
      {row.gateway && row.kind !== "gateway" && (
        <Chip uppercase className={KIND_META.gateway.className}>
          {t("table.gw")}
        </Chip>
      )}
    </span>
  );
}

/** Icon for the owner of an address. */
export function ownerIcon(row: NetworkAddress): LucideIcon {
  if (isUnassignedPublic(row)) return Globe;
  if (row.kind === "reservation") return Bookmark;
  if (row.kind === "member") return row.appliance_id ? Router : Smartphone;
  if (row.kind === "vip") return Waypoints;
  if (row.kind === "appliance" || row.kind === "gateway") return Router;
  return row.host_kind === "virtual" ? Cpu : HardDrive;
}

/** A table row: an allocated address, or (with Show free) an unowned one of
 *  the current block. `inPool` marks the unowned addresses inside the DHCP
 *  pool: they are not free (next-ip never hands them out). */
type Row =
  | { type: "addr"; ip: string; row: NetworkAddress }
  | { type: "free"; ip: string; inPool: boolean };

const dash = <span className="text-default-400/60 text-xs">—</span>;

/** From this pane width (Tailwind's `@xl`) the addresses are a table, below
 *  it compact rows. */
const TABLE_FROM_REM = 36;
/** A row's height before it is measured. */
const TABLE_ROW_HEIGHT = 34;
const LIST_ROW_HEIGHT = 62;

/** Whether the PANE is wide enough for the table (not the viewport: at 1280px
 *  the pane is ~640px). Read here and not with a container query, because
 *  the one not shown must not be drawn at all: hidden, it still cost every
 *  row twice (#615). Null until measured, before the first paint. */
function useWidePane() {
  const ref = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setWide(el.clientWidth >= TABLE_FROM_REM * rem);
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, wide] as const;
}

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
  const { t } = useTranslation("networks");
  const [paneRef, wide] = useWidePane();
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

  // A highlight (map click or search hit) only tints the matching row. The
  // readout next to the map is the answer; scrolling the pane down to the
  // table on every click pulled the map itself out of view (#162).

  return (
    // The query container for the columns the table drops as it narrows.
    <div ref={paneRef} className="@container">
      <div className="flex items-center gap-3 px-4 md:px-6 pt-5 pb-3">
        <h3 className="text-sm font-medium">{t("table.title")}</h3>
        <span className="text-xs text-default-400 font-mono tabular-nums">
          {t("table.allocated", { count: allocated.length })}
        </span>
        {canShowFree && (
          <ToggleSwitch
            size="sm"
            isSelected={showFree}
            onValueChange={onShowFreeChange}
            aria-label={t("table.showFreeAria")}
            className="ml-auto"
          >
            <span className="text-xs text-default-500">{t("table.showFree")}</span>
          </ToggleSwitch>
        )}
      </div>

      {loading ? (
        <div className="px-4 md:px-6 pb-6 flex flex-col gap-2" aria-busy="true" aria-label={t("table.loading")}>
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="h-8 rounded-medium bg-content2/60 animate-pulse" />
          ))}
        </div>
      ) : wide === null ? null : (
        // Keyed: the two have rows of different heights.
        <AddressRows
          key={wide ? "table" : "list"}
          wide={wide}
          rows={rows}
          highlightIp={highlightIp}
          siteId={network.site_id}
        />
      )}

      {network.dhcp_start && (
        <p className="px-4 md:px-6 pt-3 pb-8 text-xs text-default-400">
          {t("table.dhcpNote")}
        </p>
      )}
    </div>
  );
}

/** The rows, as a table or, in a narrow pane (phones, and laptops once the
 *  sidebar and the list pane have taken their share), as compact rows. A
 *  /20's thousands are drawn a screenful at a time (#615). */
function AddressRows({
  wide,
  rows,
  highlightIp,
  siteId,
}: {
  wide: boolean;
  rows: Row[];
  highlightIp: string | null;
  siteId: string | null | undefined;
}) {
  const { t } = useTranslation("networks");
  const listRef = useRef<HTMLElement>(null);
  const keys = useMemo(() => rows.map((r) => r.ip), [rows]);
  const estimate = useCallback(() => (wide ? TABLE_ROW_HEIGHT : LIST_ROW_HEIGHT), [wide]);
  const { rows: drawn, after, windowed, rowRef, onFocus } = useRowWindow({ keys, estimate, listRef });
  const anchor = windowed ? "[overflow-anchor:none]" : "";

  if (!wide) {
    return (
      <ul
        ref={listRef as Ref<HTMLUListElement>}
        onFocus={onFocus}
        className={`divide-y divide-foreground/[0.05] border-t border-foreground/[0.06] ${anchor}`}
      >
        {rows.length === 0 && <li className="py-10 text-center text-sm text-default-500">{t("table.empty")}</li>}
        {drawn.map(({ index, gap }) => (
          <Fragment key={keys[index]}>
            {gap > 0 && <li aria-hidden style={{ height: gap }} />}
            <MobileRow
              r={rows[index]}
              highlighted={rows[index].ip === highlightIp}
              siteId={siteId}
              index={index}
              total={windowed ? rows.length : undefined}
              rowRef={rowRef}
            />
          </Fragment>
        ))}
        {after > 0 && <li aria-hidden style={{ height: after }} />}
      </ul>
    );
  }

  return (
    // The table drops MAC, then Notes, as the pane narrows, so Host (the
    // flexible column) keeps its room.
    <table
      aria-label={t("table.title")}
      aria-rowcount={windowed ? rows.length + 1 : undefined}
      className={`table w-full table-fixed text-[13px] border-collapse ${anchor}`}
    >
      <thead>
        <tr aria-rowindex={windowed ? 1 : undefined}>
          {COLUMNS.map((c) => (
            <th
              key={c.id}
              // Sticks under the pane's own sticky header strip, whose
              // height the pane publishes as --detail-head.
              className={`sticky top-[var(--detail-head,0px)] z-[5] bg-background text-left text-[11px] font-medium text-default-400 py-2 border-b border-foreground/[0.08] whitespace-nowrap ${c.th} ${c.cell}`}
            >
              {t(`table.columns.${c.id}`)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody ref={listRef as Ref<HTMLTableSectionElement>} onFocus={onFocus}>
        {rows.length === 0 && (
          <tr>
            <td colSpan={COLUMNS.length} className="py-10 text-center text-sm text-default-500">
              {t("table.empty")}
            </td>
          </tr>
        )}
        {drawn.map(({ index, gap }) => (
          <Fragment key={keys[index]}>
            {gap > 0 && <TableGap height={gap} colSpan={COLUMNS.length} />}
            <TableRow
              r={rows[index]}
              highlighted={rows[index].ip === highlightIp}
              siteId={siteId}
              index={index}
              total={windowed ? rows.length : undefined}
              rowRef={rowRef}
            />
          </Fragment>
        ))}
        {after > 0 && <TableGap height={after} colSpan={COLUMNS.length} />}
      </tbody>
    </table>
  );
}

/** What `useRowWindow` asks of a row; `total` only while some are left out,
 *  so a screen reader still hears which one of how many it is on. */
interface RowProps {
  r: Row;
  highlighted: boolean;
  /** The network's site: where a public address nobody has leads. */
  siteId: string | null | undefined;
  index: number;
  total: number | undefined;
  rowRef: ((el: Element | null) => void) | undefined;
}

/**
 * The table's columns. `th` carries the width (table-fixed takes it from the
 * header row); `cell` is shared by the header and every body cell, so a
 * hidden column hides whole and the outer 24px gutter moves to whichever
 * column is last at that pane width. Host has no width: it takes the rest.
 */
const COLUMNS = [
  // Wide enough for the longest IPv4 in 13px mono, plus the copied tick.
  { id: "ip", th: "w-[176px]", cell: "pl-6 pr-3" },
  // Wide enough for the longest pair, APPLIANCE + GW.
  { id: "status", th: "w-[164px]", cell: "px-3" },
  { id: "host", th: "", cell: "px-3" },
  { id: "interface", th: "w-[108px] @3xl:w-[96px]", cell: "pl-3 pr-6 @3xl:pr-3" },
  { id: "mac", th: "w-[172px] @4xl:w-[160px]", cell: "hidden @3xl:table-cell pl-3 pr-6 @4xl:pr-3" },
  { id: "notes", th: "w-[18%]", cell: "hidden @4xl:table-cell pl-3 pr-6" },
] as const;
const [C_IP, C_STATUS, C_HOST, C_IFACE, C_MAC, C_NOTES] = COLUMNS.map((c) => `py-1.5 ${c.cell}`);

// Scroll margin keeps a scrolled-to row clear of the sticky strip + thead.
const SCROLL_MARGIN = "scroll-mt-[calc(var(--detail-head,0px)+2.5rem)]";

/** Chip for an unowned address: inside the DHCP pool, or free. */
export function FreeChip({ inPool }: { inPool: boolean }) {
  const { t } = useTranslation(["networks", "common"]);
  return inPool ? (
    <Chip uppercase tone="secondary">
      {t("map.dhcpPool")}
    </Chip>
  ) : (
    <Chip uppercase tone="muted" className="bg-foreground/[0.03]">
      {t("common:states.free")}
    </Chip>
  );
}

function TableRow({ r, highlighted, siteId, index, total, rowRef }: RowProps) {
  const { t } = useTranslation("common");
  const navigate = useNavigate();
  const hl = highlighted ? " bg-primary/[0.08]" : "";
  // 1 is the header's.
  const at = { ref: rowRef, "data-index": index, "aria-rowindex": total === undefined ? undefined : index + 2 };

  if (r.type === "free") {
    return (
      <tr {...at} id={`addr-${r.ip}`} className={`${SCROLL_MARGIN} border-b border-foreground/[0.04] text-default-400${hl}`}>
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
  const linkTo = rowLinkTarget(row, siteId);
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
      {...at}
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
        ) : ownerHidden(row) ? (
          <HiddenEnd className="text-xs" />
        ) : linkTo ? (
          <Link
            to={linkTo}
            onClick={(e) => e.stopPropagation()}
            onAuxClick={(e) => e.stopPropagation()}
            className="text-xs text-default-400 rounded-small hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          >
            {t("actions.open")}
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

function MobileRow({ r, highlighted, siteId, index, total, rowRef }: RowProps) {
  const hl = highlighted ? " bg-primary/[0.08]" : "";
  const at = {
    ref: rowRef,
    "data-index": index,
    "aria-setsize": total,
    "aria-posinset": total === undefined ? undefined : index + 1,
  };

  if (r.type === "free") {
    return (
      <li {...at} id={`addr-m-${r.ip}`} className={`${SCROLL_MARGIN} px-4 py-2.5 flex items-center justify-between gap-2${hl}`}>
        <CopyableValue value={r.ip} kind="IP" className="font-mono tabular-nums text-sm text-default-400" />
        <FreeChip inPool={r.inPool} />
      </li>
    );
  }

  const row = r.row;
  const linkTo = rowLinkTarget(row, siteId);
  const Icon = ownerIcon(row);
  const body = (
    <div className="px-4 py-2.5 flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <CopyableValue value={row.ip} kind="IP" className="font-mono text-foreground tabular-nums text-sm" />
        <KindChips row={row} />
      </div>
      {ownerHidden(row) && <HiddenEnd className="text-[11px]" />}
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
    <li {...at} id={`addr-m-${row.ip}`} className={`${SCROLL_MARGIN}${hl}`}>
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
