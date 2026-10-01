import { labelColor } from "@/lib/labelColor";
import { cn } from "@/lib/utils";

/** A label as a coloured pill: the colour is derived from its id, so it is
 *  the same everywhere and never follows the accent. */
export function LabelBadge({ id, name, size = "md", className }: {
  id: string;
  name: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const c = labelColor(id);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border font-mono font-medium uppercase tracking-wider",
        size === "sm" && "h-[18px] px-1.5 text-[9.5px]",
        size === "md" && "h-[22px] px-2.5 text-[11px]",
        size === "lg" && "h-7 px-3 text-[13px]",
        className
      )}
      style={{ borderColor: c.borderColor, color: c.color, backgroundColor: `color-mix(in srgb, ${c.color} 10%, transparent)` }}
    >
      <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: c.color }} />
      {name}
    </span>
  );
}
