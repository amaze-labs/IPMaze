import type { ReactNode } from "react";
import { Check, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/** The box around the rows, and the one around the chips of a row. */
export const choiceCard = "overflow-hidden rounded-[14px] border border-foreground/[0.08]";
export const choiceChips = "flex flex-wrap gap-2 pb-3 pl-[42px] pr-3.5";

/** One answer of a choice with few of them: what it opens goes under it. */
export function ChoiceRow({
  name,
  on,
  title,
  hint,
  onPick,
  children,
}: {
  name: string;
  on: boolean;
  title: string;
  hint?: string;
  onPick: () => void;
  children?: ReactNode;
}) {
  return (
    <div className={cn("border-foreground/[0.08] not-first:border-t", on && "bg-primary/[0.07]")}>
      <label className="flex cursor-pointer items-start gap-3 px-3.5 py-3 has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-primary/60">
        <input type="radio" name={name} className="sr-only" checked={on} onChange={onPick} />
        <span
          aria-hidden
          className={cn(
            "mt-px grid size-[18px] shrink-0 place-items-center rounded-full border-2",
            on ? "border-primary bg-primary" : "border-default-400",
          )}
        >
          {on && <span className="size-[7px] rounded-full bg-primary-foreground" />}
        </span>
        <span className="min-w-0">
          <span className="block text-sm">{title}</span>
          {hint && <span className="block text-xs text-default-500">{hint}</span>}
        </span>
      </label>
      {children}
    </div>
  );
}

/** One of several that can be picked together. */
export function CheckChip({
  icon: Icon,
  on,
  onToggle,
  children,
}: {
  icon: LucideIcon;
  on: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <label
      className={cn(
        "inline-flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-[10px] border px-3 text-[13px] transition-colors has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-primary/60",
        on ? "border-primary/50 bg-primary/10" : "border-foreground/[0.12] text-default-600 hover:text-foreground",
      )}
    >
      <input type="checkbox" className="sr-only" checked={on} onChange={onToggle} />
      <CheckMark on={on} />
      <Icon size={14} aria-hidden className="shrink-0" />
      <span className="truncate">{children}</span>
    </label>
  );
}

/** The box of a check, drawn; the input itself is `sr-only`. */
export function CheckMark({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-4 shrink-0 place-items-center rounded-[5px] border",
        on ? "border-primary bg-primary text-primary-foreground" : "border-default-400",
      )}
    >
      {on && <Check size={11} strokeWidth={3} />}
    </span>
  );
}
