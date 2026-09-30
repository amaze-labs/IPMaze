import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";

/* Shared shells of the site detail's sections. */

/** The detail's section card: title, count, a right-hand hint / links slot. */
export function SiteSection({ title, count, hint, children, footer }: {
  title: string; count?: number; hint?: ReactNode; children: ReactNode; footer?: ReactNode;
}) {
  return (
    <section className="@container mb-3.5 overflow-hidden rounded-3xl border border-foreground/[0.06] bg-content1/60">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-4 pb-2.5 pt-3.5 sm:px-5">
        <h2 className="text-sm font-semibold">{title}</h2>
        {count != null && (
          <span className="rounded-full border border-foreground/[0.08] px-1.5 font-mono text-[11px] leading-4 tabular-nums text-default-400">
            {count}
          </span>
        )}
        {hint && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-default-400 @3xl:ml-auto">{hint}</div>}
      </div>
      {children}
      {footer && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-foreground/[0.06] px-4 py-2.5 text-[11px] text-default-400 sm:px-5">
          {footer}
        </div>
      )}
    </section>
  );
}

/** "Open in Networks →" and friends: a ghost link into a scoped page. */
export function OpenInLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 font-medium text-foreground transition-colors hover:bg-foreground/[0.05]">
      {children}
      <ArrowRight size={12} aria-hidden />
    </Link>
  );
}
