import type { CSSProperties } from "react";

import type { ApplianceOverview, OverviewPort } from "@/api/schemas";
import { Tooltip } from "@/components/ui/Tooltip";
import { isCopper, peerAddress, peerLabel, portSpec } from "@/lib/appliances";
import { cn } from "@/lib/utils";

/**
 * An appliance's front panel, drawn from its ports: copper on the left —
 * in two rows past 8 ports, odd on top and even below, the way switches
 * number them — and cages (SFP…) on the right. Columns shrink with the
 * container down to a floor, then the panel scrolls, so a 48-port switch
 * fits a detail column and still reads on a phone.
 *
 * `lg` is interactive: every port has a tooltip saying what it is cabled to,
 * and a click selects it. `sm` is the card thumbnail, no text, no tooltip.
 */
export function FrontPanel({
  appliance,
  size = "lg",
  selectedId,
  onSelect,
}: {
  appliance: Pick<ApplianceOverview, "kind" | "ports" | "bonds">;
  size?: "sm" | "lg";
  selectedId?: string | null;
  onSelect?: (port: OverviewPort) => void;
}) {
  const copper = appliance.ports.filter(isCopper);
  const cages = appliance.ports.filter((p) => !isCopper(p));
  const rows = copper.length > 8 ? 2 : 1;
  const cuCols = Math.ceil(copper.length / rows);
  const sfRows = rows === 2 && cages.length > 1 ? 2 : 1;
  const sfCols = Math.ceil(cages.length / sfRows);
  const lg = size === "lg";
  const bondName = new Map(appliance.bonds.map((b) => [b.id, b.name]));

  // Fixed tracks between a floor and a ceiling: the grid grows up to the
  // ceiling, shrinks to the floor, and the wrapper scrolls past that.
  const cu = lg ? "minmax(20px,38px)" : "minmax(6px,14px)";
  const sf = lg ? "minmax(26px,48px)" : "minmax(9px,19px)";
  const template = [cuCols && `repeat(${cuCols},${cu})`, cages.length && cuCols && (lg ? "12px" : "4px"), sfCols && `repeat(${sfCols},${sf})`]
    .filter(Boolean)
    .join(" ");

  const place = (p: OverviewPort, i: number, cage: boolean): CSSProperties => {
    const r = cage ? sfRows : rows;
    const col = Math.floor(i / r) + 1 + (cage && cuCols ? cuCols + 1 : 0);
    return { gridColumn: col, gridRow: (i % r) + 1 };
  };

  const cell = (p: OverviewPort, i: number, cage: boolean) => {
    const state = !p.peer ? "free" : p.peer.kind === "host" ? "host" : "appliance";
    const cls = cn(
      "relative flex items-center justify-center font-mono font-semibold tabular-nums",
      lg ? "h-7 rounded-[6px] text-[10.5px]" : "h-3 rounded-[3px]",
      cage && (lg ? "rounded-[3px]" : "rounded-[2px]"),
      state === "free" && "bg-background text-default-400",
      state === "host" && "bg-success/85 text-black/70",
      state === "appliance" && "bg-appliance/90 text-black/70",
      // One ring per port: `cn` is plain clsx, so two ring colours on the
      // same cell would leave the winner to stylesheet order.
      p.role === "wan"
        ? cn("ring-inset ring-danger", lg ? "ring-2" : "ring-[1.5px]")
        : state === "free" && "ring-1 ring-inset ring-foreground/15",
      p.id === selectedId && "outline-2 outline-offset-2 outline-primary"
    );
    const marks = (
      <>
        {lg && <span>{appliance.kind === "ap" && p.number === 0 ? "UP" : p.number}</span>}
        {lg && p.poe && <span aria-hidden className="absolute right-0.5 top-0.5 h-1 w-1 rounded-full bg-warning" />}
        {p.bond_id && (
          <span aria-hidden className={cn("absolute inset-x-0 rounded-full bg-cyan-400", lg ? "-bottom-[5px] h-0.5" : "-bottom-[3px] h-px")} />
        )}
      </>
    );
    if (!lg) return <span key={p.id} className={cls} style={place(p, i, cage)} />;

    const spec = portSpec(appliance, p);
    const addr = p.peer ? peerAddress(p.peer) : null;
    const lag = p.bond_id ? bondName.get(p.bond_id) : null;
    const tip = (
      <div className="flex max-w-64 flex-col gap-0.5 px-1 py-0.5 text-xs">
        <span className="font-medium">{spec}</span>
        {p.peer ? (
          <span className="font-mono text-default-600">
            → {peerLabel(p.peer)}
            {addr && <span className="text-default-400"> · {addr}</span>}
            {p.peer.bond_name && <span className="text-default-400"> ({p.peer.bond_name})</span>}
          </span>
        ) : (
          <span className="text-default-400">Free</span>
        )}
        {lag && <span className="font-mono text-cyan-400">LAG {lag}</span>}
      </div>
    );
    const label = `${spec}: ${p.peer ? `connected to ${peerLabel(p.peer)}${addr ? `, ${addr}` : ""}` : "free"}`;
    return (
      <Tooltip
        key={p.id}
        content={tip}
        delay={120}
        className={cn(cls, "min-w-0 cursor-pointer transition-[filter] hover:brightness-125 focus-visible:outline-2 focus-visible:outline-primary")}
        triggerProps={{
          "aria-label": label,
          "aria-pressed": p.id === selectedId,
          style: place(p, i, cage),
          onClick: () => onSelect?.(p),
          onKeyDown: (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onSelect?.(p);
            }
          },
        }}
      >
        {marks}
      </Tooltip>
    );
  };

  if (appliance.ports.length === 0) {
    return lg ? <p className="text-sm text-default-400">No ports recorded.</p> : null;
  }
  return (
    <div className="max-w-full overflow-x-auto [scrollbar-width:thin]">
      <div
        className={cn(
          "inline-grid border border-foreground/[0.08] bg-gradient-to-b from-content2 to-content1",
          lg ? "w-full min-w-min gap-x-1 gap-y-2 rounded-2xl p-3 pb-4 sm:gap-x-1.5" : "gap-[2px] rounded-[9px] p-1.5"
        )}
        style={{ gridTemplateColumns: template, justifyContent: "start" }}
      >
        {copper.map((p, i) => cell(p, i, false))}
        {cages.map((p, i) => cell(p, i, true))}
      </div>
    </div>
  );
}

export function FrontPanelLegend() {
  const item = (swatch: string, label: string) => (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={cn("inline-block", swatch)} />
      {label}
    </span>
  );
  return (
    <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[11px] text-default-400">
      {item("h-2.5 w-2.5 rounded-[3px] bg-success", "to a host")}
      {item("h-2.5 w-2.5 rounded-[3px] bg-appliance", "to an appliance")}
      {item("h-2.5 w-2.5 rounded-[3px] ring-1 ring-inset ring-foreground/25", "free")}
      {item("h-1.5 w-1.5 rounded-full bg-warning", "PoE")}
      {item("h-0.5 w-3 rounded-full bg-cyan-400", "LAG")}
      {item("h-2.5 w-2.5 rounded-[3px] ring-[1.5px] ring-inset ring-danger", "WAN")}
    </div>
  );
}
