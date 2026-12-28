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
  isDisabled = false,
  title,
  className,
}: {
  label: string;
  /** Null: none of them (a mixed selection). */
  value: T | null;
  onChange: (v: T) => void;
  /** `title` names an icon-only option (empty `label`) for screen readers
   *  and the hover hint; `onClass` replaces the tint of the one that is on. */
  options: { id: T; label: string; icon?: ReactNode; title?: string; isDisabled?: boolean; onClass?: string }[];
  /** `md` (default) is the toolbar height; `sm` fits a section header. */
  size?: "sm" | "md";
  /** Kept in place but not selectable, so a toolbar keeps its shape where
   *  the choice means nothing; `title` says why. */
  isDisabled?: boolean;
  title?: string;
  className?: string;
}) {
  return (
    // Plain toggle buttons in a labelled group: each one is its own tab
    // stop and says whether it is on. A radiogroup would promise the arrow
    // keys, which two or four options do not need.
    <div role="group" aria-label={label} aria-disabled={isDisabled || undefined} title={title} className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded-full border border-foreground/[0.08] bg-foreground/[0.03]",
        size === "sm" ? "h-7 p-0.5" : "h-10 p-1",
        isDisabled && "cursor-not-allowed opacity-50",
        className
      )}>
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            aria-pressed={on}
            aria-label={o.title}
            title={isDisabled ? undefined : o.title}
            disabled={isDisabled || o.isDisabled}
            onClick={() => onChange(o.id)}
            className={cn(
              "inline-flex h-full items-center justify-center gap-1.5 rounded-full font-medium whitespace-nowrap transition-colors",
              size === "sm" ? "px-2.5 text-[11px]" : o.label ? "px-3 text-xs" : "px-2.5 text-xs",
              "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
              on ? cn("text-foreground", o.onClass ?? "bg-primary/15") : "text-default-500",
              !on && !isDisabled && !o.isDisabled && "hover:text-foreground",
              o.isDisabled && !isDisabled && "cursor-not-allowed opacity-40",
              isDisabled && "pointer-events-none"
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
