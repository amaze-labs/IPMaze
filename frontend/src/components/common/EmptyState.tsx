import { ReactNode } from "react";
import { twMerge } from "tailwind-merge";

import { Button } from "@/components/ui/Button";

interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  description?: ReactNode;
  action?: {
    label: string;
    onClick: () => void;
    icon?: ReactNode;
  };
  /** Drawn under the copy and the action (NotFound's back link). */
  children?: ReactNode;
  /** The icon's colour: neutral by default, or a fixed entity colour
   *  (`text-vip`) where the thing has one. Never the accent. */
  iconClassName?: string;
  className?: string;
}

/** Nothing to show here, said quietly: a hairline icon box, a title, a line
 *  of copy and at most one outline action, centred in whatever room the
 *  parent gives it (it grows in a flex column). */
export function EmptyState({ icon, title, description, action, children, iconClassName, className }: EmptyStateProps) {
  return (
    <div className={twMerge("flex flex-1 flex-col items-center justify-center gap-2 px-6 py-20 text-center", className)}>
      <div
        className={twMerge(
          "flex h-14 w-14 items-center justify-center rounded-2xl border border-foreground/[0.08] bg-content1 text-default-400",
          iconClassName
        )}
      >
        {icon}
      </div>
      <h2 className="mt-2 text-lg font-semibold">{title}</h2>
      {description && <p className="max-w-sm text-sm text-default-400">{description}</p>}
      {action && (
        <Button variant="outline" className="mt-4" startContent={action.icon} onPress={action.onClick}>
          {action.label}
        </Button>
      )}
      {children}
    </div>
  );
}
