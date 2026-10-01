import type { ReactNode } from "react";
import { Link, type To } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { twMerge } from "tailwind-merge";

/** The way back to a list, in sentence case: `← Appliances · Office`. A
 *  link with `to`, a button with only `onClick` (a split pane that keeps
 *  the list's own state). */
export function BackLink({
  to,
  onClick,
  label,
  context,
  className,
}: {
  to?: To;
  onClick?: () => void;
  /** The list it goes back to ("Hosts", "Wi-Fi"). */
  label: string;
  /** Where in that list, after a middle dot (a site name). */
  context?: ReactNode;
  className?: string;
}) {
  const cls = twMerge(
    "inline-flex w-fit items-center gap-1.5 text-[13px] text-default-400 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60 rounded-sm",
    className
  );
  const body = (
    <>
      <ArrowLeft size={14} aria-hidden />
      {label}
      {context != null && context !== "" && <> · {context}</>}
    </>
  );
  return to !== undefined ? (
    <Link to={to} onClick={onClick} className={cls}>
      {body}
    </Link>
  ) : (
    <button type="button" onClick={onClick} className={cls}>
      {body}
    </button>
  );
}
