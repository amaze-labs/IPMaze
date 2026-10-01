import type { ReactNode } from "react";
import { format, formatDistanceToNow } from "date-fns";
import { twMerge } from "tailwind-merge";

import { UuidChip } from "./UuidChip";

function Stamp({ label, iso }: { label: string; iso: string }) {
  const d = new Date(iso);
  return (
    <span>
      {label}{" "}
      <span className="text-default-500" title={format(d, "PPpp")}>
        {formatDistanceToNow(d, { addSuffix: true })}
      </span>
    </span>
  );
}

/** The foot of a detail page: the id (click to copy), when the row was
 *  created and last updated (exact date on hover), then anything the page
 *  adds (a host's source). */
export function Timestamps({
  id,
  created,
  updated,
  className,
  children,
}: {
  id: string;
  created: string;
  updated: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <footer className={twMerge("flex flex-wrap items-center gap-x-5 gap-y-2 text-[11.5px] text-default-400", className)}>
      <UuidChip value={id} truncate={false} />
      <Stamp label="Created" iso={created} />
      <Stamp label="Updated" iso={updated} />
      {children}
    </footer>
  );
}
