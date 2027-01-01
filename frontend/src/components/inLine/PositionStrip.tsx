import { useTranslation } from "react-i18next";

import type { InLineOverview } from "@/api/schemas";
import { Tooltip } from "@/components/ui/Tooltip";
import { nodeText, passNodes } from "@/lib/inLine";
import { cn } from "@/lib/utils";

/** Positions in a row, as a rack panel numbers them. */
const PER_ROW = 24;

/** The positions of a device, 24 to a row. `lg` says what passes through
 *  each one and picks it; `sm` is the card's thumbnail. */
export function PositionStrip({
  device,
  size = "lg",
  selected,
  onSelect,
}: {
  device: Pick<InLineOverview, "positions" | "used" | "passes">;
  size?: "sm" | "lg";
  selected?: number | null;
  onSelect?: (position: number) => void;
}) {
  const { t } = useTranslation(["inLine", "common"]);
  const lg = size === "lg";
  const used = new Set(device.used);
  const passes = new Map(device.passes.map((p) => [p.position, p]));
  const cols = Math.min(PER_ROW, device.positions);
  return (
    <div className="max-w-full overflow-x-auto [scrollbar-width:thin]">
      <div
        className={cn(
          "grid min-w-min border border-foreground/[0.08] bg-gradient-to-b from-content2 to-content1",
          lg ? "gap-1 rounded-2xl p-3" : "w-fit gap-0.5 rounded-[9px] px-1.5 py-1.5"
        )}
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(${lg ? "26px, 38px" : "5px, 17px"}))` }}
      >
        {Array.from({ length: device.positions }, (_, i) => i + 1).map((n) => {
          const on = used.has(n);
          if (!lg) return <span key={n} className={cn("h-3 rounded-[2px]", on ? "bg-default-400" : "ring-1 ring-inset ring-foreground/15")} />;
          const pass = passes.get(n);
          const path = pass && passNodes(pass).map(nodeText).join(" → ");
          return (
            <Tooltip
              key={n}
              delay={120}
              content={
                <div className="flex max-w-72 flex-col gap-0.5 px-1 py-0.5 text-xs">
                  <span className="font-medium">{t("detail.position", { n })}</span>
                  <span className={path ? "font-mono text-default-600" : "text-default-400"}>{path ?? t(on ? "detail.legendUsed" : "common:states.free")}</span>
                </div>
              }
              className={cn(
                "flex h-10 min-w-0 cursor-pointer items-center justify-center rounded-[6px] font-mono text-[10.5px] font-semibold tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-primary",
                on ? "bg-default-400 text-black/80 hover:bg-default-500" : "bg-background text-default-500 ring-1 ring-inset ring-foreground/15 hover:bg-content2 hover:ring-foreground/30 dark:text-default-400",
                selected === n && "outline-2 outline-offset-2 outline-primary"
              )}
              triggerProps={{
                "aria-label": path ? t("detail.ariaUsed", { n, path }) : t(on ? "detail.ariaUsedOnly" : "detail.ariaFree", { n }),
                "aria-pressed": selected === n,
                onClick: () => onSelect?.(n),
                onKeyDown: (e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect?.(n);
                  }
                },
              }}
            >
              {n}
            </Tooltip>
          );
        })}
      </div>
    </div>
  );
}
