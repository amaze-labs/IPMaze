import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** A pill-shaped segmented switch (Tree | Flat, sort orders, …) shared by the
 *  list toolbars. */
export function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
  size = "md",
  className,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { id: T; label: string; icon?: ReactNode }[];
  /** `md` (default) is the toolbar height; `sm` fits a section header. */
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    // Plain toggle buttons in a labelled group: each one is its own tab
    // stop and says whether it is on. A radiogroup would promise the arrow
    // keys, which two or four options do not need.
    <div role="group" aria-label={label} className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded-full border border-foreground/[0.08] bg-foreground/[0.03]",
        size === "sm" ? "h-7 p-0.5" : "h-10 p-1",
        className
      )}>
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.id)}
            className={cn(
              "inline-flex h-full items-center gap-1.5 rounded-full font-medium whitespace-nowrap transition-colors",
              size === "sm" ? "px-2.5 text-[11px]" : "px-3 text-xs",
              "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
              on ? "bg-primary/15 text-foreground" : "text-default-500 hover:text-foreground"
            )}
          >
            {o.icon}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
