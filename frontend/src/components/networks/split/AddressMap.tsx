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
import { ArrowUpRight, Cable, Check, Copy, Network as NetworkIcon, Plus } from "lucide-react";

import type { Network, NetworkAddress } from "@/api/schemas";
import { CopyableValue, useCopyOnClick } from "@/components/common/CopyableValue";
import { ReadOnlyTooltip } from "@/components/common/ReadOnlyTooltip";
import { Button } from "@/components/ui/Button";
import { SelectInput, SelectItem } from "@/components/ui/fields";
import { blockCount, blockRange } from "@/lib/ipSearch";
import { intToIp, ipToInt, parseSubnet } from "@/lib/subnet";

import { ClusterChip, FreeChip, KIND_FILL, KIND_META, KindChips, ownerIcon, rowLinkTarget } from "./AddressTable";
import { ReservationControls, ReserveButton } from "./ReservationActions";
import { tableHead } from "@/components/common/Section";

export interface AddressMapProps {
  network: Network;
  addresses: NetworkAddress[];
  highlightIp: string | null;
  onHighlight: (ip: string | null) => void;
  /** Index of the /24 block drawn. */
  block: number;
  onBlockChange: (block: number) => void;
  /** Enables the readout's "Add host here" on a free address. */
  onAddHostAt?: (ip: string | null) => void;
  canWrite?: boolean;
  /** Addresses still loading: an unowned cell is "checking…", never free. */
  addressesLoading?: boolean;
}

/** Above this many /24 blocks (bigger than a /16) there is no map. */
const MAX_BLOCKS = 256;
/** Up to this many blocks the switcher is a row of pills, then a select. */
const PILL_BLOCKS = 8;

const COLS = Array.from({ length: 16 }, (_, i) => i);

function Note({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-sm text-default-400">
      <NetworkIcon size={14} className="shrink-0" />
      {children}
    </div>
  );
}

/** Fill of one cell: owned kinds are solid, the unowned pool is a tint, a
 *  bare gateway is hollow (its ring and dot are drawn by the caller). */
function cellFill(row: NetworkAddress | undefined, isGateway: boolean, inPool: boolean): string {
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
 * addresses, the highlight or the tab stop change.
 */
const CellGrid = memo(function CellGrid({
  startInt,
  endInt,
  byInt,
  poolStart,
  poolEnd,
  gatewayInt,
  highlightInt,
  tabInt,
  onHighlight,
  onCellFocus,
  onCellHover,
  onCellBlur,
}: CellGridProps) {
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
            const ring = highlighted
              ? "ring-2 ring-primary ring-offset-1 ring-offset-background"
              : isGateway
                ? "ring-1 ring-foreground"
                : "";
            return (
              <button
                key={c}
                type="button"
                aria-label={ip}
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
  if (!row) return inPool ? "DHCP pool" : "free";
  return row.hostname ?? row.label ?? KIND_META[row.kind].label.toLowerCase();
}

export default function AddressMap({
  network,
  addresses,
  highlightIp,
  onHighlight,
  block,
  onBlockChange,
  onAddHostAt,
  canWrite = true,
  addressesLoading = false,
}: AddressMapProps) {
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

  const poolStart = network.dhcp_start ? ipToInt(network.dhcp_start) : Number.NaN;
  const poolEnd = network.dhcp_end ? ipToInt(network.dhcp_end) : Number.NaN;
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

  if (!parsed) return <Note>IPv6 network: table only</Note>;
  if (count > MAX_BLOCKS) return <Note>Networks larger than a /16 have no map</Note>;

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
            <span className="text-sm font-medium">Address map</span>
            <span className="text-xs text-default-400 font-mono tabular-nums">
              {count > 1 ? `${blockStartIp(current)}/24 · block ${current + 1} of ${count}` : network.subnet}
            </span>
          </div>

          {count > 1 && (
            <div className="mb-3">
              {count > PILL_BLOCKS ? (
                <SelectInput
                  aria-label="Address block"
                  size="sm"
                  className="max-w-[220px]"
                  value={String(current)}
                  onChange={(k) => k != null && onBlockChange(Number(k))}
                >
                  {Array.from({ length: count }, (_, i) => (
                    <SelectItem key={i} id={String(i)} textValue={`${blockStartIp(i)}/24`}>
                      <span className="font-mono tabular-nums">{blockStartIp(i)}/24</span>
                    </SelectItem>
                  ))}
                </SelectInput>
              ) : (
                <div className="flex flex-wrap gap-1" role="group" aria-label="Address block">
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
            aria-label={`Address map of ${network.subnet}`}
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
                  {!hoverRow && addressesLoading ? "checking…" : ownerText(hoverRow, hoverInPool)}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-x-3.5 gap-y-1.5 mt-3 text-[11px] text-default-400">
            <LegendDot className={KIND_FILL.host} label="Host" />
            <LegendDot className={KIND_FILL.vip} label="VIP" />
            <LegendDot className={KIND_FILL.appliance} label="Appliance" />
            <span className="inline-flex items-center gap-1.5">
              <i
                aria-hidden
                className="inline-flex w-2 h-2 items-center justify-center rounded-[2px] ring-1 ring-foreground"
              >
                <i className="w-0.5 h-0.5 rounded-full bg-foreground" />
              </i>
              Gateway
            </span>
            <LegendDot className={KIND_FILL.reserved} label="Reserved" />
            {addresses.some((a) => a.kind === "reservation") && <LegendDot className={KIND_FILL.reservation} label="Reservation" />}
            {hasPool && <LegendDot className={KIND_FILL.pool} label="DHCP pool" />}
            <LegendDot className={KIND_FILL.free} label="Free" />
          </div>
        </div>

        <Readout
          network={network}
          addresses={addresses}
          highlightIp={highlightIp}
          inPool={highlightInt >= poolStart && highlightInt <= poolEnd}
          onAddHostAt={onAddHostAt}
          canWrite={canWrite}
          loading={addressesLoading}
        />
      </div>
    </div>
  );
}

function LegendDot({ className, label }: { className: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <i aria-hidden className={`inline-block w-2 h-2 rounded-[2px] ${className}`} />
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
  inPool,
  onAddHostAt,
  canWrite,
  loading,
}: {
  network: Network;
  addresses: NetworkAddress[];
  highlightIp: string | null;
  inPool: boolean;
  onAddHostAt?: (ip: string | null) => void;
  canWrite: boolean;
  loading: boolean;
}) {
  const { copied, copy } = useCopyOnClick(highlightIp ?? "");
  const shell = "self-start rounded-2xl border border-foreground/[0.06] bg-content1/60 px-4 py-3 text-sm min-h-[88px]";

  if (!highlightIp) {
    return (
      <div className={shell}>
        <p className="text-default-400 leading-relaxed">
          Hover a cell for its address, click it for the details of whoever owns it. Type an address in the search
          box to jump straight to it.
        </p>
      </div>
    );
  }

  const row = addresses.find((a) => a.ip === highlightIp);
  // No row yet only because the rows have not arrived: the owner is unknown,
  // so no "free" and no "Add host here" (a search hit lands here at once).
  const checking = !row && loading;
  const linkTo = row ? rowLinkTarget(row) : null;
  // The same owner's other addresses in this network (a host with two
  // interfaces here, a VIP's members are separate rows so they don't count).
  const ownerKey = row ? row.host_id ?? row.vip_id ?? row.appliance_id : null;
  const siblings = ownerKey
    ? addresses.filter(
        (a) => a.ip !== row!.ip && (a.host_id ?? a.vip_id ?? a.appliance_id) === ownerKey
      )
    : [];
  const Icon = row ? ownerIcon(row) : null;
  const linkLabel = row?.host_id ? "Open host" : row?.vip_id ? "Open VIP" : "Open appliances";

  const copyButton = (
    <Button
      variant="outline"
      size="sm"
      onClick={copy}
      startContent={copied ? <Check size={13} className="text-success" /> : <Copy size={13} />}
    >
      {copied ? "Copied" : "Copy"}
    </Button>
  );

  return (
    <div className={shell} aria-live="polite">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="font-mono tabular-nums text-[15px] font-medium">{highlightIp}</span>
        {row ? <KindChips row={row} /> : checking ? null : <FreeChip inPool={inPool} />}
      </div>

      {row && row.kind === "reserved" && <p className="mt-1.5 text-default-400">{row.label ?? "Reserved"}</p>}
      {row && row.kind === "reservation" && (
        <p className="mt-1.5 text-default-400">
          Kept for <span className="text-foreground">{row.label}</span>
        </p>
      )}

      {row && row.kind !== "reserved" && row.kind !== "reservation" && (
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
          <Fact label={row.vip_id ? "VIP" : row.appliance_id ? "Appliance" : "Host"}>
            <span className="inline-flex items-center gap-1.5 min-w-0 text-foreground font-medium">
              {Icon && <Icon size={13} className="shrink-0" />}
              <span className="truncate">
                {row.hostname ?? (row.kind === "gateway" ? `Gateway of ${network.subnet}` : "—")}
              </span>
              {row.host_kind && <span className="text-default-400 font-normal">· {row.host_kind}</span>}
            </span>
          </Fact>
          {row.interface && (
            <Fact label="Interface">
              <span className="inline-flex items-center gap-1 font-mono">
                <Cable size={11} />
                {row.interface}
              </span>
            </Fact>
          )}
          {row.mac && (
            <Fact label="MAC">
              <CopyableValue value={row.mac} kind="MAC" className="font-mono" />
            </Fact>
          )}
          {row.cluster && (
            <Fact label="Cluster">
              <ClusterChip cluster={row.cluster} />
            </Fact>
          )}
          {row.model && <Fact label="Model">{row.model}</Fact>}
          {row.label && <Fact label="Note">{row.label}</Fact>}
          {row.gateway && row.kind !== "gateway" && <Fact label="Role">Gateway of this network</Fact>}
          {siblings.length > 0 && (
            <Fact label="Also here">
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
          {checking
            ? "checking…"
            : inPool
              ? "Inside the DHCP pool, handed out by the server"
              : "free — nobody owns this address"}
        </p>
      )}

      <div className="mt-2.5 flex gap-1.5 flex-wrap">
        {/* A reservation is what "Add host here" is for: the host uses it up. */}
        {((!row && !checking && !inPool) || row?.kind === "reservation") && onAddHostAt && (
          <ReadOnlyTooltip show={!canWrite}>
            <Button
              variant="primary"
              size="sm"
              isDisabled={!canWrite}
              onPress={() => onAddHostAt(highlightIp)}
              startContent={<Plus size={13} />}
            >
              Add host here
            </Button>
          </ReadOnlyTooltip>
        )}
        {!row && !checking && !inPool && <ReserveButton network={network} ip={highlightIp} canWrite={canWrite} />}
        {row?.kind === "reservation" && <ReservationControls network={network} row={row} canWrite={canWrite} />}
        {copyButton}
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
