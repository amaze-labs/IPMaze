import { useState } from "react";
import { Globe } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { Pill } from "@/components/common/Pill";

/**
 * Shared building blocks for "scope a form's relational pickers to one site".
 *
 * Resources are tied to a site in two ways: some carry an explicit `site_id`
 * (networks, appliances), others derive it from a relation (a host's site is
 * the site of the networks its interfaces sit on; a VIP's is its network's).
 * Either way the create/edit forms should, by default, only offer related
 * resources from the SAME site — with an escape hatch to see everything, and a
 * confirmation step before a site change drops cross-site selections.
 */

/** A small "Show all sites" pill, to sit above a scoped picker. */
export function ShowAllSitesToggle({
  isSelected,
  onValueChange,
  isDisabled,
}: {
  isSelected: boolean;
  onValueChange: (v: boolean) => void;
  isDisabled?: boolean;
}) {
  const { t } = useTranslation("sites");
  return (
    <Pill size="sm" on={isSelected} onToggle={() => onValueChange(!isSelected)} isDisabled={isDisabled}>
      <Globe size={11} aria-hidden />
      {t("scope.showAllSites")}
    </Pill>
  );
}

/** A change to the form's scope site that, if confirmed, drops some selections. */
export interface PendingSiteChange {
  /** Applies the site change AND clears the now-invalid selections. */
  apply: () => void;
  /** Human-readable labels of the selections that will be cleared. */
  lostItems: string[];
  /** Name of the site being moved to, for the dialog copy (optional). */
  siteName?: string;
}

/**
 * Guards a form's "scope site" against silently orphaning cross-site
 * selections. Call `request({ apply, lostItems })` when the user tries to
 * change the site: if nothing would be lost it applies immediately, otherwise
 * it defers behind a confirmation dialog. Render `<SiteMigrationConfirm>` with
 * the returned `pending` to surface that dialog.
 */
export function useSiteScopeGuard() {
  const [pending, setPending] = useState<PendingSiteChange | null>(null);

  const request = (change: PendingSiteChange) => {
    if (change.lostItems.length === 0) {
      change.apply();
      return;
    }
    setPending(change);
  };
  const confirm = () => {
    pending?.apply();
    setPending(null);
  };
  const cancel = () => setPending(null);

  return { pending, request, confirm, cancel };
}

/** The confirmation surfaced by {@link useSiteScopeGuard} on a lossy change. */
export function SiteMigrationConfirm({
  pending,
  onConfirm,
  onClose,
}: {
  pending: PendingSiteChange | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("sites");
  return (
    <ConfirmDialog
      isOpen={!!pending}
      onClose={onClose}
      onConfirm={onConfirm}
      title={
        pending?.siteName ? t("scope.moveTo", { site: pending.siteName }) : t("scope.changeSite")
      }
      description={
        <>
          {t("scope.clearsSelections")}
          <ul className="mt-2 list-disc pl-5 space-y-0.5 text-foreground/80">
            {(pending?.lostItems ?? []).map((item, i) => (
              <li key={i} className="font-mono text-[13px]">
                {item}
              </li>
            ))}
          </ul>
        </>
      }
      confirmLabel={t("scope.moveAndClear")}
      cancelLabel={t("scope.keepCurrentSite")}
      variant="warning"
    />
  );
}
