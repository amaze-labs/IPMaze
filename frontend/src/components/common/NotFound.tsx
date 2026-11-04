import type { ReactNode } from "react";
import type { To } from "react-router-dom";
import { useTranslation } from "react-i18next";

import { BackLink } from "./BackLink";
import { EmptyState } from "./EmptyState";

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
  const { t } = useTranslation("layout");
  return (
    <EmptyState icon={icon} iconClassName={iconClassName} className={className} title={t("notFound.title", { what })} description={t("notFound.copy")}>
      <BackLink {...back} className="mt-4" />
    </EmptyState>
  );
}
