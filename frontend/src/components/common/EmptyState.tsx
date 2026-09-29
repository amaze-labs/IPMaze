import { ReactNode } from "react";

import { Button } from "@/components/ui/Button";

interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: {
    label: string;
    onClick: () => void;
    icon?: ReactNode;
  };
}

export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-20 px-6">
      <div className="relative mb-6">
        <div className="absolute inset-0 rounded-2xl bg-gradient-primary blur-2xl opacity-30 animate-pulse-glow" />
        <div className="relative w-16 h-16 rounded-2xl bg-foreground/[0.04] border border-foreground/[0.08] flex items-center justify-center text-primary ring-inner-soft">
          {icon}
        </div>
      </div>
      <h3 className="text-lg font-semibold tracking-tight mb-1.5">{title}</h3>
      {description && (
        <p className="text-sm text-default-500 max-w-sm leading-relaxed">{description}</p>
      )}
      {action && (
        <Button
          variant="primary"
          className="mt-7 rounded-full shadow-glow font-medium"
          startContent={action.icon}
          onPress={action.onClick}
        >
          {action.label}
        </Button>
      )}
    </div>
  );
}
