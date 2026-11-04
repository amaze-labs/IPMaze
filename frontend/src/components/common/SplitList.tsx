import type { ReactNode } from "react";
import { Spinner } from "@heroui/react";
import { twMerge } from "tailwind-merge";

import { locale } from "@/i18n";

/** The list pane of a split view (Networks, VIPs, Labels): one width for all
 *  of them, the full column on a phone. */
export const splitListPane =
  "flex h-full min-h-0 w-full flex-col bg-content1 md:w-[380px] md:shrink-0 md:border-r md:border-foreground/[0.06]";

/** The count next to a list's title: the total, or "shown / total" in the
 *  one mono form every list uses once a search, a filter or a scope narrows it. */
export function listCount(shown: number, total: number, narrowed: boolean): string {
  return narrowed ? `${shown.toLocaleString(locale())} / ${total.toLocaleString(locale())}` : total.toLocaleString(locale());
}

/** The heading row of a split list pane: the page's h1, its count, the add
 *  button on the right. */
export function SplitListHead({
  title,
  count,
  action,
  className,
}: {
  title: string;
  /** Omitted while the list loads: no number until it is known. */
  count?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={twMerge("flex items-center gap-2", className)}>
      <h1 className="text-base font-semibold tracking-tight">{title}</h1>
      {count != null && <span className="truncate font-mono text-xs tabular-nums text-default-400">{count}</span>}
      {action != null && <div className="ml-auto shrink-0">{action}</div>}
    </div>
  );
}

/** The pane's frame for its loading and error states: the heading stays,
 *  the content area spins (or says what failed). */
export function SplitListShell({
  title,
  label,
  children,
}: {
  title: string;
  /** The section's accessible name ("Network list"). */
  label: string;
  /** Default: the spinner. */
  children?: ReactNode;
}) {
  return (
    <section aria-label={label} className={splitListPane}>
      <div className="shrink-0 border-b border-foreground/[0.06] px-4 pb-3 pt-4">
        <SplitListHead title={title} />
      </div>
      {children ?? (
        <div className="flex flex-1 items-center justify-center py-24">
          <Spinner color="accent" size="lg" />
        </div>
      )}
    </section>
  );
}
