import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/** A line above every page, while something is true of the account or of the
 *  workspace. */
export function PageBanner({
  icon: Icon,
  tone = "warning",
  action,
  children,
}: {
  icon: LucideIcon;
  /** `accent`: good to know, nothing to do. */
  tone?: "warning" | "accent";
  action?: ReactNode;
  children: ReactNode;
}) {
  const warning = tone === "warning";
  return (
    <div
      role="status"
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2 text-sm text-default-700",
        warning ? "border-warning/30 bg-warning/10" : "border-primary/30 bg-primary/10",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <Icon size={15} className={cn("shrink-0", warning ? "text-warning" : "text-link")} aria-hidden />
        <span>{children}</span>
      </span>
      {action}
    </div>
  );
}
