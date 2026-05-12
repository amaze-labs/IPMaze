import { ReactNode } from "react";

/**
 * One titled section inside a `DetailsLayout`. Rounded card with a
 * small uppercase label on top. The body slot is arbitrary content
 * but works best when it's a grid of `DetailsField`s or a list.
 */

interface DetailsSectionProps {
  /** Section heading, rendered in the same uppercase / tracked style
   *  used for form-field labels across the app. */
  title?: string;
  /** Optional small icon next to the title. */
  icon?: ReactNode;
  /** Optional trailing element on the right of the title row (e.g.
   *  a count chip, a small action button). */
  rightSlot?: ReactNode;
  /** Section body. */
  children: ReactNode;
  /** Reduce padding when body is itself a wide visualisation (the
   *  IP map embed for networks, the site mini-map, …). */
  padded?: boolean;
}

export function DetailsSection({
  title,
  icon,
  rightSlot,
  children,
  padded = true,
}: DetailsSectionProps) {
  return (
    <section className="!rounded-[28px] bg-content1/60 border border-foreground/[0.06] overflow-hidden ring-inner-soft">
      {title ? (
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 pt-4 pb-3 border-b border-foreground/[0.05]">
          <div className="flex items-center gap-2 min-w-0">
            {icon ? (
              <span className="text-default-400 shrink-0">{icon}</span>
            ) : null}
            <h2 className="text-[10px] uppercase tracking-[0.22em] text-default-400 font-medium truncate">
              {title}
            </h2>
          </div>
          {rightSlot ? <div className="shrink-0">{rightSlot}</div> : null}
        </div>
      ) : null}
      <div className={padded ? "px-5 sm:px-6 py-5" : ""}>{children}</div>
    </section>
  );
}
