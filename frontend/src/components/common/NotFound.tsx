import type { ReactNode } from "react";
import type { To } from "react-router-dom";

import { BackLink } from "./BackLink";
import { EmptyState } from "./EmptyState";

/** The one not-found copy: every detail route says the same thing. */
export const NOT_FOUND_COPY = "It may have been deleted, it is outside the current scope, or the link is stale.";

/** A detail route whose thing does not exist (or is not in scope), on the
 *  quiet EmptyState, always with the way back: on a phone the list is not
 *  on screen, and a not-found with no link is a dead end. */
export function NotFound({
  icon,
  what,
  back,
  iconClassName,
  className,
}: {
  icon: ReactNode;
  /** What was asked for, sentence case: "Network", "Wi-Fi". */
  what: string;
  /** The list to go back to (see BackLink). */
  back: { to?: To; onClick?: () => void; label: string };
  iconClassName?: string;
  className?: string;
}) {
  return (
    <EmptyState icon={icon} iconClassName={iconClassName} className={className} title={`${what} not found`} description={NOT_FOUND_COPY}>
      <BackLink {...back} className="mt-4" />
    </EmptyState>
  );
}
