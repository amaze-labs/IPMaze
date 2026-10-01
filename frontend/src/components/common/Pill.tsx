import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** A filter toggle in the list toolbars (Hosts kind / labels, Wi-Fi
 *  security / band). */
export function Pill({ on, onToggle, children }: { on: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs whitespace-nowrap transition-colors",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
        on
          ? "border-primary/60 bg-primary/10 text-foreground"
          : "border-foreground/[0.08] text-default-500 hover:border-foreground/20 hover:text-foreground"
      )}
    >
      {children}
    </button>
  );
}

/** The small caps label in front of a group of pills ("Kind", "Security"). */
export const pillGroupLabel = "text-[10px] font-medium uppercase tracking-[0.18em] text-default-400 shrink-0";
