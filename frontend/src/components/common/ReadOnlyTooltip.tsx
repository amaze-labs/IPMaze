import { ReactElement } from "react";
import { useTranslation } from "react-i18next";

import { useTenant } from "@/auth/TenantContext";
import { Tooltip } from "@/components/ui/Tooltip";

/** Why something can't be changed here: the role, else the sites. `whole`
 *  is what belongs to the whole workspace: a site, a label, a mesh. */
export function useReadOnlyReason(whole = false): string {
  const { t } = useTranslation("layout");
  const { canWrite } = useTenant();
  if (!canWrite) return t("readOnly");
  return whole ? t("readOnlySites") : t("readOnlyShared");
}

/**
 * Wraps a write-control (Button, icon button, …) so that — when the active
 * tenant scope is read-only (viewer role), or the record is also used at a
 * site this person doesn't see (#742) — hovering it explains WHY the control
 * is disabled. When `show` is false it renders the child untouched,
 * so callers can drop it in unconditionally.
 *
 * The caller is responsible for actually disabling the control (e.g.
 * `isDisabled={!canWrite}`); this only supplies the explanatory tooltip.
 */
export function ReadOnlyTooltip({
  show,
  whole = false,
  children,
}: {
  show: boolean;
  whole?: boolean;
  children: ReactElement;
}) {
  const reason = useReadOnlyReason(whole);
  if (!show) return children;
  return (
    // The Tooltip's own inline-flex trigger wrapper still receives hover
    // when the disabled Button inside it swallows pointer events.
    <Tooltip
      content={reason}
      delay={200}
      contentClassName="text-xs"
    >
      {children}
    </Tooltip>
  );
}
