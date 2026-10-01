import type { ReactNode } from "react";
import { twMerge } from "tailwind-merge";

import { eyebrow } from "./Section";

/**
 * One fact on a detail page: an eyebrow label (with an optional icon), the
 * value, and a muted line under it. The value wraps rather than clipping by
 * default — a cut-off address is a wrong one; a tile that needs one line
 * (a value with a unit, a copy button) passes its own `valueClassName`.
 */
export function FactTile({
  label,
  icon,
  sub,
  title,
  className,
  valueClassName,
  subClassName,
  children,
}: {
  label: ReactNode;
  icon?: ReactNode;
  /** The muted line under the value; nothing is drawn when it is null or "". */
  sub?: ReactNode;
  /** Native tooltip on the value (the full text of a shortened one). */
  title?: string;
  className?: string;
  valueClassName?: string;
  subClassName?: string;
  children: ReactNode;
}) {
  return (
    <div className={twMerge("min-w-0 rounded-[18px] border border-foreground/[0.06] bg-content1/60 px-4 py-3.5", className)}>
      <div className={`flex min-w-0 items-center gap-1.5 ${eyebrow}`}>
        {icon}
        {label}
      </div>
      <div
        className={twMerge("mt-1.5 min-w-0 break-words font-mono text-[17px] font-medium leading-tight tabular-nums", valueClassName)}
        title={title}
      >
        {children}
      </div>
      {sub != null && sub !== "" && <div className={twMerge("mt-1 truncate text-xs text-default-400", subClassName)}>{sub}</div>}
    </div>
  );
}
