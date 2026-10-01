import type { ReactNode } from "react";
import { twMerge } from "tailwind-merge";

/** The small caps heading of a section, a tile or a pill group. */
export const eyebrow = "text-[10px] font-medium uppercase tracking-[0.18em] text-default-400";

/** A table header cell or a `<dt>` label: the eyebrow, a little tighter, so
 *  a row of them reads as columns and not as headings. */
export const tableHead = "text-[10px] font-medium uppercase tracking-[0.14em] text-default-400";

/** The name or address at the top of a detail page (appliance, network,
 *  Wi-Fi, VIP): mono, 26px, 32px from `sm`. A site's name is prose and
 *  stays sans. */
export const detailTitle = "font-mono text-[26px] font-semibold tracking-tight sm:text-[32px]";

/** A clickable object on a list page: a site, a Wi-Fi, an appliance, a
 *  cluster card. A full surface, so it reads as a thing on the page. */
export const card = "rounded-[20px] border border-foreground/[0.08] bg-content1";

/** A box that groups content: Section's shell, a hypervisor band, the
 *  inspector, the hosts tree and table. Translucent, so the cards, tiles and
 *  rows inside it sit a step above it. */
export const section = "rounded-[22px] border border-foreground/[0.06] bg-content1/70";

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
    <section className={twMerge("min-w-0 px-[18px] py-4", section, className)}>
      <div className="mb-3 flex items-center gap-2">
        <h2 className={eyebrow}>{title}</h2>
        {right != null && <span className="ml-auto text-xs text-default-400">{right}</span>}
      </div>
      {children}
    </section>
  );
}
