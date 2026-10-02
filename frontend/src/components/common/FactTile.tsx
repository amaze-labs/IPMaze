import type { ReactNode } from "react";
import { twMerge } from "tailwind-merge";

import { eyebrow } from "./Section";

/** A value that only says there is none. */
const NOTHING = new Set(["—", "-", "none"]);
const isNothing = (v: ReactNode) => v == null || v === false || v === "" || (typeof v === "string" && NOTHING.has(v.trim().toLowerCase()));

const sentence = (v: ReactNode) => (typeof v === "string" && v ? v[0].toUpperCase() + v.slice(1) : v);

/**
 * One fact on a detail page: an eyebrow label (with an optional icon), the
 * value, and a muted line under it. The value wraps rather than clipping by
 * default — a cut-off address is a wrong one; a tile that needs one line
 * (a value with a unit, a copy button) passes its own `valueClassName`.
 *
 * A tile says "nothing" once (#171): with no value (`empty`, or a value of
 * "—" / "none") the sentence that explains it — `empty`, else a plain-text
 * `sub` — takes the value slot, muted, and no line is drawn under it; with
 * no sentence either the value itself ("none", "—") is drawn muted, alone.
 * A `sub` of "—" is never drawn.
 */
export function FactTile({
  label,
  icon,
  sub,
  empty,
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
  /** The tile has no value: this sentence ("Not recorded") is drawn in the
   *  value slot instead, muted, and `sub` is dropped. */
  empty?: ReactNode;
  /** Native tooltip on the value (the full text of a shortened one). */
  title?: string;
  className?: string;
  valueClassName?: string;
  subClassName?: string;
  children?: ReactNode;
}) {
  const subShown = !isNothing(sub);
  const isEmpty = empty != null && empty !== false ? true : isNothing(children);
  // Only a plain-text sub can stand in for the value: a node carries more
  // than "there is none" (a link, a meter).
  const nothing =
    empty != null && empty !== false
      ? empty
      : subShown && typeof sub === "string"
        ? sub
        : typeof children === "string" && children.trim()
          ? children
          : "—";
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
        {isEmpty ? <span className="font-sans text-[15px] font-medium text-default-400">{sentence(nothing)}</span> : children}
      </div>
      {subShown && !isEmpty && <div className={twMerge("mt-1 truncate text-xs text-default-400", subClassName)}>{sub}</div>}
    </div>
  );
}
