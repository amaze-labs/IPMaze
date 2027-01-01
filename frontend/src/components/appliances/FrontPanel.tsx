import { useState, type CSSProperties, type DragEvent } from "react";
import { Plus, RadioTower } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ApplianceOverview, OverviewPort, PanelLayout } from "@/api/schemas";
import { Tooltip } from "@/components/ui/Tooltip";
import { VlanTip } from "@/components/appliances/PortVlans";
import { NO_VLAN_NAMES, type VlanNames } from "@/lib/vlans";
import { airUplink, broadcasts, isAirPort, isCopper, onLine, peerAddress, peerAddressText, peerLabel, portSpec, peerHidden } from "@/lib/appliances";
import { uplinkKind } from "@/lib/uplinks";
import { portShape, resolvePanel, type Cell, type HoleCell } from "@/lib/panelLayout";
import { cellMark, portName, printedNumber } from "@/lib/ports";
import { poeName, poeShort, poeSupply, suppliesPoe, takesPoe } from "@/lib/poe";
import { PoeStrip } from "@/components/common/Poe";
import { RadioBadge } from "@/components/appliances/RadioBadge";
import { cn } from "@/lib/utils";
import { HiddenEnd } from "@/components/common/HiddenEnd";

/** The bar across a port turned off on the device (#707), in two pieces: what
 *  the cell says stays readable between them. Whole on the thumbnail and in
 *  the legend, where it says nothing. */
function OffBar({ whole = false }: { whole?: boolean }) {
  return (
    <svg aria-hidden className="pointer-events-none absolute inset-[2px] h-[calc(100%-4px)] w-[calc(100%-4px)] overflow-visible opacity-70">
      <g stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
        {whole ? (
          <line x1="0" y1="100%" x2="100%" y2="0" />
        ) : (
          <>
            <line x1="0" y1="100%" x2="26%" y2="74%" />
            <line x1="74%" y1="26%" x2="100%" y2="0" />
          </>
        )}
      </g>
    </svg>
  );
}

type GridTrack = { kind: "copper" | "cage" | "cell" | "gap" } | { kind: "handle"; block: number; after: number };

/** Where a dragged port lands (#519): on a port (the two swap), beside one
 *  (it goes there), or on an empty place (it moves into it). */
export type PanelDrop =
  | { kind: "swap"; toId: string }
  | { kind: "insert"; toId: string; side: "before" | "after" }
  | { kind: "hole"; place: number };

const sameDrop = (a: PanelDrop | null, b: PanelDrop | null) => JSON.stringify(a) === JSON.stringify(b);

/**
 * An appliance's front panel, drawn from its ports and its saved layout
 * (`lib/panelLayout.ts`: blocks of port ranges; without one, all copper in
 * two rows past 8, odd on top, then the cages). Columns shrink with the
 * container down to a floor, then the panel scrolls, so a 48-port switch
 * fits a detail column and still reads on a phone.
 *
 * `lg` is interactive: every port has a tooltip saying what it is cabled to,
 * and a click selects it; `onSelect` is told whether the click asked to add
 * to the selection (shift / cmd / ctrl), for picking a bond's members. `sm` is the card thumbnail, no text, no tooltip.
 * `onSplit` (the layout editor) puts a "+" between the columns of a block
 * that splits it there.
 *
 * A PoE port (#583) has a `PoeStrip` hanging under its `lg` cell: the standard
 * it supplies, solid while it powers a device, red when that device needs
 * more. Every cell keeps its size and the strip counts for no alignment: with
 * any PoE port, all the cells leave room for one below them.
 *
 * A port turned off on the device (#707) has a bar across it: grey with no
 * cable, else still in the colour of what it is cabled to.
 *
 * One that broadcasts Wi-Fi (#630) has its `RadioBadge` on the top right
 * corner: the frame is then outside the scroller, with a wider right side, so
 * the badge is neither clipped nor scrolled away and no port goes under it.
 *
 * A block's holes (#511) are drawn as empty places, so the ports around them
 * keep theirs; in the editor `onSelectHole` makes them clickable and
 * `holeLabel` says the number the place stands for (#519: a place is not a
 * printed number, so nothing is shown without one). `onDrop` (the editor,
 * #512, #519) lets a port be dragged: onto another one's middle to swap
 * them, onto its left or right third to put it there, or onto an empty
 * place; the gaps between cells take the drop the last cell pointed at.
 */
export function FrontPanel({
  appliance,
  vlanNames = NO_VLAN_NAMES,
  layout,
  size = "lg",
  selectedIds,
  onSelect,
  usable,
  onSplit,
  newIds,
  onSelectHole,
  selectedHole,
  onDrop,
  canDrag,
  canDropOn,
  holeLabel,
  holeAriaLabel,
  radioSelected,
  onSelectRadio,
}: {
  appliance: Pick<ApplianceOverview, "kind" | "ports" | "bonds" | "panel_layout" | "wireless_path" | "integrated_ap" | "wifis" | "wifi_clients">;
  /** A draft to draw instead of the saved layout (the editor's preview). */
  layout?: PanelLayout | null;
  /** What the site's VLANs are called, for the tooltips. */
  vlanNames?: VlanNames;
  size?: "sm" | "lg";
  /** The selected port, or a bond's members being picked. */
  selectedIds?: ReadonlySet<string>;
  onSelect?: (port: OverviewPort, additive: boolean) => void;
  /** Picking one end of a cable (#726): the ports it is false for are dimmed
   *  and can't be selected. */
  usable?: (port: OverviewPort) => boolean;
  onSplit?: (block: number, afterNumber: number) => void;
  /** Ports the layout editor's draft creates on save: drawn dashed. */
  newIds?: ReadonlySet<string>;
  /** The editor: a click on an empty place (#511). */
  onSelectHole?: (number: number) => void;
  selectedHole?: number | null;
  /** The editor: where a dragged port was dropped (#512, #519). */
  onDrop?: (fromId: string, drop: PanelDrop) => void;
  canDrag?: (port: OverviewPort) => boolean;
  /** Which ports a dragged one may land on or beside (default: the draggable ones). */
  canDropOn?: (port: OverviewPort) => boolean;
  /** The editor: what an empty place shows (null = nothing), by its place. */
  holeLabel?: (place: number) => string | null;
  holeAriaLabel?: (place: number) => string;
  radioSelected?: boolean;
  /** `lg`: makes the radio's badge a button. */
  onSelectRadio?: () => void;
}) {
  const { t } = useTranslation(["appliances", "common"]);
  const lg = size === "lg";
  const strips = lg && appliance.ports.some((p) => suppliesPoe(p, appliance.kind));
  const panel = resolvePanel(appliance.ports, layout !== undefined ? layout : appliance.panel_layout);
  const bondName = new Map(appliance.bonds.map((b) => [b.id, b.name]));
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<PanelDrop | null>(null);
  const draggable = (p: OverviewPort) => !!onDrop && (canDrag ? canDrag(p) : true);
  const droppable = (p: OverviewPort) => !!onDrop && (canDropOn ? canDropOn(p) : draggable(p));
  // dragover fires every few ms: re-render only when the target changes.
  const point = (d: PanelDrop | null) => setOver((o) => (sameDrop(o, d) ? o : d));
  const endDrag = () => {
    setDragId(null);
    setOver(null);
  };

  // Interleave the editor's split handles between the columns of a block
  // that a range can split: one row, or two rows numbered by column (1 over
  // 2 or 2 over 1).
  const grid: GridTrack[] = [];
  const gridCol: number[] = []; // logical column (1-based) → grid column (1-based)
  const lastNumber = new Map<number, number>(); // logical column → its highest port
  for (const c of panel.cells) lastNumber.set(c.col, Math.max(lastNumber.get(c.col) ?? -1, c.port.number));
  for (const h of panel.holes) lastNumber.set(h.col, Math.max(lastNumber.get(h.col) ?? -1, h.number));
  const handleAfter = new Map<number, number>(); // logical column → block index
  if (onSplit) {
    for (const { group, cols } of panel.groups) {
      if (group.block === null || (group.rows === 2 && group.order === "rows")) continue;
      cols.slice(0, -1).forEach((c) => handleAfter.set(c, group.block!));
    }
  }
  panel.tracks.forEach((kind, i) => {
    grid.push({ kind });
    gridCol[i + 1] = grid.length;
    const block = handleAfter.get(i + 1);
    if (block !== undefined) grid.push({ kind: "handle", block, after: lastNumber.get(i + 1)! });
  });
  // What the place a split handle cuts after is called: its port, else the empty place.
  const placeName = (n: number) => {
    const c = panel.cells.find((x) => x.port.number === n);
    return c ? portName(c.port, appliance.kind) : (holeAriaLabel?.(n) ?? t("panel.aria.holeUnnumbered"));
  };

  // Fixed tracks between a floor and a ceiling: the grid grows up to the
  // ceiling, shrinks to the floor, and the wrapper scrolls past that.
  // In the editor a gap is wider than a handle, or the blocks would not read.
  const width = {
    copper: lg ? (strips ? "minmax(23px,38px)" : "minmax(18px,38px)") : "minmax(6px,14px)",
    cage: lg ? "minmax(26px,48px)" : "minmax(9px,19px)",
    cell: lg ? "minmax(54px,64px)" : "minmax(14px,24px)",
    gap: lg ? (onSplit ? "22px" : "10px") : "4px",
    handle: "6px",
  };
  const template = grid.map((g) => width[g.kind]).join(" ");

  // What goes before the numbers (#636), once above the ports that share it:
  // a run of columns, over the gap between two blocks too. The cells keep the
  // number alone.
  const prefixAt = new Map<number, string | null>(); // logical column → its ports' prefix, null = they differ
  for (const { port, col } of lg ? panel.cells : []) {
    const prefix = printedNumber(port) === null ? "" : (port.number_prefix ?? "");
    prefixAt.set(col, prefixAt.has(col) && prefixAt.get(col) !== prefix ? null : prefix);
  }
  const captions: { prefix: string; from: number; to: number }[] = [];
  panel.tracks.forEach((kind, i) => {
    if (kind === "gap" || !prefixAt.has(i + 1)) return;
    const prefix = prefixAt.get(i + 1);
    const last = captions[captions.length - 1];
    if (last && last.prefix === prefix) last.to = i + 1;
    else captions.push({ prefix: prefix ?? "", from: i + 1, to: i + 1 });
  });
  const captioned = captions.some((c) => c.prefix);
  const top = captioned ? 1 : 0; // the captions' row

  const place = (c: Cell<OverviewPort>): CSSProperties => ({
    gridColumn: gridCol[c.col],
    gridRow: c.span ? `${1 + top} / span 2` : c.row + top,
    alignSelf: c.span ? "center" : undefined,
  });

  const cell = (c: Cell<OverviewPort>) => {
    const p = c.port;
    const cage = !isCopper(p);
    const supply = suppliesPoe(p, appliance.kind) ? (p.poe_standard ?? "unknown") : null;
    // a cellular modem (#361): a pill with an antenna and its media
    const cell = portShape(p) === "cell";
    const fresh = !!newIds?.has(p.id);
    const off = !!usable && !usable(p);
    // A WAN port on its recorded Internet line is in use (#522), a cable or not.
    // An access point's uplink over the air (#580): in use, by no cable.
    const air = isAirPort(appliance, p) ? airUplink(appliance) : null;
    const state = air ? "air" : fresh ? "new" : onLine(p) ? "line" : peerHidden(p) ? "hidden" : !p.peer ? (p.disabled ? "disabled" : "free") : p.peer.kind === "host" ? "host" : "appliance";
    const framed = lg && !!supply; // what goes round the port goes round its strip too
    const powering = framed && (p.poe_out === "powered" || p.poe_out === "short");
    const outline = cn(
      selectedIds?.has(p.id) && "outline-2 outline-offset-2 outline-primary",
      over?.kind === "swap" && over.toId === p.id && "outline-2 outline-offset-2 outline-link"
    );
    const cls = cn(
      "relative flex items-center justify-center font-mono font-semibold tabular-nums",
      lg ? "h-7 rounded-[6px] text-[10.5px]" : "h-3 rounded-[3px]",
      strips && "mb-3",
      powering && "rounded-b-none",
      cage && !cell && (lg ? "rounded-[3px]" : "rounded-[2px]"),
      cell && "rounded-full gap-0.5",
      state === "free" && "bg-background text-default-500 dark:text-default-400",
      state === "disabled" && "bg-default-200 text-default-600 dark:bg-default-300 dark:text-default-500",
      state === "hidden" && "bg-default-300 text-default-700",
      state === "host" && "bg-success/85 text-black/70",
      state === "appliance" && "bg-appliance/90 text-black/70",
      state === "line" && "bg-danger/20 text-danger-700 dark:bg-danger/30 dark:text-danger-200",
      state === "air" && "border-[1.5px] border-dashed border-appliance bg-appliance/15 text-appliance-fg",
      state === "new" && "bg-primary/10 text-link outline-1 outline-dashed -outline-offset-1 outline-link",
      // One ring per port: `cn` is plain clsx, so two ring colours on the
      // same cell would leave the winner to stylesheet order.
      p.role === "wan"
        ? cn("ring-inset ring-danger", lg ? "ring-2" : "ring-[1.5px]")
        : state === "free" && "ring-1 ring-inset ring-foreground/15",
      dragId === p.id ? "opacity-40" : off && "opacity-30",
      !framed && outline
    );
    // Dropping here puts the port beside this one: a bar in the gap on that side.
    const insertSide = over?.kind === "insert" && over.toId === p.id ? over.side : null;
    const marks = (
      <>
        {p.disabled && <OffBar />}
        {lg &&
          (cell ? (
            <>
              <RadioTower size={11} aria-hidden />
              <span className="text-[9px] tracking-wide">{p.media}</span>
            </>
          ) : p.role === "mgmt" ? (
            <span className="text-[8px] tracking-wide">MGMT</span>
          ) : appliance.kind === "ap" && p.number === 0 ? (
            <span>{t("panel.up")}</span>
          ) : printedNumber(p) === null ? (
            // #519: a port the device prints no number for shows its media,
            // small like MGMT.
            <span className="text-[8px] tracking-wide">{cellMark(p)}</span>
          ) : (
            <span>{cellMark(p)}</span>
          ))}
        {framed && (
          <>
            <PoeStrip supply={supply} state={p.poe_out} className="absolute inset-x-0 top-full rounded-b-[6px]" />
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-x-0 top-0 -bottom-3 rounded-[6px] group-focus-visible/port:outline-2 group-focus-visible/port:outline-primary",
                outline
              )}
            />
          </>
        )}
        {p.bond_id && (
          <span aria-hidden className={cn("absolute inset-x-0 rounded-full bg-lag", lg ? cn(framed ? "-bottom-[17px]" : "-bottom-[5px]", "h-0.5") : "-bottom-[3px] h-px")} />
        )}
        {insertSide && (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 w-0.5 rounded-full bg-link"
            style={{ [insertSide === "before" ? "left" : "right"]: -3 }}
          />
        )}
      </>
    );
    if (!lg) {
      return (
        <span key={p.id} className={cls} style={place(c)}>
          {p.disabled && <OffBar whole />}
        </span>
      );
    }

    const bare = portSpec(appliance, p);
    // With no cable it is said in place of "free".
    const spec = p.disabled && state !== "disabled" ? `${bare} · ${t("common:states.disabled")}` : bare;
    const addr = p.peer ? peerAddressText(peerAddress(p.peer)) : null;
    const lag = p.bond_id ? bondName.get(p.bond_id) : null;
    const tip = (
      <div className="flex max-w-64 flex-col gap-0.5 px-1 py-0.5 text-xs">
        <span className="font-medium">{spec}</span>
        {fresh ? (
          <span className="text-link">{t("panel.tipNew")}</span>
        ) : air ? (
          <span className="font-mono text-default-600">
            → {air.name}
            <span className="font-sans text-default-400"> · {t("common:overTheAir")}</span>
          </span>
        ) : p.peer ? (
          <span className="font-mono text-default-600">
            → {peerLabel(p.peer)}
            {addr && <span className="text-default-400"> · {addr}</span>}
            {p.peer.bond_name && <span className="text-default-400"> ({p.peer.bond_name})</span>}
          </span>
        ) : peerHidden(p) ? (
          <HiddenEnd />
        ) : p.uplink ? (
          <span className="text-default-600">→ {[uplinkKind(p.uplink), p.uplink.carrier].filter(Boolean).join(" · ")}</span>
        ) : (
          <span className={p.disabled ? "text-default-600" : "text-default-400"}>{t(p.disabled ? "common:states.disabled" : "common:states.free")}</span>
        )}
        {lag && <span className="font-mono text-lag-fg">{t("panel.lag", { name: lag })}</span>}
        {!fresh && <VlanTip port={p} names={vlanNames} />}
        {(p.poe_out === "powered" || p.poe_out === "short") && p.peer?.poe_needed && (
          <span className={p.poe_out === "short" ? "text-danger" : "text-warning"}>
            {p.poe_out === "short"
              ? t("common:poe.shortHere", poeShort(p.peer.poe_needed, p.poe_standard ?? "unknown"))
              : t("common:poe.poweredByPort")}
          </span>
        )}
        {p.poe_in === "powered" && <span className="text-warning">{t("common:poe.poweredByCable")}</span>}
        {p.poe_in === "short" && (
          <span className="text-danger">
            {t("common:poe.shortThere", poeShort(takesPoe(appliance, p) ?? "unknown", p.peer?.port_poe_standard ?? "unknown"))}
          </span>
        )}
      </div>
    );
    const label = fresh
      ? t("panel.aria.new", { spec })
      : air
        ? t("panel.aria.connectedAir", { spec, peer: air.name })
      : p.peer
        ? addr
          ? t("panel.aria.connectedAddr", { spec, peer: peerLabel(p.peer), addr })
          : t("panel.aria.connected", { spec, peer: peerLabel(p.peer) })
        : peerHidden(p)
          ? t("panel.aria.connected", { spec, peer: t("common:cantSee") })
        : p.uplink
          ? t("panel.aria.line", { spec, line: uplinkKind(p.uplink) })
          : t(p.disabled ? "panel.aria.disabled" : "panel.aria.free", { spec });
    return (
      <Tooltip
        key={p.id}
        content={tip}
        delay={120}
        className={cn(
          cls,
          "min-w-0",
          // HeroUI's own focus ring goes round the port alone: off, but not the
          // ring a WAN or a free port always has.
          framed
            ? cn("group/port outline-none focus-visible:ring-offset-0", p.role !== "wan" && state !== "free" && "focus-visible:ring-0")
            : "focus-visible:outline-2 focus-visible:outline-primary",
          off ? "cursor-not-allowed" : "cursor-pointer",
          // A brightness hover lightens a free port's number and hairline to
          // nothing on the white ground, so free ports darken their own ring
          // and lift the cell instead.
          !off &&
            (state === "free"
              ? cn("transition-colors hover:bg-content2", p.role !== "wan" && "hover:ring-foreground/30")
              : state === "disabled"
                ? "transition-colors hover:bg-default-300 dark:hover:bg-default-200"
                : "transition-[filter] hover:brightness-125")
        )}
        triggerProps={{
          "aria-label": label,
          "aria-pressed": !!selectedIds?.has(p.id),
          ...(off && { "aria-disabled": true, tabIndex: -1 }),
          style: place(c),
          ...(onDrop && {
            draggable: draggable(p),
            onDragStart: (e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", p.id);
              setDragId(p.id);
            },
            onDragEnd: endDrag,
            // The drop itself is the panel's (below), so the gaps take it too.
            onDragOver: (e) => {
              if (!dragId) return;
              if (p.id === dragId || !droppable(p)) return point(null);
              const r = e.currentTarget.getBoundingClientRect();
              const x = (e.clientX - r.left) / r.width;
              point(
                x < 1 / 3
                  ? { kind: "insert", toId: p.id, side: "before" }
                  : x > 2 / 3
                    ? { kind: "insert", toId: p.id, side: "after" }
                    : { kind: "swap", toId: p.id }
              );
            },
          }),
          onClick: (e) => !off && onSelect?.(p, e.shiftKey || e.metaKey || e.ctrlKey),
          onKeyDown: (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              if (!off) onSelect?.(p, e.shiftKey || e.metaKey || e.ctrlKey);
            }
          },
        }}
      >
        {marks}
      </Tooltip>
    );
  };

  // An empty place a block keeps for a removed port (#511).
  const hole = (h: HoleCell) => {
    const style: CSSProperties = { gridColumn: gridCol[h.col], gridRow: h.row + top };
    const cls = cn(
      "flex items-center justify-center border border-dashed border-foreground/15 font-mono tabular-nums text-default-300",
      lg ? "h-7 rounded-[6px] text-[10.5px]" : "h-3 rounded-[3px]",
      strips && "mb-3"
    );
    if (!lg || !onSelectHole) return <span key={`hole-${h.number}`} aria-hidden className={cls} style={style} />;
    const aria = holeAriaLabel?.(h.number) ?? t("panel.aria.holeUnnumbered");
    const target = over?.kind === "hole" && over.place === h.number;
    return (
      <button
        key={`hole-${h.number}`}
        type="button"
        aria-label={aria}
        aria-pressed={selectedHole === h.number}
        title={aria}
        onClick={() => onSelectHole(h.number)}
        onDragOver={onDrop ? () => dragId && point({ kind: "hole", place: h.number }) : undefined}
        className={cn(
          cls,
          "cursor-pointer hover:border-foreground/30 focus-visible:outline-2 focus-visible:outline-primary",
          selectedHole === h.number && "outline-2 outline-offset-2 outline-primary",
          target && "border-solid border-link outline-2 outline-offset-2 outline-link"
        )}
        style={style}
      >
        {holeLabel?.(h.number) ?? ""}
      </button>
    );
  };

  if (appliance.ports.length === 0) {
    return lg ? <p className="text-sm text-default-400">{t("panel.noPorts")}</p> : null;
  }
  const radio = broadcasts(appliance);
  const frame = cn("border border-foreground/[0.08] bg-gradient-to-b from-content2 to-content1", lg ? "rounded-2xl" : "rounded-[9px]");
  const scroller = (
    <div className="max-w-full overflow-x-auto [scrollbar-width:thin]">
      <div
        className={cn(
          // select-none: a shift-click picks a port, not the text of its number.
          "select-none",
          // min-w-min: past the floor the box grows with its tracks, so the
          // panel scrolls whole instead of ports spilling out of it.
          lg ? "w-full min-w-min gap-x-1 gap-y-2" : "gap-[2px]",
          radio
            ? cn("grid min-w-min", lg ? "p-3 pb-4 pr-1" : "p-1.5 pr-1")
            : cn("inline-grid", frame, lg ? "p-3 pb-4" : "p-1.5")
        )}
        style={{ gridTemplateColumns: template, gridTemplateRows: `repeat(${panel.rows + top}, auto)`, justifyContent: "start" }}
        {...(onDrop && {
          // The panel takes every drop, so a gap between cells keeps the
          // last target the pointer showed.
          onDragOver: (e: DragEvent<HTMLDivElement>) => {
            if (!dragId) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
          },
          onDragLeave: (e: DragEvent<HTMLDivElement>) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
          },
          onDrop: (e: DragEvent<HTMLDivElement>) => {
            e.preventDefault();
            if (dragId && over && (over.kind === "hole" || over.toId !== dragId)) onDrop(dragId, over);
            endDrag();
          },
        })}
      >
        {captions.map(
          (c) =>
            c.prefix && (
              // The ports' names say it too, so a screen reader needs no caption.
              <span
                key={`p${c.from}`}
                aria-hidden
                title={c.prefix}
                className="truncate border-b border-link/40 pb-0.5 font-mono text-[10.5px] font-semibold text-link"
                style={{ gridColumn: `${gridCol[c.from]} / ${gridCol[c.to] + 1}`, gridRow: 1 }}
              >
                {c.prefix}
              </span>
            )
        )}
        {panel.cells.map(cell)}
        {panel.holes.map(hole)}
        {grid.map((g, i) =>
          g.kind === "handle" ? (
            <button
              key={`h${i}`}
              type="button"
              aria-label={t("panel.splitAfter", { name: placeName(g.after) })}
              title={t("panel.gapAfter", { name: placeName(g.after) })}
              onClick={() => onSplit?.(g.block, g.after)}
              onDragOver={() => dragId && point(null)}
              className={cn(
                "group relative flex items-center justify-center rounded-[4px] text-transparent hover:bg-primary/15 hover:text-link focus-visible:bg-primary/15 focus-visible:text-link focus-visible:outline-none",
                strips && "mb-3"
              )}
              style={{ gridColumn: i + 1, gridRow: `${1 + top} / span ${panel.rows}` }}
            >
              <Plus size={10} strokeWidth={3} aria-hidden />
            </button>
          ) : null
        )}
      </div>
    </div>
  );
  if (!radio) return scroller;
  return (
    <div className={cn("relative max-w-full", frame, lg ? "pr-[22px]" : "w-fit pr-3")}>
      {scroller}
      <RadioBadge appliance={appliance} size={size} selected={radioSelected} onSelect={onSelectRadio} />
    </div>
  );
}

/** What the drawing of THIS appliance shows: the "to the Internet" swatch
 *  only with a recorded Internet line (#522), the PoE marks only for what its
 *  ports supply (#583), "disabled" only with one (#707), "radio" only when it broadcasts (#630). */
export function FrontPanelLegend({ appliance }: { appliance: Pick<ApplianceOverview, "kind" | "ports" | "wireless_path" | "integrated_ap"> }) {
  const { t } = useTranslation(["appliances", "common"]);
  const lines = appliance.ports.some(onLine);
  const disabled = appliance.ports.some((p) => p.disabled);
  const poe = appliance.ports.filter((p) => suppliesPoe(p, appliance.kind));
  const supplies = new Set(poe.map(poeSupply));
  // Both bt types are drawn, and called, PoE++: one entry.
  const marks = (["af", "at", supplies.has("bt3") ? "bt3" : "bt4", "passive", "unknown"] as const).filter((s) => supplies.has(s));
  const item = (swatch: string, label: string) => (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={cn("inline-block", swatch)} />
      {label}
    </span>
  );
  return (
    <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[11px] text-default-400">
      {item("h-2.5 w-2.5 rounded-[3px] bg-success", t("legend.toHost"))}
      {item("h-2.5 w-2.5 rounded-[3px] bg-appliance", t("legend.toAppliance"))}
      {airUplink(appliance) && item("h-2.5 w-2.5 rounded-[3px] border border-dashed border-appliance", t("legend.overAir"))}
      {appliance.ports.some(peerHidden) && item("h-2.5 w-2.5 rounded-[3px] bg-default-300", t("legend.cantSee"))}
      {item("h-2.5 w-2.5 rounded-[3px] ring-1 ring-inset ring-foreground/25", t("legend.free"))}
      {disabled && (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="relative inline-block h-2.5 w-2.5 rounded-[3px] bg-default-200 text-default-600 dark:bg-default-300 dark:text-default-500">
            <OffBar whole />
          </span>
          {t("legend.disabled")}
        </span>
      )}
      {item("h-0.5 w-3 rounded-full bg-lag", "LAG")}
      {item("h-2.5 w-2.5 rounded-[3px] ring-[1.5px] ring-inset ring-danger", "WAN")}
      {lines && item("h-2.5 w-2.5 rounded-[3px] bg-danger/20 ring-[1.5px] ring-inset ring-danger dark:bg-danger/30", t("legend.toInternet"))}
      {broadcasts(appliance) && item("h-[11px] w-[11px] rounded-full border-[1.5px] border-appliance bg-appliance/15", t("legend.radio"))}
      {marks.map((s) => (
        <span key={s} className="inline-flex items-center gap-1">
          <PoeStrip supply={s} />
          {s === "unknown" ? t("legend.poeUnknown") : poeName(s)}
        </span>
      ))}
      {poe.some((p) => p.poe_out === "powered") && (
        <span className="inline-flex items-center gap-1.5">
          <PoeStrip supply="af" state="powered" className="w-5 rounded-[3px]" />
          {t("legend.powers")}
        </span>
      )}
      {poe.some((p) => p.poe_out === "short") && (
        <span className="inline-flex items-center gap-1.5">
          <PoeStrip supply="af" state="short" className="w-5 rounded-[3px]" />
          {t("legend.notEnough")}
        </span>
      )}
    </div>
  );
}
