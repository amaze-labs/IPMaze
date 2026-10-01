import type { HTMLAttributes, ReactNode } from "react";
import { Tooltip as HeroTooltip } from "@heroui/react";

// twMerge, not `@/lib/utils` cn (plain clsx): a call site's className has to
// win over the wrapper's own defaults when they touch the same property.
import { twMerge as cn } from "tailwind-merge";

export interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  /** Open delay in ms (default 300 — HeroUI 3's own default is 1.5 s). */
  delay?: number;
  placement?: "top" | "bottom" | "left" | "right" | "start" | "end";
  isDisabled?: boolean;
  /** The trigger wrapper HeroUI 3 puts around `children`. */
  className?: string;
  contentClassName?: string;
  /** Extra attributes for that wrapper — it is already focusable and a
   *  `role="button"`, so a clickable trigger goes here, not in a nested button. */
  triggerProps?: HTMLAttributes<HTMLDivElement>;
}

/** HeroUI 2's `<Tooltip content=…>` shape over HeroUI 3's compound parts. */
export function Tooltip({
  content,
  children,
  delay = 300,
  placement,
  isDisabled,
  className,
  contentClassName,
  triggerProps,
}: TooltipProps) {
  return (
    <HeroTooltip delay={delay} isDisabled={isDisabled}>
      <HeroTooltip.Trigger className={cn("inline-flex", className)} {...triggerProps}>
        {children}
      </HeroTooltip.Trigger>
      <HeroTooltip.Content
        placement={placement}
        className={cn(
          "rounded-medium border border-foreground/[0.08] bg-content1/95 text-foreground backdrop-blur-xl",
          contentClassName
        )}
      >
        {content}
      </HeroTooltip.Content>
    </HeroTooltip>
  );
}
