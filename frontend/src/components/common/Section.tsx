import type { ReactNode } from "react";
import { twMerge } from "tailwind-merge";

/** The small caps heading of a section, a tile or a pill group. */
export const eyebrow = "text-[10px] font-medium uppercase tracking-[0.18em] text-default-400";

/** A titled box on a detail page: an eyebrow heading, a plain count or a
 *  hint on the right, then the content. */
export function Section({
  title,
  right,
  className,
  children,
}: {
  title: ReactNode;
  /** A count, a hint or a link, right-aligned on the heading row. */
  right?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={twMerge("min-w-0 rounded-[22px] border border-foreground/[0.06] bg-content1/70 px-[18px] py-4", className)}>
      <div className="mb-3 flex items-center gap-2">
        <h2 className={eyebrow}>{title}</h2>
        {right != null && <span className="ml-auto text-xs text-default-400">{right}</span>}
      </div>
      {children}
    </section>
  );
}
