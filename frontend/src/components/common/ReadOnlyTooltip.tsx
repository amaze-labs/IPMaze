import { ReactElement } from "react";

import { Tooltip } from "@/components/ui/Tooltip";

/**
 * Wraps a write-control (Button, icon button, …) so that — when the active
 * tenant scope is read-only (viewer role) — hovering it explains WHY the
 * control is disabled. When `show` is false it renders the child untouched,
 * so callers can drop it in unconditionally.
 *
 * The caller is responsible for actually disabling the control (e.g.
 * `isDisabled={!canWrite}`); this only supplies the explanatory tooltip.
 */
export function ReadOnlyTooltip({
  show,
  children,
}: {
  show: boolean;
  children: ReactElement;
}) {
  if (!show) return children;
  return (
    // The Tooltip's own inline-flex trigger wrapper still receives hover
    // when the disabled Button inside it swallows pointer events.
    <Tooltip
      content="Read-only (viewer role)"
      delay={200}
      contentClassName="text-xs"
    >
      {children}
    </Tooltip>
  );
}
