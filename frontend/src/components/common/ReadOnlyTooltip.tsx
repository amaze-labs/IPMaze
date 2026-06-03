import { ReactElement } from "react";
import { Tooltip } from "@heroui/react";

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
    <Tooltip
      content="Read-only (viewer role)"
      delay={200}
      radius="md"
      classNames={{
        content: "bg-content1/95 border border-foreground/[0.08] text-xs",
      }}
    >
      {/* A disabled HeroUI Button swallows pointer events, so the tooltip
          needs a wrapping span to still receive hover. */}
      <span className="inline-flex">{children}</span>
    </Tooltip>
  );
}
