import {
  Fragment,
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, Cable, Network as NetworkIcon, Plus } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import type { Network, NetworkAddress, Scan } from "@/api/schemas";
import i18n from "@/i18n";
import { CopyableValue } from "@/components/common/CopyableValue";
import { Chip } from "@/components/common/Chip";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { RESERVED_SPLIT } from "@/lib/interfaces";
import { blockCount, blockRange } from "@/lib/ipSearch";
import { isUnassignedPublic } from "@/lib/publicAddresses";
import { isUnrecorded } from "@/lib/scanFinds";
import { intToIp, ipToInt, parseSubnet } from "@/lib/subnet";

import {
  ClusterChip,
  FreeChip,
  KIND_FILL,
  KindChips,
  isDhcpReserved,
  kindLabel,
  ownerIcon,
  rowLinkTarget,
} from "./AddressTable";
import { ReservationControls, ReserveButton } from "./ReservationActions";
import { tableHead } from "@/components/common/Section";
import { isMeshNetwork } from "@/lib/networks";

export interface AddressMapProps {
  network: Network;
  addresses: NetworkAddress[];
  /** The network's last scan (#595): what it saw and nobody recorded is marked. */
  scan?: Scan;
  highlightIp: string | null;
  onHighlight: (ip: string | null) => void;
  /** Index of the /24 block drawn. */
  block: number;
  onBlockChange: (block: number) => void;
  /** Enables the readout's "Add host here" on an address nobody owns. */
  onAddHostAt?: (ip: string | null) => void;
  canWrite?: boolean;
  /** Addresses still loading: an unowned cell is "checking…", never free. */
  addressesLoading?: boolean;
}

/** Above this many /24 blocks (bigger than a /16) there is no map. */
const MAX_BLOCKS = 256;
/** Up to this many blocks the switcher is a row of pills, then the overview
 *  of every block (#357). */
const PILL_BLOCKS = 8;

/** Around an address that answered a scan and that nobody has. */
const SEEN_RING = "ring-[1.5px] ring-inset ring-warning";

const COLS = Array.from({ length: 16 }, (_, i) => i);

function Note({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-sm text-default-400">
      <NetworkIcon size={14} className="shrink-0" />
      {children}
    </div>
  );
}

/** Fill of one cell: owned kinds are solid (a DHCP reservation covers half of
 *  what is under it), the unowned pool is a tint, a bare gateway is hollow
 *  (its ring and dot are drawn by the caller). */
function cellFill(row: NetworkAddress | undefined, isGateway: boolean, inPool: boolean): string {
  if (row && isDhcpReserved(row)) return `${RESERVED_SPLIT} ${inPool ? KIND_FILL.pool : KIND_FILL.free}`;
  if (row) return row.kind === "gateway" ? "bg-transparent" : KIND_FILL[row.kind];
  if (isGateway) return "bg-transparent";
  return inPool ? KIND_FILL.pool : KIND_FILL.free;
}

interface CellGridProps {
  startInt: number;
  endInt: number;
  byInt: Map<number, NetworkAddress>;
  poolStart: number;
  poolEnd: number;
  gatewayInt: number;
  seen: Set<number>;
  highlightInt: number;
  tabInt: number;
  onHighlight: (ip: string | null) => void;
  onCellFocus: (n: number, el: HTMLElement) => void;
  onCellHover: (n: number, el: HTMLElement) => void;
  onCellBlur: () => void;
}

/**
 * The row labels and cells of one block. Memoised: hovering only moves the
 * shared tooltip (the parent's state), so up to 256 cell buttons are not
 * reconciled on every mouse move. It re-renders when the block, the
 * addresses, the scan, the highlight or the tab stop change.
 */
const CellGrid = memo(function CellGrid({
  startInt,
  endInt,
  byInt,
  poolStart,
  poolEnd,
  gatewayInt,
  seen,
  highlightInt,
  tabInt,
  onHighlight,
  onCellFocus,
  onCellHover,
  onCellBlur,
}: CellGridProps) {
  const { t } = useTranslation("scan");
  // Rows are aligned on 16 so the column index is the address's real low
  // nibble; a subnet smaller than a row pads the row with blanks.
  const rows: number[] = [];
  for (let r = startInt - (startInt % 16); r <= endInt; r += 16) rows.push(r);

  const moveFocus = (e: KeyboardEvent<HTMLButtonElement>, n: number) => {
    const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 16, ArrowUp: -16 };
    const d = step[e.key];
    if (d === undefined) return;
    e.preventDefault();
    const target = n + d;
    if (target < startInt || target > endInt) return;
    e.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-int="${target}"]`)?.focus();
  };

  return (
    <>
      {rows.map((rowStart) => (
        <Fragment key={rowStart}>
          <span
            aria-hidden
            className="self-center pr-1 text-right font-mono tabular-nums text-[9px] text-default-400"
          >
            .{rowStart & 0xff}
          </span>
          {COLS.map((c) => {
            const n = rowStart + c;
            if (n < startInt || n > endInt) return <span key={c} aria-hidden />;
            const ip = intToIp(n);
            const row = byInt.get(n);
            const inPool = n >= poolStart && n <= poolEnd;
            const isGateway = !!row?.gateway || n === gatewayInt;
            const highlighted = n === highlightInt;
            const unrecorded = !row && seen.has(n);
            const ring = highlighted
              ? "ring-2 ring-primary ring-offset-1 ring-offset-background"
              : isGateway
                ? "ring-1 ring-foreground"
                : unrecorded
                  ? SEEN_RING
                  : "";
            return (
              <button
                key={c}
                type="button"
                aria-label={unrecorded ? t("map.cell", { ip }) : ip}
                aria-pressed={highlighted}
                data-int={n}
                tabIndex={n === tabInt ? 0 : -1}
                onClick={() => onHighlight(highlighted ? null : ip)}
                onKeyDown={(e) => moveFocus(e, n)}
                onMouseEnter={(e) => onCellHover(n, e.currentTarget)}
                onFocus={(e) => onCellFocus(n, e.currentTarget)}
                onBlur={onCellBlur}
                className={
                  "relative aspect-square rounded-[3px] cursor-pointer flex items-center justify-center " +
                  "hover:brightness-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-default-400 " +
                  `${cellFill(row, isGateway, inPool)} ${ring}`
                }
              >
                {isGateway && <span aria-hidden className="w-1 h-1 rounded-full bg-foreground" />}
              </button>
            );
          })}
        </Fragment>
      ))}
    </>
  );
});

function ownerText(row: NetworkAddress | undefined, inPool: boolean): string {
  if (!row) return inPool ? i18n.t("networks:map.dhcpPool") : i18n.t("networks:map.free");
  const kind = isUnassignedPublic(row) ? i18n.t("networks:kinds.publicAddress") : kindLabel(row.kind);
  return row.hostname ?? row.label ?? kind.toLocaleLowerCase(i18n.language);
}

/** A host's kind as recorded ("physical", "virtual"), worded. */
function hostKindText(kind: string): string {
  return kind === "physical" || kind === "virtual" ? i18n.t(`networks:hostKinds.${kind}`) : kind;
}

interface BlockStat {
  /** Addresses someone owns (network / broadcast left out). */
  used: number;
  /** The fill: the most common owner's kind, else the pool or free. */
  fill: string;
}

/**
 * The whole range at a glance (#357): one cell per /24, filled with the kind
 * that owns most of its addresses, the DHCP pool's tint where the block is
 * in the pool, free otherwise. A click, or the arrows, opens that /24 in the
 * address grid below. One tab stop, like the address grid.
 */
function BlockOverview({
  subnet,
  stats,
  current,
  onBlockChange,
}: {
  subnet: string;
  stats: BlockStat[];
  current: number;
  onBlockChange: (block: number) => void;
}) {
  const { t } = useTranslation("networks");
  const startOf = (i: number) => blockRange(subnet, i).startInt;
  const rows: number[] = [];
  for (let r = 0; r < stats.length; r += 16) rows.push(r);

  const move = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 16, ArrowUp: -16 };
    const d = step[e.key];
    if (d === undefined) return;
    e.preventDefault();
    const target = i + d;
    if (target < 0 || target >= stats.length) return;
    onBlockChange(target);
    e.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-block="${target}"]`)?.focus();
  };

  return (
    <div
      role="group"
      aria-label={t("map.overviewLabel", { subnet })}
      className="grid grid-cols-[auto_repeat(16,minmax(0,1fr))] gap-[2px] w-full max-w-[360px] mb-4"
    >
      <span aria-hidden />
      {COLS.map((c) => (
        <span key={c} aria-hidden className="text-center font-mono text-[8px] leading-3 text-default-400">
          {c}
        </span>
      ))}
      {rows.map((r) => (
        <Fragment key={r}>
          <span aria-hidden className="self-center pr-1 text-right font-mono tabular-nums text-[9px] text-default-400">
            .{(startOf(r) >>> 8) & 0xff}
          </span>
          {COLS.map((c) => {
            const i = r + c;
            const st = stats[i];
            if (!st) return <span key={c} aria-hidden />;
            const label = st.used
              ? t("map.blockInUse", { start: intToIp(startOf(i)), count: st.used })
              : t("map.blockFree", { start: intToIp(startOf(i)) });
            return (
              <button
                key={c}
                type="button"
                data-block={i}
                aria-label={label}
                title={label}
                aria-pressed={i === current}
                tabIndex={i === current ? 0 : -1}
                onClick={() => onBlockChange(i)}
                onKeyDown={(e) => move(e, i)}
                className={
                  "aspect-[2/1] rounded-[2px] cursor-pointer hover:brightness-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-default-400 " +
                  `${st.fill} ${i === current ? "ring-2 ring-primary ring-offset-1 ring-offset-background" : ""}`
                }
              />
            );
          })}
        </Fragment>
      ))}
    </div>
  );
}

export default function AddressMap({
  network,
  addresses,
  scan,
  highlightIp,
  onHighlight,
  block,
  onBlockChange,
  onAddHostAt,
  canWrite = true,
  addressesLoading = false,
}: AddressMapProps) {
  const { t } = useTranslation(["networks", "common", "scan"]);
  const parsed = useMemo(() => parseSubnet(network.subnet), [network.subnet]);
  const count = blockCount(network.subnet);
  const current = Math.min(Math.max(0, block), Math.max(0, count - 1));
  const { startInt, endInt } = blockRange(network.subnet, current);

  const byInt = useMemo(() => {
    const m = new Map<number, NetworkAddress>();
    for (const a of addresses) {
      const n = ipToInt(a.ip);
      if (!Number.isNaN(n)) m.set(n, a);
    }
    return m;
  }, [addresses]);

  // What is ignored isn't among the findings, so it has no mark either.
  const seen = useMemo(
    () => new Set((scan?.findings ?? []).filter(isUnrecorded).map((f) => ipToInt(f.ip ?? ""))),
    [scan]
  );

  const poolStart = network.dhcp_start ? ipToInt(network.dhcp_start) : Number.NaN;
  const poolEnd = network.dhcp_end ? ipToInt(network.dhcp_end) : Number.NaN;

  // Per-block fill for the overview; only drawn past PILL_BLOCKS.
  const blockStats = useMemo((): BlockStat[] => {
    if (count <= PILL_BLOCKS || count > MAX_BLOCKS) return [];
    const kinds = Array.from({ length: count }, () => new Map<string, number>());
    const used = new Array<number>(count).fill(0);
    const first = blockRange(network.subnet, 0).startInt;
    for (const a of addresses) {
      if (a.kind === "reserved") continue;
      const i = Math.floor((ipToInt(a.ip) - first) / 256);
      if (!(i >= 0 && i < count)) continue;
      used[i]++;
      kinds[i].set(a.kind, (kinds[i].get(a.kind) ?? 0) + 1);
    }
    return used.map((u, i) => {
      if (u) {
        const top = [...kinds[i].entries()].sort((x, y) => y[1] - x[1])[0][0] as keyof typeof KIND_FILL;
        return { used: u, fill: KIND_FILL[top] };
      }
      const { startInt: s, endInt: e } = blockRange(network.subnet, i);
      return { used: 0, fill: s <= poolEnd && e >= poolStart ? KIND_FILL.pool : KIND_FILL.free };
    });
  }, [addresses, count, network.subnet, poolStart, poolEnd]);
  const gatewayInt = network.gateway ? ipToInt(network.gateway) : Number.NaN;
  const highlightInt = highlightIp ? ipToInt(highlightIp) : Number.NaN;

  // One shared tooltip instead of a HeroUI Tooltip per cell: a /24 would
  // otherwise mount 256 overlay triggers.
  const [hover, setHover] = useState<{ n: number; left: number; top: number } | null>(null);
  // Roving tabindex: the grid is one tab stop, arrows move inside it.
  const [focusInt, setFocusInt] = useState<number | null>(null);

  // Stable, so the memoised grid skips hover-only renders.
  const onCellHover = useCallback(
    (n: number, el: HTMLElement) => setHover({ n, left: el.offsetLeft + el.offsetWidth / 2, top: el.offsetTop }),
    []
  );
  const onCellFocus = useCallback(
    (n: number, el: HTMLElement) => {
      setFocusInt(n);
      onCellHover(n, el);
    },
    [onCellHover]
  );
  const onCellBlur = useCallback(() => setHover(null), []);

  // The tooltip is centred on its cell but kept inside the grid: on a phone
  // the grid is the screen's full width, and a centred tip over an edge
  // column would be cut off by the viewport. Measured before paint.
  const gridRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tip = tipRef.current;
    const grid = gridRef.current;
    if (!hover || !tip || !grid) return;
    const max = Math.max(0, grid.clientWidth - tip.offsetWidth);
    tip.style.left = `${Math.min(Math.max(0, hover.left - tip.offsetWidth / 2), max)}px`;
  }, [hover]);

  if (!parsed) return <Note>{t("map.ipv6")}</Note>;
  if (count > MAX_BLOCKS) return <Note>{t("map.tooLarge")}</Note>;

  const tabInt =
    focusInt !== null && focusInt >= startInt && focusInt <= endInt
      ? focusInt
      : highlightInt >= startInt && highlightInt <= endInt
        ? highlightInt
        : startInt;

  const hoverRow = hover ? byInt.get(hover.n) : undefined;
  const hoverInPool = hover ? hover.n >= poolStart && hover.n <= poolEnd : false;
  const blockStartIp = (i: number) => intToIp(blockRange(network.subnet, i).startInt);
  const hasPool = !Number.isNaN(poolStart) && !Number.isNaN(poolEnd);

  return (
    // Map and readout side by side only when the PANE is wide enough
    // (container query, like FactTiles), not the viewport: @2xl of the
    // section's content box leaves the readout ~290px beside the 360px map.
    <div className="@container">
      <div className="grid gap-6 @2xl:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-3 flex-wrap">
            <NetworkIcon size={14} className="text-default-400" />
            <span className="text-sm font-medium">{t("map.title")}</span>
            <span className="text-xs text-default-400 font-mono tabular-nums">
              {count > PILL_BLOCKS
                ? t("map.blocksInUse", {
                    subnet: network.subnet,
                    used: blockStats.filter((b) => b.used > 0).length,
                    total: count,
                  })
                : count > 1
                  ? t("map.blockOf", { start: blockStartIp(current), n: current + 1, total: count })
                  : network.subnet}
            </span>
          </div>

          {count > 1 && (
            <div className="mb-3">
              {count > PILL_BLOCKS ? (
                <>
                  <BlockOverview subnet={network.subnet} stats={blockStats} current={current} onBlockChange={onBlockChange} />
                  <p className="text-xs font-mono tabular-nums text-foreground">
                    {blockStartIp(current)}/24
                    <span className="text-default-400"> · {t("map.blockN", { n: current + 1, total: count })}</span>
                  </p>
                </>
              ) : (
                <div className="flex flex-wrap gap-1" role="group" aria-label={t("map.block")}>
                  {Array.from({ length: count }, (_, i) => (
                    <button
                      key={i}
                      type="button"
                      aria-pressed={i === current}
                      onClick={() => onBlockChange(i)}
                      className={
                        "font-mono tabular-nums text-[11px] px-2 py-0.5 rounded-md border transition-colors " +
                        (i === current
                          ? "border-foreground/[0.12] bg-content2 text-foreground"
                          : "border-foreground/[0.06] text-default-400 hover:text-foreground")
                      }
                    >
                      {blockStartIp(i)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div
            ref={gridRef}
            role="group"
            aria-label={t("map.gridLabel", { subnet: network.subnet })}
            className="relative grid grid-cols-[auto_repeat(16,minmax(0,1fr))] gap-[2px] w-full max-w-[360px]"
            onMouseLeave={() => setHover(null)}
          >
            <span aria-hidden />
            {COLS.map((c) => (
              <span key={c} aria-hidden className="text-center font-mono text-[8px] leading-3 text-default-400">
                {c}
              </span>
            ))}

            <CellGrid
              startInt={startInt}
              endInt={endInt}
              byInt={byInt}
              poolStart={poolStart}
              poolEnd={poolEnd}
              gatewayInt={gatewayInt}
              seen={seen}
              highlightInt={highlightInt}
              tabInt={tabInt}
              onHighlight={onHighlight}
              onCellFocus={onCellFocus}
              onCellHover={onCellHover}
              onCellBlur={onCellBlur}
            />

            {hover && (
              <div
                ref={tipRef}
                role="tooltip"
                className="pointer-events-none absolute z-10 -translate-y-full -mt-1.5 max-w-full truncate rounded-medium border border-foreground/[0.08] bg-content1/95 px-2 py-1 text-xs backdrop-blur-xl shadow-lg"
                style={{ top: hover.top }}
              >
                <span className="font-mono tabular-nums">{intToIp(hover.n)}</span>
                <span className="text-default-400">
                  {" · "}
                  {hoverRow || !(addressesLoading || seen.has(hover.n))
                    ? ownerText(hoverRow, hoverInPool)
                    : t(addressesLoading ? "map.checking" : "scan:map.tip")}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-x-3.5 gap-y-1.5 mt-3 text-[11px] text-default-400">
            <LegendDot className={KIND_FILL.host} label={t("kinds.host")} />
            {addresses.some(isDhcpReserved) && (
              <LegendDot className={`${RESERVED_SPLIT} ${KIND_FILL.free}`} label={t("map.hostReserved")} large />
            )}
            <LegendDot className={KIND_FILL.vip} label={t("kinds.vip")} />
            <LegendDot className={KIND_FILL.appliance} label={t("kinds.appliance")} />
            <span className="inline-flex items-center gap-1.5">
              <i
                aria-hidden
                className="inline-flex w-2 h-2 items-center justify-center rounded-[2px] ring-1 ring-foreground"
              >
                <i className="w-0.5 h-0.5 rounded-full bg-foreground" />
              </i>
              {t("kinds.gateway")}
            </span>
            <LegendDot className={KIND_FILL.reserved} label={t("kinds.reserved")} />
            {addresses.some((a) => a.kind === "reservation") && <LegendDot className={KIND_FILL.reservation} label={t("kinds.reservation")} />}
            {addresses.some((a) => a.kind === "member") && <LegendDot className={KIND_FILL.member} label={t("kinds.member")} />}
            {hasPool && <LegendDot className={KIND_FILL.pool} label={t("map.dhcpPool")} />}
            <LegendDot className={KIND_FILL.free} label={t("common:states.free")} />
            {seen.size > 0 && <LegendDot className={SEEN_RING} label={t("scan:map.legend")} large />}
          </div>
        </div>

        <Readout
          network={network}
          addresses={addresses}
          highlightIp={highlightIp}
          seen={seen.has(highlightInt)}
          inPool={highlightInt >= poolStart && highlightInt <= poolEnd}
          onAddHostAt={onAddHostAt}
          canWrite={canWrite}
          loading={addressesLoading}
        />
      </div>
    </div>
  );
}

/** `large`: a swatch whose two halves must read. */
function LegendDot({ className, label, large }: { className: string; label: string; large?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <i aria-hidden className={`inline-block ${large ? "w-2.5 h-2.5" : "w-2 h-2"} rounded-[2px] ${className}`} />
      {label}
    </span>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className={`leading-5 ${tableHead}`}>{label}</dt>
      <dd className="min-w-0 leading-5">{children}</dd>
    </>
  );
}

function Readout({
  network,
  addresses,
  highlightIp,
  seen,
  inPool,
  onAddHostAt,
  canWrite,
  loading,
}: {
  network: Network;
  addresses: NetworkAddress[];
  highlightIp: string | null;
  /** It answered the last scan. */
  seen: boolean;
  inPool: boolean;
  onAddHostAt?: (ip: string | null) => void;
  canWrite: boolean;
  loading: boolean;
}) {
  const { t } = useTranslation(["networks", "common", "scan"]);
  const shell = "self-start rounded-2xl border border-foreground/[0.06] bg-content1/60 px-4 py-3 text-sm min-h-[88px]";

  if (!highlightIp) {
    return (
      <div className={shell}>
        <p className="text-default-400 leading-relaxed">{t("map.readout.hint")}</p>
      </div>
    );
  }

  const row = addresses.find((a) => a.ip === highlightIp);
  // No row yet only because the rows have not arrived: the owner is unknown,
  // so no "free" and no "Add host here" (a search hit lands here at once).
  const checking = !row && loading;
  const linkTo = row ? rowLinkTarget(row, network.site_id) : null;
  const publicOnly = !!row && isUnassignedPublic(row);
  // The same owner's other addresses in this network (a host with two
  // interfaces here, a VIP's members are separate rows so they don't count).
  const ownerKey = row ? row.host_id ?? row.vip_id ?? row.appliance_id : null;
  const siblings = ownerKey
    ? addresses.filter(
        (a) => a.ip !== row!.ip && (a.host_id ?? a.vip_id ?? a.appliance_id) === ownerKey
      )
    : [];
  const Icon = row ? ownerIcon(row) : null;
  const linkLabel = row?.host_id
    ? t("map.readout.openHost")
    : row?.vip_id
      ? t("map.readout.openVip")
      : publicOnly
        ? t("map.readout.openSite")
      : t("map.readout.openAppliances");

  return (
    <div className={shell} aria-live="polite">
      <div className="flex items-center gap-2 flex-wrap">
        {/* The address copies itself, glyph after it (#205). */}
        <CopyableValue value={highlightIp} kind="IP" glyphSize={12} className="font-mono tabular-nums text-[15px] font-medium hover:text-foreground" />
        {row ? <KindChips row={row} /> : checking ? null : seen ? (
          <Chip uppercase tone="warning">{t("scan:map.legend")}</Chip>
        ) : (
          <FreeChip inPool={inPool} />
        )}
      </div>

      {row && row.kind === "reserved" && <p className="mt-1.5 text-default-400">{row.label ?? t("kinds.reserved")}</p>}
      {row && row.kind === "reservation" && !publicOnly && (
        <p className="mt-1.5 text-default-400">
          <Trans
            t={t}
            i18nKey="map.readout.keptFor"
            values={{ note: row.label }}
            components={{ note: <span className="text-foreground" /> }}
          />
        </p>
      )}

      {publicOnly && row.label && <p className="mt-1.5 text-default-400">{row.label}</p>}

      {row && row.kind !== "reserved" && row.kind !== "reservation" && (
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
          <Fact label={row.vip_id ? t("kinds.vip") : row.appliance_id ? t("kinds.appliance") : t("kinds.host")}>
            <span className="inline-flex items-center gap-1.5 min-w-0 text-foreground font-medium">
              {Icon && <Icon size={13} className="shrink-0" />}
              <span className="truncate">
                {row.hostname ?? (row.kind === "gateway" ? t("map.readout.gatewayOf", { subnet: network.subnet }) : "—")}
              </span>
              {row.host_kind && <span className="text-default-400 font-normal">· {hostKindText(row.host_kind)}</span>}
            </span>
          </Fact>
          {row.interface && (
            <Fact label={t("common:fields.interface")}>
              <span className="inline-flex items-center gap-1 font-mono">
                <Cable size={11} />
                {row.interface}
              </span>
            </Fact>
          )}
          {isDhcpReserved(row) && <Fact label={t("common:fields.address")}>{t("table.dhcpReservation")}</Fact>}
          {row.mac && (
            <Fact label={t("common:fields.mac")}>
              <CopyableValue value={row.mac} kind="MAC" className="font-mono" />
            </Fact>
          )}
          {row.cluster && (
            <Fact label={t("common:fields.cluster")}>
              <ClusterChip cluster={row.cluster} />
            </Fact>
          )}
          {row.model && <Fact label={t("common:fields.model")}>{row.model}</Fact>}
          {row.label && <Fact label={t("map.readout.note")}>{row.label}</Fact>}
          {row.gateway && row.kind !== "gateway" && (
            <Fact label={t("common:fields.role")}>{t("map.readout.gatewayOfThis")}</Fact>
          )}
          {siblings.length > 0 && (
            <Fact label={t("map.readout.alsoHere")}>
              <span className="flex flex-wrap gap-x-2 gap-y-0.5 font-mono">
                {siblings.map((s) => (
                  <span key={s.ip}>
                    {s.ip}
                    {s.interface && <span className="text-default-400"> {s.interface}</span>}
                  </span>
                ))}
              </span>
            </Fact>
          )}
        </dl>
      )}

      {!row && (
        <p className="mt-1.5 text-default-400">
          {checking ? t("map.checking") : seen ? t("scan:map.readout") : inPool ? t("map.readout.inPool") : t("map.readout.free")}
        </p>
      )}

      <div className="mt-2.5 flex gap-1.5 flex-wrap">
        {/* A reservation is what "Add host here" is for: the host uses it up.
            In the pool the form starts on a DHCP reservation (#715). */}
        {((!row && !checking) || row?.kind === "reservation") && onAddHostAt && (
          <ReadOnlyTooltip show={!canWrite}>
            <Button
              variant="primary"
              size="sm"
              isDisabled={!canWrite}
              onPress={() => onAddHostAt(highlightIp)}
              startContent={<Plus size={13} />}
            >
              {t("utilization.addHostHere")}
            </Button>
          </ReadOnlyTooltip>
        )}
        {/* Not in the pool: the server could still lease it. A mesh range
            (#343) takes no reservation: the API refuses it. */}
        {!row && !checking && !inPool && !isMeshNetwork(network) && (
          <ReserveButton network={network} ip={highlightIp} canWrite={canWrite} />
        )}
        {row?.kind === "reservation" && !publicOnly && <ReservationControls network={network} row={row} canWrite={canWrite} />}
        {linkTo && (
          <Link
            to={linkTo}
            className="inline-flex items-center gap-1 h-8 px-2 text-xs font-medium text-default-500 hover:text-foreground transition-colors"
          >
            {linkLabel}
            <ArrowUpRight size={13} />
          </Link>
        )}
      </div>
    </div>
  );
}
