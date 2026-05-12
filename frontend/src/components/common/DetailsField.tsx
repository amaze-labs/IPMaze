import { ReactNode } from "react";

/**
 * A single read-only label/value pair shown inside a `DetailsSection`.
 *
 * Designed for a 2-column grid (label on top, value below; on wider
 * screens callers can put two of these side by side).
 *
 * When `value` is null/undefined/empty the field renders a discreet
 * "—" placeholder so the section's grid stays balanced.
 */

interface DetailsFieldProps {
  label: string;
  value?: ReactNode | string | number | null;
  /** Render value with the mono font (IPs, MACs, UUIDs, subnets). */
  mono?: boolean;
  /** Optional small icon next to the label. */
  icon?: ReactNode;
  /** Optional custom empty-state text; default "—". */
  emptyText?: string;
}

export function DetailsField({
  label,
  value,
  mono,
  icon,
  emptyText = "—",
}: DetailsFieldProps) {
  const isEmpty =
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "");

  return (
    <div>
      <div className="flex items-center gap-1.5 mb-1">
        {icon ? (
          <span className="text-default-400 shrink-0">{icon}</span>
        ) : null}
        <span className="text-[10px] uppercase tracking-[0.18em] text-default-400 font-medium">
          {label}
        </span>
      </div>
      {isEmpty ? (
        <span className="text-sm text-default-400/60 italic">{emptyText}</span>
      ) : (
        <div
          className={
            "text-sm text-foreground leading-snug break-words " +
            (mono ? "font-mono" : "")
          }
        >
          {value}
        </div>
      )}
    </div>
  );
}
