import type { ReactNode } from "react";
import { Spinner } from "@heroui/react";
import { twMerge } from "tailwind-merge";

import { locale } from "@/i18n";

/** The list pane of a split view (Networks, VIPs, Labels, Documentation, the
 *  Hosts' Split): one width for all of them, the full column where one pane is
 *  shown at a time. Both are on screen from `lg` (#767): at `md` the sidebar
 *  and this list left the detail 128px. */
export const splitListPane =
  "flex h-full min-h-0 w-full flex-col bg-content1 lg:w-[380px] lg:shrink-0 lg:border-r lg:border-foreground/[0.06]";

/** What holds the list pane. Below `lg` it gives its place to the open detail.
 *  The heights start at `md`, not `lg`: from there the shell's full-bleed
 *  column is the viewport, so a pane scrolls on its own, alone or not. */
export const splitListSide = (detailOpen: boolean) =>
  detailOpen ? "hidden lg:flex lg:min-h-0 lg:flex-col" : "flex w-full flex-col md:min-h-0 lg:w-auto";

/** What holds the detail pane: below `lg` only while something is open. */
export const splitDetailSide = (detailOpen: boolean) =>
  detailOpen ? "flex min-w-0 flex-1 flex-col md:min-h-0" : "hidden lg:flex lg:min-h-0 lg:min-w-0 lg:flex-1 lg:flex-col";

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
