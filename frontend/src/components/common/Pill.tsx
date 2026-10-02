import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** A filter toggle in the list toolbars (Hosts kind / labels, Wi-Fi
 *  security / band), and `sm` above a form's scoped picker ("Show all
 *  sites"). */
export function Pill({
  on,
  onToggle,
  isDisabled,
  size = "md",
  children,
}: {
  on: boolean;
  onToggle: () => void;
  isDisabled?: boolean;
  size?: "sm" | "md";
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      disabled={isDisabled}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border whitespace-nowrap transition-colors disabled:opacity-50",
        size === "sm" ? "h-6 px-2.5 text-[11px]" : "h-8 px-3 text-xs",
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
