import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/** From here on a date something ends on is in the warning colour. */
export const SOON_DAYS = 14;

/** One short fact of a row, after its icon. */
export function Fact({ icon: Icon, tone, children }: { icon: LucideIcon; tone?: "warning" | "danger"; children: ReactNode }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", tone === "warning" && "text-warning", tone === "danger" && "text-danger")}>
      <Icon size={13} aria-hidden className={cn("shrink-0", !tone && "text-default-500")} />
      <span className="min-w-0 break-words">{children}</span>
    </span>
  );
}
